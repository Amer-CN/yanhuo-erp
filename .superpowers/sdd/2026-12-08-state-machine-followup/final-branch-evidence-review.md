# Final branch evidence review — bounded local candidate

**Disposition: Approved for the bounded local candidate.** This review changed only this report. I did not run tests, build, TLC, network requests, SQL, or modify product files. No unresolved Critical, Important, or Minor evidence inconsistency remains in the reviewed matrix, final delivery gate, or C6 RED/GREEN provenance. The initially found test-input commit gap was resolved by `304df67971d35dbaaccab6057e80b61b22571ffc` and the latest hash-bound delivery run; its history is retained below.

## Formal matrix

I inspected `final-tlc-matrix/matrix-summary.json`, its 50 case summaries, the referenced raw TLC logs, and the on-disk model/config inputs. Independent read-only checks found:

- The summary records 50/50 accepted cases and `unchangedInputs=true`. Its 69 input SHA-256 values match current disk bytes; the TLC JAR hash matches the recorded digest.
- The 50 cases are 26 safety, 3 coverage-only, 11 source-counterexample, 9 model-mutant, and 1 rejected-abstraction-mutant. The first 29 are exhaustive-success/raw exit 0; the remaining 21 are expected-counterexample/raw exit 12 with the expected invariant matching the observed invariant. None timed out or had zero states.
- All **303 declared action labels** have positive counts in their case’s raw log: safety 273, coverage-only 11, source-counterexample 8, model-mutant 11. The rejected-abstraction-mutant declares no required actions. Positive coverage shows the finite model exercised those labels; expected-counterexample cases remain counterexamples, not ordinary green safety proofs.
- The G27 `PendingLineReplay` case remains bounded to a legacy parent and one line at equal business time. Its 16-generated/14-distinct fixed run and 9/9 mutant counterexample are model evidence only; the actual source RED/GREEN and both scoped reviews remain the primary source-fix evidence.

The matrix is finite evidence and does not establish full implementation refinement or whole-program correctness. External G11/G12/G14/G17 remain unverified; C4 native iOS/WebKit behavior and G40’s contrary real service response remain unverified.

## Final delivery gate

The current [final-verification.json](./final-verification.json) records the 108-input delivery gate from 2026-12-08 16:09:00Z through 16:09:37Z at HEAD `304df67971d35dbaaccab6057e80b61b22571ffc`. I checked all input hashes before and after against the current checkout and committed tree: all 108 are identical, all match disk and HEAD, and `changedRuntimeInputs` is empty. The manifest includes `verify-delivery.ps1` itself (SHA-256 `288C53FC…B61BA`). All four recorded command log hashes match their files and all commands exited 0:

| Command | Recorded result |
|---|---|
| `pnpm test` | 39 files / 674 tests passed; exit 0 |
| `pnpm build` | `tsc --noEmit`, Vite 2131 modules, build and PWA generation complete; exit 0 |
| C6 native list failure/retry/empty | 14/14 checks; exit 0 |
| C6 native count pending/abort/retry | 10/10 checks; exit 0 |

The build log retains the existing backup chunking advisory; it ends successfully. The final-verification record binds the runtime input snapshot, command arguments, start/end times, exit codes and log hashes. Its matrix reference also matches the current matrix file hash, 50/50 summary, JAR digest, and all 69 formal input hashes.

### Gate and commit identity

An earlier receipt was taken at HEAD `0123acea…` with the final C6 `SettingsPage` bytes in the worktree; those bytes were subsequently committed as `99b641e…`. I found an Important test-input provenance gap in that receipt: `tests/sync-error-fallback-audit.test.ts` was untracked, while `tests/remote-order-undo.test.ts` and `tests/sync-reconnect.test.ts` differed from HEAD. The worktree result itself was hash-bound, but the exact test set was not reproducible from that commit alone.

Root committed those three investigation tests separately as `304df67971d35dbaaccab6057e80b61b22571ffc` and ran the delivery gate again. I independently rechecked the new receipt: HEAD equals `304df679…`; every one of the 108 captured inputs exists in Git, current worktree blobs equal `HEAD:path`, and all before/after SHA-256 values match current disk. The C6 `SettingsPage` SHA-256 is still `83EFFBC8…D8D7EA`. The Important gap is therefore **resolved**. The TLC matrix intentionally remains on recorded HEAD `0123ace`; its 69 formal inputs are unchanged and still match current bytes, while the latest runtime gate is tied to committed HEAD `304df679…`.

## C6 baseline RED identity, integrated GREEN, and retained noise

The baseline and fixed-source evidence are distinct and internally traceable:

