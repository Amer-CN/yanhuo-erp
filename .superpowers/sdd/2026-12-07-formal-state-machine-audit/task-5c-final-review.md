# Task 5c final scoped review — I1 fix round 1

## Verdict

- **Specification: Approved within the declared finite model scope.** I1 from the [prior review](task-5c-review.md) is resolved.
- **Quality: Approved within this scoped rereview.** No remaining Critical or Important model/config/report finding was found.
- No new application source defect is asserted. Prior positive lifecycle and UiSubmit assessments remain unchanged; the previously approved runtime-script review is not reopened.

This rereview read only the revised [Task 5c report](task-5c-model-report.md), [identity model](../../../formal/tla/DraftLifecycleIdentity.tla), and its three configs: [fixed](../../../formal/tla/DraftLifecycleIdentity.cfg), [load mutant](../../../formal/tla/DraftLifecycleIdentity_buggy.cfg), and [recovery mutant](../../../formal/tla/DraftLifecycleIdentity_recovery_buggy.cfg). This final review is the only file written. No source/model mutation, agent, job, model run, test, build, browser, commit, or external action was started. The lead's new 48-case matrix is separate and is not declared passed here.

## I1 resolution

[RecoveryIdentityOK:34–36](../../../formal/tla/DraftLifecycleIdentity.tla#L34-L36) uses only runtime state: non-new mounted key, nonempty envelope, matching mode, envelope target, and recovery payload target. [RecoveryIdentity:67](../../../formal/tla/DraftLifecycleIdentity.tla#L67) now states `recoveryAccepted => RecoveryIdentityOK`; neither guard constant appears in that invariant or its predicate.

The mutation is independently meaningful. `TargetGuard` occurs in ordinary `CanLoad` at line 27. `SafeRecovery` separately controls recovery admission through `RecoveryValid` at line 37. In the dedicated recovery mutant, ordinary loading retains `TargetGuard=TRUE`, while `SafeRecovery=FALSE` permits an invalid nonempty recovery to be accepted at lines 41–45. This creates an actual state that can violate the same state-only recovery invariant; it no longer prevents recovery acceptance and then passes vacuously. The fixed config and both mutant configs use the identical invariant list, including both `LoadedIdentity` and `RecoveryIdentity`.

The report correctly separates the load mutant from the recovery mutant and registers the latter as a ninth Task5c matrix case with `RecoveryAccept` required. The renamed acceptance action and fixed recovery rejection coverage are consistently described. No invariant is weakened for a mutant.

## Evidence and provenance

The following new results are recorded in the revised report and supplied by the lead; the new raw log/JSON files were **not reread** in this five-file-only rereview, and no run was repeated:

| Case | Reported selected artifact | Reported result |
|---|---|---|
| Fixed identity | `DraftLifecycleIdentity-DraftLifecycleIdentity-20261207-203855-788.log` | raw 0, exhaustive success; 22,999 generated / 16,381 distinct; `RecoveryAccept` 180/180, `RecoveryMismatch` 2520/2520, `ReviewRecovery` 180/180, ordinary `Submit` 84/84 |
| Load mutant | `DraftLifecycleIdentity-DraftLifecycleIdentity_buggy-20261207-203917-828.log` | raw 12, named `LoadedIdentity` violation; 4741/4739 |
| Recovery mutant | `DraftLifecycleIdentity-DraftLifecycleIdentity_recovery_buggy-20261207-203922-277.log` | raw 12, named `RecoveryIdentity` violation; 8138/8102; reported complete `StoreRow -> LoadMismatch -> RecoveryAccept` trace accepts an edit recovery for a new mount while the load guard remains enabled |

The reported recovery path matches the model semantics and addresses the earlier premature `LoadedIdentity` exit. Acceptance is reported reachable in fixed mode as well, so the fixed recovery property is not merely an unvisited antecedent. Named invariant failures with complete traces remain required; parse/runtime failures must not substitute for these results. Final raw-artifact and full-matrix verification remain the lead's integration evidence responsibility.

## Retained assessment and boundaries

The unchanged lifecycle model retains the earlier accepted bounded checks: captured A submit identity, edit/effect queue/flush/clear/unmount during pending save, B mount/edit/flush before old A success or failure, per-write other-key preservation, and the witness for edited A content flushed while its older submit is pending. `CASClear` represents the source mounted-and-owner continuation fence. Same-instance success clearing its own draft remains retained source policy, not a generation-based no-loss guarantee. The owner map abstracts opaque realm-local tokens; it is not cross-tab locking.

The unchanged UiSubmit model remains scoped to two calls in one synchronous callback, one captured request lifetime and the declared selector abstraction. Its prior positive assessment does not imply a native-gesture theorem, a full selector/reopen proof, or multiple-editor repository idempotency.

The identity model independently samples slot, mounted key, stored payload target, recovery envelope and recovery payload. It preserves shared-new-key policy without an original-session binding. Valid recovery preview is blocked from submit, and ordinary matching load/no-recovery submit remains reachable. Its rejection transition blocks that modeled recovery path. This does **not** establish a global runtime rule that an invalid recovery envelope blocks every ordinary editor: invalid-recovery discard and a separate ordinary loaded editor are not composed into a full App route model. The model's declared recovery path is a bounded abstraction, not a proof of complete UI route composition.

Retain all report limits: no infinite-state or whole-source proof; no proof of React scheduling, current-ref flush before effect capture, storage quota/durability, browser lifecycle delivery, debounce timing, symbol API implementation, cross-tab ownership, repository transactions, line-level amount/gift arithmetic, all modes/routes/sessions, liveness/eventual completion, or multi-editor idempotency. These limits do not reopen I1. No further model/source change is requested by this rereview; the lead may finish matrix verification and path-specific integration.
