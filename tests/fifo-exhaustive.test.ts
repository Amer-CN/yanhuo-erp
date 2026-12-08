import { describe, expect, it } from 'vitest';
import { fifoAllocate, inventoryMap } from '../src/db/calc';
import type { Batch } from '../src/db/types';
import { makeAdjustment, makeBatch, makeLine, makeOrder } from './helpers';

// Independent unit-token oracle: expand each batch into individual physical units,
// take the first eligible unused token per sold unit, and price missing units from
// the original eligible token population. No production allocation/sorting helpers.
const times = [
  { text: '2026-12-05T09:00:00Z', instant: 1 },
  { text: '2026-12-05T18:00:00+08:00', instant: 2 },
  { text: '2026-12-05T06:00:00-05:00', instant: 3 }
];
const origins = [undefined, 'purchase', 'opening'] as const;

describe('bounded FIFO implementation / independent unit oracle', () => {
  it.each([[0, 2], [1, 2], [2, 0], [2, 2]])('timestamps %s/%s, 2 products, absent/1/2 quantities and void/restore states', (t1, t2) => {
    let cases = 0;
    for (const split of [false, true]) for (const reversed of [false, true]) {
      for (const q1 of [0, 1, 2]) for (const q2 of [0, 1, 2]) {
        for (const origin1 of origins) for (const origin2 of origins) {
          const definitions = [
            { q: q1, origin: origin1, product: 'p1', price: origin1 === 'opening' ? 0 : 101 },
            { q: q2, origin: origin2, product: split ? 'p2' : 'p1', price: origin2 === 'opening' ? 0 : 302 }
          ];
          const batches: Batch[] = definitions.flatMap((b, i) => b.q === 0 ? [] : [{
            ...makeBatch(`b${i}`, b.product, b.q, b.price, '2026-12-05'), origin: b.origin,
            // Equal actual creation instants force the batch-ID tie rule.
            createdAt: i === 0 ? '2026-12-05T10:00:00Z' : '2026-12-05T05:00:00-05:00'
          }]);
          const tokens = definitions.flatMap((b, i) => Array.from({ length: b.q }, () => ({ ...b, id: `b${i}`, used: false })));
          for (const s1 of [0, 1, 2]) for (const s2 of [0, 1, 2]) for (let mask = 0; mask < 4; mask++) {
            tokens.forEach((token) => { token.used = false; });
            const sales = [s1, s2].flatMap((q, i) => q === 0 ? [] : [{
              id: `o${i}`, lineId: `l${i}`, q, time: times[i === 0 ? t1 : t2],
              product: split && i === 1 ? 'p2' : 'p1', voided: Boolean(mask & (1 << i))
            }]);
            const costs: Record<string, number> = {};
            const missing: Record<string, number> = {};
            let uncoveredCost = 0;
            const active = sales.filter((sale) => !sale.voided).sort((a, b) => a.time.instant - b.time.instant || a.lineId.localeCompare(b.lineId));
            for (const sale of active) {
              const eligible = tokens.filter((token) => token.product === sale.product && (token.origin !== 'opening' || sale.time.instant > 2));
              const average = eligible.length ? Math.floor(eligible.reduce((sum, token) => sum + token.price, 0) / eligible.length + 0.5) : 0;
              costs[sale.lineId] = 0;
              for (let unit = 0; unit < sale.q; unit++) {
                const token = eligible.find((candidate) => !candidate.used);
                if (token) { token.used = true; costs[sale.lineId] += token.price; }
                else { missing[sale.lineId] = (missing[sale.lineId] ?? 0) + 1; costs[sale.lineId] += average; uncoveredCost += average; }
              }
            }
            const orders = sales.map((s) => makeOrder(s.id, 1000, 's1', { createdAt: s.time.text, voided: s.voided }));
            const lines = sales.map((s) => makeLine(s.lineId, s.id, s.product, s.q, 1000));
            const fifo = fifoAllocate(reversed ? [...batches].reverse() : batches, [...orders].reverse(), [...lines].reverse());
            const remaining = Object.fromEntries(batches.map((b) => [b.id, tokens.filter((token) => token.id === b.id && !token.used).length]));
            expect({ cost: Object.fromEntries(fifo.lineCost), missing: Object.fromEntries(fifo.uncoveredQtyByLine), remaining: Object.fromEntries(fifo.batchRemaining), fallback: fifo.uncoveredCostFen })
              .toEqual({ cost: costs, missing, remaining, fallback: uncoveredCost });
            const uncovered = Object.values(missing).reduce((sum, value) => sum + value, 0);
            expect(fifo.uncoveredQty).toBe(uncovered);
            const stock = inventoryMap(batches, orders, lines, [makeAdjustment('a', 'p1', -2)]);
            for (const product of ['p1', 'p2']) {
              const stocked = tokens.filter((token) => token.product === product).length;
              const sold = active.filter((sale) => sale.product === product).reduce((sum, sale) => sum + sale.q, 0);
              expect(stock.get(product) ?? 0).toBe(stocked - sold + (product === 'p1' ? -2 : 0));
            }
            cases++;
          }
        }
      }
    }
    expect(cases).toBe(11664);
  });
});
