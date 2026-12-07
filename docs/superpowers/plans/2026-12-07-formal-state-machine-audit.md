# 隐式状态机审计与 TLA+ 穷举验证实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为项目中已盘点的隐式状态机建立可重复运行的有限 TLA+/TLC 模型，逐个核实反例、用真实回归测试修复确认的逻辑漏洞，并交付完整范围与验证边界报告。

**Architecture:** 将模型拆成可组合的小状态机：业务账本/FIFO、outbox/增量同步、租约与恢复重连、UI 草稿/提交。每个模型保留真实并发窗口和事务边界，以有限配置穷举安全性质；TLC 反例先映射到真实代码与执行轨迹，再决定是否修复。共享 TLC runner、性质追踪表和最终报告作为跨子项目接口。

**Tech Stack:** TLA+ / TLC 2.19（Java 21，本地工具，不进入产品依赖）；现有 React 18、TypeScript、Dexie/IndexedDB、Vitest/fake-indexeddb、Playwright。

**Spec:** [2026-12-06-formal-state-machine-audit-design.md](../specs/2026-12-06-formal-state-machine-audit-design.md)

## Global Constraints

- 只在 `F:\AIXM\烟花爆竹\.agents\worktrees\opening-stock-carryover` 隔离 worktree 工作；根工作区未跟踪文件保持原样，不 stage、不清理。
- 不访问或写入真实账本，不执行生产 SQL，不 push，不 deploy。
- Java/TLA+ 只作为本地形式化工具，不加入应用运行时 dependencies；runner 通过参数或环境变量取得 Java/JAR 路径，不硬编码 `E:\tools`。
- 有限模型只证明其有限常量域与转移定义；每个模型必须说明状态空间边界、假设、抽象和未覆盖输入。
- **拒绝 vacuous pass：**每个 cfg 除不变量外，必须有非空初态、规定关键动作至少发生一次的 action coverage/trace assertion，并记录生成/不同状态数；“修复后”cfg 不得把风险转移简单禁用。合法终态需显式建模完成标记/终态动作；不得为了避免预期终态 deadlock 而全局关闭 deadlock 检查。
- 每个 TLC 反例先转成真实代码层回归序列。未在真实测试或审查中确认的反例不得自动记作产品 bug。
- 真实 bug 修复必须 TDD：先写实际 Vitest/Playwright RED，再修复，再跑 focused、完整测试、构建和相关 TLC configs。
- 异步 liveness 单独报告并明确 Fairness 假设；无 Fairness 的 Spec 不宣称最终进展。
- 既有 best-effort 快照语义、零成本结转时间边界、旧客户端升级前提等已批准业务决策需保留；改变产品策略前标记为需产品决定。

## Review Focus

1. **跨事务读改写窗口：**结账、重开/补记、开新场次、删除批次前的守卫与提交间插入写操作；用户预期是提交后状态与其快照/保护条件一致。归属任务 1、2。
2. **同步写成功但确认失败：**HTTP POST、outbox revision 更新/ack、pause 或 lease 失效之间交错；用户预期是不能丢新 revision，也不能把失败说成确认。归属任务 3。
3. **分页与恢复游标跨状态：**被 pending/invalid 跳过的行、capped replay、clear/reset、跨标签页中断；用户预期是可重试或显式阻塞，游标不能无恢复路径地越过。归属任务 3、4。
4. **恢复/重连的两阶段提交：**本地 DB 事务与 localStorage/远端配置副作用之间 crash、storage error、generation 变化；用户预期是失败后可继续/重试，不会形成不可识别的半完成状态。归属任务 4。
5. **草稿身份与重复动作：**多场次切换、new/edit/patch 缺少目标身份、两个组件/标签页并发保存；用户预期是草稿写入原目标，重复操作不制造不同 UUID 的重复业务行。归属任务 5。

---

## 子项目与文件边界

本计划由四个模型子项目组成；每个产物可独立 TLC 检查与复审，最后由集成任务建立跨边界性质与 traceability。

