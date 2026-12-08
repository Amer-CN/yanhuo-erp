# Task 4d scoped quality and specification review

Reviewed commit: `b7145d2a54abe79a15f0850be2808cbc6ca331b2` (`fix(sync): recover stale reconnect baseline state`).

**Verdict: needs fixes to the formal evidence and report. No Critical finding and no new confirmed product defect in the two changed source files.** The source fix and recorded regression results support the intended G2 recovery behavior; they do not make the reconnect model's current safety assertions meaningful.

## Scope and method

Read the [control brief](task-4d-control-brief.md), [original Task 4](task-4-brief.md), [implementation report](task-4d-report.md), the sync inventory/triage, exact `git show b7145d2` source/test changes, full relevant source and model bodies, configs, selected committed raw logs and JSON summaries. `git diff b7145d2 --` for the two source files, two test files and three models was empty when checked. Concurrent sync parent/child work and repository/calculation numeric work are excluded.

This review writes only this document. No agents, test jobs, TLC runs, source changes, dependency changes or commits were started. Recorded results below are inspected delivery evidence, not fresh independent execution. Full-suite/build verification remains the lead's responsibility. Untracked earlier model runs and broad generated model directories are not findings against this commit.

## Important findings

### I1 — Reconnect preview/ACK safety is initialized true by construction, not checked against decisions

