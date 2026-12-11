import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Boxes, TriangleAlert, ChevronRight, X } from 'lucide-react';
import type { Batch, Product } from '../../db/types';
import type { FifoResult } from '../../db/calc';
import { batchStock } from '../../db/calc';
import { createAdjustment, createOpeningStock } from '../../db/repo';
import StocktakeForm from '../StocktakeForm';
import { fenToStr, localDate, MS_PER_DAY, qtyToStr } from '../../db/util';
import { normalizeQtyText, QTY_HINT_DECIMAL, QTY_HINT_TOO_LONG } from '../quantityInput';
import { Btn, Empty, Field, SearchField, Sheet, Stat, rowProps, type Done } from '../kit';

/** 设置里没配置时的默认临期预警天数（与 App 的默认值保持一致） */
const DEFAULT_EXPIRY_WARN_DAYS = 30;

export default function StockPage({
  products,
  batches,
  inv,
  fifo,
  deviceId,
  warnDays = DEFAULT_EXPIRY_WARN_DAYS,
  onDone
}: {
  products: Product[];
  batches: Batch[];
  inv: Map<string, number>;
  fifo: FifoResult;
  deviceId: string;
  /** 临期阈值（天），跟设置页里的值走，别写死 30 */
  warnDays?: number;
  onDone: Done;
}) {
  const [q, setQ] = useState('');
  /*
   * 只看缺货：从统计卡角标点进来（见下面的 stat-badge）。
   * 用局部 state 而不是路由/全局：离开这一页筛选就该自动失效，
   * 免得用户切回来发现列表少了东西、以为货被删了。
   */
  const [onlyLow, setOnlyLow] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  // Keep the opened product snapshot in the sheet if a live query removes it from the list.
  const [openedProduct, setOpenedProduct] = useState<Product | null>(null);
  const [adjust, setAdjust] = useState('');
  const [reason, setReason] = useState('');
  /*
   * 调整方向单独成段，不让用户输入负号。
   * 原因：iOS / 安卓的 inputMode="numeric" 键盘没有减号键，
   * 原来 placeholder 写「-2」等于让用户填一个打不出来的数（盘亏根本记不上）。
   * 默认「少了」：摊位上盘亏 / 摔坏远多于盘盈。
   */
  const [dir, setDir] = useState<'loss' | 'more'>('loss');
  // 写库中禁点：盘亏重复提交会连记两笔调整
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  /**
   * 调整数量的即时提示（P2）：与进货页、开单行共用 quantityInput 的口径。
   * 老实现 `replace(/\D/g,'')` 会把 1.5 静默变成 15（盘亏一次多记十几件）。
   */
  const [adjustHint, setAdjustHint] = useState('');
  const [openingEntry, setOpeningEntry] = useState(false);
  const [openingQty, setOpeningQty] = useState('');
  const [openingUnit, setOpeningUnit] = useState<'base' | 'box'>('base');
  const [openingError, setOpeningError] = useState('');
  const [openingInputInvalid, setOpeningInputInvalid] = useState(false);
  const hintTimer = useRef<number | undefined>(undefined);
  const flashAdjustHint = (text: string) => {
    setAdjustHint(text);
    if (hintTimer.current) window.clearTimeout(hintTimer.current);
    // text 为空 = 主动清掉旧提示（输入又合法了）
    hintTimer.current = text ? window.setTimeout(() => setAdjustHint(''), 2200) : undefined;
  };
  // 卸载时清计时器：关掉弹层 / 离开库存页后不该再 setState
  useEffect(
    () => () => {
      if (hintTimer.current) window.clearTimeout(hintTimer.current);
    },
    []
  );

  const resetAdjustment = () => {
    setAdjust('');
    setReason('');
    setDir('loss');
    setAdjustHint('');
    if (hintTimer.current !== undefined) window.clearTimeout(hintTimer.current);
    hintTimer.current = undefined;
  };
  const resetOpeningEntry = () => {
    setOpeningQty('');
    setOpeningUnit('base');
    setOpeningError('');
    setOpeningInputInvalid(false);
  };
  const openOpeningEntry = () => {
    if (submitting.current) return;
    resetOpeningEntry();
    setOpeningEntry(true);
  };
  const backFromOpeningEntry = () => {
    if (submitting.current) return;
    setOpeningEntry(false);
    resetOpeningEntry();
  };
  const openAdjustment = (id: string) => {
    if (submitting.current) return;
    const product = products.find((item) => item.id === id);
    if (!product) return;
    resetAdjustment();
    resetOpeningEntry();
    setOpeningEntry(false);
    setOpenedProduct(product);
    setOpenId(id);
  };
  const closeAdjustment = () => {
    if (submitting.current) return;
    setOpenId(null);
    setOpenedProduct(null);
    setOpeningEntry(false);
    resetAdjustment();
    resetOpeningEntry();
  };

  const runStocktakeMutation = async (task: () => Promise<void>): Promise<boolean> => {
    if (submitting.current) return false;
    submitting.current = true;
    setSaving(true);
    try {
      await task();
      return true;
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };
  const closeStockSheet = () => {
    if (openingEntry) backFromOpeningEntry();
    else closeAdjustment();
  };

  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return (
      products
        .filter((p) => !p.archived)
        .filter((p) => (kw ? p.name.toLowerCase().includes(kw) : true))
        // 缺货口径与 lowCount 完全一致（stock <= 0），不另立一套判断
        .filter((p) => (onlyLow ? (inv.get(p.id) ?? 0) <= 0 : true))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'zh'))
    );
  }, [products, q, onlyLow, inv]);

  const { totalQty, totalValue, lowCount, owedQty } = useMemo(() => {
    let qty = 0;
    let value = 0;
    let low = 0;
    let owed = 0;
    for (const p of products) {
      const s = inv.get(p.id) ?? 0;
      /*
       * P10：总件数改成「净件数」，可为负。
       * 原来 Math.max(0, s) 把 -15 挂当 0 计，于是同一屏顶卡写「库存总件数 0」、
       * 下面一行写「库存 -15 挂 · 负库存」—— 结账前扫一眼顶卡会误判「没货」，
       * 实际是欠货 15 挂。负库存是超卖留下的真实账，不能被抹平。
       */
      qty += s;
      if (s < 0) owed += -s;
      if (s <= 0) low++;
    }
    for (const b of batches) {
      const remain = fifo.batchRemaining.get(b.id) ?? 0;
      if (remain > 0) value += remain * b.unitCostFen;
    }
    return { totalQty: qty, totalValue: value, lowCount: low, owedQty: owed };
  }, [products, batches, inv, fifo]);

  const open = products.find((p) => p.id === openId) ?? (openedProduct?.id === openId ? openedProduct : undefined);
  const openProductAvailable = Boolean(
    openId && products.some((product) => product.id === openId && !product.archived)
  );

  // 一次算好批次行（原来同一次渲染里调两遍 batchStock）
  const rows = useMemo(() => (open ? batchStock(batches, open.id, fifo) : []), [batches, open, fifo]);
  const openStock = open ? (inv.get(open.id) ?? 0) : 0;
  const openingFactor = openingUnit === 'box' && open && open.boxQty > 1 ? open.boxQty : 1;
  const openingQtyBase = (Number(openingQty) || 0) * openingFactor;
  /**
   * 库存口径：件数取 inventory（含盘亏/退货调整），成本取 FIFO 批次剩余。
   * 两者的差就是「没摊到批次上的调整」，显式标出来，避免同屏数字看着矛盾。
   */
  const batchRemainingTotal = useMemo(() => rows.reduce((sum, r) => sum + r.remaining, 0), [rows]);
  const adjustGap = openStock - batchRemainingTotal;
  const expirySummary = useMemo(() => {
    let expired = 0;
    let nearExpiry = 0;
    const today = localDate();
    for (const { batch, remaining } of rows) {
      if (remaining <= 0 || !batch.expiryDate) continue;
      const days = Math.round(
        (new Date(`${batch.expiryDate}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / MS_PER_DAY
      );
      if (!Number.isFinite(days)) continue;
      if (days < 0) expired += 1;
      else if (days <= warnDays) nearExpiry += 1;
    }
    if (expired === 0 && nearExpiry === 0) return null;
    if (expired > 0 && nearExpiry > 0) return `${expired} 批已过期，另有 ${nearExpiry} 批临期`;
    if (expired > 0) return `${expired} 批已过期`;
    return `${nearExpiry} 批临期`;
  }, [rows, warnDays]);

  const submitAdjust = async () => {
    if (!open || !openProductAvailable || submitting.current) return;
    const n = Number(adjust);
    if (!Number.isFinite(n) || n === 0) {
      onDone('填个非 0 的数，方向点上面「少了 / 多了」', 'error');
      return;
    }
    // 输入框只收正数，符号由分段决定：少了 → 负库存调整，多了 → 盘盈修正
    const signed = dir === 'loss' ? -Math.abs(n) : Math.abs(n);
    submitting.current = true;
    setSaving(true);
    try {
      await createAdjustment(
        {
          productId: open.id,
          qtyBase: Math.round(signed),
          type: dir === 'loss' ? 'loss' : 'correction',
          reason: reason || undefined
        },
        deviceId
      );
      onDone(dir === 'loss' ? '已记盘亏' : '已记盘盈');
      submitting.current = false;
      closeAdjustment();
    } catch (e) {
      // 写失败必须说一声，否则用户以为盘亏已经记上了
      onDone(`没记上：${e instanceof Error ? e.message : '未知错误'}`, 'error');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const submitOpeningStock = async () => {
    if (!open || !openProductAvailable || submitting.current) return;
    if (openingInputInvalid) return;
    const qty = Number(openingQty);
    if (!Number.isSafeInteger(qty) || qty <= 0) {
      setOpeningError('数量要大于 0，填正整数');
      return;
    }
    if (!Number.isSafeInteger(openingQtyBase) || openingQtyBase <= 0) {
      setOpeningError('换算后的数量超出可用范围');
      return;
    }

    submitting.current = true;
    setSaving(true);
    setOpeningError('');
    try {
      await createOpeningStock({ productId: open.id, qtyBase: openingQtyBase }, deviceId);
      onDone(`已录入结转库存 ${qtyToStr(openingQtyBase, open.boxQty, open.unitBase)}`);
      setOpeningEntry(false);
      resetOpeningEntry();
    } catch (e) {
      const message = `没存上：${e instanceof Error ? e.message : '未知错误'}`;
      setOpeningError(message);
      onDone(message, 'error');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    /*
     * 滚动模型：这一页不跟着整页滚。
     * .app-main--split 把外层 overflow 关掉，唯一的滚动条长在 .stock-page__scroll 里，
     * 所以统计卡 / 缺货提示 / 搜索框永远留在原位（不会被长列表挤出屏幕），
     * 也不会出现「外层一条 + 内层一条」的双层滚动条。
     */
    <div className="page-stack stock-page">
      <div className="stat-grid">
        {/*
         * 缺货提示从「常驻玻璃横幅」改成「统计卡角标」。
         * 原因：那条横幅高约 56px，只要有一个商品没货就一直在，等于用最贵的一屏空间
         * 换一句「年后进货前先看一眼」。现在缺货只体现为「库存总件数」右上角一个数字，
         * 点一下就把列表筛成只有没货的，再点一下复原 —— 同样的信息，零占位。
         *
         * 为什么外面还要包一层 .stat-slot：角标要绝对定位贴着这张卡的角，
         * 直接改 kit 的 Stat 会波及别的页面；包一层只影响这一处。
         */}
        <div className="stat-slot">
          {/*
           * 这张卡不用 kit 的 <Stat>：需要把「含欠货 -N」放进卡片内部、数字下方，
           * 而 Stat 不接受 children（那是全站共用组件，本次不动）。这里直接复用
           * .stat / .k / .v 三个类，视觉与右边的「库存成本」完全一致。
           *
           * 排版：标题、数字、副标都在正常流里，右上角的「缺货 N」角标才是绝对定位。
           * 原来副标也绝对定位在右下角（inset-block-end: 0），数字一大或卡片一窄，
           * 副标、角标、数字三者就会挤在一起；改成流内副标后三者各占一行/一角，
           * 卡片只比另一张高一点点，不会再互相压住。
           */}
          <div className="stat stat--stock">
            <div className="k">库存总件数</div>
            <div className="v">{totalQty}</div>
            {owedQty > 0 ? (
              <span className="stat-sub" aria-label={`库存总件数含欠货 ${owedQty}，可在列表里点负库存商品查看`}>
                含欠货 -{owedQty}
              </span>
            ) : null}
          </div>
          {lowCount > 0 ? (
            <button
              type="button"
              className="stat-badge"
              aria-label={`缺货 ${lowCount} 个，点击只看缺货`}
              aria-pressed={onlyLow}
              onClick={() => setOnlyLow((v) => !v)}
            >
              {/* 视觉上是小胶囊；按钮本体被 CSS 撑到 44×44 满足触控下限 */}
              <span className="stat-badge__pill">缺货 {lowCount}</span>
            </button>
          ) : null}
        </div>
        <Stat k="库存成本" v={<span>¥{fenToStr(totalValue)}</span>} tone="brand" />
      </div>

      <SearchField value={q} onChange={setQ} placeholder="搜商品" label="搜商品">
        {/*
         * 筛选中的「退出」入口。放在搜索行里而不是另起一行：
         * 标题旁角标是「进入」，这里负责「出来」，两者都零占位。
         */}
        {onlyLow ? (
          <button
            type="button"
            className="stock-filter-chip"
            aria-label="只看缺货，点击取消筛选"
            onClick={() => setOnlyLow(false)}
          >
            <span>只看缺货</span>
            <X size={14} aria-hidden="true" />
          </button>
        ) : null}
      </SearchField>

      {/*
        列表区：唯一可滚的一层。min-height:0 + flex:1 由 .stock-page__scroll 提供，
        商品再多也只是这里滚，上面的搜索框不会跟着走。
        data-scroll-root 是给弹层滚动锁看的：这一页真正在滚的是这里，不是 .app-main。

        --surface：列表非空时才给滚动容器铺玻璃面。空态（Empty）自己有排版，
        垫一块空的玻璃矩形只会显得像加载失败。
        圆角的来龙去脉见 styles.css 里 .stock-page__scroll--surface 上方的注释。
      */}
      <div
        className={`stock-page__scroll${list.length > 0 ? ' stock-page__scroll--surface' : ''}`}
        data-scroll-root="1"
      >
        {list.length === 0 ? (
          products.length === 0 ? (
            <Empty icon={<Boxes size={24} />} text="还没有商品" />
          ) : q.trim() ? (
            /*
             * 有搜索词但没命中（M-08）：老实现和「一个商品都没有」共用「还没有商品」，
             * 搜错字/用了别名时摊主会以为货丢了。这里明确说是没搜到，并给一键清空。
             */
            <Empty
              icon={<Search size={24} />}
              text={`没搜到「${q.trim()}」`}
              action={
                <Btn block={false} size="sm" variant="secondary" onClick={() => setQ('')}>
                  看全部商品
                </Btn>
              }
            />
          ) : onlyLow ? (
            /* 刚补完货 / 盘盈后缺货清空：说明是「筛选没了」而不是「商品没了」 */
            <Empty
              icon={<Boxes size={24} />}
              text="现在没有缺货商品了"
              action={
                <Btn block={false} size="sm" variant="secondary" onClick={() => setOnlyLow(false)}>
                  看全部商品
                </Btn>
              }
            />
          ) : (
            <Empty icon={<Boxes size={24} />} text="商品都归档了，去「更多 → 商品管理」看看" />
          )
        ) : (
          <ul className="glass-list">
            {list.map((p) => {
              const stock = inv.get(p.id) ?? 0;
              return (
                <li
                  key={p.id}
                  className="glass-list__item glass-list__item--interactive list-item"
                  {...rowProps(() => openAdjustment(p.id))}
                >
                  <span className="glass-list__leading">
                    {stock < 0 ? (
                      <TriangleAlert size={22} aria-hidden="true" style={{ color: 'var(--gl-color-error)' }} />
                    ) : (
                      <Boxes size={22} aria-hidden="true" />
                    )}
                  </span>
                  <div className="glass-list__content">
                    <div className="glass-list__title-row">
                      <div className="glass-list__title">{p.name}</div>
                      {p.boxQty > 1 ? (
                        <span className="glass-badge">
                          1箱={p.boxQty}
                          {p.unitBase}
                        </span>
                      ) : null}
                    </div>
                    <div className="glass-list__subtitle">
                      {/* 状态词内联进副标题（「库存 0 · 没货」）：放在 trailing 会和
                          左侧商品名抢宽度，窄屏下把名字挤成换行 —— 行高就不再统一 */}
                      库存 {qtyToStr(stock, p.boxQty, p.unitBase)}
                      {stock < 0 ? (
                        <span className="stock-flag"> · 负库存</span>
                      ) : stock === 0 ? (
                        <span className="stock-flag"> · 没货</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="glass-list__trailing">
                    <ChevronRight size={18} aria-hidden="true" />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {open ? (
        <Sheet title={openingEntry ? '录入结转库存' : open.name} onClose={closeStockSheet} dismissible={!saving}>
          <div className="page-stack">
            <div className={`stocktake-form-shell${openingEntry ? ' is-hidden' : ''}`} aria-hidden={openingEntry}>
              <StocktakeForm
                key={open.id}
                productId={open.id}
                deviceId={deviceId}
                busy={saving || !openProductAvailable}
                runMutation={runStocktakeMutation}
                onSaved={closeAdjustment}
                onDone={onDone}
              />
            </div>

            {expirySummary ? (
              <p className="stock-expiry-summary" role="status">
                <TriangleAlert size={16} aria-hidden="true" />
                {expirySummary}，展开“查看批次”看日期
              </p>
            ) : null}

            {openingEntry ? (
              <div className="page-stack stock-operation-panel">
                <p className="tiny-text" style={{ margin: 0 }}>
                  商品：{open.name}
                </p>
                {open.boxQty > 1 ? (
                  <div className="glass-segmented glass-segmented--full" role="group" aria-label="结转单位">
                    <button
                      type="button"
                      className="glass-segmented__item"
                      aria-pressed={openingUnit === 'base'}
                      disabled={saving || !openProductAvailable}
                      onClick={() => setOpeningUnit('base')}
                    >
                      按{open.unitBase}
                    </button>
                    <button
                      type="button"
                      className="glass-segmented__item"
                      aria-pressed={openingUnit === 'box'}
                      disabled={saving || !openProductAvailable}
                      onClick={() => setOpeningUnit('box')}
                    >
                      按箱（1箱={open.boxQty}
                      {open.unitBase}）
                    </button>
                  </div>
                ) : null}
                <Field
                  label={`结转数量（${openingUnit === 'box' ? '箱' : open.unitBase}）`}
                  hint={`填正整数，按${openingUnit === 'box' ? '整箱' : '基本单位'}记入；零成本固定为 0，不可修改`}
                  error={openingError || undefined}
                >
                  <input
                    className="glass-input"
                    inputMode="numeric"
                    value={openingQty}
                    disabled={saving || !openProductAvailable}
                    onChange={(e) => {
                      const parsed = normalizeQtyText(e.target.value);
                      if (!parsed) {
                        setOpeningInputInvalid(true);
                        setOpeningError(QTY_HINT_DECIMAL);
                        return;
                      }
                      setOpeningInputInvalid(parsed.tooLong);
                      setOpeningError(parsed.tooLong ? QTY_HINT_TOO_LONG : '');
                      setOpeningQty(parsed.text);
                    }}
                    placeholder="5"
                  />
                </Field>
                {openingQtyBase > 0 ? (
                  <p className="tiny-text" style={{ margin: 0 }}>
                    折算入库：{openingQtyBase} {open.unitBase}
                    {openingUnit === 'box' ? `（1 箱 = ${open.boxQty} ${open.unitBase}）` : ''}
                  </p>
                ) : null}
                <p className="tiny-text" style={{ margin: 0 }}>
                  上年结转库存按零成本录入，成本固定为 0，不可修改。
                </p>
                <div className="stack-sm">
                  <Btn block onClick={submitOpeningStock} disabled={saving || !openProductAvailable}>
                    {saving ? '保存中…' : '保存结转库存'}
                  </Btn>
                  <Btn block variant="secondary" onClick={backFromOpeningEntry} disabled={saving}>
                    返回更多操作
                  </Btn>
                </div>
              </div>
            ) : (
              <>
                <details className="stock-details">
                  <summary>查看批次</summary>
                  <div className="page-stack stock-details__body">
                    <h2 className="section-title">批次明细</h2>
                    <p className="tiny-text" style={{ margin: 0 }}>
                      成本按批次计，不含盘亏/退货调整
                      {adjustGap !== 0
                        ? `；其中调整 ${adjustGap > 0 ? `+${adjustGap}` : adjustGap} ${open.unitBase}（未分摊到批次）`
                        : ''}
                    </p>
                    {rows.length === 0 ? (
                      <Empty icon={<Boxes size={24} />} text="还没录进货" />
                    ) : (
                      <div className="stack-sm">
                        {rows.map(({ batch, remaining }) => {
                          const days = batch.expiryDate
                            ? Math.round(
                                (new Date(`${batch.expiryDate}T00:00:00`).getTime() -
                                  new Date(`${localDate()}T00:00:00`).getTime()) /
                                  MS_PER_DAY
                              )
                            : null;
                          return (
                            <div key={batch.id} className="mini-card">
                              <div className="row-between">
                                <div>
                                  <div className="cart-line__name">
                                    {batch.batchNo ? `批号 ${batch.batchNo}` : '（无批号）'}
                                  </div>
                                  {batch.origin === 'opening' ? (
                                    <div className="cart-line__meta">上年结转 · 零成本</div>
                                  ) : (
                                    <div className="cart-line__meta">
                                      到货 {batch.receivedAt} · 进价 ¥{fenToStr(batch.unitCostFen)}/{open.unitBase}
                                    </div>
                                  )}
                                  {batch.expiryDate ? (
                                    <div className="cart-line__meta">
                                      有效期至 {batch.expiryDate}
                                      {days !== null ? `（${days < 0 ? '已过期' : `剩 ${days} 天`}）` : ''}
                                      {days !== null && days <= warnDays ? (
                                        <span className="glass-badge glass-badge--error" style={{ marginLeft: 6 }}>
                                          临期
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>
                                <div
                                  style={{
                                    fontWeight: 'var(--yh-weight-semibold)',
                                    fontVariantNumeric: 'tabular-nums'
                                  }}
                                >
                                  剩 {qtyToStr(remaining, open.boxQty, open.unitBase)}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </details>

                <details className="stock-details">
                  <summary>更多操作</summary>
                  <div className="page-stack stock-details__body">
                    <section className="stock-operation-panel">
                      <h2 className="section-title">录入结转库存</h2>
                      <p className="tiny-text">只用于记入上年剩货，按零成本计算，不会计入今天进货。</p>
                      <Btn
                        block
                        variant="secondary"
                        onClick={openOpeningEntry}
                        disabled={saving || !openProductAvailable}
                      >
                        录入结转库存
                      </Btn>
                    </section>

                    <section className="stock-operation-panel">
                      <h2 className="section-title">按已知差额调整</h2>
                      <p className="tiny-text">只在你已知道少了或多了多少时使用；实物盘点请填上面的实际数量。</p>
                      <div className="page-stack">
                        <div className="glass-segmented glass-segmented--full" role="group" aria-label="调整方向">
                          <button
                            type="button"
                            className="glass-segmented__item"
                            aria-pressed={dir === 'loss'}
                            disabled={saving || !openProductAvailable}
                            onClick={() => setDir('loss')}
                          >
                            少了（盘亏 / 摔坏）
                          </button>
                          <button
                            type="button"
                            className="glass-segmented__item"
                            aria-pressed={dir === 'more'}
                            disabled={saving || !openProductAvailable}
                            onClick={() => setDir('more')}
                          >
                            多了（盘盈）
                          </button>
                        </div>
                        <Field
                          label={`调整数量（${open.unitBase}）`}
                          hint={adjustHint || '填正数就行，方向上面已经选了'}
                        >
                          <input
                            className="glass-input"
                            inputMode="numeric"
                            value={adjust}
                            disabled={saving || !openProductAvailable}
                            onChange={(e) => {
                              const parsed = normalizeQtyText(e.target.value);
                              if (!parsed) {
                                flashAdjustHint(QTY_HINT_DECIMAL);
                                return;
                              }
                              if (parsed.tooLong) flashAdjustHint(QTY_HINT_TOO_LONG);
                              else flashAdjustHint('');
                              setAdjust(parsed.text);
                            }}
                            placeholder="2"
                          />
                        </Field>
                        <Field label="原因（可空）">
                          <input
                            className="glass-input"
                            value={reason}
                            disabled={saving || !openProductAvailable}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="摔坏 / 数错"
                          />
                        </Field>
                        <Btn
                          block
                          variant="secondary"
                          onClick={submitAdjust}
                          disabled={saving || !openProductAvailable}
                        >
                          记一笔调整
                        </Btn>
                      </div>
                    </section>
                  </div>
                </details>
              </>
            )}
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
