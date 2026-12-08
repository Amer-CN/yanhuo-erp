# Task 1 implementation report

## Delivered

- Replaced the untracked draft SessionClose and BatchDelete models with bounded models. SessionClose has the requested `idle/closing/patching` phases, an explicit snapshot, `CloseRead -> AddOrder -> CloseCommit` stale-snapshot race, and mutually selected `CloseAtomic`/`PatchAtomic` actions for fixed configs. `PatchIds` bounds patch growth. BatchDelete preserves `DeleteCheck -> Sell -> DeleteCommit` in buggy mode and uses `DeleteAtomic` for the proposed fixed design.
- Added terminal stuttering only when session patch IDs are exhausted or the batch is deleted/consumed. No blanket deadlock allowance is used.
- Added a TLC PowerShell runner preserving combined raw log and separate stdout/stderr, raw exit code, TLC version, state counts and classifications. Expected-counterexample mode accepts only the named invariant. Missing required actions, parse/runtime errors, timeout and incomplete/truncated output are nonzero.
- Added runner self-tests and documentation. Fixed configs are explicitly described as proposals; Task 2 must implement and verify source behavior.

## TDD / RED-GREEN evidence

- RED: first full self-test run rejected the fixed SessionClose success case as `missing-action-coverage` even though TLC reported `CloseAtomic: 4:4`, `PatchAtomic: 12:16`, and `AddOrder: 3:4`. TLC prints each action as `<Action ...>: successful:enabled`, including successful count `0`; the first parser did not accommodate that format. This was the expected red, identifying that the coverage gate was unusable.
- GREEN: updated the gate to parse TLC's `<Action ...>: N:N` format and split comma-delimited `-RequireActions`; subsequently `formal/tla/tests/test-runner.ps1` reported **9 runner self-tests passed**. It rejects missing model/config/JAR/Java, malformed TLA despite `-ExpectViolation`, the wrong expected invariant, and an unreachable required action; it accepts a fixed exhaustive run and the specifically expected buggy invariant.
- Additional early probe exposed a terminal-state deadlock after all bounded identifiers were consumed. Added narrowly guarded terminal stuttering, then reran the matrix exhaustively.

## Verification

- TLC: `formal/tla/run.ps1` matrix with Java 21 and TLC 2.19. Tool jar SHA-256: `936A262061C914694DFD669A543BE24573C45D5AA0FF20A8B96B23D01E050E88`.
- SessionClose buggy: expected `InvSummaryCoversOrders` violation, raw TLC exit 12, 18 states generated / 17 distinct. Counterexample is exactly `CloseRead -> AddOrder(o1) -> CloseCommit`.
- SessionClose fixed: exhaustive success, raw exit 0, 29 generated / 20 distinct; coverage `AddOrder 3:4`, `CloseAtomic 4:4`, `PatchAtomic 12:16`. Since Orders has two members and AddOrder then CloseAtomic are reachable in the exhaustive graph, summaryOrders has a non-empty reachable state.
- SessionClose buggy coverage-only (no invariant claim): exhaustive success, 132 / 94 states; `AddOrder 8:10`, `CloseRead 4:4`, `CloseCommit 9:9`, `PatchRead 36:45`, `PatchCommit 36:36`.
- BatchDelete buggy: expected `InvDeletedNeverSold` violation, raw exit 12, 12 / 11 states; trace `DeleteCheck -> Sell -> DeleteCommit`.
- BatchDelete fixed: exhaustive success, raw exit 0, 6 / 4 states; coverage `Sell 2:2`, `DeleteAtomic 1:1`.
- BatchDelete buggy coverage-only (no invariant claim): exhaustive success, 20 / 12 states; `Sell 5:5`, `DeleteCheck 3:3`, `DeleteCommit 3:3`.
- Full project Vitest: 29 files / 398 tests passed; two expected fault-injection warnings appeared.

## Reproducible commands

```powershell
$env:TLA_JAVA='E:\tools\jdk-21\bin\java.exe'
$env:TLA_JAR='E:\tools\tla\tla2tools.jar'
.\formal\tla\tests\test-runner.ps1
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_buggy.cfg -Java $env:TLA_JAVA -TlaJar $env:TLA_JAR -OutDir formal/tla/results/final -ExpectViolation InvSummaryCoversOrders
.\formal\tla\run.ps1 -Model SessionClose -Config SessionClose_fixed.cfg -Java $env:TLA_JAVA -TlaJar $env:TLA_JAR -OutDir formal/tla/results/final -Coverage -RequireActions CloseAtomic,PatchAtomic,AddOrder
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_buggy.cfg -Java $env:TLA_JAVA -TlaJar $env:TLA_JAR -OutDir formal/tla/results/final -ExpectViolation InvDeletedNeverSold
.\formal\tla\run.ps1 -Model BatchDelete -Config BatchDelete_fixed.cfg -Java $env:TLA_JAVA -TlaJar $env:TLA_JAR -OutDir formal/tla/results/final -Coverage -RequireActions DeleteAtomic,Sell
```

