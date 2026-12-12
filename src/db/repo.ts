// 数据读写：商品、进货、开单、调整、设置。全部走 Dexie。

import { db } from './db';
import type {
  Adjustment,
  AdjustType,
  AppData,
  Batch,
  Category,
  PayMethod,
  Product,
  SaleLine,
  SalesOrder,
  Session,
  SessionSummary,
  Setting
} from './types';
import { SETTING_KEYS, SESSIONS_MIGRATED_VALUE } from './types';
import { activeOrderIds, batchOrderKey, fifoAllocate, isBatchEffectiveAt, sessionReport, sessionReports } from './calc';
import { groupOrdersBySession, pickOpenSession } from './sessionLogic';
import { localDate, nowIso, uuid } from './util';
import { enqueueInTx, syncWanted, type OutboxItem } from './outbox';
import type { Table } from 'dexie';
import { assertWritable, captureWriteGeneration, assertWriteGeneration } from './syncControl';
import { canonicalJson } from './canonical';

/* ------------------------------------------------- 写入 + 入队同事务（M-1） */

/**
 * 业务写入与发件箱入队放进**同一个 Dexie 事务**（Dexie 支持跨表同事务）。
 *
 * 为什么必须这样：原先的写法是「事务落账 → 事务结束 → 再 `enqueue`」，两段各自独立。
 * 入队那一步若抛错（配额、库版本变更、标签页被系统回收），记录已入库却**永远不会被推送**；
 * 同时异常冒到 UI 会提示「保存失败」→ 摊主重录 → 同一单重复记账。仓里没有补扫机制，
 * 这类记录只能人工发现。合并成一个事务后，入队失败会连业务写入一起回滚，语义变成「要么都成，要么都没发生」。
 *
 * 两个约定：
 * - `db.outbox` 必须显式纳入事务表清单（缺了 Dexie 会抛 `TransactionScopeError`）；
 * - `syncWanted()` 放在**提交之后**：事件回调会立刻发起同步，事务未提交时去读会读到旧状态。
 *
 * @param tables 本次业务写入涉及的表（不含 outbox，由本函数补上）
 * @param write 业务写入（必须在同一事务内完成，不要在这里面再开事务）
 * @param items 需要登记到发件箱的记录
 * @param expectedGeneration 命令首次读取业务状态之前捕获的代际；恢复后不得重用旧快照
 */
export async function writeWithOutbox(
  tables: Table[],
  write: () => Promise<void>,
  items: OutboxItem[],
  expectedGeneration: number
): Promise<void> {
  await assertWriteGeneration(expectedGeneration);
  await db.transaction('rw', [...tables, db.outbox, db.syncMeta], async () => {
    await assertWriteGeneration(expectedGeneration);
    await write();
    await enqueueInTx(items);
  });
  syncWanted();
}

/* ------------------------------------------------------------------ 设置 */

export async function getSetting(key: string): Promise<string | undefined> {
  return (await db.settings.get(key))?.value;
}

export async function setSetting(key: string, value: string, expectedGeneration?: number): Promise<void> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  await writeWithOutbox(
    [db.settings],
    async () => {
      await db.settings.put({ key, value });
    },
    [{ kind: 'setting', recordId: key }],
    generation
  );
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const rows = await db.settings.toArray();
  const o: Record<string, string> = {};
  for (const r of rows) o[r.key] = r.value;
  return o;
}

/** 保证本机有一个稳定的 deviceId（事务内检查，避免 StrictMode 双执行重复生成） */
export async function ensureDeviceId(): Promise<string> {
  await assertWritable();
  return db.transaction('rw', [db.settings, db.syncMeta], async () => {
    await assertWritable();
    const existing = await db.settings.get(SETTING_KEYS.deviceId);
    if (existing?.value) return existing.value;
    const id = uuid();
    await db.settings.put({ key: SETTING_KEYS.deviceId, value: id });
    return id;
  });
}

/**
 * 启动期默认设置：一次读取、一次批量写入，避免启动链上多个串行 IDB 往返。
 * 仍按 setSetting 的语义把新写入的 key 登记到发件箱，同步行为不变。
 *
 * 额外做一步 `operatorA → operatorSelf` 迁移（M-2）：一台手机 = 一个人，老版本只设了
 * operatorA/B。若 operatorSelf 为空而 operatorA 有值，就把它当作本机编号。
 * **只读老键、不回写**（历史单仍按 operatorA 的字符串显示）；本机专属键由入队处过滤，
 * 所以这一步不会产生发件箱行。
 */
export async function ensureBootstrapSettings(defaults: Record<string, string>): Promise<void> {
  const generation = await captureWriteGeneration();
  const keys = Object.keys(defaults);
  const rows = await db.settings.toArray();
  const present = new Map(rows.map((r) => [r.key, r.value]));
  // 只看 key 是否存在：clearAllData 会把值置空，空串仍是「已初始化」
  const toWrite: Record<string, string> = {};
  for (const k of keys) {
    if (!present.has(k)) toWrite[k] = defaults[k];
  }
  if (!present.has(SETTING_KEYS.operatorSelf)) {
    const legacy = (present.get(SETTING_KEYS.operatorA) ?? '').trim();
    if (legacy) toWrite[SETTING_KEYS.operatorSelf] = legacy;
  }
  const writeKeys = Object.keys(toWrite);
  if (writeKeys.length === 0) return;
  await writeWithOutbox(
    [db.settings],
    async () => {
      await db.settings.bulkPut(writeKeys.map((k) => ({ key: k, value: toWrite[k] })));
    },
    writeKeys.map((k) => ({ kind: 'setting' as const, recordId: k })),
    generation
  );
}

/* ------------------------------------------------------------------ 商品 */

export interface ProductInput {
  name: string;
  category: Category;
  unitBase: string;
  boxQty: number;
  priceList: number;
  negotiable: boolean;
  sortOrder?: number;
}

// Reject poison inputs before normalization: finite negative values still use the existing clamp.
function normalizedNumber(value: number, normalize: (value: number) => number, code: RecordErrorCode): number {
  if (!Number.isFinite(value)) throw new RecordError(code, '数值要填个有限数字');
  return safeInteger(normalize(value), code);
}

function safeInteger(value: number, code: RecordErrorCode = 'INVALID_AMOUNT'): number {
  if (!Number.isSafeInteger(value)) throw new RecordError(code, '数值超出安全计算范围，请核对后重试');
  return value;
}

function sortPosition(value: number): number {
  // Sorting positions are not money/counts: fractional positions remain valid.
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
    throw new RecordError('INVALID_QTY', '排序数值超出安全范围');
  }
  return value;
}

export async function createProduct(input: ProductInput): Promise<Product> {
  const generation = await captureWriteGeneration();
  const t = nowIso();
  const p: Product = {
    id: uuid(),
    name: input.name.trim(),
    category: input.category,
    unitBase: input.unitBase.trim() || '个',
    boxQty: normalizedNumber(input.boxQty, (n) => Math.max(0, Math.floor(n)), 'INVALID_QTY'),
    priceList: normalizedNumber(input.priceList, (n) => Math.max(0, Math.round(n)), 'INVALID_AMOUNT'),
    negotiable: input.negotiable,
    archived: false,
    sortOrder: sortPosition(input.sortOrder ?? Date.now()),
    createdAt: t,
    updatedAt: t
  };
  await writeWithOutbox(
    [db.products],
    async () => {
      await db.products.put(p);
    },
    [{ kind: 'product', recordId: p.id }],
    generation
  );
  return p;
}

