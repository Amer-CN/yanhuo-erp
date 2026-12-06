# Formal Task 2a report: repository/session transaction races

Primary product/test commit: `77cea3f` (`fix(repo): serialize session and batch guards`). Follow-up commit carries the scoped model rename/refinement comments and this report correction.

## Result

Confirmed stale-read races in `ensureOpenSession`, close/save/update/delete, patch count plus summary updates, and batch deletion. The source fixes move each relevant read, guard, derived value, business write, and outbox enqueue into a readwrite transaction covering the consulted stores. `assertWritable()` is retained inside each transaction; `syncWanted()` fires only after commit. No network calls or dynamic imports were added. The secondary summary refresh after batch deletion remains best-effort.

## TDD evidence

- RED command: `pnpm exec vitest run tests/repo-concurrency.test.ts` (with bundled Node/pnpm). Before source changes, 10 of 11 deterministic actual fake-indexeddb tests failed for the expected outcomes: duplicate open sessions, missing sale in close summary, save/update/delete proceeding after close, lost patch counter/summary update, ordinary-order deletion by `undoPatchedRecord`, same-millisecond timestamp ambiguity, and deleting a batch after sale consumption. The delete-first/later-sale policy test passed.
- Interposition runs a competing real repository mutation after the candidate's pre-transaction snapshot/guard and before the actual Dexie transaction is created. No test pauses or mutates state inside a live production transaction. After source changes, the competing write finishes first; the candidate transaction reads current IndexedDB state. This establishes these serial outcomes without fabricating an impossible interleaving inside one atomic transaction.
- Disposition of the initial RED: eight failing tests cover the transaction races fixed here (including three separate status guards); the ordinary-order undo and same-millisecond timestamp expectations were withdrawn as new policy assumptions. The former is retained as an explicit legacy characterization; the latter remains an identity-contract concern. The green suite does not claim these two expectations were repaired.
- GREEN focused command: `pnpm exec vitest run tests/repo.test.ts tests/repo-concurrency.test.ts tests/session.test.ts tests/calc.test.ts` — 4 files, 101 tests passed (final run after adding rollback coverage for all changed write paths).
- Outbox rollback tests verify that enqueue failure rolls back first-session creation, close status/summary, save, update, delete, patch and batch deletion. Existing opening-stock rollback coverage remains green.
- Final full suite: `pnpm test` — 30 files, 415 tests passed. Two known fault-injection diagnostics were emitted by the existing `remote-order-undo.test.ts` and `sync-inbound.test.ts` cases.
- Final build: `pnpm build` — TypeScript and Vite/PWA build passed. Vite emitted the existing `backup.ts` static/dynamic import chunk warning.

## Formal models and refinement

TLC 2.19 (Temurin 21.0.12.1) ran in a fresh evidence directory: `formal/tla/results/task-2a-delivery-781e79a75fc6495e92737edaa74ad2a5/`. Prior same-result runs remain archived separately. All nine affected configs ran; the three invariant-free coverage configs are coverage evidence only, not proofs of the buggy invariants. Coverage state counts: SessionClose buggy 105/85, SessionClose fixed 29/20, BatchDelete buggy 20/12. Each run required its enabled success actions to execute.

| Model/config | TLC outcome | State counts |
|---|---|---:|
| SessionClose buggy | Expected `InvSummaryCoversOrders` counterexample | 18 generated / 17 distinct |
| SessionClose fixed | Exhaustive, required action coverage passed | 29 / 20 |
| BatchDelete buggy | Expected `InvDeletedNeverSold` counterexample | 12 / 11 |
| BatchDelete fixed | Exhaustive, required action coverage passed | 6 / 4 |
| SessionClosePatchConcurrency buggy | Expected `InvLifetimeCount` counterexample | 19 / 16 |
| SessionClosePatchConcurrency fixed | Exhaustive, required `AtomicPatch` coverage passed | 10 / 4 |

The new bounded `SessionClosePatchConcurrency` model has two independent actors with per-actor stale count and row snapshots. The non-atomic commits can overwrite each other's summary and lifetime counter; the atomic branch serializes commit and preserves each persisted patch plus `patchedCount = Cardinality(persisted)`. Its finite domain is two patch IDs/two actors. This abstracts the actual `addPatchedRecord` transaction: session/order/line/batch/outbox/syncMeta are in scope, current session and ledger are read in the transaction, then order, lines, count and summary are committed with outbox.

