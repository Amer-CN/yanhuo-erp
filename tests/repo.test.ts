import { beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { fifoAllocate, inventoryMap, sessionReport } from '../src/db/calc';
import { db } from '../src/db/db';
import {
  addPatchedRecord,
  clearAllData,
  closeSession,
  createAdjustment,
  createBatch,
  createOpeningStock,
  createProduct,
  deleteBatch,
  deleteProduct,
  deleteRecord,
  ensureBootstrapSettings,
  ensureDeviceId,
  getAllSettings,
  getOpenSession,
  getSetting,
  loadAll,
  refreshSessionSummary,
  reopenSession,
  restoreOrder,
  saveRecord,
  setSetting,
  updateProduct,
  updateRecord,
  voidOrder,
  undoPatchedRecord,
  type RecordInput,
  type RecordLineInput
} from '../src/db/repo';
import { SETTING_KEYS } from '../src/db/types';
import { DEVICE, makeBatch, makeLine, makeOrder, makeSession, makeProduct, resetDb, T0 } from './helpers';
import { importMerge, parseBackup } from '../src/db/merge';

function line(amountFen: number, overrides: Partial<RecordLineInput> = {}): RecordLineInput {
  return {
    productId: 'p1',
    qtyBase: 1,
    unit: 'base',
    qty: 1,
    listUnitPriceFen: amountFen,
    unitPriceFen: amountFen,
    amountFen,
    ...overrides
  };
}

function input(lines: RecordLineInput[], overrides: Partial<RecordInput> = {}): RecordInput {
  return { deviceId: DEVICE, operator: '我', payMethod: 'cash', lines, ...overrides };
}

beforeEach(async () => {
  await resetDb();
  await db.products.put(makeProduct('p1'));
});

describe('saveRecord', () => {
  it('新建自动开一场，金额=明细之和，outbox 有 order + 每条 line', async () => {
    await db.products.put(makeProduct('p2'));
    const order = await saveRecord(input([line(1800), line(500, { productId: 'p2', qtyBase: 2 })]));

    expect(order.sessionId).toBeTruthy();
    const session = await getOpenSession(DEVICE);
    expect(session?.id).toBe(order.sessionId);
    expect(order.totalFen).toBe(2300);

    const lines = await db.lines.where('orderId').equals(order.id).toArray();
    expect(lines).toHaveLength(2);
    expect(await db.outbox.get(`order:${order.id}`)).toMatchObject({ kind: 'order', op: 'upsert' });
    for (const l of lines) {
      expect(await db.outbox.get(`line:${l.id}`)).toMatchObject({ kind: 'line', op: 'upsert' });
    }
  });

  it('已结账场次抛 SESSION_CLOSED', async () => {
    const order = await saveRecord(input([line(1000)]));
    await closeSession(order.sessionId as string, '我');

    await expect(
      saveRecord(input([line(1000)], { sessionId: order.sessionId }))
    ).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('同一 commandId 并发提交只落一单与一组 outbox 记录', async () => {
    const command = { ...input([line(1800)]), commandId: 'sale-command-concurrent' };

    const [first, retry] = await Promise.all([saveRecord(command), saveRecord(command)]);
    const queueAfterConcurrentSubmit = await db.outbox.toArray();
    const stableRetry = await saveRecord(command);

    expect(stableRetry.id).toBe(first.id);
    expect(await db.outbox.toArray()).toEqual(queueAfterConcurrentSubmit);
    expect(first.id).toBe('sale-command-concurrent');
    expect(retry.id).toBe(first.id);
    expect(await db.orders.count()).toBe(1);
    const persistedLines = await db.lines.where('orderId').equals(first.id).toArray();
    expect(persistedLines).toHaveLength(1);
    const orderAndLineIds = new Set([first.id, ...persistedLines.map((line) => line.id)]);
    expect((await db.outbox.toArray()).filter((row) => orderAndLineIds.has(row.recordId))).toHaveLength(2);
  });

  it('相同 commandId 的不同销售内容被拒绝且账本与发件箱保持原样', async () => {
    const original = { ...input([line(1800)]), commandId: 'sale-command-changed' };
    const saved = await saveRecord(original);
    const before = {
      orders: await db.orders.toArray(),
      lines: await db.lines.toArray(),
      sessions: await db.sessions.toArray(),
      outbox: await db.outbox.toArray()
    };

    await expect(saveRecord({ ...original, lines: [line(2400)] })).rejects.toThrow(/command|提交|内容/);

    expect(await db.orders.toArray()).toEqual(before.orders);
    expect(await db.lines.toArray()).toEqual(before.lines);
    expect(await db.sessions.toArray()).toEqual(before.sessions);
    expect(await db.outbox.toArray()).toEqual(before.outbox);
    expect((await db.orders.get(saved.id))?.totalFen).toBe(1800);
  });

  it('相同 commandId 的支付方式变更也被拒绝且保留账本状态', async () => {
    const original = { ...input([line(1800)]), commandId: 'sale-command-payment' };
    await saveRecord(original);
    const before = {
      orders: await db.orders.toArray(),
      lines: await db.lines.toArray(),
      sessions: await db.sessions.toArray(),
      outbox: await db.outbox.toArray()
    };

    await expect(saveRecord({ ...original, payMethod: 'wechat' })).rejects.toThrow(/command|提交|内容/);

    expect(await db.orders.toArray()).toEqual(before.orders);
    expect(await db.lines.toArray()).toEqual(before.lines);
    expect(await db.sessions.toArray()).toEqual(before.sessions);
    expect(await db.outbox.toArray()).toEqual(before.outbox);
  });

  it('补记用同一 commandId 重试不重复订单或 patchedCount', async () => {
    const firstOrder = await saveRecord(input([line(500)]));
    const sessionId = firstOrder.sessionId as string;
    await closeSession(sessionId, '我');
    const command: RecordInput & { sessionId: string; commandId: string } = {
      ...input([line(700)]), sessionId, commandId: 'patch-command-retry'
    };

    const first = await addPatchedRecord(command);
    const retry = await addPatchedRecord(command);

    expect(retry.id).toBe(first.id);
    expect(await db.orders.where('id').equals(first.id).count()).toBe(1);
    expect(await db.lines.where('orderId').equals(first.id).count()).toBe(1);
    expect((await db.sessions.get(sessionId))?.patchedCount).toBe(1);
  });

  it('空明细 / 数量 / 金额 / 0 元非赠品各有明确错误码', async () => {
    await expect(saveRecord(input([]))).rejects.toMatchObject({ code: 'EMPTY_LINES' });
    await expect(saveRecord(input([line(100, { qtyBase: 0 })]))).rejects.toMatchObject({
      code: 'INVALID_QTY'
    });
    await expect(saveRecord(input([line(-1)]))).rejects.toMatchObject({ code: 'INVALID_AMOUNT' });
    await expect(saveRecord(input([line(0)]))).rejects.toMatchObject({
      code: 'ZERO_AMOUNT_NOT_GIFT'
    });

    // 赠品允许 0 元
    const gift = await saveRecord(input([line(0, { gift: true })]));
    expect(gift.totalFen).toBe(0);
    const giftLine = (await db.lines.where('orderId').equals(gift.id).toArray())[0];
    expect(giftLine.gift).toBe(true);
    expect(giftLine.amountFen).toBe(0);
  });
});

describe('updateRecord / deleteRecord', () => {
  it('删除本机不存在的订单保持 no-op，不制造远端 tombstone', async () => {
    await deleteRecord('absent-local');
    expect(await db.orders.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
  it('编辑整组替换明细，旧 line 入队 delete，totalFen 重算', async () => {
    await db.products.put(makeProduct('p2'));
    const order = await saveRecord(input([line(1800)]));
    const oldLines = await db.lines.where('orderId').equals(order.id).toArray();
    expect(oldLines).toHaveLength(1);

    const updated = await updateRecord(
      order.id,
      input([line(1000), line(500, { productId: 'p2', qtyBase: 2 })])
    );

    expect(updated.totalFen).toBe(1500);
    const newLines = await db.lines.where('orderId').equals(order.id).toArray();
    expect(newLines).toHaveLength(2);
    expect(newLines.reduce((s, l) => s + l.amountFen, 0)).toBe(1500);
    expect(await db.outbox.get(`line:${oldLines[0].id}`)).toMatchObject({ op: 'delete' });
    for (const l of newLines) {
      expect(await db.outbox.get(`line:${l.id}`)).toMatchObject({ op: 'upsert' });
    }
  });

  it('open 场次可删；closed 场次删除抛 SESSION_CLOSED', async () => {
    const open = await saveRecord(input([line(1000)]));
    await deleteRecord(open.id);
    expect(await db.orders.get(open.id)).toBeUndefined();
    expect(await db.lines.where('orderId').equals(open.id).count()).toBe(0);
    expect(await db.outbox.get(`order:${open.id}`)).toMatchObject({ op: 'delete' });

    const closed = await saveRecord(input([line(1000)]));
    await closeSession(closed.sessionId as string, '我');
    await expect(deleteRecord(closed.id)).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect(await db.orders.get(closed.id)).toBeTruthy();
  });
});

describe('voidOrder / restoreOrder', () => {
  it.each(['void', 'restore'] as const)('%s 保留在提交前竞争编辑写入的新金额、备注与明细清单', async (action) => {
    const order = await saveRecord(input([line(1000)]));
    if (action === 'restore') await voidOrder(order.id);
    const original = db.transaction.bind(db);
    let calls = 0;
    let edited: Awaited<ReturnType<typeof updateRecord>> | undefined;
    const spy = vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      if (++calls === 2) {
        spy.mockRestore();
        return Dexie.Promise.resolve(updateRecord(order.id, input([line(2300)], { note: 'newer edit' })))
          .then((result) => { edited = result; return Reflect.apply(original, db, args); });
      }
      return Reflect.apply(original, db, args);
    });
    await (action === 'void' ? voidOrder(order.id) : restoreOrder(order.id));
    const current = await db.orders.get(order.id);
    expect(edited).toBeDefined();
    expect(current).toMatchObject({ totalFen: 2300, note: 'newer edit', lineIds: edited!.lineIds });
    expect(current?.voided).toBe(action === 'void' ? true : undefined);
    expect((await db.lines.where('orderId').equals(order.id).toArray()).map((row) => row.id)).toEqual(current?.lineIds);
  });

  it.each(['void', 'restore'] as const)('%s 次生明细读取失败仍报告主订单提交成功', async (action) => {
    const order = await saveRecord(input([line(1000)]));
    if (action === 'restore') await voidOrder(order.id);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.spyOn(db.lines, 'where').mockImplementation(() => {
      throw new Error('secondary line read failed');
    });
    try { await expect(action === 'void' ? voidOrder(order.id) : restoreOrder(order.id)).resolves.toBeUndefined(); }
    finally { spy.mockRestore(); warn.mockRestore(); }
    expect((await db.orders.get(order.id))?.voided).toBe(action === 'void' ? true : undefined);
    expect(await db.outbox.get(`order:${order.id}`)).toMatchObject({ op: 'upsert' });
  });

  it.each(['void', 'restore'] as const)('%s 入队失败回滚最新订单与标志', async (action) => {
    const order = await saveRecord(input([line(1000)]));
    if (action === 'restore') await voidOrder(order.id);
    await db.outbox.clear();
    const before = await db.orders.get(order.id);
    const fail = () => { throw new Error('flag enqueue failed'); };
    db.outbox.hook('creating', fail);
    try { await expect(action === 'void' ? voidOrder(order.id) : restoreOrder(order.id)).rejects.toThrow('flag enqueue failed'); }
    finally { db.outbox.hook('creating').unsubscribe(fail); }
    expect(await db.orders.get(order.id)).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each(['void', 'restore'] as const)('%s 丢失的订单不创建发件箱残留', async (action) => {
    await (action === 'void' ? voidOrder('missing') : restoreOrder('missing'));
    expect(await db.orders.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
  it('作废/恢复切换 voided，库存与报表随之变化', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 100));
    const order = await saveRecord(input([line(2000, { qtyBase: 2 })], { payMethod: 'cash' }));

    const load = async () => {
      const [batches, orders, lines, adjustments] = await Promise.all([
        db.batches.toArray(),
        db.orders.toArray(),
        db.lines.toArray(),
        db.adjustments.toArray()
      ]);
      return {
        inventory: inventoryMap(batches, orders, lines, adjustments).get('p1'),
        summary: sessionReport(
          order.sessionId as string,
          orders,
          lines,
          fifoAllocate(batches, orders, lines)
        )
      };
    };

    expect((await load()).inventory).toBe(8);
    expect((await load()).summary.orderCount).toBe(1);

    await voidOrder(order.id);
    expect((await db.orders.get(order.id))?.voided).toBe(true);
    expect((await load()).inventory).toBe(10);
    expect((await load()).summary.orderCount).toBe(0);
    expect((await load()).summary.revenueFen).toBe(0);

    await restoreOrder(order.id);
    expect((await db.orders.get(order.id))?.voided).toBeUndefined();
    expect((await load()).inventory).toBe(8);
    expect((await load()).summary.revenueFen).toBe(2000);
  });

  it('已结账场次作废/恢复会重算快照；open 场次不写快照', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 100));
    const order = await saveRecord(input([line(2000, { qtyBase: 2 })]));
    const sessionId = order.sessionId as string;

    // open 场次：报表实时算，不落快照
    await voidOrder(order.id);
    expect((await db.sessions.get(sessionId))?.summary).toBeUndefined();
    await restoreOrder(order.id);
    expect((await db.sessions.get(sessionId))?.summary).toBeUndefined();

    const closed = await closeSession(sessionId, '我');
    expect(closed.summary).toMatchObject({ orderCount: 1, revenueFen: 2000 });

    await voidOrder(order.id);
    const voided = await db.sessions.get(sessionId);
    expect(voided?.summary?.revenueFen).toBe(0);
    expect(voided?.summary?.orderCount).toBe(0);

    await restoreOrder(order.id);
    const restored = await db.sessions.get(sessionId);
    expect(restored?.summary?.revenueFen).toBe(2000);
    expect(restored?.summary?.orderCount).toBe(1);
  });
});

describe('跨场次 FIFO 快照', () => {
  it('快照预计算后竞争 reopen 不会被陈旧 whole-session 写回复活', async () => {
    await db.batches.put(makeBatch('late', 'p1', 1, 300, '2026-11-02'));
    const order = await saveRecord(input([line(1000)]));
    const closed = await closeSession(order.sessionId!, '我');
    let summaryTransactions = 0;
    let interposed = false;
    const original = db.transaction.bind(db);
    let reopenCommitted = false;
    // Match the summary commit by its table scope, not a fragile count of every
    // control-plane/read/write transaction. Older source used the narrow three-table
    // writer; the hardened path reads the whole ledger in its combined transaction.
    const spy = vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      const [mode, tables] = args;
      const summaryCommit = mode === 'rw' && Array.isArray(tables) &&
        tables.includes(db.sessions) && tables.includes(db.outbox) && tables.includes(db.syncMeta) &&
        (tables.length === 3 || (tables.includes(db.orders) && tables.includes(db.lines) && tables.includes(db.batches)));
      if (summaryCommit && !interposed) {
        interposed = true;
        summaryTransactions++;
        return Dexie.Promise.resolve(reopenSession(closed.id)).then(async () => {
          const current = await db.sessions.get(closed.id);
          expect(current?.status).toBe('open');
          expect(current?.summary).toBeUndefined();
          reopenCommitted = true;
          return Reflect.apply(original, db, args);
        });
      }
      return Reflect.apply(original, db, args);
    });
    try {
      await createBatch({ productId: 'p1', qtyBase: 1, unitCostFen: 100, receivedAt: '2026-11-01' }, DEVICE);
    } finally {
      spy.mockRestore();
    }
    expect(summaryTransactions).toBe(1);
    expect(reopenCommitted).toBe(true);
    const current = await db.sessions.get(closed.id);
    expect(current?.status).toBe('open');
    expect(current?.summary).toBeUndefined();
  });
  // 删除/作废早单释放 100 分的货，后场从 300 分改扣 100 分；恢复则反向。
  it.each(['void', 'restore', 'update', 'delete', 'undo'] as const)('%s 早单后更新其他已结账场次', async (action) => {
    await db.products.put(makeProduct('p2'));
    await db.batches.bulkPut([makeBatch('cheap', 'p1', 1, 100), makeBatch('dear', 'p1', 2, 300, '2026-11-02')]);
    await db.sessions.bulkPut([makeSession('early'), makeSession('later'), makeSession('unrelated')]);
    await db.orders.bulkPut([
      makeOrder('early-order', 1000, 'early', { createdAt: '2026-11-01T09:00:00Z', ...(action === 'restore' ? { voided: true } : {}) }),
      makeOrder('later-order', 1000, 'later', { createdAt: '2026-11-02T09:00:00Z' }),
      makeOrder('other-order', 1000, 'unrelated', { createdAt: '2026-11-03T09:00:00Z' })
    ]);
    await db.lines.bulkPut([makeLine('early-line', 'early-order', 'p1', 1, 1000), makeLine('later-line', 'later-order', 'p1', 1, 1000), makeLine('other-line', 'other-order', 'p2', 1, 1000)]);
    if (action === 'void' || action === 'restore' || action === 'undo') await closeSession('early', '我');
    await closeSession('later', '我');
    const untouched = await closeSession('unrelated', '我');
    expect((await db.sessions.get('later'))?.summary?.costFen).toBe(action === 'restore' ? 100 : 300);
    await db.outbox.clear();
    if (action === 'void') await voidOrder('early-order');
    if (action === 'restore') await restoreOrder('early-order');
    if (action === 'update') await updateRecord('early-order', input([line(1000, { productId: 'p2' })]));
    if (action === 'delete') await deleteRecord('early-order');
    if (action === 'undo') await undoPatchedRecord('early-order'); // identity is the existing API contract
    expect((await db.sessions.get('later'))?.summary?.costFen).toBe(action === 'restore' ? 300 : 100);
    expect(await db.outbox.get('session:later')).toMatchObject({ op: 'upsert' });
    expect(await db.sessions.get('unrelated')).toEqual(untouched);
    expect(await db.outbox.get('session:unrelated')).toBeUndefined();
  });

  it.each(['save', 'patch'] as const)('%s 实际时间早于其他设备后场时也重排后场成本', async (action) => {
    await db.batches.bulkPut([makeBatch('cheap', 'p1', 1, 100), makeBatch('dear', 'p1', 2, 300, '2026-11-02')]);
    await db.sessions.bulkPut([makeSession('early'), makeSession('later', { deviceId: 'other' })]);
    await db.orders.put(makeOrder('later-order', 1000, 'later', { createdAt: '2026-12-02T00:00:00Z' }));
    await db.lines.put(makeLine('later-line', 'later-order', 'p1', 1, 1000));
    await closeSession('later', '我');
    if (action === 'patch') await closeSession('early', '我');
    expect((await db.sessions.get('later'))?.summary?.costFen).toBe(100);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
      const record = input([line(1000)], { sessionId: 'early' });
      if (action === 'save') await saveRecord(record);
      else await addPatchedRecord({ ...record, sessionId: 'early' });
      expect((await db.sessions.get('later'))?.summary?.costFen).toBe(300);
    } finally { vi.useRealTimers(); }
  });
});