export async function updateProduct(id: string, patch: Partial<ProductInput> & { archived?: boolean }, expectedGeneration?: number, expectedCurrentFingerprint?: string): Promise<void> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  const old = await db.products.get(id);
  if (!old) {
    if (expectedGeneration !== undefined) await assertWriteGeneration(expectedGeneration);
    if (expectedCurrentFingerprint !== undefined) throw new Error('本机商品已变化，请重新核对');
    return;
  }
  const next: Product = { ...old, ...patch, updatedAt: nowIso() } as Product;
  // 用户动过商品内容，就不再算示例
  const touched = ['name', 'category', 'unitBase', 'boxQty', 'priceList', 'negotiable'].some(
    (k) => (patch as Record<string, unknown>)[k] !== undefined
  );
  if (touched) next.sample = false;
  if (patch.name !== undefined) next.name = patch.name.trim();
  if (patch.unitBase !== undefined) next.unitBase = patch.unitBase.trim() || '个';
  if (patch.boxQty !== undefined) next.boxQty = normalizedNumber(patch.boxQty, (n) => Math.max(0, Math.floor(n)), 'INVALID_QTY');
  if (patch.priceList !== undefined) next.priceList = normalizedNumber(patch.priceList, (n) => Math.max(0, Math.round(n)), 'INVALID_AMOUNT');
  if (patch.sortOrder !== undefined) next.sortOrder = sortPosition(patch.sortOrder);
  await writeWithOutbox(
    [db.products],
    async () => {
      const current = await db.products.get(id);
      if (expectedCurrentFingerprint !== undefined) {
        if (canonicalJson(current ?? null) !== expectedCurrentFingerprint) {
          throw new Error('本机商品在撤销前已修改，请重新核对');
        }
      }
      await db.products.put(next);
    },
    [{ kind: 'product', recordId: id }],
    generation
  );
}

async function hasProductStockUsage(id: string): Promise<boolean> {
  return (
    (await db.batches.where('productId').equals(id).count()) +
      (await db.lines.where('productId').equals(id).count()) +
      (await db.adjustments.where('productId').equals(id).count()) >
    0
  );
}

export async function deleteProduct(id: string): Promise<void> {
  const generation = await captureWriteGeneration();
  const items: OutboxItem[] = [];
  await writeWithOutbox(
    [db.products, db.batches, db.lines, db.adjustments],
    async () => {
      const current = await db.products.get(id);
      if (!current) {
        // Preserve the old missing-target no-op when stock/detail rows still reference the id.
        if (!(await hasProductStockUsage(id))) items.push({ kind: 'product', recordId: id, op: 'delete' });
        return;
      }
      // Inventory writers include products in their transaction. Check usage and change/delete
      // the product in this same transaction so a concurrent stock write cannot orphan a row.
      if (await hasProductStockUsage(id)) {
        await db.products.put({ ...current, archived: true, updatedAt: nowIso() });
        items.push({ kind: 'product', recordId: id });
        return;
      }
      await db.products.delete(id);
      items.push({ kind: 'product', recordId: id, op: 'delete' });
    },
    items,
    generation
  );
}

/* ------------------------------------------------------------------ 进货 */

export interface BatchInput {
  productId: string;
  batchNo?: string;
  produceDate?: string;
  expiryDate?: string;
  qtyBase: number;
  unitCostFen: number;
  supplier?: string;
  receivedAt?: string;
}

/**
 * 该批次是否排在商品 FIFO 队列的末尾（队尾批次不会被历史明细扣到，不会改写历史成本）。
 * 排序键直接用 `calc.batchOrderKey`：与 `fifoAllocate` 的批次排队是同一条口径，
 * 不再在本地复刻拼接串（两边漂移会导致该重算的快照被静默跳过）。
 */
function isFifoLast(siblings: Batch[], batch: Batch): boolean {
  const key = batchOrderKey(batch);
  return siblings.every((b) => b.id === batch.id || batchOrderKey(b) < key);
}

async function assertActiveProduct(productId: string): Promise<void> {
  const product = await db.products.get(productId);
  if (!product || product.archived) {
    throw new RecordError('PRODUCT_NOT_FOUND', '商品已不存在或已停用，不能继续写库存');
  }
}

async function writeBatch(
  input: BatchInput,
  deviceId: string,
  origin: NonNullable<Batch['origin']>,
  expectedGeneration?: number
): Promise<Batch> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  // 与明细侧 buildLines 的 INVALID_QTY 对称的兜底校验。
  // 进货页本身已有 qtyBase <= 0 的前置校验，这里防的是「同步 / 合并 / 脚本」这条旁路：
  // NaN 或负数批次会污染 inventoryMap 的库存累加、fifoAllocate 的兜底均价与已结账快照成本。
  const qty = origin === 'opening' ? input.qtyBase : Math.floor(input.qtyBase);
  if (!Number.isSafeInteger(qty) || qty <= 0) {
    throw new RecordError('INVALID_QTY', '数量要大于 0');
  }
  // 进价不合法（NaN / 无穷 / 负数）同样会污染成本；RecordErrorCode 是既有白名单枚举，
  // 不新增错误码，复用语义最接近的 INVALID_AMOUNT（金额非法），文案按进价表述。
  if (!Number.isFinite(input.unitCostFen) || input.unitCostFen < 0) {
    throw new RecordError('INVALID_AMOUNT', '进价要填个数字，且不能是负数');
  }
  // 合法值才取整（保留原来 Math.max(0, …) 的取值口径）
  const unitCostFen = safeInteger(Math.max(0, Math.round(input.unitCostFen)));
  safeInteger(qty * unitCostFen);
  const createdAt = nowIso();
  const b: Batch = {
    id: uuid(),
    productId: input.productId,
    origin,
    batchNo: input.batchNo?.trim() || undefined,
    produceDate: input.produceDate || undefined,
    expiryDate: input.expiryDate || undefined,
    qtyBase: qty,
    unitCostFen,
    supplier: input.supplier?.trim() || undefined,
    receivedAt: input.receivedAt || localDate(),
    deviceId,
    createdAt,
    updatedAt: createdAt
  };
  await writeWithOutbox(
    [db.products, db.batches],
    async () => {
      await assertActiveProduct(input.productId);
      await db.batches.put(b);
    },
    [{ kind: 'batch', recordId: b.id }],
    generation
  );
  return b;
}

/** 结转库存由仓库固定为零成本，以创建时间作为生效时点。 */
export async function createOpeningStock(
  input: { productId: string; qtyBase: number },
  deviceId: string
): Promise<Batch> {
  const generation = await captureWriteGeneration();
  // 只接收商品与数量，忽略运行时额外传入的成本、日期与来源。
  const b = await writeBatch(
    { productId: input.productId, qtyBase: input.qtyBase, unitCostFen: 0 },
    deviceId,
    'opening',
    generation
  );
  // 结转库存是后补的历史批次：只重算含有「生效后销售」的已结账场次，
  // 开账前的快照必须逐字节保留（summary / updatedAt / 发件箱都不动）。
  // 与进货一样放进 best-effort：批次已落库入队，不能因为补偿重算失败把「已结转」报成失败。
  await refreshClosedSummariesAfterOpeningStock([b], [], generation);
  return b;
}

