# 形式化审计最终追踪表

继承总审计源码起点 `c90348b`、设计/计划批准提交 `737c37a`；后续候选在 `opening-stock-carryover` 基线 `a2a38c4` 上隔离于 `state-machine-followup`。本轮未授权、未执行生产账本、生产 SQL、push/deploy。75 条当前 disposition 与历史假设之间的差异唯一记录在 [final-candidate-classification.md](final-candidate-classification.md)；不把初始“可疑”当作已确认缺陷。最终命令、退出码和输入哈希见[follow-up delivery report](../../docs/superpowers/reports/2026-12-08-state-machine-followup.md)。

## 证据与范围

- [初始仓储/UI 盘点](state-machines-repo.md)：repoSM1–17，139 个初始转移位置；[同步盘点](state-machines-sync.md)：syncSM1–15，131 个初始变更位置。
- [源码补充覆盖](source-coverage-extension.md)：初始51个 TS/TSX 文件，35直接读/16继承调查，补充X01–X21；当前新增 backupValidation 后52文件。53个分组相互重叠，不是53个已证明独立状态机。
- `confirmed-fixed` 需真实源码可达性/RED-GREEN、具体修复和审查；`source-refuted` 只排除指定错误轨迹；`accepted-policy` 有明确源码/业务证据；`unverified-*` 是具名边界，不是已证明安全。
- [统一矩阵](../../formal/tla/matrix.json) 对每份配置区分 safety、coverage-only、source-counterexample、model-mutant、rejected-abstraction-mutant；固定模型要求非零真实动作覆盖。
- 早期固定草模禁用读动作、`... \/ Fixed`、不更新错误标记、关闭 deadlock、不可达 failure/retry 和运行中修改等结果均不作最终证明。原始失败保留以供检查；最终以冻结矩阵/原始退出码/输入SHA为准。

## 源码 → 模型 → 性质 → 回归 → 提交/审查

