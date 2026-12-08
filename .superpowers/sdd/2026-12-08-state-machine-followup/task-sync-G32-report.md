# sync/G32 — reconnect preserves device-wide knownIds and warning history

BASE / investigated HEAD: `9e1b5b22b1878cdbe1f592945880ab023b7ae20a` on `state-machine-followup`; audit baseline `a2a38c4`. This scoped investigation changes no production source, unique classification, traceability, protocol, cloud data or SQL. The only audit-baseline production delta is the separately approved G27 fix.

**Disposition: accepted-policy by explicit user choice.** Cross-scope retention is confirmed by public-source fixtures. A later row first appearing in scope B can be mislabeled as a restoration if the same `(kind,id)` was previously seen and deleted in scope A. The user chose device-wide recent seen-ID history and accepts this rare cross-ledger attribution. The actual row is correctly stored; no cloud write or data loss is demonstrated. No source change was made; the conditional scope-policy RED remains a policy observation, not a source-fix RED.

## Source → UI → historical constraints

- [confirmReconnect](../../../src/db/syncReconnect.ts#L322) clears conflict/pending/undo state, clears only matching-scope scan/replay rows, deletes the recovery marker, writes config, then removes nine cursor/status suffixes. Its [localStorage cleanup list](../../../src/db/syncReconnect.ts#L363) omits `known-ids` and `warn`.
- [completeRecoveryCleanup](../../../src/db/dataRecovery.ts#L42) has a different, explicit [11-key cleanup list](../../../src/db/dataRecovery.ts#L22), including both `yh-sync-known-ids` and `yh-sync-warn`, then keeps sync disabled and removes the marker. This difference is real, but a blanket claim that recovery's list must be copied to reconnect would erase an unapproved history policy.
- [load/saveKnownIds](../../../src/db/sync.ts#L1231) stores one unscoped set of `kind:id`, capped4000. Its purpose is identifying a previously seen hard-deleted row that returns; it is a recent-seen list, not a durable audit log. [collectTakeRemote](../../../src/db/sync.ts#L1342) uses membership plus absence of a local row to produce `impact.restored`; [newOrders counting](../../../src/db/sync.ts#L2067) also uses membership, so the new record is not counted in `pulledOrders`.
- [useSync.reportImpact](../../../src/ui/useSync.ts#L241) passes the impact into toast and top badge. For a single restored entry, [changeMessage](../../../src/ui/useSync.ts#L73) states “另一台手机撤销了删除，把数据带回来了”. Thus the false scope attribution has an actual UI caller; the fixture tests the public API output and source-to-view mapping, not a mounted DOM screenshot.
- Warnings have no current production UI reader. The [documented key](../../../docs/03-云同步设置.md#L206) is console-only; do not claim a stale warning appears as a Settings badge. Persistent old warning content is observable in console and support diagnostics, separately from knownIds’ real notification effect.
- The [unique classification](../../formal/final-candidate-classification.md#L84), [reconnect inventory](../../formal/state-machines-sync.md#L537), [traceability](../../formal/traceability.md#L29), Task4d [final review](../2026-12-07-formal-state-machine-audit/task-4d-final-review.md) and [reconnect tests](../../../tests/sync-reconnect.test.ts#L102) establish scan/choice/lease safety, not a history-reset rule.
- Inspected history: `62179d4` introduced the device recent-id collection and change notification semantics; `533c000` introduced the recovery fencing/cleanup family. Current reconnect clear lists survived Task4d `b7145d2` and later approvals. No historical explicit approval requires these histories to be scoped or reset at every same-scope reconnect.

## Minimal observable counterexample and falsifiers

Hypothesis: old-scope history survives a confirmed scope change, causing a later first-in-scope-B row to be labeled a restoration. Falsifiers: reconnect resets/namespaces history; the collector checks the active scope; or an already-adopted B row is the only reachable case and therefore no absent-local restoration occurs.

The [three public fixtures](../../../tests/sync-diagnostics-audit.test.ts#L135) use the actual sync/reconnect/recovery APIs over fake-indexeddb and a strict non-forwarding loopback fake fetch. Default `yh-sync-disabled=1` is set before any source operation. The successful reconnect intentionally removes that disabled key as production does; all subsequent fetches remain fake and cannot reach an external host.

1. Scope A syncs an empty legacy order `shared-id` (valid API shape), then receives a real A tombstone so the local row is absent but the history contains `order:shared-id`. A then receives an invalid product row to generate an actual warning.
2. `prepareReconnect`/`confirmReconnect` selects scope B while both local union and B cloud snapshot are empty. This is a real successful scope rebind, not a forged localStorage scope switch. History and the A warning remain.
3. B later receives `order:shared-id` for the first time. Source correctly stores it but reports one `restored` entry and `pulledOrders=0`; the unscoped history from A is the trigger.
4. Control: if the row already exists in B’s preview and is adopted by confirmation, the subsequent normal sync sees an existing equal local record and does not mislabel it as restored. Therefore “any reconnect immediately produces a false badge” is refuted.
5. Recovery control: actual `restoreLocalBackup` creates its safety snapshot, replaces with lawful empty data, completes cleanup, clears both keys and keeps `yh-sync-disabled=1`. This uses the production recovery path, not a manually injected marker.

The repeated ID is intentional legal identity overlap between scopes (e.g. a copied/imported backup), not a claim that freshly generated UUIDs collide. The fixture does not invent cross-ledger row content in a single response: each phase runs a selected scope and real confirmed union. There is no absent row after B's successful apply, no outbox corruption, and no true remote restore in B.

## Actual results

- [Stateful characterization GREEN](task-sync-G6-G32-stateful-green.log#L7) records selected `ledger-b`, retained `order:shared-id`/A warning, `pulledOrders:0`, one restored entry, and `localRowPresent:true`.
- Conditional invariant “seen ids belong to the selected ledger scope” fails on unchanged production source: [RED](task-sync-G32-scoped-notification-policy-red.log#L15), expected empty restored list, received one `order:shared-id`, exit1. [The insertion patch](task-sync-G32-scoped-notification-policy-red.patch) reintroduces the exact additional assertion against the final characterization. Filtered other tests in the `-t` RED are explicitly skipped by the filter, not external acceptance.
- [Final focused verification](task-sync-G6-G28-G32-focused-final.log#L183): **5 files /144 tests passed**, exit0, including all four new cases and existing inbound/reconnect/control/recovery tests. [Typecheck](task-sync-G6-G28-G32-typecheck.log): exit0.
- No source fix occurred. The conditional RED and characterization GREEN differ in asserted policy; this is not a claimed RED→production repair→GREEN cycle. No new model, full suite/build or real HTTP/SQL/native crash/two-phone proof is claimed by this subagent.

## User policy ruling and boundary

The user selected **device-wide recent history**: retain current unscoped seen-id behavior across ledger changes and accept possible restoration misattribution for copied/reused IDs. Recovery restore continues to clear both histories as its separate documented behavior. No source fix was made; the conditional RED and characterization GREEN assert different product policies, not a source-fix RED→GREEN. Unknown Session.status whole-backup refusal and lawful v1 omissions were not changed.