export async function createBatch(input: BatchInput, deviceId: string): Promise<Batch> {
  const generation = await captureWriteGeneration();
  const b = await writeBatch(input, deviceId, 'purchase', generation);
  // 新批次可能改写历史成本：① 插进 FIFO 队列中间（补录一张旧送货单）会顶替后面明细的成本；
  // ② 该商品本来就超卖时，兜底均价被重新加权。判断 + 重算都放在 best-effort 里：
  // 进货已经落库入队，不能因为补偿重算失败把「已进货」报成失败（用户会重录一条）。
  await bestEffortSnapshot(`补录进货后重算场次快照（商品 ${b.productId}）`, async () => {
    const siblings = await db.batches.where('productId').equals(b.productId).toArray();
    await refreshClosedSummariesAfterBatchChange(b.productId, !isFifoLast(siblings, b), b.qtyBase, generation);
  });
  return b;
}

/**
 * 批次已卖出时的提示：必须给出用户当下真能执行的动作。
 * 仓库里目前没有「修改批次」能力（没有 updateBatch，进货页也没有编辑入口），
 * 所以不能承诺「改数量」，只能引导到库存页的「修正库存」记一笔调整。
 */
const BATCH_IN_USE_MSG =
  '这批货已经卖出去了，不能删（删了历史成本会变）；数量对不上请到「库存」里记一笔修正库存';

/** 删除进货批次；已经被 FIFO 扣过的批次不允许删（会不可逆改写历史成本） */
export async function deleteBatch(id: string): Promise<void> {
  const generation = await captureWriteGeneration();
  let batch: Batch | undefined;
  // Read and guard against the ledger snapshot inside the same transaction as delete.
  await writeWithOutbox(
    [db.batches, db.orders, db.lines],
    async () => {
      batch = await db.batches.get(id);
      if (!batch) {
        await db.batches.delete(id);
        return;
      }
      // 判定「这批货是否被扣过」只重放该商品的批次与明细：
    // fifoAllocate 内部按 productId 独立排队（byProduct / queueIdx / 兜底均价都按商品分组），
    // 所以单商品口径的 batchRemaining 与三张全表重放等价，代价从 O(全库明细) 降到 O(该商品明细)。
      const local = await loadProductLedger(batch.productId);
      const { batchRemaining } = fifoAllocate(local.batches, local.orders, local.lines);
      if ((batchRemaining.get(id) ?? 0) < batch.qtyBase) throw new RecordError('BATCH_IN_USE', BATCH_IN_USE_MSG);
      await db.batches.delete(id);
    },
    [{ kind: 'batch', recordId: id, op: 'delete' }],
    generation
  );
  // 兜底均价按该商品全部批次加权，删批次理论上会改变超卖明细成本；
  // 正常情形（remaining === qtyBase）下该商品不可能有超卖明细，这里只是低成本兜底校验。
  const deletedBatch = batch;
  if (deletedBatch) {
    await bestEffortSnapshot(`删除进货后重算场次快照（商品 ${deletedBatch.productId}）`, () =>
      refreshClosedSummariesAfterBatchChange(deletedBatch.productId, false, -deletedBatch.qtyBase, generation)
    );
  }
}

/* ------------------------------------------------------------------ 场次 */

export type RecordErrorCode =
  | 'EMPTY_LINES'
  | 'INVALID_QTY'
  | 'INVALID_AMOUNT'
  | 'ZERO_AMOUNT_NOT_GIFT'
  | 'SESSION_CLOSED'
  | 'SESSION_NOT_FOUND'
  | 'ALREADY_CLOSED'
  | 'NOT_CLOSED'
  | 'NEXT_SESSION_STARTED'
  | 'BATCH_IN_USE'
  | 'PRODUCT_NOT_FOUND';

export class RecordError extends Error {
  code: RecordErrorCode;
  constructor(code: RecordErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'RecordError';
    this.code = code;
  }
}

/** 找不到场次时的统一提示（'这单找不到…' 是另一种文案，不要合并） */
const SESSION_GONE_MSG = '这场找不到了，刷新看看';

/**
 * 本机正在进行中的场次（异常情况下有多条时取最晚开始的一场）
 * 判定规则统一走 `sessionLogic.pickOpenSession`，与首页/报表页同一口径；
 * 这里只是把「只查 open」的索引查询结果喂给它（结果集等价，省掉全表扫描）。
 */
export async function getOpenSession(deviceId: string): Promise<Session | undefined> {
  const rows = await db.sessions.where('status').equals('open').toArray();
  return pickOpenSession(rows, deviceId);
}

/** 取本机 open 场次；没有就开一场（第一笔记账时调用） */
export async function ensureOpenSession(deviceId: string, operator: string, expectedGeneration?: number): Promise<Session> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  let result!: Session;
  let created = false;
  await db.transaction('rw', [db.sessions, db.outbox, db.syncMeta], async () => {
    await assertWriteGeneration(generation);
    const rows = await db.sessions.where('status').equals('open').toArray();
    const existing = pickOpenSession(rows, deviceId);
    if (existing) {
      result = existing;
      return;
    }
    const now = nowIso();
    result = {
      id: uuid(), deviceId, startedAt: now, status: 'open', openedBy: operator,
      patchedCount: 0, updatedAt: now
    };
    await db.sessions.put(result);
    await enqueueInTx([{ kind: 'session', recordId: result.id }]);
    created = true;
  });
  if (created) syncWanted();
  return result;
}

export async function getSession(id: string): Promise<Session | undefined> {
  return db.sessions.get(id);
}

interface LedgerTables {
  orders: SalesOrder[];
  lines: SaleLine[];
  batches: Batch[];
}

/** 一次读出重算快照所需的三张全表（与各调用点改动前的读取集合一致） */
async function loadLedger(): Promise<LedgerTables> {
  const [orders, lines, batches] = await Promise.all([
    db.orders.toArray(),
    db.lines.toArray(),
    db.batches.toArray()
  ]);
  return { orders, lines, batches };
}

/** 单商品口径账本：供批次增删/结转重算使用。 */
interface ProductLedger {
  batches: Batch[];
  lines: SaleLine[];
  orders: SalesOrder[];
}
async function loadProductLedger(productId: string): Promise<ProductLedger> {
  const [batches, lines] = await Promise.all([
    db.batches.where('productId').equals(productId).toArray(),
    db.lines.where('productId').equals(productId).toArray()
  ]);
  const orderIds = [...new Set(lines.map((line) => line.orderId))];
  const orders = (await db.orders.bulkGet(orderIds)).filter((order): order is SalesOrder => Boolean(order));
  return { batches, lines, orders };
}