| 模型 / 边界 | 实际状态/动作与性质 | 源码回归 / 实现与独立审查 |
|---|---|---|
| SessionClose | open订单提交与close冲突；close内读取当前ledger，closed快照包含已提交订单；补记是单序列抽象 | [repo并发](../../tests/repo-concurrency.test.ts)、[repo](../../tests/repo.test.ts)；`77cea3f/00f1f0b`；Task2a Approved。 |
| SessionClosePatchConcurrency | 两个补记参与者的read/commit窗口与原子替代；counter/summary不丢并发patch | [repo并发](../../tests/repo-concurrency.test.ts)；`77cea3f/00f1f0b`，TLC fixed原子提交与实际重叠sessions事务相连。 |
| BatchDelete | 销售、读剩余量、删除提交；不可删除已被消费批次，fixed原子重读+删除 | [repo并发](../../tests/repo-concurrency.test.ts)；`77cea3f`；Task2a Approved。 |
| InventoryFifo | 两批次/两订单/数量0..2，opening严格晚于创建时点，有限FIFO token/remainder/uncovered/conservation，void/restore/delete/patch/reopen | [独立FIFO oracle](../../tests/fifo-exhaustive.test.ts)、[calc](../../tests/calc.test.ts)、[repo](../../tests/repo.test.ts)；`5206879/1ce2165`；Task2b最终修复复审Approved。 |
| InventoryFifoUndoConcurrency | add与两个undo原子交错，持久patch集合与lifetime counter一致；不建模任意ID的授权 | [repo](../../tests/repo.test.ts)混合add/undo/rollback；`5206879`；Task2b Approved。 |
| OutboxPushAck | 业务+queue原子enqueue、sent快照、服务器accept、lost ACK/retry、并发rewrite；revision或旧queuedAt/op匹配才删除，无ABA复用 | [ACK](../../tests/sync-ack.test.ts)、[outbox](../../tests/outbox.test.ts)；原有revision源代码+`f2a7110`忠实模型；Task3a最终Approved/有证据限制。故意不安全ACK为model-mutant，不算新增源缺陷。 |
| ClearDrop | `<mark`旧queue删除+durable obligation一个IDB事务，cursor/id/mirror发布失败、重启/续扫/checkpoint/complete失败，same-ms/new row和业务记录保留 | [inbound](../../tests/sync-inbound.test.ts)真实drop/publication三处故障、10001clear墓碑、restart/newmarker；`8dcd61c/02f91db/f2a7110`；Task3a最终Approved。 |
| PullReplay | 实际有序tuple页尾独立于monotone watermark，capped actual scan tail持久恢复；pending/invalid仅明确补偿或诊断义务 | [cursor](../../tests/sync-cursor.test.ts)URL真过滤1200/10001、db重启、完成后再overlap；`8dcd61c/f2a7110`；Task3a最终Approved。无自动repair/无限活性证明。 |
| PendingLineReplay (follow-up G27) | 合法 legacy 父单无lineIds，真实void期间line tombstone待决；父ACK后较新transport/equal-business live行选本机胜出，先在同一页RW事务推进pending再drain，随后独立repush与payload；保留本地行且不误发墓碑 | [公开stateful回归](../../tests/sync-legacy-parent-tombstone.test.ts)、[删除语义控制](../../tests/sync-missing-upsert.test.ts)；[报告/RED与门禁](../sdd/2026-12-08-state-machine-followup/task-sync-G27-report.md)、[源码独立Approved](../sdd/2026-12-08-state-machine-followup/task-sync-G27-source-review.md)、[模型独立Approved](../sdd/2026-12-08-state-machine-followup/task-sync-G27-model-review.md)。fixed16/14，11动作正覆盖；buggy9/9为model-mutant；source proof来自真实旧source RED。仅1父1子等业务时间，非完整refinement。 |
| ParentLine | absent/queued/delete/incomplete/complete父状态与live/pending子分离；冲突adopt前核清单/总额；localwins先enqueue；同页planned header检查member | [parent-pages](../../tests/sync-parent-pages.test.ts)、[undo](../../tests/remote-order-undo.test.ts)；`c430536/c347825`；Task3b初审High同页遗漏已修，最终Approved。1父2子模型不证明多单任意身份。 |
| SyncLease | generation/owner/fence/expiry、heartbeat/tick、pause/resume/maintenance、最终assert+commit；旧本地租约不可越权提交 | [control](../../tests/sync-control.test.ts)、[generation](../../tests/sync-generation.test.ts)；既有guard加Task4d有限模型；不得把已经server-accepted POST说成能撤销。 |
| ClearRecovery | operationId重复accept、lost response/retry/receipt、独立备份先成功、replace+marker/clear completion原子、serialized cleanup/finalize | [cloud-clear](../../tests/clear-cloud.test.ts)、[recovery](../../tests/data-recovery.test.ts)；Task4d Approved。拆cleanup反例是被源码排除的抽象mutant，不是实际漏洞。 |
| Reconnect | preview/read/commit/ACK事件证据、fingerprint/generation/queue revision检查、冻结request/archives、stale refusal持久暂停，storage fail后fresh choices成功 | [reconnect](../../tests/sync-reconnect.test.ts)、[reconcile](../../tests/sync-reconcile.test.ts)；`b7145d2/c3cb98c/6f708c6`；Task4d最终Approved。generation0..4/op1..3/一次storagefailure。 |
| DraftLifecycle | 两mount owner、captured key/value/token，保存中edit/effect/flush/clear/unmount、B新草稿flush后A late success/error；其他key和B已接受内容保留 | [draft](../../tests/recordDraft.test.ts)、[实际浏览器](../../scripts/e2e-state-machine-draft.py)、[late-save RED](task5a-late-submit-red.log)；source`734578a` runtime复审Approved；model`9be8051` Task5c最终Approved。 |
| DraftLifecycleIdentity | storage slot/mounted key/payload/envelope/mode独立；matching/mismatch加载和恢复，blocked preview不可保存；load和recovery两个独立guard mutant | [draft](../../tests/recordDraft.test.ts)、Task5c source-refinement边界；model`9be8051`，Task5c最终Approved；不会通过守卫常量藏住invariant。 |
| UiSubmit | 同一JS回调两次click、deferred React commit、IDB成功/失败与retired A/B remount；单实例one-write与新B保留，selector小抽象 | [实际浏览器](../../scripts/e2e-state-machine-draft.py)native写库1单/1批、device target和A/B保存；source`734578a`，model`9be8051`；不声称普通native双击或多实例repo幂等。 |

## 2026-12-08 follow-up：有运行时证据但没有新增完整 UI TLC 模型

| 候选 / 转移边界 | 源码/运行时验证与提交 | 模型限制 |
|---|---|---|
| G6 历史冲突操作 | [`sync.ts`](../../src/db/sync.ts) 当前 baseline + 事务内复核；`tests/sync-diagnostics-audit.test.ts` stale/concurrent void/unchanged controls；scope report+独立 native review；commit `fb54772`。保留历史、旧操作失效是用户选择。 | ParentLine aggregate subset adjacent only；无全量 history/adoption/liveQuery TLC。 |
| G39 transient sync error projection | [`useSync.ts`](../../src/ui/useSync.ts) hook-local error retained across finally refresh/Busy; real hook/native DOM RED→GREEN; commit `a1407ed`。 | SyncLease finite state machine does not prove React hook order/status projection; no hook TLC. |
| C3 ToastHost replacement | [`AppShell.tsx`](../../src/ui/AppShell.tsx) capture→clear→call; actual sync-generated action native DOM RED→GREEN; commit `dec85fb`. | Toast timer/priority/async callbacks not fully modeled; no Toast TLC. |
| C5 ProductsPage gate + Sheet exit recovery | [`ProductsPage.tsx`](../../src/ui/pages/ProductsPage.tsx), [`kit.tsx`](../../src/ui/kit.tsx); native same-page IDB-lock and close-first Escape/mouse schedules; 21/231 acceptance +3/18 close-animation; scoped approval; commit `0123ace`. | No ProductForm/Sheet exit/history TLC. |
| C6 settings list/count read status | [`SettingsPage.tsx`](../../src/ui/pages/SettingsPage.tsx); actual native snapshot/conflict list/count AbortError, retry and successful-empty controls; final 14/14+10/10 and scoped approval; final commit recorded in delivery report. | No UI list/count liveQuery/ErrorBoundary TLC; Dexie source dependency path for G6 baseline updates is source-reviewed, not a distinct model. |
| G19/G33, G28/G32 | G19 stale Toast retains user-selected entry but real click refuses; G33 old preview token fails closed; G28 transient diagnostics and G32 device-wide seen-ID attribution explicitly user-accepted. See per-task reports and classification. | No Toast policy/history or reconnect UI TLC for these decisions. |

