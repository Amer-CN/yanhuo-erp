# 2026-12-08 状态机候选 follow-up 审计与交付

## 结论与范围

从已审核候选基线 `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5` 独立建立 `state-machine-followup`。本报告逐项结案了 12 个剩余本地候选：只对有实际源调用路径、原始用户可观察 RED 的问题做最小修复；策略问题按用户裁定；无法证明的条目继续明确列为未验证。

**当前唯一分类：**原始 73 行为 29 confirmed-fixed /24 accepted-policy /14 source-refuted /4 unverified-external /2 unverified-candidate；另有此前单独跟踪的 late-A/B draft loss、derived-summary overflow 两项，都已修复，因此当前完整显式清单为 **75 行：31 fixed /24 policy /14 refuted /4 external-unverified /2 local-unverified**。这只是具名审计条目，不是全仓缺陷总数，也不是“75 个漏洞”。唯一机器可读候选 disposition 见[最终分类](../../../.superpowers/formal/final-candidate-classification.md)，状态动作和证据连接见[追踪表](../../../.superpowers/formal/traceability.md)。

## 十二项本地候选逐项处置

| 候选 | 分类 / 结果 | 最小复现、修复或策略与边界 |
|---|---|---|
| sync/G6 | **confirmed-fixed** | 真实 sync 中订单从 cash→新版本 alipay 收敛，但旧 WeChat conflict history 留存；旧“用云端”会以旧快照覆盖本机。用户选择**保留核对历史、版本改变后旧动作失效**。`loadConflicts` 监听当前本机 baseline，历史项显示禁用原因；采用时在既有 RW 事务重读 conflict/current baseline 并拒绝 stale。实际 Settings+Dexie liveQuery 与 API race RED→GREEN，history/live eligibility review Approved。commit `fb54772ebf54ac46eae89faad1368168f344ad0e`；详情见[G6 fix](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G6-fix-report.md)、[final review](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G6-final-review.md)。没有新 G6 TLC 模型；ParentLine 只作相邻聚合/采用 guard 证据。 |
| sync/G19 | **source-refuted（限被测 unsafe-overwrite）** | 后续远端页更新同订单后，旧“撤销”Toast 标签仍出现；实际点选通过 hook/ToastHost/restoreLocalSnapshot，版本键+订单和完整明细指纹在 RW 事务中拒绝，latest order/line/outbox 不变，显示失败。用户明确选择**保留旧 Toast，点时拒绝并说明**，不主动改旧消息/取消能力。没有 G19 源修复。浏览器使用 stateful loopback fake HTTP，不是真实服务。见[G19 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G19-report.md)。 |
| sync/G27 | **confirmed-fixed** | 合法 v1 导入（无 sessions，legacy parent 无 lineIds）→真实 `voidOrder` 期间 defer line tombstone→parent ACK 后等业务时间、更高 transport 的 live line 入站并 local-wins→旧 pending drain 会删除本机明细，下一次 repush 甚至可能发 tombstone。原始 stateful fake HTTP/public API RED 对 same/different content 都成立。修复在现有 page RW transaction、drain 前推进较旧 pending intent 到有效 live local-winner。Focused/full/build、source review、模型域 review Approved。commit `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`；[报告](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G27-report.md)。有限模型只有 one legacy parent/one line/equal business time；模型 mutant 不是源 bug 证明。 |
| sync/G28 | **accepted-policy** | 真实双 Chromium tab/共享原生 IDB 情形：活动 lease 串行和 fence stale HTTP，但一旧 lease continuation 在某本地 count await 后能清掉 takeover 后的新 console warning，业务行和 remotePendingLines 不受损，后续同步重算。用户选择 warning 是**best-effort 暂时诊断**，接受丢失/重算；没有新的诊断存储协议或代码修复。不是“race 不可达”。见[G28 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G28-report.md)。 |
| sync/G32 | **accepted-policy** | 真实 public sync/tombstone/rebind：跨 scope A/B 共用 device-wide seen IDs，scope B 首次带回同 ID 可能被标作 restore、pulledOrders=0，但业务 row 正确写入；preview 已含 row 的控制不误判。用户选择保留**device-wide recent history**并接受复制/重用 ID 的偶发 attribution；recovery restore 仍明确清这些历史。没有源改动。见[G32 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G32-report.md)。 |
| sync/G33 | **source-refuted（限旧 token unsafe-reuse）** | 本地 union 提交后在真实 resume CAS 前注入 concurrent user pause/generation change；旧 preview token 退休并拒绝，ledger/outbox 不变、pause 原因保留；fresh preview 需要新显式 choices，才能恢复。最初曾有的预期错误文案 regex 不匹配是 test matcher 问题，不是源 RED。聚焦日志与当前 test 见[G33 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G33-report.md)。不是 mounted SettingsPanel browser proof、生产存储崩溃或服务端重连证明。 |
| sync/G39 | **confirmed-fixed** | 实际 `useSync` hook 失败→catch 写 error→finally refresh 读空持久 error 并投影 NO_ERROR；用户可见 SyncDot/SyncPanel 丢失失败。hook-local ref 让失败跨 refresh 和 Busy 保留，pause reason 优先，成功或显式配置更新才清除。native actual React hook RED/Busy RED/GREEN、完整测试/构建、两次 bounded review。commit `a1407edb6773caba29d86e85fae2764dbb1e1ad7`；见[G39 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G39-report.md)。不是持久化跨 tab error，也没有 G39 UI TLC。 |
| sync/G40 | **unverified-candidate** | 真实源 public `syncNow` + fake response audit（26 G40 +23 cursor=49 focused）排除已列普通错误吞掉、队列误 ACK；持续缺未知 device_id/clear_epoch 仍会抛错并保留队列。合成 contrary 文本能触发宽松 matcher latch，但没有实际 PostgREST 反例回包，也未确认真实用户可见账本 defect，因此无源码 RED/不改码。必须以隔离真实 PostgREST 的 status/body/method/URL/payload/retry 与保留队列证据继续验证。见[G40 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G40-report.md)。 |
| extra/C3 | **confirmed-fixed** | 实际多商品 sync 生成“查看” toast；原 ToastHost 先执行 onClick，再 clearToast，同步 detail replacement 被真实宿主立即抹除。direct production callback/native-click RED，确有 replacement call、最终 node/state 为 null。修复 capture action→clear old toast→invoke action；同一路径 detail 可见且“知道了”可关闭。用户批准设计，独立 source review Approved。commit `dec85fbd693cee346993fed2e164aac98d31beef`；见[C3 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C3-report.md)。注意当前 `direct-probe-raw.json` 是修复后 GREEN，原始 RED 是旧 `probe-raw.json` 与 `action-red`/`direct-presentation-red`；报告已修正这一命名冲突。 |
| extra/C4 | **unverified-candidate** | 实际生产 `RecordLineCard` + `useRecordDraft` trusted desktop mouse/mobile emulation 输入路径会在点 box 前 blur，quantity 正确；故意 no-blur 合成事件（`isTrusted=false`）会算错。不能证明 iOS/WebKit 原生 focus/pointer 顺序可达，也无物理设备。需真实 iPhone Safari 序列和最终 persisted quantity 才能决定是否 defect/fix；无 production 改动。见[C4 report](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C4-report.md)。 |
| extra/C5 | **confirmed-fixed** | 实际 ProductsPage/Form/Toast/repo 与 native IDB RW lock：旧保存完成能关闭新表单/吞新保存；并行 save+used-delete whole-row archive 会覆盖先前确认字段。用户选择统一 Save/archive/delete admission gate、busy 时不允许任何 dismiss/history/new/repeated mutation、失败保留原输入重试、used-delete 仍仅归档。首次原生 acceptance RED 21case/231check 有16case/68check fail。独立 reviewer 又复现 Escape 开始 Sheet 退场、第一帧 native Save 入场、abort 后隐藏 error/retry；通用 Sheet 取消延时 close 并恢复 active。最终21/231+动画3/18 GREEN、Scoped Approved。commit `0123acea376ca5fca600be6d817b0ad5d9d56d9c`；见[C5 fix](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C5-fix-report.md)、[review](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C5-final-review.md)。同页 gate 是当前承诺，不是任意跨 tab repo caller 定理。 |
| extra/C6 | **confirmed-fixed** | 真实 native readonly snapshots/conflicts getAll AbortError、持久 row=1，而 Settings 原来显示为空。独立 count gate 真实 count 被 native RW lock 阻塞/AbortError 时原 UI也显示“没有冲突”。现在 snapshots/list/count 均显式 loading/error/success，failure text + 真实 retry，成功 empty 才 empty。真实 acceptance final14/14 + count10/10，actual retry 回读原 row，成功空库控制保持空状态；独立 reviewer Approved。源码提交 `99b641e83fd21b7c208fdff778a30b493c915c32`；详见[C6 fix](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-fix-report.md)、[review](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-final-review.md)。old raw `review-count-red-raw.json` 后被覆盖，不能当 RED；权威 count 原行为 replay 是 clone `0123ace` 的 [4/10 raw](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-review-count-baseline-count-proof-raw.json)，`sourceHashBefore/After` 是当前 worktree SettingsPage SHA，实际 replay module 为 `resolvedSettingsModule`；Git blob→clone身份见 [clone identity](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-baseline-clone-identity-final.json)。 |

