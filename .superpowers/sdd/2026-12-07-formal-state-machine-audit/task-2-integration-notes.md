# Task 2 integration notes (controller prep, read after task-2-brief)

## Model-to-implementation honesty
The Task1 fixed atomic models are proposed abstract actions, not a proof of current source. Source is still c90348b product code. Both read/check-before-write windows need real RED harness proof and actual atomic commit logic before marking fixed.

- SessionClose's closeRead/addOrder/closeCommit race is one trace only. Task2 must additionally consider stale `saveRecord/updateRecord/deleteRecord` status checks, concurrent first-order `ensureOpenSession`, and concurrent `addPatchedRecord/undoPatchedRecord` read-modify-write. A single global phase only allowing one patch operation cannot prove a two-actor lost-update invariant. Add a dedicated finite two-actor model or extend the session model for concurrent patch/base snapshots if the real test proves the issue. `summaryPatches subseteq patches` alone is not a no-lost-update property when both variables are assigned together from the same stale snapshot.
- BatchDelete needs sale/check/delete source linearization to correspond to atomic abstract DeleteAtomic. Include orders and lines in the read/write transaction scope; no network or new async I/O in Dexie transactions. Guard and delete must not use a stale ledger outside the transaction.
- Existing writeWithOutbox handles business+outbox atomicity, NOT freshness of any pre-read input. Refactoring mutators must re-read relevant business state within the same transaction used for commit, retain maintenance guards and queue rollback semantics, and not dispatch sync before the outer transaction commits.
- No global summary freshness invariant should silently contradict approved best-effort behavior. Write/cost change may commit with diagnostic failure for secondary summaries; encode dirty/repair obligation or classify accepted policy, never falsify proof by omitting the failure action.

## Source-verified corrections to inventories
- sync.ts:904–910 and 956–957 already enforce opening origin/zero cost/ISO parsing; business survey claim to contrary is stale. Do not reimplement or report it as a new hole.
- dataRecovery cleanup holds a single rw syncMeta transaction across reading marker, synchronous localStorage updates and marker deletion; replacement marker writes also require syncMeta. A purported new-marker deletion race cannot split these atomic blocks in the model. Task4 owns that classification.
- merge.ts explicitly documents append-only order/batch/line import. Ignoring incoming existing-order void state may be deliberate merge policy, not auto-change authorization. Verify product contract and tests before replacing append-only behavior.
- patchedCount may mean lifetime number of patches rather than current active patched-row count (ReportPage comment acknowledges voided rows can make these differ). Decide/report exact existing semantics instead of inventing count = active rows invariant.

## Local tools (verified by lead)
- Java: `E:\tools\jdk-21\bin\java.exe` (Temurin 21.0.12.1), TLC JAR: `E:\tools\tla\tla2tools.jar` (official v1.7.4 / TLC 2.19; SHA256 936A262061C914694DFD669A543BE24573C45D5AA0FF20A8B96B23D01E050E88). Pass `-Java` and `-TlaJar` to runner; Java is not on default PATH.
- Runner self-tests need TLA_JAVA/TLA_JAR and JDK bin on PATH for javac/jar fixture compilation.
- node/pnpm: prepend `C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin` to Path; invoke `node.exe` there with `C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs` then args.

## Verification
All confirmed source changes require real RED/GREEN tests (not only model reruns or mocked persistence). Existing test harness uses fake IndexedDB, Vitest fixtures, transaction hook failure checks. Avoid flaky repetition/wall-clock sleeps. No remote ledger, SQL, schema/dependency changes, push/deploy. Code baseline has 398 full passing tests, not evidence new races are absent.