| 子项目 | 主要代码 | 模型文件前缀 | 真实测试归属 |
|---|---|---|---|
| A. 本地账本、场次、订单、FIFO | `src/db/repo.ts`, `src/db/calc.ts`, `src/db/sessionLogic.ts` | `Session*`, `Inventory*` | `tests/repo.test.ts`, `tests/calc.test.ts`, `tests/session.test.ts` |
| B. Outbox、推送/确认、增量 pull/replay | `src/db/outbox.ts`, `src/db/sync.ts` | `Outbox*`, `Pull*` | `tests/outbox.test.ts`, `tests/sync-ack.test.ts`, `tests/sync-cursor.test.ts`, `tests/sync-inbound.test.ts` |
| C. Lease、protocol、clear/recovery/reconnect | `src/db/syncControl.ts`, `syncProtocol.ts`, `syncReconnect.ts`, `syncReconcile.ts`, `dataRecovery.ts` | `Lease*`, `ClearRecovery*`, `Reconnect*` | `tests/sync-control.test.ts`, `tests/clear-cloud.test.ts`, `tests/data-recovery.test.ts`, `tests/sync-reconnect.test.ts` |
| D. UI editor、draft、提交/关闭操作 | `src/ui/recordDraft.ts`, `useRecordDraft.ts`, `RecordEditor.tsx`, `AppShell.tsx`, `App.tsx`, `CloseSessionFlow.tsx`, `PurchasePage.tsx`, `StockPage.tsx` | `Draft*`, `UiCommit*` | 对应 Vitest；若只可经浏览器触达则新加 `scripts/e2e-state-machine-*.py` |

共享/新建文件：

- `formal/tla/README.md` — 工具版本、变量语义、有限域、建模边界、运行方法。
- `formal/tla/run.ps1` — 接收 module/config/Java/JAR 参数；输出 TLC 完整日志、退出码、state count；buggy cfg 的预期 violation 由调用方显式指定预期 invariant 名并校验 TLC 日志；fixed cfg 解析 `-coverage` 输出验证指定 action 至少一次，未覆盖则失败；不得隐式吞掉反例或覆盖已有日志。
- 每个模型单独 `.tla` 与符合 TLC CLI 的 `.cfg`；模块名必须与文件名一致（顶层分隔符为 `====`），TLA 常量替换使用合法 cfg 语法；每个 Buggy/Fixed action set 明确列入对应 `Next`（不能只留一个没有 Init-reachable predecessor 的 action）。多个配置不能依赖 shell 中未记录的常量。
- `.superpowers/formal/state-machines-repo.md`, `state-machines-sync.md` — 只修正已被代码复核的陈旧描述；保留 gap ID 并在 traceability 中记录状态。
- `.superpowers/formal/traceability.md` — 状态机/源行 → TLA 变量与 action → 不变量 → TLC 配置/反例 → TS 测试 → 修复 commit。
- `docs/superpowers/reports/2026-12-06-formal-state-machine-verification.md` — 总报告。
- 每个真实修复只动对应 source/test 白名单；模型/测试/修复按子项目分 commit，禁止一次性大改。

## Task 1: TLC runner 与非空模型门禁

**Files:**
- Create: `formal/tla/README.md`
- Create: `formal/tla/run.ps1`
- Create: `formal/tla/tests/test-runner.ps1` 及最小 TLC 正/负 fixture；验证 verifier 不吞解析失败、错误 invariant、缺失 action coverage。
- Create/replace: `formal/tla/SessionClose.tla`, `SessionClose_buggy.cfg`, `SessionClose_fixed.cfg`
- Create/replace: `formal/tla/BatchDelete.tla`, `BatchDelete_buggy.cfg`, `BatchDelete_fixed.cfg`
- Optionally create: `formal/tla/SessionCreate.tla` + configs if Task 2 confirms the existing ensure-open-session race has a user-visible reachable trace.

**Interfaces:**
- Consumes: Java 21 executable path, `tla2tools.jar` path, one model/config pair.
- Produces: runner parameters `-Model`, `-Config`, `-Java`, `-TlaJar`, `-OutDir`, optional `-ExpectViolation <invariantName>`; unexpected TLC invariant failure, wrong/missing expected violation, parser/config/runtime error each exit nonzero; only the explicitly named expected invariant violation returns the configured expected-counterexample status; logs include tool version, raw TLC exit code and state counts.

