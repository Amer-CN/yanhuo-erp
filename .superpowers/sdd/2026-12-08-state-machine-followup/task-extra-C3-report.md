# extra/C3 — toast action loses the replacement detail

## Disposition

**Confirmed-fixed, bounded user-visible notification defect.** It is not a ledger/data-integrity failure. Before the fix, clicking the production multi-change action labelled **“查看”** invoked `reportImpact`'s replacement-detail toast, but the actual `ToastHost` immediately cleared the replacement. The detail never remained visible. The user approved the minimal fix: ToastHost captures the action, clears the old toast first, then invokes the callback so a synchronous replacement survives. Independent review approved bounded scope with no Critical/Important/Minor finding.

The initial characterization success only records the broken behavior. Direct-production-callback assertions then failed before implementation: [`task-extra-C3-action-red.log`](task-extra-C3-action-red.log) and [`task-extra-C3-direct-presentation-red.log`](task-extra-C3-direct-presentation-red.log) record missing detail after “查看”, with production `showToast` wired directly. After the approved minimal code change, the same direct callback is GREEN in [`task-extra-C3-action-green.log`](task-extra-C3-action-green.log) and [`task-extra-C3-final-browser.log`](task-extra-C3-final-browser.log). The investigator originally wrote evidence only; lead subsequently implemented and independently reviewed the repair.

## Source-to-caller trace

- `useSync` keeps the supplied toast callback in `toastRef`; actual `reportImpact` combines the actual `RemoteImpact`. For two or more changes it calls the toast callback with “另一台手机改了 N 条记录”, action “查看”, and an `onClick` that synchronously calls the same callback with the actual descriptions and action “知道了”: [`useSync.ts`](../../../src/ui/useSync.ts#L197-L198), [`useSync.ts`](../../../src/ui/useSync.ts#L243-L274). Successful production `syncNow` invokes `reportImpact(result.impact)`: [`useSync.ts`](../../../src/ui/useSync.ts#L305-L316).
- The production toast implementation installs each message/action in `toastRef` and React state: [`AppShell.tsx`](../../../src/ui/AppShell.tsx#L395-L465). The actual host's action handler calls `onClick()` first, then `api.clearToast()` synchronously: [`AppShell.tsx`](../../../src/ui/AppShell.tsx#L477-L495). The component button dispatches the real action: [`kit.tsx`](../../../src/ui/kit.tsx#L255-L296).
- The multi-change source comment explicitly calls its message the “详情文案” shared by “查看” and the badge: [`useSync.ts`](../../../src/ui/useSync.ts#L106-L118). The clear-after-action ordering is therefore contrary to the current action's meaning.

## Minimal observable counterexample and browser evidence

Run `C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe .superpowers\sdd\2026-12-08-state-machine-followup\task-extra-C3-probe.py --direct-show-toast --require-details-visible` from this worktree against its isolated 5181 Vite fixture to exercise the current GREEN. The retained before-fix logs document the same direct callback's original RED; current source is no longer expected to fail.

The probe uses a fresh non-persistent Chromium context at exact origin `http://127.0.0.1:5181`, blocks service workers and every request outside that exact loopback origin, and sets `yh-sync-disabled=1` before importing/mounting source. It seeds two local product rows through the actual Dexie database and enables only a route-local fake Supabase response; no production network, HTTP service, cloud, SQL, or real ledger is reachable. It imports the actual `useSync`, `useToast`, `ToastHost`, and `Toast` modules. Its toast observer is a pass-through to the actual `useToast.showToast`; it does not synthesize the multi-change action or callback. The `reportImpact` action is produced by the actual `syncNow` ingestion path.

Before-fix observations are in the pass-through characterization [`task-extra-C3-probe-raw.json`](task-extra-C3-probe-raw.json), which records both real `showToast` calls and the final missing Toast, and the direct-production-callback assertion [`task-extra-C3-direct-presentation-red.log`](task-extra-C3-direct-presentation-red.log). **The current [`task-extra-C3-direct-probe-raw.json`](task-extra-C3-direct-probe-raw.json) is an after-fix GREEN** and must not be cited as original RED; the runner reused that filename on its successful run.

1. Actual sync changes the local test prices from 1000/1100 to 2300/3400 and produces the toast “另一台手机改了 2 条记录” with action “查看”.
2. Clicking the actual host button logs the second production toast invocation containing both item names and action “知道了”.
3. After the same native click returns, `.glass-toast` count is **0**, the replacement detail/action are absent, and `useToast` state is null. No browser console errors or unexpected requests were observed.
4. The normal observation run exits successfully: [`task-extra-C3-probe.log`](task-extra-C3-probe.log). The policy assertion fails as expected because no detail remains visible: [`task-extra-C3-conditional-policy-red.log`](task-extra-C3-conditional-policy-red.log).

This is a notification/presentation failure only. No claim is made about other toast actions, undo semantics, timer/priority paths, or ledger integrity.

## Minimal repair, GREEN and scoped review

In `src/ui/AppShell.tsx`, `ToastHost.onAction` now captures the current action, clears the old Toast, then invokes the captured callback. Synchronous replacement Toasts remain visible; a “知道了” callback with no replacement still dismisses. No new identity/queue API or async wait was introduced.

The same direct-production native probe that failed before the patch now passes with the requested detail text visible; the final browser pass also clicks “知道了” and asserts the replacement is dismissed (`task-extra-C3-action-green.log`, `task-extra-C3-final-browser.log`). Fresh full `pnpm test` (`task-extra-C3-full-test.log`) and build (`task-extra-C3-build.log`) passed before C6's separate edits.

Independent reviewer `review-c3` Approved bounded scope with no Critical/Important/Minor. The review traced all actual Toast action owners, timers, hidden/async boundaries; no source code changes beyond the action call order were found. Scoped commit: `dec85fbd693cee346993fed2e164aac98d31beef`.

## Tests and audit history

- Existing source classification was `unverified-candidate`; its exact concern was “synchronous callback replacement, then clear” and no user-facing reproduction: [`final-candidate-classification.md`](../../../.superpowers/formal/final-candidate-classification.md#L95-L105). The source extension called it a transient notification candidate, not corrupt ledger state: [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L140-L146), [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L293-L298).
- Task 5a review explicitly says toast was unmodeled and C3 remained unverified, without a reproduced ledger defect: [`task-5a-review.md`](../2026-12-07-formal-state-machine-audit/task-5a-review.md#L120-L123).
- Search of `tests/*.test.ts` found no `ToastHost`, `useToast`, “查看”-detail, or multi-change toast assertion. The nearby existing test [`remote-order-undo.test.ts`](../../../tests/remote-order-undo.test.ts#L355-L366) checks that legacy incomplete orders permit view but reject undo; it does not render `ToastHost` or click the multi-change action. Existing E2E toast tests cover unrelated save/error/sample feedback.
- At the initial evidence-only report stage, current worktree HEAD was `9e1b5b2` and G39's `useSync.ts` change was concurrently uncommitted. This describes investigation chronology only. Later C3 fix committed in `dec85fb` (ToastHost clear-before-action) and G39 separately committed in `a1407ed`; neither commit is folded into the historical blame above. C3 direct callback evidence is independently tied to its own source diff/review.

## Boundary

This confirms and fixes one actual sync-generated multi-change action losing its intended detail. It does not prove all toast replacements fail, nor does it justify changes to undo/ledger behavior. The scoped code change is limited to the ToastHost action call order in `src/ui/AppShell.tsx`; source/tests/build/review are committed in `dec85fbd693cee346993fed2e164aac98d31beef`. No real service/production request, SQL, or real-ledger operation was performed.