## 使用真实回归验证、没有额外伪造模型的边界

| 状态边界 | 证据/处理 |
|---|---|
| native schema70 vs Dexie7快照 | [原生Chromium](boot-maintenance-verification.md)、[backup](../../tests/backup.test.ts)；`0b6afbf`，Task4a Approved；自然migration fallback顺序无丢失，但任意并行cold-open调度未证明。 |
| seed与maintenance | [seed](../../tests/seed.test.ts)真实runMaintenance、precheck→acquire→RWguard、回滚、StrictMode idempotence；`2f6f933/6f2c102`，复审Approved。 |
| 全份备份validation与直接恢复 | [validation](../../tests/backup-validation.test.ts)、[recovery](../../tests/data-recovery.test.ts)、[merge](../../tests/merge.test.ts)；`4f5985a/3980c0c`；Task4c最终Approved。用户要求整份拒绝非法会话且保留原账本；v1 omitted sessions保留。 |
| session-only summary和扩展元数据 | [merge](../../tests/merge.test.ts) winning closed按真实union推导，unknown nested extras保留，重复无updatedAt/outbox churn；`3980c0c`。 |
| public writer numeric与精确均价 | [numeric](../../tests/repo-numeric.test.ts)、[calc](../../tests/calc.test.ts)；`e34866d/c3709ab`；Task5b最终Approved。BigInt只保证合法safe/nonnegative batch源；异常legacy fallback/无界read-only sum限度明确。 |
| import union派生summary溢出 | 宽范围终审通过实际public save/close/patch/export两离线分支证明：每份backup均合法，合并summary越界。Task4e提交 `d6a1bb9` 修复两处derived写前check，三个真实RED/原子回滚回归、87项focused、独立审查Approved；新全量636项+build通过。不能借用先前633通过。 |
| runner与矩阵可信度 | [runner16自检](../../formal/tla/tests/test-runner.ps1)、[matrix6自检](../../formal/tla/tests/test-matrix.ps1)；`3a226b0`修复禁deadlock/禁全部action的假绿；[retro](gate-retro.md)，独立审查Approved。清单必须全覆盖所有顶层cfg，运行中hash变化拒绝。 |

## 显式保留策略与未验证项

- lifetime patch计数不是可见补记行数；直接任意ID调用undo的授权仅由实际patch UI capability保证，没有发明历史patch bit。
- 追加导入不覆盖已有流水ID/void；不兼容父子并集安全拒绝。缺父或错误manifest可能持续待决；10000上限fail-closed，不承诺无限进度。
- 已提交主操作的二次summary重算仍best-effort，失败不回滚主操作，没有durable eventual repair承诺。
- 同一仍挂载编辑器pending-save期间继续输入，成功清本实例draft为现有行为；本修复只隔离退休实例。effect尚未捕获输入时立即programmatic unmount未证明，owner是同realm而非跨tab锁。
- X02SW、X03error boundary、X09Sheet/history/focus、X14实体iOS pointer/blur和部分status projection仍无完整TLC模型。X08的C3 replacement已 runtime修复但无Toast模型；X15的C5 busy/Sheet close-first已runtime修复但无产品UI模型；X19的C6 list/count失败/空状态已runtime修复但无list UI模型。C4真实iOS/WebKit仍未验证，G40实际contrary PostgREST响应仍未验证；详见唯一分类。
- 未运行生产PostgREST/RLS/HTTP、多连接真实并发、两台真机或生产账本；本地mock/有限模型不替代这些验收。

继承的初始审计命令、矩阵与基线结果见[原始总报告](../../docs/superpowers/reports/2026-12-06-formal-state-machine-verification.md)（2026-12-06历史截点）；后续 12 项候选状态、75 行总数、完整门禁和外部未验证条件，以[2026-12-08 follow-up 交付报告](../../docs/superpowers/reports/2026-12-08-state-machine-followup.md)和本追踪表上方 follow-up 段为当前答案。
