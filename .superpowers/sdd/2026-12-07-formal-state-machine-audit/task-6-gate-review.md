# Task 6 — Gate review of commit `3a226b0`

## Verdict

**Approved with explicit scope limits.** The commit fixes the observed runner-gate defect and preserves the existing failure/success classification contract. It is not, and does not claim to be, a proof of TLA/model fidelity or semantic non-vacuity.

## Reviewed surface

Exact commit `3a226b0` only: `formal/tla/run.ps1`, `formal/tla/tests/test-runner.ps1`, `formal/tla/tests/DisabledActions.cfg`, `formal/tla/tests/DisabledDeadlock.cfg`, `formal/tla/README.md`, `.superpowers/formal/gate-retro.md`, and the one-line `AGENTS.md` gate rule.

## Evidence

- **RED preserved:** the old runner accepted `CHECK_DEADLOCK FALSE` on the exhausted-patch fixture as raw exit `0` / `exhaustive-success`, reporting only `3` generated and `2` distinct states while the unfinished patch path remained hidden.
- **GREEN:** after the patch, the parent-run self-test evidence reports **16/16 passed**. The two new negative fixtures exit `2`, are rejected before Java/TLC, and produce no JSON metadata. Existing missing-input, malformed-model, wrong-invariant, disabled-action coverage, fixed exhaustive, buggy counterexample, exhausted-patch, and synthetic misleading-output checks remain covered.
- `Fail` uses `[Console]::Error.WriteLine` plus `exit 2`, avoiding the prior `Write-Error`/`ErrorActionPreference=Stop` ambiguity and giving a stable preflight code.
- Preflight strips full-line `\\*` comments and rejects only literal `ACTION_CONSTRAINT`/`CONSTRAINT ... FALSE` and `CHECK_DEADLOCK FALSE` forms before TLA execution. The fixture's unrelated `CONSTANT Atomic = FALSE` is not treated as a disabled constraint.
- Raw RED artifacts remain recorded; they are not rewritten as GREEN evidence.

## Review limits / follow-ups

The regex guard is intentionally narrow syntax hygiene. It does **not** claim to catch aliases, side constraints, constant-false expressions hidden behind definitions, or semantic vacuity. Named action coverage, source/model refinement, progress/fairness, invariant non-vacuity, and browser/remote behavior still require the separate review and evidence paths. No broader regex or entire-TLA-proof claim is warranted.

No additional TLC run, source job, agent, or test was started for this review. No production configuration disables the guarded switches in the reviewed scope.
