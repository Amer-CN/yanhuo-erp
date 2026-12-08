## Task 4: Lease / clear-cloud / local recovery / reconnect 模型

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

