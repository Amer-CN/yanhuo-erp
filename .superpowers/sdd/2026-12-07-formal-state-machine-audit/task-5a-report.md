# Formal Task 5a — UI/draft audit report

## Scope and contract

Read `task-5-brief.md`, `source-coverage-extension.md`, `state-machines-repo.md`, `traceability.md`, Task 1 runner/report, and the exact implementer contract at `C:\Users\Admin\.croli\skills\subagent-driven-development\implementer-prompt.md`. No merge/recovery/sync/repo files changed. Scope edits are limited to `src/App.tsx`, `src/ui/RecordEditor.tsx`, `src/ui/pages/PurchasePage.tsx`, plus the requested tests/models/local browser script/report. No full suite or build was run, per lead coordination.

## Findings and fixes

### Cross-device last-closed local undo — confirmed, fixed

Isolated fresh Playwright context, sync disabled before bootstrap and outbound requests blocked. Wrote one `closed` session for `other-phone` into that fixture's IndexedDB, reloaded (necessary: raw native IDB writes do not notify Dexie `useLiveQuery`), and observed the local `RecordPage` show its `.last-session-bar` despite no local open session. This is a real mis-target risk because that bar has no confirm sheet and dispatches `reopenSession(target.id)`; the repository allows reopen of a latest closed session without a device check. `App.tsx` now selects today's last-closed session only when `s.deviceId === deviceId`, and includes `deviceId` in memo dependencies. The same fixture then showed no foreign bar. Added a later-dated local closed session; tapping the actual bar reopened only `local-closed-today`, while the foreign session remained `closed`. Global historical/report UI was untouched.

TDD evidence: browser RED exited nonzero with `foreign device's closed session is exposed as this phone's local undo target`; after the minimal filter, the same browser flow passed and asserted stored session statuses `{foreign:'closed', local:'open'}`.

### RecordEditor same callback-context duplicate save — confirmed, fixed

In the isolated browser, completed one actual order form, then invoked the actual `只保存` button twice synchronously in one page evaluation (`el.click(); el.click()`). Counted persisted IndexedDB `orders`, not UI calls: before fix, **2** orders existed. This reproduces a same-task invocation before React state busy guard takes effect in the chosen dispatch context; it is not a claim that ordinary separate native user clicks evade React's discrete-event flush.

Added `submittingRef` as an immediate per-editor admission fence before async work; it is set before await and released in `finally`, while retaining existing visual `busy` state and validation behavior. Re-running same browser fixture yielded exactly **1** order. Repository writes remain untouched; multiple mounted editors are separate intents and not asserted idempotent.

### PurchasePage same callback-context duplicate save — confirmed, fixed

On the real Purchase page, chose an existing product, entered a valid unit cost, and synchronously clicked the actual “保存这一条” button twice. Native IDB count showed **2** committed batches before the fix; the visible “今天已录 2 条” corroborated. Added `savingRef` admission fence plus existing state indicator, released in `finally`. Same fixture now shows one committed batch. No repository change.

## Draft domain and lifecycle

Production draft contract as read:

- `new` key: `yh-record-draft:new` (also legacy-read compatibility from `yh-record-draft`); its content may carry a `sessionId`, but the key is shared and `buildInputFrom` intentionally does not pin a session for new mode. A new order follows current active-session semantics. No invented “must remain bound to original session” restriction was introduced.
- `edit` key: `yh-record-draft:edit:<orderId>`; recovery envelope requires matching `orderId` on both outer target and draft.
- `patch` key: `yh-record-draft:patch:<sessionId>`; recovery envelope requires matching `sessionId` on both outer target and draft.
- Saved drafts require nonempty lines or trimmed note. Empty draft clears key. Invalid recovery payload/target is rejected by loader. Blocked recovery cannot submit.
- Debounce 200ms; pending value captures exact key+snapshot. Flush sources include timeout, blur, visibility hidden, beforeunload, pagehide and unmount. Explicit persist-before-create-product snapshots current draft and target. Discard clears pending and storage; submit success clears target storage and debounce. Submit error leaves draft available.
- Gift-on forces zero without changing `amountTouched`; gift-off deliberately clears `amountTouched` and resets to list price. This reset policy is preserved; no approved alternate contract was found.

`tests/recordDraft.test.ts` exercises real `recordDraft.ts` localStorage boundary: separate new/edit/patch target entries, exact-key load and clear isolation, recovery target fencing/clear, and shared new-key/current-session distinction. It does not test React timer/mount mechanics; those are represented abstractly in bounded TLA and several existing UI e2e suites.

## Bounded TLA models

- `DraftLifecycle.tla` + `.cfg`: finite keys `{new, edit:A/B, patch:A/B}`, stored draft values `{empty, valid, invalid}`, pending key/value capture, mount/edit/debounce queue/flush/clear/discard/unmount+unmount-flush, target-verified recovery/block, guarded submit/error/success, quantity/touched/gift/amount behavior. Target/pending identity, blocked submit state, type shape, and gift-zero invariants. TLC 2.19 exhaustive: **12,941,209 generated / 1,724,328 distinct**, raw exit 0, all required transitions nonzero including successful submit, invalid/error, explicit flush and unmount flush. It is an abstraction; TLA does not simulate React scheduler, browser lifecycle delivery reliability, localStorage quota, or repository transaction internals.
- `UiSubmit.tla`: two click opportunities in one callback context, separate React busy render and IDB commit/error, synchronous ref gate on/off, repository-generated identity per admitted request, per-editor one-write property; also a foreign-vs-local last-closed selector and local reopen target property. Fixed config (`RefFence=TRUE`, local selection) exhaustive success with **68 generated / 30 distinct**, raw 0; required Click/ReactCommit/IDBCommit/IDBError/Release/SelectPrevious transitions covered. Buggy config (`RefFence=FALSE`) expected `OneWritePerIntent` violation, raw TLC exit 12, **36/26**. Foreign-selection config expected `LocalTarget` violation, raw 12, **3/3**. Counterexamples are bounded to the source-reproduced scenarios. Fixed mode has a reachable IDB commit; no whole-repo transaction or multi-instance idempotence claim.

