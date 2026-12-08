# Formal Task4c: validate backup/recovery rows and recompute session-only summaries

Execute after Task4a/4b and current Task3a review gate. Read parent Task4 brief, Task4b raw input triage, Task2b report, and use the explicit user ruling: reject the ENTIRE backup when an included session has an unknown `status`, or `status='closed'` with missing/invalid `closedAt`; preserve original local ledger; legal v1 backups that omit the whole `sessions` collection remain compatible. Never guess status/time or silently drop rows.

## Scoped files
- Add a side-effect-free `src/db/backupValidation.ts` operating on unknown/raw BackupFile data; do not import sync/repo modules or add cycles.
- Call validation from `parseBackup`, `importMerge` (typed API direct callers), `restoreLocalBackup` / snapshot restore *before* replacement transaction, recovery safety snapshot allocation or any destructive side effect.
- Modify only `src/db/merge.ts`, `src/db/dataRecovery.ts`, `src/db/backup.ts` as needed; tests only `merge.test.ts`, `backup.test.ts`, `data-recovery.test.ts` or one narrow new file.
- No schema/API cloud/RPC/SQL changes, deps, UI preview work, real ledger, push/deploy.

## TDD requirements
1. Raw JSON sessions: `{status:'closed'}` without closedAt; `{status:'mystery'}`; malformed row types; infinite number via JSON `1e999`; test parse/import/restore boundaries. Old local state snapshot must include every business table, outbox, conflicts, pending/undo and syncMeta pause/maintenance generation. Assert rejection before replacement, no new incomplete recovery marker/snapshot if validation occurs before side effects, original ledger/outbox unchanged.
2. Compatible legacy inputs: v1 backup omitting `sessions` entirely is legal (existing tests retained); omitted `patchedCount` continues current fallback behavior. Known supported old fields are not dropped. Avoid making unknown future non-session fields a fatal blanket rejection unless needed by numeric invariant and justified.
3. Session-only import: local orders/lines exist; incoming newer/winning closed session row carries stale summary; no ledger row has new ID. Real pre-fix RED asserts correct union-derived snapshot now matches actual `sessionReport`, that a second identical import creates no updatedAt/session outbox churn; keep status and lifetime patchedCount merge policy. This recomputation stays in importMerge transaction + same batch outbox list.
4. Raw restore validates before `runMaintenance`/captureCurrent safety snapshot when possible; if validation requires direct API checks before maintain, safe since backup input is immutable and no DB mutation occurs. Do not let `restoreSnapshot` bypass guard by passing file direct.
5. Every invalid-backup refusal says what table/session and field is invalid and that local data was not changed; must not catch and downgrade validation error to `[]` or a success toast.
6. Numeric model: define accepted finite/safe integer domains in backupValidation (money/qty/count) based on existing types/writers; do not over-reject legitimate negative prices/reasons where domain allows them. Include infinity 1e999 and unsafe integer boundary tests. Do not expand this task to all ProductInput/RecordInput writer validation—route those to Task5/5b if later confirmed. Valid products, batches, orders, lines, adjustments, sessions legacy fixture all round-trip unchanged.

## Verification / output
Run focused tests, full pnpm test/build, matching finite RecoveryInput/SessionMerge model if created with nonvacuous actions. Record RED/GREEN, actual pre/post database state, strict boundary and legacy compatibility. Explicit stage/commit allowed source/tests/models/evidence only. Report `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4c-report.md`; independent review gate follows. Do not do plan/task scope creep outside this list.