Location: [Reconnect.tla](../../../formal/tla/Reconnect.tla#L9), especially initialization at line 15 and `InvPreviewSafety` at line 81; all three Reconnect configs include that invariant.

`badPreview` and `badAck` start `FALSE` and are never assigned by any action. Every action updates `s` through `EXCEPT`, preserving those flags. Consequently `InvPreviewSafety == ~s.badPreview /\ ~s.badAck` passes even if a future edit removes the local/generation checks from `Confirm` or the fencing checks from `Ack`. It does not examine a committed preview, generation, frozen queue revision or ACK result. This is a vacuous assertion, distinct from a meaningful common invariant protected by an actual guard.

Related evidence limit: `archive` is updated, but no invariant checks preservation of an unresolved frozen operation when the active baseline is replaced. `requests` is initialized to `[i \in 1..2 |-> 2]` and never updated; it cannot establish request immutability. `completed` is updated by `Confirm` but not `Ack`, and is not used by any invariant. `otherScan` and `unknownClear` are also retained static bits: their invariant is only a frame-preservation abstraction, not a proof of source scope/receipt handling.

**Effect:** a successful exhaustive run earns the actual bounded refusal/bounds assertions, but does not earn preview safety, revision-sensitive ACK safety or archived-request preservation. Source tests and inspection give useful independent evidence; the model currently adds none for these named obligations.

**Correction:** record actual commit/ACK decisions and the relevant snapshots/revisions, and check them with state predicates or history flags assigned from the decision preconditions. Record enough of each operation's frozen request and its archive/completion outcome to check preservation when a new operation replaces it. Keep the predicates identical across mutant/fixed configs, and show an explicitly labeled guard-removal mutant violating the same property. Alternatively remove the misleading safety invariant/claim and explicitly narrow delivered coverage, with lead acceptance of the original Task 4 obligation left open. Do not introduce a false requirement that the remote remain unchanged after the final network read: the source rechecks local state at commit; remote changes after that read remain possible and the conditional reconcile RPC checks its stored snapshot when uploading.

### I2 — Global action coverage does not demonstrate recovery after storage failure, and the bounds suppress that continuation

Location: [Reconnect.tla](../../../formal/tla/Reconnect.tla#L17), `PreparePreview` line 21, `Confirm` lines 31–37, `StorageFailure` lines 40–41, and `Done` line 73. Source comparison: [confirmation and storage/resume](../../../src/db/syncReconnect.ts#L288).

Concrete model path: `Pause` makes `g=1`; `PreparePreview -> Choose -> ConfirmRead -> Confirm` makes `g=2, op=2`; `StorageFailure` returns to idle with `paused=TRUE, diagnostic=TRUE`. `PreparePreview` now requires `g<2`, `Confirm` requires both `g<2` and `op<2`, and ordinary `Resume` requires `~diagnostic`. There is no subsequent fresh preview/confirmation path. `Done` accepts this idle state, so default deadlock checking cannot expose the exhausted recovery path. Positive counts for `StorageFailure`, `PreparePreview` and `Confirm` in separate executions are not a witness that they occur in the required order.

There is also a relevant abstraction mismatch: source diagnostic refusal calls `pauseSync`, which increments generation and clears the lease owner; model `StaleBaseline` merely sets pause/diagnostic bits. The model's G2 reconfirmation fits the small bound partly because that source generation transition is omitted. This should be explicit or modeled with sufficient relational/bounded state; it cannot establish that a stale worker cannot pause a newer generation.

The existing [storage-failure regression](../../../tests/sync-reconnect.test.ts#L213) verifies committed queue plus retained pause, then ends. The new [G2 regression](../../../tests/sync-reconcile.test.ts#L201) verifies a successful reconfirmation after stale-generation refusal, but does not include storage failure. Thus neither the model nor the test currently demonstrates the requested storage-failure-to-fresh-confirmation continuation.

**Effect:** the report can claim storage-failure refusal is explored, but cannot claim storage-failure recoverability is demonstrated. This is a model/test coverage gap, not evidence that the source cannot recover: the source permits another prepare and maintenance acquisition and has no two-generation/two-operation cap.

**Correction:** adjust finite bounds or use an explicitly documented identity-preserving normalization that admits both the actual diagnostic-pause transition and a fresh confirmation after storage failure. Add stateful sequence coverage/witness evidence for failure -> new preview -> confirmation -> successful storage/resume, retaining the old committed local/queue state until confirmation. Extend the focused storage test to restore storage and successfully prepare/confirm again. A terminal stutter may represent an intentional finite boundary, but must not be used to claim that an outstanding in-scope recovery obligation completed. No fairness or eventual-progress theorem is required.

## Minor findings

### M1 — Report contains an incorrect fixed-state count and stale commit status

Location: [implementation report](task-4d-report.md#L25), lines 26 and 42.

ClearRecovery is reported as 11,696 distinct states; the committed final [JSON summary](../../../formal/tla/results/task-4d-fixed/ClearRecovery-ClearRecovery_fixed_coverage-20261207-184333-862.json#L12) and its raw log report **30,371 generated / 9,988 distinct**. 11,696 is the Reconnect count. The report also still says “No commit created yet,” although this review is of commit `b7145d2` containing that report. Correct the count and identify the actual commit, while retaining that combined full/build validation is pending.

### M2 — The claimed invalidation rollback test fails before either invalidation is attempted

Location: [same-scope regression](../../../tests/sync-reconnect.test.ts#L102); source [enqueue](../../../src/db/syncReconnect.ts#L321) and [metadata deletions](../../../src/db/syncReconnect.ts#L349); report line 12.

The test throws from the outbox `creating` hook at `enqueueInTx`, before the two new metadata deletions execute. The preserved rows establish refusal preservation and the successful half establishes scope selection. They do not demonstrate an executed invalidation being rolled back. Source inspection does establish that the deletes share the union transaction.

Correct the report's evidence wording, or inject a deterministic failure after the deletes have run but before transaction commit and assert restoration of the metadata, business rows and queue. This is a test-strength/documentation issue, not a finding that the source transactions are split.

## Source and test assessment

- **G2 async refusal:** [pushReconnectBaseline](../../../src/db/syncReconcile.ts#L58) awaits the inner operation, so the typed rejection from the asynchronous snapshot/freeze path is caught. The wrapper does `assertLeaseCurrent` and `pauseSync` inside one read/write transaction over `syncMeta`. [SyncCoordinator.transaction](../../../src/db/syncControl.ts#L41) joins that ambient transaction. A superseded lease fails before writing the diagnostic pause; the check and pause cannot interleave with a new generation's control transaction. This is source evidence, not a theorem supplied by the current Reconnect model. No new regression specifically schedules a takeover between rejection and the wrapper transaction.
- **Recoverable UI gate:** the durable pause uses a non-user reason. [SyncPanel](../../../src/ui/SyncPanel.tsx#L52) derives `needsReconnect` from that state and its existing buttons route to prepare. If the subsequent disabled-flag write throws, the durable pause already stands; baseline, local business state and queue are retained. The live-query/UI path was inspected, not browser-tested.
- **Fresh choices and actual remote state:** [prepare/confirm](../../../src/db/syncReconnect.ts#L235) read new snapshots, bind the token/choices and revalidate local state within the maintenance transaction. The new sent/unsent tests actually call `confirmReconnect` and `syncNow`; both retain the old evidence on refusal, then select a changed current remote snapshot with explicit choices. The sent variant's mock previously accepts the first request and loses its HTTP response. Replacing the fixture with a later remote edit represents current remote state, not rollback of accepted server work. Local fencing only refuses local commits.
- **Immutable operation archive:** [archive-before-replace logic](../../../src/db/syncReconnect.ts#L325) copies the prior baseline under its scope/operation key before replacing/deleting the active row, rejects an unequal existing archive and keeps all writes in the existing union transaction. The sent test checks exact archived-row equality. Same-operation response-loss retry and newer-local-revision ACK preservation already have focused regressions. The newly added reconfirmation test covers remote-choice deletion of the active baseline; it does not separately execute the archive-plus-new-local-baseline branch or an archive-collision rollback.
- **Same-scope obligations:** only `clear-replay:<preview.scope>` and `pull-scan:<preview.scope>` are invalidated alongside the binding/union commit. The new test verifies both same-scope deletions and exact retention of two other-scope rows plus the unknown clear operation row. It does not clear all metadata. Existing baseline kind/scope checks and archive collision checks fail closed.
- **Existing atomic control/recovery boundaries remain intact:** [recovery cleanup](../../../src/db/dataRecovery.ts#L42) reads the current marker, performs cleanup and deletes it in one `syncMeta` read/write transaction. Backup snapshot failure occurs before main replacement. No old-cleanup/new-marker interleaving can be inserted inside that source transaction. Clear binding/finish/completion deletion likewise remains one transaction; the new commit does not change those source files. A split-cleanup counterexample is correctly labeled a rejected mutant, not an existing product defect.

## Model and recorded execution assessment

The same named invariant lists are used in each family's fixed/mutant configs. The final configs do not disable deadlock checking, and the existing runner does not pass `-deadlock`. Final selected logs contain semantic processing, complete state totals and normal completion; the selected mutant logs contain the named invariant trace rather than a parse/type/runtime failure. Earlier untracked parse attempts are not the selected expected-counterexample evidence.

| Family | Final fixed generated / distinct | Raw exit | Selected mutant / raw exit |
| --- | ---: | ---: | --- |
| SyncLease | 220,837 / 78,192 | 0 | `InvLeaseCommit` / 12 |
| ClearRecovery | 30,371 / 9,988 | 0 | `InvMarkerOwnership` / 12 |
| Reconnect | 31,699 / 11,696 | 0 | `InvRecoverableRefusal` / 12 |

Evidence: final selected [SyncLease coverage log](../../../formal/tla/results/task-4d-fixed/SyncLease-SyncLease_fixed_coverage-20261207-184313-066.log), [ClearRecovery coverage log](../../../formal/tla/results/task-4d-fixed/ClearRecovery-ClearRecovery_fixed_coverage-20261207-184333-862.log), [Reconnect coverage log](../../../formal/tla/results/task-4d-fixed/Reconnect-Reconnect_fixed_coverage-20261207-184336-145.log), and [lease](../../../formal/tla/results/task-4d-mutants/SyncLease-SyncLease_buggy-20261207-184351-456.json), [clear/recovery](../../../formal/tla/results/task-4d-mutants/ClearRecovery-ClearRecovery_buggy-20261207-184353-610.json), [reconnect](../../../formal/tla/results/task-4d-mutants/Reconnect-Reconnect_buggy-20261207-184356-511.json) mutant summaries.

- **SyncLease:** acquire, read, commit, rejection, release, heartbeat, expiry, pause, resume, local write and maintenance refusal all have positive action coverage. Both acquisition branches are exercised (maintenance/normal `paused` branches 1,540/1,668). The model admits normal success and explicit expired-maintenance protection rather than disabling them. Its bound is two distinct owner identities/acquisitions and ticks/generations 0..2; it does not prove arbitrary-duration lease behavior. The final commit check and history flag are meaningful for the lease mutant. The local-write guard is modeled atomically; no source refinement theorem follows from that abstraction.
- **ClearRecovery:** marker/token/revision change through replacement and cleanup; marker values are not permanently initialized to a fixed 0/2 state. `InvRecoveryAtomic` relates the current marker to the current replacement token. Split mutant read/delete actions are clearly named and disabled in fixed; the mutant dynamically records a stale deletion. Pending/send/accept/lost response/retry/receipt and backup/replace/cleanup/finalize actions have positive counts. Epoch and idempotent operation state are distinct. This model does not reproduce the Task3 pre-clear outbox/tombstone replay machinery; it must not inherit a whole clear-cloud theorem from the separate ClearDrop work. `Done` excludes actual HTTP/response and backup/replace phases, but permits durable pending/unknown/confirmed obligations; exhaustive safety/deadlock output alone is not proof those obligations finish.
- **Reconnect:** positive counts include stale preview, apply rejection, baseline freeze, server acceptance/refusal, lost response, ACK rejection, storage failure/success and confirmation. `InvalidatedRead` has 0:0 coverage; it is unreachable because pause increments generation and the stale-generation branch handles it. This does not invalidate unrelated positive coverage. The meaningful checked refusal predicate is bounded; I1/I2 limit the stronger claims. The model appropriately permits a remote edit between final read and local apply and allows acceptance before a later pause; do not strengthen its fixed guard to promise an impossible forever-current remote snapshot.

The inspected [RED log](../../../formal/tla/results/task-4d-red.log#L30) records three expected assertion failures: frozen and unsent generation variants left `paused:false`, and same-scope confirmation retained the scan/replay row. The inspected [focused GREEN log](../../../formal/tla/results/task-4d-focused.log#L4) records five files / 83 tests passed. These are substantive real-path regressions rather than model-only demonstrations. They are delivery logs, not this review's fresh execution, and they do not replace external PostgREST/concurrency/device validation.

## Acceptance boundary

Resolve I1 and I2, correct the report, and obtain scoped re-review before closing original Task 4's formal evidence. Preserve the existing atomic source transactions and the current source fixes. Keep all removed-guard/split-transaction examples explicitly labeled mutants. A finite safety exploration with no fairness assumptions cannot establish eventual progress, complete browser/application refinement, remote rollback, or an HTTP/SQL theorem. Combined full/build and external acceptance remain pending with the lead.
