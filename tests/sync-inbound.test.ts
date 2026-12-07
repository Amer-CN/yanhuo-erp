// 同步入站回归锁：删除级联 / 墓碑白名单 / 冲突落库 / pending 跳过 / 推送失败保留 / 回推防回声。
// 脚手架照 tests/sync-unknown-kind.test.ts：假 `fetch` + fake-indexeddb，不联网、不写真实账本。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { enqueue, enqueueMany, pendingCount } from '../src/db/outbox';
import { parseRemoteRecord, syncNow } from '../src/db/sync';
import { makeBatch, makeLine, makeOrder, makeSession, resetDb, T0 } from './helpers';
import { fifoAllocate, sessionReport, type SessionReport } from '../src/db/calc';
import type { Batch } from '../src/db/types';

const CFG = { url: 'https://example.supabase.co', anonKey: 'anon-key', ledgerKey: 'led-1' };

/** localStorage 替身（Node 环境没有真 localStorage） */
const store = new Map<string, string>();
/** 拉取页队列：每次 GET 消费一页，耗尽后返回空页终止分页 */
let pages: unknown[][];
/** 推送响应状态码队列：耗尽后一律 201 */
let pushStatuses: number[];
/** 实际发出的拉取 URL（不含「清空标记」探针） */
let pullUrls: string[];
/** 每次推送的 payload（批量推送各算一次） */
let pushBodies: Record<string, unknown>[][];
/** 拉取请求往返期间执行一次副作用：用于模拟「推送完成后、拉取途中用户又改了一笔」的竞态 */
let onPull: (() => Promise<void>) | null;
/** 远端的「清空账本」标记值（0 = 没有标记，探针返回空） */
let clearMark: number;
let failLocalStorageKey: string | null;
let remoteRows: Record<string, unknown>[] | null;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** 远端 order 行（data 走 parseRemoteRecord 的必填校验，字段给全） */
function remoteOrderRow(
  id: string,
  totalFen: number,
  opts: { updatedAt?: string; recordUpdatedAt?: number; insertedAt?: number } = {}
): Record<string, unknown> {
  const updatedAt = opts.updatedAt ?? T0;
  return {
    id: `order:${id}`,
    record_id: id,
    kind: 'order',
    data: {
      id,
      deviceId: 'dev-other',
      operator: '对方',
      createdAt: T0,
      payMethod: 'cash',
      totalFen,
      updatedAt
    },
    updated_at: opts.insertedAt ?? 3000,
    record_updated_at: opts.recordUpdatedAt ?? Date.parse(updatedAt),
    deleted: false
  };
}

beforeEach(async () => {
  await resetDb();
  store.clear();
  pages = [];
  pushStatuses = [];
  pullUrls = [];
  pushBodies = [];
  onPull = null;
  clearMark = 0;
  failLocalStorageKey = null;
  remoteRows = null;

  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === failLocalStorageKey) { failLocalStorageKey = null; throw new Error(`injected localStorage failure: ${key}`); }
      store.set(key, String(value));
    },
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear()
  });
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/rpc/yh_sync_capabilities')) return Response.json({ code: 'PGRST202' }, { status: 404 });
      const u = String(url);
      // 推送：POST yh_records?on_conflict=id
      if (u.includes('on_conflict')) {
        pushBodies.push(JSON.parse(String(init?.body ?? '[]')) as Record<string, unknown>[]);
        const status = pushStatuses.shift() ?? 201;
        if (status >= 400) return new Response('boom', { status });
        return new Response('', { status: 201 });
      }
      // 「清空账本」标记探针（已有水位时才会发出）：clearMark=0 时当作没有标记，
      // 否则返回标记行，用来测 H1「清空 vs 本地待推送改动」。
      if (u.includes('id=eq.')) {
        if (clearMark > 0) {
          return jsonResponse([
            { id: '__ledger_cleared__:led-1', updated_at: clearMark, data: { clearedAt: clearMark } }
          ]);
        }
        return jsonResponse([]);
      }
      pullUrls.push(u);
      if (onPull) await onPull();
      if (remoteRows) {
        const p = new URL(u).searchParams;
        const gte = p.get('updated_at')?.slice(4);
        const pair = p.get('or')?.match(/updated_at\.gt\.(\d+),and\(updated_at\.eq\.\d+,id\.gt\.([^\)]+)\)/);
        return jsonResponse(remoteRows.filter((row) => pair
          ? Number(row.updated_at) > Number(pair[1]) || (Number(row.updated_at) === Number(pair[1]) && String(row.id) > pair[2])
          : gte ? Number(row.updated_at) >= Number(gte) : true
        ).sort((a, b) => Number(a.updated_at) - Number(b.updated_at) || (String(a.id) < String(b.id) ? -1 : 1))
          .slice(0, Number(p.get('limit') ?? 500)));
      }
      return jsonResponse(pages.shift() ?? []);
    })
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await resetDb();
});

describe('入站删除（含墓碑白名单）', () => {
  it('pull 收到 deleted 的 order 时连带删除本地明细', async () => {
    await db.orders.put(makeOrder('o1', 1000, 's1'));
    await db.lines.put(makeLine('l1', 'o1', 'p1', 2, 1000));
    await db.lines.put(makeLine('l2', 'o1', 'p2', 1, 500));
    pages = [
      [{ id: 'order:o1', record_id: 'o1', kind: 'order', data: {}, updated_at: 1000, deleted: true }]
    ];

    await syncNow(CFG);

    expect(await db.orders.get('o1')).toBeUndefined();
    expect(await db.lines.where('orderId').equals('o1').count()).toBe(0);
    // 删除是「云端已经发生的事实」，不该反向入队回推
    expect(await pendingCount()).toBe(0);
  });

  it('墓碑删除不删设备级设置，业务设置照删', async () => {
    await db.settings.bulkPut([
      { key: 'deviceId', value: 'dev-aaa' },
      { key: 'deviceName', value: '摊位手机' },
      { key: 'operatorA', value: '小明' }
    ]);
    const tombstone = (key: string) => ({
      id: `setting:${key}`,
      record_id: key,
      kind: 'setting',
      data: {},
      updated_at: 1000,
      deleted: true
    });
    pages = [[tombstone('deviceId'), tombstone('deviceName'), tombstone('operatorA')]];

    await syncNow(CFG);

    // 删掉本机 deviceId 会让 ensureDeviceId 重新生成 UUID，进行中的场次立刻「找不到」
    expect((await db.settings.get('deviceId'))?.value).toBe('dev-aaa');
    expect((await db.settings.get('deviceName'))?.value).toBe('摊位手机');
    expect(await db.settings.get('operatorA')).toBeUndefined();
  });
});

