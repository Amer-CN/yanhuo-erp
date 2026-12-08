# extra/C6 — Settings list-read failures collapse to empty states

> Historical evidence-only report from before implementation. Its statement “no production fix in this task” describes the original investigator's scope, not current branch state. The current disposition, source fix, added native count gate, final review and final verification are authoritative in [C6 fix report](task-extra-C6-fix-report.md) and [C6 final review](task-extra-C6-final-review.md). The original native list RED remains valid; old-source count RED and final GREEN are separately identified there.

## Original investigation disposition (superseded by follow-up implementation)

**Confirmed current-source violation of the user's selected failure-vs-empty policy (conditional-policy RED); no production fix in this task.** The native-browser fixture produces actual IndexedDB readonly transaction aborts while one stored snapshot and one stored conflict remain. The real Settings UI then presents copy indistinguishable from successful empty results. The lead relayed the user's ruling: explicitly distinguish failed list reads from a successful empty result; display “读取失败，不能确认为空” with retry, and reserve empty-state copy for successfully-read empty lists. That selected policy makes the reproduced behavior a real UI defect. No production source change or classification-file edit was made because this task is evidence/report only.

## Source-to-caller trace

- `SnapshotSection` initializes `snapshots` as `[]`; mount-time `listSnapshots()` failure maps to `setSnapshots([])`, and manual refresh failure also maps to `[]`: [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L349-L381). The card maps `snapshots.length === 0` directly to “还没有本地备份。”: [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L463-L468). `listSnapshots()` is a real Dexie readonly query of the separate backup database: [`backup.ts`](../../../src/db/backup.ts#L34-L64).
- `openConflicts` first sets loading state (`null`) but catches `loadConflicts()` rejection by setting `[]`: [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L364-L367), [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L417-L425). The failure branch uses the same “没有冲突，已经全部处理完了。” copy as a successful zero-row result: [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L541-L552). Separately, `conflictCount` comes from a live `db.conflicts.count()` query and gates the real “查看” affordance: [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L508-L525), [`SettingsPage.tsx`](../../../src/ui/pages/SettingsPage.tsx#L1042-L1043). `loadConflicts()` performs a native Dexie readonly list query: [`sync.ts`](../../../src/db/sync.ts#L2772-L2789).

## Minimal observable counterexample and native browser evidence

Run `C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe .superpowers\sdd\2026-12-08-state-machine-followup\task-extra-C6-probe.py` from the worktree. Add `--require-distinguish-empty` for the deliberate conditional-policy assertion (expected exit 1, retained in [`task-extra-C6-conditional-policy-red.log`](task-extra-C6-conditional-policy-red.log)); the default run is characterization GREEN only.

The fixture uses a fresh non-persistent Chromium context at exact origin `http://127.0.0.1:5181`, blocks service workers and all other origins, and initializes `yh-sync-disabled=1` before importing source. It imports and renders the actual `SettingsPage`, actual `AppUpdateProvider` and their `SnapshotSection`, `SyncPanel`, `Sheet` children. Before enabling its native fault hook it writes one real row to `backupDb.snapshots` and one real row to `db.conflicts`. The hook is installed at document initialization before Dexie imports, and aborts only actual readonly requests (`getAll`) targeting those list stores; it does not replace application loaders or return fake empty arrays. The live conflict-count read is allowed to succeed, so the UI truthfully still shows “待核对 1 条” before opening the list. No sync call or external service is used.

Captured in [`task-extra-C6-probe-raw.json`](task-extra-C6-probe-raw.json) and [`task-extra-C6-probe.log`](task-extra-C6-probe.log):

- Before failures: snapshot rows = 1, conflict rows = 1; sync-disable marker is `1`.
- Native browser recorded two real readonly request failures, both with `requestError: AbortError` and actual transaction `abort` events: `yanhuo-erp-backup/snapshots` and `yanhuo-erp/conflicts`.
- While failures are active: snapshot card says “还没有本地备份。”; conflict count still says “待核对 1 条” but opening it gives “没有冲突，已经全部处理完了。”; no storage error/alert is shown.
- After removing the fault hook, normal production loaders read back the same stored rows (`listSnapshots()` length 1; `loadConflicts()` length 1). Thus the fixture demonstrates read failure vs empty projection, not deletion or missing persisted data.
- No unexpected external request, browser console error, or uncaught page error was observed.

The minimal sequence is therefore: persist a row → native readonly list transaction aborts → `catch` stores `[]` → UI states that there is no saved row/conflict → normal read still finds the original row.

## Tests and audit history

- The old final classification marks C6 `unverified-candidate`, specifically because its failure-to-empty mapping was source-observed but not yet tied to failure UX or an empty/error disclosure decision: [`final-candidate-classification.md`](../../../.superpowers/formal/final-candidate-classification.md#L95-L105).
- The source-coverage extension says the candidate's defect status depends on expected disclosure and rejects speculative redesign: [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L241-L251), [`source-coverage-extension.md`](../../../.superpowers/formal/source-coverage-extension.md#L293-L298).
- Task 5a review records X19 settings list errors/empty as unmodeled and C6 still unverified: [`task-5a-review.md`](../2026-12-07-formal-state-machine-audit/task-5a-review.md#L131-L135).
- Search of `tests/*.test.ts` found no `SnapshotSection`/`SettingsPage` snapshot or conflict empty-vs-error assertion. Existing backup/recovery tests exercise persistence and restoration behavior, not these list-rendering catches.
- Source history shows the Settings UI/list structure in the settings/danger-operations work (`f4ec686`) and related recovery history; no prior failure-state regression was found in the inspected history. HEAD remains `9e1b5b2` (G27). Final scope verification also found a concurrent uncommitted G39 change to `src/ui/useSync.ts`; it was not authored/reverted by this task and does not alter `SettingsPage`, `loadConflicts`, or the tested list UI. The C6 component fixture was rerun after observing this shared source diff.

## User policy ruling (relayed by lead)

The user selected explicit failure-vs-empty distinction: a list-read failure must say **“读取失败，不能确认为空”** and offer retry; only a successful empty read may render the empty-state copy. This corresponds to the fail-closed option. The stale-cache alternative and current failure-as-empty behavior were not selected. Under this ruling, the actual SettingsPage behavior in the native fixture is a **conditional-policy RED / confirmed UI behavior violation**. The implementation and any policy-specific acceptance test remain for a separately authorized task; this task did not change source.

## Boundary

The injected fault is a controlled native IndexedDB transaction abort in a local isolated fixture, not an actual device storage outage, browser quota failure, or physical-phone test. The proof is limited to these two list views and this observed error path. This task created only `task-extra-C6-*` evidence files; no production source edit, commit, build, full test suite, cloud/HTTP/SQL call, or real-ledger operation occurred.
