# Task 4a: 修复 Dexie 升级前快照版本单位判断

## Context and authorized scope
Native isolated Chromium probes in `.superpowers/formal/boot-maintenance-verification.md` reproduced a data-safety defect at HEAD 8dcd61c. Read this brief first and the full probe report/evidence before source changes.

Allowed source/test files only:
- `src/db/backup.ts`
- `tests/backup.test.ts`

Write report to `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4a-report.md`. No App/useBoot/main changes, sync/outbox/protocol changes, schemas/migrations, dependency changes, network/SQL/real-ledger/push/deploy. Only implement Task4a; Task4b is a different worker/file scope and may proceed in parallel.

## Reproduced defect
Dexie logical schema `SCHEMA_VERSION=8` maps to native IndexedDB version80. `snapshotBeforeOpen()` reads `idb.version` (native units) then compares it directly to `SCHEMA_VERSION` (Dexie units). A genuine native70 / Dexie v7 DB with valid v7 stores, orders already assigned to sessions, and `sessionsMigrated='1'` returns `{created:false,version:70}` without a `pre-migrate` backup; three actual App cold starts upgraded70→80 with no snapshot. Exact independent native-browser evidence, source hashes and tool/runtime boundary are in `.superpowers/formal/boot-maintenance-verification.md` and `.superpowers/formal/boot-probe/`.

## Required implementation
- Add an explicit conversion/comparison between native IndexedDB database version and Dexie logical version; verify the appropriate mapping from Dexie v7/v8 and preserve backward database versions. Do not only change result fields: `SnapshotBeforeOpenResult.version` and `SnapshotRow.schemaVersion` keep native version units.
- Snapshot before open when logical native Dexie schema is older than SCHEMA_VERSION OR when session migration is actually required; current app's `needsSessionMigration` fallback remains active even if schema version is current.
- A missing native database (created on open) still produces no pre-migration snapshot.
- Do not touch runtime modules just to make test run. No new dependencies.

## TDD and tests
1. Add RED to `tests/backup.test.ts` that creates a genuine Dexie-v7-compatible native database at version70, with same historical indexes/stores, no v8 syncMeta, distinctive products/orders/lines/session/settings and `sessionsMigrated='1'`; invoke `snapshotBeforeOpen()` before Dexie opens main DB. Assert snapshot ID exists, reported native version/schemaVersion remain70, and exported pre-migrate backup rows exactly match old db (including batch etc if present).
2. Run test against current source; expected fail specifically `snapshotId` absent due unit mismatch.
3. Apply minimal conversion fix; GREEN.
4. Preserve/extend existing native v2/version20 migration test and add a current native80, marker='1' no-snapshot test, plus session-migration-required path at v8 still snapshots.
5. Run `pnpm exec vitest run tests/backup.test.ts tests/data-recovery.test.ts`; full pnpm test + pnpm build before commit. Use bundled node/pnpm prefix from project docs/ledger.
6. Product/test change count and exact before/after row reads go in report; no model proof is required for this one comparator, do not claim browser acceptance unless rerun native probe against production build (optional if safe, report unrun otherwise).

## Commit/report
Commit exactly backup.ts + backup.test.ts. Append RED/GREEN, full suite/build output, 70↔80 conversion rationale, scope and limitations. Do not stage plan/spec/probe outputs or sibling worker changes. Complete shared task11 after tests and commit; return status, SHA/subject, focused/full/build, concern, report path.