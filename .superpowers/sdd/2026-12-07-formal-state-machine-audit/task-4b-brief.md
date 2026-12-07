# Task 4b: seedIfEmpty maintenance 写保护

## Context and authorized scope
Independent native-browser probe `.superpowers/formal/boot-maintenance-verification.md` reproduced that `runMaintenance('fixture', () => seedIfEmpty())` returns true and writes eight sample products, the `seeded=yes` marker and eight outbox rows while the real sync-control row still has `maintenance=true`; real `assertWritable()` throws SYNC_MAINTENANCE in that same scope. The fixed sample IDs/StrictMode marker make this idempotent, but maintenance write gating is missing.

Allowed source/test files only:
- `src/db/seed.ts`
- Create `tests/seed.test.ts`

Report `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4b-report.md`. No backup/App/sync/other source files, dependencies/schema/RPC/SQL/network/production data/push/deploy. Task4a works only backup.ts/backup.test.ts; this scope is disjoint, but coordinate build/tests to avoid concurrent package/build jobs.

## Required behavior
- `seedIfEmpty` must call the existing `assertWritable()` both before starting a mutating transaction and again inside its current transaction covering products/settings/outbox/syncMeta.
- During maintenance it rejects with existing `SyncMaintenanceError`/code `SYNC_MAINTENANCE`; no product, seeded setting, or outbox writes occur.
- Preserve seeded marker behavior (`yes` returns false/no writes), nonempty-products path (mark seeded only as currently intended), fixed sample IDs, standard outbox atomicity and one syncWanted only after actual seed commit.
- Don't claim/modify “duplicate seed” behavior; the probe did not find duplicate IDs. Don't change boot sequence or introduce a new sync protocol.

## TDD
1. Add real fake-indexeddb test using the production `runMaintenance` and `seedIfEmpty`, no stubbed maintenance booleans. Capture counts/full arrays for products/settings/outbox; invoke maintenance callback and verify current source returns true while state maintenance remains true and DB grew (RED for desired rejection).
2. Assert inside same maintenance callback that `assertWritable` independently throws `SYNC_MAINTENANCE`, demonstrating the canonical guard.
3. After fix, same call rejects; exact arrays/counts remain unchanged and maintenance lease releases into paused non-maintenance state.
4. Normal non-maintenance first seed still adds expected 8 sample IDs + outbox; second call returns false/no additional changes; inject outbox failure to verify atomic rollback if existing tests don't already cover it.

## Verification
Run `pnpm exec vitest run tests/seed.test.ts tests/repo.test.ts tests/sync-control.test.ts`, then full `pnpm test` and `pnpm build` once before commit. Use bundled Node/pnpm prefix. No model change necessary unless a tiny MaintenanceSeed model is added with required action coverage and fixed-invariant proof; no TLA tautology.

Commit only seed.ts and seed.test.ts, report exact RED/GREEN, maintenance state before/after, command outputs and boundaries; complete shared task12. Don't stage worktree sidecars.