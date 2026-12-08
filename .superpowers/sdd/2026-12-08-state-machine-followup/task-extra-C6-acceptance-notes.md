# C6 test-only acceptance preparation

> Historical pre-implementation harness note. This script was subsequently extended for controlled baseline replay; the current fix and acceptance contract are in [`task-extra-C6-fix-report.md`](task-extra-C6-fix-report.md). In particular the earlier note that conflict count is allowed to succeed describes the first list-only probe, before the separately reproduced count-gate issue and retry acceptance were added.

This follow-up adds only [`task-extra-C6-acceptance.py`](task-extra-C6-acceptance.py) and independent acceptance artifacts. It does not modify or overwrite the original C6 probe, raw evidence, RED logs, source, or commits.

The regression it detects is a failed native snapshot/conflict list read being rendered as a successfully empty result, or a retry control that does not rerun the real read and restore the stored row. The policy comes from the user's ruling relayed by lead: failure must be explicit and offer retry; only successful empty reads render the empty copy.

## Cases and isolation

- Actual `SettingsPage` + `AppUpdateProvider` renders in a new non-persistent Chromium context. The existing 5181 empty harness is imported without App bootstrap. Before source imports, `yh-sync-disabled=1` and `service_workers='block'` are set; only exact `http://127.0.0.1:5181` is allowed and even local `/rest/v1/` is aborted. No application loader is mocked.
- The failed-read case persists one real backup snapshot and one conflict with an actual product/local baseline. It aborts the actual native `getAll`/cursor readonly transaction, while allowing conflict count so the true 查看 affordance remains available.
- Each failed list must show a read-failure/unavailable message rather than empty text, with one retry control scoped to its own card/dialog. The retry branch disables only that store's fault, clicks the actual control, and requires a subsequent successful native list-read event returning one row plus the original row visible. A stale `canAdopt` diagnostic is not accepted as a read-error message.
- A second, separate context uses successful empty stores and asserts the snapshot card and conflict card retain their empty-state message. Its native snapshot list and conflict count both succeed with 0.

## Original-source RED

Command (PowerShell, from the worktree):

```powershell
& 'C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe' '.superpowers\sdd\2026-12-08-state-machine-followup\task-extra-C6-acceptance.py' --label red
```

Retained [`task-extra-C6-acceptance-red.log`](task-extra-C6-acceptance-red.log) exits **1**, with **4/12 checks passed, 8 failed**. [`task-extra-C6-acceptance-red-raw.json`](task-extra-C6-acceptance-red-raw.json) contains the exact actual UI, native read events, row counts, and source hashes before/after.

- Both native read faults genuinely reach `AbortError` and transaction abort.
- The snapshot card says “还没有本地备份”; the conflict sheet says “没有冲突，已经全部处理完了”; both lack read failure, unavailable disclosure and retry.
- Stored snapshot/conflict counts remain 1/1.
- The two retry action checks are explicitly **not executed because the current source has no retry control**, and are recorded as failed. They are not a passed retry test.
- The independent successful empty-state checks pass.
- No page errors or blocked external requests were observed. Source hashes are unchanged during the original RED: SettingsPage `2f9b97a19b827dd986290bedb828472d83dc29736fb59d05edef8422be4107ba`, backup `db53d2cd007cf550c4158c3c8b705e6d27c5a92b05374644eee8b9adde951306`, sync `d6618bc7b95ec4105423ebbb54be258b003601b0d2e9ab7ae2cb4fcd2a87daab`. The concurrent G6 `canAdopt` renderer/read metadata was present; C6 catch-to-empty code was unchanged.

After implementing C6 separately, run the same script with `--label green` (or another distinct label) to preserve the original RED. Both real retry branches must then execute and pass; no GREEN or fix is claimed by this preparation task. The lead owns source edits, independent review, full suite and build.