/** Find every session with an affected product line in one product-index query. */
async function loadSessionsForProducts(productIds: string[]): Promise<string[]> {
  const uniqueProducts = [...new Set(productIds)];
  if (uniqueProducts.length === 0) return [];
  const lineGroups = await Promise.all(uniqueProducts.map((productId) =>
    db.lines.where('productId').equals(productId).toArray()
  ));
  const orderIds = [...new Set(lineGroups.flatMap((lines) => lines.map((line) => line.orderId)))];
  if (orderIds.length === 0) return [];
  const orders = await db.orders.bulkGet(orderIds);
  return [...new Set(orders.flatMap((order) => order?.sessionId ? [order.sessionId] : []))];
}

/** 用给定集合重算某场次快照：FIFO 在内部完成，不对外暴露 FifoResult */
function summarize(
  sessionId: string,
  orders: SalesOrder[],
  lines: SaleLine[],
  batches: Batch[]
): SessionSummary {
  return safeSummary(sessionReport(sessionId, orders, lines, fifoAllocate(batches, orders, lines)));
}

// Validate only at persistence boundaries; render-time calculations retain their existing behavior.
function safeSummary<T extends SessionSummary>(summary: T): T {
  for (const value of Object.values(summary)) safeInteger(value);
  return summary;
}

function orderTotal(lines: SaleLine[]): number {
  return lines.reduce((total, line) => safeInteger(total + line.amountFen), 0);
}

function patchCount(session: Session, delta: number): number {
  const current = safeInteger(session.patchedCount ?? 0, 'INVALID_QTY');
  return safeInteger(Math.max(0, current + delta), 'INVALID_QTY');
}

/* ------------------------------------------------------------------ 单据 */

export interface RecordLineInput {
  productId: string;
  qtyBase: number;
  unit: 'box' | 'base';
  qty?: number;
  listUnitPriceFen: number;
  /** 展示用；以 amountFen 为准，repo 内会重算 */
  unitPriceFen: number;
  amountFen: number;
  gift?: boolean;
}

export interface RecordInput {
  /** Stable per-draft retry identity for a new sale or patch. */
  commandId?: string;
  deviceId: string;
  operator: string;
  payMethod: PayMethod;
  /** 补记到已结账场次时传；正常记账不传 */
  sessionId?: string;
  note?: string;
  lines: RecordLineInput[];
}

function buildLines(orderId: string, input: RecordLineInput[], updatedAt: string = nowIso()): SaleLine[] {
  if (input.length === 0) throw new RecordError('EMPTY_LINES', '先加一个商品');
  return input.map((l) => {
    const qtyBase = Math.round(l.qtyBase);
    if (!Number.isSafeInteger(qtyBase) || qtyBase <= 0) {
      throw new RecordError('INVALID_QTY', '数量要大于 0');
    }
    if (!Number.isFinite(l.amountFen) || l.amountFen < 0) {
      throw new RecordError('INVALID_AMOUNT', '成交金额填个数字');
    }
    const roundedAmount = safeInteger(Math.round(l.amountFen));
    const listUnitPriceFen = normalizedNumber(l.listUnitPriceFen, (n) => Math.max(0, Math.round(n)), 'INVALID_AMOUNT');
    // Only absence falls back. Present nonfinite/unsafe values must not be hidden by the fallback.
    const displayQty = l.qty === undefined ? qtyBase : normalizedNumber(l.qty, Math.round, 'INVALID_QTY');
    const qty = l.qty === undefined || l.qty <= 0 ? qtyBase : displayQty;
    const gift = Boolean(l.gift);
    if (!gift && Math.round(l.amountFen) === 0) {
      throw new RecordError('ZERO_AMOUNT_NOT_GIFT', '0 元，是赠品吗？');
    }
    const amountFen = gift ? 0 : roundedAmount;
    const listAmount = safeInteger(listUnitPriceFen * qtyBase);
    return {
      id: uuid(),
      orderId,
      productId: l.productId,
      qtyBase,
      unit: l.unit,
      qty,
      listUnitPriceFen,
      unitPriceFen: gift ? 0 : safeInteger(Math.round(amountFen / qtyBase)),
      amountFen,
      discountFen: gift ? 0 : safeInteger(Math.max(0, listAmount - amountFen)),
      updatedAt,
      ...(gift ? { gift: true as const } : {})
    };
  });
}

function submissionFingerprint(input: RecordInput, lines: SaleLine[]): string {
  return canonicalJson({
    deviceId: input.deviceId,
    operator: input.operator,
    payMethod: input.payMethod,
    sessionId: input.sessionId ?? null,
    note: input.note?.trim() || null,
    lines: lines.map((line) => ({
      productId: line.productId,
      qtyBase: line.qtyBase,
      unit: line.unit,
      qty: line.qty,
      listUnitPriceFen: line.listUnitPriceFen,
      unitPriceFen: line.unitPriceFen,
      amountFen: line.amountFen,
      discountFen: line.discountFen,
      gift: Boolean(line.gift)
    }))
  });
}

function existingSubmission(order: SalesOrder, fingerprint: string): SalesOrder {
  if (order.submissionFingerprint !== fingerprint) {
    throw new Error('这个提交编号已用于不同内容，请核对已保存单据后重新开单');
  }
  return order;
}

interface BuildOrderArgs {
  orderId: string;
  submissionFingerprint: string;
  deviceId: string;
  operator: string;
  createdAt: string;
  payMethod: PayMethod;
  sessionId: string;
  note?: string;
  lines: SaleLine[];
}

/** 由调用方已生成的 id/时间 + 明细组装订单（totalFen 按明细重算，id 不在内部生成） */
function buildOrder(args: BuildOrderArgs): SalesOrder {
  return {
    id: args.orderId,
    submissionFingerprint: args.submissionFingerprint,
    deviceId: args.deviceId,
    operator: args.operator,
    createdAt: args.createdAt,
    payMethod: args.payMethod,
    totalFen: orderTotal(args.lines),
    sessionId: args.sessionId,
    note: args.note?.trim() || undefined,
    updatedAt: args.createdAt,
    lineIds: args.lines.map((line) => line.id)
  };
}

/** 保存一单：事务内写 order + lines；自动挂到本机 open 场次 */
export async function saveRecord(input: RecordInput): Promise<SalesOrder> {
  const generation = await captureWriteGeneration();
  const orderId = input.commandId ?? uuid();
  const at = nowIso();
  const lines = buildLines(orderId, input.lines, at);
  orderTotal(lines); // Pure validation must precede ensureOpenSession's independent write.
  const fingerprint = submissionFingerprint(input, lines);
  const existing = await db.orders.get(orderId);
  if (existing) {
    await assertWriteGeneration(generation);
    return existingSubmission(existing, fingerprint);
  }

  const session = input.sessionId
    ? await getSession(input.sessionId)
    : await ensureOpenSession(input.deviceId, input.operator, generation);
  if (!session) throw new RecordError('SESSION_NOT_FOUND', SESSION_GONE_MSG);
  if (session.status !== 'open') {
    throw new RecordError('SESSION_CLOSED', '这一场已结账，用补记');
  }

  const order = buildOrder({
    orderId,
    submissionFingerprint: fingerprint,
    deviceId: input.deviceId,
    operator: input.operator,
    createdAt: at,
    payMethod: input.payMethod,
    sessionId: session.id,
    note: input.note,
    lines
  });
  const items: OutboxItem[] = [
    { kind: 'order', recordId: order.id },
    ...lines.map((line) => ({ kind: 'line' as const, recordId: line.id }))
  ];
  let result = order;
  let created = false;

  await writeWithOutbox(
    [db.sessions, db.orders, db.lines],
    async () => {
      // The preflight read handles ordinary retries. This transaction-local read handles
      // two tabs that both passed preflight before either one committed.
      const prior = await db.orders.get(orderId);
      if (prior) {
        result = existingSubmission(prior, fingerprint);
        items.length = 0;
        return;
      }
      const current = await db.sessions.get(session.id);
      if (!current) throw new RecordError('SESSION_NOT_FOUND', SESSION_GONE_MSG);
      if (current.status !== 'open') throw new RecordError('SESSION_CLOSED', '这一场已结账，用补记');
      await db.orders.put(order);
      await db.lines.bulkPut(lines);
      created = true;
    },
    items,
    generation
  );
  if (created) await refreshClosedSummariesAfterOrderChange(lines, undefined, generation);
  return result;
}

