# Formal Task 2b report — FIFO model and residual business gaps

## Scope and result

Audited the current source at base `00f1f0b8d2966f79083dc6bb282538c5512f6487` (branch `opening-stock-carryover`), after reading Task2a report and integration notes. Task2a's repository transaction guard fixes are present. Added a finite ledger-replay FIFO model, real regressions, and only fixes for confirmed defects. No UI, sync, schema, dependency, SQL, production-ledger, push, or deploy changes.

## TDD: findings and fixes

All source changes followed RED → minimal fix → focused GREEN, against real fake-indexeddb/Dexie repository paths:

1. **Adjustment non-finite poisoning (G8):** newly added tests for `NaN`, `Infinity`, `-Infinity` all failed because the API persisted them. `createAdjustment` now rejects only non-finite quantities with `RecordError('INVALID_QTY')` before writing. It intentionally retains signed values, mismatched `type`/sign, zero and round-to-zero, and `Math.round` compatibility (`-2.4 → -2`, `-2.5 → -2`); no positive-only or sign/type business rule was invented. Compatibility literals and no-residue assertions pass.
2. **Cross-session FIFO summary refresh:** seven literal two-cost fixtures failed: void, restore, update, delete, undo, earlier-time `saveRecord`, and earlier-time `addPatchedRecord` left a later closed session at 300 fen instead of recomputed 100 (restore reverses 100 → 300). Refresh now gathers all sessions with affected product rows, rather than only the mutated order's session; all summaries still use canonical no-op comparison and best-effort policy. New sale/patches can precede another device's existing session in actual order time, so no wall-clock/date cutoff is used.
3. **Stale snapshot write racing reopen:** the actual RED test is `快照预计算后竞争 reopen 不会被陈旧 whole-session 写回复活` (`tests/repo.test.ts:204`). With the pre-fix helper, calls #1–#3 are earlier setup/createBatch transactions and call #4 is the refresh write transaction. At that point the old helper had already read its candidate closed `Session` and full FIFO ledger; the test interposed a real `reopenSession` before call #4's original transaction was opened. RED observed `AssertionError: expected 'closed' to be 'open'` at the final status assertion after the competing reopen; stale `bulkPut(next)` resurrected closed status and the old summary. This interposes only between transactions, never between requests in a live transaction. After the fix, the combined read/compute/write transaction itself begins at call #4. The same test runs `reopenSession` before opening that transaction, explicitly asserts the rival has committed (`status='open'`, `summary` absent), then invokes the original transaction; it re-reads status/ledger under the overlapping stores and skips the now-open session. `reopenCommitted` and the final open/no-summary state are asserted. If a rival starts after the combined transaction acquires those stores, IndexedDB serialization makes it run afterward. Best-effort still permits a failed refresh after the primary mutation; it does not permit overwriting newer state.
4. **Missing legacy `patchedCount` (G2):** two tests using real JSON serialize/parse + `parseBackup` + `importMerge` failed with `NaN` in add and undo. Arithmetic now uses `?? 0`. Source does not synthesize missing values in typed-only tests; raw import path is exercised.
5. **Concurrent undo (G5 residual):** `并发撤销两笔补记读取最新计数与账本，不丢失另一笔删除` (tests/repo.test.ts) failed with both patch orders deleted but patchedCount=1 rather than 0. `undoPatchedRecord` now reads current order/session/lines/ledger, computes decrement+summary, deletes children/header, writes session and queues tombstones inside one readwrite transaction covering sessions/orders/lines/batches/outbox/syncMeta. The mixed competing add/undo test retains the new order, count=1 and literal revenue=1300. Outbox creation failure restores exact prior order array, line array, session and empty outbox. Arbitrary-order patch authorization is still unresolved and unchanged.

6. **Append-only merge summary inconsistency:** a real imported early order/line changed a later session's FIFO cost from 100 to 300 but left its closed summary at 100; test was RED. `importMerge` now calculates affected closed summaries from the union ledger inside the same transaction, compares canonically and enqueues session rows atomically with imported rows. Failure injection confirms new rows and derived snapshot rollback together. Repeat import causes no snapshot/outbox churn. The fixed policy remains add-only: an incoming existing-ID void is ignored, as documented by `merge.ts` and Settings UI. A new line under an existing order ID may still produce `lineIds`/header disagreement; it is tested as a characterization and classified open-policy/unverified below, not repaired by rewriting an existing order.
6. **Lifetime patch counter / reopen-reclose:** actual reopen/reclose test confirms `patchedCount` remains a lifetime operation count while UI's `createdAt > closedAt` row identity can show zero rows after re-close. Voiding/restoring the patch leaves count intact. This divergence is explicit existing behavior, not a newly enforced count-equals-visible-rows invariant.
7. **Raw backup acceptance:** real JSON backup merge tests confirm absent/unknown session status and missing `closedAt` are accepted and stored; these do not establish a defect in validated sync. They remain compatibility/product-policy boundaries.
8. **Snapshot best-effort:** actual injected summary-storage failure confirms the committed void and order outbox remain; summary stays at prior value, with a diagnostic. No durable retry is promised or added.

