// G6/G32 public-source characterization using fake HTTP and fake-indexeddb.
// yh-sync-disabled remains set; tests pass an explicit local config and all fetches are loopback-only fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { adoptRemoteConflict, loadConflicts, syncNow } from '../src/db/sync';
import { voidOrder } from '../src/db/repo';
import { SyncCoordinator, __setSyncControlForTest } from '../src/db/syncControl';
import type { SyncConfig } from '../src/db/syncTypes';
import { makeLine, makeOrder, resetDb, T0 } from './helpers';
import { confirmReconnect, prepareReconnect } from '../src/db/syncReconnect';
import { restoreLocalBackup } from '../src/db/dataRecovery';
import { backupDb } from '../src/db/backup';
import { EMPTY_DATA } from '../src/db/types';

const CFG: SyncConfig = { url: 'http://127.0.0.1:54321', anonKey: 'fake-local-key', ledgerKey: 'ledger-a' };
const V2 = {
  protocolVersion: 2, conflictTarget: 'ledger,id', ledgerScoped: true, clearRpcEnabled: true,
  clearEpoch: 0, epochHeader: 'x-yh-clear-epoch', epochHeaderRequired: false
};
const store = new Map<string, string>();
let rows: Record<string, unknown>[];
let pushed: Record<string, unknown>[][];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function remoteOrder(id: string, totalFen: number, payMethod: 'cash' | 'wechat' | 'alipay', businessAt: string, transportAt: number): Record<string, unknown> {
  return {
    id: `order:${id}`, record_id: id, kind: 'order',
    data: { id, deviceId: 'other-device', operator: '另一台', createdAt: T0,
      payMethod, totalFen, updatedAt: businessAt },
    updated_at: transportAt, record_updated_at: Date.parse(businessAt), deleted: false
  };
}

function pullRows(url: URL): Record<string, unknown>[] {
  if (url.searchParams.has('id')) return [];
  const or = url.searchParams.get('or');
  const pair = or?.match(/updated_at\.gt\.(\d+),and\(updated_at\.eq\.\d+,id\.gt\.([^\)]+)\)/);
  const gte = url.searchParams.get('updated_at')?.match(/^gte\.(\d+)$/);
  return rows.filter((row) => {
    if (pair) return Number(row.updated_at) > Number(pair[1]) ||
      (Number(row.updated_at) === Number(pair[1]) && String(row.id) > pair[2]);
    if (gte) return Number(row.updated_at) >= Number(gte[1]);
    return true;
  }).sort((a, b) => Number(a.updated_at) - Number(b.updated_at) || String(a.id).localeCompare(String(b.id)))
    .slice(0, Number(url.searchParams.get('limit') ?? 500));
}

beforeEach(async () => {
  await resetDb();
  await backupDb.snapshots.clear();
  store.clear();
  store.set('yh-sync-disabled', '1');
  rows = [];
  pushed = [];
  __setSyncControlForTest(new SyncCoordinator(db, db.syncMeta));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear()
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== '127.0.0.1' || url.port !== '54321') throw new Error(`blocked non-fixture fetch: ${url.host}`);
    if (url.pathname.endsWith('/rpc/yh_sync_capabilities')) return json(V2);
    if (url.pathname.endsWith('/yh_records') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body ?? '[]')) as Record<string, unknown>[];
      pushed.push(payload);
      // Stateful acceptance: a successful fake POST really replaces the fake cloud version.
      const cloud = new Map(rows.map((row) => [row.id, row]));
      for (const row of payload) cloud.set(row.id, structuredClone(row));
      rows = [...cloud.values()];
      return new Response(null, { status: 201 });
    }
    if (url.pathname.endsWith('/yh_records')) return json(pullRows(url));
    throw new Error(`unexpected fixture request: ${init?.method ?? 'GET'} ${url.pathname}`);
  }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  __setSyncControlForTest(undefined);
  await resetDb();
  await backupDb.snapshots.clear();
});

