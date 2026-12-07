# Formal Task 4d control-plane report

## Scope / result

Implemented within the assigned control-plane boundary: `src/db/syncReconcile.ts` and `src/db/syncReconnect.ts`, their two focused test files, and bounded `SyncLease`, `ClearRecovery`, and `Reconnect` TLC models/configs. No change to `sync.ts`, `dataRecovery.ts`, outbox, repository/UI source, schema, RPC/SQL, dependencies, production data, or remote deployment.

## Source findings and behavior

- G2 was reachable: reconnect baseline generation validation ran before the network `try/catch`, so after pause/resume the operation was rejected but did not persist a diagnostic pause. The retained baseline suppressed clear-marker scanning, leaving sync repeatedly blocked with no auto-retry or ordinary UI recovery.
- Generation/scope/shape baseline validation now raises a typed refusal that is handled before returning from the reconcile attempt. A still-current lease is checked and the pause committed in the same `syncMeta` transaction; sync is disabled as a secondary gate. The existing UI sees the non-user pause and exposes “准备重连”. If localStorage throws, the durable pause still stands.
- Reconfirmation obtains fresh remote/local snapshots and fresh explicit group choices. Existing local data, queue and old baseline remain on refusal. If the old baseline already had a frozen `sentPayload`/`sentRows`, the confirmation transaction archives that immutable operation request under `reconnect-operation:<scope>:<operationId>` before replacing/deleting the active baseline. This preserves evidence without retrying/rewriting an operation whose remote outcome may be unknown.
- A successful same-scope confirmation atomically invalidates only `clear-replay:<scope>` and `pull-scan:<scope>` alongside its existing binding/union commit. Other scope rows and unknown clear receipts survive. An injected enqueue failure proves the invalidation rolls back with the rest of the transaction.
- Recovery cleanup’s marker read/check/delete and reconnect’s clear binding/finalization/completion deletion remain atomic as source already implements; no intra-transaction interleaving was modeled. Backup snapshot failure remains before the replacement commit. A server-accepted HTTP request is not undone by local fencing.

## TDD evidence

RED: `formal/tla/results/task-4d-red.log`, command `pnpm exec vitest run tests/sync-reconcile.test.ts tests/sync-reconnect.test.ts -t 'stale generation|confirmed same-scope'`. Expected failures: both stale-generation cases left control `paused:false` after throwing; confirmed rebind left `clear-replay:<scope>` present. The sent and unsent baseline variants each failed for the pause behavior.

GREEN/focused: `formal/tla/results/task-4d-focused.log`, command `pnpm exec vitest run tests/sync-control.test.ts tests/sync-protocol.test.ts tests/sync-reconnect.test.ts tests/sync-reconcile.test.ts tests/clear-cloud.test.ts`. Result: 5 files, 83 tests passed.

## TLC evidence

Executed TLC 2.19 through `formal/tla/run.ps1` using `E:\tools\jdk-21\bin\java.exe` and `E:\tools\tla\tla2tools.jar`. Fixed configs completed exhaustive checks with default deadlock checking enabled; explicit coverage runs required normal and refusal/retry/cleanup/reconfirmation actions. Summary/logs are under `formal/tla/results/task-4d-fixed/`.

- SyncLease fixed: 78,192 distinct states; action coverage includes acquire/read/commit/reject/release/heartbeat/expire/pause/resume/local write/maintenance refusal.
- ClearRecovery fixed: 11,696 distinct states; coverage includes pending/send/accept/client refusal/lost response/retry/receipt, backup failure/success, replacement, cleanup retry and clear finalization.
- Reconnect fixed: 11,696 distinct states; coverage includes pause/resume, preview/choice/confirm, stale preview, local/remote change, baseline freeze/refusal/lost response/ack refusal, config storage failure and successful reconfirmation.
- Three `*_buggy.cfg` runs are intentionally broken mutant proposals, not assertions about the source. Runner `-ExpectViolation` reports typed expected counterexamples for `InvLeaseCommit`, `InvMarkerOwnership`, and `InvRecoverableRefusal`, in `formal/tla/results/task-4d-mutants/`. In particular, split marker cleanup is *not* a source bug; source read/check/delete is one syncMeta transaction.
- Models are finite abstractions and do not establish fairness/liveness, actual PostgREST behavior, cross-connection HTTP outcomes, browser storage atomicity, or complete application refinement. No full suite/build was run per assigned scope; lead owns combined verification.

## Changed files

- `src/db/syncReconcile.ts`
- `src/db/syncReconnect.ts`
- `tests/sync-reconcile.test.ts`
- `tests/sync-reconnect.test.ts`
- `formal/tla/SyncLease.tla`, `SyncLease_{buggy,fixed,fixed_coverage}.cfg`
- `formal/tla/ClearRecovery.tla`, `ClearRecovery_{buggy,fixed,fixed_coverage}.cfg`
- `formal/tla/Reconnect.tla`, `Reconnect_{buggy,fixed,fixed_coverage}.cfg`
- selected RED/focused/TLC runner outputs in `formal/tla/results/task-4d-*`

Self-review confirmed the parent’s staged Task3a `sync.ts` and unrelated UI/repo changes were not edited or staged by this task. No commit created yet; lead’s instruction requires pathspec-only commit because other workers have staged changes.
