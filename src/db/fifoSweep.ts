import type { Batch, SaleLine, SalesOrder } from './types';
import type { FifoResult } from './calc';

interface Stock {
  id: string;
  qty: number;
  unit: number;
  at: number;
  opening: boolean;
  key: string;
}
interface ProductStock {
  rows: Stock[];
  openings: number[];
  nextOpening: number;
  available: number[];
  cursor: number;
  qty: bigint;
  cost: bigint;
}

// Rank is the original batchOrderKey order, not the opening activation order.
function push(heap: number[], rank: number) {
  let child = heap.length;
  heap.push(rank);
  while (child > 0) {
    const parent = (child - 1) >>> 1;
    if (heap[parent] <= rank) break;
    heap[child] = heap[parent];
    child = parent;
  }
  heap[child] = rank;
}
function pop(heap: number[]) {
  const last = heap.pop()!;
  if (heap.length === 0) return;
  let parent = 0;
  while (parent * 2 + 1 < heap.length) {
    let child = parent * 2 + 1;
    if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
    if (last <= heap[child]) break;
    heap[parent] = heap[child];
    parent = child;
  }
  heap[parent] = last;
}

/**
 * Event sweep for canonical ledger rows. Undefined selects calc's unchanged legacy path.
 * Each batch contributes its original eligible quantity/cost exactly once. The queue
 * only contains eligible, nonempty batches; future openings cannot pin a cursor.
 * All indexes, heap and exact sums belong to this invocation (no memoized result).
 */
export function fifoSweep(
  batches: Batch[], orders: SalesOrder[], lines: SaleLine[], batchKey: (batch: Batch) => string
): FifoResult | undefined {
  const orderInstant = new Map<string, number>();
  const orderIds = new Set<string>();
  for (const order of orders) {
    if (orderIds.has(order.id)) return undefined;
    orderIds.add(order.id);
    if (!order.voided) {
      const at = Date.parse(order.createdAt);
      if (!Number.isFinite(at)) return undefined;
      orderInstant.set(order.id, at);
    }
  }
  const timed: { line: SaleLine; instant: number }[] = [];
  const lineIds = new Set<string>();
  for (const line of lines) {
    if (lineIds.has(line.id)) return undefined;
    lineIds.add(line.id);
    const instant = orderInstant.get(line.orderId);
    if (instant === undefined) continue;
    if (!Number.isSafeInteger(line.qtyBase) || line.qtyBase < 0) return undefined;
    timed.push({ line, instant });
  }
  timed.sort((a, b) => a.instant - b.instant || (a.line.id < b.line.id ? -1 : a.line.id > b.line.id ? 1 : 0));

  const byProduct = new Map<string, ProductStock>();
  const batchRemaining = new Map<string, number>();
  for (const batch of batches) {
    const qty = batch.qtyBase;
    const unit = batch.unitCostFen;
    if (batchRemaining.has(batch.id) || !Number.isSafeInteger(qty) || qty < 0 ||
        !Number.isSafeInteger(unit) || unit < 0) return undefined;
    const opening = batch.origin === 'opening';
    const at = opening ? Date.parse(batch.createdAt) : -Infinity;
    if (opening && !Number.isFinite(at)) return undefined;
    batchRemaining.set(batch.id, qty);
    let stock = byProduct.get(batch.productId);
    if (!stock) {
      stock = { rows: [], openings: [], nextOpening: 0, available: [], cursor: 0, qty: 0n, cost: 0n };
      byProduct.set(batch.productId, stock);
    }
    stock.rows.push({ id: batch.id, qty, unit, at, opening, key: batchKey(batch) });
  }
  for (const stock of byProduct.values()) {
    stock.rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    for (let i = 0; i < stock.rows.length; i++) {
      const row = stock.rows[i];
      if (row.opening) stock.openings.push(i);
      else {
        stock.qty += BigInt(row.qty);
        stock.cost += BigInt(row.qty) * BigInt(row.unit);
      }
    }
    stock.openings.sort((a, b) => stock.rows[a].at - stock.rows[b].at || a - b);
    if (stock.openings.length > 0) {
      for (let i = 0; i < stock.rows.length; i++) {
        if (!stock.rows[i].opening && stock.rows[i].qty > 0) push(stock.available, i);
      }
    }
  }

  const lineCost = new Map<string, number>();
  const uncoveredQtyByLine = new Map<string, number>();
  let uncoveredQty = 0;
  let uncoveredCostFen = 0;
  for (const { line, instant } of timed) {
    const stock = byProduct.get(line.productId);
    let left = line.qtyBase;
    let cost = 0;
    if (stock) {
      const hasOpenings = stock.openings.length > 0;
      // Strict actual-time gate: opening at exactly the order instant is invisible.
      while (stock.nextOpening < stock.openings.length && stock.rows[stock.openings[stock.nextOpening]].at < instant) {
        const rank = stock.openings[stock.nextOpening++];
        const row = stock.rows[rank];
        stock.qty += BigInt(row.qty);
        stock.cost += BigInt(row.qty) * BigInt(row.unit);
        if (row.qty > 0) push(stock.available, rank);
      }
      while (left > 0) {
        let rank: number;
        if (hasOpenings) {
          if (stock.available.length === 0) break;
          rank = stock.available[0];
        } else {
          while (stock.cursor < stock.rows.length && stock.rows[stock.cursor].qty <= 0) stock.cursor++;
          if (stock.cursor === stock.rows.length) break;
          rank = stock.cursor;
        }
        const row = stock.rows[rank];
        const take = Math.min(row.qty, left);
        cost += take * row.unit;
        row.qty -= take;
        batchRemaining.set(row.id, row.qty);
        left -= take;
        if (row.qty === 0 && hasOpenings) pop(stock.available);
      }
      if (left > 0) {
        // Original eligible quantities, not the remaining stock; exact nonnegative half-up.
        const unit = stock.qty > 0n ? Number((2n * stock.cost + stock.qty) / (2n * stock.qty)) : 0;
        cost += left * unit;
        uncoveredCostFen += left * unit;
      }
    }
    if (left > 0) {
      uncoveredQty += left;
      uncoveredQtyByLine.set(line.id, left);
    }
    lineCost.set(line.id, cost);
  }
  return { lineCost, batchRemaining, uncoveredQty, uncoveredCostFen, uncoveredQtyByLine };
}
