# Task 5c — bounded draft lifecycle model review fix

## Scope and result

This delivery replaces the failed Task 5a lifecycle abstraction with two finite models and extends the small submit model. It changes only `DraftLifecycle*.tla/.cfg`, `UiSubmit*.tla/.cfg`, selected `formal/tla/results/task5c/` TLC artifacts, and this report. No source, UI, script, test, Task 5a runtime report, or unrelated model was edited. No agent reviewers, browsers, build, application tests, production writes, or repository commit were run; the lead owns path-specific integration.

The models check the review gaps in a bounded abstraction, not the entire React app or storage implementation. Every TLC run below used the repository runner with TLC 2.19, JDK 21, required action coverage and the runner's default deadlock checking. No `ACTION_CONSTRAINT FALSE`, state constraint, or disabled deadlock check was used.

## Model contracts

### `DraftLifecycle.tla` — retiring owner and captured completion

- Finite keys: `new`, `edit:A/B`, `patch:A/B`; owners A/B; draft values 0/1/2; a single A save request with its captured key, value, and origin token.
- Storage rows are modeled as key-indexed records `{value,target,author}`. A separate per-key owner map models the runtime hook's owner claim; the saved request captures its originating token. New key is shared across mounts, while edit/patch keys are isolated.
- The transition graph makes submit, edit, effect queue, flush/clear, unmount/cleanup flush, B mount/edit/flush, old success and old error independently reachable. Edit/queue/flush/clear/back are not fenced merely because save is pending. A captures a pending snapshot at the persistence-effect boundary; unmount flushes that captured snapshot before releasing A's key owner. The report therefore does **not** claim an input edited immediately before unmount but before its effect has run is necessarily preserved.
- `CASClear=TRUE` models the runtime's mounted-and-owns-key stale-continuation fence. The reference mutant `CASClear=FALSE` models unconditional late success cleanup, including stale publication that could close the newer editor. B is a separate mount owner; the late continuation retains A's token and cannot clear/publish over B.
- Explicit witness actions start disabled (`evidence={}`) and require enabling compound states: B content flushed before A resolves (both success and error), and same-mounted A edit persisted while A's old submit snapshot is pending. They only record already-true predicates; they do not change product state or safety guards. `-RequireActions` asserts all three witnesses execute.
- Invariants: captured submit value stability, captured unmount-flush content, unrelated-key preservation per write, target-consistent nonempty rows, and preservation of a B-authored new-key row/live B editor after old completion. The same-mounted A success still clears A's own draft, matching the currently agreed source behavior; this is not changed into a content-generation CAS policy.

### `DraftLifecycleIdentity.tla` — storage/load/recovery identities

- Independently chooses storage slot, mounted key/mode, stored payload target, recovery envelope target, and recovery draft target. It models edit/patch target matching; `new` deliberately has no original-session payload binding, consistent with current-session new-order policy.
- A mismatching edit/patch payload is rejected rather than accepted. Recovery target/mode/envelope/payload must all match before the preview route; that preview is blocked from submit. No-recovery path keeps ordinary matching draft submit reachable. StoreRow choices permit mismatched identifiers and independently valid rows rather than co-assigning the same target.
- `TargetGuard=FALSE, SafeRecovery=TRUE` is the separate load-guard negative reference with a specific `LoadedIdentity` violation when a B edit key accepts an A payload. `TargetGuard=TRUE, SafeRecovery=FALSE` independently admits invalid recovery through `RecoveryAccept` and violates `RecoveryIdentity`. The fixed and both mutant configs use the identical invariant list. `RecoveryIdentity` only checks runtime state (accepted recovery mode and envelope/payload/target equality); neither guard constant occurs in that invariant or its `RecoveryIdentityOK` predicate.
- Review I1 fix round 1 is fixed and locally verified: the previous recovery invariant incorrectly included the load guard, and disabling that guard prevented recovery admission rather than testing it. `SafeRecovery` now controls only recovery acceptance, `TargetGuard` only ordinary draft loading. `RecoveryMatch` was renamed `RecoveryAccept`. Both valid acceptance and mismatching blocked recovery remain covered in fixed mode. No lifecycle or UiSubmit files changed in this fix round.

### `UiSubmit.tla` — callback and post-await editor lifetime