The new `tests/fifo-exhaustive.test.ts` runs 46,656 bounded ledger cases through an independent per-unit token oracle (not `fifoAllocate` for expected output), checking costs, per-batch remaining, per-line uncovered amount, aggregate fallback cost, 2-product decomposition and signed inventory. Timestamp strings include UTC and positive/negative offsets with hand-mapped instants; existing `calc.test.ts` additionally exercises strict opening eligibility for earlier/equal/later UTC/offset cases. These tests exercise JavaScript `Date.parse`; the TLA integer instant abstraction does not.

## FIFO model and TLC evidence

`formal/tla/InventoryFifo.tla` is a **finite ledger-replay/algorithm model**. Every mutation derives a replay from the current ledger (not stale allocation state): opening/purchase/legacy batches; effective-time opening gate; two-product decomposition; two batches/two orders; quantities `{0,1,2}`; void/restore/delete, close/reopen, bounded patch/undo. It checks remaining bounds, line uncovered bounds, correct conservation `remaining = stocked - (sold - uncovered)`, signed inventory with a separate signed adjustment, zero-cost opening, before/equal-order cost stability, and FIFO token order. Source-string parsing and duplicate representation are TS regression concerns; zero quantities represent absent/uninitialized state, never an active zero-quantity sale.

Configs `InventoryFifo_{before,equal,after,ties,products}.cfg` explicitly vary abstract UTC order timing relative to opening, normalized timestamp tie, batch-order reversal, and product separation. All five final runner invocations used TLC 2.19 / Java 21, explicit paths, coverage and required nonzero `AddOpening,AddPurchase,Sell,Void,Restore,DeleteBatch,DeleteOrder,Close,Reopen,Patch,UndoPatch` actions:

| Config | Final TLC result | Generated / distinct states | Required coverage |
|---|---|---:|---|
| before | exhaustive-success | 3,023,425 / 291,600 | all 11 actions > 0 |
| equal | exhaustive-success | 3,023,425 / 291,600 | all 11 actions > 0 |
| after | exhaustive-success | 2,996,353 / 291,600 | all 11 actions > 0 |
| ties | exhaustive-success | 3,013,633 / 291,600 | all 11 actions > 0 |
| products | exhaustive-success | 3,058,561 / 291,600 | all 11 actions > 0 |

Coverage nuance: the runner/TLC report's transition counts are novel-successor coverage, not a total transition execution count. Initial no-witness exploration completed 755,857 generated / 72,900 distinct states without an invariant violation, but reported raw zero for `Restore`/`UndoPatch` because those successful return-to-visited-state transitions had no novel successors; the runner correctly refused coverage. Two monotone witness bits are now set only by executing the corresponding real action and do not change business action guards/effects; they distinguish those observations for coverage. A witness-bearing before run with 120-second cap timed out and is recorded as timeout, not success. Five final runs with 300-second cap completed. Metadata and selected raw logs are in the unique `formal/tla/results/task-2b-20261207-0448/delivery/` evidence subdirectory; earlier evidence was not cleared.

This is not a proof of JavaScript `Date.parse`, Dexie/IndexedDB implementation, transaction refinement, durable summary freshness, or UI policy. Close/Reopen/Patch/UndoPatch guards in TLA are abstracted capability/state actions, not claims that the model proves the exact caller/source guard. Real source regressions provide the source-side evidence. Snapshot refresh can still fail after its primary transaction and leave a stale summary; this is accepted best-effort policy with diagnostic, no durable repair obligation established.

Additional `InventoryFifoUndoConcurrency.tla` with `InventoryFifoUndoConcurrency_fixed.cfg` checks three independent atomic actors: add patch 3, undo patch 1, undo patch 2. Counts equal persisted operation set cardinality and every committed independent effect is retained. TLC: **14 generated / 8 distinct, exhaustive-success**, required `AddPatch,UndoFirst,UndoSecond` coverage nonzero. This finite transaction abstraction does not establish identity authorization. Source RED/GREEN and rollback tests establish the implementation link.

## Verification

- Focused command including required Task2a race suite: `pnpm exec vitest run tests/repo.test.ts tests/calc.test.ts tests/session.test.ts tests/merge.test.ts tests/fifo-exhaustive.test.ts tests/repo-concurrency.test.ts` — **6 files / 143 tests passed**.
- Full `pnpm test` — **31 files / 448 tests passed**. Existing expected failure-injection diagnostic output from `remote-order-undo.test.ts` and `sync-inbound.test.ts` remains.
- `pnpm build` — `tsc --noEmit` and Vite/PWA build passed. Existing `backup.ts` static+dynamic import chunk warning remains.
- TLC five final configs — all exhaustive-success with nonzero required action coverage (table above).