describe('sync/G6 conflict snapshot lifecycle', () => {
  it('characterizes whether convergence retires the old snapshot and what its action applies', async () => {
    const oldBusinessAt = '2026-12-01T10:00:00.000Z';
    const newBusinessAt = '2026-12-01T11:00:00.000Z';
    const oldTransportAt = Date.parse('2026-12-01T10:05:00.000Z');
    await db.orders.put(makeOrder('same-id', 1000, 's1', { operator: '本机', updatedAt: oldBusinessAt }));
    await db.lines.put(makeLine('same-line', 'same-id', 'product-1', 1, 1000));
    rows = [remoteOrder('same-id', 1000, 'wechat', oldBusinessAt, oldTransportAt)];

    await syncNow(CFG);
    const afterConflict = await loadConflicts();
    expect(afterConflict).toHaveLength(1);
    expect(afterConflict[0]).toMatchObject({ recordId: 'same-id', remoteText: expect.stringContaining('微信') });
    const conflict = (await db.conflicts.toArray())[0];
    expect(afterConflict[0]).toMatchObject({ canAdopt: true, disabledReason: undefined });

    // The queued local winner is actually accepted by the stateful fake cloud on the next sync.
    await syncNow(CFG);
    expect((rows[0].data as Record<string, unknown>).payMethod).toBe('cash');
    expect(await db.conflicts.get(conflict.id!)).toEqual(conflict);

    // A later peer version has a newer business time; both sides now converge to it too.
    rows = [remoteOrder('same-id', 1000, 'alipay', newBusinessAt, Date.now() + 1000)];
    await syncNow(CFG);
    expect(await db.orders.get('same-id')).toMatchObject({ totalFen: 1000, payMethod: 'alipay', updatedAt: newBusinessAt });
    expect(await db.conflicts.get(conflict.id!)).toEqual(conflict);
    expect(await loadConflicts()).toHaveLength(1);

    const beforeAdoption = await db.orders.get('same-id');
    const queueBefore = await db.outbox.toArray();
    const requestsBeforeAdoption = vi.mocked(fetch).mock.calls.length;
    await expect(adoptRemoteConflict(conflict.id!)).rejects.toThrow(/本机记录已更新|旧冲突操作已失效/);
    expect(vi.mocked(fetch).mock.calls.length).toBe(requestsBeforeAdoption);
    expect(await db.orders.get('same-id')).toEqual(beforeAdoption);
    expect(await db.conflicts.get(conflict.id!)).toEqual(conflict);
    expect(await db.outbox.toArray()).toEqual(queueBefore);
    expect((await loadConflicts())[0]).toMatchObject({ canAdopt: false, disabledReason: expect.stringContaining('仅供核对') });
    console.info('[audit G6]', JSON.stringify({ conflictPreserved: true, staleActionRejected: true,
      currentPayMethod: beforeAdoption?.payMethod, outbox: queueBefore.length }));
  });
});

describe('sync/G6 retained conflict action safety', () => {
  it('allows adopting a retained conflict while its local baseline remains unchanged', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    await db.orders.put(makeOrder('same-id', 1000, 's1', { updatedAt: at }));
    await db.lines.put(makeLine('same-line', 'same-id', 'product-1', 1, 1000));
    rows = [remoteOrder('same-id', 1000, 'wechat', at, Date.parse(at))];
    await syncNow(CFG);
    await syncNow(CFG); // ACK the local-winner repush; no business row changes locally.

    const [eligible] = await loadConflicts();
    expect(eligible).toMatchObject({ canAdopt: true, remoteText: expect.stringContaining('微信') });
    expect(await db.outbox.count()).toBe(0);
    await adoptRemoteConflict(eligible.id);
    expect(await db.orders.get('same-id')).toMatchObject({ totalFen: 1000, payMethod: 'wechat', updatedAt: at });
    expect(await db.conflicts.get(eligible.id)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
  });

  it('rechecks an eligible conflict baseline inside the adoption transaction', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    await db.orders.put(makeOrder('same-id', 1000, 's1', { updatedAt: at }));
    await db.lines.put(makeLine('same-line', 'same-id', 'product-1', 1, 1000));
    rows = [remoteOrder('same-id', 1000, 'wechat', at, Date.parse(at))];
    await syncNow(CFG);
    await syncNow(CFG);
    const [eligible] = await loadConflicts();
    expect(eligible.canAdopt).toBe(true);

    await voidOrder('same-id'); // a real competing repository transaction after list/read eligibility.
    const changed = await db.orders.get('same-id');
    const queued = await db.outbox.toArray();
    await expect(adoptRemoteConflict(eligible.id)).rejects.toThrow(/本机记录已更新|旧冲突操作已失效/);
    expect(await db.orders.get('same-id')).toEqual(changed);
    expect(await db.conflicts.get(eligible.id)).toBeTruthy();
    expect(await db.outbox.toArray()).toEqual(queued);
  });
});

