# Ledger Command Idempotency and Backup Integrity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent a recovered sale draft from recording a second sale, and prevent backups that declare complete order manifests from restoring or exporting incomplete order groups.

**Architecture:** Each new/patch draft carries a durable `commandId`; new order ID is that command ID, and the order carries a canonical submission fingerprint. Repository writes check the existing order both before preparation and inside the business/outbox transaction, returning the committed order for an identical retry and refusing changed content under the same command. A shared whole-file order-group check validates modern manifests and line parents/sums; export calls it before claiming complete manifests, while parse/import/restore already use it. Legacy backups without the complete-manifest capability remain compatible, but any manifest they do contain must be complete.

**Tech Stack:** React 18, TypeScript, Dexie / IndexedDB, Vitest, fake-indexeddb.

**Spec:** The user authorized the two local candidate fixes from the prior read-only analysis; retain local-first offline sales and recovery pause/snapshot semantics. No remote deployment, production SQL, or real-ledger writes.

## Global Constraints

- Sale write and outbox enqueue stay in the same IndexedDB transaction.
- A retry with an unchanged `commandId` and payload never creates a second order or line set.
- Reusing a `commandId` with changed payload fails visibly and leaves order, lines, session summary, and outbox unchanged.
- Current backup files that declare `completeOrderManifest: true` contain every declared child exactly once, with the matching total.
- Backup validation happens before recovery snapshot/mutation; refusal preserves all local tables and sync control.
- Legacy backups without the modern capability remain importable under their existing no-manifest policy.
- No production SQL, remote sync, real ledger, push, or deployment.

## Review Focus

- Two retries overlap before the first transaction commits: the second writer must read the first committed order inside its own transaction and enqueue nothing new. Test in `repo.test.ts` with real fake-indexeddb transactions.
- The same command ID is reused with a changed amount or payment method: reject and preserve exact local state. Test in `repo.test.ts`.
- An old persisted draft has no command ID: loading upgrades it once, and subsequent reloads preserve the generated ID. Test in `recordDraft.test.ts`.
- A modern manifest is missing a child, has an extra child, duplicate child ID, wrong parent, or wrong total: reject before export/import/recovery mutation. Cover representative missing child and wrong total cases in `backup-validation.test.ts`; the shared validator handles the other malformed forms.
- A legacy backup without the capability/manifest remains accepted. Test in `backup-validation.test.ts`.

---

## File Map

- Modify `src/ui/recordDraft.ts`: persist `commandId`, upgrade legacy draft objects, and expose a UUID helper for new draft/reset boundaries.
- Modify `src/ui/useRecordDraft.ts` and `src/ui/RecordEditor.tsx`: guarantee a new/patch draft has an ID before save, pass it to the repository, and allocate a new ID after “save and next”.
- Modify `src/db/types.ts`, `src/db/repo.ts`, and `src/db/sync.ts`: store the submission fingerprint on the order, make new and patched sale writes idempotent, and permit the optional fingerprint through validated remote projection.
- Modify `src/db/backupValidation.ts` and `src/db/merge.ts`: check whole-order parent/manifest/total consistency and validate freshly exported backups before setting the modern capability.
- Modify `tests/recordDraft.test.ts`, `tests/repo.test.ts`, and `tests/backup-validation.test.ts`: persist the regressions at the behavior boundaries.

## Task 1: Persist and enforce sale command identity

**Files:**
- Modify `src/ui/recordDraft.ts`
- Modify `src/ui/useRecordDraft.ts`
- Modify `src/ui/RecordEditor.tsx`
- Modify `src/db/types.ts`
- Modify `src/db/repo.ts`
- Modify `src/db/sync.ts`
- Test `tests/recordDraft.test.ts`
- Test `tests/repo.test.ts`

**Interfaces:**
- `RecordDraft.commandId?: string` accepts old drafts; normalized new/patch drafts always receive a UUID before persistence/submission.
- `RecordInput.commandId?: string` is optional for existing repository callers; `saveRecord` and `addPatchedRecord` use it as the order ID when supplied.
- `SalesOrder.submissionFingerprint?: string` stores canonical normalized command content and is included in the remote order whitelist.

- [x] **Step 1: Add failing draft persistence tests**
  - Test that a legacy new draft without `commandId` gets one when loaded and that saving/reloading the normalized draft retains it.
  - Test that independent new/patch drafts receive distinct IDs; unchanged restored draft retains its original ID.

- [x] **Step 2: Run draft tests to verify RED**
  - Run: `pnpm exec vitest run tests/recordDraft.test.ts`
  - Expected: failures because command identity is absent/unpreserved.

