# Task4a report

Status: DONE_WITH_CONCERNS (scoped regression GREEN; shared full suite has two out-of-scope sync failures).
Commit: `0b6afbf fix(backup): compare native schema versions in Dexie units` (exactly backup.ts and backup.test.ts). Shared task-11 completed after focused/full/build evidence; lead explicitly authorized scoped commit with unrelated full-suite failures recorded.

## Implementation and evidence

Read plan, authoritative native-browser report/probe fixture, refreshed task4a brief, implementer contract, TDD and writing-good-tests. Claimed task-11 and task-12 before writes. Initial task4a brief was empty/task4b missing; refreshed briefs were read before production changes. No source-only startup scheduling hypothesis was implemented.

`src/db/backup.ts` now compares `idb.version / 10` with logical `SCHEMA_VERSION`. Dexie7 is native70 and Dexie8 is native80. Result `version` and snapshot `schemaVersion` still contain native units. The independent `needsSessionMigration` fallback and missing-database early return are unchanged.

Changed exactly two tracked files: backup.ts (one comparator plus explanatory conversion) and backup.test.ts (native fixture and regressions). Native fixture recreates v7 stores/indexes including conflicts composite index and remoteOrderUndo keyed by orderId, without syncMeta. Distinct products/batches/orders/lines/adjustments/sessions/settings are written with marker1 and bound order. The persisted snapshot's complete seven-table data equals the inserted pre-upgrade fixture; subsequent actual Dexie open reaches native80 and original order remains identical. Tests reopen Dexie in finally to preserve subsequent cleanup. No App/useBoot changes: arbitrary startup scheduling safety remains unproven; reported browser observations establish comparator defect only.

## TDD

Using bundled node/pnpm with bundled node bin prepended to Path:

RED: `pnpm exec vitest run tests/backup.test.ts` on unchanged backup.ts: 1 failed, 9 passed (10). Native70 case failed `expected undefined to be type of 'number'` at snapshotId assertion; 80/90 current/newer no-snapshot, native80 migration fallback, and legacy native2/native20 all passed. This isolates the version-unit omission from session migration.

GREEN: after conversion, `pnpm exec vitest run tests/backup.test.ts tests/data-recovery.test.ts`: 2 files, 23/23 passed. Covers all seven exported table contents and native units, native80/90 no snapshot, native80 migration-needed fallback, original native2 plus native20 legacy fixture.

## Full verification

`pnpm test`: 31 files; 478 passed / 2 failed / 480 total, zero skipped. Failures outside Task4a scope:
- tests/sync-ack.test.ts: `outbox 与业务快照共用只读事务，等待 HTTP 时事务已经结束`: expected fetchTransactions length1, got2.
- tests/sync-cursor.test.ts: `纯网络错误不做降级：只发一次推送并原样上抛`: expected fetchMock calls1, got2.

Shared sync.ts and related tests are actively modified by Task3a; no claim that full suite is green. Lead notified with exact failures; no out-of-scope fix attempted. Two existing deliberate failure-injection warnings also printed (remote undo summary, opening summary).

`pnpm build`: standalone after failed suite prevented the gated build; tsc --noEmit and Vite passed (2130 modules). Existing backup dynamic/static import chunk warning retained.
`git diff --check -- src/db/backup.ts tests/backup.test.ts`: passed.

## Self-review / limitations

Conversion changes only trigger comparison, preserves raw result/snapshot values and both trigger conditions. Native fixture matches inspected history/schema and independent browser fixture, not a mocked Dexie version. Backup target auto-opening remains the existing separate backup DB path; no demonstrated need to change it. No models added/modified and no TLC proof claimed. Browser probe not rerun; no browser/device/production acceptance claimed. No dependency/schema/network/SQL/real-ledger/push/deploy operations. Plan/spec/probe artifacts and Task3a edits unstaged.
