# sync/G6 — retained conflict snapshots after convergence

> Historical investigation before the user ruling. Its pending/unverified wording describes that stage only; [G6 approved fix report](task-sync-G6-fix-report.md), scoped final review and commit `fb54772` supply the current state. Current policy: retain history, dynamically disable stale cloud-adoption actions, and recheck the local baseline inside the transaction.

BASE / investigated HEAD: `9e1b5b22b1878cdbe1f592945880ab023b7ae20a` on `state-machine-followup`; audit baseline `a2a38c4`. The only production delta from the audit baseline is the separately reviewed G27 repair. This investigation changes no production source, unified classification, traceability, protocol, SQL or cloud data. The shared task is task-2, claimed at revision1 → revision2.

**Disposition for lead review:** the retained snapshot and actionable old-cloud behavior are locally reproduced, rather than merely inferred. Whether this is a defect or intentional historical choice remains a product ruling. Keep the unique classification's `unverified-candidate` until that ruling; do not mark confirmed-fixed or treat the characterization's GREEN as a repair. A conditional policy RED is retained below.

## Source → callers → existing evidence

- The [unique classification](../../formal/final-candidate-classification.md#L58), [sync inventory](../../formal/state-machines-sync.md#L621) and [traceability](../../formal/traceability.md#L46) call this historical-retention vs pending-work semantics, not a proven ledger defect. Handoff was read at its actual original-worktree absolute path, `F:\AIXM\烟花爆竹\.agents\worktrees\opening-stock-carryover\docs\superpowers\reports\2026-12-08-formal-state-machine-audit-handoff.md`; the follow-up checkout does not contain that untracked handoff.
- [resolveRemote](../../../src/db/syncResolve.ts#L73) records an order conflict for different content with equal positive business time. [planRemoteChanges](../../../src/db/sync.ts#L1624) retains local, stores both snapshots, and schedules local repush. [saveConflicts](../../../src/db/sync.ts#L1894) dedupes by `(kind,recordId)` but has no convergence cleanup transition.
- [loadConflicts](../../../src/db/sync.ts#L2775) formats the stored JSON snapshots. [adoptRemoteConflict](../../../src/db/sync.ts#L2803) rechecks that the conflict row itself is unchanged, validates aggregate compatibility, then writes that retained remote snapshot and deletes the conflict atomically. It does not fetch current cloud data, compare the current order to the saved local version, or enqueue the adopted version. Its comment calls the saved snapshot the current cloud version, but the runtime counterexample below separates them.
- Settings' actual [pending count](../../../src/ui/pages/SettingsPage.tsx#L508) is `db.conflicts.count()`, rendering “待核对 N 条”; [the row UI](../../../src/ui/pages/SettingsPage.tsx#L553) labels the stored values “本地 / 云端”, and [takeRemoteVersion](../../../src/ui/pages/SettingsPage.tsx#L432) calls this exact public adoption API and reports success.
- Existing [inbound conflict tests](../../../tests/sync-inbound.test.ts#L171) prove retained local value, repush and dedup; they did not exercise convergence followed by adoption. Task3b's [report](../2026-12-07-formal-state-machine-audit/task-3b-report.md#L9) and [final review](../2026-12-07-formal-state-machine-audit/task-3b-final-review.md#L17) protect aggregate compatibility, which this fixture honors.
- Inspected historical commits: `abc42ce` introduced dedup/load/adopt, including the explicit stored-snapshot/no-extra-push design; `c430536/c347825` added order/child validation. No historical source or approval supplies a convergence-cleanup policy.

## Minimal observable counterexample and falsification condition

Hypothesis: after the same record converges, the conflict card remains and “用云端” may write a historical cloud snapshot over a newer local/cloud value. Falsified if convergence deletes/invalidates the card, or adoption refreshes/refuses stale evidence before writing.

The final [public API fixture](../../../tests/sync-diagnostics-audit.test.ts#L90) uses one coherent legacy order, one matching 1000-fen line, equal-time payment-method conflict, the actual sync source and fake-indexeddb. Every fetch is a strict fake for `http://127.0.0.1:54321`; no request is forwarded. Default `yh-sync-disabled=1` is set, and sync is invoked only with the explicit fake config. Successful fake POSTs really replace the fake cloud rows, so convergence is stateful.

1. Local order is cash/1000 fen, business10:00. Fake cloud has WeChat/1000 fen at the same business time. Actual sync stores one conflict and queues the local winner.
2. Next sync POST is accepted into the stateful fake cloud; local and fake cloud are cash, while the old WeChat conflict remains byte-for-byte.
3. A peer's later alipay/1000-fen version at business11:00 is pulled; local and fake cloud converge to alipay. The same conflict row and the WeChat summary remain.
4. Actual adoption performs no fetch and writes old WeChat/business10:00, deletes the conflict, leaves outbox empty. The next ordinary sync pulls alipay/business11:00 again.

This is an observable stale pending card and a real transient payment-channel rollback, not corruption merely because history is retained. This example does not invent missing children or exploit the rejected G7 aggregate path. An early amount-changing exploratory fixture was safely refused by the existing aggregate guard; it is not evidence of a defect. The unrelated exploratory [focused log](task-sync-G6-focused.log) also contains a stale expected display amount and is superseded by the stateful final evidence.

## Actual results

- Final behavior characterization: [stateful GREEN](task-sync-G6-G32-stateful-green.log#L4) records retained count1, displayed “微信”, adopted `wechat` at10:00, actual latest fake-cloud `alipay`, outbox0. The final combined [focused gate](task-sync-G6-G28-G32-focused-final.log#L183) runs all four new cases plus inbound/reconnect/control/recovery: **5 files /144 tests passed**, exit0; no filtered tests in that gate.
- Conditional requirement “用云端 must not apply an older cloud snapshot” was asserted against the same unchanged production source: [actual RED](task-sync-G6-current-cloud-policy-red.log#L15), expected `alipay`, received `wechat`, exit1. [The insertion patch](task-sync-G6-current-cloud-policy-red.patch) reproduces that exact additional policy assertion. Filtered other cases are reported as skipped by the `-t` run, not unimplemented/external acceptance.
- The final checked-in characterization expects actual historical behavior and is GREEN; the RED→GREEN here is **a change of asserted policy vs characterization**, with no source fix. It is not TDD repair evidence.
- [Typecheck](task-sync-G6-G28-G32-typecheck.log) exit0. No full build, full suite or TLC acceptance is claimed by this scoped investigator; root performs integration. No new model was created: the conflict lifecycle remains outside a complete TLC refinement.

## Minimum product choice for lead to collect

1. **Historical review evidence:** retain this card after convergence and explicitly treat the action as applying the stored historical snapshot. Current behavior is compatible with that choice; wording/current-value disclosure would need its own approved scope if desired.
2. **Pending conflict work:** once a later coherent version has resolved/superseded the conflict, retire/invalidate it, or require fresh review before “用云端”. Under this choice, the retained conditional RED is the starting acceptance test; implementation and scoped review remain separate work.

The minimum ruling is historical evidence versus actionable pending work. This subagent does not ask the user directly or choose either policy. Financial total/stock remain coherent in the reproduced path; arbitrary remote edits, crashes, multiple devices and real PostgREST behavior are outside this result.