describe('closeSession', () => {
  it('写 summary 并标记 closed；重复结账抛 ALREADY_CLOSED', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 100));
    const order = await saveRecord(input([line(1800)]));

    const closed = await closeSession(order.sessionId as string, '老板娘');
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toBeTruthy();
    expect(closed.closedBy).toBe('老板娘');
    expect(closed.summary).toMatchObject({
      orderCount: 1,
      revenueFen: 1800,
      costFen: 100,
      grossFen: 1700
    });
    expect(await getOpenSession(DEVICE)).toBeUndefined();

    await expect(closeSession(order.sessionId as string, '我')).rejects.toMatchObject({
      code: 'ALREADY_CLOSED'
    });
  });
});

describe('addPatchedRecord / refreshSessionSummary', () => {
  it('撤销补记与另一笔补记竞争时保留新单及其计数', async () => {
    const base = await saveRecord(input([line(1000)]));
    await closeSession(base.sessionId!, '我');
    const patch = await addPatchedRecord({ ...input([line(200)]), sessionId: base.sessionId! });
    const original = db.transaction.bind(db);
    let calls = 0;
    const spy = vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      if (++calls === 2) {
        spy.mockRestore();
        return Dexie.Promise.resolve(addPatchedRecord({ ...input([line(300)]), sessionId: base.sessionId! }))
          .then(() => Reflect.apply(original, db, args));
      }
      return Reflect.apply(original, db, args);
    });
    await undoPatchedRecord(patch.id);
    expect(await db.orders.count()).toBe(2);
    expect(await db.sessions.get(base.sessionId!)).toMatchObject({ patchedCount: 1, summary: { orderCount: 2, revenueFen: 1300 } });
  });

  it('撤销补记入队失败时订单、明细、计数与快照一起回滚', async () => {
    const base = await saveRecord(input([line(1000)]));
    await closeSession(base.sessionId!, '我');
    const patch = await addPatchedRecord({ ...input([line(200)]), sessionId: base.sessionId! });
    await db.outbox.clear();
    const before = { orders: await db.orders.toArray(), lines: await db.lines.toArray(), session: await db.sessions.get(base.sessionId!) };
    const fail = () => { throw new Error('undo enqueue failed'); };
    db.outbox.hook('creating', fail);
    try { await expect(undoPatchedRecord(patch.id)).rejects.toThrow('undo enqueue failed'); }
    finally { db.outbox.hook('creating').unsubscribe(fail); }
    expect({ orders: await db.orders.toArray(), lines: await db.lines.toArray(), session: await db.sessions.get(base.sessionId!) }).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });

  it('并发撤销两笔补记读取最新计数与账本，不丢失另一笔删除', async () => {
    const base = await saveRecord(input([line(1000)]));
    await closeSession(base.sessionId!, '我');
    const first = await addPatchedRecord({ ...input([line(200)]), sessionId: base.sessionId! });
    const second = await addPatchedRecord({ ...input([line(300)]), sessionId: base.sessionId! });
    const original = db.transaction.bind(db);
    // assertWritable's readonly transaction is first; intercept the actual commit tx.
    let calls = 0;
    const spy = vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      calls++;
      if (calls === 2) {
        spy.mockRestore();
        return Dexie.Promise.resolve(undoPatchedRecord(second.id)).then(() => Reflect.apply(original, db, args));
      }
      return Reflect.apply(original, db, args);
    });
    await undoPatchedRecord(first.id);
    expect(await db.orders.count()).toBe(1);
    expect(await db.sessions.get(base.sessionId!)).toMatchObject({ patchedCount: 0, summary: { orderCount: 1, revenueFen: 1000 } });
  });
  it('真实旧 JSON 备份缺 patchedCount 时补记与撤销使用零基数', async () => {
    const legacy = makeSession('legacy', { status: 'closed', closedAt: T0 });
    const raw = JSON.parse(JSON.stringify(legacy));
    delete raw.patchedCount;
    await importMerge(parseBackup(JSON.stringify({ app: 'yanhuo-erp', version: 2, data: { products: [], orders: [], sessions: [raw] } })));
    const patch = await addPatchedRecord({ ...input([line(500)]), sessionId: 'legacy' });
    expect((await db.sessions.get('legacy'))?.patchedCount).toBe(1);
    await undoPatchedRecord(patch.id);
    expect((await db.sessions.get('legacy'))?.patchedCount).toBe(0);
  });

  it('旧 JSON 备份缺 patchedCount 时直接撤销补记不产生 NaN', async () => {
    const raw = JSON.parse(JSON.stringify(makeSession('legacy', { status: 'closed', closedAt: T0 })));
    delete raw.patchedCount;
    await importMerge(parseBackup(JSON.stringify({ app: 'yanhuo-erp', version: 2, data: {
      products: [], sessions: [raw], orders: [makeOrder('patch', 500, 'legacy')], lines: [makeLine('patch-line', 'patch', 'p1', 1, 500)]
    } })));
    await undoPatchedRecord('patch');
    expect((await db.sessions.get('legacy'))?.patchedCount).toBe(0);
  });
  it('补记只允许 closed：patchedCount 递增且 summary 更新', async () => {
    const order = await saveRecord(input([line(1800)]));
    const sessionId = order.sessionId as string;
    await closeSession(sessionId, '我');

    const first = await addPatchedRecord({
      ...input([line(500)], { payMethod: 'wechat' }),
      sessionId
    });
    expect(first.sessionId).toBe(sessionId);
    let session = await db.sessions.get(sessionId);
    expect(session?.patchedCount).toBe(1);
    expect(session?.summary?.revenueFen).toBe(2300);
    expect(session?.summary?.wechatFen).toBe(500);

    await addPatchedRecord({ ...input([line(200)]), sessionId });
    session = await db.sessions.get(sessionId);
    expect(session?.patchedCount).toBe(2);
    expect(session?.summary?.revenueFen).toBe(2500);

    const open = await saveRecord(input([line(300)]));
    await expect(
      addPatchedRecord({ ...input([line(100)]), sessionId: open.sessionId as string })
    ).rejects.toMatchObject({ code: 'NOT_CLOSED' });
  });

  it('refreshSessionSummary 重算并写回；场次不存在返回 undefined', async () => {
    const order = await saveRecord(input([line(1200)]));
    await updateRecord(order.id, input([line(1500)]));

    const summary = await refreshSessionSummary(order.sessionId as string);
    expect(summary?.revenueFen).toBe(1500);
    expect((await db.sessions.get(order.sessionId as string))?.summary?.revenueFen).toBe(1500);
    expect(await refreshSessionSummary('missing-session')).toBeUndefined();
  });
});