describe('入站冲突', () => {
  it('两端同时间不同内容：写一条冲突留痕且本地值不变', async () => {
    const AT = '2026-11-02T10:00:00.000Z';
    await db.orders.put(makeOrder('o1', 1000, 's1', { updatedAt: AT }));
    pages = [[remoteOrderRow('o1', 2000, { updatedAt: AT, recordUpdatedAt: Date.parse(AT) })]];

    await syncNow(CFG);

    expect(await db.conflicts.count()).toBe(1);
    const row = (await db.conflicts.toArray())[0];
    expect(row.kind).toBe('order');
    expect(row.recordId).toBe('o1');
    expect(Number.isNaN(Date.parse(row.at))).toBe(false);
    expect(JSON.parse(row.local).totalFen).toBe(1000);
    expect(JSON.parse(row.remote).totalFen).toBe(2000);
    // 冲突只留痕，不覆盖本地
    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);
    // 冲突同时登记回推：让云端收敛到本地版本（否则换机重装会看到对方那一版）
    expect(await db.outbox.get('order:o1')).toBeTruthy();
  });
});

describe('入站冲突去重（H2.2）', () => {
  it('同一单连续 3 轮同步：conflicts 只留 1 条，重复冲突原地更新', async () => {
    const AT = '2026-11-02T10:00:00.000Z';
    await db.orders.put(makeOrder('o1', 1000, 's1', { updatedAt: AT }));
    const remote = remoteOrderRow('o1', 2000, { updatedAt: AT, recordUpdatedAt: Date.parse(AT) });
    // 三轮各拉到同一份远端数据（回推不会改变假后端的内容）
    pages = [[remote], [remote], [remote]];

    await syncNow(CFG);
    await syncNow(CFG);
    await syncNow(CFG);

    // 原先每轮 bulkAdd 一行 → 3 条，设置页「待核对 N 条」只增不减
    expect(await db.conflicts.count()).toBe(1);
    const row = (await db.conflicts.toArray())[0];
    expect(row.kind).toBe('order');
    expect(row.recordId).toBe('o1');
    expect(JSON.parse(row.local).totalFen).toBe(1000);
    expect(JSON.parse(row.remote).totalFen).toBe(2000);
    // 冲突只留痕，本地值始终不被覆盖
    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);
  });
});

