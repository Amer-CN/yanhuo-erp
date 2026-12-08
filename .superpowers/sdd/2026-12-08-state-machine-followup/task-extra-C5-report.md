# Extra/C5 — actual product-page pending-write interleavings

> Historical investigation-only report. It records the original REDs and policy options before repair; “no source change/no commit” below describes that investigative task only. The implemented selected policy, follow-up close-animation RED, final GREEN, independent approval and scoped commit are authoritative in [C5 fix report](task-extra-C5-fix-report.md) and [C5 final review](task-extra-C5-final-review.md).

## Disposition

**Confirmed local RED, open; no production repair or business policy chosen.** This audit reproduced observable failures through the actual `ProductsPage` → `ProductFormModal` → production repository/Dexie path, using a real separate native IndexedDB `readwrite` transaction as the delay. The final fixture also passes the actual `AppShell.useToast().showToast` callback to the page and renders production `Toast`. The form save, archive, delete, and close callbacks are the production implementations, not mock replacements. `ProductsPage` is mounted directly in the existing empty browser harness; the full App/bootstrap/route shell is not mounted.

Two distinct failures are supported by actual browser evidence: a retired save/archive continuation closes a newer form and loses its accepted input; save and delete-of-used-product can both be pending and the latter archive write overwrites a successful name edit with an earlier whole-row snapshot. A third schedule shows a reopened form's enabled save being silently ignored by the older page busy gate, then closed by that older completion. These are all C5 evidence, separate from C4's conditional pointer ordering.

## Source, actual callers, history and test boundary

| Location | Actual transition/data flow |
|---|---|
| `src/ui/AppShell.tsx:815-831` | Production `ProductsSubPage` passes live product data and production `showToast` to `ProductsPage`; create-return callbacks are separate. |
| `src/ui/pages/ProductsPage.tsx:44-50` | `editing`, `saving`, `deleting` are separate page state. The comment promises the product form/archive/delete write path is disabled during writes, but not all actual controls share the gate. |
| `src/ui/pages/ProductsPage.tsx:64-83` | Save captures current `editing`; page `saving` causes immediate successful return; awaited create/update completion unconditionally calls `setEditing(null)`. No originating form identity check. |
| `src/ui/kit.tsx:781-813,816-830` | Actual ProductForm submit validates and owns its own `saving`; passes accepted input to page `onSave`; only this save button is disabled by the form's busy state; default Sheet remains dismissible. |
| `src/ui/kit.tsx:497-505,649-653,673-705` | Sheet default `dismissible=true`; close button/backdrop/Escape/history may close it. This probe clicks the real X; its 260ms close animation calls the current parent callback. |
| `src/ui/pages/ProductsPage.tsx:187-238` | Closing clears `editing`; opening a new/existing row creates another form while page `saving` may remain true. Archive disables its button using page `saving`, but Delete opens confirmation unconditionally. |
| `src/ui/pages/ProductsPage.tsx:87-100,241-265` | Delete guards only `deleting`, then calls production `deleteProduct`. Busy ConfirmSheet cannot be dismissed but the underlying save is independently pending. |
| `src/db/repo.ts:184-204` | `updateProduct` reads `old` before the write transaction, computes `{...old,...patch}`, then puts the entire row in `writeWithOutbox`. |
| `src/db/repo.ts:207-223` | Used product deletion delegates to `updateProduct(id,{archived:true})`; unused product is hard-deleted. |
| `src/db/repo.ts:45-57`; `src/db/outbox.ts:92-98` | Business row and outbox commit atomically in RW products/outbox/syncMeta. This protects all-or-nothing persistence; it does not repair a stale row snapshot read before the transaction. |

Read baseline classification (`final-candidate-classification.md` extra/C5 and X15), source extension X15, Task5a report, Task5a review and later runtime review/report. They explicitly left busy ProductForm interactions unverified. The approved record-editor A/B fix (`734578a`) is a different owner-fenced path and does not protect this product page. `git log` for these files includes `734578a`, `2078f1a`, `1b78b7a`, `be6ad8d`, `eefa0c9`, and `740f66e`; no C5 fix was silently assumed. Existing `tests/repo.test.ts:825-840` checks sequential unused delete / used archive, not these overlapping page operations. Source-wide caller search finds ProductForm also in PurchasePage; that separate use and full create-return intent were not executed by this probe.

## Method: genuine native transaction delay, actual production callbacks

Each case starts a fresh non-persistent browser context and fixture DB. Test-only products/batches are seeded before instrumentation. No production ledger is opened because the context is new. The actual `AppDB`/Dexie schema and repository are imported. A second `indexedDB.open('yanhuo-erp')` connection creates a native `readwrite` transaction over just `outbox` or `syncMeta`; native get requests keep it alive until explicit release. There is no Promise stub for save, no repository substitution, and no simulated database implementation.

The outbox lock is the minimal counterexample: actual product write transactions include outbox, so a real product write waits while browser interactions continue. The syncMeta lock additionally lets two product `get` operations finish (products is not locked), while both writer paths wait at `assertWritable`/their eventual RW transaction. Both paths therefore have a captured old row before release. This is a legal actual IndexedDB locking schedule from a second connection, not an assumption that same-store RW transactions can commit through one another.

Instrumentation on native `IDBObjectStore.get/put/delete` records requests/results and immediately delegates to the original methods without changing values, success/error callbacks, transaction modes, or delays. Final persisted products/outbox/batches are read after the lock completes. User actions use ordinary Playwright native locator clicks and input fills; no React private callback invocation or same-task programmatic duplicate click is used here.