- Retains the source-specific pair of click calls in one synchronous callback: React render and promise completion cannot occur between those two clicks. Fixed ref fence admits one repository request; unfenced config reaches the second and violates `OneWritePerIntent`.
- React commit, IDB success/error, unmount/back, mount/edit B and A's late continuation are separately interleavable. In the fixed model a continuation after A retirement cannot clear B state or close B; `MountedFence=FALSE` is the reference mutant and violates `NewEditorPreserved`.
- Selector abstraction admits absent/local/foreign; fixed `LocalOnly=TRUE`; false mutant can choose foreign and violates `LocalTarget`. This is only selector illustration, not proof of app sorting, day/session filtering, or repository authorization.

## TLC evidence

The runner's selected JSON sidecars record tool version, raw exit, status and state counts. The adjacent `.log`, `.log.stdout.txt`, and `.log.stderr.txt` are retained; raw stdout/stderr and original failed attempts are not overwritten. `generated/distinct` are counts, not a claim that this finite abstraction proves all browser behavior.

| Model/config | Expected result | Generated / distinct | Selected raw log |
|---|---:|---:|---|
| Draft lifecycle fixed (`CASClear=TRUE`) | exhaustive success, raw 0, deadlock checked; all required transitions/witnesses covered | 5,290 / 2,293 | `DraftLifecycle-DraftLifecycle-20261207-200526-279.log` |
| Draft late-clear mutant (`CASClear=FALSE`) | expected `LaterDraftPreserved` violation, raw 12 | 1,502 / 910 | `DraftLifecycle-DraftLifecycle_buggy-20261207-201035-696.log` |
| Independent identity fixed (`TargetGuard=TRUE, SafeRecovery=TRUE`) | exhaustive success, raw 0, deadlock checked; load/recovery/ordinary submit and blocked preview covered | 22,999 / 16,381 | `DraftLifecycleIdentity-DraftLifecycleIdentity-20261207-203855-788.log` |
| Load-target mutant (`TargetGuard=FALSE, SafeRecovery=TRUE`) | expected `LoadedIdentity` violation, raw 12; trace is key `edit:B` with payload target A accepted | 4,741 / 4,739 | `DraftLifecycleIdentity-DraftLifecycleIdentity_buggy-20261207-203917-828.log` |
| Recovery-guard mutant (`TargetGuard=TRUE, SafeRecovery=FALSE`) | expected `RecoveryIdentity` violation, raw 12; `StoreRow -> LoadMismatch -> RecoveryAccept` accepts an edit recovery for a `new` mount (mode/target mismatch) | 8,138 / 8,102 | `DraftLifecycleIdentity-DraftLifecycleIdentity_recovery_buggy-20261207-203922-277.log` |
| UI fixed (`RefFence=TRUE`, `MountedFence=TRUE`, local selector) | exhaustive success, raw 0, deadlock checked | 283 / 102 | `UiSubmit-UiSubmit-20261207-200701-383.log` |
| UI duplicate-submit mutant (`RefFence=FALSE`) | expected `OneWritePerIntent` violation, raw 12 | 28 / 23 | `UiSubmit-UiSubmit_buggy-20261207-200703-595.log` |
| UI foreign-selector mutant (`LocalOnly=FALSE`) | expected `LocalTarget` violation, raw 12 | 4 / 4 | `UiSubmit-UiSubmit_foreign-20261207-200705-556.log` |
| UI stale completion mutant (`MountedFence=FALSE`) | expected `NewEditorPreserved` violation, raw 12 | 203 / 84 | `UiSubmit-UiSubmit_lateclear-20261207-200707-501.log` |

DraftLifecycle coverage required: `MountA,BeginSubmit,EditDuringSaving,QueueA,FlushA,ClearDuringSaving,UnmountWhileSaving,MountB,EditB,QueueB,FlushB,SaveSuccessCurrent,SaveSuccessOld,SaveFailure,WitnessLateSuccess,WitnessLateFailure,WitnessSavingEditFlush`. Witness successor coverage is nonzero: late-success-B 213, late-error-B 108, saving-edited-flushed 18 (coverage event counts, not unique schedule count).

Identity coverage required: `StoreRow,LoadMatch,LoadMismatch,NoRecovery,RecoveryAccept,RecoveryMismatch,ReviewRecovery,Submit,BlockedSubmit`. Fixed novel/generated coverage: StoreRow 4050/4050, LoadMatch 252/288, LoadMismatch 3798/3798, NoRecovery 1350/1350, RecoveryAccept 180/180, RecoveryMismatch 2520/2520, ReviewRecovery 180/180, Submit 84/84, BlockedSubmit 3966/6498. The recovery mutant has nonzero StoreRow 4050/4051, LoadMatch 252/288, LoadMismatch 3798/3799 and RecoveryAccept 1/2; its trace reaches accepted invalid recovery with the load guard enabled. UI fixed coverage required: `Click,ReactCommit,IDBCommit,IDBError,BackUnmount,MountNewEditor,EditNewEditor,Release,SelectPrevious`. Mutant runs require each corresponding path action; expected-counterexample is a raw TLC 12 failure accepted only because the runner matched the specified invariant and complete trace.

