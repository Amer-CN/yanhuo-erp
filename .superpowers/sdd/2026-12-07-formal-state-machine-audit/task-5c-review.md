# Task 5c scoped review — uncommitted final models/configs/report

## Verdict

- **Specification: Needs fixes.** The lifecycle and submit models substantially address the Task 5a coverage gaps, but the recovery identity invariant is coupled to the configuration guard and its negative run never exercises recovery. The report therefore overstates independent recovery-identity verification.
- **Quality: Approved with this specification correction outstanding.** The selected fixed runs are finite, non-vacuous for their declared lifecycle/submit transitions, have raw TLC success records and expected mutant failures, and retain the expected complete counterexamples. No model/config runner shortcut or new source defect was found in the reviewed scope.
- **Application source:** no new source defect found. This review does not reopen the already-approved Task 5a runtime-script review or make a product/UI change request.

Read-only review, except this file. No agents, model runs, tests, builds, browsers, production writes, or commits were started. Sources were inspected from the committed working-tree state identified for this review (734578a). The lead's separate final matrix run was not inspected or waited on.

## Scope and evidence read

Reviewed:

- Prior Task 5a omission and source boundaries in [task-5a-review.md](task-5a-review.md).
- [Task 5c model report](task-5c-model-report.md).
- `formal/tla/DraftLifecycle.tla/.cfg` and late-clear mutant config.
- `formal/tla/DraftLifecycleIdentity.tla/.cfg` and target-guard mutant config.
- `formal/tla/UiSubmit.tla/.cfg` and duplicate-submit/late-clear mutant configs.
- The selected fixed-run JSON/raw-log evidence for DraftLifecycle (5290 generated / 2293 distinct), DraftLifecycleIdentity (28315 / 19081) and UiSubmit (283 / 102); the complete selected DraftLifecycle late-clear and UI late-clear traces; and the selected recovery mutant trace. The selected logs identify TLC 2.19; fixed logs report model-checking completion without invariant violations. The recovery mutant terminates on the expected `LoadedIdentity` violation at depth 3, with mismatching `edit:B` slot and A payload accepted. It does not reach a recovery action.
- Source context in `recordDraft.ts`, `useRecordDraft.ts`, `RecordEditor.tsx`, and the recovery UI route in `App.tsx`.

## Finding

### I1 — Important: recovery identity assertion is configuration-dependent and the mutant does not test recovery

**Location:** [DraftLifecycleIdentity.tla:34–46](../../../formal/tla/DraftLifecycleIdentity.tla#L34-L46), [DraftLifecycleIdentity.tla:62](../../../formal/tla/DraftLifecycleIdentity.tla#L62), and [DraftLifecycleIdentity_buggy.cfg](../../../formal/tla/DraftLifecycleIdentity_buggy.cfg).

`RecoveryValid` requires `TargetGuard` (line 34); `RecoveryMatch` can therefore set `recoveryAccepted` only when the configuration already enables that guard. The invariant then asserts `TargetGuard` as part of the consequent (`recoveryAccepted => (TargetGuard /\ ...)`, line 62). In the `TargetGuard=FALSE` config, no recovery can be accepted, so `RecoveryIdentity` passes vacuously. The selected mutant trace confirms the first failure is `LoadedIdentity` during load; `NoRecovery`, `RecoveryMatch`, `RecoveryMismatch`, and `ReviewRecovery` all have zero coverage in that run. Thus the model has a useful recovery flow under the fixed config, but has not shown that an independent recovery-identity property detects a guard mutant.

This is a spec/evidence gap, not evidence of an application recovery bug. Source `loadRecoveryDraft` validates envelope mode and draft target fields, and `onReviewRecovery` mounts a blocked preview; those source facts do not make the model invariant independently falsifiable.

**Minimal correction:** make the recovery acceptance guard independently mutable from the load guard (or remove the policy constant from the invariant and model an explicit bad-accept transition), then assert identity only from state data: accepted recovery implies valid mode, envelope target, and payload target match the mounted target. Add a recovery-specific expected-counterexample config/run that reaches recovery acceptance with a mismatching identity and violates that invariant. Keep the existing load-target mutant separate. Update the report/matrix registration to name the recovery mutant and its required actions/result. Do not claim recovery-mismatch coverage from a run that exits on the earlier load violation.

## Positive assessment and property scope

- The Task 5a review's central lifecycle issues are materially addressed. `DraftLifecycle` independently captures submit key/value/origin, allows edit/queue/flush/clear/unmount while submit is pending, permits B to mount and flush before A's old completion, and uses an explicit per-write before-image/key for `OtherKeyPreserved`. The required witness actions observe B already flushed before the old success/error and an A edited value flushed during the older pending submit. This avoids inferring those interleavings from unrelated action totals.
- The selected late-clear mutant's complete trace performs B's flush of the shared `new` key before old A success; unconditional stale clear then removes B's value and marks B not live, violating `LaterDraftPreserved`. The fixed `CASClear` abstracts the source `mounted && ownsDraft()` fence. Same-instance successful submit clearing its own draft remains the declared source behavior; this is not a no-loss-for-all-interleavings theorem.
- The source stores a captured `{draft,key,owner}` at the debounce effect boundary and flushes the captured pending snapshot on cleanup. The report correctly limits its flush claim: a just-entered state whose effect has not yet queued is not modeled as synchronously persisted at unmount. `new` remains a shared current-session key, while edit/patch use isolated keys. The model must not be read as pinning new drafts to their original session.
- `UiSubmit`'s two click actions are explicitly limited to two calls in the same synchronous callback. Its fixed model reaches repository commit and error states, and the late-clear mutant trace mounts and edits B before A's completion then violates `NewEditorPreserved`. This is not a theorem about native taps, multiple mounted editors, repository idempotency, or full app selector semantics.
- Identity and UI selector mutants fail on named invariants with complete traces rather than parser/runtime failures. The foreign-selector model remains only the report's bounded selector illustration; no issue is raised about it being a complete app predicate.
- Configs assert actual invariants; no disabled-deadlock, `ACTION_CONSTRAINT FALSE`, or configuration-invariant shortcut was found in the reviewed fixed configurations. The fixed runs have positive successful-write/submit reachability. Their finite state counts are evidence about these declared abstractions only.

## Limits to retain in the report

Keep the existing finite-abstraction caveats: no proof of React scheduling, localStorage quota/durability, browser lifecycle delivery, cross-tab ownership, repository transaction semantics, line-level quantity/amount/gift arithmetic, liveness/eventual completion, all route/mode/session combinations, or multi-editor idempotency. Recovery mismatch blocking in this model does not prove that discarding an invalid recovery envelope cannot affect a separate ordinary loaded-draft path; that route is not composed into the identity state machine. Ordinary matching load/submit reachability is a positive path in the model, but do not turn the isolated paths into a global UI/session theorem.

## Completion gate

Correct the recovery property/mutant independence and register its expected counterexample in the final matrix. Until then, approve the bounded lifecycle and UI-submission model claims only within the scopes above; do not approve the full Task 5c formal-model package as independently validating recovery identity. The lead owns final matrix integration and any post-fix evidence update. No source behavior change is indicated by this review.