## 已批准的产品策略

这些选择均来自用户当轮明确裁定，不是模型/代理推导：

- **G19：**保留旧 “撤销” Toast/entry；点击时由当前 version/fingerprint transaction guard 明确拒绝并反馈，不主动撤旧 Toast。
- **G6：**保留冲突快照历史；本机 baseline 一变，历史项变成只读，旧 adoption action 禁用；事务内复核防竞争。
- **G28：**`yh-sync-warn` 只作为 best-effort transient console/support diagnostics；允许陈旧 warning 丢失并于后续 sync 重算。
- **G32：**近期已见 IDs 是设备级历史，跨 ledger rebind 不自动清理；接受 copied/reused ID 的少量跨 scope restored attribution 误标。Recovery restore 原策略独立清理。
- **C3：**先清旧 Toast，再同步执行已捕获 action，以使同步 replacement 可见；“知道了”无 replacement 时仍关闭。
- **C5：**同一个 product mutation gate 禁止并行/新建/所有关闭入口；busy 期间不离开，不排队/后台关闭，失败保留输入/原 editor 供重试；used-delete 仍按既有语义归档。
- **C6：**读取失败明确“不能确认为空”并重试；加载态不必先给操作入口，但绝不声称 empty；只有成功空读取显示空态。

## 最终验证与证据边界

