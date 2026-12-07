# Task 4b read-only re-review — `2f6f933..6f2c102`

## Findings from prior review

- **Important: interleaving test can hang before cleanup and leak hook/maintenance state — ADDRESSED.** The handshake is now raced against both a 250 ms acquisition deadline and seed settlement (`tests/seed.test.ts`, added helper). Cleanup is in `finally` and clears the timer, releases the maintenance callback and transaction gate, unsubscribes the reading hook, restores the transaction spy, awaits maintenance only if it was scheduled, and awaits seed settlement. The missing-hook regression uses `skipReadHook`, expects the bounded timeout, checks subscriber count and unchanged control state, and successfully acquires/releases a subsequent real maintenance lease; this explicitly checks cleanup rather than relying on test timeout.

## Scope and behavior checks

- **Bounded handshake and cleanup on all helper paths — ADDRESSED.** The `try/finally` encloses the handshake and assertion callback. Both the no-hook and normal interleaving paths converge through cleanup; the conditional maintenance await avoids awaiting an absent operation.
- **Real transaction interleaving retained — ADDRESSED.** The test still queues production `runMaintenance` from the actual `syncMeta` reading hook using `Dexie.ignoreTransaction`. A test-only gate delays only the seed RW transaction containing `products` until the actual maintenance callback signals lease acquisition. The maintenance callback is held while seeding proceeds, so the inner transaction guard is tested against acquired maintenance, not a mocked flag or fabricated guard result.
- **Missing-hook mode fails promptly and can acquire a lease afterward — ADDRESSED by the report and test source.** The bounded timeout produces the expected diagnostic; assertions check that the hook subscriber count returns to baseline, control state is unchanged, and a fresh `runMaintenance` callback observes an active lease which is subsequently released. The implementation report records the focused suite as 7/7 passing. I did not rerun tests in this read-only review.
- **No production change — CONFIRMED by the supplied exact diff.** The package changes only `tests/seed.test.ts`; no production files are altered.

## New breakage assessment

No new Critical or Important breakage identified in the scoped diff. The test-only transaction spy is restored in `finally`; its gate is limited to the products RW overload, while sync-control single-table transactions run normally. Verification is limited to source/diff inspection and the appended report: I did not run focused, full-suite, build, browser, or external checks.

## Verdict

**Prior finding addressed; scoped task approved.** The fix is test-only and closes the pre-handshake hang/leak path while retaining the real maintenance acquisition/seed transaction interleaving. The reported 7/7 seed tests are accepted as reported, not independently reproduced. Full-suite/build verification remains outside this rereview and pending the coordinated lead run.
