# Formal Task 3a report

## Scope/result

Task 3a audited outbox push/ack, clear-marker queue suppression and pull overlap pagination. Only `src/db/sync.ts`, `tests/sync-inbound.test.ts`, `tests/sync-cursor.test.ts`, and Task3a TLA modules/configs were changed. No parent/child/conflict adoption, UI, protocol, SQL, schema, dependency or production network work was done.

## TDD RED/GREEN

1. **Clear mark/drop ordering (confirmed G4):** a real fake-IDB `syncNow` test injected `db.outbox.bulkDelete` failure after remote clear-marker detection. Before the fix, the marker/cursor mirror was already published; retry skipped deletion and pushed the old pre-clear upsert. The test failed because `pushBodies` contained `o-failed-drop`. The fix deletes `queuedAt < mark` first, then resets cursor and publishes the cleared mirror; retry is idempotent. Same-millisecond rows remain (`queuedAt >= mark`), and the business row is never deleted by the drop. GREEN passes.
2. **Marker publication storage failure:** a real localStorage shim failed on `yh-sync-last-pull`. RED/GREEN verifies the old mirror and old cursor remain visible when publication fails after queue deletion; a later sync re-probes, does not post the pre-clear row, and still posts the same-ms row.
3. **S42 overlap composition (confirmed):** a real server-like fake filters rows by `(updated_at,id)` and serves 1,200 rows below an existing watermark. With the old `requestCursor = cursor`, page one ended below the persisted watermark and page two repeated/ceased, returning only 500 rows. The fix keeps the persisted cursor monotone but advances request pagination from the true page tail (`nextCursor(rows, requestCursor)`); all 1,200 rows are pulled and URL predicates show true page-tail continuation. Capped probe uses the request tail as well.
4. **Revision ACK:** existing `tests/sync-ack.test.ts` already exercises revision-safe removal and legacy `queuedAt/op` identity. No source race was missing, so no ACK production change was made. POST success followed by lost ACK remains at-least-once and depends on server idempotency/revision fencing.

## Source changes

- `resolvePullStart`: drop old outbox rows before publishing clear mirror/cursor reset; publication order is cursor reset then cleared mirror. A failed drop leaves the old mirror, so retry repeats the obligation. `< mark` and business rows are preserved.
- `pullOnce`: separate request scan cursor from persisted watermark. Persisted watermark remains monotone; subsequent requests and capped probe follow the actual page tail.

## Formal models/evidence

Fresh evidence directory: `formal/tla/results/task-3a-20261207-a1d4c901/`.

- `OutboxPushAck_fixed.cfg`: TLC 2.19 / Java 21 exhaustive success, 44 generated / 18 distinct states. Invariant `InvAckRevisionSafe` captures sent/current revision fencing.
- `ClearDrop_buggy.cfg`: expected `InvNoPreclearPush` counterexample, raw exit 12, 2 generated / 2 distinct states.
- `ClearDrop_fixed.cfg`: TLC exhaustive success, 5 generated / 4 distinct states; same-ms protection is explicit.
- `PullReplay_buggy.cfg`: expected `InvNoSkippedUnobligated` counterexample, raw exit 12, 2 generated / 2 distinct states.
- `PullReplay_fixed.cfg`: TLC exhaustive success, 57 generated / 24 distinct states; invariants cover monotone watermark, applied subset, and request-tail progress.

These are finite algorithm models. They do not prove JavaScript `Date.parse`, browser localStorage crash semantics, Dexie/IndexedDB implementation, HTTP/PostgREST ordering, or unbounded liveness. Clear-marker scenarios are the marker path after protocol/epoch guards; reconnect baseline protection remains outside this sub-gate.

## Verification

- Focused required suite: **5 files / 125 tests passed** (`sync-ack`, `sync-cursor`, `sync-inbound`, `outbox`, `sync-parent-pages`). Existing best-effort injected-failure diagnostics remain expected.
- Full `pnpm test`: **31 files / 469 tests passed**.
- `pnpm build`: TypeScript and Vite/PWA build passed; existing `backup.ts` static/dynamic import chunk warning remains.
- TLC matrix: two expected buggy counterexamples and three fixed exhaustive-success runs above.

## Remaining boundaries/concerns

Task 3b owns parent manifest coherence, pending-line resolution and conflict adoption; these were intentionally untouched. Capped clear-replay provenance/suppressRemoved interactions remain a boundary for Task 3b/Task 4 where an exact reachable schedule and policy are required. No temporal fairness or production server proof is claimed.