绑定文件：[最终 verification manifest](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-verification.json)。**最终门禁在 HEAD `304df67971d35dbaaccab6057e80b61b22571ffc` 运行**：全部生产源修复（含C6 `99b641e`）及 G19/G33/G40 调查测试均已提交。包含 108 项 runtime source/test/tool 输入，命令前后哈希全等。提交后独立比对 [HEAD input-membership-check.json](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-head-input-membership-check.json)，108/108 都在 HEAD、blob hash与manifest一致。之后只有文档和原始证据提交；没有改变这些执行输入。Full test/build/C6 acceptance 日志在 manifest 中带 exit code、开始/结束时间和 log SHA。最终核对 36 份现行/候选 report 与规则文档中的 474 个本地 Markdown 链接，missing=0（479/479）；结果在 [documentation-link-check.json](../../../.superpowers/sdd/2026-12-08-state-machine-followup/documentation-link-check.json)。

| 门禁 | 当前凭证/结果 |
|---|---|
| 全量单元/集成 | `pnpm test`：39 test files /674 tests，全过；exit0。最新 [delivery-test.log](../../../.superpowers/sdd/2026-12-08-state-machine-followup/delivery-test.log)。 |
| Build | `pnpm build`：tsc、Vite 转换2131 modules、PWA generate完成；exit0。已有 backup静态+动态import chunk warning 保留，不因 warning 改门槛。最新 [delivery-build.log](../../../.superpowers/sdd/2026-12-08-state-machine-followup/delivery-build.log)。 |
| C6 native list/count acceptance | snapshots/conflicts 原生事务 abort、UI error、retry 重读、successful empty：14/14；count pending→native AbortError/error→实际retry count1/view：10/10。见两个 [list GREEN](../../../.superpowers/sdd/2026-12-08-state-machine-followup/delivery-c6-list.log)、[count GREEN](../../../.superpowers/sdd/2026-12-08-state-machine-followup/delivery-c6-count.log) 及 raw。 |
| TLC full frozen matrix | [matrix summary](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-tlc-matrix/matrix-summary.json)：50/50 accepted；69项 model/config/runner/manifest 输入运行前后不变；reviewer 对 raw 逐项复核全部303个 required actions 均有正计数。类型26 safety、3 coverage-only、11 source-counterexample、9 model-mutant、1 rejected-abstraction-mutant。counterexample/model mutant 的 exit12 是预期分类，不是普通 safety pass。矩阵执行时 HEAD=`0123ace`；后续提交新增C6 runtime source和调查测试，但formal输入未变。最终 manifest重新核验现行formal bytes，均匹配；矩阵仍只为原始有限模型输入背书，不作为runtime UI测试。TLC 2.19 JAR SHA在matrix summary。`final-tlc-matrix` 的 raw JSON与合并 `.log` 已纳入审计提交；TLC 自动生成的逐案 `.st/.fp` state/fingerprint 文件仍在本地未跟踪（100个 `.st` +100个 `.fp`，约124 MB），为遵守“不清理证据”要求保留于 worktree，未加入版本控制。 |
| 最新 manifest | [final-verification.json](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-verification.json)：108 runtime source/test/tool inputs（含verification script）before/after unchanged；记录四条命令exit0和日志SHA；执行输入与已提交HEAD `304df67` 内容一致。 |

