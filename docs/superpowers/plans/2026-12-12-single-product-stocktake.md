# 单品直接盘点 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 库存点商品后直接填实际数量，软件计算差额，单次保存后继续盘下一个商品。

**Architecture:** 新增独立盘点命令，在一个 IndexedDB 事务中核对盘点基线、计算差额、追加既有 Adjustment 和 outbox；库存仍从流水推导。新表单承担实数输入与过期核对，现有批次和低频操作仅折叠，不重写进货、FIFO 或同步协议。

**Tech Stack:** React 18、TypeScript、Dexie 4、GlassKit 1.40、Vitest/fake-indexeddb、Python Playwright；不新增依赖。

**Spec:** [已批准设计](../specs/2026-12-12-single-product-stocktake-design.md)

## Global Constraints

- 「保留现有库存列表、搜索和缺货筛选，不改主导航及整体视觉风格。」
- 「不新增整仓盘点模式」，不直接设置库存，不新建零成本进货，不改变 FIFO 或历史毛利规则。
- 「输入默认留空」；两格都空不可保存；只填一格另一格按 0；明确输入 0 合法。
- 「正常流程一次保存，不再叠加一层常规确认弹窗」；一致不写零调整，也不声称保存了盘点记录。
- 「批次、成本和有效期明细默认折叠在『查看批次』中；必要临期/过期异常摘要仍可见。」
- 「结转库存及原有直接差额调整保留在默认收起的『更多操作』中」。
- 「两台设备之间尚未同步的变化无法由本机检测」；不承诺全局锁，离线仍可按本机已知账面盘点。
- 「本轮只交付本地候选，不 push、不 deploy、不执行生产 SQL、不写真实账本。」测试初始化 `localStorage['yh-sync-disabled']='1'`，拒绝访问真实云端。

## Review Focus

1. 粘贴 `-2`、`1e3`、`1.5`、超范围文本时，不能把旧合法值或被截短的值保存；Task 2 的严格输入测试和浏览器回归锁定。
2. 减少 1 件后增加 1 件、净库存不变但流水已变化，旧核对不能仍然有效；Task 1 的同净值不同流水测试锁定。
3. 恢复后商品、数量完全相同，旧盘点仍必须因代际变化而拒绝；Task 1 测代际，Task 2 测保留草稿并禁止原面板保存。
4. 盘点打开期间商品被删除、停用或换箱规，不能因弹层消失而丢草稿，也不能静默重解释旧输入；Task 1 和 Task 2 各测数据拒绝与界面行为。
5. 双击与两个标签页竞争、outbox 写失败，不能多记或半记；Task 1 测事务并发/回滚，Task 2 测 busy 与失败后重试。

---

## 文件边界与执行准备

计划编写基线：`main` / `f3fe2f8576e5d1ec4cdd804deffe057b8759127b`。实施分支 `single-product-stocktake` 从此提交创建；初始HEAD已核对一致，基线 `pnpm test`：45文件/822测试通过。

- Create `src/db/stocktake.ts`：只负责单品盘点快照、基线校验与原子保存。
- Modify `src/db/repo.ts`：仓库的 adjustment/opening/purchase 写入在同一事务内校验 active product；删除商品在事务内复核是否新增流水，并与这些库存写入共享产品表序列化。generic stock commands 也统一拒绝 absent/archived 产品；不加云 schema。销售合同不扩展。
- Create `tests/stocktake.test.ts`、`tests/stock-write-availability.test.ts`：fake-indexeddb 原子提交、精度边界及删除/进货/结转/调整写入事务排序测试。
- Create `src/ui/stocktakeInput.ts`、`tests/stocktake-input.test.ts`：盘点专用严格整数解析与箱散换算，不改其他流程的旧归一化规则。
- Create `src/ui/StocktakeForm.tsx`：实数表单、基线变化提示、重新核对与错误展示。
- Modify `src/ui/pages/StockPage.tsx`：接表单、统一 busy 门、折叠原有详情/低频操作及显示效期摘要。
- Modify `src/styles.css`：仅增盘点局部布局，复用已有令牌、Field、Btn、Sheet。
- Create `scripts/e2e-stocktake.py`：隔离浏览器上下文的交互与落库验收。
- Create `scripts/test_e2e_opening_stock_guard.py`：以标准库单测锁定本机 URL 和 request allowlist。
- Modify `scripts/e2e-ui-edge.py`、`scripts/e2e-opening-stock.py`：只适配原操作进入折叠区的导航，保留全部原断言；结转 E2E 增 loopback 与外网拦截护栏。
- Modify `.github/actions/e2e/action.yml`：追加阻塞 guard + 盘点 E2E，不弱化旧门禁。
- Modify `docs/02-使用说明.md`：只更新盘点操作及与进货/结转的区别。
- Modify 本计划、设计状态及 `docs/代码异味基线-20261110.md`：集成者记录本轮实际证据和局部结构变化，不重开历史已消除项。

