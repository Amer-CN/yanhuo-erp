# G39 independent scoped review record

Reviewers: `review-g39`, then fresh `review-g39-final`; lead persists their final delivered findings without claiming self-review approval.

Scope: useSync.ts relative to9e1b5b2 and actual native hook fixture scripts/e2e-followup-sync-error.py. Initial review found no Critical/Important, one Minor: SyncControlError (Busy lease) cleared previous runtime error. Root ran real held-lease native RED (`task-sync-G39-busy-red.log`) and changed catch to update ref only for non-control errors. Final native GREEN preserves network failure through Busy, pause reason takes priority, successful sync clears.

Final review found code acceptable in this bounded scope, no code Critical/Important/Minor; one evidence-only Minor: report embedded JSON lacked busyProjection. Root corrected report to match final raw, including Busy step and final full/build logs.

Checked: earlier async refresh reads current error ref after awaits; config event clears ref; ordinary Error/TypeError/non-Error text preserved; silent/non-silent share finally; paused reason dominant; same hook busy returns without false successful sync. Runtime error remains hook-local, not across reload/tab. Preflight cleanup/read failures outside try remain outside this fix. Actual SyncDot/SyncPanel consume hook error.

Reviewer inspected raw RED/GREEN and ran original native browser flow (review-g39); final reviewer read final busy/raws. No source modifications/commits/cloud/SQL or full test/build by reviewers. Native fixture only mounts actual hook+IDB and projects state; it is not full AppShell smoke or physical phone proof. SyncLease TLC is adjacent control evidence, not hook proof.

Accepted fix committed as a1407edb6773caba29d86e85fae2764dbb1e1ad7. Source final after Busy correction was full-tested/build-tested before that commit. Report phrase “review requested” is historical and superseded by this independent review record.
