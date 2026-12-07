# Formal Task3b implementation report

Status: DONE_WITH_CONCERNS — concrete scoped candidate for independent review; finite model and source boundaries below remain material. Base HEAD at task start b7145d2. Task19 claimed by formal-task3b. No agents/reviewers dispatched.

## Source behavior

Only src/db/sync.ts and tests/sync-parent-pages.test.ts changed. outbox interface and remoteOrderUndo source remain unchanged.

- G7 confirmed: adoptRemoteConflict previously committed incompatible order header lineIds/total and deleted the only conflict evidence. Order adoption now consults current owned lines in the same rw transaction as header write/conflict deletion; exact manifest and sum use existing compareLineSetAndTotal. Incompatible aggregate raises actionable refusal, preserving header, all children, queue, and conflict. Compatible header adoption succeeds. Legacy no-manifest adoption checks owned finite positive quantities, nonnegative finite amounts and exact total; it cannot prove missing identities. No children are invented and no total is rewritten.
- G8 confirmed: pending drain previously kept the newer local row and deleted the pending row without queueing the winning local value. Drain now enqueues divergent winning local line before deleting evidence, within the existing page rw transaction including outbox/syncMeta. Injected enqueue failure rolls back parent/page/pending and preserves the local row. resolveRemote is unchanged.
- G9 confirmed: foreign line could enter a live local manifest; a queued parent was treated as any alive parent. Direct line application now stages an incompatible child under locally queued parent and stages IDs outside an existing manifest. Drain preserves staged rows while parent has queued upsert/delete, and outside-manifest rows stay staged until a matching newer header arrives. A queued-parent line tombstone is staged with deleted=true rather than erasing the current child. The shared waiting warning explicitly identifies pending local/manifest conflicts requiring checking. Existing 10000 pending limit remains fail-closed with whole-page rollback; no hidden staging table or row discard added.
- Missing-child header confirmed: persisted remote header with lineIds=['expected-line'] but no line previously reported hasMore=false. At sync completion a derived scan compares manifested orders against all owned lines, with existing predicate. Incomplete manifested groups set hasMore and an actionable warning; initial-pending remains set for an unfinished first download. Once matching line arrives, warning/pending clears. This is derived from business tables; no schema/meta backlog added.
- G19: no new unsafe overwrite demonstrated. Existing remote-order-undo focused suite exercises frozen fingerprint, live edits, real restoreLocalSnapshot, later pages, restart, one snapshot per order, and legacy refusal. All 14 pass. Stale UI canUndo is not classified as overwrite; click-time fingerprint guard remains intact.

## Real runtime TDD and verification

All commands used actual bundled node at C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe and bundled pnpm\bin\pnpm.mjs; fake fetch URL-filtered localhost + real Dexie/fake-indexeddb only. No production HTTP.

Original source REDs were observed before the associated fixes (tool transcript, not redirected raw logs):

1. `exec vitest run tests/sync-parent-pages.test.ts -t '冲突采纳的 remote order'` at 18:53:26: promise resolved undefined instead of rejecting. Existing source had written incompatible header and removed conflict. GREEN 18:54:29.
2. `... -t '外来 line 不得'` at 18:55:16: expected owned-line only, received foreign-line plus owned-line. The initial fixture queued order before push; POST ACK drained that queue, so this first RED proves current manifest graft, not an in-flight queued-parent schedule. Final fixture rewrites order queue during POST (revision-safe ACK retains it), then verifies staged line and retained queue. Later matching remote manifest applies the staged child.
3. `... -t '待决 drain 保留'` at 18:56:28: expected outbox line upsert, got undefined after pending deletion. GREEN 18:57:23 for that case.
4. `... -t 'header manifest 缺'` at 19:00:13: expected hasMore true, got false. GREEN 19:00:53; final fixture also verifies later child clears pending status.

Two additions were written after the corresponding initial implementation and are explicitly mutation/regression evidence, not original pre-fix TDD:

- queued-parent tombstone fixture initially passed; disabling only the queued-parent deletion guard produced RED at 19:11:40 (owned-line became undefined). Guard restored, GREEN. It rewrites queue during POST, retaining a new revision.
- enqueue rollback fixture: omission of enqueueInTx produced RED 19:14:57 (sync resolved, no injected error), restored call produced GREEN 19:15:25. With enqueue failure, parent absent, winning local child unchanged, pending evidence present, outbox absent.

Final focused command `exec vitest run tests/sync-parent-pages.test.ts tests/sync-inbound.test.ts tests/remote-order-undo.test.ts`: **3 files / 111 tests passed**, exit0, 19:22:25, raw `formal/tla/results/task-3b/focused-final.log`. Existing intentional summary-storage failure warnings are retained; not a pristine-silent run. No new sync-aggregate file was needed. `exec tsc --noEmit` passed exit0 (19:19, empty stdout); it had earlier caught and prompted fixes for tombstone row narrowing and async test callback return type. A later owned-line scan correction and legacy quantity guard were small source edits after that typecheck; final verification rerun below is authoritative.

