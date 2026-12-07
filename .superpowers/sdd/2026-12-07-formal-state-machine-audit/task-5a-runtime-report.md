# Formal Task 5a runtime fix report

## Scope

Completed the runtime/script fix round for Task 5a. Changed only the UI/draft runtime, its focused test/browser harness, and this report. The separate Task 5c model work remains owned by its model worker; no `formal/tla/DraftLifecycle*` or `UiSubmit*` files were edited.

The existing Task 5a report and X01–X21 boundary classification remain at [task-5a-report.md](task-5a-report.md). That report documents the already-completed device-target and duplicate-submit fixes and prior model outcomes. This fix round adds mounted-instance ownership fencing for the retained late-submit counterexample. Task 5c model report is tracked separately at `task-5c-model-report.md` and is not represented here as completed evidence.

## Root cause and fix

The retained pre-fix browser RED in `.superpowers/formal/task5a-late-submit-red.log` used a real native IndexedDB transaction barrier. Submit A's orders/lines transaction was held, the user left A, editor B mounted on the shared `yh-record-draft:new` key and persisted note `newer-B`, then A committed. A's completion unconditionally cleared the shared draft, and the assertion observed `stored note=None`.

Added a realm-local opaque `symbol` owner per draft storage key. A hook claims ownership in a layout effect only after its mount commits. Its owner-aware clear, persist, empty-draft cleanup and pending flush paths check that exact token. Cleanup flushes while the hook still owns the key, then releases ownership with a token comparison; StrictMode setup/cleanup can safely reclaim the same token. A later mounted editor replaces the map owner, so a retired closure cannot mutate that editor's key.

`RecordEditor` also tracks mounted state. After a repository write resolves or rejects, the old component returns before draft clearing, toast publication, `onSaved`, or busy-state updates unless it is still mounted and owns the key. The underlying successful repository write is retained. The callback that would close the editor is suppressed when its originating editor has been retired. Same-mounted edits while a save is pending retain the existing policy: inputs remain enabled and a successful save clears that editor's draft.

The browser harness now gates the write using a real separate native IndexedDB `readwrite` transaction over `orders` and `lines`, kept alive by native IDB requests. It does not mock the save or the storage write. Browser fixture cleanup closes each IDB handle on success, transaction error/abort and thrown fixture work, and closes context/browser in nested `finally`. The isolated context blocks service workers, sets sync-disabled localStorage before bootstrap, and routes requests only to the exact approved scheme/host/port tuple. Parser tests reject trailing-dot loopback spellings (`127.0.0.1.` and `localhost.`).

## TDD and verification evidence

- Existing RED: `.superpowers/formal/task5a-late-submit-red.log` records the actual native-IDB delayed submit failure: `late submit A removed newer draft B: stored note=None`. It predates this fix round and was not recreated after the source change.
- New draft ownership unit regression was run before implementation and failed because `claimDraftOwner` was not present. After implementation, `pnpm exec vitest run tests/recordDraft.test.ts tests/session.test.ts` passed **2 files / 19 tests**.
- `python -m unittest discover -s tests -p test_e2e_state_machine_draft.py -v` passed **3/3** URL-origin self-tests, including exact-host trailing-dot rejection. The pre-fix run of these added cases failed for both trailing-dot hosts because parsing stripped the final dot.
- `python scripts/e2e-state-machine-draft.py` passed. Output included:
  - `StrictMode setup/cleanup, target remount, pending flush and retired callbacks passed`
  - `native IDB helper abort and thrown-work paths reject and close handles`
  - `local reopen target verified; two synchronous clicks: 1 order`
  - `two synchronous purchase clicks: 1 batch`
  - `late old submit: durable order A retained; newer-B stored; editor B remains active`
  - `OK: isolated local UI flows passed`
- The new delayed flow specifically confirmed A's persisted order note is `submitted-A`, localStorage retains B's `newer-B`, and B's note input remains visible after A's transaction commits.
- `pnpm exec tsc --noEmit` passed with no diagnostics.
- `git diff --check` passed for the owned paths (Git emitted only its line-ending normalization warning for `PurchasePage.tsx`).
- One initial harness attempt timed out because patching `IDBDatabase.prototype.transaction` did not intercept Dexie's cached transaction factory. It was replaced with the separate native locking transaction described above; the full browser run then passed. No app/source failure is inferred from that harness instrumentation attempt.

No full suite/build, TLC run, remote API, production ledger, or physical-phone test was run in this fix round. No Vite server is part of the deliverable; the owned local watcher/browser job was stopped after verification.

## X01–X21 and model boundary

The prior Task 5a report's X01–X21 table remains the coverage classification for unrelated UI groups. This fix only adds direct runtime evidence for the X06 editor remount boundary, X11 submit/leave completion, and X12 stale callback isolation. It does not claim expanded coverage for the other X groups. Existing `DraftLifecycle`/`UiSubmit` results in the prior report remain the earlier model results; the requested source-faithful delayed completion model is being handled separately under Task 5c.

## Files changed

- `src/App.tsx` (existing same-device last-closed filter retained)
- `src/ui/RecordEditor.tsx`
- `src/ui/pages/PurchasePage.tsx` (existing same-callback save fence retained)
- `src/ui/recordDraft.ts`
- `src/ui/useRecordDraft.ts`
- `tests/recordDraft.test.ts`
- `scripts/e2e-state-machine-draft.py`
- `tests/test_e2e_state_machine_draft.py`
- `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5a-runtime-report.md`

## Remaining boundary

The hook flushes its captured pending draft snapshot on cleanup. No separate browser regression was added for a programmatic `setDraft` immediately followed by unmount before React's persistence effect has queued that render. Current browser coverage checks pending cleanup flush and the real user leave/save interleaving. The successful-save policy for edits made in the same still-mounted editor remains unchanged and is not revision-fenced.
