import { describe, expect, it } from 'vitest';
import { fifoAllocate } from './perf/algorithm-reference';
import { makeWorkload, type WorkloadKind } from './perf/workloads';

const counts: Record<WorkloadKind, { products: number; batches: number; orders: number; lines: number; sessions: number }> = {
  normal: { products: 200, batches: 400, orders: 3000, lines: 6000, sessions: 40 },
  stockout: { products: 10, batches: 5000, orders: 6000, lines: 12000, sessions: 20 },
  opening: { products: 10, batches: 2500, orders: 6000, lines: 12000, sessions: 20 },
  'single-product-stockout': { products: 1, batches: 5000, orders: 6000, lines: 12000, sessions: 20 }
};

describe('fixed-seed synthetic business workloads', () => {
  it.each(Object.keys(counts) as WorkloadKind[])('%s workload is deterministic, connected, and labeled synthetic', (kind) => {
    const a = makeWorkload(kind);
    const b = makeWorkload(kind);
    expect(a.source).toBe('synthetic-fixed-seed-v1');
    expect(a.seed).toBe(20261210);
    expect(a.data).toEqual(b.data);
    expect({
      products: a.data.products.length, batches: a.data.batches.length, orders: a.data.orders.length,
      lines: a.data.lines.length, sessions: a.data.sessions.length
    }).toEqual(counts[kind]);
    const orderIds = new Set(a.data.orders.map((row) => row.id));
    expect(a.data.lines.every((row) => orderIds.has(row.orderId))).toBe(true);
    expect(a.data.orders.every((row) => row.sessionId && a.data.sessions.some((s) => s.id === row.sessionId))).toBe(true);
  });

  it('normal load represents stocked seasonal use without introducing missing-cost sales', () => {
    const { data } = makeWorkload('normal');
    const fifo = fifoAllocate(data.batches, data.orders, data.lines);
    expect(fifo.uncoveredQty).toBe(0);
    expect(data.orders.some((row) => row.voided)).toBe(true);
    expect(data.lines.some((row) => row.gift)).toBe(true);
    expect(new Set(data.orders.map((row) => row.sessionId)).size).toBe(40);
  });

  it('stockout workload explicitly creates repeated missing-batch fallback work', () => {
    const { data } = makeWorkload('stockout');
    const fifo = fifoAllocate(data.batches, data.orders, data.lines);
    expect(fifo.uncoveredQty).toBeGreaterThan(0);
    expect(fifo.uncoveredQtyByLine.size).toBeGreaterThan(0);
  });

  it('single-product stockout is an explicitly concentrated stress boundary, not a normal case', () => {
    const { data } = makeWorkload('single-product-stockout');
    expect(data.products).toHaveLength(1);
    expect(new Set(data.lines.map((line) => line.productId))).toEqual(new Set(['p000000']));
    expect(data.batches.reduce((sum, batch) => sum + batch.qtyBase, 0))
      .toBeLessThan(data.lines.reduce((sum, line) => sum + line.qtyBase, 0));
  });

  it('opening workload places not-yet-effective carryover ahead of depleted purchases', () => {
    const { data } = makeWorkload('opening');
    const openings = data.batches.filter((row) => row.origin === 'opening');
    expect(openings.length).toBe(10);
    expect(data.orders.every((row) => Date.parse(row.createdAt) < Date.parse(openings[0].createdAt))).toBe(true);
    const fifo = fifoAllocate(data.batches, data.orders, data.lines);
    expect(fifo.uncoveredQty).toBeGreaterThan(0);
    for (const opening of openings) expect(fifo.batchRemaining.get(opening.id)).toBe(opening.qtyBase);
  });
});
