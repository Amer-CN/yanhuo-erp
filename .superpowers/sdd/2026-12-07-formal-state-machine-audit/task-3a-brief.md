# Task 3a — outbox push/ack and clear-marker pre-drop ordering

This is a serial sub-gate of parent Task 3. Read `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-3-brief.md`, `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-3-integration-notes.md`, and the in-progress Task2b report before starting. Do not use sync-candidate prose as confirmation without a real harness regression.

## Scope
- Modify only `src/db/sync.ts` / `src/db/outbox.ts` if a defect is confirmed.
- Tests only `tests/sync-ack.test.ts`, `tests/sync-cursor.test.ts`, `tests/sync-inbound.test.ts`, `tests/outbox.test.ts`, `tests/sync-parent-pages.test.ts`, and any narrowly justified new sync test file.
- Model only `formal/tla/OutboxPushAck*`, `PullReplay*`, selected results; use Task1 runner.
- Report `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-3a-report.md`.
- No SQL/schema/RPC/protocol version change/deps/UI/production network/push/deploy or other worker.

## Priority 1: Push revision acknowledgement model and actual confirmation
Model queue row, in-flight sent revision/payload, remote post accepted state, local current business value, current queued revision as distinct variables. Required invariant: ack can remove a queue row only if its current revision still equals the sent revision (legacy revision-less identity rules need their exact `queuedAt/op` check). A local business+outbox enqueue is atomic. Retry after HTTP acceptance + ack lost is at-least-once, not automatically a correctness defect; explain idempotent server and revision semantics.
Run existing `tests/sync-ack.test.ts`, add a RED only if source evidence reveals a missing race.

## Priority 2: Clear marker persisted before dropping old outbox rows
Code path: `resolvePullStart` stores localStorage clear marker/cursor, then separate rw transaction deletes outbox rows with `queuedAt < clearedAt`, then `syncNow` continues to push. Reproduce actual localStorage/IDB ordering under an injected deletion transaction failure; run sync again where remote clear marker is now equal to stored marker. Assert the pre-clear upsert is never posted after retry, the local row is not silently lost, same-millisecond or later queue writes (`queuedAt >= clearAt`) remain protected, and reattempt resolves by a concrete policy.
First obtain RED against current code. If confirmed, devise a durable idempotent retry state: e.g. don't durably advance clear mirror until queue drop is confirmed (but check retry/probe behavior), or persist a pending drop obligation with clear marker. Keep clearEpoch/baseline/reconnect interactions safe. Never delete business rows merely to make the outbox safe. Add TLC `ClearDrop*` or integrated PullReplay model with distinct crash/failed-drop phase and a real retry path; fixed config must preserve same-ms later edits and pass required action coverage.

## Priority 3: Cursor / overlap / replay composition, only if exact schedule exists
Use real remote-page fake harness for the Task3 brief’s suspected interactions. Existing code advances cursor past rows skipped because local outbox pending, relying on subsequent push/overlap/daily replay; model the complete convergence path and classify accepted/potential data loss, don't call a skip bug by itself. The composite `(ts,id)` localStorage cursor is two writes, but first-request overlap resets id and daily replay may repair old holes; reproduce a durable missing row before fixing. Capped clear replay may resume in a later round without `suppressRemoved`, but first prove reachability under page limits and `lastReplayDate` conditions. Keep page size/MAX_PAGES actual algorithm abstracted to at least two pages.

## Tests / execution
- TDD for every confirmed change, actual syncNow + mock REST/fake IndexedDB, not helper-only simulation.
- Run `pnpm exec vitest run tests/sync-ack.test.ts tests/sync-cursor.test.ts tests/sync-inbound.test.ts tests/outbox.test.ts tests/sync-parent-pages.test.ts`; then applicable Task1 runner configs; full `pnpm test`; `pnpm build` before commit.
- At TLC, classify expected buggy invariants separately from exhaustive fixed configs; if an injected failure action is modeled, config needs explicit bounded crash/fail point and repeated retry action coverage. No unbounded temporal progress claim without Fairness.
- Keep logs/results only in a fresh unique `formal/tla/results/task-3a-<uuid>/`; never delete prior generated outputs. Explicit stage only allowlisted files, report RED/GREEN and raw/state counts; complete shared Task3a only after an independent review.