/** 编辑进行中的单（仅本场 open）。明细整组替换。 */
export async function updateRecord(id: string, input: RecordInput): Promise<SalesOrder> {
  const generation = await captureWriteGeneration();
  let updated!: SalesOrder;
  let oldLines: SaleLine[] = [];
  const items: OutboxItem[] = [];
  const at = nowIso();
  const lines = buildLines(id, input.lines, at);
  const totalFen = orderTotal(lines);
  await writeWithOutbox(
    [db.sessions, db.orders, db.lines],
    async () => {
      const old = await db.orders.get(id);
      if (!old) throw new RecordError('SESSION_NOT_FOUND', '这单找不到了，刷新看看');
      const session = old.sessionId ? await db.sessions.get(old.sessionId) : undefined;
      if (!session || session.status !== 'open') throw new RecordError('SESSION_CLOSED', '这一场已结账，用补记');
      oldLines = await db.lines.where('orderId').equals(id).toArray();
      items.push(
        { kind: 'order', recordId: id },
        ...oldLines.map((l) => ({ kind: 'line' as const, recordId: l.id, op: 'delete' as const })),
        ...lines.map((l) => ({ kind: 'line' as const, recordId: l.id }))
      );
      updated = { ...old, operator: input.operator || old.operator, payMethod: input.payMethod,
        totalFen, note: input.note?.trim() || undefined, updatedAt: at, lineIds: lines.map((line) => line.id) };
      await db.lines.where('orderId').equals(id).delete();
      await db.orders.put(updated);
      await db.lines.bulkPut(lines);
    },
    items,
    generation
  );
  await refreshClosedSummariesAfterOrderChange([...oldLines, ...lines], undefined, generation);
  return updated;
}

/** 删除进行中的单（仅本场 open）。已结账场次只能补记/作废。 */
export async function deleteRecord(id: string, expectedGeneration?: number): Promise<void> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  let lines: SaleLine[] = [];
  const items: OutboxItem[] = [];
  await writeWithOutbox(
    [db.sessions, db.orders, db.lines],
    async () => {
      const order = await db.orders.get(id);
      if (!order) return;
      const session = order.sessionId ? await db.sessions.get(order.sessionId) : undefined;
      if (!session || session.status !== 'open') throw new RecordError('SESSION_CLOSED', '这一场已结账，不能删除');
      lines = await db.lines.where('orderId').equals(id).toArray();
      items.push(
        { kind: 'order', recordId: id, op: 'delete' },
        ...lines.map((l) => ({ kind: 'line' as const, recordId: l.id, op: 'delete' as const }))
      );
      await db.lines.where('orderId').equals(id).delete();
      await db.orders.delete(id);
    },
    items,
    generation
  );
  await refreshClosedSummariesAfterOrderChange(lines, undefined, generation);
}

/** 撤销补记：删除已结账场次里的补记单，补记计数 −1，重算快照 */
export async function undoPatchedRecord(id: string): Promise<void> {
  const generation = await captureWriteGeneration();
  let lines: SaleLine[] = [];
  let sessionId: string | undefined;
  const items: OutboxItem[] = [];
  await writeWithOutbox(
    [db.sessions, db.orders, db.lines, db.batches],
    async () => {
      const order = await db.orders.get(id);
      if (!order?.sessionId) return;
      const session = await db.sessions.get(order.sessionId);
      // Keep the existing caller capability contract; no inferred patch identity guard.
      if (!session || session.status !== 'closed') {
        if (!session || session.status !== 'open') throw new RecordError('SESSION_CLOSED', '这一场已结账，不能删除');
        lines = await db.lines.where('orderId').equals(id).toArray();
        await db.lines.where('orderId').equals(id).delete();
        await db.orders.delete(id);
        items.push({ kind: 'order', recordId: id, op: 'delete' },
          ...lines.map((l) => ({ kind: 'line' as const, recordId: l.id, op: 'delete' as const })));
        return;
      }
      sessionId = session.id;
      lines = await db.lines.where('orderId').equals(id).toArray();
      const ledger = await loadLedger();
      const summary = summarize(session.id, ledger.orders.filter((o) => o.id !== id),
        ledger.lines.filter((l) => l.orderId !== id), ledger.batches);
      await db.lines.where('orderId').equals(id).delete();
      await db.orders.delete(id);
      await db.sessions.put({ ...session, patchedCount: patchCount(session, -1),
        summary, updatedAt: nowIso() });
      items.push({ kind: 'order', recordId: id, op: 'delete' },
        ...lines.map((l) => ({ kind: 'line' as const, recordId: l.id, op: 'delete' as const })),
        { kind: 'session', recordId: session.id });
    },
    items,
    generation
  );
  await refreshClosedSummariesAfterOrderChange(lines, sessionId, generation);
}

/** 收摊结账：算快照 → 标记 closed；不删任何单 */
export async function closeSession(sessionId: string, operator: string): Promise<Session> {
  const generation = await captureWriteGeneration();
  let next!: Session;
  await db.transaction('rw', [db.sessions, db.orders, db.lines, db.batches, db.outbox, db.syncMeta], async () => {
    await assertWriteGeneration(generation);
    const session = await db.sessions.get(sessionId);
    if (!session) throw new RecordError('SESSION_NOT_FOUND', SESSION_GONE_MSG);
    if (session.status === 'closed') throw new RecordError('ALREADY_CLOSED', '这一场已经结过账了');
    const { orders, lines, batches } = await loadLedger();
    const summary = summarize(sessionId, orders, lines, batches);
    const closedAt = nowIso();
    next = { ...session, status: 'closed', closedAt, closedBy: operator, summary, updatedAt: closedAt };
    await db.sessions.put(next);
    await enqueueInTx([{ kind: 'session', recordId: sessionId }]);
  });
  syncWanted();
  return next;
}

