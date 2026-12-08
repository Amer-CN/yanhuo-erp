# C3 Toast action replacement design

## Intent

When a Toast action synchronously displays a replacement Toast (for example “查看” opening multi-change details), the replacement remains visible rather than being cleared by the old ToastHost callback. Existing acknowledgement actions (“知道了”) still clear the current toast; Undo handlers retain their existing async/result behavior.

## Approaches

1. Clear the old Toast before invoking its action (selected by user). This relies on the current synchronous `Done` callback contract and preserves any replacement set by the action in the same event batch. It is a one-file ordering correction.
2. Add identity/version-aware conditional clearing to ToastApi. This supports more complex asynchronous replacement but changes Toast APIs/callers and is unnecessary for the observed synchronous C3 path.

## Scope and non-goals

- Only `ToastHost` action ordering changes: capture the current action, clear the old toast, invoke the captured action.
- No queue, duration, priority, pause, hover, async undo, storage, ledger or notification persistence change.
- If action itself throws, the old toast is already dismissed; existing action owners are expected to own error feedback.

## Acceptance

- The actual sync-generated two-change “查看” action displays both labels and leaves the details toast visible after click.
- “知道了” dismisses its toast.
- Existing remote undo action still runs and its normal completion/error toast is visible after the old toast closes.
- Original production callback RED is retained; same browser regression becomes GREEN.
