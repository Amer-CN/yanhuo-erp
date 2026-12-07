import { describe, expect, it } from 'vitest';
import type { Adjustment, Batch, SaleLine, SalesOrder } from '../src/db/types';
import { expiryWarnings, fifoAllocate, inventoryMap, productAvgCostFen, productMarginsBySession, sessionReport } from '../src/db/calc';
import { fenToStr, qtyToStr, strToFen } from '../src/db/util';

function batch(id: string, qty: number, cost: number, date: string): Batch {
  return {
    id,
    productId: 'p1',
    qtyBase: qty,
    unitCostFen: cost,
    receivedAt: date,
    deviceId: 'd1',
    createdAt: `${date}T00:00:00.000Z`
  };
}

function order(id: string, iso: string, pay: SalesOrder['payMethod'], total: number, voided = false): SalesOrder {
  return {
    id,
    deviceId: 'd1',
    operator: '我',
    createdAt: iso,
    payMethod: pay,
    totalFen: total,
    voided
  };
}

function line(
  id: string,
  orderId: string,
  qtyBase: number,
  listPrice: number,
  unitPrice: number
): SaleLine {
  return {
    id,
    orderId,
    productId: 'p1',
    qtyBase,
    unit: 'base',
    qty: qtyBase,
    listUnitPriceFen: listPrice,
    unitPriceFen: unitPrice,
    amountFen: qtyBase * unitPrice,
    discountFen: (listPrice - unitPrice) * qtyBase
  };
}

describe('钱和数量的格式', () => {
  it('分转字符串', () => {
    expect(fenToStr(0)).toBe('0.00');
    expect(fenToStr(1250)).toBe('12.50');
    expect(fenToStr(5)).toBe('0.05');
    expect(fenToStr(-305)).toBe('-3.05');
  });

  it('字符串转分', () => {
    expect(strToFen('12.5')).toBe(1250);
    expect(strToFen('12')).toBe(1200);
    expect(strToFen('0.05')).toBe(5);
    expect(strToFen('¥12.50')).toBe(1250);
    expect(strToFen('abc')).toBeNull();
    expect(strToFen('12.345')).toBeNull();
    expect(strToFen('')).toBeNull();
  });

  it('数量显示拆箱', () => {
    expect(qtyToStr(35, 10, '个')).toBe('3 箱 + 5 个');
    expect(qtyToStr(30, 10, '个')).toBe('3 箱');
    expect(qtyToStr(5, 10, '个')).toBe('5 个');
    expect(qtyToStr(5, 0, '个')).toBe('5 个');
    expect(qtyToStr(-12, 10, '个')).toBe('-1 箱 + 2 个');
  });

  it('strToFen 处理负号、尾点、千分位，并拒绝三位小数', () => {
    // 负数：实现专门处理前导负号，fenToStr 也支持负号，两侧口径必须对称
    expect(strToFen('-3.05')).toBe(-305);
    expect(strToFen('-0.5')).toBe(-50);
    // 尾点：正则允许 '1.'，按 1 元计
    expect(strToFen('1.')).toBe(100);
    // 千分位与货币符号被显式剔除
    expect(strToFen('1,234.50')).toBe(123450);
    expect(strToFen('￥ 12.50')).toBe(1250);
    // 三位小数一律拒绝（不做隐式四舍五入）
    expect(strToFen('0.001')).toBeNull();
    expect(strToFen('1.005')).toBeNull();
    // 超大数仍在安全整数范围内：yuan*100+cents 不丢精度
    expect(strToFen('999999999999.99')).toBe(99999999999999);
  });

  it('fenToStr 处理超过 1e9 的分值与小数取整', () => {
    expect(fenToStr(1_000_000_000)).toBe('10000000.00');
    // 非整数分按 Math.round 取整后再显示
    expect(fenToStr(0.4)).toBe('0.00');
    expect(fenToStr(10.6)).toBe('0.11');
  });

  // 锁死：先取整再判符号，避免 -0.00。
  // 若反过来（先按 fen 判符号再 Math.round），Math.round(-0.4) === -0 会让符号取自原始值，
  // 输出就变成 '-0.00'；`rounded < 0` 对 -0 为 false，所以 -0 天然落到 '0.00'。
  it('fenToStr 先取整再判符号：非整数分不会出现 -0.00', () => {
    expect(fenToStr(-0.4)).toBe('0.00');
    expect(fenToStr(0.4)).toBe('0.00');
    expect(fenToStr(-100)).toBe('-1.00');
    expect(fenToStr(-1)).toBe('-0.01');
    expect(fenToStr(1e9)).toBe('10000000.00');
  });
});

