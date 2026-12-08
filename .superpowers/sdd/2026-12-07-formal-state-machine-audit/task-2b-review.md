# Formal Task 2b scoped spec + quality review

Reviewed HEAD `5206879` against `task-2b-brief.md`, `task-2b-report.md`, and the purpose-built `review-code-00f1f0b..5206879.diff`. The large TLC package was not reread; evidence selection was guided by `review-evidence-00f1f0b..5206879.txt`. No files other than this review artifact were changed, and no tests or suites were rerun. Build/test/TLC results below are those recorded in the report and lead’s independent verification, not a new run by this reviewer.

## Spec Compliance

⚠️ **Mostly compliant, with important gaps.** The finite FIFO replay model and its stated abstraction boundaries are appropriate to the brief: TLA uses abstract instants, while timestamp-string tests exercise JavaScript parsing; the exhaustive test uses an independent per-unit expected-value oracle; signed inventory is separated from FIFO consumption; and the report does not claim source refinement, Date.parse proof, transaction proof, or durable summary freshness from TLC alone. The report also covers the required business semantics and preserves local-first/outbox behavior, opening-stock strict time gating, ordinary purchase ordering, legacy fallback, zero/sign/rounding compatibility, and best-effort secondary summaries.

The real stale-refresh regression includes a reopen-committed witness before the refresh transaction and checks the open/no-summary result. Cross-session refresh tests exercise affected earlier and later sessions, with canonical no-op preservation. Append import repairs derived closed summaries in its transaction. These are good matches for the scoped requirements.

Two important gaps remain: void/restore can write stale whole-order data over a concurrent edit, and append-only import can add a child line for an existing order without updating or refusing the existing header manifest.

## Strengths

- The model explicitly describes its finite domain and limitations. The independent oracle is structurally distinct from the production allocation function, and bounded cases check costs, remaining stock, uncovered quantities, fallback cost, product decomposition, and signed inventory.
- The stale-summary race test places a real committed reopen before the combined refresh transaction and asserts the resulting status and absent summary. The helper re-reads candidates and ledger inside the same readwrite transaction used for summary writes.
- Cross-session FIFO repair is exercised for void, restore, update, delete, undo, earlier-time save, earlier-time patch, and append import. Tests also verify unrelated sessions and repeat-import no-op behavior.
- Concurrent undo now derives the counter and summary from the current ledger inside the transaction that deletes rows and enqueues tombstones. The report records rollback and mixed add/undo cases.
- Best-effort secondary summary behavior is preserved and tested: a snapshot failure does not turn an already committed primary order mutation into a reported failure.
- Reported verification is appropriately bounded: focused and full tests/build plus five TLC configurations are recorded, while external database, cloud, device, and browser acceptance is explicitly not claimed.

## Issues

### Critical

None identified.

### Important

1. **Void/restore can overwrite a concurrent edit with a stale whole-order snapshot.** In [repo.ts](../../src/db/repo.ts#L1040-L1069), `voidOrder` and `restoreOrder` read the order before `writeWithOutbox` opens its transaction, then write a spread of that earlier object while changing `voided`/`updatedAt`. If `updateRecord` commits between the read and the void/restore write, the stale spread can replace the newer order fields. The subsequent best-effort snapshot reads do not prevent this lost update. Re-read the order and apply the void/restore change inside the committing transaction, or use a guarded update that cannot overwrite fields changed since the initial read.

2. **Append-only merge can persist an order/line manifest mismatch.** In [merge.ts](../../src/db/merge.ts#L157-L160), new lines are appended independently of existing orders. The characterization test in [merge.test.ts](../../tests/merge.test.ts#L784-L795) confirms that an incoming new line under an existing order ID is stored and queued while the existing order’s `lineIds` remains unchanged and no order outbox item is added. The documented append-only rule justifies not overwriting an existing header; it does not require accepting an incoherent aggregate. Safely reject this incoming shape (or otherwise define a consistent manifest policy) without overwriting existing business data.

### Minor

None identified.

## Assessment

**Task quality:** Needs fixes on first review. The Task 2b fix round resolved both Important findings.

## Fix round 1 re-review (base 5206879, head 1ce2165)

- **Stale void/restore overwrite — ADDRESSED.** `setOrderVoided` re-reads the current row and changes only flag/time inside the same orders/outbox/syncMeta transaction; competing-edit real IndexedDB tests assert total/note/lineIds/lines are preserved. Missing target is a no-op. Secondary line read/summary recompute is inside the established best-effort boundary.
- **Append-only import aggregate inconsistency — ADDRESSED.** The importer checks the resulting header/owned children inside the encompassing transaction: parent present, child set nonempty, finite/equal total, and exact unique lineIds when declared. Incompatible incoming unions throw before transaction commit and leave all destination business rows and outbox unchanged; compatible missing-child repairs remain append-only and idempotent.
- New Critical/Important breakage: none.
- Verdict: **All findings addressed; fix round approved.**

The fix review was read-only; no tests were rerun by that reviewer. Lead freshly ran the full suite/build after the fix and recorded 31 files/466 tests pass, TypeScript/Vite build pass in the session log.
