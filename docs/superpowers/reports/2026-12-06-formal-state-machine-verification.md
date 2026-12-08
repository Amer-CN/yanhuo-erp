# 隐式状态机与 TLA+ 有限穷举验证报告

本报告是 `opening-stock-carryover` 隔离分支的 2026-12-06 历史审计快照，审计起点 `c90348b`，当时的最终文档/注释提交 `3e0b19d`。它不包含 2026-12-08 `state-machine-followup` 的十二候选处置。请将当前候选分类、后续缺陷、最终门禁与外部验收边界以[2026-12-08 follow-up 总报告](2026-12-08-state-machine-followup.md)为准；本页原有 35/636、48/48 数字仍只描述本历史截点。

**当时的最终状态：本地有限范围审计、已复现缺陷修复与整分支终审完成并获批准。** Task4e提交 `d6a1bb9` 修复宽范围审查发现的合法备份并集合并后摘要溢出，两处派生路径都在同一事务内拒绝不安全合计并保留原账本。最新源码门禁是35文件/636项测试、0失败/0skip，TypeScript/Vite/PWA build通过；最终TLC矩阵48/48接受、所有模型/config/runner/manifest输入SHA在运行前后相同。此前633项通过和首轮43/47失效矩阵作为历史保留，不作最终凭证。

## 方法和可证明范围

使用 Leslie Lamport 提出的 TLA+（Temporal Logic of Actions）描述状态、守卫、动作和事务原子边界；Lamport 获得了 2013 年图灵奖。TLC 对每份配置的有限域探索全部可达状态。模型的基本形式为：

```tla
Spec == Init /\ [][Next]_vars
Next == Read \/ AtomicCommit \/ Reject \/ Retry \/ ...
Safety == 已提交结果满足业务约束
```

Java 21 与 TLC 2.19 是外部本地验证工具，不是产品依赖。使用的 `tla2tools.jar` SHA-256 为 `936A262061C914694DFD669A543BE24573C45D5AA0FF20A8B96B23D01E050E88`。

模型没有自动读取或证明全部 TypeScript、React、IndexedDB、HTTP 和 PostgreSQL。每个实际源码缺陷都需要真实仓储/同步调用、故障注入或隔离浏览器回归。模型反例分为旧实现中可达的缺陷、故意去掉保护的 mutant、以及错误拆分真实事务的抽象反例；最后一种不算源码漏洞。

安全性和活性分开：没有公平性假设就不承诺异步工作最终完成。状态数是搜索规模，不是源码覆盖率。所有固定配置要求正常成功、拒绝、故障/重试动作实际可达，不能通过禁用前序动作或把不变量写成 `... \/ Fixed` 得到空过。

## 全项目状态机清单

初始盘点包含 17 个仓储/业务/UI 分组、15 个同步/恢复分组，补充 21 个启动和界面分组，共 53 个相互重叠的语义分组。源码基线的 51 个 TS/TSX 文件全部登记；新增纯备份验证模块后为 52 个。文件登记不等于每个调度交错都已证明。

完整清单与转移点：

- [仓储、会话、FIFO 与开单状态机](../../../.superpowers/formal/state-machines-repo.md)：状态域、动作、守卫、读写表、139 个初始转移位置。
- [同步、租约、恢复和重连状态机](../../../.superpowers/formal/state-machines-sync.md)：持久/内存状态、事务边界、131 个初始变更位置。
- [全部源码覆盖与补充 X01–X21](../../../.superpowers/formal/source-coverage-extension.md)：35 文件直接补查、16 文件继承已有调查、0 文件未登记。
- [最终候选分类与模型映射](../../../.superpowers/formal/final-candidate-classification.md)：逐项处理 repo/G1–G24、sync/G1–G41、B1/B2/C1–C6，明确已修复、业务策略、源码排除与未验证边界。
- [追踪表](../../../.superpowers/formal/traceability.md)：源码状态机、模型/性质、真实测试、修复提交与独立审查的对应关系；初始调查的行号以当前函数定位为准。

## 真实缺陷及修复