describe('取整口径（负数半入方向）', () => {
  it('Math.round 是向 +∞ 取整而不是四舍五入：10.5→11、-2.5→-2', () => {
    expect(Math.round(10.5)).toBe(11);
    expect(Math.round(-2.5)).toBe(-2);
    // 落库侧（repo.ts 的数量/单价、createAdjustment）全部走 Math.round，
    // 一旦有人「顺手改成四舍五入」，负数方向会静默变化 —— 这里把方向钉死
    expect(Math.round(-2.4)).toBe(-2);
    expect(Math.round(-2.6)).toBe(-3);
  });
});

describe('exact weighted batch average', () => {
  it.each([false, true])('rounds exact M−0.5 up to M regardless row order (%s)', (reverse) => {
    const M = Number.MAX_SAFE_INTEGER;
    const rows = [batch('a', 1, M, '2026-01-01'), batch('b', 1, M - 1, '2026-01-02')];
    expect(productAvgCostFen(reverse ? rows.reverse() : rows).get('p1')).toBe(M);
  });
  it('handles quantity sum overflow and exact quotient rounding without precision loss', () => {
    const M = Number.MAX_SAFE_INTEGER;
    expect(productAvgCostFen([batch('a', M, 2, '2026-01-01'), batch('b', M - 1, 3, '2026-01-02')]).get('p1')).toBe(2);
  });
  it.each([[1, 2, 2], [1, 1, 1], [1, 0, 1], [2, 1, 2]])('keeps nonnegative half-up rounding %s/%s', (a, b, want) => {
    expect(productAvgCostFen([batch('a', 1, a, '2026-01-01'), batch('b', 1, b, '2026-01-02')]).get('p1')).toBe(want);
  });
  it('retains opening effective-time filter with exact large costs', () => {
    const M = Number.MAX_SAFE_INTEGER;
    const opening = { ...batch('opening', 1, 0, '2026-01-02'), origin: 'opening' as const };
    const purchase = batch('purchase', 1, M, '2026-01-01');
    expect(productAvgCostFen([purchase, opening], '2026-01-01T12:00:00Z').get('p1')).toBe(M);
    expect(productAvgCostFen([opening, purchase], '2026-01-02T00:00:00.001Z').get('p1')).toBe(4503599627370496);
  });
  it('keeps nonthrowing legacy behavior for fractional, negative and nonfinite fields', () => {
    expect(productAvgCostFen([batch('fractional', 1.5, 2.5, '2026-01-01')]).get('p1')).toBe(3);
    expect(productAvgCostFen([batch('negative', 1, -2.5, '2026-01-01')]).get('p1')).toBe(-2);
    expect(productAvgCostFen([batch('nan', 1, NaN, '2026-01-01')]).get('p1')).toBeNaN();
    expect(productAvgCostFen([batch('infinite', 1, Infinity, '2026-01-01')]).get('p1')).toBe(Infinity);
  });
});

describe('库存与 FIFO 成本', () => {
  const batches = [batch('b1', 100, 100, '2026-01-01'), batch('b2', 100, 200, '2026-01-02')];
  const orders = [order('o1', '2026-01-02T02:00:00', 'cash', 45000)];
  const lines = [line('l1', 'o1', 150, 350, 300)];

  it('库存 = 进货 − 销售', () => {
    const inv = inventoryMap(batches, orders, lines, []);
    expect(inv.get('p1')).toBe(50);
  });

  it('FIFO 先吃早批次：100×100 + 50×200', () => {
    const fifo = fifoAllocate(batches, orders, lines);
    expect(fifo.lineCost.get('l1')).toBe(100 * 100 + 50 * 200);
    expect(fifo.batchRemaining.get('b1')).toBe(0);
    expect(fifo.batchRemaining.get('b2')).toBe(50);
    expect(fifo.uncoveredQty).toBe(0);
  });

  it('作废订单不计库存和成本', () => {
    const voided = [order('o1', '2026-01-02T02:00:00', 'cash', 45000, true)];
    const fifo = fifoAllocate(batches, voided, lines);
    const inv = inventoryMap(batches, voided, lines, []);
    expect(fifo.lineCost.size).toBe(0);
    expect(inv.get('p1')).toBe(200);
  });

  it('没有批次可扣时用均价兜底', () => {
    const small = [batch('b1', 100, 100, '2026-01-01')];
    const fifo = fifoAllocate(small, orders, lines);
    // 缺的 50 件按均价 100 算
    expect(fifo.lineCost.get('l1')).toBe(100 * 100 + 50 * 100);
    expect(fifo.uncoveredQty).toBe(50);
  });

  it('调整（盘亏）计入库存', () => {
    const adj: Adjustment = {
      id: 'a1',
      productId: 'p1',
      qtyBase: -5,
      type: 'loss',
      createdAt: '2026-01-03T00:00:00.000Z',
      deviceId: 'd1'
    };
    const inv = inventoryMap(batches, orders, lines, [adj]);
    expect(inv.get('p1')).toBe(45);
  });
});

