# Task 3b review — commit `c430536`

**Result: Needs fixes.** Scope is the exact commit `c43053693c8eff96f22f82dae4ba0ab21e322a80` only. The sibling-commit baseline `b7145d2` is not treated as part of this review. The commit changes `src/db/sync.ts`, `tests/sync-parent-pages.test.ts`, the Task 3b report/model and selected evidence. No source or test files were modified during review; no additional tests or agents were run.

## Findings

### High — Same-page parent and foreign child bypass manifest guard

**Location:** `src/db/sync.ts:1804-1824`

`createdOrders` is built from every order key in `plan.puts`, which includes remote order updates as well as newly inserted parents. The later guard skips manifest validation whenever `createdOrders.has(line.orderId)` is true. Thus a page containing a remote order with `lineIds: ['owned']` and a remote child `foreign` under that order treats the header as “created” and writes the child into `db.lines`, even though it is absent from the manifest. The child is not staged as unresolved evidence. The final incomplete-aggregate scan can report a warning/`hasMore`, but it does not undo the foreign child mutation.

**Guidance:** Apply manifest membership checks to the effective parent header even when that header is part of the same page's order puts. Keep any new-parent exception limited to parent-existence handling. Add a same-page fixture asserting the foreign child stays staged and the header/owned children remain coherent.

## Strengths and evidence reviewed

- The adoption guard checks the current owned child set and total in the same read/write transaction as the header adoption and conflict deletion. Incompatible adoption throws before those writes; the added test checks the order, child, outbox revision and conflict remain intact.
- Pending local-wins drain enqueues the local line before deleting pending evidence in the surrounding transaction. The injected enqueue-failure test checks rollback of the parent page and retention of pending evidence.
- Direct foreign-child staging for an already-existing parent, queued-parent tombstone retention, and a missing-manifest-child `hasMore` signal have focused fixtures. Existing 10,000-row fail-closed behavior remains in place.
- The added completeness scan performs one `orders.toArray()` and one indexed `lines.where('orderId').anyOf(...).toArray()`, then groups in memory. It does not perform a per-order database read. The same batch-order bypass above remains a correctness issue independent of the scan.
- The fixed finite model evidence records exhaustive success at 1,086 generated / 312 distinct states. Required success/refusal actions have nonzero raw coverage, including DrainEnqueueFail 11:51, DrainLocalWins 38:102, DrainRemoteChild 1:18, FinishRemoteTransfer 23:36, RefuseIncompatibleAdoption 84:188 and AdoptCompatibleHeader 30:96. Fixed and buggy configs use the same invariants, select Spec/BuggySpec, and contain no disabled-action/deadlock switches. The buggy run finds the header-only adoption counterexample. The model is bounded to one order and two child IDs and does not model same-page header/child intake, so it does not cover the finding.
- The reused aggregate predicate accepts finite positive quantities and finite nonnegative amounts with an exact sum; legacy adoption uses the corresponding checks without inventing child IDs. This matches the existing inbound finite-number boundary and the brief's stated aggregate checks. It does not prove safe-integer arithmetic for arbitrary external values; that broader existing numeric-policy boundary is not reported as a new Task 3b regression.
- Pending tombstones remain staged while a parent upsert or line queue exists, or while the parent manifest still declares the child. Once an unqueued header omits the child, drain applies the tombstone. This is the report's explicit integrity-blocking boundary, not a claim that incompatible remote intent always converges automatically. Direct unqueued deletion may temporarily leave an incomplete group; the new diagnostic covers that accepted transfer state.
- A preliminary review concern about stale queued upserts undoing adoption was rejected after reading pushOutbox/buildPushPayload: outbox stores keys/operations and reads the current business row, so a retained upsert sends the adopted row. No such finding is asserted. G19 remains covered by the existing click-time fingerprint guard and focused undo suite; stale UI capability is not labeled an overwrite.

## Verification boundary

The committed Task 3b report records the focused suites at **3 files / 111 tests passed**, `tsc --noEmit` passed, and the final fixed/buggy TLC outcomes above. The report distinguishes the original REDs from later mutation/regression checks. The parent separately reports an integrated checkpoint of **627 passed / 1 timed out of 628**, with the timeout in `sync-parent-pages > 更多页等待主单时显示未完成...` at the default 5-second limit (6.23 seconds elapsed); no business assertion failure was reported. Treat the integrated checkpoint as incomplete, not green. Build was gated and not run. The timed-out test dynamically imports and server-renders `MorePage` and does not call `syncNow`; this review does not attribute it to `countIncompleteManifestOrders`. The lead subsequently diagnosed cold module/icon-graph transformation and is moving imports to collection as a test-infrastructure correction with assertions/timeouts unchanged. That uncommitted correction is outside `c430536` and supplies no new product theorem or full-green evidence.

No full-suite rerun or build was performed as part of this scoped review.