describe('清空账本 vs 本地待推送改动（H1）', () => {
  /** 远端清空后只剩墓碑：全量重放会据此把本机旧单删掉 */
  const CLEARED_AT = 2000;

  function orderTombstone(id: string): Record<string, unknown> {
    return {
      id: `order:${id}`,
      record_id: id,
      kind: 'order',
      data: {},
      updated_at: CLEARED_AT,
      deleted: true
    };
  }

  /** 已有水位才会打「清空标记」探针（与线上一致） */
  function setWatermark(): void {
    store.set('yh-sync-last-pull', '5000');
    store.set('yh-sync-last-pull-id', 'order:prev');
  }

  it('零游标且存在待推送旧单时先探测清空标记，防止清空后复活旧行', async () => {
    await db.orders.put(makeOrder('o-zero-watermark', 1000, 's1'));
    await db.outbox.put({ id: 'order:o-zero-watermark', kind: 'order', recordId: 'o-zero-watermark', op: 'upsert', queuedAt: CLEARED_AT - 1 });
    clearMark = CLEARED_AT;
    pages = [[orderTombstone('o-zero-watermark')]];
    await syncNow(CFG);
    expect(pushBodies.flat().some((row) => row.record_id === 'o-zero-watermark')).toBe(false);
    expect(await db.orders.get('o-zero-watermark')).toBeUndefined();
  });

  it('清空前入队的改动被丢弃：不再推回云端，本地旧单随墓碑删除', async () => {
    await db.orders.put(makeOrder('o1', 1000, 's1'));
    await db.outbox.put({
      id: 'order:o1',
      kind: 'order',
      recordId: 'o1',
      op: 'upsert',
      queuedAt: CLEARED_AT - 1
    });
    setWatermark();
    clearMark = CLEARED_AT;
    pages = [[orderTombstone('o1')]];

    await syncNow(CFG);

    // 关键回归：push 发生在 pull 之前时，这一条会先落云，清空随即被「复活」
    expect(pushBodies).toHaveLength(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.orders.get('o1')).toBeUndefined();
    // 丢弃必须留下可排查的诊断
    expect(store.get('yh-sync-warn') ?? '').toContain('清空账本');
  });

  it('队列删除事务失败时保留本机订单并在重试前不推送清空前记录', async () => {
    await db.orders.put(makeOrder('o-failed-drop', 1000, 's1'));
    await db.outbox.put({
      id: 'order:o-failed-drop', kind: 'order', recordId: 'o-failed-drop', op: 'upsert', queuedAt: CLEARED_AT - 1
    });
    await db.outbox.put({
      id: 'order:o-same-ms', kind: 'order', recordId: 'o-same-ms', op: 'upsert', queuedAt: CLEARED_AT
    });
    await db.orders.put(makeOrder('o-same-ms', 2000, 's1'));
    setWatermark();
    clearMark = CLEARED_AT;

    const drop = vi.spyOn(db.outbox, 'bulkDelete').mockRejectedValueOnce(new Error('injected drop failure'));
    await expect(syncNow(CFG)).rejects.toThrow('injected drop failure');
    expect(pushBodies).toHaveLength(0);
    expect(await db.orders.get('o-failed-drop')).toBeTruthy();
    expect(await db.outbox.get('order:o-failed-drop')).toBeTruthy();

    pages = [[]];
    await syncNow(CFG);

    expect(pushBodies.flat().some((row) => row.record_id === 'o-failed-drop')).toBe(false);
    expect(pushBodies.flat().some((row) => row.record_id === 'o-same-ms')).toBe(true);
    expect(await db.orders.get('o-failed-drop')).toBeTruthy();
    expect(await db.outbox.get('order:o-failed-drop')).toBeUndefined();
    expect(drop).toHaveBeenCalled();
  });

  it('游标复位写入失败时不提前发布清空镜像，重试仍清队列且保留同毫秒编辑', async () => {
    await db.orders.put(makeOrder('o-before', 1000, 's1'));
    await db.outbox.put({ id: 'order:o-before', kind: 'order', recordId: 'o-before', op: 'upsert', queuedAt: CLEARED_AT - 1 });
    await db.orders.put(makeOrder('o-same-ms-publish', 2000, 's1'));
    await db.outbox.put({ id: 'order:o-same-ms-publish', kind: 'order', recordId: 'o-same-ms-publish', op: 'upsert', queuedAt: CLEARED_AT });
    setWatermark();
    clearMark = CLEARED_AT;
    failLocalStorageKey = 'yh-sync-last-pull';

    await expect(syncNow(CFG)).rejects.toThrow('injected localStorage failure');
    expect(store.get('yh-sync-last-pull')).toBe('5000');
    expect(store.get('yh-sync-cleared-at')).toBeUndefined();
    expect(await db.outbox.get('order:o-before')).toBeUndefined();
    expect(await db.orders.get('o-before')).toBeTruthy();
    expect(pushBodies).toHaveLength(0);

    pages = [[]];
    await syncNow(CFG);
    expect(pushBodies.flat().some((row) => row.record_id === 'o-before')).toBe(false);
    expect(pushBodies.flat().some((row) => row.record_id === 'o-same-ms-publish')).toBe(true);
  });

  it.each(['yh-sync-last-pull', 'yh-sync-last-pull-id', 'yh-sync-cleared-at'])('清空发布 %s 失败后保留持久义务并抑制墓碑删除提示', async (failureKey) => {
    await db.orders.put(makeOrder('o-publication', 1000, 's1'));
    await db.outbox.put({ id: 'order:o-publication', kind: 'order', recordId: 'o-publication', op: 'upsert', queuedAt: CLEARED_AT - 1 });
    setWatermark();
    clearMark = CLEARED_AT;
    failLocalStorageKey = failureKey;
    await expect(syncNow(CFG)).rejects.toThrow('injected localStorage failure');
    const obligations = await db.table('syncMeta').toArray();
    expect(obligations.some((row) => row.kind === 'clear-replay' && row.clearedAt === CLEARED_AT)).toBe(true);
    expect(await db.orders.get('o-publication')).toBeTruthy();
    pages = [[orderTombstone('o-publication')]];
    const result = await syncNow(CFG);
    expect(result.impact.removed).toEqual([]);
    expect(await db.orders.get('o-publication')).toBeUndefined();
    expect(pushBodies.flat().some((row) => row.record_id === 'o-publication')).toBe(false);
    expect((await db.table('syncMeta').toArray()).filter((row) => row.kind === 'clear-replay')).toEqual([]);
  });

  it('今日已重放也保留 capped 清空续扫义务，重启后页尾外墓碑不产生删除提示', async () => {
    await db.orders.bulkPut([makeOrder('o-clear-first', 1000, 's1'), makeOrder('o-clear-last', 1000, 's1')]);
    await db.orders.put(makeOrder('o-at-mark', 2000, 's1'));
    await db.outbox.put({ id: 'order:o-at-mark', kind: 'order', recordId: 'o-at-mark', op: 'upsert', queuedAt: CLEARED_AT });
    setWatermark();
    const today = new Date();
    store.set('yh-sync-last-replay', `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`);
    store.set('yh-sync-last-replay-cursor', JSON.stringify({ ts: 999999, id: 'stale:cursor' }));
    clearMark = CLEARED_AT;
    remoteRows = [orderTombstone('o-clear-first'), ...Array.from({ length: 9999 }, (_, i) => ({
      id: `mystery:${String(i).padStart(5, '0')}`, record_id: String(i), kind: 'mystery', data: {}, updated_at: 3000 + i, deleted: false
    })), { ...orderTombstone('o-clear-last'), updated_at: 20000 }];

    const first = await syncNow(CFG);
    expect(first.hasMore).toBe(true);
    expect(first.impact.removed).toEqual([]);
    expect(store.get('yh-sync-last-replay-cursor')).toBeUndefined();
    const obligation = (await db.table('syncMeta').toArray()).find((row) => row.kind === 'clear-replay');
    expect(obligation?.cursor).toEqual({ ts: 12998, id: 'mystery:09998' });
    expect(await db.orders.get('o-clear-last')).toBeTruthy();
    expect(store.get('yh-sync-initial-pending')).toBe('1');
    db.close();
    await db.open();
    const before = pullUrls.length;
    const second = await syncNow(CFG);
    expect(new URL(pullUrls[before]).searchParams.get('or')).toBe('(updated_at.gt.12998,and(updated_at.eq.12998,id.gt.mystery:09998))');
    expect(second.hasMore).toBe(false);
    expect(second.impact.removed).toEqual([]);
    expect(await db.orders.get('o-clear-last')).toBeUndefined();
    expect((await db.table('syncMeta').toArray()).some((row) => row.kind === 'clear-replay')).toBe(false);
    expect(await db.orders.get('o-at-mark')).toBeTruthy();
  });

  it('未完成清空期间更新标记会从零重扫，严格保留新标记同毫秒及之后入队', async () => {
    await db.orders.put(makeOrder('o-old-mark', 1000, 's1'));
    setWatermark();
    clearMark = CLEARED_AT;
    failLocalStorageKey = 'yh-sync-cleared-at';
    await expect(syncNow(CFG)).rejects.toThrow('injected localStorage failure');
    for (const [id, queuedAt] of [['before-new', 3999], ['at-new', 4000], ['after-new', 4001]] as const) {
      await db.orders.put(makeOrder(id, 1000, 's1'));
      await db.outbox.put({ id: `order:${id}`, kind: 'order', recordId: id, op: 'upsert', queuedAt });
    }
    clearMark = 4000;
    pages = [[{ ...orderTombstone('o-old-mark'), updated_at: 4000 }]];
    const result = await syncNow(CFG);
    expect(result.impact.removed).toEqual([]);
    expect(pushBodies.flat().map((row) => row.record_id)).toEqual(['at-new', 'after-new']);
    expect(store.get('yh-sync-cleared-at')).toBe('4000');
    expect(await db.orders.get('before-new')).toBeTruthy();
  });

  it('清空之后的新改动（queuedAt > clearedAt）照常推送，不被误删', async () => {
    await db.orders.put(makeOrder('o2', 3000, 's1'));
    await db.outbox.put({
      id: 'order:o2',
      kind: 'order',
      recordId: 'o2',
      op: 'upsert',
      queuedAt: CLEARED_AT + 1
    });
    setWatermark();
    clearMark = CLEARED_AT;
    pages = [[]]; // 云端清空后还没有新数据

    await syncNow(CFG);

    expect(pushBodies.flat().some((r) => r.record_id === 'o2')).toBe(true);
    expect(await db.outbox.count()).toBe(0);
    expect((await db.orders.get('o2'))?.totalFen).toBe(3000);
  });
});