Commands used the bundled node.exe/pnpm.mjs prefix specified in the brief. No production HTTP, database, SQL, or device/browser test was run.

## G1–G24 final classification (repository business survey)

| ID | Terminal classification | Evidence / boundary |
|---|---|---|
| G1 | accepted existing lifetime counter; identity contract remains open | Reopen/reclose retains `patchedCount`; visible rows inferred from current `closedAt` can differ. Do not equate lifetime operation count with current rows. Durable patch identity is unresolved. |
| G2 | confirmed-fixed | Real JSON backup import with missing `patchedCount` made both increment and decrement `NaN`; arithmetic now defaults missing value to zero. |
| G3 | confirmed-fixed (Task2a) | Atomic ensure-open transaction and real interposition regression, Task2a report. |
| G4 | confirmed-fixed (Task2a) | Save/update/delete recheck session status in overlapping transaction; real regressions, Task2a report. |
| G5 | confirmed-fixed for close/patch (Task2a) and concurrent undo (Task2b) | Task2a moved close/patch reads inside transaction. Task2b confirmed/fixed concurrent undo counter loss with atomic reads+commit; mixed add/undo and exact rollback tests pass. Caller identity remains unresolved independently. |
| G6 | accepted-policy / durability unverified | Secondary snapshot repair is best-effort. Injected failure leaves primary order change committed; no durable retry guarantee. |
| G7 | open — identity/caller contract required | Direct API can delete an ordinary order in a closed session; `RecordEditor` calls it in patch mode only. No durable persisted patch identity; no invented inferred guard. |
| G8 | confirmed-fixed | Non-finite values were real poisoning; reject only those. Zero/sign/type compatibility retained. |
| G9 | unverified — owner Task5 UI | Cross-device reopen scope and UI confirm are outside this repository slice; no caller/product decision changed. |
| G10 | open — raw import policy | Actual raw JSON path accepts closed session without `closedAt`; day-report omission is real, but validation/repair semantics are not approved. |
| G11 | unverified — raw import compatibility / owner Task5 UX | Raw merge accepts missing/unknown status; validated sync has a different schema. No fabricated invalid typed input and no automatic normalization. |
| G12 | model-artifact / test-only reachability | `refreshSessionSummary` can write an open summary, but source survey found only tests call it. Its public helper semantics are not asserted as a normal lifecycle invariant. |
| G13 | unverified — owner Task5 draft policy | Global new-draft session identity remains UI/draft lifecycle scope; no code changes here. |
| G14 | unverified, low impact — owner Task5 | Gift toggle can reset negotiated amount; no approved product semantics or UI test was requested in this task. |
| G15 | artifact / compatibility debt — owner Task5 | Persisted `baseBefore` is not read; no demonstrated wrong ledger behavior. |
| G16 | unverified — owner Task5 UI | Same-event submit duplication needs real UI/event regression; no repository-only claim. |
| G17 | confirmed-fixed (Task2a) | Batch delete decision and delete now share batches/orders/lines/outbox transaction; real race regression, Task2a report. |
| G18 | test-only API / owner Task4 recovery boundary | `clearAllData` has no UI caller in survey; safe production clear goes through recovery boundary. Not promoted as a production defect. |
| G19 | open — merge summary semantics | `mergeSessionPair` keeps one session winner and max lifetime counter; no count-to-summary invariant is justified. Session-only imports that can alter derived ledger context need a policy decision; append-import summary case fixed. |
| G20 | accepted-policy (append-only) | Source comments and Settings copy explicitly say merge is add-only; real same-ID incoming void test confirms no overwrite. No authorized overwrite policy. |
| G21 | model-artifact / narrowed claim | Canonical comparison rewrites legacy-shape summary once into current shape; no evidence of perpetual churn. Append-induced real stale summary was separately confirmed-fixed. |
| G22 | accepted API/UI distinction; no approved emptiness invariant | UI disables empty close; repository API permits it. Empty closed sessions are not treated as inherently invalid by this task. |
| G23 | accepted-policy | Closed-session void is a compensating action documented in History UI; it intentionally differs from edit/delete guard. |
| G24 | unverified — owner Task3 sync aggregate | Edit replaces line IDs; pending-line/undo interactions need sync version/manifest policy and regression in Task3. |

Additional Task2a classifications remain in its report. The bounded model uses `DeleteOrder` only as an abstract deletion action, not a proof that closed-session ordinary deletion is a valid source operation.

## Explicit residual concerns

