# Final independent scoped code review — sync/G27

Reviewer: independent agent `review-g27-fix`. Review time: 2026-12-08 03:32:33–03:36:04 Asia/Shanghai. This document is persisted by lead from the reviewer's complete final message; reviewer changed no files.

**Result: Approved bounded scope. No remaining Critical / Important / Minor finding in the final frozen source/test scope.**

BASE/HEAD reviewed: `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`; reviewed uncommitted helper `advancePendingLineForLocalWinner` and real call in `src/db/sync.ts`, plus `tests/sync-legacy-parent-tombstone.test.ts` and `tests/sync-missing-upsert.test.ts`.

| Frozen path | Git blob SHA-1 |
|---|---|
| src/db/sync.ts | 60f9aaa2116525eca19af955edaf22d87bc314ba |
| tests/sync-legacy-parent-tombstone.test.ts | 009479ff7b9e55ac6cacf96062e0191d77c36c82 |
| tests/sync-missing-upsert.test.ts | e2e9c99b704a3a41bc530fbba0194497913187cc |

## Findings resolved before approval

The reviewer independently found the first helper's `plan.repush` filter missed same-content keep-local rows. Under a faithful stateful HTTP fixture the local line disappeared. Final helper instead inspects admitted rows, excludes planned line put/delete and requires a current line; same-content also advances pending evidence. The authoritative exact-baseline RED has both failing branches. Final stateful tests cover differing and identical content, preserving local line in each case, repushing only when needed.

The first fixture separated GET responseRows and POST cloud Map. Final fixture reads/writes one Map and handles actual ledger/filter/cursor parameters; gift:false avoids compatibility-default noise on first readback. The earlier fixture runs remain historical, not the authoritative final RED.

## Source and transaction checks

- Helper runs inside the page RW transaction, before apply/drain; stores cover business tables, outbox, pending and syncMeta.
- Independent enqueue-failure injection showed pending advance rolls back to original tombstone, local line remains, no line queue, cursor unchanged; retry recovers.
- Old/equal pending versions and malformed live rows do not advance. Parent still queued does not drain. Manifest mismatch retains pending/hasMore.
- Pre-warmed 30-second repush throttle does not suppress pending drain's necessary atomic enqueue.
- A tested remote orderId mismatch did not graft; final POST retained local orderId.

## Independent executions and limits

Final reviewer `startVitest` run began03:35:53, elapsed10.64s, exit0: two G27 test files plus existing parent-pages and one Vite in-memory ACK-after-GET manifest probe, **3 files /32 tests passed**. No worktree files were changed. Seven additional in-memory guard probes passed: parent remains queued, old/equal versions, malformed live, enqueue rollback, warmed throttle, cross-orderId. Initial manifest probe placed the header before parent POST and was correctly overwritten; moving it to ACK-after-GET verified the intended boundary. That initial probe scheduling mistake is not a product defect.

The reviewer read final baseline-red and focused-green evidence. Transient probe stdout was reported in agent messages and was not saved as separate raw files; the committed source regression/raw logs are lead-retained evidence. These probes narrow review judgment but are not represented as persistent reproducible test files.

Approval excludes PendingLineReplay model (separate review), full pnpm test/build (lead-run), actual PostgREST/RLS/HTTP/SQL/cloud/production ledger, native multi-connection/crash, physical phones/iOS, arbitrary multi-order schedules and unbounded liveness. The author has not self-issued this approval.
