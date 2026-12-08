# Formal Task 4d control-plane report

## Scope / result

Implemented within the assigned control-plane boundary: `src/db/syncReconcile.ts` and `src/db/syncReconnect.ts`, their two focused test files, and bounded `SyncLease`, `ClearRecovery`, and `Reconnect` TLC models/configs. No change to `sync.ts`, `dataRecovery.ts`, outbox, repository/UI source, schema, RPC/SQL, dependencies, production data, or remote deployment.

## Source findings and behavior

- G2 was reachable: reconnect baseline generation validation ran before the network `try/catch`, so after pause/resume the operation was rejected but did not persist a diagnostic pause. The retained baseline suppressed clear-marker scanning, leaving sync repeatedly blocked with no auto-retry or ordinary UI recovery.
- Generation/scope/shape baseline validation now raises a typed refusal that is handled before returning from the reconcile attempt. A still-current lease is checked and the pause committed in the same `syncMeta` transaction; sync is disabled as a secondary gate. The existing UI sees the non-user pause and exposes “准备重连”. If localStorage throws, the durable pause still stands.
- Reconfirmation obtains fresh remote/local snapshots and fresh explicit group choices. Existing local data, queue and old baseline remain on refusal. If the old baseline already had a frozen `sentPayload`/`sentRows`, the confirmation transaction archives that immutable operation request under `reconnect-operation:<scope>:<operationId>` before replacing/deleting the active baseline. This preserves evidence without retrying/rewriting an operation whose remote outcome may be unknown.
- A successful same-scope confirmation atomically invalidates only `clear-replay:<scope>` and `pull-scan:<scope>` alongside its existing binding/union commit. Other scope rows and unknown clear receipts survive. A deterministic `syncMeta` delete hook throws on `reconnect-recovery:<scope>` after both scan/replay deletes have executed; the transaction rolls those deletes back, and the test verifies the exact rows remain.
- Recovery cleanup’s marker read/check/delete and reconnect’s clear binding/finalization/completion deletion remain atomic as source already implements; no intra-transaction interleaving was modeled. Backup snapshot failure remains before the replacement commit. A server-accepted HTTP request is not undone by local fencing.

## TDD evidence

RED: `formal/tla/results/task-4d-red.log`, command `pnpm exec vitest run tests/sync-reconcile.test.ts tests/sync-reconnect.test.ts -t 'stale generation|confirmed same-scope'`. Expected failures: both stale-generation cases left control `paused:false` after throwing; confirmed rebind left `clear-replay:<scope>` present. The sent and unsent baseline variants each failed for the pause behavior.

GREEN/focused initial: `formal/tla/results/task-4d-focused.log`, command `pnpm exec vitest run tests/sync-control.test.ts tests/sync-protocol.test.ts tests/sync-reconnect.test.ts tests/sync-reconcile.test.ts tests/clear-cloud.test.ts`. Result: 5 files, 83 tests passed. After the review corrections, the same focused command again passed 5 files / 83 tests (`task-4d-review-focused-final.log`); the two modified lifecycle regressions also passed separately (`task-4d-review-rollback.log`). The storage-failure test now exercises: confirmation commits DB union/outbox then localStorage throws; durable pause and queue remain; restore localStorage availability; call new `prepareReconnect`; require a fresh explicit group choice; confirm that choice; verify resumed control and cleared disabled flag.

## TLC evidence

Executed TLC 2.19 through `formal/tla/run.ps1` using `E:\tools\jdk-21\bin\java.exe` and `E:\tools\tla\tla2tools.jar`. Fixed configs completed exhaustive checks with default deadlock checking enabled; explicit coverage runs required normal and refusal/retry/cleanup/reconfirmation actions. Summary/logs are under `formal/tla/results/task-4d-fixed/`.

- SyncLease fixed: 220,837 generated / 78,192 distinct states; action coverage includes acquire/read/commit/reject/release/heartbeat/expire/pause/resume/local write/maintenance refusal.
- ClearRecovery fixed: 30,371 generated / 9,988 distinct states; coverage includes pending/send/accept/client refusal/lost response/retry/receipt, backup failure/success, replacement, cleanup retry and clear finalization.
- Reconnect fixed final: 7,110,165 generated / 2,124,860 distinct states. Generations are bounded 0..4, operation IDs 1..3, starting from the ordinary confirmed-baseline state; only one local config-storage failure is admitted. The recovery path consumes a normal fresh preview, choice, confirm (each with the next generation/operation), then successful storage/resume. Monotone `storageFailed` and `reconfirmedAfterStorageFailure` state plus `RecoveryCheckpoint` action coverage requires the ordered sequence, not unrelated action counts; checkpoint coverage is positive (23,650 / 27,772 action counts across TLC coverage sections). Preview/commit records capture compared fingerprints and generation; frozen requests store value+queue revision; archives/completions and actual ACK deletion decisions are checked. The same invariants run in fixed and mutant configs. Explicit preview, ACK-fence, and archive guard-removal mutants each produce their corresponding invariant counterexample. Final raw log/JSON are in `formal/tla/results/task-4d-review-final/` and `formal/tla/results/task-4d-review-mutants/`.
- The lease and recovery mutants and the reconnect refusal mutant in `formal/tla/results/task-4d-mutants/` are intentionally broken proposals, not source defect claims. The review-fix reconnect run additionally checks guard-removal mutants for preview snapshots, lease/revision ACK, and immutable-operation archive under common invariants; selected evidence is in `formal/tla/results/task-4d-review-mutants/`. Split marker cleanup remains only a rejected mutant: source read/check/delete is one syncMeta transaction.
- Models are finite abstractions and do not establish fairness/liveness, actual PostgREST behavior, cross-connection HTTP outcomes, browser storage atomicity, or complete application refinement. No full suite/build was run per assigned scope; lead owns combined verification.

## Changed files

- `src/db/syncReconcile.ts`
- `src/db/syncReconnect.ts`
- `tests/sync-reconcile.test.ts`
- `tests/sync-reconnect.test.ts`
- `formal/tla/SyncLease.tla`, `SyncLease_{buggy,fixed,fixed_coverage}.cfg`
- `formal/tla/ClearRecovery.tla`, `ClearRecovery_{buggy,fixed,fixed_coverage}.cfg`
- `formal/tla/Reconnect.tla`, `Reconnect_{buggy,fixed,fixed_coverage,preview_mutant,ack_mutant,archive_mutant}.cfg`
- selected RED/focused/TLC runner outputs in `formal/tla/results/task-4d-*`, including the final review rerun under `task-4d-review-final/` and expected mutant traces under `task-4d-review-mutants/`

Initial source/model/test deliverables were committed as `b7145d2` (`fix(sync): recover stale reconnect baseline state`). Review follow-up changes to the Reconnect model/configs, storage-failure test, this report, and selected evidence logs were committed as `c3cb98c` (`test(sync): strengthen reconnect recovery model`) with exact `--only` pathspecs. The parent’s staged Task3a `sync.ts` and unrelated UI/repo changes remain untouched. Combined full/build verification remains with lead.
