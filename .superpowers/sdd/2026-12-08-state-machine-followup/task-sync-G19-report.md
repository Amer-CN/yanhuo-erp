# sync/G19 — later-page stale remote-order undo capability

Baseline `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`; current implementation HEAD at investigation `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`.

## Minimal alleged failure and data flow

Allegation: a user sees a previously advertised remote-order “撤销” capability; a later pull page replaces the order, but an old notification/capability can restore the earlier snapshot over the latest order.

Actual flow:

- Inbound `applyRemoteBatch` captures the prior local order/lines and freezes `remoteOrderVersionKey`; later-page changes for one order are accumulated across pull pages. `finalizeRemoteOrderUndo` updates/keys snapshot after the order's effective current lines are complete.
- `useSync.reportImpact` retains prior `RemoteChange` items/toast while later sync occurs. A later page may update the persisted `remoteOrderUndo` row; the UI closure can still contain the old `undoVersionKey` and present “撤销”.
- `restoreLocalSnapshot` uses one RW transaction over orders/lines/outbox/undo/syncMeta; it requires the exact saved `remoteVersionKey`, and compares current order+all lines to the stored `afterFingerprint` before restoring. Failure writes no business data and queues nothing. This is fail-closed at click time, though the stale toast label is not proactively downgraded.

Evidence references: `src/db/sync.ts` capture/finalize at lines 1128–1226; page aggregation at 2410–2485; restore transaction at 1391–1446; `src/db/remoteOrderUndo.ts`; `src/ui/useSync.ts` reportImpact/undo handler at 217–272; prior Task3b review and `tests/remote-order-undo.test.ts`.

## Reproductions

### Real fake-indexeddb current source

A new Vitest characterization in `tests/remote-order-undo.test.ts`:

1. Seed complete local order+line; receive a later remote order version and corresponding new line, obtaining `stale` `RemoteChange` with `canUndo:true`.
2. Receive a still later remote order+line version, creating a new `undoVersionKey`, updating local total/lines.
3. Invoke the old `restoreLocalSnapshot(stale)`.
4. Assert rejection and exact unchanged latest order, line list and outbox.

Raw combined focused attempts: `.superpowers/sdd/2026-12-08-state-machine-followup/task-sync-G19-G33-characterization.log` first had a G33 expected-message assertion mismatch; G19 characterization itself passed. A clean G19-only authoritative run is still required before final report integration. It is expected to pass current behavior; no source RED.

### Native React hook + real AppShell ToastHost boundary

`g19-stale-toast-probe.py` launches an isolated, nonpersistent Chromium context, uses a strict loopback Vite fixture origin, blocks nonfixture requests, sets `yh-sync-disabled=1`, imports actual `useSync`, `useToast`, `ToastHost`, and actual Dexie. Its only HTTP endpoint is a stateful in-memory PostgREST-shaped fixture. It first creates a visible toast with “撤销”, then syncs a later order-line version, verifies the old Toast remains visible, clicks it, and observes the real hook's failure receipt.

Final raw `task-sync-G19-stale-toast-probe-final.log`, exit0:

- stale toast still visible and still labelled `撤销`;
- latest stored `remoteOrderUndo.canUndo` snapshot is old; actual restore is rejected by the current order/line fingerprint;
- visible toast is `撤销失败：订单在收到远端改动后又被再次修改，已拒绝撤销`;
- latest order stays totalFen=200, latest line amountFen=300, outbox remains 0.

This is a real UX stale-label schedule but no dangerous write. The probe originally failed during harness cleanup after logging the expected behavior (global getter clobber); the final revision uses a task-global unmount handle and exits0. Earlier probe logs are retained but superseded.

## Disposition

The alleged **unsafe restore/overwrite** is `source-refuted` for the tested later-page stale-capability path: version lookup plus transaction-local fingerprint reject it and preserve the latest ledger/outbox. The stale action is still displayed as “撤销” until click; clicking gives explicit failure rather than success. The user explicitly chose to retain this old Toast/action and let click report refusal; proactive invalidation was not selected. This is distinct from G6's rule that invalidates stale cloud adoption while retaining history.

No G19 source fix, review or commit is claimed; the tested stale click remains guarded and truthful. The user selected this behavior rather than a proactive visual invalidation. Future changes would require a new product request. The existing 20-complete-snapshot cap, multiple pages, deleted/incomplete line schedules, native real service and physical mobile behavior remain bounded/unverified.