describe('报表', () => {
  it('历史本地 line 缺 discountFen 时场次与单品让利按 0 防御，不传播 NaN', () => {
    const orders = [{ ...order('old', '2026-01-02T02:00:00', 'cash', 500), sessionId: 's1' }];
    const legacy = { ...line('legacy', 'old', 2, 250, 250) };
    delete (legacy as Partial<SaleLine>).discountFen;
    const lines = [legacy];
    const fifo = fifoAllocate([], orders, lines);
    const report = sessionReport('s1', orders, lines, fifo);
    const margins = productMarginsBySession('s1', orders, lines, fifo, () => '旧商品');
    expect(report.discountFen).toBe(0);
    expect(margins[0].discountFen).toBe(0);
    expect(report.revenueFen).toBe(500);
    expect(Number.isFinite(report.grossFen)).toBe(true);
  });
  const batches = [batch('b1', 100, 100, '2026-01-01'), batch('b2', 100, 200, '2026-01-02')];
  const orders = [
    order('o1', '2026-01-02T02:00:00', 'cash', 45000),
    order('o2', '2026-01-02T03:00:00', 'wechat', 2000),
    order('o3', '2026-01-03T03:00:00', 'alipay', 1000)
  ];
  const lines = [
    line('l1', 'o1', 150, 350, 300),
    line('l2', 'o2', 40, 50, 50),
    line('l3', 'o3', 10, 100, 100)
  ];

  it('临期预警只看有剩余的批次', () => {
    const withExpiry = [
      { ...batches[0], expiryDate: '2026-01-20' },
      { ...batches[1], expiryDate: '2027-01-20' },
      batch('b3', 10, 100, '2026-01-05')
    ];
    const f2 = fifoAllocate(withExpiry, orders, lines);
    const warns = expiryWarnings(withExpiry, f2, () => '测试鞭炮', 30, '2026-01-10');
    // b1 已卖光；b3 没有效期；b2 在 30 天外
    expect(warns).toHaveLength(0);
  });

  it('窗口内的临期批次按 daysLeft 升序返回，已过期的排最前', () => {
    const today = '2026-01-10';
    const list = [
      { ...batch('b-soon', 10, 100, '2026-01-01'), expiryDate: '2026-01-15' }, // +5 天
      { ...batch('b-expired', 10, 100, '2026-01-01'), expiryDate: '2026-01-08' }, // -2 天
      { ...batch('b-far', 10, 100, '2026-01-01'), expiryDate: '2026-02-10' }, // +31 天，窗口外
      batch('b-noexp', 10, 100, '2026-01-01') // 没有有效期
    ];
    const fifo = fifoAllocate(list, [], []);

    const warns = expiryWarnings(list, fifo, () => '大地红', 30, today);

    // 排除 +31 天与无有效期；剩余两条按 daysLeft 升序（已过期在前）
    expect(warns.map((w) => w.batch.id)).toEqual(['b-expired', 'b-soon']);
    expect(warns.map((w) => w.daysLeft)).toEqual([-2, 5]);
    expect(warns[0].productName).toBe('大地红');
    expect(warns[0].remaining).toBe(10);
  });

  it('warnDays 边界：恰好落在预警上限当天的批次也算命中', () => {
    const today = '2026-01-10';
    // 2026-02-09 = today + 30 天，正好等于 limit
    const list = [{ ...batch('b-edge', 5, 100, '2026-01-01'), expiryDate: '2026-02-09' }];
    const fifo = fifoAllocate(list, [], []);

    const warns = expiryWarnings(list, fifo, () => 'p', 30, today);

    expect(warns).toHaveLength(1);
    expect(warns[0].daysLeft).toBe(30);
  });
});