- [ ] **Step 1: 修正结账模型并让 buggy 配置真实可达结账读阶段**

  模型需记录 `phase ∈ {idle, closing, patching}` 和 `snapshot`。`Atomic=FALSE` 时 `CloseRead` 必须可达；`AddOrder` 可在 `phase=closing` 发生；`CloseCommit` 写读阶段的 `snapshot`。`Atomic=TRUE` 时以原子 `CloseAtomic` 代替两个阶段动作（不是禁用 CloseRead 后仍沿用原 Spec）。`Next` 必须明确包含对应配置选用的动作，且 fixed config 中以可达的 `PatchAtomic` 替换 `PatchRead/PatchCommit`，不得只禁用 `PatchRead` 而令 patch action 全部不可达。Buggy 与 fixed config 都须证明订单增加路径、结账路径、补记路径至少各有一个成功状态，而不是靠禁用整类业务转移过 invariant。使用有限订单/补记 ID 或 `MaxPatches` 常量限制计数；不能保留无界补记循环。buggy 检查提前遇到反例时，可另设仅移除预期失败 invariant 的 coverage-only 配置跑完成功路径，不把该覆盖运行称为不变量证明。fixed 模型此时仅是待 Task 2 实现的候选原子设计，不能宣称现有产品已被修复。

- [ ] **Step 2: 增加模型门禁，证明 buggy 有反例、fixed 核心路径可达**

  Run: `formal/tla/run.ps1 -Model SessionClose -Config SessionClose_buggy.cfg ...`
  Expected: 返回 invariant violation，轨迹为 `CloseRead → AddOrder(o1) → CloseCommit`。

  Run fixed config；要求 `InvSummaryCoversOrders` 通过，TLC `-coverage 1` 输出对 `CloseAtomic`、`PatchAtomic`、`AddOrder` 各至少 1 次转移覆盖，且状态数 > 初态、`summaryOrders` 至少有一条非空可达状态。不能只用固定 seed 或关闭 deadlock/错误处理来制造绿灯。

- [ ] **Step 3: 修正批次删除模型并验证检查/删除竞态**

  buggy config 保留 `DeleteCheck` 与 `DeleteCommit` 中间可 `Sell`，TLC 反例为先检查满量、再卖出、再删除。
  fixed config 将校验与删除表示为一个原子 `DeleteAtomic`；`InvDeletedNeverSold` 通过并且 TLC 证明 `DeleteAtomic` 与 `Sell` 成功路径均实际可达。固定配置需包含 non-deleted/consumed 与 delete-success 的覆盖，以证明 guard 两侧都进入过，而不是仅从初态一直停留。

- [ ] **Step 4: 编写通用 runner 并自测故意失败配置**

  Runner 每次写到独立输出目录；传入错误路径/缺文件时清楚失败；buggy 配置预期 TLC violation 应能由 `-ExpectViolation` 显式标成“预期反例”，但不能掩盖 parse/runtime error。输出保存 TLC 版本、cfg 名、原始日志、exit code 与状态计数。

- [ ] **Step 5: 运行 A 子项目所有 configs，记录状态数并提交模型框架**

  Run: `formal/tla/run.ps1 -Model SessionClose -Config ...` 与 `BatchDelete` 所有 configs。
  Expected: buggy configs 各有预定反例；fixed configs 无 violation 且 coverage 非空。形成 `formal/tla/results/` 初始 machine-readable 摘要。

## Task 2: 本地业务账本与 FIFO 模型

**Files:**
- Create: `formal/tla/InventoryFifo.tla` + configs
- Test: `tests/repo.test.ts`, `tests/calc.test.ts`, `tests/session.test.ts`, `tests/merge.test.ts`
- Modify: 经确认后对应 `src/db/repo.ts`, `src/db/calc.ts`, `src/db/sessionLogic.ts`, `src/db/merge.ts`

**Interfaces:**
- Consumes: Task 1 runner。有限常量：2 devices、≤2 sessions、≤2 products、≤2 batches、≤2 orders、qty ∈ `0..2`；分别配置 UTC 同时刻/先后次序与 opening/purchase origin。
- Produces: FIFO 的 `remainingByBatch`, `costByOrder`, `uncoveredByOrder` 抽象状态；操作 `AddOpening`, `AddPurchase`, `Sell`, `Void`, `DeleteBatch`, `Close`, `Reopen`, `Patch`, `UndoPatch`。

- [ ] **Step 1: 以清单中的真实守卫写最小业务模型**

  FIFO 每条线按 order instant 排序；opening 只在 `orderInstant > createdInstant` 可见；批次 key 保持 `receivedAt → normalized createdAt → id`；调整只影响 inventoryMap 不影响 FIFO。

