import { canonicalJson } from './canonical';
import { inventoryMap } from './calc';
import { db } from './db';
import { writeWithOutbox } from './repo';
import { nowIso, uuid } from './util';
import type { Adjustment, Batch, Product, SaleLine, SalesOrder } from './types';
import type { OutboxItem } from './outbox';

export interface StocktakeSnapshot {
  productId: string;
  qtyBase: number;
  boxQty: number;
  unitBase: string;
  fingerprint: string;
  dataGeneration: number;
}

export type StocktakeResult =
  { status: 'unchanged'; qtyBase: number } | { status: 'saved'; qtyBase: number; adjustment: Adjustment };

export type StocktakeErrorCode = 'STOCK_CHANGED' | 'PRODUCT_UNAVAILABLE' | 'INVALID_QTY';

export class StocktakeError extends Error {
  constructor(
    readonly code: StocktakeErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'StocktakeError';
  }
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

interface StockRows {
  product: Product;
  batches: Batch[];
  lines: SaleLine[];
  orders: SalesOrder[];
  adjustments: Adjustment[];
}

function validSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function validateProduct(product: Product | undefined, productId: string): Product {
  if (!product || product.id !== productId || product.archived) {
    throw new StocktakeError('PRODUCT_UNAVAILABLE', '商品已不存在或已停用，请刷新库存列表');
  }
  if (
    !validSafeInteger(product.boxQty) ||
    product.boxQty < 0 ||
    typeof product.unitBase !== 'string' ||
    !product.unitBase.trim()
  ) {
    throw new StocktakeError('INVALID_QTY', '商品单位或整箱规格无效，请先到商品管理核对');
  }
  return product;
}

function contributionMagnitude(rows: Omit<StockRows, 'product'>): bigint {
  let absoluteTotal = 0n;
  const add = (value: unknown) => {
    if (!validSafeInteger(value)) throw new StocktakeError('INVALID_QTY', '库存流水数量超出安全范围，无法盘点');
    absoluteTotal += BigInt(Math.abs(value));
    if (absoluteTotal > MAX_SAFE_BIGINT) {
      throw new StocktakeError('INVALID_QTY', '库存流水合计超出安全范围，无法盘点');
    }
  };
  for (const batch of rows.batches) add(batch.qtyBase);
  for (const line of rows.lines) add(line.qtyBase);
  for (const adjustment of rows.adjustments) add(adjustment.qtyBase);
  return absoluteTotal;
}

async function readRows(productId: string): Promise<StockRows> {
  const product = validateProduct(await db.products.get(productId), productId);
  const [batches, lines, adjustments] = await Promise.all([
    db.batches.where('productId').equals(productId).toArray(),
    db.lines.where('productId').equals(productId).toArray(),
    db.adjustments.where('productId').equals(productId).toArray()
  ]);
  const orderIds = [...new Set(lines.map((line) => line.orderId))];
  const orders = (await db.orders.bulkGet(orderIds)).filter((order): order is SalesOrder => Boolean(order));
  return { product, batches, lines, orders, adjustments };
}

function buildSnapshot(rows: StockRows, productId: string, dataGeneration: number): StocktakeSnapshot {
  const { product, batches, lines, orders, adjustments } = rows;
  contributionMagnitude({ batches, lines, orders, adjustments });

  const stock = inventoryMap(batches, orders, lines, adjustments).get(productId) ?? 0;
  if (!validSafeInteger(stock)) throw new StocktakeError('INVALID_QTY', '当前库存超出安全范围，无法盘点');

  const orderById = new Map(orders.map((order) => [order.id, order]));
  const batchMovements: [string, string, number][] = batches
    .map((batch): [string, string, number] => [batch.id, batch.productId, batch.qtyBase])
    .sort(([left], [right]) => left.localeCompare(right));
  const lineMovements: [string, string, string, number, string | null, boolean | null, string | null][] = lines
    .map((line): [string, string, string, number, string | null, boolean | null, string | null] => {
      const order = orderById.get(line.orderId);
      return [
        line.id,
        line.productId,
        line.orderId,
        line.qtyBase,
        order?.id ?? null,
        order ? Boolean(order.voided) : null,
        order?.updatedAt ?? null
      ];
    })
    .sort(([left], [right]) => left.localeCompare(right));
  const adjustmentMovements: [string, string, number][] = adjustments
    .map((adjustment): [string, string, number] => [adjustment.id, adjustment.productId, adjustment.qtyBase])
    .sort(([left], [right]) => left.localeCompare(right));
  const movement = canonicalJson({
    product: {
      id: product.id,
      name: product.name,
      archived: Boolean(product.archived),
      boxQty: product.boxQty,
      unitBase: product.unitBase
    },
    batches: batchMovements,
    lines: lineMovements,
    adjustments: adjustmentMovements
  });

  return {
    productId,
    qtyBase: stock,
    boxQty: product.boxQty,
    unitBase: product.unitBase,
    fingerprint: movement,
    dataGeneration
  };
}

async function currentDataGeneration(): Promise<number> {
  const state = await db.syncMeta.get('state');
  return state?.dataGeneration ?? 0;
}

export async function readStocktakeSnapshot(productId: string): Promise<StocktakeSnapshot> {
  return db.transaction('r', [db.products, db.batches, db.orders, db.lines, db.adjustments, db.syncMeta], async () =>
    buildSnapshot(await readRows(productId), productId, await currentDataGeneration())
  );
}

export async function saveStocktake(
  input: { expected: StocktakeSnapshot; actualQtyBase: number },
  deviceId: string
): Promise<StocktakeResult> {
  if (!validSafeInteger(input.actualQtyBase) || input.actualQtyBase < 0) {
    throw new StocktakeError('INVALID_QTY', '实物数量要填非负整数');
  }
  const { expected } = input;
  if (
    !validSafeInteger(expected.qtyBase) ||
    !validSafeInteger(expected.dataGeneration) ||
    expected.dataGeneration < 0
  ) {
    throw new StocktakeError('INVALID_QTY', '盘点基线无效，请重新核对');
  }

  const items: OutboxItem[] = [];
  let result: StocktakeResult = { status: 'unchanged', qtyBase: expected.qtyBase };
  await writeWithOutbox(
    [db.products, db.batches, db.orders, db.lines, db.adjustments],
    async () => {
      const currentRows = await readRows(expected.productId);
      const current = buildSnapshot(currentRows, expected.productId, await currentDataGeneration());
      if (
        current.fingerprint !== expected.fingerprint ||
        current.qtyBase !== expected.qtyBase ||
        current.boxQty !== expected.boxQty ||
        current.unitBase !== expected.unitBase
      ) {
        throw new StocktakeError('STOCK_CHANGED', '账面库存已变化，请重新核对后再保存');
      }

      const delta = BigInt(input.actualQtyBase) - BigInt(current.qtyBase);
      if (delta > MAX_SAFE_BIGINT || delta < -MAX_SAFE_BIGINT) {
        throw new StocktakeError('INVALID_QTY', '盘点差额超出安全范围，无法保存');
      }
      if (delta === 0n) {
        result = { status: 'unchanged', qtyBase: current.qtyBase };
        return;
      }

      const currentMagnitude = contributionMagnitude(currentRows);
      const deltaMagnitude = delta < 0n ? -delta : delta;
      if (currentMagnitude + deltaMagnitude > MAX_SAFE_BIGINT) {
        throw new StocktakeError('INVALID_QTY', '盘点后库存流水合计超出安全范围，无法保存');
      }
      const qtyBase = Number(delta);
      const createdAt = nowIso();
      const adjustment: Adjustment = {
        id: uuid(),
        productId: current.productId,
        qtyBase,
        type: qtyBase < 0 ? 'loss' : 'correction',
        reason: `盘点：账面 ${current.qtyBase}，实物 ${input.actualQtyBase}`,
        createdAt,
        deviceId,
        updatedAt: createdAt
      };
      await db.adjustments.put(adjustment);
      items.push({ kind: 'adjustment', recordId: adjustment.id });
      result = { status: 'saved', qtyBase: current.qtyBase, adjustment };
    },
    items,
    expected.dataGeneration
  );
  return result;
}