## X01–X21 coverage/classification

This is an explicit boundary table, not a claim DraftLifecycle proves every machine in the UI. “Not modeled” means excluded from these two scoped models, not absent from implementation.

| Group | Task 5a classification |
|---|---|
| X01 boot/readiness | Not modeled; separate Task 4a/native snapshot fix coverage. No boot code changed. |
| X02 SW update consent/takeover | Not modeled; dedicated update e2e exists but not run here. |
| X03 error boundary/lazy-load reset | Not modeled; no UI error-boundary change. |
| X04 snapshot retention | Not modeled; backup subsystem out of scope. |
| X05 schema/default/seed/migration | Not modeled; separate Task 4 work. |
| X06 navigation/scroll/action-slot | Only record-editor mode remount identity abstracted; route scroll/portal/DOM geometry not modeled. |
| X07 theme persistence | Not modeled; presentation preference outside draft lifecycle. |
| X08 toast priority/timers/action | Not modeled; C3 remains unverified candidate, not a ledger defect. Callback-clear ordering source-observed, but synchronous replacement impact not tested. |
| X09 Sheet stack/focus/history/lock | Not modeled; existing sheet keyboard/UI regression not rerun. |
| X10 picker search/category/add-vs-pick | Not modeled in TLA; browser harness used the actual picker add flow to reach save. |
| X11 continuous entry/picker arming/receipt | Submit success/error and one-write admission abstracted only; receipt delay/arming/undo lifetime not modeled. |
| X12 create-product round-trip | Not modeled; source has intent token and existing e2e stability coverage. |
| X13 sample reminder | Not modeled; no reminder behavior changed. |
| X14 line input pointer/blur | Quantity/touched/gift arithmetic abstracted; C4 device gesture not reproduced on physical iOS. Outside whitelist for `RecordLineCard` changes, so no source modification. |
| X15 ProductForm/product management | Not modeled. C5 busy form dismiss/archive/delete interleaving not reproduced; no scoped ProductForm/kit modification. Not claimed as a defect. |
| X16 history/report selection | Not modeled; source survey correction retained: aria selection uses resolved selected row, not stale pickedId. |
| X17 stock/purchase transient input | Purchase duplicate submit is browser-proven and fixed; Stock opening/adjustment raw input state not modeled. No Price/quantity semantics changed. |
| X18 cross-day reminders | Not modeled; explicit continue-prior-session policy preserved. |
| X19 settings/import/clear gates | Not modeled; C6 load failures still collapse to empty lists by source, but no failure-vs-empty user-visible browser case was run; report as unverified, no fix. |
| X20 remote impact/status projections | Not modeled; UI notice is not treated as durable authority. |
| X21 dormant sellSession | Not modeled and not live: source-wide search in source survey found no callers. No obsolete adapter behavior claimed. |

## Verification

- `pnpm exec vitest run tests/recordDraft.test.ts tests/session.test.ts`: **2 files / 16 tests passed**.
- `pnpm exec tsc --noEmit`: passed (no diagnostics).
- `python scripts/e2e-state-machine-draft.py`: passed; foreign target excluded, local target reopen persisted, synchronous order submits=1, synchronous purchase batch submits=1.
- TLC commands used Java 21 `E:\tools\jdk-21\bin\java.exe`, `E:\tools\tla\tla2tools.jar` v2.19. Raw logs and JSON summaries are retained under `formal/tla/results/task5a/` (generated TLC state/metadir artifacts are not source deliverables).
- No full suite/build, production ledger, remote API, or real-phone test was run.

## Remaining candidates / limitations

- C3 toast callback-clear order: source behavior known; no observed user-facing lost success/error or durable action result; unverified, do not call confirmed.
- C4 box-unit pointerdown prime asymmetry: confirmed source asymmetry only; physical iOS blur/pointer order not verified. No RecordLineCard edit authorized.
- C5 ProductForm remains dismissible during save and page-level extra actions have separate flags; no slow-IDB fixture demonstrated duplicate/lost product or stale return, so unverified.
- C6 snapshot/conflict read errors map to empty arrays; source confirmed, but no user-facing failure reproduction or disclosure requirement established. Unverified/policy-dependent.
- `draftKey('new')` sharing across active sessions is current-session intent, not a confirmed defect: new input is intentionally associated with whichever session is active when saved. Cross-day continuous-session behavior is documented and retained.
- Gift-to-ungift price reset is current explicit code behavior; product expectation not established, preserved.

## Files changed

`src/App.tsx`, `src/ui/RecordEditor.tsx`, `src/ui/pages/PurchasePage.tsx`, `tests/recordDraft.test.ts`, `scripts/e2e-state-machine-draft.py`, `formal/tla/DraftLifecycle.tla`, `formal/tla/DraftLifecycle.cfg`, `formal/tla/UiSubmit.tla`, `formal/tla/UiSubmit.cfg`, `formal/tla/UiSubmit_buggy.cfg`, `formal/tla/UiSubmit_foreign.cfg`, and this report. `.superpowers/formal/task5a-vite.config.mjs` is temporary ignored watcher support used solely for local browser verification. No commit made; integration lead controls commit scope.
