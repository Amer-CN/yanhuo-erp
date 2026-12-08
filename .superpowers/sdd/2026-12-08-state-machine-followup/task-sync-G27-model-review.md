# Final independent scoped model review — sync/G27

Reviewer: independent agent `review-g27-model`, read-only. **Approved scoped; Critical 0 / Important 0 / Minor 0.** No file modifications or network, cloud or SQL access.

Scope: final `PendingLineReplay.tla`, fixed/buggy configs, two matrix additions, source helper/apply/drain/re-push path, public regression and final raw/JSON. BASE `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`.

## Final bytes and evidence

- Fixed final-byte runner raw: `tlc-g27/fixed-final-bytes/PendingLineReplay-PendingLineReplay_fixed-20261208-034451-465.log`, summary sibling `.json`; TLC 2.19 raw0, exhaustive-success 16 generated/14 distinct, queue drained. All 11 required actions positive: ImportLegacy/AckImport/VoidDuringGet/AckParent/ReceiveNewerLive, SelectLocalSameContent/SelectLocalDifferentContent, AdvancePendingToLive/DrainFixedLocalWinner, PostCommitRepush/PushLine.
- Buggy final-byte raw: `tlc-g27/buggy-final-bytes/PendingLineReplay-PendingLineReplay_buggy-20261208-034453-205.log`, summary sibling `.json`; raw12 exact `InvLocalWinnerPreserved`, 9 generated/9 distinct.
- Matrix additions are only two entries at `formal/tla/matrix.json` 31–32: fixed is safety; buggy is **model-mutant**, not a source-counterexample classification. Validate-only inventory passed with 50 registered configs. Full 50-case matrix was not run.

## Model boundary and reviewer analysis

Scope is one legacy parent without `lineIds`, one local line, transport domain 0..3, business domain 0..1; currently reachable path has local and remote business time both 1 (equal). It does **not** cover strictly-older business time, arbitrary line/order count, crashes, cross-device/native concurrency or unbounded liveness. The prose accurately says equal business time, not older.

Import/void/ACK/live are explicit. `AdvancePendingToLive` and drain phases model internal steps in the **same page RW transaction**, with no action allowed to interpose; they are not two committed IDB transactions. `PostCommitRepush` is separately represented. Previously identified mutant bug (drain tombstone queuing by itself and same-content closed mutant path) was corrected; the buggy drain now deletes local line but does not queue at that step, with postcommit repush occurring only when different content requires it.

The named fixed and buggy properties are not constant false or guard-dependent tautologies. The buggy trace has `localWinner=TRUE` and then `localLine=FALSE`; the invariant fails on the actual finite state. Raw matrix classifications remain distinct from runtime source evidence.

Source mapping was separately established by baseline RED (`task-sync-G27-baseline-red.log`) and final stateful green (`task-sync-G27-stateful-green.log`), with actual legal v1 import/sync/void/public fetch fixture. The reviewer explicitly does not treat the TLC mutant as proof the TS source was buggy, or the fixed TLC run as whole-app/source-refinement proof.

No remaining model-review finding is open within this bounded case. Approval is only for this equal-business-time finite model and config/action coverage boundary.