Earlier exploratory attempts (including the pre-rewrite runtime/parse error and intermediate coverage failure) remain as separate timestamped files in `results/task5c`; they are not substituted for selected runs and are intentionally not deleted. The final selected run results above are fresh after the last model changes.

## Source traceability and limits

- `recordDraft.ts` defines `new` shared key and `edit:<orderId>` / `patch:<sessionId>` isolation; `loadDraft` target match in `useRecordDraft.ts` decides edit/patch payload acceptance. New drafts are intentionally not pinned to their prior session.
- The hook captures `{draft,key}` in a debounce effect; `flushDraft` writes that captured snapshot; cleanup calls flush. The model represents the render/effect boundary and does not claim synchronous current-ref flush on an unmount before effect capture. This remains a source characterization boundary, not a newly proven loss bug.
- `RecordEditor.tsx` does not block inputs/back while busy; successful same-mounted save calls `discardDraft`, clearing its own queue/storage. The model preserves that existing behavior. Runtime Task 5a fix guards post-await success/error/finally effects by mount/current owner, and the lifecycle model abstracts that with `CASClear`.
- The model does not prove localStorage durability/quota, React scheduling implementation, symbol token API correctness, repository transaction semantics, cross-tab locking, debounce timing, browser lifecycle delivery, line-level gift/amount arithmetic, all session/mode routes, liveness/eventual completion, or multi-editor repository idempotency. Bounded values and a single in-flight A request deliberately limit state growth.
- `UiSubmit` selector is not a complete app predicate; positive local undo semantics remain browser/source evidence, not this invariant.

## Matrix registration and integration

Register these stable matrix cases (require `-Coverage`, `-RequireActions`, all commands via `formal/tla/run.ps1`; do not turn off deadlock checking):

1. `DraftLifecycle / DraftLifecycle.cfg` — no expected violation; actions `MountA,BeginSubmit,EditDuringSaving,QueueA,FlushA,ClearDuringSaving,UnmountWhileSaving,MountB,EditB,QueueB,FlushB,SaveSuccessCurrent,SaveSuccessOld,SaveFailure,WitnessLateSuccess,WitnessLateFailure,WitnessSavingEditFlush`.
2. `DraftLifecycle / DraftLifecycle_buggy.cfg` — expect `LaterDraftPreserved`; actions `MountA,BeginSubmit,UnmountWhileSaving,MountB,EditB,QueueB,FlushB,SaveSuccessOld`.
3. `DraftLifecycleIdentity / DraftLifecycleIdentity.cfg` — no expected violation; constants `TargetGuard=TRUE, SafeRecovery=TRUE`; actions `StoreRow,LoadMatch,LoadMismatch,NoRecovery,RecoveryAccept,RecoveryMismatch,ReviewRecovery,Submit,BlockedSubmit`.
4. `DraftLifecycleIdentity / DraftLifecycleIdentity_buggy.cfg` — expect `LoadedIdentity`; constants `TargetGuard=FALSE, SafeRecovery=TRUE`; actions `StoreRow,LoadMatch,LoadMismatch`.
5. `UiSubmit / UiSubmit.cfg` — no expected violation; actions `Click,ReactCommit,IDBCommit,IDBError,BackUnmount,MountNewEditor,EditNewEditor,Release,SelectPrevious`.
6. `UiSubmit / UiSubmit_buggy.cfg` — expect `OneWritePerIntent`; actions `Click,IDBCommit`.
7. `UiSubmit / UiSubmit_foreign.cfg` — expect `LocalTarget`; actions `SelectPrevious`.
8. `UiSubmit / UiSubmit_lateclear.cfg` — expect `NewEditorPreserved`; actions `BackUnmount,MountNewEditor,EditNewEditor,Release`.
9. `DraftLifecycleIdentity / DraftLifecycleIdentity_recovery_buggy.cfg` — expect `RecoveryIdentity`; constants `TargetGuard=TRUE, SafeRecovery=FALSE`; actions `StoreRow,LoadMatch,LoadMismatch,RecoveryAccept`.

Lead performs matrix integration and path-specific commit. No commit was made here.
