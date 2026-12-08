# 剩余状态机候选后续核验计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. 用户要求每个源码修复独立 scoped review，优先于该 skill 的仅终审默认值。Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 逐项核验12个具名本地候选，只有可达且可观察的真实 RED 才修复；策略由用户裁定，外部依赖保持未验证。

**Architecture:** 从已审计 `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5` 建立独立 `state-machine-followup` worktree。以候选为最小调查单位，先读取状态转换、调用方、历史审查，再运行最小可观察轨迹；已有保护排除的轨迹记录 source-refuted，尚无证据的轨迹保留具名未验证。修复保持既有事务和业务语义。

**Tech Stack:** React 18 / TypeScript / Dexie / fake-indexeddb / Vitest / Vite / PowerShell / TLC 2.19。

**Spec:** 用户本轮直接指令；继承 `docs/superpowers/reports/2026-12-08-formal-state-machine-audit-handoff.md`、`.superpowers/formal/final-candidate-classification.md` 的12项清单和已批准边界。

**Final outcome:** all twelve candidate investigations are dispositioned. Candidate classification and 75-row counts are in the [unique classification](../../../.superpowers/formal/final-candidate-classification.md); evidence/commands are in the [follow-up delivery report](../reports/2026-12-08-state-machine-followup.md). Six runtime fixes are independently scoped approved; G19/G33 are bounded source-refutations; G28/G32 reflect explicit user policy; C4/G40 and G11/G12/G14/G17 remain unverified at their named edges. Current full test/build/C6 receipts and per-input hashes are linked from the delivery report. No push, deploy, real service, SQL or real ledger write.

## Global Constraints

- 不写真实账本、不连接生产 Supabase/PostgREST/RLS、不执行 SQL、不 push/deploy。
- 保留根工作区、opening-stock-carryover 分支与历史证据；stage/commit 精确路径，禁止 `git add .`。
- 未知 Session.status、closed 缺失/无效 closedAt 的备份整份拒绝并保留本机；合法 v1 省略 sessions 兼容。
- 每个源码修复：真实 RED 原始日志 → 最小实现 → focused GREEN → 完整 pnpm test → pnpm build → 受影响 TLC 配置/动作覆盖 → 独立 scoped review → scoped commit。
- 诊断、历史保留、空状态和手势产品语义不得自行发明。需裁定时提供已运行 fixture 和具体选项，继续独立工作。
- TLC 只证明明示有限域；coverage-only、mutant、错误抽象反例不能当源码 RED；不宣称 whole-app 无漏洞。
- 4个 unverified-external（sync/G11、G12、G14、G17）保持未验证并记录隔离验收条件。

## Review Focus

- 合法业务删除与延迟回推交错：缺行 upsert 本身不等于未授权云端删除。
- 远端订单后续页变化：提示的旧 capability 不能覆盖较新账本，失败需保留证据。
- 重连本地提交后 resume 失败：旧 token 不可重新应用；新预览能恢复操作。
- 异步 hook 的 error/control 状态：用实际事件调度检查最终可见 UI，不能仅凭源码顺序定罪。
- UI 保存期间离开/重开、读列表失败与 pointer/blur：只以可观察轨迹和用户确认语义裁定，设备未执行明确保留。

## File Structure

- 本计划：任务和门禁；不预先发明尚无 RED 的实现。
- `.superpowers/sdd/2026-12-08-state-machine-followup/progress.md`：逐项 ledger、BASE、裁定、命令、提交、审查。
- 同目录 `task-<ID>-report.md`、`task-<ID>-review.md`、`*.log`：每项 source-to-test 证据与独立审查。
- `.superpowers/formal/final-candidate-classification.md`：唯一候选分类；`.superpowers/formal/traceability.md`：追踪增量。
- `docs/superpowers/reports/2026-12-08-state-machine-followup.md`：本轮交付与环境边界；继承最终报告和 handoff 增加明确链接。
- `tests/`、`scripts/`：真实行为复现；只有对应 RED 确认后修改其最小生产路径。
- `formal/tla/`：已有有限配置通过唯一 runner 检查；没有对应模型时明确未建模，不制造形式证明。

## 通用逐项契约

每个任务先记录最小反例假设与可以推翻它的结果，再运行实际公开 API / hook / 浏览器轨迹。测试断言使用独立的字面预期；真实 DB 和应用代码保留，只有网络、故障时刻或慢 IDB 边界使用 fixture。若立即 GREEN 且已读源码排除指定反例，仅记录调查，禁止改生产代码或伪称修复。若实际 RED，先保存未改源码的原始输出和 BASE，再补充该候选的最小实现 brief；每个修复独立验收和审查。

### Task 0: 基线与环境

- [x] 读取 handoff 并实际检查 cwd/main 与候选 worktree 的 branch/HEAD/status。
- [x] 创建新 goal 和准确基线的独立 worktree，读取最终报告、分类、追踪、历史终审。
- [x] 核验新 checkout 与历史源码/模型 SHA 的字节和换行差异，记录工具路径（3源码+65模型输入仅CRLF差异；原候选118哈希全部匹配）。
- [x] 离线冻结锁文件安装依赖，完整 pnpm test（35文件/636测试）和 pnpm build（tsc/Vite/PWA）保存基线日志，均exit0。

### Task 1: sync/G27 — 缺行 upsert 的来源

**Files / Interfaces:** `src/db/outbox.ts`、`src/db/repo.ts`、`src/db/sync.ts` 的 enqueue/repush/payload；`tests/sync-ack.test.ts` 与独立调查 fixture。

