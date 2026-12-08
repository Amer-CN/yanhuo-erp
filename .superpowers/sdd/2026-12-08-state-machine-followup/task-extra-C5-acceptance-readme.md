# C5 approved-policy test-only acceptance

This suite turns the user's C5 policy selection into browser assertions. It does not change product code, select a new behavior, commit, or replace the original C5 characterization.

## Frozen policy to prove

1. One **shared** admission gate covers Save (edit/new), Archive/Enable, and Delete, not a form-local button-only flag.
2. While any operation is pending, close routes are temporarily forbidden; repeated mutations and starting a new product are forbidden. Inputs/target state stay available and unchanged. The actual dismiss routes to check are X, Escape, exposed backdrop click, and native browser history back.
3. On operation failure the initiating form/inputs/category stay mounted unchanged and display actionable production error feedback; the shared gate releases so the same accepted input can be retried.
4. A later Delete on a used product runs after an earlier successful Save and preserves all earlier accepted product fields, changing only the requested archived flag/updatedAt; history/batch remains.

## Files

- `task-extra-C5-acceptance.py`: immutable runner. Imports original `task-extra-C5-probe.py` helpers without calling its main; uses actual `ProductsPage`, `ProductFormModal`, Dexie repo, actual native IndexedDB IDB lock, production `useToast`/`Toast`. It loads the project's actual base GlassKit CSS into the fixture so an exposed backdrop is a true pointer target; it doesn't edit `browser-harness.html` or mount the app/bootstrap.
- `task-extra-C5-acceptance-red-styled-raw.json` + `.log`: authoritative current-source test result after native backdrop hit verification. The earlier `red-initial` files are retained initial harness calibration; don't overwrite them.
- The runner freezes SHA-256 for current production sources and for original C4/C5 probe/raw/RED/report before run, checks the original evidence remains byte-identical, refuses overwrite of existing raw path, and records native control status, errors, calls, final DB/outbox state.

## Running / result semantics

Run with the configured Python 3.10 Playwright interpreter from the repository root. E.g. `python task-extra-C5-acceptance.py --run-label red-styled`; the launcher must tee console output to the matching `.log`. Use a **new** lower-case run-label for every evidence run; never overwrite prior raw/log. `--case gates`, `--case failure`, and `--case ordered` focus families, but only `--case all` is full acceptance.

Exit 0 means every acceptance assertion passed for the current-source hashes and frozen original evidence is unchanged. That would be test acceptance GREEN for the running production code; it must not be reported as a fix GREEN unless code has changed from the recorded RED and source hashes are new/approved. Exit 1 is an actual product acceptance RED when no harness errors are present. Exit 2 means harness error or original evidence mutated; do not interpret as product RED/GREEN.

The first run is deliberately expected to RED under the unchanged source. It has 16 busy-control groups (save/create/archive/delete × X/Escape/backdrop/history), four failure/retry scenarios (native IDB transaction abort once), and one ordered used-delete field-preservation control. The abort injector calls actual `IDBTransaction.abort()` once after the production IndexedDB products mutation is queued; retry proceeds through the same real component and production repository without a second injected abort. The suite never force-clicks a disabled control: it checks `locator.is_enabled()`, performs only the actual available route, and compares exact form/open-sheet/input state and IDB writes.

## Safety limits

Every scenario has a fresh non-persistent context, exact `http://127.0.0.1:5181` allowlist, service workers blocked, sync-disable initialized before fixture bootstrap, actual test-only product data, and no app boot or network/cloud/SQL. A helper for reading the menu source uses the existing root local Vite watcher; do not start a replacement server or stop the current one. No C4 files are in this acceptance's write scope.
