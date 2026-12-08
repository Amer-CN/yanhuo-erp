# sync/G40 独立本地调查

调查对象为唯一候选 sync/G40；共享任务 task-1 由 audit-g40 按 list → get(revision 1) → claim(revision 1→2) 领取。调查基线 `a2a38c4`，实际运行 HEAD `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`。本次没有确认可改码的产品缺陷：**指定的吞错/错误 ACK 假设被当前 source 与本地 fixture 排除；“真实非缺列响应被误判并造成用户可见错误”的原始宽泛假设仍未验证。** 没有真实产品 RED，不应把本次 GREEN 写成修复 RED→GREEN，也不应把 G40 整项改成已证明安全。

只新增 [G40 fixture](../../../tests/sync-error-fallback-audit.test.ts) 和本前缀报告/原始及派生证据。没有修改生产 source、统一分类、追踪表、旧日志、SQL、模型或依赖；没有 commit、push/deploy、真实 HTTP 或账本操作。全量 test/build 由 lead 负责，本次仅跑两个 focused 文件。

## 输入与历史依据

已读当前 [AGENTS](../../../AGENTS.md)、[G40 最终分类](../../formal/final-candidate-classification.md#L92)、[追踪表](../../formal/traceability.md)、[SM14 原始 G40 假设](../../formal/state-machines-sync.md#L755)、[旧总报告](../../../docs/superpowers/reports/2026-12-06-formal-state-machine-verification.md)、[整分支终审](../2026-12-07-formal-state-machine-audit/final-branch-review.md)、Task3a [报告](../2026-12-07-formal-state-machine-audit/task-3a-report.md)、[初审](../2026-12-07-formal-state-machine-audit/task-3a-review.md)及[最终复审](../2026-12-07-formal-state-machine-audit/task-3a-final-review.md)。

指定 handoff 不在当前 worktree；经 lead 更正后，实际读取了旧 worktree 的 [handoff](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/docs/superpowers/reports/2026-12-08-formal-state-machine-audit-handoff.md>)，其中 G40 要求“只有找到实际被错误吞掉的网络/服务端错误响应才应改”。缺失路径的读取失败不是产品错误。

`git diff a2a38c4..9e1b5b2 -- src/db/sync.ts` 只有 G27 的 pending-line 调整，G40 检测/重试/ACK 路径未变。历史 blame/log 显示：push `missingColumns`/两可选列分支来自 `81c17a8`，后由 `b305304` 提取重试函数；pull 检测与对称降级来自 `afac377`，此前 `0be2c86` 已加入业务时间回退。既有 [cursor 缺列测试](../../../tests/sync-cursor.test.ts#L450)覆盖命名 record 列、后续缓存、网络不降级、pull 42703/PGRST204。历史报告不含实际 contrary PostgREST 响应；本次也未取得这种外部证据。

## 实际 source、caller 与状态转移

下文 `R/S` 分别表示模块内 `recordColumnMissing/schemaColumnMissing`，`Q` 是本次发送的 outbox revision。标志为内部状态，fixture 通过后续 payload/select 观察其效果，没有暴露或改写私有检测器。

| 边界 | 当前 source / caller | 实际行为与约束 |
|---|---|---|
| REST 错误入口 | [rest](../../../src/db/sync.ts#L525) | 非 2xx 将 response body **先截前 300 字符**，组成 `Error('Supabase <status>: <snippet>')`。检测器读取此 message；没有解析 JSON code 字段，也没有单独限制 HTTP status=400。网络异常原样上抛，AbortError 转超时文字。 |
| push 可达路径 | [syncNow](../../../src/db/sync.ts#L2893) → negotiate/clear probe → [pushOutbox](../../../src/db/sync.ts#L745) → [postWithSchemaFallback](../../../src/db/sync.ts#L718) → [postPayload](../../../src/db/sync.ts#L674) | 真实业务/outbox 快照从同一读事务取得；HTTP 在事务外；必须成功返回后才进入 revision-safe ACK 事务。 |
| push 检测 | [missingColumns](../../../src/db/sync.ts#L653) | message 不含 `PGRST204` → 不降级；含 code 子串时，点名 record/schema 则置相应标志；都未点名时返回 `both`。这包括点名 `device_id`/`clear_epoch` 等其它列。 |
| push 重试 | [retry loop](../../../src/db/sync.ts#L723) / [strip](../../../src/db/sync.ts#L665) | `false/false → true/false`、`false/true` 或 `true/true` 时才重试；只去 `record_updated_at/schema_version`。其它字段、data、ledger、v2 clear epoch/header/conflict target 保留。标志未变化的再次缺列直接 throw；非匹配错误直接 throw。两布尔位只有两次变更机会，当前代码在持续缺列情况下最多 3 次 POST；不是一定跑满 MAX_ATTEMPTS=4。 |
| ACK | [pushOutbox ACK](../../../src/db/sync.ts#L758) | `await postWithSchemaFallback` resolve 后才按 current revision/legacy identity 删除 Q。最终请求失败时到不了该删除事务。 |
| pull 可达路径 | [syncNow pull](../../../src/db/sync.ts#L2913) → pull/pullOnce → [fetchRemotePage](../../../src/db/sync.ts#L2209) → [fetchRemoteRows](../../../src/db/sync.ts#L2218)；[缺父补查](../../../src/db/sync.ts#L2276)也调用后者 | 分页/缺父补查使用同一降级函数；pull detector/重试不是私有 helper 被测试单独替换后的产物。 |
| pull 检测 | [pullRecordColumnMissing](../../../src/db/sync.ts#L2135) | 必须含 `record_updated_at`，还要含 `PGRST204`、`42703`、`does not exist` 或 `schema cache` 任一；只是提到列名不够。后两项确实是全文宽松匹配。 |
| pull 重试 | [fetchRemoteRows catch](../../../src/db/sync.ts#L2225) | R=false 且匹配 → R=true、写降级诊断、用 legacy select 再请求一次；第二次失败自然向上抛，不会在这个 catch 中再次吞掉。R 已 true 时直接抛。 |
| 缓存生命周期 | [module init](../../../src/db/sync.ts#L649) / [test-only reset](../../../src/db/sync.ts#L1078) | R/S 为模块级、不是每 cfg/ledger 独立；后续 sync 和 IDB close/open 保留。生产没有调用 reset 的入口；新模块实例初始化为 false。没有做 native 页面重载/跨配置验收。 |
| 缺 record 列后的业务时间 | [resolveRemote](../../../src/db/syncResolve.ts#L55) | transport 列缺省时仍用 `data.updatedAt/createdAt/startedAt` 的 businessTime 回退。fixture 未人为制造与正常写入链不一致的 transport/business 时间来宣称账本损坏。 |
| 产品 caller | [useSync run/catch/finally](../../../src/ui/useSync.ts#L275)、[同步面板](../../../src/ui/SyncPanel.tsx#L287) | hook 等待公开 syncNow，catch/retry/refresh 再投影 pending/error。G39 的 hook 最终错误显示顺序不是本次 fixture 的证明对象；不能用数据层 reject 直接宣称 DOM 必定显示该错误。 |

`warnDegraded` 写 [本地诊断键](../../../src/db/sync.ts#L368)，不是业务权威；当前 `src` 搜索未找到该 warning 键的 UI reader（生产另一个引用是 [recovery cleanup](../../../src/db/dataRecovery.ts#L25)）。因此本报告只声称诊断内容已写，**不采用旧注释“设置页原样展示”的可见性保证**，也不自行规定其保留/清除策略。

## 最小反例尝试与本地结果

所有尝试均调用实际公开 `syncNow(CFG)`，使用 [fake-indexeddb setup](../../../tests/setup.ts)、合法结构的 product + enqueue，`localStorage['yh-sync-disabled']='1'`。fake fetch 拒绝任何非 `https://g40-audit.invalid` origin，所有路线由进程内 Response/TypeError 提供，没有原始 fetch passthrough。record/schema 检测器、rest、ACK、cursor 等生产函数未 mock。capabilities 仅假造 legacy 404/PGRST202 或 v2 epoch0；v2 缺 clear_epoch 是刻意不一致的 fake 环境，不能声称真实服务端出现过它。

### A. unknown 命名列是否被去掉并错误 ACK

最小轨迹：本地 product:p1 + 单个 Q → POST 首次含两个 optional 与 `device_id` → fake 只要仍有 `device_id` 就回 400/PGRST204，模拟同一不兼容列持续存在。

1. 第一 400 使 `R/S=false/false → true/true`，写“远端缺少 record_updated_at 或 schema_version 列，已降级推送”。
2. 第二 POST **仍带 `device_id`**，只去掉 record/schema；fake 再回同一 400。
3. 标志未再变化，实际 `syncNow` reject `Supabase 400: {"code":"PGRST204","message":"Could not find the 'device_id' column of 'yh_records' in the schema cache"}`。
4. Q 的全部字段/revision 与 business product 原样保留，未跑业务 pull、未写 lastPull/lastSync。IDB close/open 后同一模块再同步，一次仍带 `device_id` 的 POST 后继续 reject，Q 不变。

最终 raw [device_id 轨迹](task-sync-G40-focused-final.log#L27)。v2 的 [clear_epoch 轨迹](task-sync-G40-focused-final.log#L31)同样失败/保留 Q，并核验 `on_conflict=ledger,id`、`x-yh-clear-epoch:0` 和 body clear_epoch=0 均未被降级绕过。两次 sync 总 POST statuses 均 `400,400,400`，pending=1、lastSync=null。

结论：**source-refuted，仅限“未知列回退会删除该未知列/clear epoch、吞持续错误并 ACK 失败发送”假设。** 这个轨迹同时证实不相关的两 optional 标志确会被置位；不能据此排除一切 transient/schema 变化后果。

### B. 其它网络/服务错误与最终 retry 错误

[push 对照](../../../tests/sync-error-fallback-audit.test.ts#L236)使用 PGRST100 解析 400、42501 权限 403、XX000 服务 500、42703 record 缺列，以及 TypeError('Failed to fetch')。前四项/网络首次失败只发一次，保留 Q，不写完成标记；后续由 fake 显式改成 201 的下一轮仍带完整两个 optional，证明首次未 latch。**push 对 42703 不降级**是实测边界，未假定所有 PostgREST POST 版本都只返回 PGRST204。

真正匹配的 record 缺列后若 retry 回 [403 权限错误](task-sync-G40-focused-final.log#L61)，最终抛的是后一个 403，Q 仍在、lastSync=null。pull 同样 [400 缺列 → legacy GET 403](task-sync-G40-focused-final.log#L100)，最终 403 上抛、无拉取落库/水位/lastSync。

结论：**source-refuted，仅限所列普通错误被无条件降级、或 retry 最终错误被吞成同步成功的假设。** 检测器不是结构化 code/status 验证，不能推广成任意错误文本都不会 latch。

### C. pull 检测与正常降级

[get 对照](../../../tests/sync-error-fallback-audit.test.ts#L309)表明：其它列的 PGRST204/42703、仅提到 record 的普通权限/解析/服务错误，以及网络错误，首次只 GET 一次 full select 后 reject；下一轮 fake 200 仍用 full select。未发生 fallback。

命名 record 的 PGRST204/42703，fake 只要 select 含该列即拒绝，去列后才返回合法 product。实际 full → legacy 两 GET，product 落库、水位=9000；下一轮 push 共享 R 标志只去 record，仍保留 schema。见 raw [PGRST204](task-sync-G40-focused-final.log#L66) / [42703](task-sync-G40-focused-final.log#L69)。push 的 schema-only 缺列不影响 pull select，两个 optional 分别缺失最多三次 POST 后 fake 接受。

结论：已有兼容分支在这些**本地 fake schema 条件**下工作；不是对真实远端/PostgREST 的通过结论。

### D. 原始 transient 宽松匹配疑点的保留边界

刻意构造、**非实际 PostgREST 观测**的文本：

```json
{"code":"42501","message":"Access to record_updated_at denied because role audit_reader does not exist"}
```

虽然不是缺列，`record_updated_at` + `does not exist` 会使 pull R=false→true。若 fake 持续回 403，首轮 full/legacy 两 GET 都失败，第二轮直接 legacy 失败，仍是 reject/no lastSync，见 [persistent raw](task-sync-G40-focused-final.log#L115)。若 fake 第二次开始主动回 200，则首轮重试成功、下一轮仍 legacy，见 [transient raw](task-sync-G40-focused-final.log#L107)。它证明匹配器可被这种字符串驱动；**没有证明真实 PostgREST 会为当前调用返回该文本**，也没证明 ledger/报表错误。

对应 push 的“一次 unknown-device_id 400 后 fake 对仍带 device_id 的下一 POST 回 201”[对照](task-sync-G40-focused-final.log#L39)也会 latch 两 optional 标志并 ACK。该 ACK 发生于实际收到 fake 201 之后，不能把 mock 自己改成接受的事实写成“源码静默吞掉服务器持续拒绝”。

另外两项 [300 字符 snippet](../../../tests/sync-error-fallback-audit.test.ts#L221) / [pull 截断](../../../tests/sync-error-fallback-audit.test.ts#L366) synthetic fixture 说明：code 在开头而列名排在 300 字符后时，push 只能识别 code→both；pull 看不到 record 名→不降级并保留截断错误。没有相应实际长 PostgREST 回包证据，故只记录解析边界，不宣称线上兼容性缺陷。

## 处置与未验证条件

建议 lead 保持 G40 总项 **unverified-candidate（actual contrary response 未取得）**，在行内补充 A/B 的指定 `source-refuted` 轨迹与本报告。可以排除已列出的吞错/误 ACK 指控；**不能 source-refute 整个“宽松文本可 latch”的假设**，synthetic 轨迹已经显示该文本行为存在。没有 `confirmed-fixed`，没有以 accepted-policy 代替用户裁定，没有理由现在改 production。

仍未验证：当前真实 PostgREST 版本如何构造错误字段、字段顺序/截断、schema cache 更新/部分迁移、权限/代理错误中是否恰含这些子串，以及其后持续 cache 是否造成真实用户可见的错误。需要一份实际错误响应的 status/body、触发的 method/URL/body 列集、相同 schema/权限条件下的重试结果，才能把 contrary 轨迹与当前 source 对上；真实服务验收须先获得明确隔离 HTTP/SQL 环境授权。本次未运行该环境，也未写“生产通过”。跨 cfg/tab 与 native reload、hook/DOM 错误显示和诊断保留策略仍在各自边界，不由本次 26 项 fixture 证明。

## 实跑与可复核证据

实际命令（PATH 前置 bundled node 目录）：

```powershell
$env:PATH = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin;' + $env:PATH
& 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs' exec vitest run tests/sync-error-fallback-audit.test.ts tests/sync-cursor.test.ts --reporter=verbose
```

Node=v24.21.0 / Vitest=3.2.7。首次 [raw](task-sync-G40-focused-initial.log#L128)为 fixture22+cursor23=45 passed、exit0；四个额外 synthetic transient/snippet 边界加入后，最终 [raw](task-sync-G40-focused-final.log#L144)为：

```text
Test Files  2 passed (2)
     Tests  49 passed (49)
  Start at  04:14:21
  Duration  5.07s
G40_RAW_EXIT_CODE=0
```

最终 fixture26 / 既有 cursor23，0 fail、0 skip。日志中预期 reject 被断言捕获，**不是测试 RED**。没有产品 RED，不生成/伪造 red.log，不声称 TDD 修复完成。初始日志保留不重写；其中 `finalError` 为初版 trace 字段，若 case 后续成功它仍记录先前捕获错误，最终 fixture 改为更准确的 `observedError`；current snapshots 与错误不一定来自同一轮，按 requests 顺序与 assertions 分辨。

[原始26条完整 request/response JSON 提取](task-sync-G40-traces.json)、[便于扫描的派生摘要](task-sync-G40-results.json)来自最终 raw，每条 `fakeFetchOnly=true/syncDisabled=1`。这些 JSON 是 raw 的派生副本，不是额外执行；完整原始 stderr/stdout、断言名称与退出码仍以最终 log 为准。

[证据身份索引](task-sync-G40-evidence-index.json)记录 HEAD、范围与 SHA-256：

- sync source：`B4F80403366CBEC649AFA3ADDAB42C851E656155FCD7D97EAAC8A64687DF6FD8`。
- 最终 fixture：`862EA959C5AB635512B85BE8C77F18E9D8E57ACDBCAFBA06576CFA3BA487336A`。
- 最终 raw：`A5CFF58BFDD6ED91AD50201DAFCB6A400D59A4F57E3E90F082800BB0BB3913B8`。

[最终范围检查原始记录](task-sync-G40-scope-verification.log)确认 `git diff --check` exit0，且相关 production/source 与原有 cursor/setup/helper 对 `9e1b5b2` 的 diff 为空。对未跟踪 fixture 额外执行 `git diff --no-index --check -- NUL <fixture>` 返回1、无 whitespace diagnostics（`--no-index` 自带 `--exit-code`，普通 no-index diff 同为1）；初次检查包装脚本因把该1当失败而退出1，已保留并补注，不能当作产品/Vitest RED。另用工具搜索 fixture/report 行末空格或 tab 均无匹配；Git 仅提示将来 LF→CRLF 归一化。未跑全量/build/外部服务；交付给 root 做 scoped review 与统一整合。
