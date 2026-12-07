# Formal Task5b report — numeric public writer boundaries

## Scope and outcome

Changed only `src/db/repo.ts` and new `tests/repo-numeric.test.ts`. No calc/UI/merge/backup/sync changes, schema or dependency changes. Product APIs now reject nonfinite/unsafe values before any write; batch/line/order/session-summary arithmetic is checked at repository persistence boundaries. Existing RecordError codes are reused (`INVALID_QTY`, `INVALID_AMOUNT`); no new UI-facing code was introduced.

## TDD evidence

- Initial real public-API run: `pnpm exec vitest run tests/repo-numeric.test.ts` — **63 failed / 3 passed / 66 total**. Failures showed `createProduct` and `updateProduct` accepted NaN/±Infinity/unsafe numeric values; `createBatch` accepted unsafe finite quantity/cost; save/update/patch accepted unsafe quantities/amounts/missing/nonfinite list prices and per-line or order-total overflow; persisted summaries accepted overflow. Failures were API promises resolving instead of expected RecordError, and unchanged-state assertions would have been violated.
- Added cross-batch cost product case: focused `-t 'qty × cost'` was RED because `createBatch({qtyBase:2, unitCostFen:Number.MAX_SAFE_INTEGER})` persisted, despite safe components producing unsafe extended cost.
- GREEN after guards: focused suite below passes all tests. A FIFO-cost test fixture was adjusted after first attempted RED occurred earlier than intended at the batch writer guard; the final fixture uses individually safe batch extended cost and a sale that overflows the FIFO summary, demonstrating rollback at close.

## Implemented boundaries

- Product create/update validate normalized box quantity and price as safe integers while retaining floor/round/clamp semantics. `sortOrder` rejects nonfinite and magnitude above `MAX_SAFE_INTEGER`, but retains fractional/negative finite positions because it is a sort position, not an integer counter.
- Purchase and opening batch quantities now require safe positive integers after existing purchase floor behavior; rounded cost is safe integer. A safe `qtyBase * unitCostFen` must also remain safe before a batch write.
- `RecordLineInput.qty` is optional as it already had a runtime fallback. Absent `qty` falls back to `qtyBase`; present nonfinite/unsafe qty rejects, and finite nonpositive values retain historical fallback behavior. `qtyBase`, amount, list price, derived list amount, unit price, discount and order total are checked before transaction entry.
- `saveRecord` constructs/validates lines and order total before `ensureOpenSession`, so invalid records don't create an otherwise-empty session or outbox entry.
- Close, patch add/undo, session refresh and migration validate persisted summary fields within their existing write transaction. Safe integer patch counter increments/decrements preserve the old missing-`patchedCount` zero default. Summary arithmetic overflow therefore aborts the same transaction rather than leaving header/children/session/outbox partially committed.
- Adjustment quantity policy remains finite-only with signed/zero/round-to-zero semantics unchanged, per existing contract. No integer-only constraint or sign/type rule was added.

## Verification

- Final focused command: `pnpm exec vitest run tests/repo-numeric.test.ts tests/repo.test.ts tests/repo-concurrency.test.ts tests/session.test.ts tests/session-reports.test.ts tests/calc.test.ts tests/fifo-exhaustive.test.ts` — **6 files / 205 tests passed**.
- Full test/build intentionally not run: lead coordinates them after concurrent worktrees' sources settle. No production DB/network, SQL, real ledger, push or deployment.

## Remaining limits / review notes

- Writer-side persisted per-row and session-summary bounds are protected, including repeated safe sales whose closed-session total would overflow (real rollback regression). `calc.ts` itself remains unchanged to avoid throwing during render/read calculations.
- Repeated signed finite adjustments can make a read-time aggregate inventory quantity exceed safe-integer range; the adjustment contract explicitly retains finite-only signed semantics and no global inventory aggregate is persisted by these repo writers. UI/read-time aggregation over such a pathological ledger remains outside this task's guarantee.
- Review Task4c backup validator's product `sortOrder` rule against this API's supported fractional positions; I notified its owner, without touching its files.