Final delivery rerun at 19:32:00: **3 files / 111 tests passed**, exit0, `formal/tla/results/task-3b/focused-delivery.log`; parallel final `exec tsc --noEmit` exit0 (`typecheck-final.log`, empty). These supersede the earlier focused/typecheck observations and cover the final source edits.

Full pnpm test/build intentionally not run per controller's explicit instruction; final integration belongs to lead after other writers finish. No production SQL, real ledger, cloud, push, deployment, extra server, protocol/RPC/schema/dependency/UI/repo/merge/recovery source changes.

## Finite ParentLine model and evidence

New ParentLine.tla plus ParentLine_fixed.cfg and ParentLine_buggy.cfg. Common invariants configured in both; transition selection is Spec vs BuggySpec, no invariant mode switch. No action constraint or CHECK_DEADLOCK FALSE. Source IDB page/adoption/drain commits are atomic actions; source reads/awaits within those transactions are not invented interleaving points. This is an aggregate algorithm abstraction, not an executable source theorem or a detailed model of network/lease windows.

Final runs through unchanged task runner, Java E:\tools\jdk-21\bin\java.exe, JAR E:\tools\tla\tla2tools.jar, TLC 2.19:

- fixed: `run.ps1 -Model ParentLine -Config ParentLine_fixed.cfg -Java ... -TlaJar ... -OutDir formal/tla/results/task-3b/final-fixed -Coverage -RequireActions StageOrphan,CreateLocalQueued,MarkLocalDelete,FinishLocalDelete,ReceiveForeignChild,StageLocalConflict,DrainEnqueueFail,DrainLocalWins,DrainRemoteChild,ArriveIncompleteHeader,FinishRemoteTransfer,RecordConflict,RefuseIncompatibleAdoption,AdoptCompatibleHeader`: **exhaustive-success, exit0, 1086 generated / 312 distinct**, all named required actions nonzero. Raw `ParentLine-ParentLine_fixed-20261207-192947-659.log` and JSON.
- buggy: same common invariants with BuggyHeaderOnlyAdoption enabled, `-ExpectViolation InvCompleteAggregate`, final-buggy directory: **expected-counterexample, exit12, 33 generated / 23 distinct**. Raw `ParentLine-ParentLine_buggy-20261207-193011-478.log` and JSON. Header becomes manifest b/total7 while live child remains a/amount5. This is the G7 source-confirmed header-only-adoption algorithm witness.

Earlier draft runs are not accepted final evidence: invalid cfg record constant (exit255), two unmodeled terminal transitions/deadlocks (exit11), an overly strong conflict-lifetime invariant (conflict can outlive a local deletion and new remote transfer; abstract artifact, no source change), and FinishRound coverage first component 0 while successor count6 caused missing-action-coverage. Final config does not disable actions to pass. FinishRound and Settled are completion/stutter bookkeeping with zero newly discovered states; required source success/refusal/drain actions listed above are all nonzero. Draft artifacts remain untracked, not silently promoted to success.

## Self-review and retained boundaries

- Model bounds are **one order/two child IDs**, amounts 5/7, one enqueue-failure flag. Parent absent/localQueued/localDelete/remoteComplete/remoteIncomplete, child live/pending and mutable queued sets are separate. Manifest and expected total are mutable separate state. Failure action preserves aggregate/pending/queue; retry drain is reachable. No fairness or liveness claim.
- Ownership in the model is implicit in its single order; it does not prove cross-order line movement, multiple orders, duplicate ownership, changing arbitrary totals, arbitrary queue revisions, browser crashes, network windows/lease expiry, or stored undo authorization. Runtime tests supplement these bounds but do not remove them. In particular existing fingerprint tests, not this model, substantiate G19.
- InvConflictEvidence only checks diagnostic retains conflict; it is not a general historical evidence-retention theorem. No model mutant for dropped local-wins outbox or unsafe line delete is delivered; those have real runtime regressions/mutation evidence, not blanket model claims.
- Direct remote deletion under an unqueued parent remains allowed intermediate transfer (existing tested old-child tombstone-before-header path). It may temporarily leave an incomplete manifested order, which is now reported hasMore/incomplete; whole-order undo still uses its existing snapshot/fingerprint protocol.
- Legacy headers cannot prove missing child identity, and permanently incompatible orphan/manifest intent can remain staged with diagnostic. No automatic conflict protocol or remote reconstruction is invented. Pending limit remains10000 and retries can remain integrity-blocked until data is resolved.
- countIncompleteManifestOrders derives status with a scan over manifested local orders and owned children, not a durable proof of eventual remote availability. Large local ledgers pay that scan at sync completion. Cross-transaction local edits can change derived status after the scan; it is a sync observation, not a lock on later user work.
- New tests cover compatible adoption and eventual matching-header/child recovery; existing suites cover repeated pages, 10000 rollback, persisted pending restart and undo fingerprint refusal. No brand-new stale-UI test was needed; no new G19 production mutation was justified.
- Source remains a large sync.ts; no structural refactor attempted. Other workers' changes/index entries are excluded with exact pathspec staging/commit --only.
