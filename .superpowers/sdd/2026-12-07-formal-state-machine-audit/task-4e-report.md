# Formal Task4e — refuse unsafe derived summaries during backup merge

Status: implemented; scoped verification passed; independent review and lead's final combined gate remain pending. Scope limited to `src/db/merge.ts`, `tests/merge.test.ts`, this report, and the task RED/GREEN/typecheck logs.

## Finding and implementation

Addressed final branch review I1. Backup rows may each be finite safe integers while `sessionReport` over the resulting ledger union computes unsafe rounded totals. `importMerge` now checks the derived report before merging it into any preserved session summary or writing the corresponding session. A single helper takes exactly `ReturnType<typeof sessionReport>` and checks each known report entry with `Number.isSafeInteger`; it does not validate unknown summary extensions or backup input fields. On failure it throws a domain-level message identifying the session and unsafe summary field, explaining that no merge committed and the original local ledger was retained.

The same helper is called at both write paths:

1. Incoming/winning closed-session derivation (`derive`, session-only and incoming-closed-session path; former line 202).
2. Append-induced recalculation for locally closed sessions after new batches/orders/lines (former line 247).

Both execute within the existing encompassing readwrite transaction. Thus append-only ledger writes, products/settings, session updates, outbox, and sync metadata changes roll back together. No clamp, precision widening, unsafe BigInt conversion, or `validateBackup` input-rule change was introduced. Unrecognized `Session.summary` extension properties remain spread/preserved as before.

## TDD and regression evidence

### RED

Recorded in `task-4e-red.log`. First regression uses real `saveRecord`, `closeSession`, `exportBackup`, `parseBackup`, and `addPatchedRecord` APIs to make two offline branches from a shared closed session. Each branch export is parsed/validated; branch A's per-session revenue is exactly `Number.MAX_SAFE_INTEGER`, branch B's is `3`, and individual orders are safe. Importing branch B into A resolved on the unfixed source, adding one order and one line rather than refusing. The probe observed derived `revenueFen=9007199254740992`, exact union `9007199254740993`, and self-export rejection. The other RED regressions separately exercise (a) append-induced recomputation without an incoming session row and (b) a session-only closed winner over valid preexisting individual rows. All three correctly failed by resolving instead of rejecting on the unfixed source.

### GREEN and state preservation

`task-4e-green.log`: `pnpm exec vitest run tests/merge.test.ts tests/backup-validation.test.ts tests/data-recovery.test.ts` using the bundled Node/pnpm paths exited 0: **3 files / 87 tests passed, 0 failed, 0 skipped**. `task-4e-tsc.log`: `pnpm exec tsc --noEmit` using the bundled runtime exited 0.

Each refusal case snapshots and compares every Dexie table (`db.tables`, including all seven business tables and control/outbox tables) byte-for-value with the pre-import state after rejection. The public two-branch case also asserts the diagnostic is actionable and not the malformed-backup diagnostic. The overflow fixtures demonstrate exact rollback; supported nested summary-extension preservation is exercised by the existing non-overflow fixtures in the same focused run, along with no-churn tests. The new guard checks only derived report fields, before the preserved extensions are spread.

## Scope and remaining gate

No backup validator, repo/calc/sync/UI, plan, candidate classification, full audit report, matrix, SQL, remote/production data, push, or deploy files were changed. The implementation task spawned no child agents; the lead later dispatched a separate reviewer. No full suite/build was run within the task; the lead owns the combined gate. Independent review was required before treating I1 as formally cleared; the scoped approval is in task-4e-review.md.