describe('入站跳过与保留', () => {
  it('本地有 pending 时 pull 不覆盖本地值', async () => {
    await db.orders.put(makeOrder('o1', 1000, 's1'));
    // 真实竞态：pushOutbox 已经跑完，pull 往返期间用户又改了一笔 → 该 id 重新进发件箱
    onPull = async () => {
      await enqueue('order', 'o1');
    };
    pages = [[remoteOrderRow('o1', 2000, { updatedAt: '2026-11-02T10:00:00.000Z' })]];

    await syncNow(CFG);

    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);
    expect(await db.outbox.get('order:o1')).toBeTruthy();
  });

  it('发件箱积压 301 条时，第一轮不覆盖本地、第二轮补推后能对齐远端', async () => {
    await db.orders.put(makeOrder('o1', 1000, 's1'));
    // 301 条 > OUTBOX_BATCH(300)：第一轮只能推走前 300 条，order:o1 仍留在发件箱里
    const backlog: { kind: 'product' | 'order'; recordId: string }[] = Array.from(
      { length: 300 },
      (_, i) => ({ kind: 'product' as const, recordId: `p${i}` })
    );
    backlog.push({ kind: 'order', recordId: 'o1' });
    await enqueueMany(backlog);
    const remote = remoteOrderRow('o1', 2000, { updatedAt: '2026-11-02T10:00:00.000Z', insertedAt: 5000 });
    pages = [[remote], [remote]];

    await syncNow(CFG);
    expect(await pendingCount()).toBe(1);
    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);
    // 被跳过的远端行没有永久丢在水位以下：第一轮游标落在 5000，
    // 第二轮请求起点经 5 分钟重叠窗口回退后被夹到 0 → 从头发一遍，该行重新送达。
    // （第二轮若按严格复合游标 `or=(updated_at.gt.5000,...)` 请求，这一行就永久丢了。）
    expect(new URL(pullUrls[0]).searchParams.get('or')).toBeNull();

    await syncNow(CFG);
    expect(new URL(pullUrls[1]).searchParams.get('updated_at')).toBeNull();
    expect(new URL(pullUrls[1]).searchParams.get('or')).toBeNull();
    expect(await pendingCount()).toBe(0);
    expect((await db.orders.get('o1'))?.totalFen).toBe(2000);
  });

  it('推送 500 时发件箱不清空，重试成功后清空', async () => {
    await db.orders.put(makeOrder('o1', 1000, 's1'));
    await enqueue('order', 'o1');
    pushStatuses = [500, 201];

    await expect(syncNow(CFG)).rejects.toThrow(/Supabase 500/);

    expect(await pendingCount()).toBe(1);
    expect(store.get('yh-sync-last-sync')).toBeUndefined();
    // 断网/失败不丢单：本地记录必须还在
    expect((await db.orders.get('o1'))?.totalFen).toBe(1000);

    await syncNow(CFG);
    expect(await pendingCount()).toBe(0);
  });
});

describe('回推与防回声', () => {
  // 回推节流表（30s）是 sync.ts 的模块级状态：现在由 tests/setup.ts 的 afterEach
  // 调用 `__resetSyncFlagsForTest()` 兜底复位，用例之间不会再互相节流。
  // 这里仍然给每个用例分配各自的 recordId —— 只为可读性（断言里一眼能看出是哪条记录）。
  it('远端是对方旧版本时重新入队回推，且本地值不变', async () => {
    const LOCAL_AT = '2026-11-02T10:00:00.000Z';
    const localMs = Date.parse(LOCAL_AT);
    await db.orders.put(makeOrder('r1', 1000, 's1', { updatedAt: LOCAL_AT }));
    pages = [
      [
        remoteOrderRow('r1', 999, {
          updatedAt: '2026-11-01T10:00:00.000Z',
          recordUpdatedAt: localMs - 60_000,
          insertedAt: 4000
        })
      ]
    ];

    await syncNow(CFG);

    expect((await db.orders.get('r1'))?.totalFen).toBe(1000);
    expect(await db.outbox.get('order:r1')).toBeTruthy();
  });

  it('远端就是本地刚推上去的回声时不重复入队、也不写冲突', async () => {
    const AT = '2026-11-02T10:00:00.000Z';
    const local = makeOrder('e1', 1000, 's1', { updatedAt: AT });
    await db.orders.put(local);
    // 比较口径是键序无关的 canonicalJson（H2.1），所以这里即使键序与 makeOrder 不同，
    // 也必须判成「内容相同」—— 否则回声会被当成冲突或回推候选。
    const echo = {
      id: 'e1',
      deviceId: local.deviceId,
      operator: local.operator,
      createdAt: local.createdAt,
      payMethod: local.payMethod,
      totalFen: local.totalFen,
      sessionId: local.sessionId,
      updatedAt: AT
    };
    pages = [
      [{ ...remoteOrderRow('e1', 1000, { updatedAt: AT, insertedAt: 5000 }), data: echo }]
    ];

    await syncNow(CFG);

    // 内容相同 → 连回推候选都不该登记（30s 节流之外的第二道闸门）
    expect(await pendingCount()).toBe(0);
    expect(await db.conflicts.count()).toBe(0);
    expect((await db.orders.get('e1'))?.totalFen).toBe(1000);
  });

  /**
   * M-1：重放轮必须回推。
   *
   * 增量轮只回看「游标 − 5 分钟」，更早被对方用旧版本覆盖的行只有每日重放能看到；
   * 重放轮若整轮禁推，这些记录就永远停在云端旧值（换机重装即丢）。
   */
  it('每日重放轮也会回推 5 分钟窗口外的 keep-local 行', async () => {
    const LOCAL_AT = '2026-11-02T10:00:00.000Z';
    const localMs = Date.parse(LOCAL_AT);
    await db.orders.put(makeOrder('r9', 1000, 's1', { updatedAt: LOCAL_AT }));
    // 已有水位 → 本轮不是 replayAll，增量轮之后会叠一轮每日重放
    store.set('yh-sync-last-pull', '10000000');
    store.set('yh-sync-last-pull-id', 'order:prev');
    pages = [
      // 增量轮（gte 9700000）什么都没拉到
      [],
      // 重放轮（从 0 起）：这行的 updated_at=4000 远早于增量窗口，只有重放能看见
      [
        remoteOrderRow('r9', 999, {
          updatedAt: '2026-11-01T10:00:00.000Z',
          recordUpdatedAt: localMs - 60_000,
          insertedAt: 4000
        })
      ]
    ];

    await syncNow(CFG);

    // 增量轮确实只回看了 5 分钟，没看到这条
    expect(new URL(pullUrls[0]).searchParams.get('updated_at')).toBe('gte.9700000');
    // 重放轮读到了并且回推：云端会向本地收敛
    expect(await db.outbox.get('order:r9')).toBeTruthy();
    expect((await db.orders.get('r9'))?.totalFen).toBe(1000);
    // 重放轮不重复记冲突（这条已经判过 keep-local，冲突留痕由增量轮负责）
    expect(await db.conflicts.count()).toBe(0);
  });
});