describe('createOpeningStock / 结转库存', () => {
  it('createOpeningStock 写入零成本 opening 批次并原子入队', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('legacy', 'p1', 3, 100));
    const clock = new Date(2026, 11, 5, 0, 1, 2, 3);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    try {
      const openingInput = {
        productId: 'p1',
        qtyBase: 8,
        unitCostFen: 999,
        receivedAt: '2000-01-01',
        createdAt: '2000-01-01T00:00:00.000Z',
        origin: 'purchase'
      };
      const batch = await createOpeningStock(openingInput, DEVICE);

      expect(batch).toMatchObject({
        productId: 'p1',
        qtyBase: 8,
        unitCostFen: 0,
        origin: 'opening',
        receivedAt: '2026-12-05',
        createdAt: clock.toISOString(),
        updatedAt: clock.toISOString(),
        deviceId: DEVICE
      });
      expect(await db.batches.get(batch.id)).toEqual(batch);
      const all = await loadAll();
      expect(inventoryMap(all.batches, all.orders, all.lines, all.adjustments).get('p1')).toBe(11);
      expect(await db.outbox.toArray()).toEqual([
        expect.objectContaining({
          id: `batch:${batch.id}`,
          kind: 'batch',
          recordId: batch.id,
          op: 'upsert'
        })
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('普通 createBatch 显式标记 purchase', async () => {
    const batch = await createBatch(
      { productId: 'p1', qtyBase: 10.9, unitCostFen: 12.6, receivedAt: '2026-11-01' },
      DEVICE
    );

    expect(batch).toMatchObject({
      origin: 'purchase',
      qtyBase: 10,
      unitCostFen: 13,
      receivedAt: '2026-11-01'
    });
    expect(await db.batches.get(batch.id)).toEqual(batch);
  });

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'createOpeningStock 拒绝非法数量 %s 且不写批次或 outbox',
    async (qtyBase) => {
      await expect(createOpeningStock({ productId: 'p1', qtyBase }, DEVICE)).rejects.toMatchObject({
        name: 'RecordError',
        code: 'INVALID_QTY'
      });
      expect(await db.batches.count()).toBe(0);
      expect(await db.outbox.count()).toBe(0);
    }
  );

  it('createOpeningStock 接受最大安全整数数量', async () => {
    const batch = await createOpeningStock({ productId: 'p1', qtyBase: Number.MAX_SAFE_INTEGER }, DEVICE);

    expect(batch.qtyBase).toBe(9007199254740991);
    expect((await db.batches.get(batch.id))?.qtyBase).toBe(9007199254740991);
    expect(await db.outbox.get(`batch:${batch.id}`)).toMatchObject({ op: 'upsert' });
  });

  it('createOpeningStock 入队失败时回滚批次并保留原有账本', async () => {
    await db.batches.put(makeBatch('legacy', 'p1', 3, 100));
    await db.outbox.put({ id: 'batch:legacy', kind: 'batch', recordId: 'legacy', op: 'upsert', queuedAt: 1 });
    const beforeBatches = await db.batches.toArray();
    const beforeOutbox = await db.outbox.toArray();
    const failEnqueue = () => {
      throw new Error('opening enqueue failed');
    };
    db.outbox.hook('creating', failEnqueue);
    try {
      await expect(createOpeningStock({ productId: 'p1', qtyBase: 8 }, DEVICE)).rejects.toThrow(
        'opening enqueue failed'
      );
    } finally {
      db.outbox.hook('creating').unsubscribe(failEnqueue);
    }

    expect(await db.batches.toArray()).toEqual(beforeBatches);
    expect(await db.outbox.toArray()).toEqual(beforeOutbox);
  });

  it('createOpeningStock 不重写结转生效前已结账的超卖快照', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('legacy', 'p1', 4, 100));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 开账前：这一场卖超，快照成本是兜底均价估出来的 600
      vi.setSystemTime(new Date(2026, 11, 2, 9, 0, 0, 0));
      const order = await saveRecord(input([line(6000, { qtyBase: 6 })]));
      const sessionId = order.sessionId as string;
      const closed = await closeSession(sessionId, '我');
      expect(closed.summary?.costFen).toBe(600);
      expect(await db.outbox.get(`session:${sessionId}`)).toBeTruthy();
      await db.outbox.clear();

      // 开账发生在所有销售之后：该场必须逐字节保留
      vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0, 0));
      const batch = await createOpeningStock({ productId: 'p1', qtyBase: 8 }, DEVICE);

      const after = await db.sessions.get(sessionId);
      expect(after).toEqual(closed);
      expect(after?.summary).toEqual(closed.summary);
      expect(after?.updatedAt).toBe(closed.updatedAt);
      // 没有重写快照的入队行；发件箱里只有新增的 opening 批次
      expect(await db.outbox.get(`session:${sessionId}`)).toBeUndefined();
      expect((await db.outbox.toArray()).map((row) => row.id)).toEqual([`batch:${batch.id}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('createOpeningStock 不重写与生效时刻同毫秒销售的历史场次', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('legacy', 'p1', 4, 100));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 销售与结转录入落在同一毫秒。fifo 的生效门槛是严格晚于（order.createdAt > batch.createdAt），
      // 所以这笔销售扣不到 opening、快照不可能变；重写它只会白造 updatedAt 抖动与发件箱行。
      vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0, 0));
      const order = await saveRecord(input([line(6000, { qtyBase: 6 })]));
      const sessionId = order.sessionId as string;
      const closed = await closeSession(sessionId, '我');
      expect(closed.summary?.costFen).toBe(600);
      await db.outbox.clear();

      const batch = await createOpeningStock({ productId: 'p1', qtyBase: 8 }, DEVICE);
      // 先证实边界成立：两者确实同一时刻，且该销售确实没消耗 opening
      expect(batch.createdAt).toBe(order.createdAt);
      const replay = await db.batches.toArray();
      const fifo = fifoAllocate(
        replay,
        await db.orders.toArray(),
        await db.lines.toArray()
      );
      expect(fifo.batchRemaining.get(batch.id)).toBe(8);

      const after = await db.sessions.get(sessionId);
      expect(after).toEqual(closed);
      expect(after?.summary).toEqual(closed.summary);
      expect(after?.updatedAt).toBe(closed.updatedAt);
      expect(await db.outbox.get(`session:${sessionId}`)).toBeUndefined();
      expect((await db.outbox.toArray()).map((row) => row.id)).toEqual([`batch:${batch.id}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('createOpeningStock 重算含生效后销售的已结账场次：opening 覆盖后成本归零', async () => {
    await db.products.put(makeProduct('p1'));
    // 普通进货到货日晚于结转录入日 → opening 排在它前面，销售应由零成本 opening 覆盖
    await db.batches.put(makeBatch('later-purchase', 'p1', 4, 100, '2026-12-06'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 5, 9, 0, 0, 0));
      const order = await saveRecord(input([line(6000, { qtyBase: 6 })]));
      const sessionId = order.sessionId as string;
      // 把销售挪到结转录入之后（模拟两台设备时钟偏差：本机结转的 createdAt 早于已结账销售），
      // 直接改库是为了绕开 saveRecord 的「当前时刻」；这笔销售已在本场结账范围内。
      await db.orders.put({ ...order, createdAt: '2026-12-05T12:00:00.000Z' });
      const closed = await closeSession(sessionId, '我');
      // 录入 opening 前只有 4 件进货：4×100 + 2×100 兜底 = 600
      expect(closed.summary?.costFen).toBe(600);
      await db.outbox.clear();

      vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0, 0));
      await createOpeningStock({ productId: 'p1', qtyBase: 8 }, DEVICE);

      const after = await db.sessions.get(sessionId);
      expect(after?.summary?.costFen).toBe(0);
      expect(after?.summary?.grossFen).toBe(6000);
      expect(after?.summary).not.toEqual(closed.summary);
      expect(after?.updatedAt).not.toBe(closed.updatedAt);
      expect(await db.outbox.get(`session:${sessionId}`)).toMatchObject({
        kind: 'session',
        recordId: sessionId,
        op: 'upsert'
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('opening 不得让尾采购误判库存充足：补录进货仍须恢复开账前场次的兜底成本', async () => {
    await db.products.put(makeProduct('p1'));
    // 开账前只有 1 件真实进货：12-02 卖 6 件的场次靠兜底均价记成本
    await db.batches.put(makeBatch('b1', 'p1', 1, 100, '2026-01-01'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 2, 9, 0, 0, 0));
      const order = await saveRecord(input([line(6000, { qtyBase: 6 })]));
      const sessionId = order.sessionId as string;
      const closed = await closeSession(sessionId, '我');
      // 1 件×100 + 5 件兜底×100 = 600，缺 5 件
      expect(closed.summary?.costFen).toBe(600);
      expect(closed.summary).toMatchObject({ uncoveredQty: 5 });
      await db.outbox.clear();

      // 12-05 录入 10 件零成本结转：开账前的销售扣不到它，快照不能变
      vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0, 0));
      await createOpeningStock({ productId: 'p1', qtyBase: 10 }, DEVICE);
      const afterOpening = await db.sessions.get(sessionId);
      expect(afterOpening?.summary?.costFen).toBe(600);
      expect(afterOpening?.summary).toMatchObject({ uncoveredQty: 5 });
      await db.outbox.delete(`session:${sessionId}`);

      // 12-06 补录一张 12-10 到货的普通尾进货。普通采购不受时间门槛限制，
      // 它仍然覆盖 12-02 的历史销售 → 真实重放 1×100 + 5×200 = 1100，缺口归零。
      // 若「进货量够卖」短路把 opening 也算进库存，就会误判为无需重算，快照停在 600/缺 5。
      vi.setSystemTime(new Date(2026, 11, 6, 10, 0, 0, 0));
      await createBatch(
        { productId: 'p1', qtyBase: 5, unitCostFen: 200, receivedAt: '2026-12-10' },
        DEVICE
      );

      const after = await db.sessions.get(sessionId);
      expect(after?.summary?.costFen).toBe(1100);
      expect(after?.summary).toMatchObject({ uncoveredQty: 0 });
      expect(after?.summary?.grossFen).toBe(4900);
      expect(await db.outbox.get(`session:${sessionId}`)).toMatchObject({
        kind: 'session',
        recordId: sessionId,
        op: 'upsert'
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('opening 后的普通尾采购没有成本影响时逐字保留所有已结账场次与 session outbox', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('later-purchase', 'p1', 20, 100, '2026-12-06'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-05T09:00:00.000Z'));
      const early = await saveRecord(input([line(1000, { qtyBase: 2 })]));
      const earlyClosed = await closeSession(early.sessionId as string, '我');
      expect(earlyClosed.summary?.costFen).toBe(200);

      vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
      await createOpeningStock({ productId: 'p1', qtyBase: 10 }, DEVICE);
      vi.setSystemTime(new Date('2026-12-05T11:00:00.000Z'));
      const later = await saveRecord(input([line(1000, { qtyBase: 2 })]));
      const laterClosed = await closeSession(later.sessionId as string, '我');
      expect(laterClosed.summary?.costFen).toBe(0);

      // 键顺序不是 summary 内容差异；同时覆盖已有待推送行和没有待推送行的场次。
      await db.sessions.put({
        ...earlyClosed,
        summary: Object.fromEntries(Object.entries(earlyClosed.summary!).reverse()) as typeof earlyClosed.summary
      });
      await db.outbox.delete(`session:${laterClosed.id}`);
      const beforeSessions = JSON.stringify(await db.sessions.toArray());
      const beforeSessionOutbox = JSON.stringify((await db.outbox.toArray()).filter((r) => r.kind === 'session'));

      vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
      const tail = await createBatch(
        { productId: 'p1', qtyBase: 5, unitCostFen: 900, receivedAt: '2026-12-10' },
        DEVICE
      );

      expect(JSON.stringify(await db.sessions.toArray())).toBe(beforeSessions);
      expect(JSON.stringify((await db.outbox.toArray()).filter((r) => r.kind === 'session'))).toBe(beforeSessionOutbox);
      expect(await db.outbox.get(`batch:${tail.id}`)).toMatchObject({ kind: 'batch', op: 'upsert' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('deleteBatch 用完整重放后的剩余量判定 opening：开账前的销售不算消耗', async () => {
    await db.products.put(makeProduct('p1'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 开账前先卖 1 件（当时没有批次，走兜底估算）
      vi.setSystemTime(new Date(2026, 11, 5, 9, 0, 0, 0));
      await saveRecord(input([line(300, { productId: 'p1', qtyBase: 1 })]));

      // 结转录入后：开账前的销售没有消耗它 → 5 件全在，可以删
      vi.setSystemTime(new Date(2026, 11, 5, 10, 0, 0, 0));
      const untouched = await createOpeningStock({ productId: 'p1', qtyBase: 5 }, DEVICE);
      await deleteBatch(untouched.id);
      expect(await db.batches.get(untouched.id)).toBeUndefined();

      // 新建结转并在生效后卖掉 2 件 → 真实剩余 3，必须拒绝删除
      const consumed = await createOpeningStock({ productId: 'p1', qtyBase: 5 }, DEVICE);
      vi.setSystemTime(new Date(2026, 11, 5, 12, 0, 0, 0));
      await saveRecord(input([line(600, { productId: 'p1', qtyBase: 2 })]));
      await expect(deleteBatch(consumed.id)).rejects.toMatchObject({ code: 'BATCH_IN_USE' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('商品 / 进货 / 设置 / 调整', () => {
  it.each([NaN, Infinity, -Infinity])('调整拒绝非有限数量 %s 且无落库或入队残留', async (qtyBase) => {
    await expect(createAdjustment({ productId: 'p1', qtyBase, type: 'correction' }, DEVICE))
      .rejects.toMatchObject({ name: 'RecordError', code: 'INVALID_QTY' });
    expect(await db.adjustments.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each([
    [0, 'correction', 0], [0.4, 'return', 0], [-0.4, 'loss', -0],
    [-2, 'correction', -2], [2, 'loss', 2], [-2, 'return', -2]
  ] as const)('保留调整的独立符号/type 与零/取整语义 %s %s', async (qtyBase, type, want) => {
    const row = await createAdjustment({ productId: 'p1', qtyBase, type }, DEVICE);
    expect(row.qtyBase).toBe(want);
    expect((await db.adjustments.get(row.id))?.qtyBase).toBe(want);
    expect(await db.outbox.get(`adjustment:${row.id}`)).toMatchObject({ op: 'upsert' });
  });
  it('商品新增会 trim 并夹紧数值；编辑标记非示例；被流水引用的删除改为停用', async () => {
    const p = await createProduct({
      name: '  大地红  ',
      category: '炮',
      unitBase: '  ',
      boxQty: 3.9,
      priceList: 25.6,
      negotiable: true
    });
    expect(p.name).toBe('大地红');
    expect(p.unitBase).toBe('个');
    expect(p.boxQty).toBe(3);
    expect(p.priceList).toBe(26);
    expect(p.sample).toBeUndefined();

    // nowIso() 精度到毫秒：同一毫秒内连续写入会得到相同的 updatedAt，
    // 这里等一下再更新，避免用例偶发失败（曾导致 CI 随机红）
    await new Promise((r) => setTimeout(r, 2));
    await updateProduct(p.id, { name: ' 新名字 ', priceList: 3000 });
    const updated = await db.products.get(p.id);
    expect(updated?.name).toBe('新名字');
    expect(updated?.priceList).toBe(3000);
    expect(updated?.updatedAt).not.toBe(p.updatedAt);

    // 没有流水 → 直接删
    const unused = await createProduct({
      name: '没卖过',
      category: '烟花',
      unitBase: '支',
      boxQty: 1,
      priceList: 100,
      negotiable: false
    });
    await deleteProduct(unused.id);
    expect(await db.products.get(unused.id)).toBeUndefined();

    // 有批次引用 → 停用而不是删除
    await createBatch({ productId: p.id, qtyBase: 5, unitCostFen: 100 }, DEVICE);
    await deleteProduct(p.id);
    expect((await db.products.get(p.id))?.archived).toBe(true);
  });

  it('进货默认按本地日期入账；删除批次会入队 delete', async () => {
    const p = await createProduct({
      name: '二踢脚',
      category: '炮',
      unitBase: '个',
      boxQty: 100,
      priceList: 150,
      negotiable: true
    });
    const b = await createBatch(
      { productId: p.id, qtyBase: 10.9, unitCostFen: 12.6, batchNo: '  A1  ' },
      DEVICE
    );
    expect(b.qtyBase).toBe(10);
    expect(b.unitCostFen).toBe(13);
    expect(b.batchNo).toBe('A1');
    expect(b.receivedAt).toBeTruthy();
    expect(await db.outbox.get(`batch:${b.id}`)).toMatchObject({ op: 'upsert' });

    await deleteBatch(b.id);
    expect(await db.batches.get(b.id)).toBeUndefined();
    expect(await db.outbox.get(`batch:${b.id}`)).toMatchObject({ op: 'delete' });
  });

  it('已卖出的批次不能删（BATCH_IN_USE）；没卖过的照常删除', async () => {
    await db.products.put(makeProduct('p1'));
    const sold = await createBatch({ productId: 'p1', qtyBase: 10, unitCostFen: 100 }, DEVICE);
    await saveRecord(input([line(900, { productId: 'p1', qtyBase: 3 })]));

    // 卖掉 3 个 → FIFO 剩余 7 < 10，删了会让历史成本退回兜底均价
    await expect(deleteBatch(sold.id)).rejects.toMatchObject({
      code: 'BATCH_IN_USE',
      // 提示必须指向用户真能做的动作（仓库没有修改批次的能力，不能承诺「改数量」）
      message: '这批货已经卖出去了，不能删（删了历史成本会变）；数量对不上请到「库存」里记一笔修正库存'
    });
    expect(await db.batches.get(sold.id)).toBeTruthy();
    expect(await db.outbox.get(`batch:${sold.id}`)).toMatchObject({ op: 'upsert' });

    // 没被动过的批次仍可删
    const untouched = await createBatch({ productId: 'p1', qtyBase: 10, unitCostFen: 100 }, DEVICE);
    await deleteBatch(untouched.id);
    expect(await db.batches.get(untouched.id)).toBeUndefined();
    expect(await db.outbox.get(`batch:${untouched.id}`)).toMatchObject({ op: 'delete' });
  });

  it('删掉没卖过的批次不改变明细成本与已结账快照（判定门槛即保证）', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 100));
    // 队尾批次：10 个 @300，加权均价 200 —— 若兜底均价参与成本，删除它必然改变金额
    await db.batches.put(makeBatch('b2', 'p1', 10, 300, '2026-11-02'));
    const order = await saveRecord(input([line(3000, { productId: 'p1', qtyBase: 3 })]));
    const sessionId = order.sessionId as string;
    await closeSession(sessionId, '我');

    const snapshot = async () => {
      const all = await loadAll();
      const fifo = fifoAllocate(all.batches, all.orders, all.lines);
      return {
        costs: [...fifo.lineCost.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
        summary: (await db.sessions.get(sessionId))?.summary,
        recomputed: sessionReport(sessionId, all.orders, all.lines, fifo)
      };
    };

    const before = await snapshot();
    expect(before.summary?.costFen).toBe(300); // 3 × 100，全部来自 b1
    expect(before.recomputed.costFen).toBe(300);

    await deleteBatch('b2'); // 未被扣过 → 允许删除

    const after = await snapshot();
    expect(await db.batches.get('b2')).toBeUndefined();
    expect(after.costs).toEqual(before.costs);
    expect(after.summary).toEqual(before.summary);
    expect(after.recomputed.costFen).toBe(300);
  });

  it('批次占用判定只看该商品明细（别的商品卖超不影响）', async () => {
    await db.products.put(makeProduct('p1'));
    await db.products.put(makeProduct('p2'));
    await db.batches.put(makeBatch('p1-b1', 'p1', 5, 100));
    await db.batches.put(makeBatch('p2-b1', 'p2', 5, 100));
    // p2 卖超 3 个：它的批次被扣光
    await saveRecord(input([line(1000, { productId: 'p2', qtyBase: 8 })]));

    // p1 一个没卖 → 允许删除
    await deleteBatch('p1-b1');
    expect(await db.batches.get('p1-b1')).toBeUndefined();

    // p1 卖出后同一口径必须拦住（判定确实读到 p1 的明细）
    await db.batches.put(makeBatch('p1-b2', 'p1', 5, 100));
    await saveRecord(input([line(1000, { productId: 'p1', qtyBase: 1 })]));
    await expect(deleteBatch('p1-b2')).rejects.toMatchObject({ code: 'BATCH_IN_USE' });
  });

  it('补录队尾进货补齐超卖后，已结账场次快照按新成本重算', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 4, 100));
    const order = await saveRecord(input([line(6000, { productId: 'p1', qtyBase: 6 })]));
    const sessionId = order.sessionId as string;
    const closed = await closeSession(sessionId, '我');
    // 只进了 4 个：4×100 + 超卖的 2 个按兜底均价 100 → 600
    expect(closed.summary?.costFen).toBe(600);

    // 补录一张队尾进货：6 个销量全部由批次覆盖 → 4×100 + 2×300
    await createBatch(
      { productId: 'p1', qtyBase: 10, unitCostFen: 300, receivedAt: '2026-11-02' },
      DEVICE
    );

    const all = await loadAll();
    const expected = sessionReport(
      sessionId,
      all.orders,
      all.lines,
      fifoAllocate(all.batches, all.orders, all.lines)
    );
    expect(expected.costFen).toBe(1000);

    const after = await db.sessions.get(sessionId);
    expect(after?.status).toBe('closed');
    expect(after?.summary).toEqual(expected);
  });

  it('队尾进货且没超卖时不重写已结账快照（避免无谓重写与同步抖动）', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 10, 100));
    const order = await saveRecord(input([line(1000, { productId: 'p1', qtyBase: 2 })]));
    const sessionId = order.sessionId as string;
    await closeSession(sessionId, '我');
    const before = await db.sessions.get(sessionId);
    // 清掉结账时留下的入队记录，便于断言「没有再次写快照」
    await db.outbox.delete(`session:${sessionId}`);

    await createBatch(
      { productId: 'p1', qtyBase: 10, unitCostFen: 300, receivedAt: '2026-11-02' },
      DEVICE
    );

    expect(await db.outbox.get(`session:${sessionId}`)).toBeUndefined();
    const after = await db.sessions.get(sessionId);
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(after?.summary).toEqual(before?.summary);
  });

  it('设置读写、设备 ID 稳定、启动默认设置只补缺失项', async () => {
    await setSetting('k', 'v');
    expect(await getSetting('k')).toBe('v');
    expect(await getSetting('nope')).toBeUndefined();

    const id1 = await ensureDeviceId();
    const id2 = await ensureDeviceId();
    expect(id1).toBe(id2);
    expect(await getSetting(SETTING_KEYS.deviceId)).toBe(id1);

    await setSetting('operatorA', '我');
    await ensureBootstrapSettings({ operatorA: '不应该覆盖', expiryWarnDays: '30' });
    const all = await getAllSettings();
    expect(all.operatorA).toBe('我');
    expect(all.expiryWarnDays).toBe('30');
    expect(await db.outbox.get('setting:expiryWarnDays')).toBeTruthy();
  });

  it('库存调整写入并登记发件箱', async () => {
    const a = await createAdjustment({ productId: 'p1', qtyBase: -2.4, type: 'loss', reason: ' 碎了 ' }, DEVICE);
    expect(a.qtyBase).toBe(-2);
    expect(a.reason).toBe('碎了');
    expect(a.deviceId).toBe(DEVICE);
    expect(await db.adjustments.get(a.id)).toBeTruthy();
    expect(await db.outbox.get(`adjustment:${a.id}`)).toMatchObject({ op: 'upsert' });
  });

  it('调整量按 Math.round 落库：负数半入朝 +∞（-2.5 → -2，不是 -3）', async () => {
    const a = await createAdjustment({ productId: 'p1', qtyBase: -2.5, type: 'loss' }, DEVICE);
    expect(a.qtyBase).toBe(-2);
    // 正数方向对照：+2.5 → +3
    const b = await createAdjustment({ productId: 'p1', qtyBase: 2.5, type: 'correction' }, DEVICE);
    expect(b.qtyBase).toBe(3);
  });

  it('loadAll 返回 7 张业务表，且每张表条数与 count() 一致', async () => {
    await db.products.put(makeProduct('p1'));
    await db.batches.put(makeBatch('b1', 'p1', 5, 100));
    await saveRecord(input([line(1000)]));
    await setSetting(SETTING_KEYS.sessionsMigrated, '1');

    const all = await loadAll();

    // 逐表对比 count()：取代原先恒真的 expect(Array.isArray(...)).toBe(true)
    expect(all.products).toHaveLength(await db.products.count());
    expect(all.batches).toHaveLength(await db.batches.count());
    expect(all.orders).toHaveLength(await db.orders.count());
    expect(all.lines).toHaveLength(await db.lines.count());
    expect(all.adjustments).toHaveLength(await db.adjustments.count());
    expect(all.sessions).toHaveLength(await db.sessions.count());
    expect(all.settings).toHaveLength(await db.settings.count());
    // 上面 7 条已经覆盖 AppData 的全部字段；这里再钉住「确实有数据」这个前提
    expect(all.products).toHaveLength(1);
    expect(all.orders).toHaveLength(1);
    expect(all.lines.length).toBeGreaterThan(0);
  });

  it('clearAllData 清空业务表、冲突留痕与发件箱，并重置迁移标记', async () => {
    await db.products.put(makeProduct('p1'));
    await saveRecord(input([line(1000)]));
    await setSetting(SETTING_KEYS.sessionsMigrated, '1');
    // 造一条冲突留痕：清空必须一并清掉，否则界面还显示历史冲突数
    await db.conflicts.add({ at: T0, kind: 'order', recordId: 'o1', local: '{}', remote: '{}' });
    expect(await db.conflicts.count()).toBe(1);

    await clearAllData();

    expect(await db.products.count()).toBe(0);
    expect(await db.orders.count()).toBe(0);
    expect(await db.lines.count()).toBe(0);
    expect(await db.conflicts.count()).toBe(0);
    // 两次 setSetting 会登记发件箱 → outbox 必须最后清；改动清理顺序这条就会变红
    expect(await db.outbox.count()).toBe(0);
    expect(await getSetting(SETTING_KEYS.sessionsMigrated)).toBe('');
    expect(await getSetting(SETTING_KEYS.seeded)).toBe('');
  });
});

describe('测试脚手架自检', () => {
  it('resetDb 后 conflicts 与 outbox 均为 0', async () => {
    await db.conflicts.add({ at: T0, kind: 'order', recordId: 'o1', local: '{}', remote: '{}' });
    await db.outbox.put({ id: 'order:o1', kind: 'order', recordId: 'o1', op: 'upsert', queuedAt: 1 });
    expect(await db.conflicts.count()).toBe(1);

    await resetDb();

    expect(await db.conflicts.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('reopenSession', () => {
  it('补记计数是历史操作计数，作废与重开重结不重置；时间推断列表会归零', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T09:00:00Z'));
      const order = await saveRecord(input([line(1000)]));
      await closeSession(order.sessionId!, '我');
      vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
      const patch = await addPatchedRecord({ ...input([line(500)]), sessionId: order.sessionId! });
      await voidOrder(patch.id);
      expect((await db.sessions.get(order.sessionId!))?.patchedCount).toBe(1);
      await restoreOrder(patch.id);
      await reopenSession(order.sessionId!);
      vi.setSystemTime(new Date('2026-12-01T11:00:00Z'));
      const reclosed = await closeSession(order.sessionId!, '我');
      expect(reclosed.patchedCount).toBe(1);
      expect((await db.orders.toArray()).filter((row) => row.sessionId === reclosed.id && row.createdAt > reclosed.closedAt! && !row.voided)).toHaveLength(0);
      expect(reclosed.summary?.revenueFen).toBe(1500);
    } finally { vi.useRealTimers(); }
  });

  it('次生快照失败不回滚已作废订单，保留诊断与原快照', async () => {
    const order = await saveRecord(input([line(1000)]));
    const closed = await closeSession(order.sessionId!, '我');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fail = () => { throw new Error('snapshot failed'); };
    db.sessions.hook('updating', fail);
    try { await voidOrder(order.id); }
    finally { db.sessions.hook('updating').unsubscribe(fail); }
    try {
      expect((await db.orders.get(order.id))?.voided).toBe(true);
      expect(await db.outbox.get(`order:${order.id}`)).toMatchObject({ op: 'upsert' });
      expect(await db.sessions.get(closed.id)).toEqual(closed);
      expect(warn).toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });
  it('结账后可重开并清理结账字段；下一场已开始则拒绝', async () => {
    const first = await saveRecord(input([line(800)]));
    const firstId = first.sessionId as string;
    await closeSession(firstId, '我');

    const reopened = await reopenSession(firstId);
    expect(reopened.status).toBe('open');
    expect(reopened.closedAt).toBeUndefined();
    expect(reopened.closedBy).toBeUndefined();
    expect(reopened.summary).toBeUndefined();

    await expect(reopenSession(firstId)).rejects.toMatchObject({ code: 'NOT_CLOSED' });

    await closeSession(firstId, '我');
    // 固定第一场的开始时间，避免同毫秒内创建新场导致断言不稳定
    const stored = await db.sessions.get(firstId);
    expect(stored).toBeTruthy();
    await db.sessions.put({
      ...(stored as NonNullable<typeof stored>),
      startedAt: '2020-01-01T00:00:00.000Z'
    });
    // 新一场（开始时间晚于第一场）已存在 → 不允许撤销结账
    await saveRecord(input([line(100)]));
    await expect(reopenSession(firstId)).rejects.toMatchObject({ code: 'NEXT_SESSION_STARTED' });
  });
});