- [ ] **Step 2: 检查 opening/FIFO/库存不变量和边界配置**

  Invariants：`0 ≤ remaining ≤ qty`；删除条件必须等价于剩余全量；voided 不消耗 FIFO；opening 不能改变生效前/equal sales cost；opening 后优先于后续采购；总库存派生式与 signed adjustment 一致。
  Config 包括正/负 timezone offset 的等时、早于、晚于；配置实际让 FIFO 对至少一个订单和批次执行分配。

- [ ] **Step 3: 对清单候选 G8/G17 等写真实代码复现测试**

  按 `.superpowers/formal/state-machines-repo.md` 的 G1–G24 清单逐项登记 `confirmed / artifact / accepted / unverified / open`，先对高影响候选写实际 repository/sync/UI 回归：`patchedCount` reopen/undo、并发 ensure-open、close/save guard、summary freshness、undoPatched identity、adjustment finite/sign、limbo session、batch-delete race。由 merge 测试核查 summary consistency 与 incoming void 状态；UI 子项目核查 cross-device reopen scope、new-draft target identity 和 double submit。另测 opening 的严格 UTC instant 与 remote origin transition。仅确认可达且违反已批准性质者登记为 Confirmed bug；TLC 模型 artifact 不改产品代码。

- [ ] **Step 4: 逐个修复确认的 business defects 并回归**

  每一个 bug 独立 RED/GREEN；修复需保证业务记录 + outbox 原子，outbox 入队失败时业务事务回滚。调整符号与 type 允许域须按 UI/remote schema 现状精确确认，不能从模型推断新增业务规则。

- [ ] **Step 5: 运行 business focused tests + InventoryFifo 所有 TLC configs，提交**

  Run: `pnpm exec vitest run tests/repo.test.ts tests/calc.test.ts tests/session.test.ts` + TLC runner；Expected 全部 PASS（buggy configs 仍报告归档的预期反例，fixed configs 全绿且覆盖非空）。

## Task 3: Outbox 推送确认与增量 pull/replay 模型

**Files:**
- Create: `formal/tla/OutboxPushAck.tla` + configs
- Create: `formal/tla/PullReplay.tla` + configs
- Test: `tests/outbox.test.ts`, `tests/sync-ack.test.ts`, `tests/sync-cursor.test.ts`, `tests/sync-inbound.test.ts`, `tests/mock-supabase.test.ts`, `tests/mock-rpc.test.ts`
- Modify: 经确认后 `src/db/outbox.ts`, `src/db/sync.ts`

**Interfaces:**
- Consumes: Task 1 runner；有限 outbox record IDs `{a,b}`、revision `{r0,r1}`，远端时间 `(ts,id)` 小域，page size 抽象为 1/2。
- Produces: 动作 `Enqueue`, `PushSnapshot`, `PostSuccess`, `LocalRewrite`, `Ack`, `PullPage`, `Apply`, `AdvanceCursor`, `ReplayStart`, `ReplayResume`。

- [ ] **Step 1: 建模 push 网络往返中的新 revision 更新**

  保留队列快照、server ack 结果与当前 outbox revision 三个分离变量；性质：`Ack(sentRevision)` 不能删除不同的 current revision；业务值写入和新 outbox revision 同一原子 action。

- [ ] **Step 2: 建模 cursor / applied / pending / invalid / replay 的页边界**

  模型显式区分远端 page 行、已 applied、被 pending/invalid 跳过、cursor、重叠窗口和 capped replay cursor。检查“cursor 不越过无重试路径的 unapplied row”或把明确 retry/replay obligation 编码为 temporal property。

- [ ] **Step 3: 运行 buggy/fixed configs，并将 G-1、G-4、G-5、G-10、G-11、G-12、G-23 等假设逐条分类**

  每个 gap 对应模型不变量/trace；TLC 反例需用 `tests/mock-supabase.test.ts` 或现有 sync harness 复现。不得仅因文档列为 gap 即视为已确认。

- [ ] **Step 4: TDD 修复确认的 outbox/cursor bug**

  只改同步语义和对应回归；保留 local-first、legacy payload fallback、clearEpoch 和现有 pending/unknown kind 协议。