describe('重放轮与 pending 的交互', () => {
  /**
   * 重放会把已应用过的行再走一遍，但**本地还有待推送改动**的记录不能被远端旧值覆盖；
   * 也不能因为「回推」再入队一次（发件箱本来就有一条）。
   */
  it('每日重放轮同样跳过 pending 行：不覆盖本地、不重复入队、不写冲突', async () => {
    await db.orders.put(makeOrder('p1', 1000, 's1'));
    // 真实竞态：推送跑完之后、拉取往返期间用户又改了一笔 → 该 id 处于 pending。
    // （如果一开始就入队，syncNow 的推送会先把它推走，pull 时就测不到 pending 分支了）
    onPull = async () => {
      await enqueue('order', 'p1');
    };
    store.set('yh-sync-last-pull', '10000000');
    store.set('yh-sync-last-pull-id', 'order:prev');
    pages = [
      [],
      [
        remoteOrderRow('p1', 2000, {
          updatedAt: '2026-11-02T10:00:00.000Z',
          insertedAt: 4000
        })
      ]
    ];

    await syncNow(CFG);

    // 增量轮与重放轮都必须让本地待推送的版本胜出
    expect((await db.orders.get('p1'))?.totalFen).toBe(1000);
    expect(await pendingCount()).toBe(1);
    expect(await db.conflicts.count()).toBe(0);
  });
});

describe('未知枚举值（前向兼容）', () => {
  /** M-3：新版本可能新增分类值，旧客户端不能因此整行丢弃这条记录 */
  it('未知分类值保留原值并记诊断，不整行丢弃', async () => {
    pages = [
      [
        {
          id: 'product:p9',
          record_id: 'p9',
          kind: 'product',
          data: {
            id: 'p9',
            name: '礼花弹 100 发',
            category: '礼花弹',
            unitBase: '个',
            boxQty: 1,
            priceList: 9900,
            negotiable: false,
            archived: false,
            sortOrder: 0,
            createdAt: T0,
            updatedAt: T0
          },
          updated_at: 1000,
          record_updated_at: Date.parse(T0),
          deleted: false
        }
      ]
    ];

    await syncNow(CFG);

    const row = await db.products.get('p9');
    expect(row).toBeTruthy();
    // 值域外的分类原样保留（旧客户端不认识的取值也不能丢数据）
    expect(String(row?.category)).toBe('礼花弹');
    expect(row?.priceList).toBe(9900);
    // 诊断要能被排查到
    expect(store.get('yh-sync-warn') ?? '').toContain('未知取值');
  });
});

describe('孤儿明细（M-4）', () => {
  /**
   * order 墓碑与「更晚的 line 行」可能落在不同批次：父单已删时不能把明细写回来，
   * 但同一批里一起到达的 order + line 必须正常写入（首次全量的常见形态）。
   */
  it('同批父单与明细正常写入；父单缺失的明细持久待决等待，不能当已删除', async () => {
    pages = [
      [
        {
          id: 'order:o2',
          record_id: 'o2',
          kind: 'order',
          data: {
            id: 'o2',
            deviceId: 'dev-other',
            operator: '对方',
            createdAt: T0,
            payMethod: 'cash',
            totalFen: 100,
            updatedAt: T0
          },
          updated_at: 1000,
          record_updated_at: Date.parse(T0),
          deleted: false
        },
        {
          id: 'line:l2',
          record_id: 'l2',
          kind: 'line',
          data: { orderId: 'o2', productId: 'p1', qtyBase: 1, amountFen: 100 },
          updated_at: 1001,
          record_updated_at: Date.parse(T0),
          deleted: false
        },
        {
          // 本地查不到父单，没有墓碑证据；必须持久待决等父单，不能误判删除
          id: 'line:l9',
          record_id: 'l9',
          kind: 'line',
          data: { orderId: 'gone', productId: 'p1', qtyBase: 1, amountFen: 100 },
          updated_at: 1002,
          record_updated_at: Date.parse(T0),
          deleted: false
        }
      ]
    ];

    await syncNow(CFG);

    expect(await db.orders.get('o2')).toBeTruthy();
    expect(await db.lines.get('l2')).toBeTruthy();
    expect(await db.lines.get('l9')).toBeUndefined();
    expect(await db.remotePendingLines.get('l9')).toMatchObject({ orderId: 'gone' });
    expect(store.get('yh-sync-warn') ?? '').toContain('明细等待主单同步');
  });
});

