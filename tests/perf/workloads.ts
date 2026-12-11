import type { AppData, Batch, SaleLine, SalesOrder, Session } from '../../src/db/types';

export type WorkloadKind = 'normal' | 'stockout' | 'opening' | 'single-product-stockout';
export interface Workload {
  kind: WorkloadKind;
  source: 'synthetic-fixed-seed-v1';
  seed: 20261210;
  data: AppData;
}
const T0 = Date.parse('2026-10-01T02:00:00.000Z');
const iso = (at: number) => new Date(at).toISOString();
const key = (prefix: string, n: number) => `${prefix}${String(n).padStart(6, '0')}`;

export function makeWorkload(kind: WorkloadKind): Workload {
  const productCount = kind === 'normal' ? 200 : kind === 'single-product-stockout' ? 1 : 10;
  const batchCount = kind === 'normal' ? 400 : kind === 'opening' ? 2500 : 5000;
  const orderCount = kind === 'normal' ? 3000 : 6000;
  const sessionCount = kind === 'normal' ? 40 : 20;
  const products: AppData['products'] = Array.from({ length: productCount }, (_, i) => ({
    id: key('p', i), name: `生成商品${i}`, category: i % 2 ? '烟花' : '炮', unitBase: '个',
    boxQty: 10, priceList: 1000 + i, negotiable: true, archived: false, sortOrder: i,
    createdAt: iso(T0 - 86400_000), updatedAt: iso(T0 - 86400_000)
  }));
  const sessions: Session[] = Array.from({ length: sessionCount }, (_, i) => ({
    id: key('s', i), deviceId: i % 2 ? 'synthetic-a' : 'synthetic-b',
    startedAt: iso(T0 + i * 86400_000), closedAt: iso(T0 + i * 86400_000 + 10 * 3600_000),
    status: 'closed', openedBy: '生成场景', closedBy: '生成场景', patchedCount: 0,
    updatedAt: iso(T0 + i * 86400_000 + 10 * 3600_000)
  }));
  const batches: Batch[] = Array.from({ length: batchCount }, (_, i) => {
    const isOpening = kind === 'opening' && i < productCount;
    const at = isOpening ? iso(T0 + 100 * 86400_000) : iso(T0 - 86400_000 + i * 1000);
    return {
      id: key('b', i), productId: key('p', i % productCount),
      ...(isOpening ? { origin: 'opening' as const } : { origin: 'purchase' as const }),
      qtyBase: kind === 'normal' ? 10000 : isOpening ? 100000 : 1,
      unitCostFen: isOpening ? 0 : 500 + (i % 17),
      // Carryovers precede all purchases in FIFO, but are not effective for these sales.
      receivedAt: isOpening ? '2026-01-01' : '2026-09-01',
      createdAt: at, updatedAt: at, deviceId: 'synthetic-a'
    };
  });
  const orders: SalesOrder[] = [];
  const lines: SaleLine[] = [];
  for (let i = 0; i < orderCount; i++) {
    const sessionIndex = Math.floor(i * sessionCount / orderCount);
    const at = iso(T0 + sessionIndex * 86400_000 + (i % Math.ceil(orderCount / sessionCount)) * 30_000);
    const orderId = key('o', i);
    const children: string[] = [];
    let totalFen = 0;
    for (let j = 0; j < 2; j++) {
      const id = key('l', i * 2 + j);
      const pid = kind === 'normal' && i % 5 !== 0 ? (i * 2 + j) % 20 : (i * 2 + j) % productCount;
      const qtyBase = 1 + ((i + j) % 5);
      const gift = i % 37 === 0 && j === 1;
      const listUnitPriceFen = 1000 + pid;
      const amountFen = gift ? 0 : qtyBase * (listUnitPriceFen - i % 11);
      totalFen += amountFen;
      children.push(id);
      lines.push({ id, orderId, productId: key('p', pid), qtyBase, unit: 'base', qty: qtyBase,
        listUnitPriceFen, unitPriceFen: gift ? 0 : Math.round(amountFen / qtyBase), amountFen,
        discountFen: gift ? 0 : listUnitPriceFen * qtyBase - amountFen,
        ...(gift ? { gift: true } : {}), updatedAt: at });
    }
    orders.push({ id: orderId, createdAt: at, updatedAt: at, deviceId: i % 2 ? 'synthetic-a' : 'synthetic-b',
      operator: '生成场景', payMethod: (['cash', 'wechat', 'alipay'] as const)[i % 3],
      totalFen, sessionId: key('s', sessionIndex), lineIds: children,
      ...(i % 101 === 0 ? { voided: true } : {}) });
  }
  return { kind, source: 'synthetic-fixed-seed-v1', seed: 20261210,
    data: { products, batches, orders, lines, sessions, settings: [], adjustments: [] } };
}