**C6 baseline RED 细节：**list RED 4/12（original SettingsPage，native getAll AbortError、两个存储行均在）；count old-source replay 4/10（6失败包括1项独立list secondary和旧UI无法执行retry）。该count raw由实际路径 `/.superpowers/.../task-extra-C6-baseline-settings.tsx` 执行；输入 clone 与 `git show 0123ace:src/ui/pages/SettingsPage.tsx` 的 import-anchor逆变换内容相同。`baselineBlobTextSha256`仅用于clone identity工具字段；权威验证是Git blob SHA、clone byte SHA和import逆转换的逐字节比较，未以原SHA字段单独作结论。数个 NameError/URL/Vite fixtureReady runs是harness failures，不纳入RED。

## 50 配置 matrix 的可解释范围

矩阵是继承 formal audit 的有限 TLA+/TLC 套件，并新增 G27 `PendingLineReplay` safety +明确 named mutant；不是每个 runtime UI candidate 都有 model。G6新历史/UI eligibility、G39 hook projection、C3 Toast、C5 Sheet/ProductForm、C6 settings count/list没有完整 UI TLC model；它们以实际 native/React/component evidence和 scoped review为主，相关相邻 lease/parent-line models不冒充其 UI 证明。不得把 coverage-only、expected counterexample、故意 mutant 或模型状态计数宣称为源代码bug修复或整个应用不存在 defect。

## 尚未验证的外部与设备候选