/** 撤销结账：仅下一场尚未开始时允许 */
export async function reopenSession(sessionId: string): Promise<Session> {
  const generation = await captureWriteGeneration();
  const session = await db.sessions.get(sessionId);
  if (!session) throw new RecordError('SESSION_NOT_FOUND', SESSION_GONE_MSG);
  if (session.status !== 'closed') {
    throw new RecordError('NOT_CLOSED', '这一场还没结账');
  }
  const later = await db.sessions.where('startedAt').above(session.startedAt).count();
  if (later > 0) {
    throw new RecordError('NEXT_SESSION_STARTED', '下一场已经开始，不能撤销结账');
  }
  const next: Session = { ...session, status: 'open', updatedAt: nowIso() };
  delete next.closedAt;
  delete next.closedBy;
  delete next.summary;
  await writeWithOutbox(
    [db.sessions],
    async () => {
      await db.sessions.put(next);
    },
    [{ kind: 'session', recordId: sessionId }],
    generation
  );
  return next;
}

/** 补记到已结账场次：写单 + patchedCount +1 + 重算快照 */
export async function addPatchedRecord(input: RecordInput & { sessionId: string }): Promise<SalesOrder> {
  const generation = await captureWriteGeneration();
  const orderId = input.commandId ?? uuid();
  const createdAt = nowIso();
  const lines = buildLines(orderId, input.lines, createdAt);
  const fingerprint = submissionFingerprint(input, lines);
  const existing = await db.orders.get(orderId);
  if (existing) {
    await assertWriteGeneration(generation);
    return existingSubmission(existing, fingerprint);
  }

  const order = buildOrder({
    orderId, submissionFingerprint: fingerprint,
    deviceId: input.deviceId, operator: input.operator, createdAt,
    payMethod: input.payMethod, sessionId: input.sessionId, note: input.note, lines
  });
  const items: OutboxItem[] = [
    { kind: 'order', recordId: order.id },
    ...lines.map((line) => ({ kind: 'line' as const, recordId: line.id })),
    { kind: 'session', recordId: input.sessionId }
  ];
  let result = order;
  let created = false;

  await writeWithOutbox(
    [db.sessions, db.orders, db.lines, db.batches],
    async () => {
      const prior = await db.orders.get(orderId);
      if (prior) {
        result = existingSubmission(prior, fingerprint);
        items.length = 0;
        return;
      }
      const session = await db.sessions.get(input.sessionId);
      if (!session) throw new RecordError('SESSION_NOT_FOUND', SESSION_GONE_MSG);
      if (session.status !== 'closed') throw new RecordError('NOT_CLOSED', '这一场还在进行中，直接记一笔就行');
      const ledger = await loadLedger();
      const nextOrders = [...ledger.orders, order];
      const nextLines = [...ledger.lines, ...lines];
      const summary = summarize(session.id, nextOrders, nextLines, ledger.batches);
      const nextSession: Session = { ...session, patchedCount: patchCount(session, 1), summary, updatedAt: createdAt };
      await db.orders.put(order);
      await db.lines.bulkPut(lines);
      await db.sessions.put(nextSession);
      created = true;
    },
    items,
    generation
  );
  if (created) await refreshClosedSummariesAfterOrderChange(lines, input.sessionId, generation);
  return result;
}

/**
 * 重算并写回某场次的快照（编辑/删除后调用）。
 * 复杂度：读三张全表 + 一次全量 FIFO 重放，O(全库明细)；单场次场景下暂时接受，
 * 统一收敛留给性能批次（M-001 / M-006 / M-008），不要在这里再加一遍全量重放。
 */
export async function refreshSessionSummary(sessionId: string): Promise<SessionSummary | undefined> {
  const generation = await captureWriteGeneration();
  const session = await db.sessions.get(sessionId);
  if (!session) return undefined;
  const { orders, lines, batches } = await loadLedger();
  const summary = summarize(sessionId, orders, lines, batches);
  await writeWithOutbox(
    [db.sessions],
    async () => {
      await db.sessions.put({ ...session, summary, updatedAt: nowIso() });
    },
    [{ kind: 'session', recordId: sessionId }],
    generation
  );
  return summary;
}

/**
 * 批量写回多个已结账场次的快照：一次读全表 + 一次 FIFO 重放供所有场次复用。
 * 口径与 migrateSessions 一致，避免 N 个场次触发 N 次全量重放。
 * 只处理 status === 'closed' 的场次：open 场次的报表由 sessionReport 实时算。
 */
async function writeClosedSummaries(sessionIds: string[], expectedGeneration?: number): Promise<number> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  const ids = [...new Set(sessionIds)];
  if (ids.length === 0) return 0;
  let written = 0;
  await assertWriteGeneration(generation);
  // Re-read target status AND the entire FIFO source ledger in the committing transaction.
  // Best-effort may omit a failed secondary repair, but must never resurrect a concurrently reopened session.
  await db.transaction('rw', [db.sessions, db.orders, db.lines, db.batches, db.outbox, db.syncMeta], async () => {
    await assertWriteGeneration(generation);
    const rows = await db.sessions.bulkGet(ids);
    const targets = rows.filter((s): s is Session => s?.status === 'closed');
    if (targets.length === 0) return;
    const { orders, lines, batches } = await loadLedger();
    const fifo = fifoAllocate(batches, orders, lines);
    const summaries = sessionReports(targets.map((session) => session.id), orders, lines, fifo);
    // Re-compare within the same readwrite transaction; unchanged rows do not touch updatedAt/outbox.
    const changed = targets.flatMap((session) => {
      const summary = safeSummary(summaries.get(session.id)!);
      return canonicalJson(session.summary) === canonicalJson(summary) ? [] : [{ session, summary }];
    });
    if (changed.length === 0) return;
    const at = nowIso();
    const next: Session[] = changed.map(({ session, summary }) => ({ ...session, summary, updatedAt: at }));
    await db.sessions.bulkPut(next);
    await enqueueInTx(next.map((s) => ({ kind: 'session' as const, recordId: s.id })));
    written = next.length;
  });
  if (written > 0) syncWanted();
  return written;
}

/** 订单变更可重排同商品的所有后续 FIFO；不能只刷新订单所属场次。
 * 不使用场次日期截断（异设备时钟/补录可能交错），写回仍按完整汇总比较避免无效更新。
 * 主订单与 outbox 已提交；派生快照沿用 best-effort，不改变业务成功语义。
 */
async function refreshClosedSummariesAfterOrderChange(lines: readonly SaleLine[], ownSessionId?: string, expectedGeneration?: number): Promise<void> {
  await bestEffortSnapshot('订单变更后重算场次快照', async () => {
    const generation = expectedGeneration ?? await captureWriteGeneration();
    await assertWriteGeneration(generation);
    const ids = new Set<string>(ownSessionId ? [ownSessionId] : []);
    const affectedSessions = await loadSessionsForProducts(lines.map((line) => line.productId));
    for (const sessionId of affectedSessions) ids.add(sessionId);
    await writeClosedSummaries([...ids], generation);
  });
}

/**
 * 作废 / 恢复订单后重算快照：只对已结账场次生效。
 * open 场次的报表本来就按 sessionReport 实时算，写快照只会给它凭空造一份 summary。
 */
export async function refreshClosedSessionSummary(sessionId?: string, expectedGeneration?: number): Promise<void> {
  if (!sessionId) return;
  await writeClosedSummaries([sessionId], expectedGeneration);
}

