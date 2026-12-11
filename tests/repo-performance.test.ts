import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/db';
import { saveRecord, type RecordInput } from '../src/db/repo';
import * as frozenRepo from './perf/repo-reference';
import { fifoAllocate, sessionReport } from './perf/algorithm-reference';
import { makeBatch, makeLine, makeOrder, makeProduct, makeSession, resetDb } from './helpers';

const T = '2026-11-01T08:00:00.000Z';
let sequence = 0;
beforeEach(async () => {
  await resetDb();
  vi.setSystemTime(new Date(T));
  sequence = 0;
  vi.stubGlobal('crypto', { randomUUID: () => `repo-perf-${sequence++}` });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function fixture(closed: boolean) {
  const products = Array.from({ length: 8 }, (_, i) => makeProduct(`p${i}`));
  const batches = products.flatMap((p) => [makeBatch(`cheap-${p.id}`, p.id, 1, 100, '2026-10-01'), makeBatch(`dear-${p.id}`, p.id, 100, 500, '2026-10-02')]);
  const sessions = Array.from({ length: 4 }, (_, i) => makeSession(`s${i}`, {
    status: closed ? 'closed' : 'open', ...(closed ? { closedAt: '2026-11-02T12:00:00Z' } : {})
  }));
  sessions.push(makeSession('probe'));
  const orders = sessions.slice(0, 4).map((s, i) => makeOrder(`o${i}`, 8000, s.id, { createdAt: '2026-11-02T09:00:00Z' }));
  const lines = orders.flatMap((o) => products.map((p) => makeLine(`${o.id}-${p.id}`, o.id, p.id, 1, 1000)));
  const fifo = fifoAllocate(batches, orders, lines);
  if (closed) for (const session of sessions.slice(0, 4)) session.summary = sessionReport(session.id, orders, lines, fifo);
  await db.products.bulkPut(products);
  await db.batches.bulkPut(batches);
  await db.sessions.bulkPut(sessions);
  await db.orders.bulkPut(orders);
  await db.lines.bulkPut(lines);
  const probe: RecordInput = { commandId: 'probe-order', deviceId: 'probe-device', operator: '生成测试', sessionId: 'probe', payMethod: 'cash',
    lines: products.map((p) => ({ productId: p.id, qtyBase: 1, unit: 'base', listUnitPriceFen: 1000, unitPriceFen: 1000, amountFen: 1000 })) };
  return probe;
}

async function snapshot() {
  const [orders, lines, sessions, outbox] = await Promise.all([db.orders.toArray(), db.lines.toArray(), db.sessions.toArray(), db.outbox.toArray()]);
  return { orders, lines, sessions, outbox };
}

describe('repository work proportional to affected ledger, not touched product count', () => {
  it('saves across 8 products with one parent-order lookup and no unused batch slices', async () => {
    const probe = await fixture(true);
    const parentReads = vi.spyOn(db.orders, 'bulkGet');
    const batchSlices = vi.spyOn(db.batches, 'where');
    const productIndexQuery = vi.spyOn(db.lines, 'where');
    const saved = await saveRecord(probe);
    expect(saved.totalFen).toBe(8000);
    const sessions = await db.sessions.toArray();
    expect(sessions.find((s) => s.id === 's0')?.summary?.costFen).toBe(4000);
    expect(await db.outbox.get('session:s0')).toMatchObject({ op: 'upsert' });
    expect(parentReads).toHaveBeenCalledTimes(1);
    expect(parentReads.mock.calls[0][0]).toHaveLength(5);
    expect(productIndexQuery).toHaveBeenCalledTimes(8);
    expect(productIndexQuery.mock.calls[0][0]).toBe('productId');
    expect(batchSlices).not.toHaveBeenCalled();
  });

  it('does not deserialize the whole ledger when every affected session is open', async () => {
    const probe = await fixture(false);
    const orderReads = vi.spyOn(db.orders, 'toArray');
    const batchReads = vi.spyOn(db.batches, 'toArray');
    const productIndexQuery = vi.spyOn(db.lines, 'where');
    const saved = await saveRecord(probe);
    expect(await db.orders.get(saved.id)).toEqual(saved);
    expect(await db.outbox.get(`order:${saved.id}`)).toMatchObject({ op: 'upsert' });
    expect((await db.sessions.get('s0'))?.summary).toBeUndefined();
    expect(orderReads).not.toHaveBeenCalled();
    expect(batchReads).not.toHaveBeenCalled();
    expect(productIndexQuery).toHaveBeenCalledTimes(8);
    expect(productIndexQuery.mock.calls[0][0]).toBe('productId');
  });

  it('keeps all committed orders, lines, snapshots and outbox revisions equal to the frozen implementation', async () => {
    const oldProbe = await fixture(true);
    sequence = 0;
    await frozenRepo.saveRecord(oldProbe);
    const before = await snapshot();
    await resetDb();
    const newProbe = await fixture(true);
    sequence = 0;
    await saveRecord(newProbe);
    const after = await snapshot();
    expect(after).toEqual(before);
  });
});
