# Formal Task4c — backup validation and session-only summary import

Status: implemented and focused verification passed; final combined full test/build remains the lead's gate. Base read at start: `6f2c102d29265ca84ab05516f00997ede1458108`.

## Delivered behavior

- Added pure `src/db/backupValidation.ts`, importing only AppData as a type. It validates every included known collection and all included rows before writes. Required products/orders collections remain required; omitted legacy optional collections remain accepted. IDs/keys, known string/boolean fields, manifests, dates, numeric fields and session summary objects receive shape validation. Unknown extra fields are retained; non-session enum strings are not restricted to today's enum members.
- `parseBackup` calls the shared gate before constructing its compatible normalized envelope; unknown root/data metadata and row properties survive parsing. Existing omitted envelope metadata/default collection behavior remains. Syntax/invalid-envelope errors and table/row/field refusals state that local data was preserved and advise checking the complete backup. No row status or row timestamp is invented and no malformed row is filtered out.
- `importMerge` calls the same gate before assertWritable/transaction. Direct typed callers cannot bypass it. The append-only existing-header policy and incompatible aggregate refusal from `1ce2165` remain intact.
- `restoreLocalBackup` validates before entering runMaintenance/captureCurrent/createSnapshot/replacement. It returns a rejected Promise for invalid typed input. Existing `restoreSnapshot` already delegates here, so no backup.ts changes were needed; snapshots cannot bypass validation.
- Import derives each included winning closed session's summary from the authoritative orders/lines/batches union inside the existing readwrite transaction, even when no new ledger rows exist. It derives before canonical comparison/write, preventing repeated stale snapshot imports from first overwriting a correct local snapshot. A correction whose only remaining difference is the incoming stale snapshot/timestamp reuses the current row, avoiding updatedAt/outbox churn. Closed-over-open selection and max lifetime patchedCount still use unchanged mergeSessionPair. Existing append-induced summary repair and outbox rollback remain in the same transaction.

## Numeric and date contract

Money in fen, base-unit/display quantities, sortOrder, patchedCount and stored summary totals/counts must be finite safe integers in `[-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]`. Known optional legacy fields (e.g. line qty, patchedCount, updatedAt on old ledger rows; report extension fields voidedCount/voidedFen/uncoveredQty) are checked only when present. This task does not add business sign rules to other ledger rows, prices, adjustment types or reasons. The established opening-stock invariant additionally requires qtyBase > 0 and unitCostFen === 0. Source writers round stored line unitPriceFen/qty and document integer fen/base units; this validation does not modify writer APIs.

Required dates use actual calendar component validation, followed by finite timestamp parsing, so February 30, non-leap February 29, April 31, month13, hour24, minute60 and invalid offset components are rejected without relying on Date.parse rollover. YYYY-MM-DD applies to batch received/production/expiry dates; timestamps accept existing ISO UTC/offset and historical timezone-less forms without reformatting them. Optional absent dates stay absent.

## TDD evidence

All initial source changes followed the real RED run:

1. `pnpm exec vitest run tests/backup-validation.test.ts tests/merge.test.ts tests/data-recovery.test.ts` (bundled Node/pnpm prefix): **20 failed / 36 passed**. Validation tests resolved instead of rejecting; direct typed import persisted the unrelated product and bad session; direct restore resolved after creating a pre-recovery snapshot and changing generation; the session-only test retained orderCount99/revenue999 rather than actual orderCount1/revenue1000.
2. First implementation GREEN with existing backup/repo regressions: **5 files / 140 tests passed**.
3. Supplemental boundary RED: **3 failed / 44 passed** in backup-validation/data-recovery: opening cost10/qty0 accepted and unknown root/data metadata dropped. Minimal guards/spreads fixed these. Direct/snapshot invalid-session and exact-state matrix already passed in that run.
4. Additional real RED for an invalid stored summary `uncoveredQty`: **1 failed**, since the field previously escaped validation; known optional report numeric fields now use the safe integer domain.
5. Invalid raw JSON/envelope error-contract RED: **4 failed**, since syntax/default envelope messages omitted preservation guidance. Parser errors now include that guidance without swallowing validation failures.

Final focused command (using the bundled command below):

`pnpm exec vitest run tests/backup-validation.test.ts tests/merge.test.ts tests/data-recovery.test.ts tests/repo.test.ts tests/backup.test.ts tests/session.test.ts tests/session-reports.test.ts`

**6 existing matched test files / 176 tests passed, 0 failed, 0 skipped**, job `pwsh-1a298fbf92f541b3`, exit0. The requested session-reports pattern does not match a separate file; the six actual files are backup-validation34, merge27, data-recovery19, repo74, backup10, session12. No tests/backup.test.ts edits were made.

Bundled prefix used for commands:

```powershell
$env:Path = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin;' + $env:Path
& 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs' exec vitest run ...
```

