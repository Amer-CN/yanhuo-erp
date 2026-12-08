# extra/C3 — toast action loses the replacement detail

## Disposition

**Confirmed-fixed, bounded user-visible notification defect.** It is not a ledger/data-integrity failure. Before the fix, clicking the production multi-change action labelled **“查看”** invoked `reportImpact`'s replacement-detail toast, but the actual `ToastHost` immediately cleared the replacement. The detail never remained visible. The user approved the minimal fix: ToastHost captures the action, clears the old toast first, then invokes the callback so a synchronous replacement survives. Independent review approved bounded scope with no Critical/Important/Minor finding.

The characterization GREEN demonstrates that the fixture successfully observes the current production behavior; it is not product correctness GREEN. A separate presentation assertion intentionally exits 1: detail text must remain visible after “查看”. The final direct-wiring RED [`task-extra-C3-direct-presentation-red.log`](task-extra-C3-direct-presentation-red.log) passes the original production `showToast` directly to `useSync`, with no observer wrapper. The observed pass-through run separately records the actual production detail call. There is no production RED→fix→GREEN because this task explicitly forbids production changes.

## Source-to-caller trace

- `useSync` keeps the supplied toast callback in `toastRef`; actual `reportImpact` combines the actual `RemoteImpact`. For two or more changes it calls the toast callback with “另一台手机改了 N 条记录”, action “查看”, and an `onClick` that synchronously calls the same callback with the actual descriptions and action “知道了”: [`useSync.ts`](../../../src/ui/useSync.ts#L197-L198), [`useSync.ts`](../../../src/ui/useSync.ts#L243-L274). Successful production `syncNow` invokes `reportImpact(result.impact)`: [`useSync.ts`](../../../src/ui/useSync.ts#L305-L316).
- The production toast implementation installs each message/action in `toastRef` and React state: [`AppShell.tsx`](../../../src/ui/AppShell.tsx#L395-L465). The actual host's action handler calls `onClick()` first, then `api.clearToast()` synchronously: [`AppShell.tsx`](../../../src/ui/AppShell.tsx#L477-L495). The component button dispatches the real action: [`kit.tsx`](../../../src/ui/kit.tsx#L255-L296).
- The multi-change source comment explicitly calls its message the “详情文案” shared by “查看” and the badge: [`useSync.ts`](../../../src/ui/useSync.ts#L106-L118). The clear-after-action ordering is therefore contrary to the current action's meaning.

## Minimal observable counterexample and browser evidence

Run `C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe .superpowers\sdd\2026-12-08-state-machine-followup\task-extra-C3-probe.py` from the worktree to reproduce the pass-through observed call record. Append `--direct-show-toast --require-details-visible` to exercise the final direct-production-callback RED and preserve its intentional non-zero status.

The probe uses a fresh non-persistent Chromium context at exact origin `http://127.0.0.1:5181`, blocks service workers and every request outside that exact loopback origin, and sets `yh-sync-disabled=1` before importing/mounting source. It seeds two local product rows through the actual Dexie database and enables only a route-local fake Supabase response; no production network, HTTP service, cloud, SQL, or real ledger is reachable. It imports the actual `useSync`, `useToast`, `ToastHost`, and `Toast` modules. Its toast observer is a pass-through to the actual `useToast.showToast`; it does not synthesize the multi-change action or callback. The `reportImpact` action is produced by the actual `syncNow` ingestion path.

Observed in the pass-through characterization [`task-extra-C3-probe-raw.json`](task-extra-C3-probe-raw.json) and the direct-production-callback run [`task-extra-C3-direct-probe-raw.json`](task-extra-C3-direct-probe-raw.json):

1. Actual sync changes the local test prices from 1000/1100 to 2300/3400 and produces the toast “另一台手机改了 2 条记录” with action “查看”.
2. Clicking the actual host button logs the second production toast invocation containing both item names and action “知道了”.
3. After the same native click returns, `.glass-toast` count is **0**, the replacement detail/action are absent, and `useToast` state is null. No browser console errors or unexpected requests were observed.
4. The normal observation run exits successfully: [`task-extra-C3-probe.log`](task-extra-C3-probe.log). The policy assertion fails as expected because no detail remains visible: [`task-extra-C3-conditional-policy-red.log`](task-extra-C3-conditional-policy-red.log).

This is a notification/presentation failure only. No claim is made about other toast actions, undo semantics, timer/priority paths, or ledger integrity.

## Tests and audit history

- Existing source classification was `unverified-candidate`; its exact concern was “synchronous callback replacement, then clear” and no user-facing reproduction: [`final-candidate-classification.md`](../../../.superpowers/formal/final-candidate-classification.md#L95-L105). The source extension called it a transient notification candidate, not corrupt ledger state: [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L140-L146), [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L293-L298).
- Task 5a review explicitly says toast was unmodeled and C3 remained unverified, without a reproduced ledger defect: [`task-5a-review.md`](../2026-12-07-formal-state-machine-audit/task-5a-review.md#L120-L123).
- Search of `tests/*.test.ts` found no `ToastHost`, `useToast`, “查看”-detail, or multi-change toast assertion. The nearby existing test [`remote-order-undo.test.ts`](../../../tests/remote-order-undo.test.ts#L355-L366) checks that legacy incomplete orders permit view but reject undo; it does not render `ToastHost` or click the multi-change action. Existing E2E toast tests cover unrelated save/error/sample feedback.
- Historical source log includes the cross-device-change notification feature (`62179d4`) and toast-priority work (`a8836fc`); neither supplied this actual multi-change action/host integration assertion. HEAD remains `9e1b5b2` (G27). During final scope verification, the shared worktree also showed an uncommitted, concurrent `src/ui/useSync.ts` diff for G39 (`runtimeError` retention in refresh/catch); this task did not create or revert it. The reportImpact/toast action body is unchanged by that diff, and the direct-callback probe was rerun against the shared current source. This concurrent edit is excluded from C3 disposition.

## Boundary

This confirms one actual sync-generated multi-change action loses its intended detail in the current source. It does not prove all toast replacements fail, nor does it justify changes to undo/ledger behavior. This task created only `task-extra-C3-*` evidence files; no source edits, commit, build, full suite, production request, SQL, or real-ledger operation was performed.
