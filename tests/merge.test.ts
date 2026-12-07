import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/db';
import {
  exportBackup,
  importMerge,
  parseBackup,
  replaceAll,
  type BackupFile
} from '../src/db/merge';
import { mergeSessionPair } from '../src/db/sessionLogic';
import { addPatchedRecord, closeSession, saveRecord } from '../src/db/repo';
import { EMPTY_DATA } from '../src/db/types';
import {
  DEVICE,
  T0,
  makeBatch,
  makeLine,
  makeOrder,
  makeProduct,
  makeSession,
  resetDb
} from './helpers';

function makeBackup(data: Partial<BackupFile['data']> = {}, extra: Partial<BackupFile> = {}): BackupFile {
  return {
    app: 'yanhuo-erp',
    version: 2,
    exportedAt: T0,
    deviceId: 'other-device',
    data: { ...structuredClone(EMPTY_DATA), ...data },
    ...extra
  };
}

async function mergeState() {
  return Object.fromEntries(await Promise.all(db.tables.map(async (table) => [table.name, await table.toArray()])));
}

beforeEach(resetDb);

describe('importMerge', () => {
  it('拒绝两份合法离线分支合并后派生出不安全摘要并完整回滚', async () => {
    await db.products.put(makeProduct('p1'));
    await saveRecord({ deviceId: DEVICE, operator: '我', payMethod: 'cash', lines: [
      { productId: 'p1', qtyBase: 1, unit: 'base', listUnitPriceFen: 1, unitPriceFen: 1, amountFen: 1 }
    ] });
    const openSession = (await db.sessions.toArray())[0];
    await closeSession(openSession.id, '我');
    const common = await exportBackup(DEVICE);
    const sessionId = common.data.sessions[0].id;

    const addPatch = async (amountFen: number) => addPatchedRecord({
      deviceId: DEVICE, operator: '我', sessionId, payMethod: 'cash', lines: [
        { productId: 'p1', qtyBase: 1, unit: 'base', listUnitPriceFen: amountFen,
          unitPriceFen: amountFen, amountFen }
      ]
    });
    await addPatch(Number.MAX_SAFE_INTEGER - 1);
    const branchA = parseBackup(JSON.stringify(await exportBackup(DEVICE)));
    await resetDb();
    await importMerge(parseBackup(JSON.stringify(common)));
    await addPatch(2);
    const branchB = parseBackup(JSON.stringify(await exportBackup(DEVICE)));
    expect(branchA.data.orders.every((row) => Number.isSafeInteger(row.totalFen))).toBe(true);
    expect(branchB.data.orders.every((row) => Number.isSafeInteger(row.totalFen))).toBe(true);
    expect(branchA.data.sessions[0].summary?.revenueFen).toBe(Number.MAX_SAFE_INTEGER);
    expect(branchB.data.sessions[0].summary?.revenueFen).toBe(3);

    await resetDb();
    await importMerge(branchA);
    const before = await mergeState();
    const failure = await importMerge(parseBackup(JSON.stringify(branchB))).then(() => undefined, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ message: expect.stringContaining(`场次 ${sessionId}`) });
    expect(failure).toMatchObject({ message: expect.stringMatching(/派生摘要 .*有限安全整数.*本机原账本已保留/) });
    expect((failure as Error).message).not.toMatch(/备份数据无效/);
    expect(await mergeState()).toEqual(before);
  });

  it('拒绝追加行重算既有 closed session 时的派生摘要溢出并完整回滚', async () => {
    await db.products.put(makeProduct('p1'));
    await db.sessions.put(makeSession('s1', { status: 'closed', closedAt: T0,
      summary: { orderCount: 1, lineCount: 1, revenueFen: Number.MAX_SAFE_INTEGER - 1, cashFen: Number.MAX_SAFE_INTEGER - 1,
        wechatFen: 0, alipayFen: 0, costFen: 0, grossFen: Number.MAX_SAFE_INTEGER - 1,
        discountFen: 0, giftCostFen: 0, giftQty: 0 } }));
    await db.orders.put(makeOrder('local-order', Number.MAX_SAFE_INTEGER - 1, 's1'));
    await db.lines.put(makeLine('local-line', 'local-order', 'p1', 1, Number.MAX_SAFE_INTEGER - 1));
    await db.outbox.put({ id: 'setting:keep', kind: 'setting', recordId: 'keep', op: 'upsert', queuedAt: 4 });
    const before = await mergeState();
    const incoming = parseBackup(JSON.stringify(makeBackup({
      orders: [makeOrder('append-order', 2, 's1')], lines: [makeLine('append-line', 'append-order', 'p1', 1, 2)]
    })));
    await expect(importMerge(incoming)).rejects.toThrow(/场次 s1.*派生摘要 .*有限安全整数.*本机原账本已保留/);
    expect(await mergeState()).toEqual(before);
  });

  it('拒绝 session-only winner 的既有安全行聚合溢出并完整回滚', async () => {
    await db.products.put(makeProduct('p1'));
    await db.sessions.put(makeSession('s1', { status: 'closed', closedAt: T0 }));
    await db.orders.bulkPut([
      makeOrder('local-near-limit', Number.MAX_SAFE_INTEGER - 1, 's1'),
      makeOrder('local-two', 2, 's1')
    ]);
    await db.lines.bulkPut([
      makeLine('local-near-limit-line', 'local-near-limit', 'p1', 1, Number.MAX_SAFE_INTEGER - 1),
      makeLine('local-two-line', 'local-two', 'p1', 1, 2)
    ]);
    await db.outbox.put({ id: 'order:local-near-limit', kind: 'order', recordId: 'local-near-limit', op: 'upsert', queuedAt: 1 });
    const before = await mergeState();
    const incoming = parseBackup(JSON.stringify(makeBackup({ sessions: [makeSession('s1', {
      status: 'closed', closedAt: T0, updatedAt: '2026-11-02T00:00:00.000Z'
    })] })));
    await expect(importMerge(incoming)).rejects.toThrow(/场次 .*派生摘要 .*有限安全整数.*本机原账本已保留/);
    expect(await mergeState()).toEqual(before);
  });

  it('追加早单后按并集重算已结账后场快照并入队，重复导入无快照抖动', async () => {
    await db.batches.bulkPut([makeBatch('cheap', 'p1', 1, 100), makeBatch('dear', 'p1', 2, 300, '2026-11-02')]);
    await db.sessions.put(makeSession('s1'));
    await db.orders.put(makeOrder('later', 1000, 's1', { createdAt: '2026-11-02T00:00:00Z' }));
    await db.lines.put(makeLine('later-line', 'later', 'p1', 1, 1000));
    await closeSession('s1', '我');
    expect((await db.sessions.get('s1'))?.summary?.costFen).toBe(100);
    const closed = (await db.sessions.get('s1'))!;
    const extendedSummary = { ...closed.summary!, futureAudit: { retained: true, source: 'local' } };
    await db.sessions.put({ ...closed, summary: extendedSummary });
    await db.outbox.clear();
    const incoming = makeBackup({ orders: [makeOrder('early', 500, 's2')], lines: [makeLine('early-line', 'early', 'p1', 1, 500)] });
    await importMerge(parseBackup(JSON.stringify(incoming)));
    expect((await db.sessions.get('s1'))?.summary?.costFen).toBe(300);
    expect((await db.sessions.get('s1'))?.summary).toMatchObject({ futureAudit: { retained: true, source: 'local' } });
    expect(await db.outbox.get('session:s1')).toMatchObject({ op: 'upsert' });
    const session = await db.sessions.get('s1');
    await db.outbox.clear();
    await importMerge(incoming);
    expect(await db.sessions.get('s1')).toEqual(session);
    expect(await db.outbox.count()).toBe(0);
  });

  it('session-only closed winner 的陈旧快照按本机账本并集重算且重复导入无抖动', async () => {
    await db.products.put(makeProduct('p1'));
    await db.sessions.put(makeSession('s1', { status: 'closed', closedAt: T0,
      summary: { orderCount: 0, lineCount: 0, revenueFen: 0, cashFen: 0, wechatFen: 0, alipayFen: 0,
        costFen: 0, grossFen: 0, discountFen: 0, giftCostFen: 0, giftQty: 0 } }));
    await db.orders.put(makeOrder('local-order', 1000, 's1'));
    await db.lines.put(makeLine('local-line', 'local-order', 'p1', 1, 1000));
    await db.outbox.clear();
    const incoming = makeBackup({ sessions: [makeSession('s1', { status: 'closed', closedAt: T0,
      updatedAt: '2026-11-02T00:00:00.000Z', summary: { orderCount: 99, lineCount: 99, revenueFen: 999,
        cashFen: 999, wechatFen: 0, alipayFen: 0, costFen: 999, grossFen: 0, discountFen: 0, giftCostFen: 0, giftQty: 0 } })] });
    const beforeLedger = { orders: await db.orders.toArray(), lines: await db.lines.toArray() };
    const first = await importMerge(parseBackup(JSON.stringify(incoming)));
    expect(first).toMatchObject({ ordersAdded: 0, linesAdded: 0, batchesAdded: 0, sessionsUpdated: 1 });
    const derived = (await db.sessions.get('s1'))!;
    expect(derived.summary).toEqual({ orderCount: 1, lineCount: 1, revenueFen: 1000, cashFen: 1000,
      wechatFen: 0, alipayFen: 0, costFen: 0, grossFen: 1000, discountFen: 0, giftCostFen: 0, giftQty: 0,
      voidedCount: 0, voidedFen: 0, uncoveredQty: 1 });
    expect({ orders: await db.orders.toArray(), lines: await db.lines.toArray() }).toEqual(beforeLedger);
    await db.outbox.clear();
    await importMerge(incoming);
    expect(await db.sessions.get('s1')).toEqual(derived);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each([false, true])('closed summary 扩展字段在 session-only 导入保留，已有场次=%s；重复无抖动且不修改输入', async (existing) => {
    await db.orders.put(makeOrder('local-order', 1000, 's1'));
    await db.lines.put(makeLine('local-line', 'local-order', 'p1', 1, 1000));
    if (existing) await db.sessions.put(makeSession('s1'));
    const staleSummary = { orderCount: 99, lineCount: 99, revenueFen: 999, cashFen: 999, wechatFen: 0,
      alipayFen: 0, costFen: 999, grossFen: 0, discountFen: 0, giftCostFen: 0, giftQty: 0,
      futureAudit: { retained: true, nested: ['source', { value: 7 }] } };
    const parsed = parseBackup(JSON.stringify(makeBackup({ sessions: [makeSession('s1', {
      status: 'closed', closedAt: T0, summary: staleSummary
    })] })));
    const original = structuredClone(parsed);
    expect(parsed.data.sessions[0].summary).toMatchObject({ futureAudit: staleSummary.futureAudit });
    await importMerge(parsed);
    const derived = (await db.sessions.get('s1'))!;
    expect(derived.summary).toMatchObject({ orderCount: 1, revenueFen: 1000, costFen: 0, futureAudit: staleSummary.futureAudit });
    expect(parsed).toEqual(original);
    await db.outbox.clear();
    const result = await importMerge(parsed);
    expect(result).toMatchObject({ sessionsAdded: 0, sessionsUpdated: 0 });
    expect(await db.sessions.get('s1')).toEqual(derived);
    expect(await db.outbox.count()).toBe(0);
    expect(parsed).toEqual(original);
  });

  it('合并新订单与行入队失败时回滚并集和派生快照', async () => {
    await db.sessions.put(makeSession('s1'));
    await closeSession('s1', '我');
    await db.outbox.clear();
    const before = await db.sessions.get('s1');
    const fail = () => { throw new Error('merge enqueue failed'); };
    db.outbox.hook('creating', fail);
    try {
      await expect(importMerge(makeBackup({ orders: [makeOrder('new', 500)], lines: [makeLine('new-line', 'new', 'p1', 1, 500)] }))).rejects.toThrow('merge enqueue failed');
    } finally { db.outbox.hook('creating').unsubscribe(fail); }
    expect(await db.orders.count()).toBe(0);
    expect(await db.lines.count()).toBe(0);
    expect(await db.sessions.get('s1')).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });

  it('已有订单的 incoming void 维持只增策略；同 ID 不传播修改', async () => {
    await db.orders.put(makeOrder('existing', 1000));
    await importMerge(makeBackup({ orders: [makeOrder('existing', 1000, 's1', { voided: true })] }));
    expect((await db.orders.get('existing'))?.voided).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });

  it.each(['variant', 'wrong-total', 'wrong-manifest', 'foreign-id', 'new-parent-collision', 'missing-parent', 'partial-repair', 'duplicate-manifest'] as const)(
    '不兼容订单并集 %s 原子拒绝，保留所有本机数据与 outbox', async (shape) => {
      await db.orders.put(makeOrder('existing', 1000, 's1', { lineIds: ['old'] }));
      await db.lines.put(makeLine('old', 'existing', 'p1', 1, 1000));
      await db.outbox.put({ id: 'order:existing', kind: 'order', recordId: 'existing', op: 'upsert', queuedAt: 1 });
      let incoming = makeBackup({ products: [makeProduct('new-product')], batches: [makeBatch('new-batch', 'p1', 1, 100)] });
      if (shape === 'variant') incoming.data = { ...incoming.data, orders: [makeOrder('existing', 500, 's1', { lineIds: ['new'] })], lines: [makeLine('new', 'existing', 'p1', 1, 500)] };
      if (shape === 'wrong-total') incoming.data = { ...incoming.data, orders: [makeOrder('new-order', 1000)], lines: [makeLine('new', 'new-order', 'p1', 1, 500)] };
      if (shape === 'wrong-manifest') incoming.data = { ...incoming.data, orders: [makeOrder('new-order', 500, 's1', { lineIds: ['missing'] })], lines: [makeLine('new', 'new-order', 'p1', 1, 500)] };
      if (shape === 'foreign-id') incoming.data = { ...incoming.data, orders: [makeOrder('new-order', 1000, 's1', { lineIds: ['old'] })], lines: [makeLine('old', 'new-order', 'p1', 1, 1000)] };
      if (shape === 'new-parent-collision') incoming.data = { ...incoming.data, orders: [makeOrder('new-order', 500)], lines: [makeLine('old', 'new-order', 'p1', 1, 500)] };
      if (shape === 'missing-parent') incoming.data.lines = [makeLine('orphan', 'absent', 'p1', 1, 500)];
      if (shape === 'partial-repair') {
        await db.orders.put(makeOrder('repair', 1500, 's1', { lineIds: ['one', 'two'] }));
        incoming.data.lines = [makeLine('one', 'repair', 'p1', 1, 500)];
      }
      if (shape === 'duplicate-manifest') incoming.data = { ...incoming.data, orders: [makeOrder('new-order', 500, 's1', { lineIds: ['new', 'new'] })], lines: [makeLine('new', 'new-order', 'p1', 1, 500)] };
      const before = { data: (await exportBackup(DEVICE)).data, outbox: await db.outbox.toArray() };
      await expect(importMerge(parseBackup(JSON.stringify(incoming)))).rejects.toThrow('订单明细不一致');
      expect({ data: (await exportBackup(DEVICE)).data, outbox: await db.outbox.toArray() }).toEqual(before);
    }
  );

  it.each([true, false])('兼容缺行修复保留既有 header，manifest 存在=%s；重复导入无变化', async (manifest) => {
    const header = makeOrder('repair', 1500, 's1', manifest ? { lineIds: ['old', 'missing'] } : {});
    await db.orders.put(header);
    await db.lines.put(makeLine('old', 'repair', 'p1', 1, 1000));
    const backup = makeBackup({ orders: [makeOrder('repair', 9999)], lines: [makeLine('missing', 'repair', 'p1', 1, 500)] });
    const result = await importMerge(backup);
    expect(result.ordersAdded).toBe(0);
    expect(result.linesAdded).toBe(1);
    expect(await db.orders.get('repair')).toEqual(header);
    expect((await db.lines.where('orderId').equals('repair').toArray()).map((row) => row.id).sort()).toEqual(['missing', 'old']);
    await db.outbox.clear();
    await importMerge(backup);
    expect(await db.outbox.count()).toBe(0);
  });
  it('流水只增：同 id 订单/明细/批次不覆盖，新 id 才追加', async () => {
    await db.orders.put(makeOrder('o1', 1000));
    await db.lines.put(makeLine('l1', 'o1', 'p1', 1, 1000));
    await db.batches.put(makeBatch('b1', 'p1', 5, 100));

    const result = await importMerge(
      makeBackup({
        orders: [makeOrder('o1', 9999), makeOrder('o2', 500)],
        lines: [makeLine('l1', 'o1', 'p1', 99, 9999), makeLine('l2', 'o2', 'p1', 1, 500)],
        batches: [makeBatch('b1', 'p1', 999, 9), makeBatch('b2', 'p1', 2, 200)]
      })
    );

    expect(result.ordersAdded).toBe(1);
    expect(result.linesAdded).toBe(1);
    expect(result.batchesAdded).toBe(1);
    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);
    expect((await db.lines.get('l1'))?.qtyBase).toBe(1);
    expect((await db.batches.get('b1'))?.qtyBase).toBe(5);
    expect(await db.orders.get('o2')).toBeTruthy();
    expect(await db.lines.get('l2')).toBeTruthy();
    expect(await db.batches.get('b2')).toBeTruthy();
  });

  it.each([
    ['status', { ...makeSession('unknown'), status: 'future-state' }],
    ['missing status', (() => { const row = JSON.parse(JSON.stringify(makeSession('absent'))); delete row.status; return row; })()],
    ['closedAt', makeSession('no-close', { status: 'closed' })]
  ])('raw JSON with invalid session %s rejects the entire import before writes', async (_field, badSession) => {
    const before = { data: (await exportBackup(DEVICE)).data, outbox: await db.outbox.toArray() };
    const raw = JSON.stringify(makeBackup({ products: [makeProduct('must-not-add')], sessions: [badSession as never] }));
    expect(() => parseBackup(raw)).toThrow(/sessions.*(status|closedAt).*本机原数据已保留/);
    expect({ data: (await exportBackup(DEVICE)).data, outbox: await db.outbox.toArray() }).toEqual(before);
  });

  it('JSON Infinity numeric field is rejected with table and field identified', () => {
    const raw = JSON.stringify(makeBackup({ products: [makeProduct('infinite', { priceList: Number.POSITIVE_INFINITY })] }));
    expect(() => parseBackup(raw)).toThrow(/products.*priceList.*本机原数据已保留/);
  });

  it('商品按 updatedAt 新者胜；相同或更旧不写', async () => {
    await db.products.bulkPut([
      makeProduct('p1', { updatedAt: '2026-11-01T00:00:00.000Z' }),
      makeProduct('p3', { updatedAt: '2026-12-01T00:00:00.000Z' }),
      makeProduct('p4', { updatedAt: '2026-11-05T00:00:00.000Z' })
    ]);

    const result = await importMerge(
      makeBackup({
        products: [
          makeProduct('p1', { name: '新名字', updatedAt: '2026-11-02T00:00:00.000Z' }),
          makeProduct('p2', { updatedAt: '2026-11-02T00:00:00.000Z' }),
          makeProduct('p3', { name: '更旧', updatedAt: '2026-11-01T00:00:00.000Z' }),
          makeProduct('p4', { name: '一样新', updatedAt: '2026-11-05T00:00:00.000Z' })
        ]
      })
    );

    expect(result.productsAdded).toBe(1);
    expect(result.productsUpdated).toBe(1);
    expect(result.productsKept).toBe(2);
    expect((await db.products.get('p1'))?.name).toBe('新名字');
    expect((await db.products.get('p3'))?.name).not.toBe('更旧');
    expect((await db.products.get('p4'))?.name).not.toBe('一样新');
  });

  it('设置导入跳过本机身份与操作人，其余覆盖', async () => {
    await db.settings.put({ key: 'deviceId', value: 'local' });
    await db.settings.put({ key: 'operatorA', value: '本机' });

    const result = await importMerge(
      makeBackup({
        settings: [
          { key: 'deviceId', value: 'other' },
          { key: 'operatorA', value: '对方' },
          { key: 'expiryWarnDays', value: '7' }
        ]
      })
    );

    expect(result.settingsImported).toBe(1);
    expect((await db.settings.get('deviceId'))?.value).toBe('local');
    expect((await db.settings.get('operatorA'))?.value).toBe('本机');
    expect((await db.settings.get('expiryWarnDays'))?.value).toBe('7');
  });

  it('导入不覆盖本机 operatorSelf（本机身份键）', async () => {
    await db.settings.put({ key: 'operatorSelf', value: '001' });

    const result = await importMerge(
      makeBackup({
        settings: [
          { key: 'operatorSelf', value: '999' },
          { key: 'expiryWarnDays', value: '7' }
        ]
      })
    );

    expect(result.settingsImported).toBe(1);
    expect((await db.settings.get('operatorSelf'))?.value).toBe('001');
    expect((await db.settings.get('expiryWarnDays'))?.value).toBe('7');
  });
});