| 边界 | 已确认的问题及结果 | 主要提交 / 证据 |
|---|---|---|
| 场次创建、结账、补记、编辑、删除 | 并发创建重复 open 场次；事务前 status 判断失效；结账/补记/撤销丢失并发更新。相关守卫和计算移入包含场次/账本/outbox 的同一事务。 | `77cea3f`, `00f1f0b`, `5206879`；[真实交错回归](../../../tests/repo-concurrency.test.ts)、[仓储回归](../../../tests/repo.test.ts)。 |
| 批次删除 | 删除前库存检查与销售提交分离，可能删除已消费批次。现在在重叠事务内重读批次/销售并检查 FIFO。 | `77cea3f`；[批次并发测试](../../../tests/repo-concurrency.test.ts)、[BatchDelete 模型](../../../formal/tla/BatchDelete.tla)。 |
| 全局 FIFO 与场次快照 | 早期订单/批次变化会影响其他已结账场次；旧摘要写回还能复活重开场次。重算使用事务内当前账本并只写仍 closed 的场次。 | `5206879`；[独立 46,656 组合 oracle](../../../tests/fifo-exhaustive.test.ts)。 |
| 作废/恢复与备份追加 | 作废时整行 stale put 会覆盖并发编辑；追加子行可能破坏现有父单 manifest/总额。现在只在事务内变更标志，且原子拒绝不兼容追加集合。 | `1ce2165`；[merge 回归](../../../tests/merge.test.ts)。 |
| 远端清空与 outbox | 先写 clear mirror 再删旧队列，删除失败后可把旧数据推回。现在 `< clearedAt` 删除与 durable clear replay obligation 原子提交，之后发布可恢复的 localStorage 镜像。相同毫秒/之后入队严格保留。 | `8dcd61c`, `02f91db`, `f2a7110`；[入站故障回归](../../../tests/sync-inbound.test.ts)。 |
| 清空续扫与提示 | clear replay 达到页上限、重启或三处 storage 部分写失败会丢 suppress-removal 来源。现在扫描完成前保留同 scope/epoch 清空义务，跨轮继续。 | `f2a7110`；10001 行墓碑/restart、失败重试和新 marker 回归。 |
| 拉取页尾 | overlap 的页尾可能小于单调水位；用水位翻页会跳过页内范围，达到配额后重复重扫。现在请求页尾独立于持久水位，并持久保存未完成扫描的实际 `(ts,id)`，完成后下个周期恢复 overlap。 | `8dcd61c`, `f2a7110`；[分页 URL 真过滤回归](../../../tests/sync-cursor.test.ts)。 |
| 订单/明细聚合 | 冲突采纳只写 header；待决 local-wins 不回推；queued parent 下 graft/删除；同页 header 的快速通道跳过 manifest；缺明细却报告完整同步。现在安全拒绝/保留证据、事务内 enqueue 后清待决、检查本页有效 header，并显式报告未完成。 | `c430536`, `c347825`；[parent/page 回归](../../../tests/sync-parent-pages.test.ts)、[ParentLine](../../../formal/tla/ParentLine.tla)。 |
| 升级前快照 | Dexie v7 是 native IDB70，直接比较 native70 与逻辑 schema8 导致跳过升级前快照。现在先转换单位；结果和快照元数据仍保留 native70。 | `0b6afbf`；[真实 Chromium 原生旧库探测](../../../.superpowers/formal/boot-maintenance-verification.md)、[备份测试](../../../tests/backup.test.ts)。 |
| maintenance 初始化 | seed 没检查维护状态，可在真实维护租约内写 8 个示例商品/outbox。现在事务前和事务内都用 canonical writable guard。 | `2f6f933`, `6f2c102`；[seed 实际维护与回滚测试](../../../tests/seed.test.ts)。 |
| 非法备份与恢复 | raw JSON `1e999`、错误集合或未知会话状态、closed 无有效时间能进入导入/恢复；session-only winner 可写入与账本不同的 summary。现在统一提交前全份校验，保留原账本；session-only summary 按并集重算并保留未知扩展字段/no-op。 | `4f5985a`, `3980c0c`；[验证](../../../tests/backup-validation.test.ts)、[恢复](../../../tests/data-recovery.test.ts)、[合并](../../../tests/merge.test.ts)。 |
| 数值与算术 | public writer 允许 NaN/Infinity/unsafe 字段或乘加溢出；安全输出仍可能藏着中间加权均价误差。写入边界检查数值，合法整数批次采用 BigInt 精确加权平均。 | `e34866d`, `c3709ab`；[数值 API 测试](../../../tests/repo-numeric.test.ts)、[calc 测试](../../../tests/calc.test.ts)。 |
| 合法备份并集的派生数值 | 两份合法离线补记分支各自均安全，但导入后的场次总收入可越过安全整数并提交，导出后又无法解析。现两处summary派生结果写前检查所有14数值字段，失败回滚全部合并且保留扩展元数据。 | `d6a1bb9`；[真实三项RED/GREEN与独立批准](../../../.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4e-review.md)、[merge回归](../../../tests/merge.test.ts)。 |
| 重新连接 | 旧 generation baseline 拒绝发生在暂停处理之外，反复卡住；同 scope 确认后扫描义务可残留。现在持久诊断暂停→新预览与选择；保留已冻结操作证据，原子清除同 scope 旧扫描义务。 | `b7145d2`, `c3cb98c`；[reconcile](../../../tests/sync-reconcile.test.ts)、[reconnect](../../../tests/sync-reconnect.test.ts)。 |
| 本机 UI 与重入 | 本机“上一场”可选中另一手机场次；同一回调的两次保存可生成两单/两批。增加设备筛选和同步 ref admission fence，保持原 busy 指示。 | `734578a`；[实际浏览器脚本](../../../scripts/e2e-state-machine-draft.py)。 |
| 旧 UI 异步完成 | 保存 A 延迟→离开→新 B 草稿落盘→A 成功时清掉 B，并可关闭 B。现在每个已挂载草稿拥有 opaque token；旧 completion 不再清新草稿或发 UI 回调，A 的合法账本写入仍保留。 | `734578a`；[保留的真实 RED](../../../.superpowers/formal/task5a-late-submit-red.log)、[runtime 报告](../../../.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5a-runtime-report.md)。 |

