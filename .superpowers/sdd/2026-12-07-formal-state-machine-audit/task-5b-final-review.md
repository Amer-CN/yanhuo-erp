# Task 5b final scoped review — c3709ab

Assessment: **Approved** for the scoped Task 5b fix.

Reviewed the exact `c3709abc92772253f69ab2a48c178618c6447fc4` commit against `b7145d2a54abe79a15f0850be2808cbc6ca331b2`, along with the initial review `task-5b-review.md`, the latest `task-5b-report.md`, the numeric brief, implementation diff, and recorded focused verification artifacts. The fix commit changes only `src/db/calc.ts`, `tests/calc.test.ts`, `tests/repo-numeric.test.ts`, and the report. It leaves the initial numeric writer implementation in `src/db/repo.ts` unchanged. Other existing concurrent worktree changes were not reviewed as part of this scope. No source/test changes, agents, or broad test/build runs were made during this review.

## Previously reported findings

- **I1 — addressed.** The accepted real-writer scenario uses two individually valid batches `(qty=1,cost=M)` and `(qty=1,cost=M−1)`, followed by three one-unit sales in separate closed sessions; `M = Number.MAX_SAFE_INTEGER`. The report records the pre-fix third session persisting `M−1` where the exact rounded weighted fallback is `M`, although the persisted result was within the safe-integer range. The fix accumulates nonnegative safe-integer quantities and extended costs as `BigInt`, then computes the nonnegative half-up rounded quotient exactly. The formula `(2*cost + qty)/(2*qty)` with integer division implements half-up rounding; output conversion is safe because a positive-weight average is bounded by the largest safe individual unit cost. The exact path is keyed by product, so a malformed legacy batch marks only that product for historical fallback and does not divert another product from its exact accumulator. Zero total quantity yields zero. The time-effective opening-batch filter remains before accumulation. No introduced precision or ordering regression was found in the reviewed change.
- **M1 — addressed.** The latest report now distinguishes close/patch/`writeClosedSummaries` validation inside the existing write transaction from refresh and migration calculations validated before their write transactions. It explicitly disclaims a concurrency guarantee for those reads.
- **M2 — addressed.** The report separates the historical run from the fresh fix-round run, states that the historical command included a nonexistent `tests/session-reports.test.ts` and that only six existing suites ran, identifies the corrected opening-time fixture as a test setup mistake rather than a product failure, and records the selected durable RED separately from the fresh GREEN and typecheck.

## Evidence reviewed

- `task-5b-fix1-red-final.log` records the selected pre-fix run: **4 failures / 6 passes / 98 skipped** across two files. The failures include both row orders of the `M−0.5` tie, the large quantity-sum precision case, and the real three-session public-writer persistence case.
- `task-5b-fix1-focused.log` records **6 files / 215 tests passed** for the focused repository, session, calc, and FIFO suites.
- Fresh scoped rerun by this reviewer: `pnpm exec vitest run tests/calc.test.ts tests/repo-numeric.test.ts` — **2 files / 108 tests passed**. This covers the direct exact-average cases and real three-session public-writer reproduction. It does not rerun the broader six-suite command.
- `task-5b-fix1-typecheck.log` is empty, consistent with the report's recorded `pnpm exec tsc --noEmit` exit 0; typecheck was not rerun during this review.
- Product-local fallback isolation and zero-total-quantity behavior were checked from the implementation branch logic, not added as new tests. No concrete unresolved arithmetic uncertainty remained to justify another run.

## Boundary

Approval covers the scoped Task 5b change and the findings above. The implementation preserves the old nonthrowing floating calculation for a product containing negative, fractional, nonfinite, or unsafe legacy batch values; exact weighted-average behavior is claimed only for nonnegative safe-integer batch quantities and costs. This review does not claim an infinite-domain proof or verify unrelated read-time aggregate arithmetic. Full integrated tests/build remain pending with the lead after concurrent work settles.
