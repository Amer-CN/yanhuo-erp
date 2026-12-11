// 核心计算：库存、FIFO 成本、场次汇总、单品毛利、临期预警。
// 原则：库存和毛利都是「算出来的」，不落库；合并后重算永远一致。

import type { Adjustment, Batch, SaleLine, SalesOrder, Session, SessionSummary } from './types';
import { addDays, isoToLocalDate, localDate, MS_PER_DAY } from './util';
import { fifoSweep } from './fifoSweep';

/** 有效订单（排除整单作废） */
export function activeOrderIds(orders: SalesOrder[]): Set<string> {
  const s = new Set<string>();
  for (const o of orders) if (!o.voided) s.add(o.id);
  return s;
}

/** 各商品当前库存（基本单位，可为负——负库存说明超卖或漏录进货） */
export function inventoryMap(
  batches: Batch[],
  orders: SalesOrder[],
  lines: SaleLine[],
  adjustments: Adjustment[]
): Map<string, number> {
  const active = activeOrderIds(orders);
  const m = new Map<string, number>();
  const add = (pid: string, q: number) => m.set(pid, (m.get(pid) ?? 0) + q);
  for (const b of batches) add(b.productId, b.qtyBase);
  for (const l of lines) if (active.has(l.orderId)) add(l.productId, -l.qtyBase);
  for (const a of adjustments) add(a.productId, a.qtyBase);
  return m;
}

export interface FifoResult {
  /** 明细 → 成本（分） */
  lineCost: Map<string, number>;
  /** 批次 → 剩余（基本单位） */
  batchRemaining: Map<string, number>;
  /** 没有批次可扣的销量（漏录进货 / 超卖） */
  uncoveredQty: number;
  /** 兜底成本（分）：按该商品已有的平均进价估算 */
  uncoveredCostFen: number;
  /**
   * 明细 → 没批次可扣的销量（基本单位）；成本完整的明细不在表里。
   *
   * 加这个表是为了让「成本是否缺失」可以**按场次**判断（H2）：
   * 以前只有全局 `uncoveredQty`，别的场次缺一批货就整页毛利变「—」，
   * 而同一页的复制文本却照样打印毛利金额，两处口径互相打脸。
   */
  uncoveredQtyByLine: Map<string, number>;
}

/**
 * 批次在某笔订单发生时是否已经生效。
 *
 * 普通进货（含缺少 origin 的老数据）维持既有口径：始终参与 FIFO 与兜底均价。
 * 结转库存（opening）以 `createdAt` 为生效时点：只有订单时间**严格晚于**它才可见，
 * 开账前的历史销售永远不能扣到、也不能被它的零成本摊薄兜底均价。
 *
 * 这是生效门槛的**唯一来源**：FIFO 分配、兜底均价与 repo 的场次快照重算都复用它，
 * 任何一处单独重写比较都可能漂移成「快照重算漏掉/多算场次」的静默错误。
 */
export function isBatchEffectiveAt(batch: Batch, orderCreatedAt: string): boolean {
  if (batch.origin !== 'opening') return true;
  // ISO 可以含不同时区偏移；比较实际毫秒时点，等时刻的不同写法仍不可消费 opening。
  // 旧数据若任一时间无法解析，NaN 的比较返回 false，不能凭字符串顺序穿越零成本库存。
  return Date.parse(orderCreatedAt) > Date.parse(batch.createdAt);
}

/**
 * 各商品加权平均进价（分/基本单位）。用于成本缺失时的兜底估算，
 * 以及记账页给赠品显示"约 ¥X 成本"。
 *
 * 传入 `orderCreatedAt` 时只统计该订单发生时已生效的批次（供 FIFO 兜底估算用）：
 * 结转库存是后补的历史数据，不能让它在开账前就已结账的明细里"穿越"成兜底成本。
 */