`SessionClose` maps close to a transaction reading session and ledger stores and writing closed status/summary with outbox. Normal order writes also include the session guard and overlapping order/line stores, so close and sale serialize. `BatchDelete` maps delete validation and deletion to a transaction including batches, orders, lines, outbox and syncMeta; sale shares order/line stores. The models establish finite abstract outcomes, while the fake-indexeddb tests establish the source-to-action mapping. These are not claims of a general TLA proof of Dexie itself.

## Candidate disposition

| Candidate | Status | Evidence / decision |
|---|---|---|
| Two first `ensureOpenSession` / `saveRecord` calls; duplicate or stranded open sessions | confirmed-fixed | RED produced different IDs; transaction now re-reads open sessions under the sessions-store lock. GREEN asserts one device session, two reachable orders and one session outbox entry. |
| Close snapshot vs sale/patch | confirmed-fixed | RED omitted a sale committed before close's write. Close now reads ledger and writes status/summary in one transaction. A normal save serialized after close rejects. |
| Save/update/delete open-state guard vs close | confirmed-fixed | RED allowed all three writes after competing close. Guards now re-read session state inside transactions sharing the sessions store; tests assert orders, lines and outbox stay at close state. |
| Concurrent `addPatchedRecord` count/summary lost update | confirmed-fixed | Two independently prepared patch operations previously left count/summary at one operation. Current session and all summary inputs are re-read inside an overlapping transaction; both rows, both contributions and count 2 persist. |
| `undoPatchedRecord` only for an actual patch | unverified / open | The API has no persisted patch identity; `ReportPage` infers visible patches using `createdAt > closedAt`, while `patchedCount` is lifetime count and can diverge after reopen/reclose. `RecordEditor` invokes undo only when its current mode is `patch`; it invokes `deleteRecord` otherwise. The characterization test confirms that passing an ordinary closed-session order ID directly to `undoPatchedRecord` deletes it. I did not encode chronology as a repository invariant or add an unsafe inferred guard. A durable identity/contract decision is required to change API behavior safely, including legacy/imported and voided rows. |
| `deleteBatch` BATCH_IN_USE check vs sale | confirmed-fixed | RED let deletion win after a competing sale. Recalculation and delete now share a transaction with batches/orders/lines and outbox; sale commits before guard and deletion rejects with batch retained. |
| Delete commits before later sale | accepted-policy | Deterministic test confirms deletion succeeds before a later sale; the later oversold sale remains allowed by current product policy. |
| Secondary snapshot repair after batch delete | accepted-policy | Remains best-effort after the primary batch/outbox transaction; no stricter atomic snapshot contract was introduced. |

## Limits and residual concerns

The old single global patch phase and subset invariant were insufficient for a two-actor no-lost-update claim (model-artifact); that claim now uses the dedicated two-actor model. In `SessionClose`, non-atomic `PatchCommit` now preserves the current persisted patch set, matching independent order writes; only the summary assignment uses its stale snapshot. The BatchDelete model treats `sold` as units consumed from a present batch, so sale after deletion is terminal stuttering for that variable, not a product sale rejection.

No native browser multi-connection/phone experiment was performed; the deterministic tests exercise actual Dexie transactions with fake-indexeddb at pre-transaction boundaries. They do not suspend transactions mid-request or claim to emulate arbitrary native timing. Existing duplicate sessions imported/synced from outside the audited local creation path are not repaired. Concurrent undo, reopen/reclose, remote merge and best-effort summary refresh writers remain outside the finite-model claims; `undoPatchedRecord` retains pre-transaction snapshots and needs separate contract/transaction follow-up. Remaining G1–G24/non-concurrency policy inventory belongs to Task2b/Task5, not a blanket completion of parent Task2.

## Files and self-review

Changed only the scoped repository, concurrency test, new model/configs, this report, and selected TLC log/JSON evidence. `writeWithOutbox` retains its public signature. All newly expanded transactions include `db.syncMeta`, and `assertWritable()` stays inside them. Existing outbox atomicity is retained. No sync/UI/merge/schema/dependency changes were made. No subagents or reviewers were dispatched, as directed.
