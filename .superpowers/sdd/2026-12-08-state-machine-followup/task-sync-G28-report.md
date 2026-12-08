# sync/G28 — shared localStorage warning blob under real multi-tab leases

BASE / investigated HEAD: `9e1b5b22b1878cdbe1f592945880ab023b7ae20a` on `state-machine-followup`; audit baseline `a2a38c4`. No production source, unified classification, traceability, protocol, SQL or cloud data was changed.

**Disposition: accepted-policy by explicit user choice.** The simple “two tabs concurrently read-modify-write the warning blob” hypothesis is rejected for active runs by the shared IndexedDB lease. A separate real native Chromium two-tab schedule reproduces stale post-lease diagnostic deletion: an expired old run can clear a newer waiting warning during the localStorage writer sequence after its latest DB read, then fail its final lease assertion. This only affects best-effort console diagnostics; business rows and `remotePendingLines` remain intact. The user explicitly accepted transient warning loss/recomputation; no source fix or durable diagnostic protocol was authorized.

## Source → callers → tests

- [sync.ts](../../../src/db/sync.ts#L368) has four direct localStorage warning helpers: `warnDegraded`, `appendWarn`, `replaceWarnByPrefix`, and `clearWarnByPrefix`. Their callers cover column fallback, inbound validation, pending-cap/clear diagnostics, replay/skip reporting, and final `syncNow` counts. The append/replace/clear helpers read `yh-sync-warn`, transform lines and set/remove the entire blob; `warnDegraded` deliberately replaces it with one text.
- `syncNow` enters [runSyncExclusive](../../../src/db/sync.ts#L2893) and all normal pull/warn work executes under the persistent IDB control lease. [SyncCoordinator.acquire/matches](../../../src/db/syncControl.ts#L103) serializes active tabs and fences owner/fence/generation/expiry. [rest](../../../src/db/sync.ts#L525) checks the lease both before fetch and after response.
- The warning writes are synchronous inside `writeRunMarkers` only for some paths; `warnSkippedRows`, waiting/incomplete counts and `warnInvalidRemote` run after their respective transaction/pull stages. They are not an atomic IDB+localStorage record.
- The source inventory [SM-6](../../formal/state-machines-sync.md#L372) and classification [sync/G28](../../formal/final-candidate-classification.md#L80) correctly describe the blob as diagnostic, not ledger authority. [the documented warning key](../../../docs/03-云同步设置.md#L206) says it is not shown in the UI and is console-only; the older inline comment at [sync.ts#L379](../../../src/db/sync.ts#L377) saying the Settings page displays it is stale documentation, but this task does not alter it.
- [Existing inbound tests](../../../tests/sync-inbound.test.ts#L631) cover warning content, not cross-tab scheduling. The new test file is [sync-diagnostics-audit.test.ts](../../../tests/sync-diagnostics-audit.test.ts), while the native two-tab harness is [task-sync-G28-native.py](task-sync-G28-native.py). No real App is mounted; the harness imports the actual DB/sync modules from the loopback Vite fixture.

## Minimal counterexamples and boundaries

### Hypothesis A — active concurrent writers lose diagnostics

Falsifier: two real tabs sharing origin/IDB and localStorage each run `syncNow`; if one is active, the other must either wait/busy and no warning disappears.

Native case 1 uses two JS realms in one fresh nonpersistent Chromium context, shared native `yanhuo-erp` IDB and storage. Both pages use the actual `SyncCoordinator`, with `yh-sync-disabled=1`, loopback fake fetch only, and `context.route` aborting all non-loopback requests. A holds a fake HTTP GET while its lease is active. B’s actual `syncNow` returns `SYNC_BUSY` before making any request (`requests:0`). A writes `product:bad-A`, B later writes `product:bad-B`; the resulting warning contains both lines. This falsifies a blanket claim that the lease allows active RMW loss.

### Hypothesis B — an expired delayed response writes after takeover

Native case 2 disables the harness heartbeat, advances both realms’ fixture clock past the 30-second lease, lets B take over and complete its own invalid-row warning, then releases A’s delayed HTTP response. A’s real post-fetch `assertLease` returns `SYNC_LEASE_LOST`; A does not append `product:bad-A`, and B’s warning remains. This confirms lease fencing at the external I/O boundary.

### Hypothesis C — stale final diagnostics can erase a newer warning

Native case 3 intercepts A’s real `orders.toArray()` in `countIncompleteManifestOrders` after A has applied its empty page, then holds that actual continuation. Both tabs advance fixture time past expiry; B takes over, stages a real orphan line from a fake remote page, and writes `明细等待主单同步`. A resumes its old counts (`deferredLines=0`, `incompleteOrders=0`), executes the real `clearWarnByPrefix('明细等待主单同步')` before the final marker guard, then fails `SYNC_LEASE_LOST`. The saved warning no longer contains B’s waiting warning, while `remotePendingLines` remains equal to B’s state and nonempty. A subsequent successful B sync recomputes and restores the waiting warning.

This is a real stale writer after lease takeover, not a hand-made `localStorage` stale write. It does not lose ledger rows, pending evidence, or the business operation. It changes transient diagnostic visibility until the next sync. The warning is not rendered by current Settings UI, so user-visible impact is limited to console/dev support tooling unless another reader is introduced.

## Raw evidence and verification

- [Native characterization](task-sync-G28-final-native.log#L1) exit0; [structured raw](task-sync-G28-final-native-raw.json) records all three cases, same shared DB/storage scope, request blocking and control/pending states.
- [Conditional policy RED](task-sync-G28-preserve-warning-red.log#L9) asserts that the newer waiting warning must remain after the stale run; actual warning is empty and process exits1. [Raw RED JSON](task-sync-G28-preserve-warning-red-raw.json) preserves the exact post-stale state. This is not presented as a source-fix RED because durability/scope of diagnostics is not an approved product invariant.
- [Focused combined gate](task-sync-G6-G28-G32-focused-final.log#L183) passes **5 files /144 tests**, exit0. [Typecheck](task-sync-G6-G28-G32-typecheck.log) exits0. No full suite/build/TLC/real HTTP/SQL/device acceptance is claimed here.
- External access was blocked by Playwright route and fetch host checks. The only fake server host was `127.0.0.1:54321`; the browser fixture was the lead-managed loopback Vite URL `http://127.0.0.1:5181`.

## Policy and boundary

The user selected **transient best-effort diagnostics**, accepting that a stale run can temporarily clear a newer console warning; a later sync recomputes it. No source fix, durable history, or atomic IDB+localStorage diagnostic protocol was authorized. The clock advance, disabled heartbeat and exact continuation hold deliberately exercise a possible suspension/takeover seam; this is not evidence that a physical phone naturally reaches it at any measured rate. This remains a user-accepted diagnostic freshness policy, not proof that the race cannot occur.