describe('场次合并', () => {
  it('mergeSessionPair：closed 优先，patchedCount 取 max', () => {
    const open = makeSession('s1', {
      status: 'open',
      updatedAt: '2026-11-02T00:00:00.000Z',
      patchedCount: 1
    });
    const closed = makeSession('s1', {
      status: 'closed',
      updatedAt: '2026-11-01T00:00:00.000Z',
      patchedCount: 4
    });
    const merged = mergeSessionPair(open, closed);
    expect(merged.status).toBe('closed');
    expect(merged.patchedCount).toBe(4);

    const newer = mergeSessionPair(
      makeSession('s1', { status: 'closed', updatedAt: '2026-11-02T00:00:00.000Z', patchedCount: 2 }),
      makeSession('s1', { status: 'closed', updatedAt: '2026-11-01T00:00:00.000Z', patchedCount: 5 })
    );
    expect(newer.updatedAt).toBe('2026-11-02T00:00:00.000Z');
    expect(newer.patchedCount).toBe(5);
  });

  it('importMerge 走 mergeSessionPair：本地 open 不被远端 open 覆盖为 closed 之外的状态', async () => {
    await db.sessions.put(
      makeSession('s1', { status: 'open', patchedCount: 1, updatedAt: '2026-11-02T00:00:00.000Z' })
    );

    const result = await importMerge(
      makeBackup({
        sessions: [
          makeSession('s1', {
            status: 'closed',
            patchedCount: 4,
            updatedAt: '2026-11-01T00:00:00.000Z',
            closedAt: '2026-11-01T12:00:00.000Z'
          })
        ]
      })
    );

    expect(result.sessionsUpdated).toBe(1);
    const session = await db.sessions.get('s1');
    expect(session?.status).toBe('closed');
    expect(session?.patchedCount).toBe(4);
  });
});