- [x] **Step 3: Add failing repository idempotency tests**
  - Call `saveRecord` twice with the same literal `commandId` and same input; assert one order, one line group, unchanged outbox rows, and both calls return the same persisted order ID.
  - Reuse the same `commandId` with a changed amount; assert rejection and exact preservation of order, lines, open-session count, and outbox.
  - Repeat the identical-command test for `addPatchedRecord`; assert `patchedCount` increments once.

- [x] **Step 4: Run repository tests to verify RED**
  - Run: `pnpm exec vitest run tests/repo.test.ts`
  - Expected: duplicate orders/patch counts or missing API behavior before implementation.

- [x] **Step 5: Implement draft identity and repository idempotency**
  - Generate a UUID for each new/patch draft, persist it through load/save and draft reset, and pass it only to new/patch repository writes.
  - Compute a canonical fingerprint from normalized operator, payment method, note, explicit target session (if any), and ordered normalized lines.
  - For an existing order at the command ID, return it only when the fingerprint matches; reject mismatches.
  - Recheck inside the transaction before checking session status/writing. On a matching concurrent retry, clear its pending outbox item list and skip all business/session writes and derived-summary refresh.
  - Keep one-off direct API calls compatible by generating a fresh ID when `commandId` is omitted.

- [x] **Step 6: Run focused draft and repository tests**
  - Run: `pnpm exec vitest run tests/recordDraft.test.ts tests/repo.test.ts`
  - Expected: both files pass; all existing save/edit/patch behavior remains intact.

- [x] **Step 7: Commit Task 1**
  - Commit the passing draft identity, repository idempotency, and focused tests as `fix: make sale draft submissions idempotent`.

## Task 2: Enforce complete modern order groups at backup boundaries

**Files:**
- Modify `src/db/backupValidation.ts`
- Modify `src/db/merge.ts`
- Test `tests/backup-validation.test.ts`

**Interfaces:**
- Extend `validateBackup` whole-file checks across `orders` and `lines` after row-level validation.
- `completeOrderManifest: true` requires every order to have a nonempty unique `lineIds` array whose children are exactly the lines for that order and whose amount sum equals `totalFen`.
- Any included line must reference an included parent order; duplicate line IDs and cross-parent membership are rejected.
- Legacy files without the capability may omit manifests; their existing import policy is preserved.

- [x] **Step 1: Add failing whole-file gate tests**
  - Modern missing-child, extra-child, duplicate-ID, wrong-parent, and wrong-total fixtures are refused by `parseBackup` and direct `restoreLocalBackup`.
  - Assert restore refusal leaves every current Dexie table/control row byte-for-byte equivalent.
  - Exporting an incomplete local modern order refuses instead of returning `completeOrderManifest: true`.
  - A valid modern group and an existing legacy file without the capability remain accepted; a malformed submission fingerprint is refused.

- [x] **Step 2: Run backup validation tests to verify RED**
  - Run: `pnpm exec vitest run tests/backup-validation.test.ts`
  - Expected: incomplete modern groups are currently accepted by parse/restore/export.

- [x] **Step 3: Implement the shared group validator and export gate**
  - Build order/line ID maps once and validate parent presence, unique IDs, exact manifest membership, and safe-integer totals.
  - Route every rejection through the current backup error wrapper so users are told no import/replacement occurred and local data remains.
  - Validate the assembled `exportBackup` result before returning it; do not change recovery snapshots or legacy capability semantics.

- [x] **Step 4: Run focused backup/merge/recovery tests**
  - Run: `pnpm exec vitest run tests/backup-validation.test.ts tests/data-recovery.test.ts tests/merge.test.ts`
  - Expected: valid and legacy backup behavior remains; malformed modern order groups are rejected before mutation.

- [x] **Step 5: Commit Task 2**
  - Commit the passing whole-order gate and tests as `fix: reject incomplete modern order backups`.

## Final Verification

- [ ] Run the full test suite: `pnpm test` (report any timeout separately; baseline had one `fifo-exhaustive` timeout under concurrent full-suite load, and its isolated rerun passed 4/4).
- [ ] Run production build: `pnpm build`.
- [ ] Review `git diff --check`, the complete diff, and `git status`; confirm no production/remote operations occurred and pre-existing root worktree files remain untouched.

## Self-Review

- Both requested behavior risks have their own task, RED test, implementation, and focused verification.
- The fingerprint is included in the existing order JSON schema whitelist; no server SQL migration is needed.
- The order ID remains the idempotency key, so current outbox and sync uniqueness stay aligned.
- The backup capability gate covers the exact unsafe route: exported modern backup → parser/import/recovery validation.
- Legacy files lacking manifests retain current compatibility rather than being silently reclassified as malformed modern files.