/** B04 runs after its order transaction; refresh only the affected closed session. */
export async function refreshClosedSessionSummaryAfterRemoteUndo(sessionId?: string): Promise<boolean | undefined> {
  if (!sessionId) return undefined;
  try {
    return (await writeClosedSummaries([sessionId])) > 0;
  } catch (error) {
    console.warn(`[sync] 订单撤销已完成，但场次汇总重算失败（${sessionId}）`, error);
    return false;
  }
}

/**
 * 批次增删后重算受影响的已结账场次快照。
 *
 * 为什么需要：兜底均价 `productAvgCostFen` 把该商品「全部批次」纳入加权，而 summary 是落库快照。
 * 历史成本会变的三种情形（任一成立才重算）：
 *  ① fifoReordered：新批次插进队列中间（补录旧送货单），顶替了后面明细的成本；
 *  ② 变动前超卖：原先靠兜底均价估的明细，现在被新批次覆盖；
 *  ③ 变动后超卖：进货量不够卖了，明细开始用兜底均价。
 * 反过来说，队尾追加且变动前后都不超卖时，扣批序列与兜底均价都不参与成本，历史金额一个字不变，
 * 直接跳过可以让进货/删货不必每次重写快照（也避免 updatedAt 与发件箱抖动）。
 *
 * 例外：商品存在 opening 批次时不能用上面的「进货量够卖」短路。opening 受生效时点限制，
 * 开账前的销售扣不到它，但它仍按全量计入 `stockedAfter`，会让本该靠兜底均价的场次被误判成
 * 已覆盖；而补录的普通尾采购不受时间门槛限制、仍能覆盖更早的销售，所以这类商品需要重放比较。
 * 写回入口只持久化汇总内容真正改变的场次，无成本影响的尾采购不会改动场次或其发件箱。
 *
 * 删批次时 fifoReordered 恒为 false：能删的批次一定没被扣过（remaining === qtyBase），
 * 正常数据下 ②③ 也不成立，所以这里几乎总是短路；保留校验是为了兜住脏数据
 * （例如 qtyBase ≤ 0 的批次会参与兜底均价加权）。
 *
 * 代价：命中时 O(全库明细) 一次（与 migrateSessions 同口径，一次供所有受影响场次复用），属低频操作。
 */
async function refreshClosedSummariesAfterBatchChange(
  productId: string,
  fifoReordered: boolean,
  stockedDeltaQty: number,
  generation: number
): Promise<number> {
  await assertWriteGeneration(generation);
  const { batches, lines, orders } = await loadProductLedger(productId);
  const active = activeOrderIds(orders);
  if (!fifoReordered) {
    // opening 批次受生效时点限制，但按全量计入 `stockedAfter`：开账前的超卖场次
    // 明明靠兜底均价估算，却会被「进货量够卖」误判成无需重算。而普通采购不受时间
    // 门槛限制（补录的尾采购仍能覆盖更早的销售），所以存在 opening 时必须重放比较。
    // 商品没有任何 opening 时维持原有短路；有 opening 时也只写内容改变的场次。
    if (!batches.some((b) => b.origin === 'opening')) {
      const soldQty = lines
        .filter((l) => active.has(l.orderId))
        .reduce((s, l) => s + l.qtyBase, 0);
      const stockedAfter = batches.reduce((s, b) => s + b.qtyBase, 0);
      const stockedBefore = stockedAfter - stockedDeltaQty;
      // 变动前后进货量都够卖：没有任何明细靠兜底均价，成本不受影响
      if (soldQty <= stockedAfter && soldQty <= stockedBefore) return 0;
    }
  }
  const sessionIds = new Set<string>();
  for (const o of orders) {
    if (o.sessionId && active.has(o.id)) sessionIds.add(o.sessionId);
  }
  return writeClosedSummaries([...sessionIds], generation);
}

/**
 * 结转库存变更后的快照重算入口：只重算至少含一笔「生效后销售」的已结账场次。
 *
 * opening 的零成本只对 `createdAt` 之后的销售可见（与 calc.fifoAllocate 同一门槛），
 * 所以开账前的场次既不扣它、兜底均价也把它排除在外，summary 一个字都不会变；
 * 重写它们只会制造无谓的 updatedAt 抖动与发件箱行。同步在入站事务提交后传入实际
 * 变更的新旧 opening 值：删除、改时间、改商品都按两者并集筛选，再一次全量重放。
 * opening ↔ purchase 的来源转换会改变早期销售的覆盖范围，需额外传入新旧商品，
 * 对它们不设时间门槛；写回时仍只处理汇总内容真正变化的场次。
 * 普通进货/删批次仍走原入口。
 */
export async function refreshClosedSummariesAfterOpeningStock(
  batches: readonly Batch[],
  allSessionProductIds: readonly string[] = [],
  expectedGeneration?: number
): Promise<void> {
  // 本地与远端的批次此时都已提交；补偿快照失败只能诊断，不能伪报批次未生效。
  await bestEffortSnapshot('结转库存变更后重算场次快照', async () => {
    const generation = expectedGeneration ?? await captureWriteGeneration();
    await assertWriteGeneration(generation);
    const openings = batches.filter((b) => b.origin === 'opening');
    const allSessionProducts = new Set(allSessionProductIds);
    const sessionIds = new Set<string>();
    for (const productId of new Set([...openings.map((b) => b.productId), ...allSessionProducts])) {
      const affected = openings.filter((b) => b.productId === productId);
      const { orders } = await loadProductLedger(productId);
      const active = activeOrderIds(orders);
      for (const o of orders) {
        if (!o.sessionId || !active.has(o.id)) continue;
        // 生效门槛与 calc.fifoAllocate 单源（isBatchEffectiveAt），避免两处判断漂移。
        if (allSessionProducts.has(productId) || affected.some((b) => isBatchEffectiveAt(b, o.createdAt))) {
          sessionIds.add(o.sessionId);
        }
      }
    }
    await writeClosedSummaries([...sessionIds], generation);
  });
}

/**
 * 快照重算的 best-effort 包装：此时主记录已经落库（本地写入已入队），失败只影响报表数字的即时性，
 * 绝不能把「已经生效的写入」报成失败（页面会以为没生效而反复点击、重录）。
 * 失败留一条本机诊断，等下次结账 / 重算时自然对齐。
 */
async function bestEffortSnapshot(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.warn(`[repo] ${label}失败，报表数字稍后需重算对齐`, e);
  }
}

/* ------------------------------------------------------------------ 迁移 */

/**
 * 历史订单 → 场次。按本地自然日分组，相邻单间隔 > 4h 视作新的一场。
 * 幂等：完成后写 setting sessionsMigrated=1。
 */