执行前通过 using-git-worktrees 技能创建隔离 worktree；原工作区有大量历史未跟踪截图/探针，不复制、不清理、不提交。只将本设计和计划带入工作树，使用明确文件清单提交，禁止 `git add .`。先读 AGENTS 和异味基线的「已消除」「已关闭」，不顺手重构全局模块。文档及任务提交均仅限本地。

## Task 1: 事务内核对的盘点命令

**Files:** Create `src/db/stocktake.ts`, `tests/stocktake.test.ts`。只调用既有 `repo.writeWithOutbox`、`calc.inventoryMap`、`canonicalJson` 与 syncControl，不修改它们的合同。

**Interfaces:**

- `StocktakeSnapshot = { productId: string; qtyBase: number; boxQty: number; unitBase: string; fingerprint: string; dataGeneration: number }`
- `readStocktakeSnapshot(productId: string): Promise<StocktakeSnapshot>`：同一只读事务读取商品和相关流水及数据代际，商品不存在/停用时拒绝；商品箱规须为非负安全整数，基本单位须为非空字符串，否则拒绝而非按无箱规继续。
- `saveStocktake(input: { expected: StocktakeSnapshot; actualQtyBase: number }, deviceId: string): Promise<StocktakeResult>`
- `StocktakeResult = { status: 'unchanged'; qtyBase: number } | { status: 'saved'; qtyBase: number; adjustment: Adjustment }`
- `StocktakeError` 带 `code: 'STOCK_CHANGED' | 'PRODUCT_UNAVAILABLE' | 'INVALID_QTY'`；代际/维护错误沿用 syncControl 原错误码，不吞掉原因。

- [x] **Step 1: 写数据命令失败测试。** 用 `beforeEach(resetDb)` 和既有 makeProduct/makeBatch/makeOrder/makeLine/makeAdjustment，不 mock 核心计算。断言矩阵：

  | 测试名                                                                   | 输入/动作                                                           | 必须断言                                                          |
  | ------------------------------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
  | `saves shortage as one loss and one outbox row`                          | 商品箱规10，批次24；实数23                                          | 调整 `qtyBase=-1,type='loss'`，库存23，恰好一行 `adjustment:<id>` |
  | `saves surplus and explicit zero`                                        | 分别 24→27、24→0                                                    | 差额+3/-24，类型 correction/loss，原批次不改                      |
  | `negative book stock can be counted`                                     | 账面-3→实数0                                                        | +3 correction，库存0                                              |
  | `matching count writes nothing`                                          | 24→24                                                               | unchanged，调整/outbox 都不增                                     |
  | `rejects stale stock inputs`                                             | 快照后新增进货/销售/调整，或删除批次/作废/恢复订单                  | STOCK_CHANGED；业务表/outbox 无额外写入                           |
  | `detects equal-net different movements`                                  | 快照后新增-1/+1两条调整                                             | 净值仍24但拒绝旧快照                                              |
  | `ignores unrelated product movement`                                     | 只改变p2                                                            | p1旧快照仍可用                                                    |
  | `rejects missing archived or repacked product`                           | 删除/停用/改 boxQty 或 unitBase                                     | unavailable或changed；不写调整                                    |
  | `rejects unsafe quantities`                                              | NaN、Infinity、-1、1.5、MAX_SAFE_INTEGER+1；不安全差额/已有贡献数量 | INVALID_QTY，不写库                                               |
  | `rejects physical count that overflows projected contribution magnitude` | 已抵消的正/负流水保持合法净数，盘点后加入MAX_SAFE实物数             | INVALID_QTY；调整/outbox均不落，库存仍保持原净数                  |
  | `fences identical data restored in new generation`                       | 快照后 runMaintenance 空操作，数据不变                              | SYNC_GENERATION_MISMATCH；普通 pause 不阻止新盘点                 |
  | `serializes competing saves and rolls back queue failure`                | 同 expected 并发两次；另一次 spy outbox.bulkPut 抛错                | 前者最多1调整/1队列，后者两者均回滚                               |

