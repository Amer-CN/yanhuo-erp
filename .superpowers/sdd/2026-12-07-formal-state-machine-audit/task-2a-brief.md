# Task 2a: 业务事务守卫、并发场次与批次删除

Read `task-2-brief.md` first for the original parent task; this file narrows the first independently reviewable sub-gate. Task2b owns numerical/import-policy triage and InventoryFifo. Do not mark the entire parent Task2 complete from this subtask.

## Context and scope
- Product source baseline is c90348b; Task1 formal proposals are not yet source fixes. Formal Task1 runner must be review-approved before dispatching this subtask.
- Read `task-2-integration-notes.md` for source-verified survey corrections and model refinement constraints.
- Source write scope: `src/db/repo.ts` only. Test scope: `tests/repo.test.ts`, or new `tests/repo-concurrency.test.ts` if focused separation improves clarity; existing `tests/session.test.ts` if needed. Model scope: new `formal/tla/SessionCreate.tla`/configs and new finite two-actor patch/session concurrency model, minimal SessionClose/BatchDelete model mapping comments/configs if needed. Never edit runner or Task1 evidence; generate new evidence separately.
- No UI, merge policy, sync/protocol/schema, dependencies, production SQL/ledger, push/deploy.

## Required work
1. Reproduce in real fake-indexeddb repository tests these suspected schedules before implementation: concurrent `ensureOpenSession`/first `saveRecord` calls may create >1 open session for one device; `closeSession` reads ledger then a competing sale/patch commits before close write; `saveRecord/updateRecord/deleteRecord` check open status then competing close happens; concurrent patch reads can overwrite count/summary; `deleteBatch` checks unused then a sale consumes it before deletion.
2. Do not treat every schedule as a bug by assertion. Expected outcomes are *serializable*: a sale that linearizes before close must be included in closed summary; one after close must reject ordinary-save and preserve ledger/outbox. Concurrent first saves share the one open session. Concurrent patches both persist and their closed summary/counter must reflect both operations. Delete succeeds before a competing sale OR rejects if consumption linearizes first; must not delete an already-consumed batch.
3. For each confirmed RED, move the state guard/read/derived summary and business/outbox write into a single correctly scoped Dexie transaction, preserving maintenance `assertWritable` and outbox rollback. Include all consulted stores in scope. No network/lazy import/delay inside IDB transactions; signal syncWanted only after outer commit. Preserve all public function signatures unless strictly necessary (then notify lead and report).
4. Include real rollback assertions if outbox enqueue fails during new transaction paths, and retain legacy append-only import, opening time gate, ordinary purchase flooring, current zero-cost opening, and existing best-effort *secondary* summary semantics. Do not perform unrelated restructuring.
5. For models, represent two independent actors/read snapshots where a lost-update property is claimed; one global patch phase with subseteq of two equally stale assignments cannot establish no-lost-update. Finite actor/order/patch IDs, a meaningful committed-order/counter invariant, core action success coverage, state counts, documented linearization mapping. Existing fixed atomic model may be cited as proposal only until implementation/refinement established.
6. Triaging original repo/G1-G24 can be partial in this sub-gate, but every reviewed item gets evidence and remaining ones routed to Task2b/5. No blanket claim all repository bugs repaired.

## Verification and report
- Focused real RED first, precise reason and command; then GREEN. Prefer deterministic IDB ordering/barriers only where they do not artificially split a fixed atomic transaction. No arbitrary sleeps/flaky retry loops or replacement of real persistence with mock success.
- Focused: `pnpm exec vitest run tests/repo.test.ts tests/repo-concurrency.test.ts tests/session.test.ts tests/calc.test.ts` (omit repo-concurrency only if not created). All prior expected error assertions must remain.
- Run all affected models via formal/tla/run.ps1 with required executed actions; expected-buggy violations remain separately recorded, fixed core configs exhaustive.
- Full `pnpm test` and `pnpm build` once before commit. Commit explicit allowed files only. Write `.superpowers/sdd/2026-12-07-formal-state-machine-audit/task-2a-report.md` with RED/GREEN, models/domain/state counts, code refinement, files/commit, residuals. Return only status, commit, tests, concerns, report path. Do not spawn agents.
