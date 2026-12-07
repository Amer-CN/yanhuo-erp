# Parent Task 3 / Task 4 integration notes

Read `task-3-brief.md` first; this note supplies source-verified corrections and safe boundaries. Primary evidence `.superpowers/formal/sync-candidate-triage.md` and full `.superpowers/formal/traceability.md` must be read as hypotheses, not proved defects.

## Serial sub-gates
- 3a: transport/outbox ACK + pull/replay/cursor + pre-clear queue-suppression ordering. File ownership sync.ts/outbox.ts and relevant existing tests; models OutboxPushAck/PullReplay. Do not edit parent/line adoption logic in this sub-gate.
- 3b: pending parent/child coherence, conflict adoption and remote-undo aggregate invariants; precise cases G7/G8/G9/G19 and original repo/G24; models a small ParentLine/Conflict (or PullReplay composition extension). Do not alter 3a verified transport semantics casually.
- 4: actual lease/protocol/baseline/recovery/reconnect, including remaining clear provenance. Shared sync.ts => no parallel implementation agents.

## Known policy vs defects
- Atomic business+outbox/revision-safe ACK are source contracts; at-least-once POST re-send after lost ACK is NOT itself a bug. Both raw version and current queue revision must be modeled. Pause cannot undo an HTTP request already accepted by server; local stale ACK must be fenced.
- Pending overflow currently rolls back page at >10000 to avoid silent loss. A retry failing with actionable diagnostic is not authorization to discard rows or advance cursor unsafely. Don't make livelock disappear by weakening fail-closed data-integrity guard.
- Daily replay intentionally avoids duplicate conflict history; don't assert replay must create conflicts unless a data-consistency property proves a real gap.
- Unknown enums retain compatibility except origin; settings identity keys remain local. Missing legacy timestamps/default line fields are already handled by validated inbound parser; avoid duplicate fixes.
- Best-effort closed summary compensation/no durable retry is an explicitly accepted policy; never force batch transaction rollback after a committed row/outbox.

## 3a reproduction priorities
1. G4 marker/drop ordering: resolvePullStart currently publishes cleared-mark/reset cursor before dropOutboxQueuedBefore commits. Inject actual drop transaction/bulkDelete failure or storage throw; retry sync and prove no preclear row is POSTed, later/same-ms local edits remain. Smallest safe ordering/progress approach, no SQL/protocol change, no live server.
2. G5 narrowed: same-call dailyReplay after newly detected clear is impossible because from=0 replayAll returns. A capped clear replay followed by another round may lose provenance; reproduce exact cap/continuation schedule before fixing. Don't globally suppress all genuine remote deletions.
3. G12: localStorage cursor pair tear is mitigated by overlap id reset; account for full pull logic before claiming permanent skip. New candidate S42: requestCursor advances from *persisted watermark cursor*, so when first overlap-window page tail is older than start, nextCursor returns start, potentially jumping unexamined overlap rows. Need actual >page-size overlap fixture and same-day replay already marked complete; check request sequencing vs persisted cursor independently.
4. G11 pending skip and daily replay: existing tests prove pending protection/backlog handoff. Define convergence/diagnostic obligations rather than assume skipped means lost. Liveness needs fair repeated sync and finite network failures; no fairness = no eventual-delivery theorem.

## 3b safety principles (lead call, not invented remote content)
- An order's lineIds/total and actual children form an aggregate. Never fabricate missing remote children from a header snapshot alone.
- If adopting a remote conflict would create an incoherent order aggregate and exact child data is unavailable, safest minimal behavior is to refuse adoption with actionable error and preserve original order/children/conflict. Valid header-only-compatible adoption can continue if completeness/total is verified. Full protocol/conflict schema redesign is not automatically authorized.
- Pending local order upsert is not the same as absent parent. Evaluate line manifest membership and time/version per actual row. Don't graft foreign lines into a locally queued parent version; don't delete remote data just because it conflicts. Preserve staged evidence or diagnose where safe convergence can't be automatic.
- Runtime fake-fetch/Dexie RED must precede any code fix. Model each actual transaction as one action, not split at every await.

## Task4 corrections to carry forward
- Recovery marker get/cleanup/delete is one rw syncMeta transaction, serialized with replacement marker writes. No interleaving A-get/B-put/A-delete inside that transaction.
- clearCloudAndLocal binding + finishClearOperation + completion marker deletion shares one ambient rw syncMeta txn; SyncProtocolClient.transaction joins it. Don't manufacture a committed midpoint.
- remoteOrderUndo primary key orderId, capturedAt only index: one row per order ID, not multi-version table.
- Confirmed reconnect baseline stale generation is a strong source-only hypothesis; preserve queued work and require explicit re-confirmation if safely invalidating stale capability. Do not silently resume against a different scope/epoch.

## Tools / evidence
TLC Java `E:\tools\jdk-21\bin\java.exe`; JAR `E:\tools\tla\tla2tools.jar`, version 2.19, SHA256 in ledger. Use -Java/-TlaJar explicit; no host paths in runtime code. Source fixes run focused RED/GREEN + full pnpm test/build; model configs all finite and required actions counted. Generated evidence unique per task; no blanket git add/delete. No production network, SQL, schema/dependency change, push/deploy.