- [x] **Step 2: 运行 RED。** `pnpm exec vitest run tests/stocktake.test.ts`，确认因新命令缺失失败，而非环境/夹具错误。
- [x] **Step 3: 实现快照与保存。** 查询相关 `batches/lines/adjustments` 的 productId 索引，只 bulkGet 相关订单。对相关行按 id 稳定排序，用 canonicalJson 生成内容指纹（商品身份/箱规/基本单位/停用状态、批次 id/数量、明细 id/orderId/数量、对应订单 id/voided、调整 id/数量）；不同流水即使净值相同也要不同指纹，不用 updatedAt 单独代表版本。验证每个数量为安全整数，并以 BigInt 检查贡献绝对值总和和差额的安全边界，再复用 inventoryMap 计算，避免浮点溢出后抵消成貌似安全的数。

  保存调用 writeWithOutbox，业务表为 products/batches/orders/lines/adjustments，额外 outbox/syncMeta 由既有 helper 纳入。传入 expected.dataGeneration，事务内重读上述快照并逐项比较；不可在提交时重新捕获代际替换旧基线。拒绝陈旧/不可用商品后再算差额；非0才 put Adjustment（负值loss、正值correction，reason含“盘点”及账面/实数）并在同事务登记一条 outbox item；一致时 items 留空。记录 id/时间用既有 uuid/nowIso。不要调用现有无条件 createAdjustment 来代替核对，不新增持久化表或协议字段。

- [x] **Step 4: 补提交瞬间竞态并运行 GREEN。** 参照 data-recovery.test.ts gate 在实际 rw 事务开始前暂停，分别先提交另一连接的销售或维护代际，再放行；断言拒绝旧盘点且两表不增。运行 `pnpm exec vitest run tests/stocktake.test.ts tests/repo.test.ts tests/data-recovery.test.ts`，全部通过。
- [x] **Step 5: 本地提交。** `git add src/db/stocktake.ts tests/stocktake.test.ts`；`git commit -m "feat: add transaction-fenced single-product stocktake"`。

## Task 2: 实数输入为主、低频内容折叠

**Files:** Create `src/ui/stocktakeInput.ts`, `tests/stocktake-input.test.ts`, `src/ui/StocktakeForm.tsx`, `scripts/e2e-stocktake.py`；Modify `src/ui/pages/StockPage.tsx`, `src/styles.css`。

**Interfaces:**

- Consumes Task 1 快照/保存接口。
- `parseStocktakeCount(boxText: string, looseText: string, boxQty: number): { status: 'empty' } | { status: 'invalid'; message: string } | { status: 'valid'; qtyBase: number }`。箱规>1才采用箱输入，否则仅散件。
- `StocktakeForm({ productId, deviceId, busy, runMutation, onSaved, onDone }: { productId: string; deviceId: string; busy: boolean; runMutation: (task: () => Promise<void>) => Promise<boolean>; onSaved: () => void; onDone: Done }): JSX.Element`。onSaved仅在成功/一致且 runMutation 已释放父页 busy 门之后调用，避免 closeAdjustment 被自己的 submitting 守卫挡住；忙碌时被拒绝的第二次调用不能触发成功回调。
- 父页 runMutation 进入时同步检查/置 submitting.current，退出 finally 释放并更新 saving；新盘点与旧差额/结转共用同一 busy 门，不能只靠下一帧 disabled 防双击。