- [ ] **Step 5: 运行相关 sync focused tests + TLC 全配置，提交模型/修复**

  Run: `pnpm exec vitest run tests/outbox.test.ts tests/sync-ack.test.ts tests/sync-cursor.test.ts tests/sync-inbound.test.ts tests/sync-parent-pages.test.ts`。
  Expected：所有实际用例通过；buggy模型反例已归档；fixed模型完成指定 action coverage。

## Audit extension Task 4a: Native Dexie version / pre-upgrade snapshot

This source-only audit task was added after native-browser evidence found a real omission. The original plan's claim that backup/native schemas were already covered is superseded for this sub-gate.

**Files:**
- Model: create `formal/tla/BootUpgrade.tla` and buggy/fixed configs.
- Source: modify only `src/db/backup.ts`.
- Tests: extend `tests/backup.test.ts` with a true native IndexedDB v7/native70 fixture; preserve the existing v2/native20 fixture and migration-required behavior.
- Report: `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4a-report.md`.

- [ ] **RED:** Build database at native IndexedDB version 70 with v7-compatible stores/indexes, bound sessionIds and `sessionsMigrated='1'`; call `snapshotBeforeOpen()` before Dexie opens it. Assert snapshot exists with schemaVersion70 and exact pre-upgrade rows. Run before source fix; failure must show current native70 compares above logical `SCHEMA_VERSION=8` and returns no snapshot.
- [ ] **GREEN:** Convert native Dexie version to logical units (`version / 10` or an equivalent documented helper) before comparing to `SCHEMA_VERSION`, without changing reported `SnapshotBeforeOpenResult.version` native units. Preserve migration-needed fallback even when logical schema is current.
- [ ] Run backup focused tests, native-browser probe if the existing isolated harness supports it, all existing backup/recovery tests, TLC buggy/fixed with `BootUpgrade` nonzero source actions. No hardcoded external path or new dependency.

## Audit extension Task 4b: Seed writes during sync maintenance

**Files:**
- Model: create `formal/tla/MaintenanceSeed.tla` and bounded configs.
- Source: modify only `src/db/seed.ts`.
- Test: create `tests/seed.test.ts` (or use existing exact seed test file if discovered).
- Report: `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4b-report.md`.

- [ ] **RED:** Inside real `runMaintenance('formal-fixture', async () => seedIfEmpty())`, expect `SYNC_MAINTENANCE`, with products/settings/outbox unchanged; verify current source unexpectedly seeds 8 products and outbox rows while maintenance=true.
- [ ] **GREEN:** Call `assertWritable()` before the txn and again inside the existing `products/settings/outbox/syncMeta` transaction. Preserve seeded marker, fixed sample IDs, repeat/StrictMode idempotency and existing outbox atomic rollback.
- [ ] Model maintenance owner/maintenance row versus seed start/read/commit; show buggy seed writes during maintenance, fixed seed rejected and normal post-maintenance seed succeeds. Run focused + full test suite and TLC configs.

## Audit extension Task 4c: Raw backup validity and session-only summary import

User has explicitly chosen: reject the whole malformed backup and preserve local data for unknown `Session.status` or a `closed` session missing/invalid `closedAt`; valid v1 backup with omitted `sessions` remains supported. Do not synthesize historical values.

**Files:**
- Create pure `src/db/backupValidation.ts` (avoid runtime import cycle); call from `parseBackup`, direct `importMerge`, and `restoreLocalBackup`/snapshot restore before recovery snapshot/replacement side effects.
- Modify `src/db/merge.ts`, `src/db/dataRecovery.ts` only as needed.
- Test `tests/merge.test.ts`, `tests/data-recovery.test.ts`, `tests/backup.test.ts`.
- Optional finite `formal/tla/RecoveryInput.tla` if it models a real validation-before-replacement transaction boundary.

- [ ] **RED:** Raw JSON malformed sessions plus `Infinity` numeric row via `1e999`; run parse/import/direct-restore paths and show malformed rows are accepted or destructive restore starts. Before-state across all business tables, outbox and sync control must be snapshotted.
- [ ] **GREEN:** Validate entire backup before import transaction or maintenance/recovery snapshot. Invalid backup rejects with actionable error; original local tables/outbox remain byte-identical and no destructive side effect begins. Preserve supported v1 omitted collections and missing legacy `patchedCount` default.
- [ ] Recompute closed summary from actual union when a session-only winner is imported, even if no ledger rows were newly added; canonical no-op must preserve existing session/outbox. Do not alter append-only ledger/header policy or lifetime `patchedCount` semantics. Add tests for stale incoming summary and repeat import no churn.
- [ ] Run focused + full tests/build; report any raw numeric domains intentionally not covered separately.