用户明确决定：备份包含未知 `Session.status`，或 closed 会话缺失/无效 `closedAt`，整份导入/恢复拒绝，保留本机账本；合法 v1 省略 sessions 仍兼容。没有猜测时间/状态，也没有静默丢行。追加合并不覆盖已有流水 ID 的策略、补记 lifetime 计数、合法负库存/有符号调整、gift-off 恢复标价和 new 草稿跟随当前场次的原有语义均保留。

## 模型矩阵与门禁

完整可重跑清单位于 [matrix.json](../../../formal/tla/matrix.json)，执行入口 [run-matrix.ps1](../../../formal/tla/run-matrix.ps1)，单配置执行器 [run.ps1](../../../formal/tla/run.ps1)。登记所有顶层配置，拒绝空清单、重复或漏登记、没有动作覆盖要求的 exhaustive 配置，以及把 coverage-only 配置改称 safety。

最终 [48项逐配置结果与原始日志索引](../../../.superpowers/formal/tlc-matrix-results.md) 已生成；[机器可读汇总](../../../formal/tla/results/final-audit-20261207-2200-frozen48-v2/matrix-summary.json)记录 `acceptedCount=48`、`caseCount=48`、`unchangedInputs=true`。25份固定安全配置+3份coverage-only完成有动作覆盖的穷举，20份预期反例均为完整命名不变量轨迹/raw exit12（11旧源码反例、8保护去除mutant、1被源码事务排除的抽象mutant）。15个模块覆盖关键提交边界。每行列出生成/不同状态数、退出码、分类、覆盖动作和raw log；不把不同配置的状态加成一个全系统证明。

最终v2输入模型/config/单配置runner/矩阵runner/manifest的SHA-256在运行前后相同，矩阵自身SHA=`17FDB6C816F472F9D915C9DB6250D1013444683343A0CC2D990822928AC3B25D`，对应工具提交 `bf2229d`。起跑源码head为 `3e0b19d`，模型提交 `9be8051`，最终运行时修复 `d6a1bb9`。第一次47配置运行因覆盖动作别名和运行中模型变更失败；第一次48配置结果未包含编排runner自身哈希，因此不作最后门禁。保留这些历史记录后，再从头执行v2全部48配置并通过。

先前不合格模型和失败记录保留，但不算通过凭证：固定模型曾禁用读动作、固定性质含配置 shortcut、错误计数器从不更新、重复失败/重试路径不可达、错误拆分原子事务、关闭 deadlock、运行中修改文件。最终结果必须来自审查后的冻结文件。