export function productAvgCostFen(batches: Batch[], orderCreatedAt?: string): Map<string, number> {
  const qty = new Map<string, number>();
  const cost = new Map<string, number>();
  const exact = new Map<string, { qty: bigint; cost: bigint }>();
  const legacy = new Set<string>();
  for (const b of batches) {
    if (orderCreatedAt !== undefined && !isBatchEffectiveAt(b, orderCreatedAt)) continue;
    qty.set(b.productId, (qty.get(b.productId) ?? 0) + b.qtyBase);
    cost.set(b.productId, (cost.get(b.productId) ?? 0) + b.qtyBase * b.unitCostFen);
    if (Number.isSafeInteger(b.qtyBase) && b.qtyBase >= 0 && Number.isSafeInteger(b.unitCostFen) && b.unitCostFen >= 0) {
      const total = exact.get(b.productId) ?? { qty: 0n, cost: 0n };
      total.qty += BigInt(b.qtyBase);
      total.cost += BigInt(b.qtyBase) * BigInt(b.unitCostFen);
      exact.set(b.productId, total);
    } else {
      // Retain the nonthrowing historical calculation for malformed/fractional legacy products.
      legacy.add(b.productId);
    }
  }
  const avg = new Map<string, number>();
  for (const [pid, q] of qty) {
    const total = exact.get(pid);
    if (total && !legacy.has(pid)) {
      // Exact nonnegative half-up rounding; conversion stays safe because an average
      // is bounded by the individual safe unit costs, even when either sum is huge.
      const rounded = total.qty > 0n ? (2n * total.cost + total.qty) / (2n * total.qty) : 0n;
      avg.set(pid, Number(rounded));
    } else {
      avg.set(pid, q > 0 ? Math.round((cost.get(pid) ?? 0) / q) : 0);
    }
  }
  return avg;
}

/**
 * 批次 FIFO 排序键：到货日 → 创建时间 → id。
 *
 * 这是「批次排队口径」的唯一来源：`fifoAllocate` 的批次排序与
 * `repo.createBatch` 里「新批次是否插在队尾」的判定（isFifoLast）必须逐字节一致，
 * 否则补录进货后该重算的已结账快照会被静默跳过，历史成本长期偏差且不报错。
 *
 * 注意：`receivedAt` 按原样插值，不做 `|| createdAt` 兜底——`Batch.receivedAt`
 * 在类型与写入路径上都必填，兜底会悄悄改变既有口径。
 */
export function batchOrderKey(b: Batch): string {
  // 同到货日的创建时间也按实际时刻排序；与 repo.isFifoLast 继续共享这一条排序键。
  const createdAt = Date.parse(b.createdAt);
  const keyTime = Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : b.createdAt;
  return `${b.receivedAt}|${keyTime}|${b.id}`;
}

/**
 * 从某商品的批次队列按 FIFO 扣 need；返回扣到的成本、剩余需求与新游标。
 *
 * 关键约束：尚未生效的 opening 批次只能在本笔明细里跳过，**不能**推进共享游标，
 * 否则同一商品后续（opening 生效后）的明细会从更后面开始扣，永远漏掉它；
 * 反过来也不能因为它不可用就中止扫描，否则它后面的普通进货也扣不到。
 * 因此游标单独取「从 startIdx 起第一个仍有剩余的批次」——未生效批次库存还在，
 * 游标就停在它身上，等生效后的订单来扣。注意这与本次扫描位置 scan 是两回事。
 */
function takeFromBatches(
  arr: Batch[],
  startIdx: number,
  need: number,
  orderCreatedAt: string,
  batchRemaining: Map<string, number>
): { cost: number; left: number; cursor: number } {
  let scan = startIdx;
  let left = need;
  let cost = 0;
  while (left > 0 && scan < arr.length) {
    const b = arr[scan];
    const remain = batchRemaining.get(b.id) ?? 0;
    if (remain <= 0 || !isBatchEffectiveAt(b, orderCreatedAt)) {
      scan++;
      continue;
    }
    const take = Math.min(remain, left);
    cost += take * b.unitCostFen;
    batchRemaining.set(b.id, remain - take);
    left -= take;
  }
  let cursor = startIdx;
  while (cursor < arr.length && (batchRemaining.get(arr[cursor].id) ?? 0) <= 0) cursor++;
  return { cost, left, cursor };
}

/**
 * FIFO 成本重放：进货批次按到货时间先进先出，销售明细按时间顺序扣批。
 * 两台设备的数据合并后按时间重排，结果就是合并后的真实成本。
 *
 * 结转库存（opening）额外受生效时点约束：只能被 `createdAt` 之后（严格晚于）
 * 的订单消耗；开账前的销售既不扣它，兜底均价也不把它的数量/零成本算进去。
 */