describe('结转库存（opening）的生效时点', () => {
  function opening(id: string, qty: number, createdAt: string, receivedAt = '2026-12-01'): Batch {
    return {
      id,
      productId: 'p1',
      origin: 'opening',
      qtyBase: qty,
      unitCostFen: 0,
      receivedAt,
      deviceId: 'd1',
      createdAt,
      updatedAt: createdAt
    };
  }

  it.each([
    { name: '+08 opening 之后的 UTC 销售', createdAt: '2026-12-05T18:00:00+08:00', orderAt: '2026-12-05T10:30:00.000Z', cost: 0, openingLeft: 2, missing: 0, missingCost: 0 },
    { name: '-08 opening 之前的 UTC 销售', createdAt: '2026-12-05T02:00:00-08:00', orderAt: '2026-12-05T09:30:00.000Z', cost: 200, openingLeft: 4, missing: 1, missingCost: 100 },
    { name: '-08 opening 与 UTC 销售同一时刻', createdAt: '2026-12-05T02:00:00-08:00', orderAt: '2026-12-05T10:00:00.000Z', cost: 200, openingLeft: 4, missing: 1, missingCost: 100 },
    { name: 'UTC opening 之前的 +08 销售', createdAt: '2026-12-05T10:00:00.000Z', orderAt: '2026-12-05T17:30:00+08:00', cost: 200, openingLeft: 4, missing: 1, missingCost: 100 },
    { name: 'UTC opening 与 +08 销售同一时刻', createdAt: '2026-12-05T10:00:00.000Z', orderAt: '2026-12-05T18:00:00+08:00', cost: 200, openingLeft: 4, missing: 1, missingCost: 100 },
    { name: 'UTC opening 之后的 -08 销售', createdAt: '2026-12-05T10:00:00.000Z', orderAt: '2026-12-05T02:30:00-08:00', cost: 0, openingLeft: 2, missing: 0, missingCost: 0 }
  ])('opening ISO offset 按实际时刻判断 FIFO 与超卖兜底：$name', ({ createdAt, orderAt, cost, openingLeft, missing, missingCost }) => {
    const fifo = fifoAllocate(
      [opening('b-open', 4, createdAt), batch('b-buy', 1, 100, '2026-12-02')],
      [order('offset-sale', orderAt, 'cash', 600)],
      [line('offset-line', 'offset-sale', 2, 300, 300)]
    );

    expect(fifo.lineCost.get('offset-line')).toBe(cost);
    expect(fifo.batchRemaining.get('b-open')).toBe(openingLeft);
    expect(fifo.uncoveredQty).toBe(missing);
    expect(fifo.uncoveredCostFen).toBe(missingCost);
  });

  it.each([
    { createdAt: '2026-12-05T10:00:00.000Z', orderAt: 'malformed-legacy-order' },
    { createdAt: '!malformed-legacy-opening', orderAt: '2026-12-05T11:00:00.000Z' }
  ])('opening 生效时间无法证明时不穿越旧数据：%j', ({ createdAt, orderAt }) => {
    const fifo = fifoAllocate(
      [opening('b-open', 4, createdAt), batch('b-buy', 1, 100, '2026-12-02')],
      [order('legacy-sale', orderAt, 'cash', 600)],
      [line('legacy-line', 'legacy-sale', 2, 300, 300)]
    );

    expect(fifo.lineCost.get('legacy-line')).toBe(200);
    expect(fifo.batchRemaining.get('b-open')).toBe(4);
    expect(fifo.uncoveredQty).toBe(1);
    expect(fifo.uncoveredCostFen).toBe(100);
  });

  it('opening ISO offset 销售明细按真实先后分配同一份有限结转库存', () => {
    const fifo = fifoAllocate(
      [opening('b-open', 2, '2026-12-05T10:00:00.000Z', '2026-12-05'), batch('b-buy', 10, 100, '2026-12-06')],
      [order('later', '2026-12-05T10:30:00.000Z', 'cash', 600), order('earlier', '2026-12-05T18:15:00+08:00', 'cash', 600)],
      [line('a-later', 'later', 2, 300, 300), line('z-earlier', 'earlier', 2, 300, 300)]
    );

    // 18:15+08 = 10:15Z，必须先于 10:30Z 扣完 2 件 opening，不能按字符串或 id 先后。
    expect(fifo.lineCost.get('z-earlier')).toBe(0);
    expect(fifo.lineCost.get('a-later')).toBe(200);
    expect(fifo.batchRemaining.get('b-open')).toBe(0);
    expect(fifo.batchRemaining.get('b-buy')).toBe(8);
  });

  it('opening ISO offset 销售同一时刻的不同写法仍按明细 id 稳定排队', () => {
    const fifo = fifoAllocate(
      [opening('b-open', 1, '2026-12-05T10:00:00.000Z', '2026-12-05'), batch('b-buy', 10, 100, '2026-12-06')],
      [order('utc', '2026-12-05T11:00:00.000Z', 'cash', 300), order('offset', '2026-12-05T19:00:00+08:00', 'cash', 300)],
      [line('z-utc', 'utc', 1, 300, 300), line('a-offset', 'offset', 1, 300, 300)]
    );

    expect(fifo.lineCost.get('a-offset')).toBe(0);
    expect(fifo.lineCost.get('z-utc')).toBe(100);
  });

  it('opening ISO offset 同到货日批次的创建先后按实际时刻排队', () => {
    const fifo = fifoAllocate(
      [opening('b-open', 1, '2026-12-05T18:00:00+08:00', '2026-12-05'),
        { ...batch('b-buy', 1, 100, '2026-12-05'), createdAt: '2026-12-05T10:30:00.000Z' }],
      [order('sale', '2026-12-05T11:00:00.000Z', 'cash', 300)],
      [line('sale-line', 'sale', 1, 300, 300)]
    );

    // 同到货日：opening 在 10:00Z 创建，比采购 10:30Z 早，应先扣零成本批次。
    expect(fifo.lineCost.get('sale-line')).toBe(0);
    expect(fifo.batchRemaining.get('b-open')).toBe(0);
    expect(fifo.batchRemaining.get('b-buy')).toBe(1);
  });

  it('录入前的订单只扣普通进货；游标不会跳过未生效 opening，也不会被它挡住', () => {
    // opening 的 receivedAt 更早，在 FIFO 队列里排在普通进货之前：
    // 若实现「遇到不可用批次就推进游标」，录入后的订单会永远看不到它；
    // 若实现「遇到不可用批次就停止扫描」，录入前的订单又扣不到后面的普通进货。
    const batches = [
      opening('b-open', 5, '2026-12-05T10:00:00.000Z'),
      batch('b-buy', 10, 100, '2026-12-02')
    ];
    const orders = [
      order('o-before', '2026-12-05T09:00:00.000Z', 'cash', 600),
      order('o-after', '2026-12-05T11:00:00.000Z', 'cash', 900)
    ];
    const lines = [
      line('l-before', 'o-before', 2, 300, 300),
      line('l-after', 'o-after', 3, 300, 300)
    ];

    const fifo = fifoAllocate(batches, orders, lines);

    // 录入前：opening 尚未生效，只能扣普通进货 2×100
    expect(fifo.lineCost.get('l-before')).toBe(200);
    // 录入后：先扣 opening 3×0，证明游标没有把它永久跳过
    expect(fifo.lineCost.get('l-after')).toBe(0);
    expect(fifo.batchRemaining.get('b-open')).toBe(2);
    expect(fifo.batchRemaining.get('b-buy')).toBe(8);
    expect(fifo.uncoveredQty).toBe(0);
    expect([...fifo.uncoveredQtyByLine.keys()]).toEqual([]);
  });

  it('录入前的超卖兜底均价只算当时可用批次：后补零成本 opening 不改旧行成本与缺失量', () => {
    const purchase = batch('b1', 2, 100, '2026-01-01');
    const early = order('o-before', '2026-12-05T09:00:00.000Z', 'cash', 400);
    const earlyLine = line('l-before', 'o-before', 4, 100, 100);
    const later = order('o-after', '2026-12-05T11:00:00.000Z', 'cash', 900);
    const laterLine = line('l-after', 'o-after', 3, 300, 300);
    const openingBatch = opening('b-open', 5, '2026-12-05T10:00:00.000Z');

    // 没有 opening 时：2×100 批次 + 2×100 兜底 = 400，缺 2 件
    const withoutOpening = fifoAllocate([purchase], [early], [earlyLine]);
    expect(withoutOpening.lineCost.get('l-before')).toBe(400);
    expect(withoutOpening.uncoveredQtyByLine.get('l-before')).toBe(2);
    expect(withoutOpening.uncoveredCostFen).toBe(200);

    // 新增零成本 opening 后：旧行成本、uncoveredQtyByLine、uncoveredCostFen 一个字都不能变
    // （若兜底均价把 5 件零成本批次也算进去，均价会从 100 掉到 29，旧行成本变成 258）
    const withOpening = fifoAllocate([openingBatch, purchase], [early], [earlyLine]);
    expect(withOpening.lineCost.get('l-before')).toBe(400);
    expect(withOpening.uncoveredQtyByLine.get('l-before')).toBe(2);
    expect(withOpening.uncoveredQty).toBe(2);
    expect(withOpening.uncoveredCostFen).toBe(200);
    expect(withOpening.batchRemaining.get('b-open')).toBe(5);

    // 录入后的订单才由 opening 零成本覆盖
    const both = fifoAllocate([openingBatch, purchase], [early, later], [earlyLine, laterLine]);
    expect(both.lineCost.get('l-before')).toBe(400);
    expect(both.uncoveredQtyByLine.get('l-before')).toBe(2);
    expect(both.lineCost.get('l-after')).toBe(0);
    expect(both.uncoveredQtyByLine.get('l-after')).toBeUndefined();
    expect(both.batchRemaining.get('b-open')).toBe(2);
  });

  it('录入后先扣 opening 再扣之后的普通进货；跨批总成本精确，opening 覆盖的场次毛利=收入', () => {
    const batches = [
      opening('b-open', 5, '2026-12-05T10:00:00.000Z', '2026-12-05'),
      batch('b-buy', 10, 200, '2026-12-06')
    ];
    const orders = [
      { ...order('o1', '2026-12-05T11:00:00.000Z', 'cash', 900), sessionId: 's1' },
      { ...order('o2', '2026-12-06T01:00:00.000Z', 'cash', 1250), sessionId: 's2' }
    ];
    const lines = [line('l1', 'o1', 3, 300, 300), line('l2', 'o2', 5, 250, 250)];

    const fifo = fifoAllocate(batches, orders, lines);

    // l1 全部由 opening 覆盖；l2 = opening 剩 2 件×0 + 普通进货 3 件×200
    expect(fifo.lineCost.get('l1')).toBe(0);
    expect(fifo.lineCost.get('l2')).toBe(600);
    expect(fifo.batchRemaining.get('b-open')).toBe(0);
    expect(fifo.batchRemaining.get('b-buy')).toBe(7);
    expect(fifo.uncoveredQty).toBe(0);

    const s1 = sessionReport('s1', orders, lines, fifo);
    expect(s1.revenueFen).toBe(900);
    expect(s1.costFen).toBe(0);
    // 毛利 = 收入 900 − 0 成本，用手算字面值钉死（不提 revenueFen 自身）
    expect(s1.grossFen).toBe(900);

    const s2 = sessionReport('s2', orders, lines, fifo);
    expect(s2.costFen).toBe(600);
    expect(s2.grossFen).toBe(650);
  });

  it('缺少 origin 的老批次与显式 purchase 的 FIFO 结果完全一致', () => {
    const legacy = [
      batch('b1', 3, 100, '2026-01-01'),
      { ...batch('b2', 4, 250, '2026-01-02'), origin: 'purchase' as const }
    ];
    const tagged = legacy.map((b) => ({ ...b, origin: 'purchase' as const }));
    const orders = [order('o1', '2026-01-03T00:00:00.000Z', 'cash', 5000)];
    const lines = [line('l1', 'o1', 5, 1000, 1000)];

    const before = fifoAllocate(legacy, orders, lines);
    const after = fifoAllocate(tagged, orders, lines);

    // 3×100 + 2×250，普通 FIFO 口径不变
    expect(before.lineCost.get('l1')).toBe(800);
    expect(before.batchRemaining.get('b1')).toBe(0);
    expect(before.batchRemaining.get('b2')).toBe(2);
    expect(before.uncoveredQty).toBe(0);
    expect(Object.fromEntries(after.lineCost)).toEqual(Object.fromEntries(before.lineCost));
    expect(Object.fromEntries(after.batchRemaining)).toEqual(Object.fromEntries(before.batchRemaining));
    expect(after.uncoveredQty).toBe(before.uncoveredQty);
    expect(after.uncoveredCostFen).toBe(before.uncoveredCostFen);
  });
});