runner 自检实测 16/16；matrix 预检自检 6/6。新 guard 保留实际 RED：关闭 deadlock 后未完成状态机曾被报 exhaustive-success，现启动 Java 前即拒绝。见 [门禁复盘与边界](../../../.superpowers/formal/gate-retro.md)。这条语法卫生检查不能识别一切恒假别名或证明模型保真，仍须动作覆盖和独立审查。

## 实测与独立审查

- 最新源码集成（Task4e修复后）：35个测试文件 / **636项**，0失败、0skip；`pnpm build` 的TypeScript、Vite和PWA生成通过。原始 [tests-post4e.log](../../../.superpowers/formal/final-verification/tests-post4e.log)、[build-post4e.log](../../../.superpowers/formal/final-verification/build-post4e.log)。此前633项日志是旧检查点，未覆盖终审补出的三项merge回归。
- 两条故意注入的 best-effort summary 写失败警告符合既定策略，不将已提交主操作伪报失败；既有备份模块动态/静态 import 分块警告仍存在。
- 原生浏览器只用临时独立 context、loopback、本机 fixture，并在 bootstrap 前关闭同步和阻断外部请求。UI 浏览器验证保留 A 已提交、B 草稿/编辑器存活；seed/旧 schema 探测确认实际 native version 与维护状态。
- 逐任务审查与修复复审已保留于 [任务记录目录](../../../.superpowers/sdd/2026-12-07-formal-state-machine-audit/)。[最终整分支审查](../../../.superpowers/sdd/2026-12-07-formal-state-machine-audit/final-branch-review.md)已批准本地有限候选，Important I1已由Task4e修复并独立复核，未留下范围内未处理Critical/Important/Minor发现。不能借用早期398、466、536、633项检查点代替当前636项与冻结48配置结果。

## 仍有边界和未验证项

1. **有限模型并非无限系统证明。** 订单/明细模型仅一父单两子 ID；FIFO 模型两个订单/两个批次/数量0..2；租约、故障和 generation 都有限。源代码实际多连接、浏览器事件调度、远端 PostgREST/RLS/RPC 和两台真机验收未执行。
2. **部分 UI 只盘点未建模。** Service Worker 更新/接管、Sheet/history/focus、toast callback、实体 iOS pointer/blur、ProductForm pending dismiss、设置读取失败与空列表等有显式分类；没有把“尚未复现”写成“已证明安全”。
3. **主操作与摘要的 best-effort 策略保留。** 已提交批次/订单的二次摘要修复失败不回滚主写，没有承诺 durable eventual repair；崩溃后摘要可能需重算。
4. **源数据与范围极值。** BigInt 平均仅保证合法非负安全整数批次；负值/小数/非有限等异常旧来源沿用不抛异常 fallback。不持久化的无限次有符号调整累加仍可能越过安全整数。没有新增任意业务上限或改写渲染为抛异常。
5. **待决完整性优先。** 永久缺父/不匹配 manifest 可能保持待决并给出诊断，10000 上限 fail-closed；不承诺无条件进度。旧 header 没有 lineIds，无法证明缺了哪个身份。无公平交付保证就不能承诺最终收敛。
6. **草稿范围。** 同一仍挂载编辑器保存期间继续输入、成功后清本实例草稿的既有行为保留；不是 revision-CAS no-loss 定理。直接 `setDraft` 后在 persistence effect 前同步卸载的最新输入保留未单独证明。opaque owner 仅同 JS realm，未构造跨标签草稿锁协议。
7. **兼容 API。** `undoPatchedRecord` 使用实际 patch UI 刚创建 ID 的调用能力，没有在旧数据里发明 durable patch bit；任意不受信的直接 API 调用授权不在保证内。Test-only 原始 helper 不能当生产恢复路径。
8. **证据不完整处。** 一些早期 RED 只在工具输出/报告中描述，未留独立 raw 文件；最终 GREEN 与模型反例不能补造过去的 RED。后续关键 late-submit、same-page、numeric 中间溢出等已留可复查 RED。

这些边界在候选分类和各模型报告中逐项解释。最终交付只对本地候选、已枚举状态机与已运行有限配置负责，不声明“修复了所有可能存在的漏洞”或“数学证明整个项目没有漏洞”。