- [x] **Step 1: 写输入失败测试并运行 RED。** `tests/stocktake-input.test.ts` 表驱动断言：`('2','3',10)→23`，`('','0',10)→0`，`('1','',10)→10`，`('','',10)→empty`，`('','５',0)→5`；散件超过箱规仍按总件数相加，不静默进位改写原输入。`-2/1.5/1e3/12abc/1,000/10000000000000000` 均 invalid，`(String(MAX_SAFE_INTEGER),'1',10)` invalid。`pnpm exec vitest run tests/stocktake-input.test.ts` 必须因功能缺失失败。
- [x] **Step 2: 实现严格解析。** 保留原始文本供表单展示；仅 trim 首尾空白、转换全角数字后匹配纯数字，不过滤负号/字母，不截到4位；检查每格及乘加安全整数。两个空才 empty，单格空按0。错误一直阻止保存，直到用户真正改成合法输入，不依赖会消失的 Toast。
- [x] **Step 3: 先写浏览器失败用例并运行 RED。** 新脚本只接受 loopback URL，fresh context + 启动前禁同步 + abort 非本地请求，复用现有 E2E 的网络护栏/原生IDB读取思路，不读真实浏览器 profile。用UI建商品/进货，断言新入口、两格默认空、24→23提示“比账面少 1 挂”、保存回列表且只新增一调整/一outbox；旧界面应因找不到实数控件失败。输出独立 tempdir 的 JSON 和截图。
- [x] **Step 4: 实现界面与基线变化处理。** UI编辑前读取 impeccable craft-floor，并加载 mobile-native 指导；保持现有风格及 Sheet 默认 panel 焦点，打开不自动拉键盘。表单用 Field 提供可访问名“整箱（箱）”“散件（挂）”（无箱规用“实际数量（个）”），旁显示箱规和账面数量，主按钮“保存盘点”；合法输入后 role=status 显示差异/一致。短提示“新买的货请记进货”。保存中锁输入、关闭和其他写入口；失败在面板内显示且保留文本。

  用 useLiveQuery 调 readStocktakeSnapshot，并把异常转为可展示状态，不能让读错抛至 ErrorBoundary 丢草稿；首次基线、已填文本与最新快照分开。最新指纹不同即显示“账面库存已变化，请重新核对”，主保存禁用；“重新核对”显式接受最新基线，保留输入再显示新差异，不自动保存。箱规/单位变化同时明确显示旧→新规格，要求核对原输入；恢复代际变化或商品不可用时禁止在本面板重新接受，提示关闭后重开/到商品管理核对，原输入保留至关闭。提交事务仍是最终保护，不能只靠liveQuery。

  外层弹层身份由 openId 及打开时的商品快照保留，不因 products.find 返回 undefined 自动卸载。将旧批次原内容包进默认关闭的原生 details“查看批次”，旧结转与差额内容包进 details“更多操作”；打开结转子流程及返回不丢实数草稿，完成结转后旧基线按变化处理。必要效期摘要放折叠外，基于有剩余批次与 warnDays，过期/临期配文字而非只变色。列表/搜索/缺货筛选不搬家。

- [x] **Step 5: 补齐界面验收并运行 GREEN。** 脚本分别覆盖0/一致无写、无箱规、非法输入后不能保存旧值、关闭A再开B不串草稿、存储失败后保留并重试、同task双击、busy时Esc/遮罩/返回不关闭，以及填写后另一个同源页面通过正常销售/商品编辑产生库存/箱规变化。用隔离测试上下文的维护状态变化覆盖恢复代际；商品删除/停用时保留面板与文本、保存禁用。显式重新核对只更新基线不写库。两份页面共用本地IndexedDB是本机多标签验证，不冒充两设备同步。

  `pnpm exec vitest run tests/stocktake-input.test.ts tests/stocktake.test.ts` 全过；在实施工作树已有/托管loopback dev运行 `python scripts/e2e-stocktake.py --base http://127.0.0.1:4182/`，脚本退出0。未启动时用托管后台作业 `pnpm exec vite --host 127.0.0.1 --port 4182 --strictPort` 并记录job id/停止方法，不占他人端口。直接检查390×844和320宽、深浅色、键盘与焦点/44px触控；保存后搜索词、缺货筛选和列表位置保持。截图必须实际打开查看，修完一轮再复看。

- [x] **Step 6: 本地提交本任务明确文件清单。** `git commit -m "feat: simplify stocktake with direct physical counts"`，不加入tempdir或其他会话产物。

## Task 3: 保留旧功能回归，集成与本地交付

**Files:** Create `scripts/test_e2e_opening_stock_guard.py`; Modify `scripts/e2e-ui-edge.py`, `scripts/e2e-opening-stock.py`, `.github/actions/e2e/action.yml`, `docs/02-使用说明.md`、异味基线、本计划及设计状态。

**Interfaces:** Consumes Task 2 的“查看批次”“更多操作”和盘点入口；两份旧回归仍走原损耗/结转功能，不替换成新盘点来制造通过。