export async function migrateSessions(): Promise<number> {
  const generation = await captureWriteGeneration();
  const done = (await db.settings.get(SETTING_KEYS.sessionsMigrated))?.value;
  /*
   * 快路径：迁移标记已写过时，先确认「没有缺 sessionId 的订单」再返回。
   * 这一步用 `sessionId` 索引 count（只读索引键，不反序列化订单正文），
   * 替代过去每次启动都把整张 orders 表读进 JS 再 filter —— 启动链上最贵的一步。
   * 没有索引的旧库会在 `where` 上抛错，落回下面的全表路径，语义不变。
   */
  if (done === SESSIONS_MIGRATED_VALUE) {
    try {
      const [total, withSession] = await Promise.all([
        db.orders.count(),
        db.orders.where('sessionId').above('').count()
      ]);
      if (withSession === total) return 0;
    } catch {
      // 旧库没有 sessionId 索引：走完整迁移判断
    }
  }
  const pending = (await db.orders.toArray())
    .filter((o) => !o.sessionId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  if (pending.length === 0) {
    if (done !== SESSIONS_MIGRATED_VALUE) {
      await setSetting(SETTING_KEYS.sessionsMigrated, SESSIONS_MIGRATED_VALUE, generation);
    }
    return 0;
  }

  const groups = groupOrdersBySession(pending);

  const { orders: allOrders, lines: allLines, batches } = await loadLedger();
  const sessionOfOrder = new Map<string, string>();
  const sessions: Session[] = [];

  for (const group of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    const now = nowIso();
    const s: Session = {
      id: uuid(),
      deviceId: first.deviceId,
      startedAt: first.createdAt,
      closedAt: last.createdAt,
      status: 'closed',
      openedBy: first.operator,
      closedBy: first.operator,
      patchedCount: 0,
      updatedAt: now
    };
    for (const o of group) sessionOfOrder.set(o.id, s.id);
    sessions.push(s);
  }

  // 用迁移后的订单集合算快照
  const migratedOrders = allOrders.map((o) => {
    const sid = sessionOfOrder.get(o.id);
    return sid ? { ...o, sessionId: sid } : o;
  });
  // 例外：迁移在启动路径上，只重放一次 FIFO 供逐场复用；改用 summarize 会变成 N 次全量重放。
  const fifo = fifoAllocate(batches, migratedOrders, allLines);
  for (const s of sessions) s.summary = safeSummary(sessionReport(s.id, migratedOrders, allLines, fifo));

  await writeWithOutbox(
    [db.sessions, db.orders, db.settings],
    async () => {
      await db.sessions.bulkPut(sessions);
      await db.orders.bulkPut(migratedOrders.filter((o) => sessionOfOrder.has(o.id)));
      await db.settings.put({
        key: SETTING_KEYS.sessionsMigrated,
        value: SESSIONS_MIGRATED_VALUE
      });
    },
    [
      ...sessions.map((s) => ({ kind: 'session' as const, recordId: s.id })),
      ...migratedOrders
        .filter((o) => sessionOfOrder.has(o.id))
        .map((o) => ({ kind: 'order' as const, recordId: o.id }))
    ],
    generation
  );
  return sessions.length;
}

/**
 * 整单作废。订单落库 + 入队之后才重算快照，且重算走 best-effort：
 * 作废本身已经生效，快照重算失败不能把结果报成失败。
 * 重算口径是 O(全库明细)（见 refreshSessionSummary 注释），留给性能批次统一处理。
 */
export async function voidOrder(id: string, expectedGeneration?: number, expectedCurrentFingerprint?: string): Promise<void> {
  await setOrderVoided(id, true, expectedGeneration, expectedCurrentFingerprint);
}

/** 撤销作废：与 voidOrder 同口径（先落库入队，快照重算 best-effort） */
export async function restoreOrder(id: string, expectedGeneration?: number, expectedCurrentFingerprint?: string): Promise<void> {
  await setOrderVoided(id, false, expectedGeneration, expectedCurrentFingerprint);
}

async function setOrderVoided(id: string, voided: boolean, expectedGeneration?: number, expectedCurrentFingerprint?: string): Promise<void> {
  const generation = expectedGeneration ?? await captureWriteGeneration();
  let changed = false;
  let sessionId: string | undefined;
  const items: OutboxItem[] = [];
  await writeWithOutbox([db.orders], async () => {
    // Current-row flag updates retain concurrent edits; undo still checks its captured baseline.
    const current = await db.orders.get(id);
    if (expectedCurrentFingerprint !== undefined && canonicalJson(current ?? null) !== expectedCurrentFingerprint) {
      throw new Error('本机订单在撤销前已修改，请重新核对');
    }
    if (!current) return;
    const next = { ...current, updatedAt: nowIso() };
    if (voided) next.voided = true;
    else delete next.voided;
    await db.orders.put(next);
    sessionId = current.sessionId;
    changed = true;
    items.push({ kind: 'order', recordId: id });
  }, items, generation);
  if (!changed) return;
  // Secondary failures cannot turn a committed primary flag into a reported failure.
  await bestEffortSnapshot('订单变更后读取受影响明细', async () => {
    await assertWriteGeneration(generation);
    await refreshClosedSummariesAfterOrderChange(await db.lines.where('orderId').equals(id).toArray(), sessionId, generation);
  });
}

/* ------------------------------------------------------------------ 调整 */

export async function createAdjustment(
  input: { productId: string; qtyBase: number; type: AdjustType; reason?: string },
  deviceId: string
): Promise<Adjustment> {
  const generation = await captureWriteGeneration();
  // 调整有独立的符号与类型语义，保留零与 Math.round；只拒绝会污染库存的非有限数。
  if (!Number.isFinite(input.qtyBase)) throw new RecordError('INVALID_QTY', '调整数量要填个有限数字');
  const createdAt = nowIso();
  const a: Adjustment = {
    id: uuid(),
    productId: input.productId,
    qtyBase: Math.round(input.qtyBase),
    type: input.type,
    reason: input.reason?.trim() || undefined,
    createdAt,
    deviceId,
    updatedAt: createdAt
  };
  await writeWithOutbox(
    [db.products, db.adjustments],
    async () => {
      await assertActiveProduct(input.productId);
      await db.adjustments.put(a);
    },
    [{ kind: 'adjustment', recordId: a.id }],
    generation
  );
  return a;
}

/* ------------------------------------------------------------------ 统计辅助 */

export async function loadAll(): Promise<AppData> {
  const [products, batches, orders, lines, adjustments, sessions, settings] = await Promise.all([
    db.products.toArray(),
    db.batches.toArray(),
    db.orders.toArray(),
    db.lines.toArray(),
    db.adjustments.toArray(),
    db.sessions.toArray(),
    db.settings.toArray()
  ]);
  return { products, batches, orders, lines, adjustments, sessions, settings };
}

export async function clearAllData(): Promise<void> {
  await assertWritable();
  // 冲突、撤销快照随本次「清空」一起删，避免残留误导撤销入口。
  await db.transaction(
    'rw',
    [db.products, db.batches, db.orders, db.lines, db.adjustments, db.sessions, db.settings, db.conflicts, db.remotePendingLines, db.remoteOrderUndo, db.outbox, db.syncMeta],
    async () => {
      await assertWritable();
      await Promise.all([
        db.products.clear(),
        db.batches.clear(),
        db.orders.clear(),
        db.lines.clear(),
        db.adjustments.clear(),
        db.sessions.clear(),
        db.conflicts.clear(),
        db.remotePendingLines.clear(),
        db.remoteOrderUndo.clear(),
        db.outbox.clear()
      ]);
      await db.settings.put({ key: SETTING_KEYS.seeded, value: '' });
      await db.settings.put({ key: SETTING_KEYS.sessionsMigrated, value: '' });
    }
  );
}

export type { Setting };
