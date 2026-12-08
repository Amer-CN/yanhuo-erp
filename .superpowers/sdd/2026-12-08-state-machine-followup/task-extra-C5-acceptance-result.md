# C5 approved-policy acceptance — unchanged-source RED

## Verdict

The test-only acceptance suite is complete. Against the current, unchanged C5 production files it records **policy RED**, not a fix GREEN: 21 cases / 231 assertions, with 16 failing cases / 68 failing checks, 5 passing cases, and 0 harness errors. The runner exits 1 by its intentional acceptance assertion. No production fix was attempted. The unchanged-source RED and raw are retained as `task-extra-C5-acceptance-red-styled.log` and `task-extra-C5-acceptance-red-styled-raw.json`.

This is a reproducible, source-fingerprinted acceptance contract for the user's chosen C5 behavior. A later repair should use a new `--run-label` (for example `green-after-fix`) to preserve this original RED, then satisfy the same full `--case all` suite. Never overwrite this RED.

## Exact result

- 16 pending busy-gate cases: save/edit, create, archive, used-delete × real X, Escape, backdrop, and history-back handling. All four save and four create cases RED. All four archive cases RED. All four delete cases RED because the shared gate is not reflected in the underlying editing form/page controls while the busy confirmation is open. Most observed failures are enabled close/menu buttons; real X/Escape/backdrop/history actions also visibly dismiss the form in save/create/archive cases. Delete's top ConfirmSheet consumes close actions while busy, but underlying form and page mutation buttons remain enabled, so its shared-gate cases still fail.
- 4 native transaction abort/retry cases: save, create, archive, delete all **passed** for preservation and retry under this fixture. The injector calls a real `IDBTransaction.abort()` once after the actual production products write is enqueued; it does not stub repository promises or Dexie.
- 1 ordered control: save accepted name/unit/price successfully, then issue delete on a product with a real fixture batch. Actual final used-product delete is an archive and preserves the saved fields plus the batch. This meets the chosen sequential semantics and is not the previously failing overlapping-save/delete schedule.
- Actual exposed backdrop target was verified with `document.elementFromPoint` against the real `.glass-sheet-overlay`; the fixture loads production GlassKit CSS without changing the harness HTML. Native pointer clicks on this exposed backdrop dismiss the unguarded forms on save/create/archive paths.

The 16 gate REDs mean pending state does not have the user-approved common mutation/temporary-dismissal guard. Passing failure/retry and sequential archive controls do not cancel those REDs and do not make this suite GREEN.

## Artifacts

- Runner: `task-extra-C5-acceptance.py`.
- Contract and invocation: `task-extra-C5-acceptance-readme.md`.
- Full machine-readable observations, per-button `is_enabled`, form snapshots before/after close route, native lock/abort scopes, error feedback, retries, persisted rows/outbox, frozen original evidence fingerprints: `task-extra-C5-acceptance-red-styled-raw.json`.
- Full console result and intentional nonzero exit: `task-extra-C5-acceptance-red-styled.log`.
- Initial no-GlassKit calibration is kept separately (`task-extra-C5-acceptance-red-initial-*`) and is superseded for backdrop assertions by the styled run; neither file was overwritten.

## Boundaries verified

- Each scenario uses a fresh, non-persistent browser context and native IndexedDB rows with test-only IDs.
- Only exact `http://127.0.0.1:5181` requests are allowed; service workers are blocked; localStorage `yh-sync-disabled=1` is installed before fixture/bootstrap; the app bootstrap and network sync are not started.
- Actual ProductsPage/ProductFormModal, repository, IDB transaction lock, production toast callback and toast UI are exercised. No repo function or page callback is replaced.
- Harness HTML, original C4/C5 probe/raw/RED/report, and C4 artifacts were not modified. The raw fingerprint asserts those original files remained byte-identical.
- No production source was edited; the C5 production paths have no working-tree diff from this agent's work. No commit, full suite, build, SQL, cloud, or actual ledger was used.