- [x] **Step 1: 建立结转 URL guard 与库存写入可用性测试并运行 RED。** 额外写入 `tests/stock-write-availability.test.ts`：删除/停用后 purchase/opening/adjustment 均原子拒绝；gate 真实 Dexie transactions，覆盖 delete-first 拒绝后续库存写、库存写-first 将 product 改停用。已验证原实现会在 delete-first 后仍创建 orphan 库存行、库存写-first 删除竞态也会物理删除，RED 均复现。销售写入原本与删除共享 `lines` 事务锁，本轮不新增销售校验合同。 Create `scripts/test_e2e_opening_stock_guard.py` with cases for loopback IPv4/IPv6/localhost accept, public IP/host, userinfo and non-http scheme rejection, plus external request URL denial. Run `python scripts/test_e2e_opening_stock_guard.py`; expected failure is missing guard functions, not Playwright. 同时已先跑 `python scripts/e2e-ui-edge.py --base http://127.0.0.1:4182/` 和 `python scripts/e2e-opening-stock.py --base http://127.0.0.1:4182/` 记录折叠前置造成的 5/12 与批次标题失败；这些已留在本地执行记录，不修改既有功能断言掩盖。
- [x] **Step 2: 实现安全护栏并适配导航，保留原断言。** 在 `e2e-opening-stock.py` 实现 loopback base guard 与非本地 request abort，再运行 guard unittest GREEN。ui-edge 的 fill/draft/helper及直接输入位置先展开“更多操作”；结转脚本先展开“更多操作”，查看批次时展开“查看批次”，从结转返回仍验证账面实数、固定零成本标签、重复提交及与今日进货隔离。进入结转子流程时盘点表单收起、已填实际数保留且不保存；返回再显示。原草稿隔离、busy、计时器清理、失败重试与历史按钮结构断言全部保留。
- [x] **Step 3: 加 CI 和使用说明。** action在既有结转测试后追加阻塞 `python scripts/test_e2e_opening_stock_guard.py` 与 `python scripts/e2e-stocktake.py --base http://127.0.0.1:4173/`，不新开服务器或加continue-on-error。使用说明明确“库存→商品→填实际数量→保存”、0与空白区别、同数不留盘点记录、重新核对、损耗/结转折叠位置、新货走进货、先暂停两台销售该货并同步后盘点更稳。不要顺手修其他旧文档问题。
- [x] **Step 4: 全面本地验证。** 运行 `pnpm test`、`pnpm lint`、`pnpm build`，记录真实文件/用例数与 warning/exit code；新构建 preview 仅监听127.0.0.1并使用严格端口（CI固定4173）。在新构建上运行 guard unit、stocktake、ui-edge、opening-stock、smoke；sheet-keyboard 按 `SHEET_BASE` 重跑，确认details可键盘展开且焦点陷阱/返回行为未破坏。只跑mock同步，不设置真实SYNC_URL/SYNC_KEY/SYNC_LEDGER。按运维手册§12执行其他适用门禁，环境缺失如实记未验证。检查diff：不动数据模型/schema/真实云端；读写基线都含代际；同数无队列；旧功能未删；不全量格式化。

- [x] **Step 5: 记录证据并本地提交Task 3。** 计划记录命令、退出码、截图路径、遗留边界和起停job；设计标记“本地候选完成，未发布”。集成者在异味基线仅补本轮新增模块/局部移动记录，不修改历史计数。通过明确文件清单提交 `git commit -m "test: gate stocktake flow and preserve legacy stock operations"`。Task 3完成后生成whole-branch review package，再独立审查全部已提交分支；若有Critical/Important，按TDD修复、重跑全量门禁并追加修复提交。

## 自查与交付边界

覆盖映射：交互及折叠/效期→Task 2；数量及安全整数→Tasks 1–2；原子性/陈旧快照/恢复/并发→Task 1；旧能力/CI/说明/本地证据→Task 3。三任务串行依赖，不允许并行改 StockPage 或共享CSS。

计划自查：五项Review Focus均已对应到测试或 E2E；新接口无schema迁移。独立审查发现的数值溢出、失效商品入口及删除/库存写入竞争均按失败回归修复；最终复审已通过，本地候选未合并。已用隔离worktree实现本地候选，具体通过/未验证结果记于 `.superpowers/sdd/2026-12-12-single-product-stocktake/progress.md`。首次安全整数及满箱散件解析是实施者的技术决定，不代表扩大商品管理需求。目标手机/iOS键盘、生产云和双设备未同步并发仍未验收。

用户已在后续明确授权提交并部署静态前端；该授权不包含生产 SQL、切换账本或真实账本写入。目标手机/iOS键盘、实际两设备同步及未同步同商品同时销售/盘点仍须另行验收；浏览器多页与fake-indexeddb不能证明这些外部边界。