| 候选 | 保持未验证的事实 | 获授权后的独立接受条件 |
|---|---|---|
| sync/G11 | 实际外部 pull/skip、RLS权限、分页/非法行永久延迟场景未在真实PostgREST运行。 | 隔离 schema+RLS/HTTP；记录每一页真实request/cursor/queue/pending/diagnostic，注入失败/重启后证明跳过项如何可见/补偿，不以fake或“最终同步”假设代替。 |
| sync/G12 | cursor mirror多键写的 native browser crash/实际PostgREST page-tail edge未执行。 | 隔离真实数据库，逐个故障注入 cursor/tail/id/localStorage writes 和 browser/process restart；证明可重读/replay，无同毫秒或page-tail永久漏读。 |
| sync/G14 | 本地 generation不能撤销服务端已接受POST；两真实客户端server-order/stale-write fence未知。 | 两个隔离客户端/真实PostgREST事务或RLS条件写并列明 HTTP request/response/commit顺序；验证旧版本不覆盖新版本及outbox未错误ack。生产SQL需单独授权。 |
| sync/G17 | 真实配置localStorage失败、浏览器崩溃/恢复与远端权限格式未跑。 | 隔离存储/HTTP环境覆盖union commit后storage失败、reload/crash、pause和fresh preview/choices；读回local/cloud/queue/receipt，证明无需旧token即可恢复。 |
| extra/C4 | Chromium trusted mouse/touch通过，only synthetic no-blur wrong; 真实iOS Safari/WebKit focus/pointer blur reachability未知。 | 物理 iPhone Safari，native input focus→type box quantity→tap box button→±→save完整event顺序及最终订单qty；记录OS/browser版本与trusted event/persisted row。 |
| sync/G40 | 合成 contrary error string证明匹配器会latch，但不是实际PostgREST错误；是否产生用户可观察错误未知。 | 固定目标服务器/PostgREST版本在隔离环境，取得真实status/body、请求URL/body/字段集；分别验证真实optional-column missing与permission/schema/network contrary body的重试、cursor/outbox/lastSync，确保不误ACK。 |

本次未连接真实 Supabase/PostgREST/RLS，没有 SQL、生产写、两台真机或 iOS/WKWebView 操作；所以上述六处仍是边界，不是失败或通过。

## 独立整分支复核

整分支只读源码 reviewer 对 `a2a38c4`→最终源码/测试范围复核，独立执行 5 个 focused files /50 tests，无新增 Critical/Important/Minor；限定路径结论见[源码终审](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-branch-source-review.md)。独立证据 reviewer 核对 50 个 TLC raw、303 动作覆盖、108 项 final-gate Git membership、C6 baseline clone/replay与最新log SHA，确认 earlier 3-test commit来源缺口经 `304df67`+new receipt解决；其结论为 [evidence review Approved, bounded](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-branch-evidence-review.md)，无剩余 C/I/M。两位reviewer未声称whole-app、生产服务或设备结论。

## 分支交付/提交

HEAD 是 `state-machine-followup`。Scoped runtime commits：G27 `9e1b5b2`，G39 `a1407ed`，C3 `dec85fb`，G6 `fb54772`，C5 `0123ace`，C6 `99b641e`；G19/G33/G40 investigation regressions 单独保存在 test-only commit `304df67`。分类、报告、handoff和raw证据由后续文档/evidence commits保留；具体提交链见handoff与Git log。最终工作树未 merge、未 push、未 deploy。

## 交接与限制

下一个维护者从 [updated handoff](2026-12-08-formal-state-machine-audit-handoff.md) 进入；本分支 `AGENTS.md` 和 `README.md` 的现役状态已经指向本报告。原 `opening-stock-carryover` worktree /原handoff未改动。分类没有声称 whole app correctness；所有conditional policy RED、native probe、baseline/debug日志保留，只有上述明确列出的最新文件作为权威GREEN/RED。