- [x] 搜索全部生产入队/删行调用，区分无生产 caller 的 enqueueAllLocal/afterMerge。
- [x] 运行正常 save/delete 与 apply→业务删除→延迟 repush→下一轮 POST 轨迹，断言未删除的记录不会变 tombstone、合法删除保持 tombstone。
- [x] 按通用契约分类；仅实际未授权删除 RED 才最小修复，并执行全部门禁、独立审查与精确提交。

### Task 2: sync/G19 — 后续页与旧撤销能力

**Files / Interfaces:** `sync.ts` capture/finalize/restore、`remoteOrderUndo.ts`、`useSync.ts`、`tests/remote-order-undo.test.ts`、历史 Task3b review。

- [x] 构造同订单后续 pending/删除/更新页，保留旧通知后执行实际 restoreLocalSnapshot，检查拒绝与账本不变。
- [x] 观察旧 capability 的 UI；若只是安全拒绝且涉及提示策略，交用户裁定。
- [x] 分类并按通用契约验证/审查/提交。

### Task 3: sync/G33 — resume 失败后 UI

**Files / Interfaces:** `syncReconnect.ts` confirm/prepare、`syncControl.ts` resume、`SyncPanel.tsx`、reconnect/reconcile 测试、历史 Task4d review。

- [x] 在本地 union 提交后、resume CAS 前注入真实 generation 变化，复用旧 token 与新 preview/choice 各走一遍。
- [x] 核验暂停状态、选择界面和是否能继续；按通用契约处置。

### Task 4: sync/G39 — hook 状态投影

**Files / Interfaces:** `useSync.ts` refresh/catch/finally、status UI、实际 hook/browser fixture。

- [x] 记录异步 refresh 和 success/failure/control 事件，尝试旧 error/control 晚到覆盖的最小轨迹。
- [x] 对可见反馈、持久错误与后续操作作断言，按通用契约处置。

### Task 5: sync/G40 — PostgREST 错误回退

**Files / Interfaces:** `sync.ts` rest/missingColumns/pull fallback、`tests/sync-cursor.test.ts`、兼容错误 fixture。

- [x] 用真实格式缺列/其他列、网络、鉴权、server错误响应测试实际 payload/请求/失败与保留队列。
- [x] 不捏造真实服务器已验证；无 contrary 证据仅排除已检查反例并记录外部界限。

### Task 6: sync/G6 — 冲突历史

**Files / Interfaces:** save/load/adopt conflicts、Settings 冲突列表、inbound tests。

- [x] 制造 equal-time conflict→较新版本收敛→读取历史并尝试采纳，核验快照与账本变化。
- [x] 把历史保留/待办语义的实际后果交用户裁定；按决定保留策略或 TDD 修复。

### Task 7: sync/G28 — 多标签诊断 blob

**Files / Interfaces:** warn writers/localStorage/readers、同步 lease。

- [x] 先检查五个 writer 是否被共享 IDB lease 串行化，再尝试两个隔离 realm 的 read-modify-write 交错。
- [x] 区分账本权威与诊断损失；确认可见影响后询问保留要求，不擅加诊断事务协议。

### Task 8: sync/G32 — 重连清理范围

**Files / Interfaces:** reconnect 清理、dataRecovery 清理、knownIds/warn 与 badge 读取路径。

- [x] fixture 在旧 scope 留诊断/已见ID，重连新 scope 后核验提示和业务状态。
- [x] 对通知历史重置提交具体策略问题，再按通用契约处置。

### Task 9: extra/C3 — toast action 替换

**Files / Interfaces:** `AppShell.tsx` toast hook/action、全部生产 callback、native browser fixture。

- [x] 搜索真实 callback，尝试同步 replacement 和异步 replacement，区分人工组件 harness 与产品可达路径。
- [x] 仅真实可达丢失且语义明确才修复；有策略歧义先询问。

### Task 10: extra/C4 — 数量 box pointer/blur

**Files / Interfaces:** `RecordLineCard.tsx`、`useRecordDraft.ts`、数量手势 browser fixture。

- [x] 执行正常/空/0/正数输入→box 点击的真实 pointer/blur 序列，断言最终 draft 与实际订单数量。
- [x] Chromium/mobile emulation 不作实体 iOS 证明；无设备则保留具名设备验收项。

### Task 11: extra/C5 — 商品保存期间离开

**Files / Interfaces:** `kit.tsx` ProductForm、`ProductsPage.tsx`、repo 产品写入、慢 native IDB browser fixture。

- [x] 用真实写锁延迟保存，关闭 A、打开 B 并尝试归档/删除，观察持久行、B 编辑器与通知。
- [x] 按实际反例和通用契约处置；不顺带重构商品生命周期。

### Task 12: extra/C6 — 设置加载失败

**Files / Interfaces:** `SettingsPage.tsx` snapshot/conflict loader、备份库与冲突 API。

- [x] 注入只读失败，观察空列表、错误反馈和重试路径；确认账本/备份没有被清空。
- [x] 向用户呈现错误与空状态策略选项，按决定处置。

### Task 13: 集成与最终交付

- [x] 每项更新唯一分类、状态机追踪与 task report；4个外部项列出隔离 HTTP/SQL/native-crash 验收条件。
- [x] 完整 pnpm test / pnpm build；每个受影响 TLC 配置通过 `formal/tla/run.ps1` 并要求实际动作覆盖；模型输入冻结核验。
- [x] 独立整分支 review；确认缺陷若修复必须重新独立 scoped review。
- [x] 更新最终报告与 handoff；精确 stage/commit，保留所有历史、基线和新证据，不合并、不 push、不 deploy。