describe('sync/G32 scope diagnostics and known ids', () => {
  it('retains a previous-scope id across confirmed rebind and reports a later new row as restored', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    rows = [remoteOrder('shared-id', 0, 'cash', at, Date.parse(at))];
    await syncNow(CFG);
    expect(JSON.parse(store.get('yh-sync-known-ids')!)).toContain('order:shared-id');

    // A real scope-A tombstone removes the row; the seen-id history intentionally survives deletion.
    rows = [{ id: 'order:shared-id', record_id: 'shared-id', kind: 'order', data: {},
      updated_at: Date.parse(at) + 1, deleted: true }];
    await syncNow(CFG);
    expect(await db.orders.get('shared-id')).toBeUndefined();
    rows = [{ id: 'product:bad-a', record_id: 'bad-a', kind: 'product', data: { name: 'incomplete' },
      updated_at: Date.parse(at) + 2, deleted: false }];
    await syncNow(CFG);
    const oldWarning = store.get('yh-sync-warn');
    expect(oldWarning).toContain('product:bad-a');

    // Scope B has no row at preview/confirmation. This is a real successful rebind with an empty union.
    rows = [];
    const other = { ...CFG, ledgerKey: 'ledger-b' };
    const preview = await prepareReconnect(other);
    await confirmReconnect(preview, {});
    expect(store.get('yh-sync-ledger')).toBe('ledger-b');
    expect(store.get('yh-sync-warn')).toBe(oldWarning);
    expect(JSON.parse(store.get('yh-sync-known-ids')!)).toContain('order:shared-id');

    // B later receives this ID for the first time (legal across scopes, e.g. copied/imported IDs).
    rows = [remoteOrder('shared-id', 0, 'cash', at, Date.parse(at) + 100)];
    const result = await syncNow(other);
    expect(result.pulledOrders).toBe(0);
    expect(result.impact.restored).toEqual([expect.objectContaining({ type: 'restored', kind: 'order', recordId: 'shared-id' })]);
    expect(await db.orders.get('shared-id')).toMatchObject({ id: 'shared-id', totalFen: 0 });
    expect(store.get('yh-sync-warn')).toContain('product:bad-a');
    console.info('[audit G32]', JSON.stringify({ ledger: store.get('yh-sync-ledger'),
      knownIds: JSON.parse(store.get('yh-sync-known-ids')!), warning: store.get('yh-sync-warn'),
      pulledOrders: result.pulledOrders, restored: result.impact.restored.map(({ type, kind, recordId }) => ({ type, kind, recordId })),
      localRowPresent: Boolean(await db.orders.get('shared-id')) }));
  });

  it('does not mislabel rows already adopted by the confirmed rebind', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    rows = [remoteOrder('shared-id', 0, 'cash', at, Date.parse(at))];
    await syncNow(CFG);
    rows = [{ id: 'order:shared-id', record_id: 'shared-id', kind: 'order', data: {},
      updated_at: Date.parse(at) + 1, deleted: true }];
    await syncNow(CFG);
    rows = [remoteOrder('shared-id', 0, 'cash', at, Date.parse(at) + 100)];
    const other = { ...CFG, ledgerKey: 'ledger-b' };
    const preview = await prepareReconnect(other);
    await confirmReconnect(preview, {});
    const result = await syncNow(other);
    expect(result.impact.restored).toEqual([]);
    expect(await db.orders.get('shared-id')).toMatchObject({ id: 'shared-id', totalFen: 0 });
  });

  it('clears known ids and warnings on actual local recovery while keeping sync disabled', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    rows = [remoteOrder('shared-id', 0, 'cash', at, Date.parse(at)),
      { id: 'product:bad-a', record_id: 'bad-a', kind: 'product', data: { name: 'incomplete' },
        updated_at: Date.parse(at) + 1, deleted: false }];
    await syncNow(CFG);
    expect(store.has('yh-sync-known-ids')).toBe(true);
    expect(store.has('yh-sync-warn')).toBe(true);
    await restoreLocalBackup({ app: 'yanhuo-erp', version: 2, exportedAt: new Date().toISOString(),
      deviceId: 'fixture-device', data: structuredClone(EMPTY_DATA) });
    expect(store.has('yh-sync-known-ids')).toBe(false);
    expect(store.has('yh-sync-warn')).toBe(false);
    expect(store.get('yh-sync-disabled')).toBe('1');
    expect(await db.syncMeta.get('recovery-pending')).toBeUndefined();
  });
});