describe('replaceAll / exportBackup / parseBackup', () => {
  it('replaceAll 整库替换后可读回，旧数据被清掉', async () => {
    await db.products.put(makeProduct('old'));
    await db.orders.put(makeOrder('old-order', 1));
    await db.settings.put({ key: 'k', value: 'old' });

    const file = makeBackup({
      products: [makeProduct('new')],
      orders: [makeOrder('new-order', 800, 's-new')],
      lines: [makeLine('new-line', 'new-order', 'new', 1, 800)],
      sessions: [makeSession('s-new')]
    });
    await replaceAll(file);

    expect(await db.products.count()).toBe(1);
    expect((await db.products.toArray())[0].id).toBe('new');
    expect(await db.orders.get('old-order')).toBeUndefined();
    expect((await db.orders.get('new-order'))?.totalFen).toBe(800);
    expect(await db.lines.count()).toBe(1);
    expect(await db.sessions.count()).toBe(1);
  });

  it('opening batch 经导出、JSON 回读、importMerge 到空本机库后保留来源、数量、零成本和生效时间', async () => {
    await db.batches.put({
      ...makeBatch('opening-backup', 'p1', 37, 0, '2026-12-05'),
      origin: 'opening', createdAt: '2026-12-05T10:00:00.000Z'
    });

    const file = await exportBackup(DEVICE);
    const parsed = parseBackup(JSON.stringify(file));

    for (const batches of [file.data.batches, parsed.data.batches]) {
      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({
        id: 'opening-backup', origin: 'opening', qtyBase: 37, unitCostFen: 0,
        createdAt: '2026-12-05T10:00:00.000Z'
      });
    }
    expect(file.version).toBe(2);

    // 清空源账本后走真实导入路径，不能只检查 JSON，也不能被「同 id 跳过」假装恢复成功。
    await resetDb();
    expect(await db.batches.get('opening-backup')).toBeUndefined();
    const result = await importMerge(parsed);

    expect(result.batchesAdded).toBe(1);
    expect(await db.batches.count()).toBe(1);
    expect(await db.batches.get('opening-backup')).toMatchObject({
      id: 'opening-backup', productId: 'p1', origin: 'opening', qtyBase: 37, unitCostFen: 0,
      createdAt: '2026-12-05T10:00:00.000Z'
    });
    expect(await db.batches.get('opening-backup')).toEqual(file.data.batches[0]);
    expect(await db.outbox.get('batch:opening-backup')).toMatchObject({
      kind: 'batch', recordId: 'opening-backup', op: 'upsert'
    });
  });

  it('exportBackup 导出当前库；parseBackup 可回读且拒绝非法文件', async () => {
    await db.products.put(makeProduct('p1'));
    await db.orders.put(makeOrder('o1', 1000));

    const file = await exportBackup(DEVICE);
    expect(file.app).toBe('yanhuo-erp');
    expect(file.version).toBe(2);
    expect(file.deviceId).toBe(DEVICE);
    expect(file.data.products).toHaveLength(1);
    expect(file.data.orders).toHaveLength(1);

    const parsed = parseBackup(JSON.stringify(file));
    expect(parsed.data.orders[0].id).toBe('o1');

    const minimal = parseBackup(
      JSON.stringify({ app: 'yanhuo-erp', data: { products: [], orders: [] } })
    );
    expect(minimal.data.sessions).toEqual([]);
    expect(minimal.version).toBe(1);

    expect(() => parseBackup('{}')).toThrow('不是本工具导出的备份文件');
    expect(() => parseBackup(JSON.stringify({ app: 'yanhuo-erp', data: {} }))).toThrow(
      '备份文件结构不完整'
    );
  });
});