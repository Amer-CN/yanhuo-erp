# Formal Task4a review

## Spec Compliance verdict

PASS for commit `0b6afbf` (`8dcd61c..0b6afbf`), limited to [backup.ts](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts>) and [backup.test.ts](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/tests/backup.test.ts>). Read the requested brief, implementation report, authoritative native-browser evidence and exact diff once. Read-only source review confirmed the current two file hashes match the diff's resulting blobs (`6c66136`, `3d282b0`). No source changes or test runs were performed during this review.

## Strengths

- [backup.ts:175–177](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts#L175>) converts native version to Dexie units before comparison with logical schema8. Native70 maps to7, native80 to8, native90 to9; native7 is not treated as Dexie7. The installed Dexie implementation independently uses the same divide/multiply-by10 mapping.
- Native result version and pre-migrate schemaVersion remain unchanged at [backup.ts:161](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts#L161>) and [backup.ts:186](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts#L186>). The missing-database early return at [backup.ts:163](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts#L163>) and independent session-migration fallback at [backup.ts:177](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/src/db/backup.ts#L177>) are preserved.
- The native fixture at [backup.test.ts:85–132](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/tests/backup.test.ts#L85>) matches the declared v7 stores/indexes, including the conflicts compound index and remoteOrderUndo primary key, and omits v8 syncMeta at native70. Its session-bound order and marker1 prevent the migration fallback from masking the comparator regression.
- [backup.test.ts:232–253](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/tests/backup.test.ts#L232>) requires a native70 pre-migrate snapshot, native-unit metadata and exact equality for all seven populated exported tables, reopens the current Dexie database in finally, then checks native80 and the unchanged order. [backup.test.ts:256–306](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/tests/backup.test.ts#L256>) covers native80/90 no-migration skips, native80 migration-required capture and legacy native2/native20 capture.

## Critical issues

None.

## Important issues

None.

## Minor issues

None introduced by the reviewed change.

## Evidence and boundaries

The [implementation report:17–30](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-4a-report.md#L17>) reports the expected native70 RED, focused backup/data-recovery GREEN23/23, build pass and full-suite478/480. The two reported failures are active, out-of-scope sync tests (sync-ack transaction/fetch count and sync-cursor network retry count). This is not a fully green suite; these results are reported evidence, not independently rerun here. Static review raised no concrete doubt requiring the permitted focused backup rerun.

The [authoritative native-browser evidence:6–10](<F:/AIXM/烟花爆竹/.agents/worktrees/opening-stock-carryover/.superpowers/formal/boot-maintenance-verification.md#L6>) reproduces the original native70 comparator omission and explicitly does not reproduce startup ordering loss in its natural migration-required control. This commit does not fix or prove boot ordering, provide model proof, establish snapshot consistency under concurrent writes, or claim post-fix browser/device/production acceptance. Concurrent sync/seed work is outside this review.

## Assessment

**Approved** for the Task4a version-unit comparator and regression-test scope. No in-scope fixes required.
