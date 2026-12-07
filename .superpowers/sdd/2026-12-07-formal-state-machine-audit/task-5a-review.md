# Task 5a scoped review — uncommitted candidate

## Verdict

- **Specification: Needs fixes.** The source fixes satisfy the narrow reproduced cases, but DraftLifecycle does not yet fulfill the requested source-faithful target/recovery and saving/unmount schedule checks.
- **Quality: Needs fixes.** The browser harness has an actual non-loopback allowlist bypass. Cleanup weaknesses are separately classified Minor, without claiming an observed leaked browser process.
- **Source changes themselves:** no blocking defect found in the three-file diff. No UI redesign or repository policy change is requested. Approval of the whole Task 5a package is withheld for the model/harness items below.

Review was read-only except this document. No agents, tests, builds, model runs, browsers, remote calls, commits, or production writes were started. The calculator/repository and sync3b work in the shared checkout was excluded. The earlier lead full-suite result of 536 tests predates these latest UI/numeric changes and is not a gate for this candidate.

## Exact scope

Contract: [Task 5 brief](<.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5-brief.md>) and [Task 5a report](<.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5a-report.md>). Coverage vocabulary: [source coverage extension](<.superpowers/formal/source-coverage-extension.md>).

Reviewed source diff only:

1. [App.tsx](<src/App.tsx>)
2. [RecordEditor.tsx](<src/ui/RecordEditor.tsx>)
3. [PurchasePage.tsx](<src/ui/pages/PurchasePage.tsx>)

Reviewed additions/support:

4. [recordDraft.test.ts](<tests/recordDraft.test.ts>)
5. [e2e-state-machine-draft.py](<scripts/e2e-state-machine-draft.py>)
6. [DraftLifecycle.tla](<formal/tla/DraftLifecycle.tla>)
7. [DraftLifecycle.cfg](<formal/tla/DraftLifecycle.cfg>)
8. [UiSubmit.tla](<formal/tla/UiSubmit.tla>)
9. [UiSubmit.cfg](<formal/tla/UiSubmit.cfg>)
10. [UiSubmit_buggy.cfg](<formal/tla/UiSubmit_buggy.cfg>)
11. [UiSubmit_foreign.cfg](<formal/tla/UiSubmit_foreign.cfg>)
12. [task5a-vite.config.mjs](<.superpowers/formal/task5a-vite.config.mjs>) — ignored local watcher support, not a production change.
13. [Task 5a report](<.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5a-report.md>) and the four selected log/JSON families listed below.