export function fifoAllocate(
  batches: Batch[],
  orders: SalesOrder[],
  lines: SaleLine[]
): FifoResult {
  const swept = fifoSweep(batches, orders, lines, batchOrderKey);
  if (swept) return swept;

  // Preserve nonthrowing legacy arithmetic/order semantics for malformed historical rows.
  const orderTime = new Map<string, string>();
  for (const o of orders) if (!o.voided) orderTime.set(o.id, o.createdAt);

  // 批次排队：到货时间 → 创建时间 → id
  //
  // 排序键在排序前**只算一次**（按对象引用缓存）：原实现放在比较函数里，每比较一次就
  // 拼一个 ${receivedAt}|${createdAt}|${id} 字符串，400 批次约 3500 次比较 = 7000 次分配。
  // 口径完全不变（仍是 batchOrderKey 的唯一来源），只是把 O(n log n) 次拼接降到 O(n) 次。
  const orderKeyOf = new Map<Batch, string>();
  const byProduct = new Map<string, Batch[]>();
  for (const b of batches) {
    orderKeyOf.set(b, batchOrderKey(b));
    const arr = byProduct.get(b.productId) ?? [];
    arr.push(b);
    byProduct.set(b.productId, arr);
  }
  for (const arr of byProduct.values()) {
    arr.sort((a, b) => {
      const ka = orderKeyOf.get(a) as string;
      const kb = orderKeyOf.get(b) as string;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }

  const queueIdx = new Map<string, number>();
  const batchRemaining = new Map<string, number>();
  for (const b of batches) batchRemaining.set(b.id, b.qtyBase);

  // 预计算订单的实际时点和明细排序键，避免比较函数反复查 Map / 解析时间。
  const orderInstant = new Map<string, number>();
  for (const [id, at] of orderTime) orderInstant.set(id, Date.parse(at));
  const timed: { line: SaleLine; at: string; instant: number }[] = [];
  for (const line of lines) {
    const at = orderTime.get(line.orderId);
    if (at === undefined) continue;
    timed.push({ line, at, instant: orderInstant.get(line.orderId)! });
  }
  timed.sort((a, b) => {
    const elapsed = a.instant - b.instant;
    if (Number.isFinite(elapsed)) {
      // 时区写法不同但时点相同仍按明细 id 排队，有限 opening 先给真正更早的销售。
      if (elapsed !== 0) return elapsed;
    } else if (a.at !== b.at) {
      // 旧数据的坏时间沿用原字符串排序。
      return a.at < b.at ? -1 : 1;
    }
    return a.line.id < b.line.id ? -1 : a.line.id > b.line.id ? 1 : 0;
  });
  const sorted = timed.map((row) => row.line);

  const lineCost = new Map<string, number>();
  const uncoveredQtyByLine = new Map<string, number>();
  let uncoveredQty = 0;
  let uncoveredCostFen = 0;

  for (const line of sorted) {
    const orderCreatedAt = orderTime.get(line.orderId)!;
    const arr = byProduct.get(line.productId) ?? [];
    const taken = takeFromBatches(
      arr,
      queueIdx.get(line.productId) ?? 0,
      line.qtyBase,
      orderCreatedAt,
      batchRemaining
    );
    const need = taken.left;
    let got = taken.cost;

    if (need > 0) {
      // 兜底均价按「本笔订单发生时已生效的批次」现算：后补的零成本结转库存
      // 不得改写开账前明细的估算成本与 uncoveredQtyByLine。
      const unit = productAvgCostFen(arr, orderCreatedAt).get(line.productId) ?? 0;
      got += need * unit;
      uncoveredQty += need;
      uncoveredCostFen += need * unit;
      uncoveredQtyByLine.set(line.id, need);
    }

    queueIdx.set(line.productId, taken.cursor);
    lineCost.set(line.id, got);
  }

  return { lineCost, batchRemaining, uncoveredQty, uncoveredCostFen, uncoveredQtyByLine };
}

export interface ProductMargin {
  productId: string;
  name: string;
  qtyBase: number;
  revenueFen: number;
  costFen: number;
  grossFen: number;
  discountFen: number;
  giftQty?: number;
  giftCostFen?: number;
  /** 该商品在本场有销量没有批次可扣（成本是估算的） */
  costIncomplete?: boolean;
  /** 该商品在本场缺批次的销量（基本单位）；> 0 时 costIncomplete 必为 true */
  uncoveredQty?: number;
}

/** 单场与批量共用的订单累加；作废单只进入对账说明。 */
function addOrderToReport(report: SessionReport, order: SalesOrder): void {
  if (order.voided) {
    report.voidedCount += 1;
    report.voidedFen += order.totalFen;
    return;
  }
  report.orderCount += 1;
  report.revenueFen += order.totalFen;
  if (order.payMethod === 'cash') report.cashFen += order.totalFen;
  else if (order.payMethod === 'wechat') report.wechatFen += order.totalFen;
  else report.alipayFen += order.totalFen;
}

/** 单场与批量共用的明细累加；旧明细缺 discountFen 时按 0。 */
function addLineToReport(report: SessionReport, line: SaleLine, fifo: FifoResult): void {
  report.lineCount += 1;
  const lineCost = fifo.lineCost.get(line.id) ?? 0;
  report.costFen += lineCost;
  report.uncoveredQty += fifo.uncoveredQtyByLine.get(line.id) ?? 0;
  if (line.gift) {
    report.giftCostFen += lineCost;
    report.giftQty += line.qtyBase;
  } else {
    report.discountFen += line.discountFen ?? 0;
  }
}

function finalizeReport(report: SessionReport): SessionReport {
  report.grossFen = report.revenueFen - report.costFen;
  return report;
}

/**
 * 场次汇总（比 `SessionSummary` 多三项「对账说明」字段）。
 *
 * `voidedCount` / `voidedFen` 是**被排除在外**的删除单，单独给出，好让报表写
 * 「销售额 ¥389.50 · 已排除 2 笔删除（¥83.00）」—— 否则作废单在报表里等于没发生过，
 * 摊主对不上账时无从下手。
 *
 * `uncoveredQty` 是**本场**缺批次的销量，用于按场次判断毛利能否展示（H2）。
 */
export interface SessionReport extends SessionSummary {
  voidedCount: number;
  voidedFen: number;
  uncoveredQty: number;
}

/**
 * 场次汇总：只统计属于该场次、且未作废的单。
 * 收款按 payMethod；成本含赠品行；赠品不让利。
 *
 * 作废单不再「filter 掉就没影了」：`voidedCount/voidedFen` 把它记成
 * 「已排除」，只影响说明行，不参与销售额/成本。
 */
export function sessionReport(
  sessionId: string,
  orders: SalesOrder[],
  lines: SaleLine[],
  fifo: FifoResult
): SessionReport {
  const report = emptySessionSummary();
  const activeOrderIds = new Set<string>();
  for (const order of orders) {
    if (order.sessionId !== sessionId) continue;
    addOrderToReport(report, order);
    if (!order.voided) activeOrderIds.add(order.id);
  }
  for (const line of lines) {
    if (activeOrderIds.has(line.orderId)) addLineToReport(report, line, fifo);
  }
  return finalizeReport(report);
}

/**
 * 多场次汇总的批量接口：**一次**扫描 orders / lines，按场次分组累加。
 *
 * 为什么需要：报表页过去在渲染体里对每个历史场次调一次 `sessionReport`，
 * 每次都要 `orders.filter` + `lines.filter` 扫全库，复杂度 O(场次数 × 明细数)；
 * 40 场 × 6000 明细 = 24 万次判断，且父组件每次重渲染都要重跑一遍。
 *
 * 口径与 `sessionReport` **逐字段一致**（同一套作废/赠品/缺批次规则），
 * 只是把「按场次过滤」换成「一次分组」：O(场次数 + 订单数 + 明细数)。
 * 返回的 Map 只包含传入的 sessionIds（不存在的场次给全 0 报告）。
 */
export function sessionReports(
  sessionIds: Iterable<string>,
  orders: SalesOrder[],
  lines: SaleLine[],
  fifo: FifoResult
): Map<string, SessionReport> {
  const out = new Map<string, SessionReport>();
  for (const id of sessionIds) {
    if (!out.has(id)) out.set(id, emptySessionSummary());
  }
  if (out.size === 0) return out;

  // 有效单 → 场次；同时累计收款。作废单只进入对账说明。
  const orderSession = new Map<string, string>();
  for (const order of orders) {
    if (!order.sessionId) continue;
    const report = out.get(order.sessionId);
    if (!report) continue;
    addOrderToReport(report, order);
    if (!order.voided) orderSession.set(order.id, order.sessionId);
  }

  // 明细成本 / 让利 / 赠品 / 缺批次销量：只统计有效单下的明细。
  for (const line of lines) {
    const sessionId = orderSession.get(line.orderId);
    if (!sessionId) continue;
    addLineToReport(out.get(sessionId)!, line, fifo);
  }

  for (const report of out.values()) finalizeReport(report);
  return out;
}

/** 单品毛利（按场次）；成本缺失的商品排在最后 */
export function productMarginsBySession(
  sessionId: string,
  orders: SalesOrder[],
  lines: SaleLine[],
  fifo: FifoResult,
  productName: (id: string) => string
): ProductMargin[] {
  const orderIds = new Set(
    orders.filter((o) => o.sessionId === sessionId && !o.voided).map((o) => o.id)
  );
  const m = new Map<string, ProductMargin>();
  for (const l of lines) {
    if (!orderIds.has(l.orderId)) continue;
    const cur = m.get(l.productId) ?? {
      productId: l.productId,
      name: productName(l.productId),
      qtyBase: 0,
      revenueFen: 0,
      costFen: 0,
      grossFen: 0,
      discountFen: 0,
      giftQty: 0,
      giftCostFen: 0,
      costIncomplete: false,
      uncoveredQty: 0
    };
    const lineCost = fifo.lineCost.get(l.id);
    // 防御：fifo 与 orders 不同步时（陈旧 FifoResult）该明细没有成本记录。
    // 注意「漏录进货」不走这里——那种情况 fifo 用兜底均价记 0，不是 undefined。
    if (lineCost === undefined) cur.costIncomplete = true;
    // H3：没有批次可扣的销量（漏录进货 / 超卖）成本是**估算**的。
    // 以前这里没赋值，于是「手持烟花棒 成本 ¥0、毛利 +¥20」显示成绿色盈利，
    // 摊主会拿这个数去定价。现在标 costIncomplete，表格打「成本待补」，毛利显示「—」。
    const missing = fifo.uncoveredQtyByLine.get(l.id) ?? 0;
    if (missing > 0) {
      cur.costIncomplete = true;
      cur.uncoveredQty = (cur.uncoveredQty ?? 0) + missing;
    }
    cur.qtyBase += l.qtyBase;
    cur.revenueFen += l.amountFen;
    cur.costFen += lineCost ?? 0;
    if (l.gift) {
      cur.giftQty = (cur.giftQty ?? 0) + l.qtyBase;
      cur.giftCostFen = (cur.giftCostFen ?? 0) + (lineCost ?? 0);
    } else {
      cur.discountFen += l.discountFen ?? 0;
    }
    m.set(l.productId, cur);
  }
  for (const v of m.values()) v.grossFen = v.revenueFen - v.costFen;
  return [...m.values()].sort((a, b) => {
    if (a.costIncomplete !== b.costIncomplete) return a.costIncomplete ? 1 : -1;
    return b.grossFen - a.grossFen;
  });
}

/**
 * 「今天」按日汇总：只累加**结账时间（closedAt）落在指定本地日**的已结账场次。
 *
 * 为什么按 closedAt 而不是 startedAt / 单据时间：
 * 收摊结账才是「这一场算完了」的那一刻；用 startedAt 会把跨零点的场次算到前一天，
 * 用单据时间又会把「22:00 新开、还没结账」的那一场混进今天（正是 H1 报的错——
 * 摊主收摊后看到的是下一场的 ¥16.00）。
 *
 * 进行中的场次不并入合计，只单独给出场次与金额，由界面写成
 * 「还有 1 场进行中 · ¥16.00（不计入今天）」。
 *
 * 纯函数：不读库、不看当前时间以外的状态（date 可由调用方传入，便于测试）。
 */
export interface DayReport extends SessionSummary {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  /** 已结账的场次数 */
  sessionCount: number;
  /** 其中成本待补（缺批次）的场次数 */
  costIncompleteSessions: number;
  /** 已结账场次的成本是否完整——只有 true 时毛利数字才可展示 */
  grossKnown: boolean;
  /** 今天仍在进行中的场次数（不计入上面的合计） */
  openSessionCount: number;
  /** 进行中场次的销售额（仅用于「不计入今天」那行说明） */
  openRevenueFen: number;
  /** 已结账场次里被排除的删除单 */
  voidedCount: number;
  voidedFen: number;
}

export function dayReport(
  sessions: Session[],
  orders: SalesOrder[],
  lines: SaleLine[],
  fifo: FifoResult,
  date: string = localDate()
): DayReport {
  const out: DayReport = {
    date,
    sessionCount: 0,
    costIncompleteSessions: 0,
    grossKnown: true,
    openSessionCount: 0,
    openRevenueFen: 0,
    voidedCount: 0,
    voidedFen: 0,
    orderCount: 0,
    lineCount: 0,
    revenueFen: 0,
    cashFen: 0,
    wechatFen: 0,
    alipayFen: 0,
    costFen: 0,
    grossFen: 0,
    discountFen: 0,
    giftCostFen: 0,
    giftQty: 0
  };

  // 先挑出当天要统计的场次，再**一次**批量算汇总：
  // 原来是逐场 sessionReport（每场都扫一遍全库订单与明细），这里降到一次扫描。
  const closedIds: string[] = [];
  const openIds: string[] = [];
  for (const s of sessions) {
    if (s.status === 'closed') {
      if (!s.closedAt || isoToLocalDate(s.closedAt) !== date) continue;
      closedIds.push(s.id);
      continue;
    }
    // 进行中：没有 closedAt，只能按开场时间判断「是不是今天开的这一场」
    if (isoToLocalDate(s.startedAt) !== date) continue;
    openIds.push(s.id);
  }
  const reports = sessionReports([...closedIds, ...openIds], orders, lines, fifo);

  for (const id of closedIds) {
    const rep = reports.get(id) as SessionReport;
    out.sessionCount += 1;
    out.orderCount += rep.orderCount;
    out.lineCount += rep.lineCount;
    out.revenueFen += rep.revenueFen;
    out.cashFen += rep.cashFen;
    out.wechatFen += rep.wechatFen;
    out.alipayFen += rep.alipayFen;
    out.costFen += rep.costFen;
    out.grossFen += rep.grossFen;
    out.discountFen += rep.discountFen;
    out.giftCostFen += rep.giftCostFen;
    out.giftQty += rep.giftQty;
    out.voidedCount += rep.voidedCount;
    out.voidedFen += rep.voidedFen;
    if (rep.uncoveredQty > 0) out.costIncompleteSessions += 1;
  }
  for (const id of openIds) {
    const rep = reports.get(id) as SessionReport;
    out.openSessionCount += 1;
    out.openRevenueFen += rep.revenueFen;
  }

  out.grossKnown = out.costIncompleteSessions === 0;
  return out;
}

export function emptySessionSummary(): SessionReport {
  return {
    orderCount: 0,
    lineCount: 0,
    revenueFen: 0,
    cashFen: 0,
    wechatFen: 0,
    alipayFen: 0,
    costFen: 0,
    grossFen: 0,
    discountFen: 0,
    giftCostFen: 0,
    giftQty: 0,
    voidedCount: 0,
    voidedFen: 0,
    uncoveredQty: 0
  };
}

export interface ExpiryWarning {
  batch: Batch;
  productName: string;
  remaining: number;
  daysLeft: number;
}

/** 临期/过期批次（剩余 > 0 且有效期在 warnDays 内） */
export function expiryWarnings(
  batches: Batch[],
  fifo: FifoResult,
  productName: (id: string) => string,
  warnDays: number,
  today: string = localDate()
): ExpiryWarning[] {
  const limit = addDays(today, warnDays);
  const out: ExpiryWarning[] = [];
  for (const b of batches) {
    if (!b.expiryDate) continue;
    const remaining = fifo.batchRemaining.get(b.id) ?? 0;
    if (remaining <= 0) continue;
    if (b.expiryDate > limit) continue;
    const daysLeft = Math.round(
      (new Date(`${b.expiryDate}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / MS_PER_DAY
    );
    out.push({ batch: b, productName: productName(b.productId), remaining, daysLeft });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}

export interface BatchStockRow {
  batch: Batch;
  remaining: number;
}

/** 某个商品的批次剩余明细 */
export function batchStock(batches: Batch[], productId: string, fifo: FifoResult): BatchStockRow[] {
  return batches
    .filter((b) => b.productId === productId)
    .map((b) => ({ batch: b, remaining: fifo.batchRemaining.get(b.id) ?? 0 }))
    .sort((a, b) => (a.batch.receivedAt < b.batch.receivedAt ? -1 : 1));
}