Safety: exact allowlisted origin is `http://127.0.0.1:5181`; every other routed HTTP origin aborts; context blocks service workers and initializes `localStorage['yh-sync-disabled']='1'` before fixture imports. App/useSync hooks are not mounted, so importing production `useToast` does not start syncing. Existing harness HTML and existing root Vite job are unchanged. Browser/context/IDB handles close in finally. The lock reaches `complete` in every final case. No real cloud/SQL/HTTP/ledger writes or server controls were performed.

## Actual browser results

| Case | Real actions before releasing native lock | Persisted/visible result | Disposition |
|---|---|---|---|
| Minimal close/reopen (`outbox` lock) | Edit A name → Save → real X → New B → fill valid name/price → click B Save while A is pending | A remains pending until release; B Save button is enabled but page gate returns without a write/error (no spinner, validation alert, or toast; B remains). Release commits A+upsert and shows production “已保存”; B dialog disappears and B input has no product row. | **RED:** old A completion closes newer B; B save silently does nothing. |
| Close/reopen with `syncMeta` lock | Same sequence | Same result with a different real native store lock. | **RED**, local control corroborates minimal schedule. |
| Save then Delete used product | Fixture batch references A. Edit name → Save → still-enabled Delete → Confirm Delete. Both actual reads see original name. | First native put writes new name, archived=false; next native put restores original name, archived=true. Production toasts show “已保存” then “已处理”. Final row retains original name, batch survives, outbox is upsert. | **RED:** used-product “only archive” step erases the successful independent name edit. |
| Save then Delete unused product | Same without batch | First put new name, then native hard delete. Final products=[], product outbox op=delete, actual success feedback. | **Control:** consistent with the later explicitly confirmed hard deletion. Not proof of a resurrected row or retained-name requirement after deletion. |
| Archive then close/reopen/save | Click actual Archive/停用 → X → reopen same row → rename B → Save | While page archive pending, reopened form's Save enabled; no second product read/write/error occurs. Release commits only archived=true with original name; production “已停用”; newer B dialog closes. | **RED:** silent rejected submit plus stale continuation erases B's input. |

The “save then directly click Archive during save” simplistic claim is refuted for ordinary distinct native clicks: actual Archive/停用 is disabled while page saving=true. The confirmed concurrent entry here is Delete (separate gate), and the confirmed stale-close path uses legitimate busy dismissal/reopen. ConfirmSheet correctly disables its own buttons and X while deleting; that fact does not serialize the independently running form save.

The persisted-name case is stronger than a toast-only anomaly. The native raw trace records both original-name reads before release and both later real full-row puts in order. Final stored name is the old name and archived=true. Product+outbox atomicity remains intact; the lost field comes from a stale whole-row update snapshot. No sales order, stock quantity, or cloud mutation was needed or alleged.

## Business choices for lead/user, no choice made here

The REDs establish behavior; they do not authorize inventing the desired interaction rule. Resolve these specific choices before implementation:

1. While a product write is pending, should the form prevent X/backdrop/Escape/history close until settlement, or allow leaving while preserving the durable write and fencing its completion to its originating form? Both can protect newer B; they produce different user interactions.
2. Should Save/Archive/Delete share a single admission gate with disabled controls and a visible busy state, or should separately accepted actions be ordered/queued with transactional latest-row field updates? Silent success from an early return should not be chosen implicitly as the desired queue behavior.
3. For “delete used product means archive”, should a concurrent earlier accepted content edit remain intact? The current UI text promises only archive; the observed stale whole-row write undoes the saved name. If concurrent actions remain permitted, the implementation needs an explicit conflict/ordering rule and a latest-row commit boundary. Do not reinterpret Delete as permission to reset unrelated fields without a product decision.

No policy was selected and no production fix was attempted. The report does not require a blanket form lock or a repository design change merely to make the tests pass. Lead owns the subsequent strategy/repair/review decision.

## Reproduction, artifacts and retained limits

- `task-extra-C5-probe.py` runs all five actual browser cases. It first exercises the minimal outbox-lock counterexample, then syncMeta and archive/delete variations. Default exit 0 means the investigation completed; per-case `observable_red=true` remains a source failure.
- `task-extra-C5-raw.json` contains final production-path descriptions, source/probe SHA256, dialog/button state, real toast observations, native product reads/write requests, lock completion, and persisted table values.
- `task-extra-C5-run.log` contains the successful characterization run, reporting four `observable_red=True` cases (two are the same stale-close scenario using different locks) and one normal-delete control.
- `task-extra-C5-red.log` comes from `python task-extra-C5-probe.py --assert-no-red`; it repeats the actual browser fixture and fails the safety assertions on current production code. It is source RED, not a removed-guard/model mutant.
- `task-extra-C5-unused-delete-green-control.log` records the passing direct-delete control only; this is **not** a post-fix GREEN for any C5 failure. No production repair or post-fix GREEN is claimed. Concrete policy menu is in `task-extra-C5-policy-options.md`.
- A callback-upgrade attempt initially had a fixture destructuring name error; the following attempt waited for “已保存” in the archive case, although the real callback says “已停用”. These harness-only errors were corrected; the final real-callback run completed all five cases without harness errors. They are not product failures or missing-device results.
- HEAD was `9e1b5b2` at source baseline inspection; relevant actual runtime files are fingerprinted in the final raw. Other workers' changes to unrelated files were left untouched.
- No full suite/build/TLC was run, no production code/harness HTML or user files were edited, and no commit was made. This is a local Chromium schedule reproduction, not a physical-phone, full App navigation, create-return callback, cross-tab general concurrency, crash, or all-interleavings theorem. Physical phone/device acceptance remains unverified separately and is not used as a fail or pass condition.
