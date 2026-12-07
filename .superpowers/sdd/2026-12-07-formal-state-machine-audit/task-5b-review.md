# Task 5b scoped review — e34866d

Assessment: **Needs fixes**.

Reviewed exact commit `e34866d6a7bf27530968831ab4591003a860b58c`, its brief, implementation report, initial RED log, and the full scoped source/test diff. Source scope is exactly `src/db/repo.ts` and new `tests/repo-numeric.test.ts`; the third committed file is the Task 5b report. `git diff e34866d -- src/db/repo.ts tests/repo-numeric.test.ts` was empty during review. Other concurrent workspace changes were left untouched. No source/test mutation, agents, broad tests, build, or real-ledger access was performed.

## Critical

None found.

## Important

### I1 — A safe final summary can conceal overflow in FIFO weighted-cost arithmetic

Locations: `src/db/repo.ts:485`, `489–491`, `741`, `795`, `853`, `1052`; unchanged arithmetic dependency `src/db/calc.ts:73–82`, `208–219`.

`safeSummary` validates only the final numeric fields. Two batches accepted by the actual batch writer can overflow the intermediate sum in `productAvgCostFen`, after which division/rounding produces a safe integer. A subsequent session can therefore persist an already imprecise FIFO cost while every `safeSummary` check passes. This is persisted arithmetic, beyond the explicitly deferred signed read-only inventory aggregation.

Read-only Node arithmetic probe performed in this review:

- Let `M = Number.MAX_SAFE_INTEGER`.
- Batch A: quantity 1, cost M; batch B: quantity 1, cost M−1. Both individual extended costs satisfy the new writer guard.
- Exact accumulated cost is `18014398509481981`; JavaScript accumulates `18014398509481980` (unsafe).
- Current average becomes `9007199254740990` (safe). Exact average rounded to the nearest integer is `9007199254740991`.

Public-writer reproduction to add: create those two batches for the same product with deterministic FIFO order; sell quantity 1 in each of two separate sessions so each persisted consumed-cost summary is independently safe; a later quantity-1 sale is uncovered and uses this weighted fallback. Closing the later session currently persists cost M−1, which passes the final-output guard. Use revenue M (list price 0 is supported) so gross remains safe and does not mask the issue. No raw corrupt DB fixture is needed.

Requested fix: guard the relevant intermediate arithmetic at repository snapshot persistence boundaries (or compute it exactly there), without turning render-time calc helpers into throwers. Add a real public-writer RED/rollback test showing the unsafe intermediate aggregate cannot silently enter a persisted summary. Rejection must preserve the pre-close session, rows and outbox exactly. The brief's arithmetic-at-write requirement is not satisfied by checking only final values.

## Minor

### M1 — Transaction claim in the implementation report is too broad

`task-5b-report.md:19` states that close, patch add/undo, refresh and migration validate summary fields “within their existing write transaction.” Close, patch add/undo and `writeClosedSummaries` do. However, `refreshSessionSummary` reads/calculates at `src/db/repo.ts:817–820` before its write transaction at 821, and migration reads/calculates through 1052 before entering `writeWithOutbox` at 1054. Invalid computed summaries still reject before any mutation in those paths, but validation and source reads are not protected by the committing transaction. Correct the report to distinguish these cases; do not claim a concurrency guarantee absent from the code. The new tests do not exercise numeric migration/refresh rollback.

### M2 — Keep historical and fresh verification claims distinct

The durable initial RED log confirms **63 failures / 3 passes / 66 tests**, mostly public API promises resolving instead of rejecting. The known earlier fixture/setup issue must remain distinguished from an invariant failure. The dedicated extended-cost RED and final **6 suites / 205 passes** are reported in the implementation report; a separate durable raw log for those runs was not present among Task 5b artifacts inspected. They were not independently rerun in this read-only scoped review. The listed final command names seven paths, including `tests/session-reports.test.ts`; the report should explain the six-suite result if that path is not a suite. Lead owns final integrated full test/build verification.

## Checks that are sound

- Product nonfinite guards run before writes; normalized box/price values must be safe while finite floor/round/clamp behavior remains. `sortPosition` intentionally retains negative fractional positions.
- Batch normalized quantity, unit cost and extended cost are checked before writing.
- Line base/display quantity, list price, amount, list product, derived unit price/discount and running order total are validated. Absent display qty falls back; present NaN/Infinity/unsafe display qty rejects. Finite nonpositive display qty keeps the historical fallback. The required list-price field rejects missing/nonfinite values. Derived display unit price supplied by callers remains intentionally recomputed from amount/base quantity.
- `saveRecord` builds all lines and checks the order total at 593–597 before `ensureOpenSession` at 600. Numeric rejection therefore cannot create an empty open session or its outbox entry. Order-total tests also start from an empty DB and compare complete state.
- Close, patch add and undo summary checks are inside their existing ambient transaction. Undo calculates the summary before deletions; its counter check occurs after deletions but exceptions abort the same transaction. `writeClosedSummaries` validates all target summaries before bulk writing, so a rejected target does not commit a partial set of session snapshots/outbox entries.
- New tests call actual exported repository writers. Their `state()` snapshots include all seven business tables/settings plus the outbox, with exact `toEqual` checks after rejection. The update outbox failure probe uses a valid update and restores its spy in `finally`. The manually seeded MAX patch count is a deliberate counter-boundary fixture, not evidence that realistic users can perform MAX patches.
- Valid fractional normalization, signed/zero adjustment behavior, gifts, and missing legacy `patchedCount` add/undo fallback are explicitly covered. The adjustment API deliberately still accepts finite unsafe signed values under its existing policy; the guarantee must not be described as all quantities being safe integers.
- Cross-layer fractional sort compatibility is currently respected: the repository regression retains `-0.25`; `src/db/backupValidation.ts:91–93` checks finite safe magnitude without rounding/integer restriction, and `tests/backup-validation.test.ts:78–88` explicitly retains `-0.25` through export/parse/import/direct restore. Those files were inspected only for compatibility, not modified or included in this commit's source scope.

## Explicit residual limitation

Repeated signed finite adjustments can overflow or lose precision in read-only global inventory aggregation; individual finite unsafe adjustments remain legal by the retained adjustment contract. Other unbounded read-only cross-record totals are not proven safe by these per-row and persisted-final-summary checks. No infinite-domain proof is claimed. I1 differs because the overflow feeds a persisted FIFO summary despite a safe final result.

Approval can follow a focused fix/evidence for I1 and correction of M1's report wording. This review does not authorize a broad calc rewrite, production changes, push, or deployment.
