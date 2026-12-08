# Extra/C5 — lead-only menu for product save/action interleavings

> This is a decision aid for `lead`; it does **not** ask the user directly, select a policy, or authorize a code change. C4 is a separate conditional gesture candidate and is not a prerequisite for any C5 disposition.

## Evidence already on disk

- Actual production-path report: `task-extra-C5-report.md`.
- Final successful characterization JSON with production component/repo/toast path, the two old-row reads, full-row writes, final IDB values and all five scenarios: `task-extra-C5-raw.json`.
- Current-source controlled RED (intentionally exits nonzero under `--assert-no-red`): `task-extra-C5-red.log`.
- Baseline unused-product hard-delete control (green for that unaffected behavior only; **not** a post-fix GREEN): `task-extra-C5-unused-delete-green-control.log`.
- Normal full five-scenario browser output: `task-extra-C5-run.log`.
- Probe: `task-extra-C5-probe.py`.

There is deliberately no post-fix GREEN for C5 because production remains unchanged and product policy is unresolved. Do not relabel the unused-delete control as a C5 fix. The retained RED must remain intact if a later, authorized one-candidate repair is attempted; capture that fix's genuine GREEN separately against the same public actual-component schedule.

## Menu A — Save or archive is pending; user dismisses and opens form B

**Observed RED:** actual Save is pending, form A's close control is enabled, A can be closed, another form B can be opened and edited (or can be the same product reopened). Clicking B's still-enabled Save while `ProductsPage.saving` remains true returns normally without a write, toast, or error. When A succeeds, its unscoped `setEditing(null)` closes B. Archive has a similar stale close after dismiss/reopen; its page-level save gate also makes B's Save silently return.

1. **A1 — Do not allow dismissal while any page write is pending.** Make all close routes (X, backdrop, Escape, history) agree with busy state; prevent other mutating menu actions until the operation settles; show persistent progress. On failure keep the original editing values present with an actionable retry/error.
   - Preserves one-form/one-operation mental model and avoids a retired success callback.
   - Does not let the user leave while IDB is slow. Must ensure every close route, not just the X button, honors the rule.
2. **A2 — Allow dismissal; scope the completion to the initiating form/request identity.** A can finish in the background, but its success/failure cannot close or mutate later B. Decide how the completion is surfaced (toast / inline pending row / reopen prompt). Disable B's conflicting action or expose its busy result explicitly; never return a successful no-op silently.
   - Preserves navigation freedom and avoids stale A→B state mutation.
   - Requires an explicit outcome state after unmount; merely guarding `setEditing(null)` may still discard failure context.
3. **A3 — Queue/serialize product operations.** Keep the user action but enqueue it per product and apply after the earlier request settles; display queued/saving state and report failure with retry/cancel semantics.
   - Preserves click order if defined, but more states and cancellation/error handling; no queue/ordering/liveness contract exists today.

**Lead needs a user choice:** block leaving, allow background operation, or queue/serialize; and if background Save fails after its dialog was closed, should the UI show a toast, reopen the same form with its draft, or preserve a retryable item elsewhere?

## Menu B — Save button pressed while another page mutation is pending

**Observed RED:** B's own ProductForm has no busy state, and Save remains enabled. `ProductsPage.save` sees the page `saving` boolean and returns `undefined`; `ProductFormModal` interprets resolution as ordinary success (clears no fields itself, but shows no error), while the click had no durable write. In the tested old-A sequence, A later closes B. No policy is implied by a silent no-op.

1. **B1 — Admission-ref single-flight + visible disabled state:** reject second intent before entering the callback, disable every form and menu action sharing the page gate, show which operation is active, preserve entered input. Re-enable on success/failure.
2. **B2 — Return an explicit busy refusal to B:** keep B mounted and input intact; show an inline actionable “商品处理中，请重试” error instead of resolving normally. Avoid falsely indicating success, but does not decide stale A ownership or whether to queue.
3. **B3 — Queue B's intent:** apply it after A completes, with per-operation result/sequence and failed-queue retry/cancel. This requires a real durable/in-memory intent and ordering rule, not just removing `if (saving) return`.

B1 is simplest if choosing a strict single-page operation policy; B3 differs materially and should not be implemented unless explicitly wanted. Either needs A's stale-callback rule too.

## Menu C — Save content and Delete a product with history overlap

**Observed RED:** with a fixture batch, actual Save reads product row `(old name, archived=false)` and blocks before its write transaction. The still-enabled Delete is confirmed; `deleteProduct` sees the used batch and goes through archive/update, also reads `(old name, archived=false)`. On releasing a native `syncMeta` lock, real native IDB puts write `(new name,false)`, then `(old name,true)`. Both production success toasts appear; final product is archived with the old name and the order/batch/history remains. By contrast, deleting an unused product really hard-deletes it; that is a passing control and no resurrection was observed.

1. **C1 — Forbid overlap.** Shared product-level gate disables Delete while Save is pending (and Save while archive/delete is pending). Preserve the existing meaning “used product Delete = archive; unused product Delete = hard-delete.” A failed first operation leaves the editor/action available.
2. **C2 — Allow overlap with commit-order semantics.** Commit each accepted action by re-reading/merging current fields inside the atomic write transaction. Clarify whether actions are linearized in user click order, database admission order, or latest-action-wins. For the observed Save-then-Delete-used sequence, the likely natural outcome is new name plus archived=true; this is a proposal, not an already approved contract.
3. **C3 — Delete supersedes edit.** If deletion was confirmed after a pending Save, explicitly discard the edit or clearly confirm that behavior; do not silently claim “已保存” then erase the name. The delete confirm sheet is the natural place for copy/confirmation if this is intended.

**Lead needs a product choice:** should a successful Save remain when later user-confirmed Delete archives a used product? The current copy says a used product “只会停用”; the reproduced full-row overwrite makes it more than archive by discarding an unrelated saved field. If overlap is forbidden, no precedence question remains for this schedule.

## Menu D — Failure settlement when a form may be dismissed

Only success was forced by the native-IDB probes. Failures were **not** injected; the following are source-traced hypotheses, not observed REDs:

- Normal Save rejection is caught by the production `ProductFormModal.submit` and stored as inline `err`, while the page callback rejects. If the user dismissed/unmounted that form during its pending promise, inline error is attached to the retired component and may no longer be visible. Does failure keep a background toast/outcome, or should dismissal be blocked until settlement?
- Delete failure is caught by `ProductsPage.doDelete` into `delError`; `ConfirmSheet` is busy/non-dismissible during that delete. Does the existing confirmation remain actionable after failure? It should not be reported as a reproduced guarantee until the failed actual transaction is run.
- Archive failure is caught by the actual ProductsPage handler and sent through `onDone(...,'error')`; success toasts are also production. Whether the toast can be noticed while a later form is open is an interaction choice; this audit did not force an archive rejection.

Before a failure fixture, choose expected visibility/retry ownership for Save after dismiss and confirm Delete/archive after failure. Then make one isolated failed-IDB schedule, retain raw RED if the current code violates that choice, and only after an approved policy implement the smallest fix and run the same real path to a true post-fix GREEN. Do not turn a failure assumption into a production change without evidence.

## Recommended next step for lead

First select A and C policies (B follows A; D selects error UX). Reply with the exact allowed behavior/priority and authorize **one** C5 candidate at a time. Keep all original RED JSON/logs. Add a new source test or browser probe demonstrating RED before source edits, then implementation, actual native fixture GREEN, focused checks and independent review. Until then: report-only, no production write.
