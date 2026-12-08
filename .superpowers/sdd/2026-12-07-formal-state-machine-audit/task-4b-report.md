# Task4b report

Status: focused GREEN; source committed; task-12 remains in progress pending lead's coordinated full test/build verification.
Commit: `2f6f933 fix(seed): guard sample initialization during maintenance` (exactly seed.ts and new seed.test.ts). `git diff --check` passed; commit has no sibling source/probe/sidecar artifacts.

## Scope and implementation

Read authoritative native-browser report and refreshed task4b brief, implementer contract, TDD and writing-good-tests. Shared task-12 claimed before writes. Source changes limited to seed.ts: import existing assertWritable and call before initialization transaction and again as first operation in existing products/settings/outbox/syncMeta RW transaction. No schema/outbox/sync/App/UI changes.

## TDD evidence collected

Bundled Node/pnpm prefix used (bundled Node bin prepended to Path).

RED: `pnpm exec vitest run tests/seed.test.ts`: 1 failed, 4 passed (5). Real runMaintenance callback independently verified assertWritable throws SYNC_MAINTENANCE. Current unguarded seed persisted sample1..8, seeded=yes and eight new outbox rows while complete captured syncMeta state still maintenance=true. The unchanged-store assertion printed these actual arrays; expected SYNC_MAINTENANCE instead observed that failed state-equality assertion. This was the confirmed maintenance bypass, not a dependency/mock error.

GREEN after guard additions: same seed-only command: 5/5 passed. Maintenance callback snapshots every main database store while lease active; guarded seed rejects code SYNC_MAINTENANCE and complete rows (including active control state) remain identical. After lease release state is paused=true, maintenance=false, ownerId=null; local seed then succeeds, adding eight fixed IDs and eight queue rows (existing queue row retained), repeat returns false and all rows stay identical.

Other checks: concurrent calls simulate StrictMode and only one succeeds; sample1..8 fixed products and product upsert queue rows preserved; already-seeded empty DB unchanged; preexisting product path marks seeded and preserves own product/outbox; actual outbox creating-hook throw aborts transaction and leaves complete arrays unchanged, subsequent retry succeeds.

Additional real interleaving regression exercises inside-transaction guard separately. Actual syncMeta precheck read hook queues production runMaintenance with Dexie.ignoreTransaction; its RW control acquisition queues before seed RW transaction. Real maintenance lease is held while seed attempts commit. No guard or maintenance boolean is mocked. Temporary removal of only transaction-internal assertWritable: `pnpm exec vitest run tests/seed.test.ts -t "maintenance acquired after the precheck"` RED, expected error SYNC_MAINTENANCE but received `{value:true}`. Restore inner guard: same filtered command GREEN (1 passed, 5 deselected). The complete later suite runs all six without skips.

Combined focused final: `pnpm exec vitest run tests/backup.test.ts tests/data-recovery.test.ts tests/seed.test.ts tests/repo.test.ts tests/sync-control.test.ts` at 17:00:40: 5 files / 126 tests all passed, zero failures/skips (backup10, data-recovery13, seed6, repo74, sync-control23). No warnings. Import grouping-only cleanup followed (no behavior change).

## Verification coordination

Task4a already committed separately as 0b6afbf. Its full run was 478/480, two explicit Task3a shared-source sync failures reported in Task4a report. Its standalone tsc/Vite build passed. Per lead's follow-up instruction, Task4b ran combined focused after Task3a's focused job finished and holds separate full/build for a single coordinated lead final run after source commits. Shared task12 completion awaits that evidence. Do not infer a passing full suite from pre-change or concurrent results.

## Self-review

Production diff is exactly three additive lines (import plus guard before/inside transaction). Existing product generation, fixed IDs, yes marker and count branches, enqueue call and post-commit syncWanted placement remain intact. Tests use actual DB tables, SyncCoordinator and outbox hooks; guarded failures snapshot every store, including syncMeta unchanged while maintenance lease is active. Outside the maintenance callback expected acquire/release control transitions are checked separately from business arrays. Read-hook interleaving is a controlled test schedule, not a browser/multi-connection proof. No known scoped correctness concerns; awaiting combined full verification is the remaining gate.

No models/TLC claims, browser probe rerun, external network/SQL/real-ledger/push/deploy/dependencies. All authoritative browser artifacts retained untouched.

## Fix round 1/5 — review finding #1 (test cleanup)

Commit: `6f2c102 test(seed): bound maintenance handshake and clean failed schedules` — tests/seed.test.ts only; no production source change. Shared task12 remains in progress pending read-only re-review.

Review found that the interleaving test awaited `active` without a bound and its `finally` assumed maintenance had started; if the read hook failed to fire, the test could hang and leave the gate/hook/lease behind.

TDD RED: added a `skipReadHook` self-check against that failure path. `pnpm exec vitest run tests/seed.test.ts -t "interleaving harness exits"` timed out at 500ms with the original unbounded wait. After adding a race against seed settlement and bounded 250ms acquisition deadline, the same missing-hook case produced the expected timeout and cleaned up; the first assertion was adjusted to the bounded-timeout diagnostic. The broad seed suite then surfaced an interleaving schedule issue (seed transaction could enter before acquisition callback); a test-only gate now holds only seed's actual RW transaction until production `runMaintenance` callback signals acquisition. No production guard or maintenance state is mocked. This makes the intended schedule deterministic while preserving a real maintenance acquisition.

GREEN: `pnpm exec vitest run tests/seed.test.ts`: 7/7 passed, zero skips. The normal interleaving still proves transaction guard rejection; the missing-hook case exits promptly, removes its reading hook, and proves a subsequent real maintenance lease can acquire/release (no leaked owner/heartbeat). Finally now always clears deadline, releases both gates, unsubscribes hook, restores transaction spy, awaits maintenance only if it was acquired, and awaits the seed promise.

Production source unchanged in this fix round. Task4b follow-up is test-only in tests/seed.test.ts; report appended. Controller will run combined full/build after sync gate; not run here. Awaiting read-only re-review before marking shared task12 complete.