Read-only source context: [useRecordDraft.ts](<src/ui/useRecordDraft.ts>), [recordDraft.ts](<src/ui/recordDraft.ts>), [AppShell editor wiring](<src/ui/AppShell.tsx#L655-L708>), and [Vite configuration](<vite.config.ts>). No other worker's uncommitted source change was reviewed as part of this package.

## Findings

### I1 — Important: URL prefix is not a loopback boundary

**Location:** [browser harness:15–23](<scripts/e2e-state-machine-draft.py#L15-L23>).

`--base` is not validated before navigation; the request guard accepts URLs beginning with `http://127.0.0.1` or its HTTPS equivalent. Thus `http://127.0.0.1.attacker.example/` is accepted despite having a non-loopback hostname; userinfo-host forms can also satisfy the prefix. Any port is accepted. This is an actual unsafe acceptance path, not merely a request for stylistic hardening. It invalidates a general claim that this script blocks all outbound requests. The default local invocation remains a separate, much narrower evidence case; no actual external write during that run is alleged.

**Effect:** a supplied base URL, redirect, or request to a lookalike host can escape the intended isolated local target. Service workers are also not blocked in context options, so request routing alone is not a complete SW network boundary.

**Fix:** parse and validate the base **before launch/navigation**, rejecting credentials and non-HTTP(S)/non-loopback hosts; permit only the intended explicit local origin/port(s). Parse every routed URL and compare the exact allowed scheme/hostname/port tuple, rather than a string prefix. Create the fresh context with `service_workers='block'`. Preserve sync-disable initialization before any app bootstrap. Test rejection using parser-level cases; do not contact an external host to demonstrate rejection.

### I2 — Important: saving forbids reachable edits/unmounts in DraftLifecycle

**Location:** [DraftLifecycle:30–76](<formal/tla/DraftLifecycle.tla#L30-L76>).

`Edit`, `QueueFlush`, `Unmount`, and `UnmountFlush` require `~saving`; quantity, amount and gift actions do too. Actual editor inputs remain enabled during saving, and [header/back and close-request handling](<src/ui/RecordEditor.tsx#L342-L363>) does not guard `busy`. The [leave confirmation](<src/ui/RecordEditor.tsx#L624-L636>) can call `onCancel` while the repository promise is pending, and the [parent cancellation](<src/ui/AppShell.tsx#L699>) unmounts the editor. The [hook's persistence effect and cleanup](<src/ui/useRecordDraft.ts#L220-L264>) have no saving guard either.

**Effect:** the selected successful run never checks edits/queued flushes during save, saving→leave/unmount, or an old submit continuation interacting with a later mount. This under-approximation is a material gap in Task 5 Step 1, not proof of a new production defect. Nonzero Unmount/SubmitCommit coverage individually does not establish their missing interleaving.

**Fix:** extend the model to include source-reachable edit/queue/leave/unmount while saving, captured submission snapshot/key and originating mount identity, and later commit/error continuation. Represent a remounted editor separately from an old still-running async closure. Keep these UI transitions legal; do not add a product restriction just to make the model pass.

### I3 — Important: the checked identities do not test recovered payload ownership or loss

**Location:** [DraftLifecycle:22–29](<formal/tla/DraftLifecycle.tla#L22-L29>), [queue/flush/unmount:34–54](<formal/tla/DraftLifecycle.tla#L34-L54>), [recovery:60–63](<formal/tla/DraftLifecycle.tla#L60-L63>), and [invariants:95–102](<formal/tla/DraftLifecycle.tla#L95-L102>).

`Mount` assigns `targetId` and `draftTargetId` the same `t`, while storage contains only values 0/1/2, without payload ownership. `RetainRecovery` assigns `CurrentKey` directly and sets blocked; no action attempts to load a mismatching recovery envelope/payload. `PendingIdentity` compares the pending key with the current mount's key, but unmount always flushes/clears before a target can change. An erroneous flush that consulted `CurrentKey` rather than its captured key would therefore behave identically under these schedules.

**Effect:** the model establishes equality of co-assigned IDs, not source target verification under mismatching stored payloads or an independently changing target. It also lacks an invariant relating the latest accepted draft input to persisted content after flush/unmount: the abstract `Edit(1)→QueueFlush→Edit(2)→UnmountFlush` can store the old value without any configured invariant noticing. Quantity/touched/gift fields are not connected to the persisted payload. Therefore the state count cannot establish “no cross-target write/no lost accepted quantity or amount” as requested. This is a proof coverage gap, not an asserted data-loss bug in the hook.

**Fix:** give stored drafts, recovery envelopes and pending snapshots independent payload/target/generation identity. Include valid and mismatching load/recovery attempts and their actual rejection/blocking transitions, then assert destination ownership, other-key preservation and the specified last-input/flush contract. Model the source's remount-and-cleanup topology accurately rather than inventing same-component prop retargeting. Add focused hook/browser coverage where the storage-helper tests cannot cover lifecycle sequencing.

### M1 — Minor: native IDB error settlement and explicit cleanup are incomplete

**Location:** [harness settings read/fixture:26–51](<scripts/e2e-state-machine-draft.py#L26-L51>), [local fixture and read:62–80](<scripts/e2e-state-machine-draft.py#L62-L80>), [count helpers and teardown:92–108](<scripts/e2e-state-machine-draft.py#L92-L108>).

The first settings-read helper never closes its handle. Several other helpers close on the happy path but lack rejection/close on open/get/transaction error or transaction abort; some failed reads can remain pending rather than fail promptly. The explicit `browser.close()` is skipped by earlier assertion exceptions. The Playwright outer context manager also tears down its driver, so a surviving process after that teardown has **not** been demonstrated and is not treated as an Important leak finding.

**Fix:** use browser/context `try/finally`, and reusable native-IDB helpers that reject and close on complete/error/abort. Do not report all error paths as exercised just because happy-path handles close. No test was run in this review to manufacture a failure.

## Source and proof assessment

### Source fixes: narrow and appropriate

- [App filter and memo dependencies](<src/App.tsx#L133-L141>) now fence the current device's local undo affordance. The supplied actual browser evidence says foreign-only data previously rendered the bar; after the fix it did not, and the positive local undo left stored statuses foreign=`closed`, local=`open`. The repository's global reopen guard remains separate policy; this is not a general ownership/authorization proof.
- [RecordEditor submit](<src/ui/RecordEditor.tsx#L240-L321>) and [PurchasePage save](<src/ui/pages/PurchasePage.tsx#L150-L190>) acquire their refs synchronously after validation, before awaiting repository work, and release in `finally`. Existing visual busy state remains. Failure does not acquire a stuck gate after invalid validation; success/error and `andNext` branches were not changed. No blocking defect found in these diffs.
- The reported RED cases persisted two actual orders/batches after two `el.click()` invocations in **one synchronous callback**; GREEN persisted one each. This is not a claim that ordinary separate native double-taps evade React's discrete-event flush. A mounted component's single-flight fence is not multi-mounted-editor or repository idempotency.
- [New key and loader](<src/ui/recordDraft.ts#L90-L163>) plus [input builder](<src/ui/useRecordDraft.ts#L432-L452>) confirm shared `new` key/current-active-session policy, not an original-session pin. [Pending flush capture](<src/ui/useRecordDraft.ts#L171-L204>) stores key+snapshot; cleanup flushes captured pending data. [Discard](<src/ui/useRecordDraft.ts#L206-L218>) clears timer/pending/storage. [Gift-off](<src/ui/useRecordDraft.ts#L377-L393>) intentionally resets touched state and list price. No new restrictions on legal offline saving, cross-day continuation, hand-edited price or negative inventory were introduced by the three source edits; those wider behaviors are not proved by these models.
- [Storage helper tests](<tests/recordDraft.test.ts>) are useful real-function tests of mode/target key separation, exact-key clear, recovery mismatch rejection and shared-new-key behavior. Their four tests do not execute React timers, unmounts or submit refs, and do not by themselves prove the current-active-session write path.

### UiSubmit: accepted narrow bounds, not an additional blocker

[Release](<formal/tla/UiSubmit.tla#L32-L44>) waits for `clicks=2`. Actual `finally` does not wait for a click counter, but for the declared **same synchronous callback** pair the continuation cannot release between the two calls anyway. This restriction is defensible for that particular scenario; it would be over-idealized for asynchronous clicks/retries or a continuing purchase form. The model additionally interleaves React and IDB events, which is an abstraction rather than a browser event-loop simulation. The buggy trace's adjacent two-click admission and later commits is the relevant source-reproduced case.

[Selector](<formal/tla/UiSubmit.tla#L38-L50>) maps `LocalOnly=TRUE` statically to `absent`; no positive local row, sort/date/open-session predicate or reopen transition exists in the model. Its LocalTarget check is a bounded selector illustration, not an independent formal verification of the actual filter or repository policy. The positive local stored-status claim comes from the browser fixture, not this invariant.

Both [Draft config](<formal/tla/DraftLifecycle.cfg>) and [UI configs](<formal/tla/UiSubmit.cfg>) reference real invariants, with no state-constraint or config invariant shortcut found. Dynamic `gift`/`blocked` states are reached. The `committed` observer makes successful submit produce a distinct successor; this is acceptable for action coverage and does not inject an asserted safety result. Draft final raw coverage has novel SubmitCommit successors. UiSubmit's explicit `Done` stutter is terminal only: it does not hide an invariant violation (invariants still apply), but proves neither liveness nor eventual lifecycle event delivery. Under-approximations I2/I3 remain despite these strengths.

## Exact selected log families and results

All paths below are under the Task 5a results directory. No earlier draft/UI run is substituted for the selected final run. For each selected family, the raw `.log`, JSON, and empty stderr were read; final fixed stdout tails were also inspected. The buggy/foreign raw traces were read in full. Sidecar names below are explicit retained artifacts, not browser stdout claims.

| Family | Exact artifacts | Observed result and boundary |
|---|---|---|
| Draft final 183716-688 | [raw log](<formal/tla/results/task5a/DraftLifecycle-DraftLifecycle-20261207-183716-688.log>), [JSON](<formal/tla/results/task5a/DraftLifecycle-DraftLifecycle-20261207-183716-688.json>), [stdout](<formal/tla/results/task5a/DraftLifecycle-DraftLifecycle-20261207-183716-688.log.stdout.txt>), [stderr](<formal/tla/results/task5a/DraftLifecycle-DraftLifecycle-20261207-183716-688.log.stderr.txt>) | TLC 2.19, raw exit 0 recorded; **12,941,209 generated / 1,724,328 distinct**, 0 queued, depth 32. All listed actions nonzero. Novel/generated: BeginSubmit 145,800/437,400; SubmitCommit 466/145,800; SubmitError 18,225/145,800; Flush 15,309/773,712; UnmountFlush 194,400/676,512. Finite abstraction exhaustively checked; source fidelity gaps above remain. |
| UI fixed 183626-823 | [raw log](<formal/tla/results/task5a/UiSubmit-UiSubmit-20261207-183626-823.log>), [JSON](<formal/tla/results/task5a/UiSubmit-UiSubmit-20261207-183626-823.json>), [stdout](<formal/tla/results/task5a/UiSubmit-UiSubmit-20261207-183626-823.log.stdout.txt>), [stderr](<formal/tla/results/task5a/UiSubmit-UiSubmit-20261207-183626-823.log.stderr.txt>) | Raw exit 0 recorded; **68/30**, 0 queued, depth 6. Click 2/14, ReactCommit 2/12, IDBCommit 4/8, IDBError 4/8, Release 2/8, SelectPrevious 15/15. Genuine reachable commit exists; not zero-write vacuity. |
| UI buggy 182330-029 | [raw log](<formal/tla/results/task5a/UiSubmit-UiSubmit_buggy-20261207-182330-029.log>), [JSON](<formal/tla/results/task5a/UiSubmit-UiSubmit_buggy-20261207-182330-029.json>), [stdout](<formal/tla/results/task5a/UiSubmit-UiSubmit_buggy-20261207-182330-029.log.stdout.txt>), [stderr](<formal/tla/results/task5a/UiSubmit-UiSubmit_buggy-20261207-182330-029.log.stderr.txt>) | Raw exit **12**, expected **OneWritePerIntent** violation, **36/26**. Trace admits two clicks before ReactCommit, then two modeled commits. Negative run stops at violation; not exhaustive success. |
| UI foreign 182331-861 | [raw log](<formal/tla/results/task5a/UiSubmit-UiSubmit_foreign-20261207-182331-861.log>), [JSON](<formal/tla/results/task5a/UiSubmit-UiSubmit_foreign-20261207-182331-861.json>), [stdout](<formal/tla/results/task5a/UiSubmit-UiSubmit_foreign-20261207-182331-861.log.stdout.txt>), [stderr](<formal/tla/results/task5a/UiSubmit-UiSubmit_foreign-20261207-182331-861.log.stderr.txt>) | Raw exit **12**, expected **LocalTarget** violation, **3/3**. Foreign branch is selected in one transition; no full session/repository authority established. |

### Verification provenance

The [implementer report verification section](<.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-5a-report.md#L71-L77>) records **16 focused tests** (four new draft-storage tests plus existing session tests), TypeScript no-emit, and local browser success. I did not rerun them and did not inspect separate retained focused/tsc/browser raw output. Per the supplied source-complete evidence, browser RED stdout exists only in the execution transcript, not retained on disk; GREEN was directly reported. The report's durable TLC artifacts must not be read as durable browser RED/green stdout. The absence of retained browser RED is a reproducibility boundary, not a fabricated failure or a new Important finding. No full-suite/build or physical-phone claim is justified here.

## X01–X21 complete classification

This is coverage accounting, not a claim that all 21 groups were modeled or accepted. Honest explicit exclusion is preferable to elevating the selected TLC counts into whole-UI proof. The wider Task 5 step-1 gaps I2/I3 still prevent full task completion.

| Group | Task 5a coverage | Explicit unproved boundary |
|---|---|---|
| X01 boot/readiness | Unmodeled | Other Task 4 coverage is separate; no boot code changed here. |
| X02 SW update/takeover | Unmodeled | Existing update suite not rerun; harness needs SW blocking, not a redesign. |
| X03 error boundary/lazy reset | Unmodeled | No error-boundary transition in these models. |
| X04 snapshot retention | Unmodeled | Backup subsystem excluded. |
| X05 schema/default/seed/migration | Unmodeled | Initialization/schema transitions excluded. |
| X06 navigation/scroll/action slot | Partial | Editor mode/target remount abstracted; routes, scroll, portals and geometry excluded; saving/unmount gap I2. |
| X07 theme persistence | Unmodeled | Presentation preference excluded. |
| X08 toast priority/timers/action | Unmodeled | C3 callback-clear concern remains unverified; no reproduced ledger defect. |
| X09 sheet stack/focus/history/lock | Unmodeled | Existing keyboard/UI evidence not rerun; no proof of history/lock schedules. |
| X10 picker search/category/add-vs-pick | Browser setup only | Actual picker used to reach save; picker state machine not checked. |
| X11 continuous entry/receipt/undo | Partial | Admission/save/error abstracted; arming, receipt lifetime, undo timing, retry/new intent and ordinary tap timing excluded. |
| X12 create-product round trip | Unmodeled | Source intent fencing exists; this task does not prove late-return schedules. |
| X13 sample reminder | Unmodeled | Reminder lifecycle excluded. |
| X14 line input/pointer/blur | Partial | Quantity/touched/gift arithmetic abstracted, not persisted payload fidelity; C4 physical iOS ordering unverified. |
| X15 ProductForm/product management | Unmodeled | C5 slow-save dismissal/archive/delete interaction not reproduced; no confirmed defect. |
| X16 history/report selection | Unmodeled | Earlier resolved-row aria correction stands; selection not modeled here. |
| X17 stock/purchase transient input | Partial | Purchase same-callback duplicate commit checked; stock raw-input/opening/adjustment states excluded. |
| X18 cross-day reminders | Unmodeled | Shared-new-key/current-session and continued prior session policy preserved, not a reminder proof. |
| X19 settings/import/clear gates | Unmodeled | C6 error-to-empty projection is source-observed; user-visible failure/empty case and policy not validated. |
| X20 remote impact/status projection | Unmodeled | Notifications not treated as durable authority; sync3b excluded. |
| X21 dormant sellSession | Unmodeled/dormant | Source survey found no live callers; no legacy adapter behavior asserted as current UI defect. |

## Strengths and completion gate

Strengths: minimal source diff; ref admission before await without removing visual progress; real button/IndexedDB fixture rather than mocked call counts; positive local reopen status assertion; explicit same-callback and multi-instance boundaries; final raw TLC and negative counterexample records; successful commit coverage not hidden by a constant success flag; no policy-breaking price/gift/new-session restriction added.

Before whole-package approval: fix I1; extend DraftLifecycle for I2/I3 with genuine reachable schedules and ownership/content observations; retain and report the new selected results without replacing failures with a stutter or invariant tautology. Address M1 for reliable harness reruns. The integration lead, not this read-only reviewer, owns any reruns, evidence updates, commit and wider acceptance. No full-suite/build, production or physical-phone result is implied by this report.