## Task 4 (original): Lease / clear-cloud / local recovery / reconnect 模型

**Files:**
- Create: `formal/tla/SyncLease.tla` + configs
- Create: `formal/tla/ClearRecovery.tla` + configs
- Create: `formal/tla/Reconnect.tla` + configs
- Test: `tests/sync-control.test.ts`, `tests/clear-cloud.test.ts`, `tests/data-recovery.test.ts`, `tests/sync-reconnect.test.ts`
- Modify: 经确认后 `src/db/syncControl.ts`, `src/db/syncProtocol.ts`, `src/db/syncReconnect.ts`, `src/db/syncReconcile.ts`, `src/db/dataRecovery.ts`, `src/db/sync.ts`
- Test: 相关 baseline/reconcile 回归允许使用 `tests/sync-reconcile.test.ts`

**Interfaces:**
- Consumes: Task 1 runner；最多 2 个 lease owner、generation `{0,1,2}`、2 clear operation ids、2 recovery tokens、2 sync scopes。
- Produces: actions `Acquire`, `Heartbeat`, `Pause`, `Resume`, `Expire`, `Release`, `MarkClear`, `DropPreClearOutbox`, `ApplyTombstone`, `RecoverReplace`, `CleanupRecovery`, `PreparePreview`, `Choose`, `Confirm`, `ReconcileBaseline`。

- [ ] **Step 1: 建模 lease/generation/fence 与多标签页交错**

  检查 paused/maintenance 与 owner/expiry 组合，验证 lease 失效后旧 owner 不能写、pause/maintenance 不允许越过 final assert。真实时间以 bounded ticks/expiry phases 抽象，不能把 lease 和 heartbeat 设成同一 atomic action。

- [ ] **Step 2: 建模 clear-cloud 和本机清空/恢复 marker**

  clear marker、clearEpoch、operationId、pre-clear queue drop、local replacement 与 recovery cleanup 为不同变量。检查崩溃/重试位置上的“不把旧账本重新推到新 epoch”“旧 cleanup 不得删除新 marker”。

- [ ] **Step 3: 建模 reconnect preview/confirm/reconcile**

  预览 token 绑定本地/远端指纹与 generation；在 preview 后允许本地变化、远端变化、pause generation 改变、配置存储失败。检查 stale preview 不提交、每个 different group 恰有合法选择，失败后状态可再次预览或继续完成。

- [ ] **Step 4: 运行各 buggy/fixed configs，并将清单 G-2/G-3/G-13… 等对应反例映射到真实测试**

  至少对 reconnect baseline 过期、recovery marker token ownership、clear marker 与 outbox drop 的 crash gap、localStorage failure 分别给出配置/性质或标记不在模型范围内的原因。

- [ ] **Step 5: TDD 修复经真实 harness 复现的高置信度错误**

  用现有 fake fetch/fake indexeddb 控制暂停、storage exception、replay 与 crash phase；不能为通过模型而悄悄删除维护/恢复保护或降低清账安全性。

- [ ] **Step 6: 运行该任务 focused suites + 全部 Lease/ClearRecovery/Reconnect TLC configs，提交**

## Task 5: UI 草稿身份和提交动作模型

**Files:**
- Create: `formal/tla/DraftLifecycle.tla` + configs
- Create: `formal/tla/UiSubmit.tla` + configs
- Create: `tests/recordDraft.test.ts`（当前没有专用草稿逻辑单测）
- Test: `tests/session.test.ts`; browser-reachable UI states use existing `scripts/e2e-opening-stock.py` patterns or a narrowly scoped `scripts/e2e-state-machine-draft.py` only if no existing script can prove the transition
- Modify: 经确认后 `src/ui/recordDraft.ts`, `src/ui/useRecordDraft.ts`, `src/ui/RecordEditor.tsx`, `src/ui/AppShell.tsx`, `src/App.tsx`, `src/ui/CloseSessionFlow.tsx`, `src/ui/pages/PurchasePage.tsx`, `src/ui/pages/StockPage.tsx`

