# Formal Task3a final review fix wave — sync clear provenance and source-faithful models

## Context/base
Initial Task3a commit `8dcd61c` contains real source fixes for dropping old queue rows before publishing the clear mirror and advancing overlap-page requests from actual page tails. Scoped review found the runtime fixes sound in direction, but model verification insufficient and one actual second-write failure gap. Fix baseline is `8dcd61c` in the isolated `opening-stock-carryover` worktree. Review `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-3a-review.md` and original `task-3a-report.md` before work.

## Required findings

### A. Clear-detection progress must survive partial localStorage publication AND capped replay continuation
Current order is IDB drop → localStorage cursor reset → localStorage cleared mark. If cursor reset succeeds and cleared-mark write throws, retry sees cursor 0 and returns before the marker probe. Queue rows are safe because IDB deletion committed, but clear provenance is lost; tombstones could lose `suppressRemoved`, especially if full replay is capped and continues on another round.

Implement a small durable per-scope clear/replay obligation in `syncMeta`, atomic with dropping old outbox rows. It must be consulted before the zero-cursor early return and before pushing. Publication of reset cursor / clear mirror can be retried safely while the obligation remains. Keep clear provenance until all required full/daily replay pages are exhausted; carry suppress-removal through capped continuation. On successful full scan (not capped), only then mark completion/delete obligation. A process crash after any single localStorage write must leave a retryable obligation. Same-millisecond/newer queue rows (`queuedAt >= clearedAt`) remain; business rows stay local until normal tombstone pull. Handle a newer remote clear arriving while an older obligation remains, without dropping rows newer than the newer mark or losing old progress. Keep reconnect-baseline/epoch guards as real constraints.

TDD: use localStorage shim that throws specifically on the `yh-sync-cleared-at` write AFTER allowing `yh-sync-last-pull` reset; assert a durable obligation remains, then retry sync, ensure old pre-clear row is not posted, correct tombstones are suppressed across pages/capped continuation, and same-ms/new rows survive. Also inject IDB drop failure and verify retry; retain previous RED test.

### B. Fixed ClearDrop model must actually cover failed deletion and retry
The reviewed fixed config previously made DropFail/RetryDrop unreachable. Rework one source-faithful model with distinct steps/phases for:
1. IDB transaction atomically persists retry obligation + drops `< mark` rows, or fails/rolls back both;
2. cursor/mirror localStorage publication with fail points after first/second write;
3. full replay pages, capped cursor continuation with clear-provenance retained;
4. successful completion clears obligation only after replay complete;
5. attempted POST separately observes currently queued rows and records server acceptance.
Fixed and buggy configs use the same safety invariant; no `Fixed` condition inside the property. Fixed config must reach `DropFail`, `RetryDrop`, `CursorResetSuccess`, `MirrorWriteFail`, `ReplayPage`, `ReplayContinue`, `ReplayComplete`, same-ms preservation, and `Push` of an allowed post-clear row. Required action coverage must be nonzero. Explicitly bound rows/pages/failure count.

### C. PullReplay models actual ordered page-tail request + monotone persisted watermark
Represent a small ordered set of rows, each `(updated_at,id)`, per-page fetched rows constrained by query cursor/limit, applied/pending/invalid status, requestCursor, persisted watermark cursor. Page tail advances request cursor exactly; persisted watermark is monotone and only follows code's exact applied/page rules. Cover overlap first page that ends below watermark and two-page tail, plus capped probe/continuation and pending/invalid obligations. Fixed safety predicates must not branch on a config `Fixed` boolean. Use buggy/fixed different transition implementations/configs, same invariant; no fabricated `requestCursor += PAGE_SIZE` independent of returned tail. Real TS server-filtered page regression already exists; preserve it.

### D. OutboxPushAck must model the behavior required in Task3a brief
Represent:
- atomic local business write + outbox enqueue (with legacy and revisioned rows);
- snapshot payload/row sent separately from mutable current business value/outbox row;
- remote POST acceptance separately from local ACK;
- local rewrite to a new revision during POST;
- ack comparison: revision equality, else legacy `queuedAt/op` equality;
- lost ACK then retry/idempotent post.
Fixed model must actually execute enqueue, post, rewrite, ack/no-delete-new-revision, lostAck/retry, legacy ACK rule. Use finite no-ABA row identities/revisions or explicitly bound write count; no reusable r0→r1→r0 identities that counterfeit safety. Source invariant is ack only removes the sent queue identity, never a newer revision.

## Scope
Allowed source: `src/db/sync.ts`, `src/db/outbox.ts` only if needed and specifically explained. Allowed tests: `tests/sync-inbound.test.ts`, `tests/sync-cursor.test.ts`, `tests/sync-ack.test.ts`, `tests/outbox.test.ts`, `tests/sync-parent-pages.test.ts`, plus one narrow test file if needed. Allowed models/results: `formal/tla/ClearDrop*`, `PullReplay*`, `OutboxPushAck*`, fresh unique evidence folder.
No Task3b parent/child/conflict source, no Task4 protocol/recovery code, no schema/RPC/deps/UI, no production network/SQL/real ledger/push/deploy. Keep 10000 pending fail-closed cap.

## Verification/report
- Read current source again (Task3a original commit plus no other Task3 fix yet). Preserve TDD for new real failure. Run focused 5 sync files specified by task-3a-brief + any new test.
- Run all relevant TLA configs with Task1 runner; every fixed safety config must be independent of config booleans, complete exhaustive search, required action coverage; expected buggy violations exact; no parse/runtime/timeouts classed expected. State bounds/times documented.
- Full `pnpm test`, `pnpm build` before commit. Report true commands, outputs, RED/GREEN, limits. Commit explicit scoped files, no generated metadata directories/metadir/classes/JARs. Append fix section to `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-3a-report.md`.
- Re-review one fix package; do not proceed to Task3b until clean or a ruling resolves all open issues.