The separate buggy coverage-only configs are listed with exact coverage results in `formal/tla/results/summary.json`. Raw TLC evidence and JSON run metadata are under `formal/tla/results/final/`.

## Scope and remaining work

Only formal models, configs, runner, documentation, fixtures, and selected TLC evidence changed. Product `src/` remains untouched. Fixed atomic designs are proposals; they do not establish that current code is fixed. Task 2 still needs source changes and product-level regression coverage. Temporary runner/self-test outputs and TLC metadir/state files are generated artifacts and are not part of the explicit commit set.

## Self-review

- Both buggy traces retain the intended interleaving, and fixed actions are real `Next` successors rather than disabled reads.
- Expected invariant failures and coverage-only complete searches are classified separately.
- No unbounded counter remains. Raw logs retain TLC warnings and parser/runtime diagnostics without turning a nonzero TLC exit into success.
- Concerns: these are finite abstractions of application behavior. The SessionClose atomic design in particular still needs Task 2 to verify the Dexie transaction boundary and other source-level callers.

## Fix round 1 — review findings

Addressed both Important findings and the Minor coverage-test finding. Expected-counterexample acceptance now requires the supported TLC 2.19 version, raw invariant exit 12, exact requested invariant, trace marker/state entries, a complete generated/distinct/queued count summary and Finished marker. Parse, fatal, exception, runtime, interruption, timeout, truncation and other Error diagnostics reject acceptance. Synthetic process-output tests compile a tiny Java TLC double and exercise invariant-looking output followed by runtime failure, truncated output and wrong exit 1; they assert the exact classification. This fixture is solely runner evidence, never model evidence.

PatchRead now requires remaining PatchIds; terminal stuttering requires idle phase. ExhaustedPatch is a small harness extending the real SessionClose model. Its legacy read reproduces exhausted IDs -> PatchReadLegacy -> phase=patching -> deadlock (TLC 11, 3 generated/2 distinct); its guarded branch completes (2/1). The self-test checks both the deadlock and the trace's patching phase. The action-coverage negative case now requires the existing but disabled DeleteCheck under BatchDelete_fixed; it verifies missing-action-coverage and the actual `<DeleteCheck ...>: 0:0` report.

Commands (PowerShell 7):

```powershell
$env:TLA_JAVA='E:\tools\jdk-21\bin\java.exe'
$env:TLA_JAR='E:\tools\tla\tla2tools.jar'
$env:Path='E:\tools\jdk-21\bin;'+$env:Path
.\formal\tla\tests\test-runner.ps1
```

RED: extracted the committed runner with `git show 25d1eb1:formal/tla/run.ps1` into an isolated UUID evidence directory, copied only its required model/config there, and invoked it with `-ExpectViolation InvSummaryCoversOrders` against the synthetic runtime/truncated Java fixture. The old runner returned **expected-counterexample / exit 0** for both (the truncated case even had null state counts). RED logs are retained at `formal/tla/results/boundary-red-f3e060c00e1f45519497c2617f8650af/runtime/` and `truncated/`. The first probe omitted ExpectViolation and was corrected; only the explicit expected-mode runs demonstrate the boundary defect.

GREEN: **14 runner self-tests passed**, including runtime-error for synthetic invariant+runtime (raw 12), truncated-search for incomplete invariant output (raw 12), runtime-error for wrong exit (raw 1). Expected missing-input diagnostics are printed. Evidence is retained under the unique `formal/tla/results/runner-tests-98e7c2d19d834bb3b5567f48f512e78f/` directory. All new self-test runs use UUID directories; old manual/probe/metadata directories were left untouched.

The full seven-config TLC matrix was rerun with the same Java/JAR and `-OutDir formal/tla/results/fix-matrix-final`, using ExpectViolation on the two buggy configs and Coverage plus required real actions on all exhaustive configs:

- SessionClose buggy: expected counterexample, raw 12, 18/17; exact CloseRead -> AddOrder(o1) -> CloseCommit.
- SessionClose fixed and fixed_coverage: exhaustive, raw 0, 29/20 each; AddOrder 3:4, CloseAtomic 4:4, PatchAtomic 12:16.
- SessionClose buggy_coverage: coverage-only exhaustive, raw 0, **105/85** (supersedes 132/94 above after removing invalid exhausted PatchRead states); AddOrder 8:10, CloseRead 4:4, CloseCommit 9:9, PatchRead 27:27, PatchCommit 36:36.
- BatchDelete buggy: expected counterexample, raw 12, 12/11; exact DeleteCheck -> Sell -> DeleteCommit.
- BatchDelete fixed: exhaustive, raw 0, 6/4; Sell 2:2, DeleteAtomic 1:1.
- BatchDelete buggy_coverage: coverage-only exhaustive, raw 0, 20/12; Sell 5:5, DeleteCheck 3:3, DeleteCommit 3:3.

No product files changed; the previously verified full Vitest 29 files/398 tests remains applicable, as directed. Rebuild unnecessary. Re-reviewed the scoped diff and kept generated metadir/class/JAR files out of the commit. Retained evidence logs preserve stdout/stderr. Remaining concern is unchanged: fixed atomic models are proposals pending Task 2 source work.