`pnpm exec tsc --noEmit` passed earlier (job `pwsh-c7baf7f6ee9e4247`, exit0). Final concurrent rerun (`pwsh-a9b0e54fabc548c5`) failed ONLY at `src/db/sync.ts(2424,3) TS2741: Property scanCursor is missing ... required in PullPassResult`. This file is actively edited by the independent Task3a worker. Lead confirmed ownership and notified that worker; this task did not alter sync.ts. Therefore this report makes no blanket final typecheck/build claim.

Per the direct lead instruction, full pnpm test/build are reserved for the final combined run. Focused suites and a previous successful typecheck do not substitute for that gate. `git diff --check` found no whitespace errors (shared unrelated CRLF warnings were visible).

## Review fix round 1 (review `task-4c-review.md`)

Addressed Important I1 and Minor M1, plus adjacent writer compatibility confirmed with Task5b/lead. TDD RED for I1: `vitest run tests/merge.test.ts -t '扩展字段|追加早单'` produced **3 failures / 26 skipped**, concretely losing nested `summary.futureAudit` for (a) append-induced affected closed-session recomputation and (b) session-only imports with either an absent prior session or a present local session. Fixed both merge.ts recomputation paths by shallow-preserving winning/current summary extras and spreading the authoritative `sessionReport` fields last. Canonical comparison uses the combined object; regression confirms nested properties survive, parsed input remains unchanged, and repeat import creates no updatedAt/session/outbox churn. Focused GREEN: 3 files / 82 tests passed (merge, validation, recovery), after narrowing the validator function to return `void` so it does not claim a false TypeScript type refinement. `ValidatedBackupShape` documents the actual raw structure separately: products/orders required, known optional collections optional, row payloads unknown at the type level.

Adjacent Task5b compatibility evidence exposed fractional Product.sortOrder as intentionally lawful. Added a regression which initially failed because a finite `-0.25` was rejected as non-integer; validator now accepts finite sortOrder within safe magnitude without truncation, while still rejecting Infinity and values beyond `Number.MAX_SAFE_INTEGER`. New test exercises actual export → JSON parse → import → direct restore round-trip and verifies `-0.25` each time. This changes only backup acceptance to match the persisted writer contract; money and quantity domains remain safe integers.

## Preservation and compatibility evidence

- Actual JSON `1e999` is explicitly verified to parse to Infinity before asserting products.priceList, batches.unitCostFen and lines.amountFen refusals. Unsafe integer rejection, exact positive/negative safe boundaries, signed prices/adjustments, malformed collections/rows, malformed summary/strings and strict invalid dates are exercised.
- Raw JSON → parse → import, typed restore and a stored snapshot carrying invalid input all reject for unknown session status, missing closedAt, calendar-invalid closedAt, null batch rows and infinite price. Each route compares the original seven business tables, outbox, conflicts, remote pending lines, remote undo, *every* syncMeta row, localStorage map and the complete independent snapshot list. All remain exact. No maintenance generation/paused state change, recovery marker or safety backup is created by invalid input. A preinserted source snapshot is retained unchanged.
- The real session-only JSON import has local order1000/line1000 and a newer closed incoming summary99/999 with zero orders/lines/batches added. The expected complete literal report is orderCount1, lineCount1, revenue/cash1000, cost0, gross1000, uncoveredQty1 and all other totals0. Original ledger arrays remain exact; the repeated same incoming backup leaves the session (including updatedAt) exact and queues no outbox row.
- Existing aggregate refusal/compatible missing-child repair, existing-ID skip behavior, outbox failure rollback, session selection/lifetime max counter and repo missing-patchedCount increment/undo tests all pass.
- Existing legal v1 omitted-sessions parser/restore/snapshot tests remain unchanged and pass. The new positive fixture round-trips products/batches/orders/lines/adjustments/open sessions including missing patchedCount and unknown future non-session enum strings/extra row fields. Missing legacy display qty remains absent. Root/data unknown metadata survive parser normalization.
- The prior permissive raw-session characterization in merge.test.ts was deliberately replaced with refusal assertions under the user's explicit whole-file-refusal decision. It was not weakened to tolerate ledger loss. No other old fixture had to be changed to conceal a validation or ledger failure.

## Scope, self-review and limits

Source writes: only src/db/backupValidation.ts, src/db/merge.ts, src/db/dataRecovery.ts. Test writes: only tests/backup-validation.test.ts, tests/merge.test.ts, tests/data-recovery.test.ts. This report is the only evidence file staged for this task. No backup/seed/sync/outbox source or tests were changed. No new DB schema/protocol/dependencies/UI/SQL/production ledger/cloud access, push or deploy. No subagents/reviewers dispatched.

Self-review retained the existing transaction/outbox composition, validated every included row even if its ID would be skipped by append-only merge, and checked repeated stale-summary behavior. Root metadata preservation is parser-level; the database still has only its existing known tables. Ordinary product/record writer numeric validation is outside this task and remains for its assigned owner.

No new RecoveryInput TLA model was created: the shared pure precondition followed by the existing recovery transaction is demonstrated by actual three-boundary/no-side-effect tests. An abstract action assigning ValidInput would add no independent transaction/validation evidence. No new formal proof is claimed. Native multi-connection, production HTTP/cloud and device acceptance were not performed. Independent review and lead's full combined test/build remain required.