- **Undo identity remains unresolved.** API identity is not persisted; UI currently scopes the call by editor mode. Do not add a chronology heuristic without a durable compatibility contract for legacy imports, voided lines and reopen/reclose.
- **Append-only backup manifest gap remains policy/open.** New lines with an existing order ID are added without replacing that order header or its `lineIds`; test records this behavior. No LWW/void overwrite is authorized by the existing policy.
- **Summary best-effort durability remains accepted/unverified.** Primary ledger writes can commit with a diagnostic if secondary summary refresh fails; no retry token/recompute-on-read guarantee exists.
- No cross-device browser, native multi-connection, independent PostgREST, phone, production ledger, or cloud acceptance was performed.

## Files changed

`formal/tla/InventoryFifo.tla`, its five finite cfgs, `InventoryFifoUndoConcurrency.tla` and its finite fixed cfg, selected Task2b TLC logs/JSON metadata, `src/db/repo.ts`, `src/db/merge.ts`, `tests/repo.test.ts`, `tests/merge.test.ts`, and new `tests/fifo-exhaustive.test.ts`. No subagents/reviewers were used.


## Review fix round 1 (base 5206879)

Read `task-2b-review.md`; addressed both Important findings under the controller's explicit refusal-policy ruling. These later results supersede the original manifest-gap deferral above; patch identity and best-effort durability remain separate residual concerns.

### RED / GREEN evidence

- `pnpm exec vitest run tests/repo.test.ts -t '竞争编辑|次生明细读取|丢失的订单'`: **2 failed / 4 passed** before the flag fix. Both void and restore replaced a competing actual `updateRecord`'s 2300-fen total, `newer edit` note and new lineIds with the earlier 1000-fen/undefined/old manifest. Tests interpose the real editor before the flag write transaction is created (after its readonly assert). `setOrderVoided` now re-reads current order and changes only voided/updatedAt under the same orders/outbox/syncMeta readwrite transaction. The 6 cases passed after the change. Missing void/restore targets create no queue residue. Additional enqueue-failure cases verify exact order rollback and empty outbox.
- Secondary-read failures were already protected in base 5206879's best-effort closure: real void/restore + injected `db.lines.where` failure resolve successfully with committed flag and order outbox retained. That safety regression is now explicit, not inferred; no unguarded post-commit read is introduced. Existing summary-write failure regression remains green.
- `pnpm exec vitest run tests/repo.test.ts -t '删除本机不存在'`: **1 failed** (outbox count 1 instead of 0), confirming Task2a's incidental missing-ID delete tombstone. Restored absent `deleteRecord` no-op inside its transaction; no implicit authorization to delete remote-only rows.
- `pnpm exec vitest run tests/merge.test.ts -t '不兼容订单并集|兼容缺行'`: **6 failed / 2 passed** before aggregate validation. Incompatible same-order variant, mismatched total, mismatched manifest, foreign child ID, new-parent UUID collision and orphan child all resolved instead of rejecting. The real parser/importer path now validates the actual post-addOnly aggregate within its encompassing transaction, after all UUID skips. Every newly created parent and every parent receiving a novel child must exist, contain at least one child, have finite total/child sum and equal total; if lineIds is present it must be a unique exact set of resulting owned child IDs. Failure aborts products/batches/orders/lines/session changes and outbox together. Existing IDs are never overwritten to reconcile variants; missing children are never invented.
- Explicit refusal message: `订单明细不一致（<orderId>），未合并任何数据。请核对完整订单备份后重试；本机原数据已保留。` Recovery guidance is to obtain/check a complete consistent backup and retry, not to discard local data or silently rewrite its header.
- Compatible repair tests with and without declared lineIds preserve the original header (even if incoming same-ID header differs), append only demonstrably matching missing children, and become idempotent on second import. Additional partial-repair and duplicate-manifest cases reject atomically. All refusal tests compare the entire seven-table before-state and outbox, including unrelated incoming product/batch rollback.

### Verification and proof boundary

- Focused required suite + Task2a concurrency suite: **6 files / 161 tests passed**.
- Latest direct repo/merge/concurrency run: **3 files / 114 tests passed**.
- Full suite: **31 files / 466 tests passed**; existing expected fault-injection diagnostics remain.
- Build: TypeScript + Vite/PWA passed after correcting a test-only overloaded Dexie spy typing error (initial build caught TS2345; final spy fails directly at the secondary read boundary).
- FIFO allocation and formal modules/configs were unchanged; reuse the previously completed six-model matrix. No TLC rerun or new formal claim is made for flag/import validation; these contracts are established by actual repository/import tests, not by the FIFO model.
- Source changes are only repo.ts and merge.ts; tests only repo.test.ts and merge.test.ts, plus this report. No sync/UI/schema/dependency/SQL/production/network changes.