- **List-read baseline RED:** `task-extra-C6-acceptance-baseline-proof-red-raw.json` records 4/12 checks passing. The actual native snapshot and conflict `getAll` reads abort with `AbortError`; each store retains one row while the old UI presents the empty copy and has no retry control. The successful-empty controls pass. The raw points to the generated baseline Vite module and separately records the baseline input SHA. I checked the recorded input file SHA (`601FBCAC…F5A9517`) and generated clone SHA (`63F2324E…57EF345`); the import-anchor reversal/newline normalization relationship is recorded in the final identity evidence.
- **Count baseline RED:** `task-extra-C6-review-count-baseline-count-proof-raw.json` and `task-extra-C6-baseline-count-proof.log` record 4/10 checks passing. The native RW lock keeps the real `conflicts.count()` pending; the UI already says “没有冲突.” The actual count request then aborts with `AbortError`, the UI still claims empty and exposes no retry, and the stored conflict remains at count 1. Of the six failed checks, one is an additional list-abort assertion; it is a separate secondary, not another count failure. The count retry is unavailable on the baseline UI.
- **Baseline source identity:** `task-extra-C6-baseline-clone-identity-final.json` identifies commit `0123ace…`, Git blob SHA-1 `8755bf…`, Git blob bytes SHA-256 `F6B740…AA3C4`, and clone SHA-256 `63F232…7EF345`. I independently confirmed the Git blob SHA-1, then read `git show` as raw bytes in a read-only Python check: its SHA-256 matches `F6B740…AA3C4`; the clone byte SHA matches disk; reversing only the import anchors and normalizing LF/outer whitespace yields the baseline text exactly. This resolves the earlier Windows text-pipeline hash ambiguity. The count raw resolves directly to `task-extra-C6-baseline-settings.tsx`; its `sourceHashBefore` field hashes the current worktree `SettingsPage`, so that field is not the baseline-module identity. The resolved module and clone identity are the relevant execution provenance.
- **Fixed-source delivery GREEN:** `task-extra-C6-acceptance-bound-delivery-raw.json` resolves to current `/src/ui/pages/SettingsPage.tsx` and matches the gate’s current source hash. It records explicit failure states, retry actions, original rows visible after real loader retries, and successful-empty controls: 14/14. `task-extra-C6-review-count-bound-delivery-raw.json` records loading while pending, an error/retry after native abort, and retry returning count 1 with the “查看” action: 10/10. The earlier integrated 14/14 and 10/10 logs also remain valid.
- **Overwritten fixed-name RED disclosed:** `task-extra-C6-review-count-red-raw.json` was later overwritten by a GREEN run and cannot serve as original count RED evidence. The report and final review now say this explicitly and point to the reproducible 0123ace baseline count proof. The original list RED remains valid. NameError, wrong URL, 5182 Vite/PWA initialization, ReferenceError and timeout attempts are harness failures and are not counted as product REDs.

## Other reviewed follow-up dispositions

- **G27 — confirmed fixed, bounded:** actual source RED and stateful GREEN, scoped source review and model review are retained. The mutant is not the source defect proof; the model is one-parent/one-line/equal-business-time only.
- **C3 — confirmed fixed, presentation only:** the report now distinguishes original direct-action RED from current direct-probe GREEN. This is a toast visibility defect, not a ledger-integrity finding.
- **G39 — confirmed fixed, hook-local:** final native hook flow preserves network error across Busy/refresh, lets persistent pause reason win, then clears after successful sync. It does not establish cross-hook/tab persistence or a real service response.
- **G6 — confirmed fixed under the user-selected local-baseline invalidation rule:** old conflict history is retained, but stale adoption is disabled and transaction-time baseline checks reject stale writes. Unseen remote changes remain outside that local check.
- **C5 — confirmed fixed under the selected common same-page admission gate:** actual native IDB/UI tests cover pending save/archive/delete, dismissal and retry; scope does not prove arbitrary cross-tab calls to the unchanged repository API.
- **Classification:** the current top-level 75-row accounting is 31 confirmed-fixed / 24 accepted-policy / 14 source-refuted / 4 unverified-external / 2 unverified-candidate. The older 73/75 counts are explicitly marked historical. X08/X15/X19 now describe the C3/C5/C6 runtime outcomes while retaining the absence of complete UI TLC models.

## Remaining assurance boundary

These records establish local bounded browser/IndexedDB behavior and the stated finite TLC outcomes. They do not establish production PostgREST/RLS/HTTP behavior, independent SQL concurrency, native crash or physical multi-connection recovery, target-phone/iOS acceptance, deployment safety, or unbounded safety/liveness. Those boundaries remain as classified; none is promoted to pass by this review.

## Findings by severity

- **Critical:** none.
- **Important:** none unresolved. The earlier three-test commit gap is recorded above and resolved by `304df679…` plus the new 108-input receipt, whose file membership and hashes I checked against HEAD.
- **Minor:** none unresolved. The previous pre-commit HEAD wording, C3 raw filename ambiguity, C6 overwritten count raw disclosure, stale Task5c/C3/C5/C6 status rows, and baseline hash ambiguity have been corrected or explicitly separated from valid evidence. The matrix’s older HEAD is intentional: all 69 formal bytes still match, and the current runtime gate identifies its own committed HEAD.

I also read the parent’s final follow-up report and handoff after their last update. Their latest gate sections now identify `304df679…`, keep the formal matrix’s `0123ace` snapshot separate, and retain external/device exclusions. **Final evidence assessment: Approved, bounded; no remaining Critical/Important/Minor finding in this review scope.**
