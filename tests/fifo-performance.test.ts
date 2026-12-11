import { describe, expect, it } from 'vitest';
import { makeWorkload, type WorkloadKind } from './perf/workloads';
import { fifoAllocate as frozenFifo } from './perf/algorithm-reference';
import { fifoSweep } from '../src/db/fifoSweep';
import { batchOrderKey, fifoAllocate } from '../src/db/calc';
import { makeBatch, makeLine, makeOrder } from './helpers';
import type { Batch } from '../src/db/types';

const stressKinds: WorkloadKind[] = ['normal', 'stockout', 'opening'];

describe('FIFO indexed event sweep', () => {
  it.each(stressKinds)('matches every output and iteration order for %s workload', (kind) => {
    const { data } = makeWorkload(kind);
    const before = structuredClone(data);
    const actual = fifoAllocate(data.batches, data.orders, data.lines);
    const expected = frozenFifo(data.batches, data.orders, data.lines);
    expect(actual).toEqual(expected);
    if (!actual) throw new Error('Canonical fixture unexpectedly chose legacy FIFO');
    for (const key of ['lineCost', 'batchRemaining', 'uncoveredQtyByLine'] as const) {
      expect([...actual[key]]).toEqual([...expected[key]]);
    }
    expect(data).toEqual(before);
    if (kind === 'stockout') expect(expected.uncoveredQty).toBeGreaterThan(0);
  });

  it('does not reread all batch costs for every uncovered sale at the public FIFO entry', () => {
    const { data } = makeWorkload('stockout');
    let reads = 0;
    const batches = data.batches.map((batch) => ({ ...batch,
      get unitCostFen() { reads++; return batch.unitCostFen; }
    }));
    const result = fifoAllocate(batches, data.orders, data.lines);
    expect(result.uncoveredQtyByLine.size).toBeGreaterThan(9_000);
    expect(reads).toBeLessThan(data.batches.length * 20);
  });

  it('activates out-of-FIFO-order openings strictly after their actual instant', () => {
    const batches = [
      { ...makeBatch('open-a', 'p1', 2, 0, '2026-01-01'), origin: 'opening' as const, createdAt: '2026-01-01T02:00:00Z' },
      makeBatch('purchase', 'p1', 2, 100, '2026-01-02'),
      { ...makeBatch('open-b', 'p1', 2, 50, '2026-01-03'), origin: 'opening' as const, createdAt: '2026-01-01T01:00:00Z' }
    ];
    const orders = [0, 1, 2].map((i) => makeOrder(`o${i}`, 1000, 's1', { createdAt: `2026-01-01T0${i}:00:00Z` }));
    const lines = orders.map((order, i) => makeLine(`l${i}`, order.id, 'p1', 3, 1000));
    orders.push(makeOrder('o3', 1000, 's1', { createdAt: '2026-01-01T02:00:00.001Z' }));
    lines.push(makeLine('l3', 'o3', 'p1', 3, 1000));
    const actual = fifoAllocate(batches, orders, lines);
    expect([...actual.lineCost]).toEqual([['l0', 300], ['l1', 300], ['l2', 175], ['l3', 50]]);
    expect([...actual.uncoveredQtyByLine]).toEqual([['l0', 1], ['l1', 3], ['l2', 1], ['l3', 1]]);
    expect(actual).toEqual(frozenFifo(batches, orders, lines));
  });

  it('keeps full old fallback semantics for malformed legacy values and duplicate IDs', () => {
    const order = makeOrder('o1', 1, 's1', { createdAt: '2026-11-02T00:00:00Z' });
    const line = makeLine('l1', 'o1', 'p1', 10, 1000);
    for (const value of [-1, 1.5, NaN, Infinity, -Infinity]) {
      const batch = makeBatch('b1', 'p1', 1, value);
      expect(fifoAllocate([batch], [order], [line])).toEqual(frozenFifo([batch], [order], [line]));
      const qtyBatch = { ...batch, unitCostFen: 10, qtyBase: value };
      expect(fifoAllocate([qtyBatch], [order], [line])).toEqual(frozenFifo([qtyBatch], [order], [line]));
    }
    const batch = makeBatch('b1', 'p1', 2, 100);
    const duplicate: Batch[] = [batch, { ...batch, unitCostFen: 200 }];
    expect(fifoAllocate(duplicate, [order], [line])).toEqual(frozenFifo(duplicate, [order], [line]));
    const badOrder = { ...order, createdAt: 'invalid' };
    expect(fifoAllocate([batch], [badOrder], [line])).toEqual(frozenFifo([batch], [badOrder], [line]));
    expect(fifoSweep([batch], [order], [line], batchOrderKey)).toBeDefined();
  });

  it('matches interleaved activation/heap order for 1000 deterministic mixed ledgers', () => {
    let seed = 20261210;
    const next = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
    const at = (tick: number, offset: boolean) => offset
      ? new Date(Date.UTC(2026, 0, 1, tick + 8)).toISOString().replace('Z', '+08:00')
      : new Date(Date.UTC(2026, 0, 1, tick)).toISOString();
    for (let round = 0; round < 1000; round++) {
      const batches = Array.from({ length: 12 }, (_, i) => ({
        ...makeBatch(`b${i}`, `p${next(3)}`, next(6), next(600), `2026-01-0${next(8) + 1}`),
        createdAt: at(next(6), Boolean(next(2))), ...(next(2) ? { origin: 'opening' as const } : {})
      }));
      const orders = Array.from({ length: 18 }, (_, i) => makeOrder(`o${i}`, 1000, 's1', {
        createdAt: at(next(8), Boolean(next(2))), ...(next(11) === 0 ? { voided: true } : {})
      }));
      const lines = Array.from({ length: 36 }, (_, i) => makeLine(`l${String(i).padStart(3, '0')}`, `o${next(20)}`, `p${next(4)}`, next(8), 1000));
      const actual = fifoAllocate(batches, orders, lines);
      const expected = frozenFifo(batches, orders, lines);
      expect(actual, `mixed round ${round}`).toEqual(expected);
      expect([...actual.lineCost]).toEqual([...expected.lineCost]);
      expect([...actual.uncoveredQtyByLine]).toEqual([...expected.uncoveredQtyByLine]);
    }
  });

  it('retains exact half-up missing-cost rounding when quantities or costs exceed safe sum precision', () => {
    const M = Number.MAX_SAFE_INTEGER;
    const order = makeOrder('o', 1000, 's1');
    const batches = [makeBatch('b1', 'p1', 1, M), makeBatch('b2', 'p1', 1, M - 1)];
    const lines = [makeLine('a', 'o', 'p1', 2, 1000), makeLine('z', 'o', 'p1', 1, 1000)];
    const actual = fifoAllocate(batches, [order], lines);
    expect(actual.lineCost.get('z')).toBe(M);
    expect(actual).toEqual(frozenFifo(batches, [order], lines));
    const hugeQty = [makeBatch('b1', 'p1', M, 2), makeBatch('b2', 'p1', M - 1, 3)];
    const hugeLines = [makeLine('a', 'o', 'p1', M, 1000), makeLine('b', 'o', 'p1', M, 1000), makeLine('z', 'o', 'p1', 1, 1000)];
    expect(fifoAllocate(hugeQty, [order], hugeLines)).toEqual(frozenFifo(hugeQty, [order], hugeLines));
    expect(fifoAllocate(hugeQty, [order], hugeLines).lineCost.get('z')).toBe(2);
  });

  it('refuses non-finite active-order instants and duplicate batch keys', () => {
    const base = makeWorkload('normal').data;
    const keyOf = (batch: typeof base.batches[number]) => `${batch.receivedAt}|${batch.createdAt}|${batch.id}`;
    const badTimes = base.orders.map((order, i) => i === 1 ? { ...order, createdAt: 'not-a-date' } : order);
    expect(fifoSweep(base.batches, badTimes, base.lines, keyOf)).toBeUndefined();
    expect(fifoSweep([{ ...base.batches[0], id: base.batches[1].id }, ...base.batches.slice(1)], base.orders, base.lines, keyOf)).toBeUndefined();
  });
});