**Interfaces:**
- Consumes：Task 1 runner 和 repo mutator contract。
- Produces：`mode ∈ {new,edit,patch}`、`targetId`、`draftTargetId`、`dirty`、`valid`、`saving`、`persistedDraft` 的生命周期动作。

- [ ] **Step 1: 建模草稿恢复、目标切换、gift/amount/quantity 与持久化**

  范围包括 new/edit/patch key、session/order identity、load/flush/discard/recovery draft。检查保存不会把 A 场草稿写入 B 场；gift toggle、未完成输入、flush debounce 和卸载交错不丢数据/不改用户确认过的数量金额。

- [ ] **Step 2: 建模双击/多个挂载实例触发的保存**

  两个 submit action 可在 React state rerender 前发生；检查一份用户动作最多创建一条新 order/batch，或明确把“UI 防抖”与“仓库幂等”责任分离并通过测试锁定。

- [ ] **Step 3: 将清单 G-13/G-14/G-16 等候选分别转成 TS/浏览器反例**

  只修复实际可达并违背已确认产品语义的情况。产品允许的跨日 session merge、负库存、价格手改、同步前离线保存必须作为合法转移，不得错误禁用。

- [ ] **Step 4: 运行 draft/UI focused tests + TLC configs；对真机尺寸浏览器 flows 运行 Playwright**

## Task 6: 跨模型 traceability 与最终穷举验收

**Files:**
- Modify: `.superpowers/formal/state-machines-repo.md`, `.superpowers/formal/state-machines-sync.md`（仅核实过的陈旧描述）
- Create/modify: `formal/tla/README.md`, `formal/tla/run.ps1`, `formal/tla/results/summary.json`, `.superpowers/formal/traceability.md`
- Create: `docs/superpowers/reports/2026-12-06-formal-state-machine-verification.md`
- Test/run: 所有 TLA cfg、`pnpm test`, `pnpm build`

**Interfaces:**
- Consumes：Tasks 1–5 的模型、真实回归和修复 commit。
- Produces：可复跑的每模型命令/配置矩阵，逐项 gap 状态：`confirmed-fixed`, `model-artifact`, `accepted-policy`, `unverified-external`, `open`；最终 `open` 必须是明确可接受的剩余风险，不得静默遗失。

- [ ] **Step 1: 对 32 个状态机逐项做模型覆盖映射**

  每个状态机有 TLA module/property 或未建模原因；每条 gap 有结论、证据链接、测试/反例链接。

- [ ] **Step 2: 全量重跑 runner 所有 cfg**

  每个 fixed cfg exit 0、无 invariant violation、初态唯一/非空、要求的关键 action coverage > 0；每个故意保留的 buggy cfg 用 `ExpectViolation` 检查到预期 property id。所有模型 logs/results 留档。

- [ ] **Step 3: 运行全项目验证**

  Run: `pnpm test`
  Expected: 所有 Vitest 通过且无 skip。

  Run: `pnpm build`
  Expected: `tsc --noEmit` 与 Vite build exit 0。

  Run: PowerShell 执行 `formal/tla/run.ps1` 全 cfg。
  Expected: 固定的所有 configs 完成穷举，状态数和耗时写进结果 JSON；无预期外 violation。

- [ ] **Step 4: 更新总报告与工作边界**

  报告：哪些逻辑被有限状态穷举、参数上限、哪些 UI/浏览器/IDB/network behaviors 由真实测试而非 TLA 覆盖、哪些 external/physical checks 未验证、哪些 defects 修复/拒绝修复及理由。

- [ ] **Step 5: 做最终独立 review 与交付检查**

  确认无新增 dependencies、无真实账本/SQL/push/deploy、根 worktree 未跟踪文件未碰；clean diff check；TLA runner 可从 README 按配置重跑。

## 执行顺序 / review gates

1. Task 1 runner + 两个校正模型。
2. Task 2 本地业务/FIFO。
3. Task 3 outbox/pull。
4. Task 4 lease/clear/recovery/reconnect。
5. Task 5 UI 草稿。
6. Task 6 全域映射、全量重跑、报告和独立 review。

每个子项目在自身 TLC + focused code tests + 必需真实修复后结束一次 commit/review gate；发现的 Confirmed bug 同一子项目修复，不另起无上限的自动重构。任务顺序用于共享 runner/interface 与减少并发写冲突；若某一子项目确认大量跨任务耦合，先更新本计划和 traceability，不并行修改同一 source 文件。