describe('opening batch 入站校验与投影', () => {
  const minimal = { productId: 'p1', qtyBase: 8, unitCostFen: 100 };
  const opening = { ...minimal, origin: 'opening', unitCostFen: 0, createdAt: T0 };

  it('opening batch 兼容缺省 origin/createdAt 的旧采购与显式 purchase', () => {
    expect(parseRemoteRecord('batch', minimal)).toEqual(minimal);
    expect(parseRemoteRecord('batch', { ...minimal, origin: 'purchase' })).toMatchObject({
      origin: 'purchase', unitCostFen: 100
    });
  });

  it.each([T0, '2026-11-01T18:00:00+08:00'])(
    'opening batch 接受零成本与可解析 ISO createdAt：%s', (createdAt) => {
      expect(parseRemoteRecord('batch', { ...opening, createdAt })).toMatchObject({
        origin: 'opening', unitCostFen: 0, createdAt
      });
    }
  );

  it.each(['future-origin', '', null, 1])('opening batch 拒绝非法 origin：%s', (origin) => {
    expect(parseRemoteRecord('batch', { ...minimal, origin })).toBeNull();
  });

  it.each([
    { unitCostFen: 1 },
    { createdAt: undefined },
    { createdAt: null },
    { createdAt: '' },
    { createdAt: 'not-a-date' },
    { createdAt: '2026-13-01T10:00:00.000Z' },
    { createdAt: '11/01/2026 10:00:00' },
    { createdAt: '2026-11-01' }
  ])('opening batch 拒绝非零成本或缺失/非法生效时间：%j', (invalid) => {
    expect(parseRemoteRecord('batch', { ...opening, ...invalid })).toBeNull();
  });

  it('opening batch 落库投影保留 origin、数量、零成本与 createdAt，丢弃未声明字段', async () => {
    pages = [[{
      id: 'batch:opening-projection', record_id: 'opening-projection', kind: 'batch',
      data: { ...opening, receivedAt: '2026-11-01', deviceId: 'dev-other', extraCloudField: 'drop' },
      updated_at: 1000, deleted: false
    }]];

    await syncNow(CFG);

    const saved = await db.batches.get('opening-projection');
    expect(saved).toMatchObject({
      id: 'opening-projection', origin: 'opening', qtyBase: 8, unitCostFen: 0, createdAt: T0
    });
    expect(saved).not.toHaveProperty('extraCloudField');
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('opening batch 远端变更后的已结账快照', () => {
  const AT = '2026-12-05T10:00:00.000Z';
  const LATER = '2026-12-05T11:00:00.000Z';
  const opening: Batch = {
    ...makeBatch('remote-opening', 'p1', 20, 0, '2026-12-05'),
    origin: 'opening', createdAt: AT, updatedAt: AT
  };
  const summary = (costFen: number): SessionReport => ({
    orderCount: 1, lineCount: 1, revenueFen: 1000, cashFen: 1000, wechatFen: 0, alipayFen: 0,
    costFen, grossFen: 1000 - costFen, discountFen: 0, giftCostFen: 0, giftQty: 0,
    voidedCount: 0, voidedFen: 0, uncoveredQty: 0
  });
  const row = (batch: Batch, deleted = false) => ({
    id: `batch:${batch.id}`, record_id: batch.id, kind: 'batch', data: deleted ? {} : batch,
    updated_at: 1000, record_updated_at: Date.parse(batch.updatedAt ?? batch.createdAt), deleted
  });

  // 手工成本：每笔售出 2 件；p1 采购单价 100，p2 单价 300。opening 排在采购前。
  async function seed(existing?: Batch, afterCost = 200) {
    await db.batches.bulkPut([
      makeBatch('p1-purchase', 'p1', 20, 100, '2026-12-06'),
      makeBatch('p2-purchase', 'p2', 20, 300, '2026-12-06'),
      ...(existing ? [existing] : [])
    ]);
    const sales = [
      { id: 'before', at: '2026-12-05T09:59:59.999Z', productId: 'p1', cost: 200 },
      { id: 'equal', at: AT, productId: 'p1', cost: 200 },
      { id: 'after', at: '2026-12-05T10:00:00.001Z', productId: 'p1', cost: afterCost },
      { id: 'unrelated', at: '2026-12-05T10:00:00.001Z', productId: 'p2', cost: 600 }
    ];
    for (const sale of sales) {
      await db.sessions.put(makeSession(sale.id, { status: 'closed', summary: summary(sale.cost) }));
      await db.orders.put(makeOrder(`order-${sale.id}`, 1000, sale.id, { createdAt: sale.at }));
      await db.lines.put(makeLine(`line-${sale.id}`, `order-${sale.id}`, sale.productId, 2, 1000));
    }
    await db.sessions.put(makeSession('open'));
    await db.orders.put(makeOrder('order-open', 1000, 'open', { createdAt: LATER }));
    await db.lines.put(makeLine('line-open', 'order-open', 'p1', 2, 1000));
    await db.sessions.put(makeSession('voided', { status: 'closed' }));
    await db.orders.put(makeOrder('order-voided', 1000, 'voided', { createdAt: LATER, voided: true }));
    await db.lines.put(makeLine('line-voided', 'order-voided', 'p1', 2, 1000));
    return db.sessions.toArray();
  }

  it.each([
    { name: '+08 批次新增', createdAt: '2026-12-05T18:00:00+08:00', deleted: false, initialCost: 200, wantCost: 0 },
    { name: '-08 批次新增', createdAt: '2026-12-05T02:00:00-08:00', deleted: false, initialCost: 200, wantCost: 0 },
    { name: '+08 批次删除', createdAt: '2026-12-05T18:00:00+08:00', deleted: true, initialCost: 0, wantCost: 200 },
    { name: '-08 批次删除', createdAt: '2026-12-05T02:00:00-08:00', deleted: true, initialCost: 0, wantCost: 200 }
  ])('opening ISO offset 快照筛选按实际时刻保护早期与同刻场次：$name', async ({ createdAt, deleted, initialCost, wantCost }) => {
    const offsetOpening = { ...opening, createdAt };
    const before = await seed(deleted ? offsetOpening : undefined, initialCost);
    pages = [[row(offsetOpening, deleted)]];

    await syncNow(CFG);

    expect((await db.sessions.get('after'))?.summary?.costFen).toBe(wantCost);
    for (const session of before.filter((s) => s.id !== 'after')) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual(['session:after']);
  });

  it('opening ISO offset 订单时间也按实际时刻筛选，不重写早期或等时场次', async () => {
    const before = await seed();
    await db.orders.bulkPut([
      makeOrder('order-before', 1000, 'before', { createdAt: '2026-12-05T17:59:59.999+08:00' }),
      makeOrder('order-equal', 1000, 'equal', { createdAt: '2026-12-05T18:00:00+08:00' }),
      makeOrder('order-after', 1000, 'after', { createdAt: '2026-12-05T18:00:00.001+08:00' })
    ]);
    pages = [[row(opening)]];

    await syncNow(CFG);

    expect((await db.sessions.get('after'))?.summary?.costFen).toBe(0);
    for (const session of before.filter((s) => s.id !== 'after')) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual(['session:after']);
  });

  it('opening 新增后仅生效后场次成本归零，生效前/同毫秒/open/作废/无关场次逐字保留', async () => {
    const before = await seed();
    pages = [[row(opening)]];

    await syncNow(CFG);

    expect((await db.sessions.get('after'))?.summary).toMatchObject({ costFen: 0, grossFen: 1000 });
    expect((await db.sessions.get('after'))?.updatedAt).not.toBe(T0);
    for (const session of before.filter((s) => s.id !== 'after')) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual(['session:after']);
  });

  it('opening 删除用旧批次生效时间筛选，恢复生效后成本，不改早期 summary/updatedAt/outbox', async () => {
    const before = await seed(opening, 0);
    pages = [[row(opening, true)]];

    await syncNow(CFG);

    expect(await db.batches.get(opening.id)).toBeUndefined();
    expect((await db.sessions.get('after'))?.summary).toMatchObject({ costFen: 200, grossFen: 800 });
    for (const session of before.filter((s) => s.id !== 'after')) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual(['session:after']);
  });

  it.each([
    { name: '后移仍按旧值选中', oldAt: AT, nextAt: LATER, oldCost: 0, wantCost: 200 },
    { name: '前移按新值选中', oldAt: LATER, nextAt: AT, oldCost: 200, wantCost: 0 },
    { name: 'ISO offset 后移保留旧值范围', oldAt: '2026-12-05T18:00:00+08:00', nextAt: LATER, oldCost: 0, wantCost: 200 },
    { name: 'ISO offset 前移使用新值范围', oldAt: LATER, nextAt: '2026-12-05T18:00:00+08:00', oldCost: 200, wantCost: 0 }
  ])('opening 更新生效时点取新旧并集：$name', async ({ oldAt, nextAt, oldCost, wantCost }) => {
    const before = await seed({ ...opening, createdAt: oldAt }, oldCost);
    pages = [[row({ ...opening, createdAt: nextAt, updatedAt: '2026-12-06T00:00:00.000Z' })]];

    await syncNow(CFG);

    expect((await db.sessions.get('after'))?.summary?.costFen).toBe(wantCost);
    for (const session of before.filter((s) => s.id !== 'after')) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual(['session:after']);
  });

  it('opening 更新商品同时刷新旧商品与新商品的生效后场次', async () => {
    const before = await seed(opening, 0);
    pages = [[row({ ...opening, productId: 'p2', updatedAt: LATER })]];

    await syncNow(CFG);

    expect((await db.sessions.get('after'))?.summary?.costFen).toBe(200);
    expect((await db.sessions.get('unrelated'))?.summary?.costFen).toBe(0);
    for (const session of before.filter((s) => !['after', 'unrelated'].includes(s.id))) {
      expect(await db.sessions.get(session.id)).toEqual(session);
    }
    expect((await db.outbox.toArray()).map((r) => r.id).sort()).toEqual(['session:after', 'session:unrelated']);
  });

  it.each([
    { unitCostFen: 250, wantCost: 500, changed: ['before', 'equal', 'after'] },
    { unitCostFen: 0, wantCost: 0, changed: ['before', 'equal'] }
  ])('opening -> purchase 重放生效前/同刻/之后成本，只写变化场次：$unitCostFen', async ({ unitCostFen, wantCost, changed }) => {
    const before = await seed(opening, 0);
    pages = [[row({ ...opening, origin: 'purchase', unitCostFen, updatedAt: LATER })]];

    await syncNow(CFG);

    // 普通采购不受 createdAt 限制，三笔各 2 件均由转换后的批次覆盖。
    for (const id of ['before', 'equal', 'after']) {
      expect((await db.sessions.get(id))?.summary).toEqual(summary(wantCost));
    }
    for (const session of before) {
      const saved = await db.sessions.get(session.id);
      if (changed.includes(session.id)) expect(saved?.updatedAt).not.toBe(session.updatedAt);
      else expect(JSON.stringify(saved)).toBe(JSON.stringify(session));
    }
    expect((await db.outbox.toArray()).map((r) => r.id).sort()).toEqual(changed.map((id) => `session:${id}`).sort());
  });

  it.each(['purchase', undefined] as const)(
    '%s -> opening 刷新失去采购覆盖的早期与同刻场次，保留成本未变的后期场次', async (origin) => {
      const before = await seed({ ...opening, origin }, 0);
      for (const id of ['before', 'equal']) {
        await db.sessions.update(id, { summary: summary(0) });
        before.find((s) => s.id === id)!.summary = summary(0);
      }
      pages = [[row({ ...opening, updatedAt: LATER })]];

      await syncNow(CFG);

      expect((await db.sessions.get('before'))?.summary).toEqual(summary(200));
      expect((await db.sessions.get('equal'))?.summary).toEqual(summary(200));
      expect((await db.sessions.get('after'))?.summary).toEqual(summary(0));
      for (const session of before) {
        const saved = await db.sessions.get(session.id);
        if (['before', 'equal'].includes(session.id)) expect(saved?.updatedAt).not.toBe(session.updatedAt);
        else expect(JSON.stringify(saved)).toBe(JSON.stringify(session));
      }
      expect((await db.outbox.toArray()).map((r) => r.id).sort()).toEqual(['session:before', 'session:equal']);
    }
  );

  it.each([
    { name: 'opening -> purchase', fromOpening: true, oldCosts: [200, 200, 0], wantOldCosts: [200, 200, 200], wantNewCosts: [500, 500, 500], changed: ['after', 'p2-before', 'p2-equal', 'unrelated'] },
    { name: 'purchase -> opening', fromOpening: false, oldCosts: [500, 500, 500], wantOldCosts: [200, 200, 200], wantNewCosts: [600, 600, 0], changed: ['before', 'equal', 'after', 'unrelated'] }
  ])('$name 同时改商品时重放新旧商品全部候选场次，但不写内容未变的场次', async ({ fromOpening, oldCosts, wantOldCosts, wantNewCosts, changed }) => {
    await seed({ ...opening, origin: fromOpening ? 'opening' : 'purchase', unitCostFen: fromOpening ? 0 : 250 }, oldCosts[2]);
    await db.sessions.update('before', { summary: summary(oldCosts[0]) });
    await db.sessions.update('equal', { summary: summary(oldCosts[1]) });
    for (const [id, at] of [['p2-before', '2026-12-05T09:59:59.999Z'], ['p2-equal', AT]]) {
      await db.sessions.put(makeSession(id, { status: 'closed', summary: summary(600) }));
      await db.orders.put(makeOrder(`order-${id}`, 1000, id, { createdAt: at }));
      await db.lines.put(makeLine(`line-${id}`, `order-${id}`, 'p2', 2, 1000));
    }
    const before = await db.sessions.toArray();
    pages = [[row({ ...opening, productId: 'p2', origin: fromOpening ? 'purchase' : 'opening', unitCostFen: fromOpening ? 250 : 0, updatedAt: LATER })]];

    await syncNow(CFG);

    for (const [index, id] of ['before', 'equal', 'after'].entries()) {
      expect((await db.sessions.get(id))?.summary).toEqual(summary(wantOldCosts[index]));
    }
    for (const [index, id] of ['p2-before', 'p2-equal', 'unrelated'].entries()) {
      expect((await db.sessions.get(id))?.summary).toEqual(summary(wantNewCosts[index]));
    }
    for (const session of before) {
      const saved = await db.sessions.get(session.id);
      if (changed.includes(session.id)) expect(saved?.updatedAt).not.toBe(session.updatedAt);
      else expect(JSON.stringify(saved)).toBe(JSON.stringify(session));
    }
    expect((await db.outbox.toArray()).map((r) => r.id).sort()).toEqual(changed.map((id) => `session:${id}`).sort());
  });

  it('opening 快照写入失败时批次仍已提交、sync 成功，不能伪报入站失败', async () => {
    const before = await seed();
    pages = [[row(opening)]];
    const failSummary = () => { throw new Error('remote opening summary storage failed'); };
    db.sessions.hook('updating').subscribe(failSummary);
    try {
      await expect(syncNow(CFG)).resolves.toMatchObject({ pushed: 0, pulled: 1 });
    } finally {
      db.sessions.hook('updating').unsubscribe(failSummary);
    }

    expect(await db.batches.get(opening.id)).toEqual(opening);
    expect(await db.sessions.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
    expect(store.get('yh-sync-last-sync')).toBeDefined();
  });

  it('opening 同内容重放不重写快照、不制造 session outbox', async () => {
    const before = await seed(opening, 0);
    pages = [[row(opening)]];

    await syncNow(CFG);

    expect(await db.sessions.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(0);
  });

  it('opening 有本地 pending 时不应用远端删除，也不重算快照', async () => {
    const before = await seed(opening, 0);
    onPull = async () => { await enqueue('batch', opening.id); };
    pages = [[row(opening, true)]];

    await syncNow(CFG);

    expect(await db.batches.get(opening.id)).toEqual(opening);
    expect(await db.sessions.toArray()).toEqual(before);
    expect((await db.outbox.toArray()).map((r) => r.id)).toEqual([`batch:${opening.id}`]);
  });
});

describe('parseRemoteRecord 入站校验', () => {
  const cases: { name: string; kind: string; data: unknown }[] = [
    { name: 'data 为 null', kind: 'order', data: null },
    { name: 'data 为数组（展开会把下标当字段）', kind: 'order', data: [{ totalFen: 1 }] },
    { name: 'data 为字符串（展开会拆成字符）', kind: 'order', data: 'not-an-object' },
    { name: 'data 为数字', kind: 'order', data: 1 },
    { name: '金额字段是字符串', kind: 'order', data: { deviceId: 'd', operator: '我', createdAt: T0, payMethod: 'cash', totalFen: 'abc' } },
    { name: '数量字段是 NaN', kind: 'line', data: { orderId: 'o1', productId: 'p1', qtyBase: Number.NaN, amountFen: 100 } },
    { name: '数量字段为 0（下限口径）', kind: 'line', data: { orderId: 'o1', productId: 'p1', qtyBase: 0, amountFen: 100 } },
    { name: '枚举字段是数字（类型错仍拒绝）', kind: 'order', data: { deviceId: 'd', operator: '我', createdAt: T0, payMethod: 1, totalFen: 100 } },
    { name: '必填字段缺失', kind: 'product', data: { name: '大地红' } }
  ];

  for (const c of cases) {
    it(`拒绝非法远端行：${c.name}`, () => {
      expect(parseRemoteRecord(c.kind as never, c.data)).toBeNull();
    });
  }

  it('旧最小 line 补有限默认值，落库后场次让利与毛利仍为有限数', async () => {
    const minimal = { orderId: 'legacy', productId: 'p1', qtyBase: 2, amountFen: 500, extraCloudField: 'must-project' };
    expect(parseRemoteRecord('line', minimal)).toMatchObject({
      unit: 'base', qty: 2, unitPriceFen: 250, listUnitPriceFen: 250, discountFen: 0, gift: false
    });
    await db.orders.put(makeOrder('legacy', 500, 's1'));
    pages = [[{ id: 'line:legacy-line', record_id: 'legacy-line', kind: 'line', data: minimal,
      updated_at: 1000, deleted: false }]];
    await syncNow(CFG);
    const saved = await db.lines.get('legacy-line');
    expect(saved).toMatchObject({ discountFen: 0, gift: false, qty: 2 });
    expect(saved).not.toHaveProperty('extraCloudField');
    const orders = await db.orders.toArray();
    const lines = await db.lines.toArray();
    const report = sessionReport('s1', orders, lines, fifoAllocate([], orders, lines));
    expect(report).toMatchObject({ lineCount: 1, revenueFen: 500, discountFen: 0 });
    expect(Object.values(report).every((value) => Number.isFinite(value))).toBe(true);
  });

  it('旧 line 的 null 默认值兼容，未知 box 展示数量缺失不猜，非法数值仍拒绝', () => {
    const minimal = { orderId: 'o1', productId: 'p1', qtyBase: 2, amountFen: 501 };
    expect(parseRemoteRecord('line', { ...minimal, discountFen: null, gift: null })).toMatchObject({ discountFen: 0, gift: false });
    expect(parseRemoteRecord('line', { ...minimal, unit: 'box' })).not.toHaveProperty('qty');
    expect(parseRemoteRecord('line', { ...minimal, unit: 'box', qty: 1 })).toMatchObject({ qty: 1, unitPriceFen: 251 });
    for (const values of [{ discountFen: '0' }, { gift: 0 }, { qty: Infinity }, { unitPriceFen: NaN }, { amountFen: '501' }]) {
      expect(parseRemoteRecord('line', { ...minimal, ...values })).toBeNull();
    }
  });

  it('拒绝有限输入派生出 Infinity 单价的 line，不落业务或待决并留下非法诊断', async () => {
    const tiny = { orderId: 'tiny-parent', productId: 'p1', qtyBase: Number.MIN_VALUE, amountFen: 1 };
    expect(parseRemoteRecord('line', tiny)).toBeNull();
    await db.orders.put(makeOrder('tiny-parent', 1));
    pages = [[{ id: 'line:tiny-line', record_id: 'tiny-line', kind: 'line', data: tiny,
      updated_at: 1000, deleted: false }]];
    await syncNow(CFG);
    expect(await db.lines.get('tiny-line')).toBeUndefined();
    expect(await db.remotePendingLines.get('tiny-line')).toBeUndefined();
    expect(store.get('yh-sync-warn')).toContain('非法数据已跳过：line:tiny-line');
    expect(await db.outbox.count()).toBe(0);
  });

  it('合法远端行原样接受', () => {
    const order = {
      deviceId: 'dev-other',
      operator: '对方',
      createdAt: T0,
      payMethod: 'cash',
      totalFen: 2500
    };
    expect(parseRemoteRecord('order', order)).toEqual(order);
    expect(
      parseRemoteRecord('line', { orderId: 'o1', productId: 'p1', qtyBase: 2, amountFen: 500 })
    ).not.toBeNull();
  });
});