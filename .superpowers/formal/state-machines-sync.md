# Sync / distributed subsystem — implicit state machines

Read-only survey of worktree `opening-stock-carryover` (`F:\AIXM\烟花爆竹\.agents\worktrees\opening-stock-carryover`).
No source or test file was modified. Every claim below is anchored to `file:line` in this worktree.

Scope read in full: `src/db/sync.ts` (2800 lines, not 2600), `syncControl.ts`, `syncProtocol.ts`,
`syncResolve.ts`, `syncReconcile.ts`, `syncReconnect.ts`, `syncTypes.ts`, `syncDefaults.ts`,
`outbox.ts`, `dataRecovery.ts`, `merge.ts`, `backup.ts`, `remoteOrderUndo.ts`, `db.ts`,
`canonical.ts`, plus the sync-relevant parts of `repo.ts` (write guard), `seed.ts`, `useSync.ts`,
`SyncPanel.tsx`, `SettingsPage.tsx`.

## Conventions used below

- `SC` = `src/db/syncControl.ts`, `SY` = `src/db/sync.ts`, `SP` = `src/db/syncProtocol.ts`,
  `SR` = `src/db/syncReconnect.ts`, `SRC` = `src/db/syncReconcile.ts`, `DR` = `src/db/dataRecovery.ts`,
  `OB` = `src/db/outbox.ts`, `ROU` = `src/db/remoteOrderUndo.ts`, `DB` = `src/db/db.ts`.
- Guard expressions are quoted from the source, not paraphrased, when they matter.
- `tx:` column = the Dexie transaction the write commits in: `own` (its own `db.transaction`),
  `inline` (joins a caller's ambient transaction via the `Dexie.currentTransaction` trick in
  `SC:41-45` / `SP:255-259`), or `none` (localStorage / module memory — never atomic with IDB).
- Confidence on gaps: **[H]** read directly off the code, **[M]** combination of two reachable paths,
  **[L]** plausible but requires an unusual environment (cross-tab, clock, storage failure).
- Total mutation sites counted: **131** (per-machine counts in each `Σ` line; the metric is
  "one row = one code location that changes one state variable, with its trigger and guard").

## Persisted / volatile state inventory (TLA+ variables)

`syncMeta` is a single Dexie table (`DB:143`, `syncMeta: 'key'`) shared by **eight disjoint row
families**, each with its own writer and its own key space. This matters for the spec: Dexie
transactions over `syncMeta` are the only mutual-exclusion primitive in the system, and several
families are written inside the *same* transaction while others are not.

| Key | Row type | Owner machine | Written at |
|---|---|---|---|
| `state` | `SyncControlRow` | SM-1 | SC:85, 98, 120, 135, 143 |
| `sync-binding` | `{key,scope,clearEpoch}` | SM-2 | SY:480, SY:2770, SR:295 |
| `protocol:<scope>` | `SyncProtocolStateRow` | SM-2 | SP:278 (via SY:481, SR:320) |
| `clear:<scope>` | `SyncClearOperationRow` | SM-8 | SP:325, 354, 367, 398 |
| `recovery-pending` | `{generation,token}` | SM-9 | DR:110, delete DR:48 / SR:334 |
| `reconnect-recovery:<scope>` | preview receipt | SM-10 | SR:260, delete SR:333 |
| `reconnect-baseline:<scope>` | `Baseline` | SM-10 | SRC:97, SR:329, delete SRC:145 / SR:332 |
| `clear-local-complete:<scope>` | `{key,operationId}` | SM-8 | DR:112, delete SY:2772 |

localStorage keys (`SY:105-131`), none of which are transactional with IDB:

| Key | Machine | Semantics |
|---|---|---|
| `yh-sync-url` / `-anon` / `-ledger` | config | scope identity |
| `yh-sync-last-pull`, `-last-pull-id` | SM-4 | `(ts,id)` composite cursor |
| `yh-sync-cleared-at` | SM-7 | last applied remote clear value |
| `yh-sync-last-replay` | SM-5 | `localDate()` of last completed replay |
| `yh-sync-last-replay-cursor` | SM-5 | `{ts,id}` resume point; presence also means "initial sync incomplete" (`SY:2700`) |
| `yh-sync-parent-lookup-after` | SM-5 (rotor) | rotation point for missing parents (`SY:2159-2161`) |
| `yh-sync-initial-pending` | SM-6 | `'1'` while first download unfinished |
| `yh-sync-last-sync`, `-error` | SM-6 | last success / last error |
| `yh-sync-warn` | SM-6 | shared diagnostics blob (5 writers, prefix-based) |
| `yh-sync-known-ids` | SM-11 helper | JSON array, max 4000 (`SY:1223`) |
| `yh-sync-disabled` | kill switch | `getSyncConfig()` returns null (`SY:201`) |

Module memory (never persisted; per tab): `runLeases` WeakMap (`SY:465`), `runProtocols` WeakMap
(`SY:466`), `SyncCoordinator.controllers` Map (`SC:37`), `recordColumnMissing` / `schemaColumnMissing`
(`SY:629-630`), `lastRepushAt` Map (`SY:1055`), `memory` reconnect previews (`SR:39`), and the
`useSync` refs (SM-15).

---

# SM-1 — Sync control row: pause / maintenance / generation / lease

**State variable.** `SyncControlRow` in `syncMeta['state']` (`syncTypes.ts:1-10`, `SC:8-11`).
Read via `SC:47-49`, which substitutes `initial()` when the row is missing — i.e. **"absent" is a
legal encoded state equal to `{generation:0, paused:false, reason:null, maintenance:false, fence:0,
ownerId:null, expiresAt:0}`**.

**Domain.**
- `paused : BOOLEAN`
- `reason : STRING ∪ {null}` — observed values: `null`, `'user'` (SY:249, 260), `'clear-cloud'`
  (SY:2750, 2759), `'restore'` (DR:66), `'clear-local'` (DR:78), `'undo-merge'` (SettingsPage:742),
  `'Reconnect confirmation required'` (SR:241), `'云端账本或清空代际已变化…'` (SY:485),
  `PAUSE_REASON` (SRC:44, 118), `'Reconnect confirmation'` (SR:288, maintenance reason)
- `maintenance : BOOLEAN`
- `generation : ℕ` — bumped **only** by `pause` (SC:83) and by maintenance `acquire` (SC:117)
- `fence : ℕ` — bumped by every `acquire` (SC:116), never decremented, never compared across runs
- `ownerId : UUID ∪ {null}`
- `expiresAt : ℕ` — `0` when not leased, else `now + 30_000` (`LEASE_MS`, SC:6)

**Legal composite states actually produced.**
1. `idle` = `¬paused ∧ ¬maintenance ∧ ownerId=null`
2. `leased` = `¬paused ∧ ¬maintenance ∧ ownerId≠null ∧ expiresAt>now`
3. `expired-lease` = `ownerId≠null ∧ expiresAt≤now` (reachable: tab killed, timer throttled)
4. `paused-user` = `paused ∧ ¬maintenance ∧ ownerId=null`
5. `paused-system` = same, any `reason ≠ 'user'`
6. `maintenance` = `maintenance ∧ paused ∧ ownerId≠null`
7. `maintenance-expired` = `maintenance ∧ paused ∧ expiresAt≤now` (SC:74 comment: 过期维护也必须显式完成/接管后才解锁)

There is **no state where `paused ∧ ownerId≠null ∧ ¬maintenance` is intentionally produced**, yet
`acquire(false)` can produce it: the acquisition that a `pause()` races is aborted only
asynchronously (see G-13/G-14), and `pause()` nulls `ownerId` (SC:84) without touching `fence`, so
the loser's `release()` (SC:142) no-ops. The row is consistent; the *run* is not.

### Transition table

| # | site | trigger | guard (verbatim) | effect | tx |
|---|---|---|---|---|---|
| M001 | SC:79-90 (`pause`) | `pauseSync(reason)` — SY:249, 260, 485; SRC:118; SR:241 | `if (row.maintenance) throw new SyncMaintenanceError()` | `generation+1, paused=true, reason, ownerId=null, expiresAt=0` — **`fence` unchanged** | own |
| M002 | SC:88 | after M001 commits | — | `abortOlder(paused.generation)`; in-memory abort of every lease with `lease.generation < new generation` (SC:59-63) | none |
| M003 | SC:92-101 (`resume`) | `resumeSync(expectedGeneration)` — SY:255, 348 | `if (row.maintenance) throw SyncMaintenanceError()`; `if (row.generation !== expectedGeneration) throw SyncGenerationMismatchError()` | `paused=false, reason=null`; **`generation`, `ownerId`, `expiresAt` untouched** | own |
| M004 | SC:103-122 (`acquire`, non-maint) | `runExclusive` (SC:182) → `syncNow` (SY:2707) | `if (current.paused \|\| current.maintenance) throw SyncPausedError`; `if (current.ownerId && current.expiresAt > Date.now()) throw SyncBusyError` | `ownerId=newUUID, fence+1, expiresAt=now+30000`; generation unchanged | own |
| M005 | SC:115-119 (`acquire`, maint) | `runMaintenance` (SC:183) — SY:2750, 2759; DR:118; SR:288 | `if (current.maintenance && current.ownerId && current.expiresAt > Date.now()) throw SyncBusyError` — **does not look at `paused`** | `ownerId, fence+1, expiresAt, generation+1, paused=true, maintenance=true, reason` | own |
| M006 | SC:123 | after M005 | `if (maintenance)` | `abortOlder(row.generation)` — aborts non-maintenance leases of older generations | none |
| M007 | SC:127 | after M004/M005 | — | `controllers.set(lease, controller)`; lease frozen `{generation,ownerId,fence,maintenance,signal}` | none |
| M008 | SC:153-158 (`heartbeat`) | every `HEARTBEAT_MS=10000` while `run` active, `if (stopped \|\| pending \|\| aborted) return` | `matches(row, lease)` else `throw SyncLeaseLostError` | `expiresAt = now + 30000` | own |
| M009 | SC:155-157 | heartbeat failure | — | `controller.abort(new SyncLeaseLostError())` — **in-memory only**; forwards to `lease.signal` listeners (SY:512-514, SRC:101) | none |
| M010 | SC:139-146 (`release`) | `run` finally (SC:174) | `if (row.ownerId !== lease.ownerId \|\| row.fence !== lease.fence) return` | `ownerId=null, expiresAt=0`; if `lease.maintenance` also `maintenance=false, paused=true` | own |
| M011 | SC:173 | `run` finally | — | `controllers.delete(lease)` | none |
| M012 | SC:163-165 | `run` body | `await assertCurrent(lease)` then `Dexie.ignoreTransaction(callback)` | callback runs outside any ambient tx; all external I/O happens here | none |
| M013 | SC:53-57 (`matches`) — read-only predicate used by M008/M009 and `assertCurrent` | see below | `!signal.aborted && row.generation===lease.generation && row.ownerId===lease.ownerId && row.fence===lease.fence && row.expiresAt > Date.now() && row.maintenance===lease.maintenance && (lease.maintenance \|\| !row.paused)` | — | read |

Σ SM-1 = 13 sites (M001–M013; M002/M006/M007/M009/M011/M012 are in-memory or control-flow, the rest persist).

**Atomicity boundary.** Only the row read/write is inside `db.transaction` (SC:35-36 comment).
The lease *does not* protect business writes: `assertWritable` (SC:72-77) checks **only**
`maintenance`. `paused` never blocks local writes (by design, local-first). Business writes that
want the control lock must include `db.syncMeta` in their own table list so `assertWritable` runs
inline in the same `rw` transaction — this is what `repo.writeWithOutbox` does (repo.ts:50-55),
`DR:53/91`, `merge.ts:131-135`, `SY:1376`, `1438`, `1454`, `1849`, `2654`, `OB:76`, `SR:290`.

**Invariants the code intends.**
- I1.1 "事务只覆盖控制行读写；调用方必须在每个业务提交事务内再次 assertCurrent" (SC:35) — note the
  comment says `assertCurrent`, the code called is mostly `assertWritable` (no lease identity check).
- I1.2 "expiresAt 每次校验从 IDB 读取，不能缓存" (`syncTypes.ts:12`).
- I1.3 "过期维护也必须显式完成/接管后才解锁，不能因页面挂起自动放行写入" (SC:74).
- I1.4 A pause must invalidate in-flight work: `pause` bumps `generation`, so
  `row.generation < lease.generation` ⇒ abort (SC:59-63).
- I1.5 Maintenance owns the row exclusively: any `pause`/`resume` while `maintenance` throws (SC:82, 95).
- I1.6 A lease is released only by its owner: identity is `(ownerId, fence)` (SC:142).

**Suspected gaps.** G-13 (lease expiry under timer throttling), G-14 (cross-tab abort is deferred),
G-18 (`resume` does not validate ownership / fence), G-25 (fence is write-only, carries no
information a spec needs beyond `ownerId`).

---

# SM-2 — Capability protocol row + ledger/epoch binding

**State variables.**
- `syncMeta['protocol:<scope>']` → `SyncProtocolStateRow {key, kind:'protocol', scope, capabilities,
  observedAt}` (SP:30-36). Absent is legal (`readStoredProtocol` returns `undefined`, SP:281-290).
- `syncMeta['sync-binding']` → `{key:'sync-binding', scope, clearEpoch}` (SY:467-468, SRC:36).
- In-memory mirror `runProtocols : WeakMap<SyncConfig, SyncProtocol>` (SY:466, set M018).

**Domain.**
- `capabilities.protocolVersion ∈ {1, 2}`
- v1 (legacy, SP:51-59): `conflictTarget='id'`, `ledgerScoped=false`, `clearRpcEnabled=false`,
  `clearEpoch=0`, `epochHeaderRequired=false`; produced when RPC returns 404 + `PGRST202` (SP:178).
- v2 (SP:142-166): `conflictTarget='ledger,id'`, `ledgerScoped ∈ {T,F}`, `clearRpcEnabled = ledgerScoped`,
  `clearEpoch ∈ ℕ`, `epochHeaderRequired = (clearEpoch > 0)` — these equalities are *validated*, so
  an inconsistent server response is rejected (`SyncProtocolError`).
- Stored row may be *newer* than the server (monotonic store, SP:276) or *older* (server rolled back
  → `storeProtocol` refuses to lower `protocolVersion`/`clearEpoch`).
- `scope = JSON.stringify([baseUrl, ledgerKey])` (SP:96-99); anon key is deliberately excluded.

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M014 | SP:266-280 (`storeProtocol`) | SY:481 (negotiate), SR:320 (reconnect) | `existing.kind!=='protocol' \|\| existing.scope!==scope` → throw; `current.protocolVersion > valid.protocolVersion \|\| current.clearEpoch > valid.clearEpoch` → **silent return (keep newer)** | put `{capabilities, observedAt:Date.now()}` | inline/own |
| M015 | SY:474-483 (`negotiateProtocol` stale detection) | every `syncNow`, before push | `(binding && binding.scope !== scope) \|\| queued.some(row => (row.clearEpoch ?? 0) !== cap.clearEpoch \|\| (row.scope !== undefined && row.scope !== scope))` → `true` | return stale | own (`outbox`+`syncMeta`) |
| M016 | SY:480 | same tx, `stale === false` | implicit `!stale` | put `{key:'sync-binding', scope, clearEpoch: cap.clearEpoch}` | same tx as M017 |
| M017 | SY:481 | same | — | `storeProtocol(cfg, cap)` (monotonic, M014) | same tx |
| M018 | SY:489 | after commit | — | `runProtocols.set(cfg, cap)` (per-run, WeakMap) | none |
| M019 | SY:484-488 | `stale` | — | `pauseSync(...)` + `localStorage['yh-sync-disabled']='1'` + throw | own |
| M020 | SY:2768-2773 (`clearCloudAndLocal`) | clear receipt confirmed | inside maintenance lease, `assertLeaseCurrent` | put binding `{scope, clearEpoch: receipt.clearEpoch}`; `finishClearOperation`; delete `clear-local-complete:<scope>` | own |
| M021 | SR:295 (`confirmReconnect`) | reconnect confirmed | inside maintenance lease tx | put binding `{scope: preview.scope, clearEpoch: protocol.clearEpoch}` | own (big tx) |
| M022 | SR:320 | same tx | — | `storeProtocol(saved.cfg, protocol)` | same tx |

Σ SM-2 = 9 sites (M014–M022).

**Atomicity boundary.** M016+M017 share one `rw` transaction over `[outbox, syncMeta]` (SY:474-483),
so "binding says epoch E and protocol row says E" is atomic. M020 likewise writes binding + protocol
(inside `runMaintenance`). M021/M022 share the reconnect transaction. **But** `runProtocols` (M018) is
set *after* the transaction, so the in-memory mirror can lag the persisted row by one await — a
`pushOutbox` that begins between SY:483 and SY:489 would read the previous protocol.

**Invariants intended.**
- I2.1 Outbox rows are stamped with the binding at enqueue time (OB:94-97) and re-validated before
  push (SY:730-731) and before a reconnect baseline (SRC:66-76): a row from another ledger or an
  older clear epoch must never be pushed into the current ledger.
- I2.2 Protocol capabilities are monotone: a stale/rollback server must not lower the stored epoch (SP:276).
- I2.3 A ledger switch on a non-ledger-scoped server is refused before the config is written: SY:241-243.
- I2.4 Once `stale` is detected the system must stop and keep the queue: SY:485-487
  ("本地待推送记录已保留，请先核对").

**Suspected gaps.** G-16 (ledger switch on a ledger-scoped server bypasses the pre-check),
G-26 (in-memory `runProtocols` lag), plus the coupling to G-2 through `resolvePullStart` (SY:2223).

---

# SM-3 — Outbox row lifecycle

**State variable.** `OutboxRow` (`DB:16-27`): `id = '${kind}:${recordId}'` (natural key ⇒ *at most one
row per record*), `kind ∈ {product,batch,order,line,adjustment,session,setting}` (`DB:19`,
`syncResolve.ts:8-15`), `recordId`, `op ∈ {upsert,delete}`, `queuedAt : ℕ`, `revision?: UUID`,
`scope?: string`, `clearEpoch?: ℕ`.

**Domain of one record's row.**
1. **absent** — never queued, or acked.
2. `queued(op=upsert, revision=R, scope=S, clearEpoch=E)`.
3. `queued(op=delete, revision=R, …)`.
4. `queued-legacy` — `revision === undefined` (pre-v8 rows still in IDB). `op`/`queuedAt` are the only
   identity; ack matching falls back to them (SY:747-748).
5. `queued-untagged` — `scope === undefined`, `clearEpoch === 0` (enqueued while no binding row
   existed, OB:96). Reachable on a fresh install before the first `negotiateProtocol`.
6. **"upsert of a vanished row"** — `op=upsert` but the business row is gone at push time; the payload
   is emitted as a tombstone: `deleted: row.op === 'delete' || !local` (SY:684). This is a *third*
   semantic state hiding inside `op`.

**Payload projection (the observable effect of 2–6).** `buildPushPayload` SY:664-695:
`data = local ?? {}`, `deleted = op==='delete' || !local`, `updated_at = Date.now()` (push clock),
`record_updated_at = businessTime(local) || 0` (unless `recordColumnMissing`), `schema_version = 2`
(unless `schemaColumnMissing`), `clear_epoch` **only when** `runProtocols.get(cfg)?.protocolVersion === 2`
(SY:691).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M023 | OB:50-63 (`buildRows`) | any enqueue | `rows.filter(r => !(r.kind==='setting' && SKIP_SETTINGS.has(r.recordId)))` | `id=kind:recordId` (dedupe), `op ?? 'upsert'`, `queuedAt = now+i`, `revision = uuid()` | — |
| M024 | OB:65-72 (`enqueue`) | single record write | `if (kind==='setting' && SKIP_SETTINGS.has(recordId)) return` | delegate to `enqueueMany` | — |
| M025 | OB:74-78 (`enqueueMany`) | batch write | `if (rows.length===0) return` | `db.transaction('rw',[outbox,syncMeta])` → M026, then `syncWanted()` | own |
| M026 | OB:92-98 (`enqueueInTx`) | inside a caller tx | `if (rows.length===0) return`; reads `sync-binding` | `bulkPut(buildRows(...) ++ {scope: binding.scope, clearEpoch: binding.clearEpoch} \| {clearEpoch: 0})`; **no `syncWanted`** | inline (caller must include `db.outbox`) |
| M027 | OB:105-124 (`enqueueAllLocal`) | `markAllDirty` (SY:2782-2785), `afterMerge` (SY:2788) | — | enqueues every row of all 7 business tables via M024 | own (via M025) |
| M028 | OB:126-127 (`clearOutbox`) | exported; no in-repo caller | — | `db.outbox.clear()` | own |
| M029 | DR:96 | local replacement | inside replacement tx | `db.outbox.clear()` | own |
| M030 | repo.ts:1123 | `clearAllData` | inside `assertWritable` tx | `db.outbox.clear()` | own |
| M031 | repo.ts:45-57 (`writeWithOutbox`) | every normal business write | `assertWritable()` twice (outside + inside tx) | `enqueueInTx(items)` in the same tx as the business write | own |
| M032 | merge.ts:201 | `importMerge` | inside tx; `changed` = only actually-written rows | `enqueueInTx(changed)` | own |
| M033 | seed.ts:67 | first-run seeding | inside tx, `seeded !== 'yes'` | `enqueueInTx(products)` | own |
| M034 | SY:1415-1419 | `restoreLocalSnapshot` (order undo, branch `order && type!=='removed'`) | `change.canUndo===true && change.undoVersionKey` + fingerprint checks SY:1378-1392 | enqueue order upsert + restored lines + `op:'delete'` for extra lines | own |
| M035 | SY:1442-1445 | `restoreLocalSnapshot` (generic / removed) | snapshot present | enqueue record (+ children lines when `order`) | own |
| M036 | SY:1457 | `dropLocalRecord` | `assertWritable` | enqueue `{kind,recordId,op:'delete'}` | own |
| M037 | SY:1498-1501 (`repushLocalVersions`) | after a pull batch, `plan.repush` non-empty | per-key throttle `now-lastRepushAt < 30000` skip; `rows.length >= 200` break; `setting && SKIP_SETTINGS` skip | `enqueueInTx(rows)`; on success `lastRepushAt.set` (SY:1505) | own |
| M038 | SY:726-734 (`pushOutbox` read) | `syncNow` (or after reconnect baseline) | `(row.scope!==undefined && row.scope!==protocolScope(cfg)) \|\| (row.clearEpoch??0) !== (protocol?.clearEpoch??0)` → throw | reads batch `orderBy('queuedAt').limit(300)` + `getLocalMany` | own (`outbox`+`RECORD_TABLES`) |
| M039 | SY:740-751 (`pushOutbox` ack) | after HTTP 2xx | per row: `sent.revision!==undefined ? row.revision===sent.revision : row.revision===undefined && row.queuedAt===sent.queuedAt && row.op===sent.op` | `bulkDelete(acknowledged)` | own (`outbox`+`syncMeta`) |
| M040 | SY:2251-2257 (`dropOutboxQueuedBefore`) | clear marker detected (SY:2235) | `queuedAt < clearedAt` (**strict**: same-ms rows survive, SY:2246-2248) | `bulkDelete(stale)` | own |
| M041 | SRC:137-144 | reconnect baseline receipt valid | `current.operationId===baseline.operationId && canonicalJson(sentRows)===… && canonicalJson(sentPayload)===…` | `bulkDelete(ids)` where revision/`queuedAt`+`op` still match | own |
| M042 | SR:296 | `confirmReconnect` | inside the reconnect tx | `db.outbox.clear()` (whole queue) | own |
| M043 | SR:321 | same tx | — | `enqueueInTx(queue)` — choice `'local'` groups only | same tx |

Σ SM-3 = 21 sites (M023–M043).

**Atomicity boundary.**
- Enqueue is atomic with the business write **only** through M026 (caller must list `db.outbox`; the
  doc comment OB:83-90 makes this a precondition, and Dexie throws `TransactionScopeError` otherwise).
- Push is deliberately **not** atomic: read+snapshot (M038) → HTTP (outside any tx, SY:737 comment) →
  ack (M039). The window is covered by `revision` (M039), not by a lock.
- Clear (M029/M030/M042) is atomic with the business-table clears in the same transaction, so
  "outbox empty & business tables empty" is a real invariant per transaction.

**Invariants intended.**
- I3.1 "主键 `${kind}:${recordId}` 天然去重，同一记录多次改动合并成一条" (OB:47).
- I3.2 "本机专属键在**入队处**就断掉" (OB:51-52) — `SKIP_SETTINGS` is applied at enqueue (OB:54, 70)
  *and* at push (SY:673) *and* at pull (SY:587, 1575, 1639, 1313, 1350) *and* at merge (merge.ts:192).
- I3.3 "业务写入与入队必须同事务" (OB:81).
- I3.4 An acked row must be *the row that was sent*: revision equality (SY:743-749).
- I3.5 "队列版本与业务快照必须一起读：两次独立事务会把旧 op 与新业务值拼成错误 payload" (SY:725-726).
- I3.6 Pre-clear rows must never be pushed after the clear is observed (SY:2209-2213).

**Suspected gaps.** G-4 (crash between clear-marker persistence and drop), G-10 (pause between POST
and ack ⇒ duplicate push with a new `updated_at`), G-24 (legacy rows re-enqueued between snapshot and
ack are not deleted but were applied server-side), G-27 (an `op=upsert` row whose business row
disappears silently becomes a cloud tombstone — deleting remote data the user never deleted; SY:684).

---

# SM-4 — Incremental pull cursor

**State variables.** `LS.lastPull` (`yh-sync-last-pull`, a number as string) and `LS.lastPullId`
(`yh-sync-last-pull-id`) — together the composite watermark `PullCursor{ts,id}` (SY:2001-2005).
Reader: `lastPullAt()` SY:280-282, `lastPullId()` SY:284-286.

**Domain.**
1. `ts=0, id=''` — never synced / reset after clear. `buildPullParams` emits **no** cursor predicate
   (SY:2053) ⇒ full table scan from the oldest `updated_at`.
2. `ts>0, id=''` — upgraded from a pre-composite-cursor install; `updated_at=gte.ts` (SY:2054-2056)
   ⇒ the whole millisecond is replayed (idempotent).
3. `ts>0, id≠''` — `or=(updated_at.gt.ts,and(updated_at.eq.ts,id.gt.id))` (SY:2058-2061).
4. **torn** — `ts` updated but `id` stale (two sequential `setItem`s, SY:290-291, no transaction).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M044 | SY:2229-2232 (`resolvePullStart`) | remote clear value `mark > 0 && mark !== clearedMark()` | `local.ts > 0` (else no probe, SY:2225) **and** no reconnect baseline row (SY:2223) | `setClearedMark(mark)` **then** `setLastPullCursor({ts:0,id:''})` inside `writeRunMarkers` | none (2× localStorage, wrapped in an IDB **read** tx) |
| M045 | SY:2371-2372 (`pullOnce`) | after each page is applied | `opts.persistCursor` (true only for the incremental pass, SY:2473) | `cursor = nextCursor(rows, cursor)`; `setLastPullCursor(cursor)` | none (same wrapper) |
| M046 | SY:262-263 (`clearSyncConfig`) | user disables sync | — | `removeItem(lastPull)`, `removeItem(lastPullId)` | none |
| M047 | SR:344-346 (`confirmReconnect`) | reconnect committed | after the DB tx | `removeItem(last-pull)`, `removeItem(last-pull-id)`, plus 7 more keys | none |
| M048 | DR:47 | `completeRecoveryCleanup` | marker present ∧ localStorage available | `removeItem` over `CLEANUP_KEYS` incl. both cursor keys (DR:22-25) | own (`syncMeta` rw) |

Σ SM-4 = 5 sites (M044–M048).

**Cursor-advance guards (not mutations, but the spec needs them).**
- `nextCursor` SY:2081-2093: empty page ⇒ fallback; `ts < fallback.ts` ⇒ fallback ("服务端乱序导致的
  回退不采纳"); `ts === fallback.ts && id < fallback.id` ⇒ fallback; else `{ts,id}`.
- `pullStartCursor` SY:2075-2078: only the **first** request of the pass is rewound by `OVERLAP_MS`
  (5 min, SY:181) and its `id` is cleared (⇒ `gte` on that ms). "绝不能把回退后的起点写回游标" (SY:177-179).
- `requestCursor = cursor` at SY:2374 — pages 2..n use the true watermark.
- The cursor is advanced **after** apply (SY:2370 comment "先落库、核租约，再推进游标").

**Atomicity boundary.** localStorage vs IDB: nothing is shared. The only ordering guarantee is
program order inside `writeRunMarkers` (SY:497-502), which opens a **read-only** IDB transaction on
`syncMeta`, asserts the lease, and then performs synchronous `setItem`s *inside* that read tx. IDB
cannot roll localStorage back; a crash between the two `setItem`s of M045 leaves the cursor torn.

**Invariants intended.**
- I4.1 Watermark monotonicity (SY:2089-2091).
- I4.2 "暂停后的迟到响应不得移动新账本水位" (SY:2370) — enforced by `assertLease` in the wrapper.
- I4.3 Persisted watermark always ≥ the position of applied rows (apply-then-advance).
- I4.4 Overlap absorbs clock skew only for minutes; the daily replay covers the rest (SY:169-181, 2398-2401).

**Suspected gaps.** G-11 (rows skipped for local-pending are never re-pulled but the cursor passes
them), G-12 (torn cursor can skip one millisecond — mitigated by SM-5), G-23 (clear resets the
incremental cursor but not the replay resume cursor).

---

# SM-5 — Daily replay + resume cursor

**State variables.** `LS.lastReplay` (`yh-sync-last-replay`, `localDate()` string) and
`LS.lastReplayCursor` (JSON `{ts,id}`); `LS.parentLookupAfter` is a companion rotor.

**Domain.**
- `lastReplay ∈ {absent, 'YYYY-MM-DD'}` — `absent` ⇒ today's replay not done.
- `lastReplayCursor ∈ {absent} ∪ PullCursor` — `absent` ⇒ start from 0; present ⇒ "a replay is
  unfinished" and (via SY:2700) also "initial sync is still incomplete".
- Note the two are *not* mutually exclusive by construction: a capped replay writes the cursor and
  leaves the date absent (SY:2423-2429) — that is the intended "resume tomorrow/next round" state.

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M049 | SY:2423-2429 (`dailyReplay`) | replay pass returned `capped` | `pass.capped` (probe page non-empty, SY:2381-2382) | `setLastReplayCursor(pass.cursor)`; **date not set**; warn SY:2428 | none |
| M050 | SY:2431-2435 | replay pass not capped | `!pass.capped` | `clearLastReplayCursor()`, `clearWarnByPrefix(WARN_REPLAY_PREFIX)`, `setLastReplayDate(localDate())` | none |
| M051 | SY:2488-2497 (`pull`) | `replayAll` (start ts ≤ 0) | `lastReplayDate() !== localDate()` (checked at SY:2485) | capped ⇒ `setLastReplayCursor`; else clear + set date | none |
| M052 | SY:2415-2417 | entry to `dailyReplay` | — | reads `lastReplayCursor()` and starts from `resume.ts>0 ? resume : {0,''}` | read |
| M053 | SY:2159-2178 (`lookupMissingParents`) | missing parents exist | `context.attempted.size < 100`; `ids` after rotation | `localStorage.setItem(LS.parentLookupAfter, selected[last])` | none |
| M054 | SY:2485 | entry to `pull` after the incremental pass | `lastReplayDate() === localDate()` ⇒ early return | no write; `hasMore = incremental.capped` | — |

Σ SM-5 = 5 sites (M049–M053; M054 is a guard only).

Replay-pass parameters worth encoding in TLA+: `persistCursor:false` (SY:2418), `replay:true`
(SY:2419) ⇒ (a) `plan.conflicts` discarded (SY:1935), (b) `applyRemoteBatch` still repushes (SY:1826-1829),
(c) `pullOnce` uses `start` directly without the overlap rewind (SY:2311 `opts.replay ? start : pullStartCursor(start)`).

**Atomicity boundary.** All three writes are bare `localStorage` inside `writeRunMarkers` (read tx).
The "date set" and "cursor cleared" are two separate `setItem`/`removeItem` calls (SY:2432-2434): a
crash between them leaves `date` unset with the cursor already cleared ⇒ a full replay from 0 next
round — the safe direction.

**Invariants intended.**
- I5.1 "失败不落标记" (SY:2408) — a throwing replay must not set the date.
- I5.2 "触到页数上限也不落标记" (SY:2409-2411).
- I5.3 Replay must not move the watermark (SY:2407, `persistCursor:false`).
- I5.4 Replay must be idempotent (SY:2404-2405).
- I5.5 A capped replay must persist a resume point, otherwise "第 N 万行之后永远扫不到" (SY:2425, H-1).

**Suspected gaps.** G-5 (replay does not inherit `suppressRemoved`), G-23 (replay cursor survives a
clear-reset of the incremental cursor).

---

# SM-6 — Initial-download / last-sync flags (UI-visible sync status source)

**State variables.** `LS.initialPending` (`yh-sync-initial-pending`, `'1'`|absent),
`LS.lastSync`, `LS.error`, `LS.warn`, `LS.disabled`.

**Domain.**
- `initialPending`: absent ⇒ false; `'1'` ⇒ true. Derived predicate `initialSyncPending()` SY:2699-2701:
  `!lastSyncAt() || initialPending==='1' || Boolean(lastReplayCursor)`.
- `lastSync`: absent (never synced) | epoch ms.
- `disabled`: `'1'` makes `getSyncConfig()` return null (SY:201) — the global kill switch; **it is not
  a state of the sync row** and is not cleared by `resumeSync`.

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M055 | SY:2729-2733 (`syncNow` tail) | end of a successful round | `if (initialSyncPending())` | `hasMore ? setItem('1') : removeItem` | none (inside M056's wrapper) |
| M056 | SY:2734-2735 | same | — | `setItem(lastSync, Date.now())`, `removeItem(error)` | none |
| M057 | SY:268-269 (`clearSyncConfig`) | user disables | — | `removeItem(initialPending)`, `removeItem(lastSync)` | none |
| M058 | SY:486 | `negotiateProtocol` stale | — | `setItem(disabled,'1')` | none |
| M059 | SY:271-273 | `clearSyncConfig` | — | `setItem(disabled,'1')` + removes cursor/replay/error keys | none |
| M060 | SR:347 | `confirmReconnect` | — | `removeItem(disabled)` (re-enable) | none |
| M061 | SY:369-422 | diagnostics | prefix length caps (20) | `setItem/removeItem(warn)` — 5 writers via `appendWarn`/`replaceWarnByPrefix`/`clearWarnByPrefix` | none |

Σ SM-6 = 7 sites (M055–M061).

**Invariants intended.** "首次下载未完整时跨重启保持；扫描完但有待决仍需继续下载" (SY:2698);
`hasMore` = `capped || deferredLines > 0` (SY:2725).

**Suspected gaps.** G-22 (a permanently pending line pins `initialPending='1'` forever), G-28
(`warn` is a single blob with 5 concurrent writers ⇒ lost diagnostics, SY:387-422).

---

# SM-7 — Clear-cloud marker mirror

**State variables.**
- Remote row `id = '__ledger_cleared__:' + ledgerKey` (SY:351-353), value
  `data.clearedAt ?? updated_at` (SY:361-366).
- Local mirror `LS.clearedAt` (number as string), read by `clearedMark()` SY:294-296.

**Domain.** Local mirror: `0` (absent) | value of the last *applied* clear. Remote: absent | marker
with `clearedAt = c`. Only `mark > 0 && mark !== local` triggers a replay (SY:2228).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M062 | SY:2227-2232 (`resolvePullStart`) | `readClearMark` returned `mark` | `mark > 0 && mark !== clearedMark()` and `local.ts > 0` and no reconnect baseline | `setClearedMark(mark)` **before** the cursor reset, **before** the queue drop | none |
| M063 | SY:2336-2345 (`pullOnce`, replay rounds) | a marker row appears in a fetched page | `replayAll` ∧ `mark > 0 && mark !== clearedMark()` | `setClearedMark(mark)`; `suppressRemoved = true` from here on | none |
| M064 | SY:264 (`clearSyncConfig`) | user disables | — | `removeItem(clearedAt)` | none |
| M065 | SR:344-346 | reconnect committed | — | `removeItem(cleared-at)` | none |
| M066 | SP:295-375 (`clearLedgerRpc`) | user clear (remote effect) | v2 + `ledgerScoped` + `clearRpcEnabled` | server writes the marker row + tombstones + bumps `clearEpoch`; local receipt only | remote |
| M067 | SY:2286-2240 | clear detected | — | returns `cleared:true` ⇒ `pull(..., suppressRemoved:true)` (SY:2476) | — |

Σ SM-7 = 6 sites (M062–M067; M067 is the propagated effect).

**Atomicity boundary.** `setClearedMark` and the cursor reset share one `writeRunMarkers` wrapper
(M062) but are *two* localStorage writes; the queue drop (M040) is a **separate** `rw` transaction
(SY:2252) executed **after** the mark is durable. Comment SY:2230-2231 says the mark is written first
so the round cannot loop, which is exactly what opens G-4.

**Invariants intended.**
- I7.1 "清空是绝对操作，不能只靠 updated_at 水位传播" (SY:133-138).
- I7.2 "先作废「清空前的旧改动」，再进入推送/重放" (SY:2234) and H1 ordering: marker check **before**
  push (SY:2716-2719, `resolvePullStart` at 2720 precedes `pushOutbox` at 2722).
- I7.3 Marker rows "只用于通知其它设备重放，绝不写业务表" (SY:355-358) — filtered at SY:2348.
- I7.4 Clear-triggered tombstones must not be reported as peer deletions (SY:1976-1981).

**Suspected gaps.** G-4 (the ordering makes the pre-clear drop non-atomic with the mark),
G-5 (replay rounds lose `suppressRemoved`), G-23.

---

# SM-8 — Clear operation lifecycle (`clear:<scope>` + local completion marker)

**State variables.**
- `syncMeta['clear:<scope>']` → `SyncClearOperationRow{key,kind:'clear',scope,operationId,state,
  clearedAt?,clearedCount?,clearEpoch?,lastError?}` (SP:37-48).
- `syncMeta['clear-local-complete:<scope>']` → `{key,operationId}` (SY:2762-2763, DR:112).

**Domain.**
- `clear` row: **absent** | `pending` (created, RPC not attempted/succeeded) | `unknown` (outcome
  unknown, retry the same operation) | `confirmed` (receipt stored, finish pending).
- Only `confirmed` may be finished (SP:397). Only `confirmed` short-circuits the RPC (SP:299-309).
- `operationId` must be a UUID v1-8 variant (SP:231); `validateReceipt` requires `clearedAt ≥ 1`
  and integer `clearedCount`, `clearEpoch` (SP:207-223).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M068 | SP:314-327 (`writeAhead`) | `clearLedgerRpc` and no existing row | `existing` (valid) ⇒ return it unchanged | put `{state:'pending', operationId: uuid()}` — **written before the network call** | `Dexie.ignoreTransaction` + own |
| M069 | SP:350-357 | RPC ok + receipt validated | `validateReceipt(..., operation.operationId)` | `state:'confirmed'` + receipt fields, `lastError:undefined` | own |
| M070 | SP:359-370 | RPC threw | `row.state === 'confirmed' ? row : …` (never downgrade) | `definiteClientError (4xx) ⇒ 'pending'`, else `'unknown'` + `lastError` | own |
| M071 | SP:389-400 (`finishClearOperation`) | `clearCloudAndLocal` (SY:2771) | row absent ⇒ return; `operationId` mismatch ⇒ throw; `state !== 'confirmed'` ⇒ throw | delete the clear row | inline (SY:2768 tx) |
| M072 | DR:112 | `clearLocalSafely(lease, completion)` | `completion` provided (only SY:2766) | put `{key:'clear-local-complete:<scope>', operationId}` **in the replacement tx** | own (replacement tx) |
| M073 | SY:2764-2772 | retry of the same clear | `completed?.operationId !== receipt.operationId` ⇒ do the local clear; else just `completeRecoveryCleanup()` | then `finishClearOperation` + delete completion | own |
| M074 | SY:2713 (`syncNow`) | every sync round | `if (await pendingClear(cfg)) throw` | sync is hard-blocked while any clear row exists | — |

Σ SM-8 = 7 sites (M068–M074; M074 is a guard).

**Atomicity boundary.** Creation is write-ahead **outside** the maintenance lease's business tx
(SP:296-297 forbids being called inside a Dexie tx). Receipt persistence is its own tx. The *local*
clear is a completely separate transaction from the receipt (SY:2766 vs 2768), and the completion
marker is inside the replacement tx (M072) — that is what makes the same `operationId` idempotent
across a crash.

**Invariants intended.**
- I8.1 "清云只有单个幂等 RPC；未知结果保留操作号，同一操作重试不会删除后来新单" (SY:2748).
- I8.2 "提交期间保持同一维护租约；云端确认之前绝不清本机" (SY:2757).
- I8.3 An unknown outcome must stay `unknown` and reuse the same operation id (SP:368-373).
- I8.4 "与本机替换原子提交；回执收尾失败后，同一次清空不再触及后来新记的数据" (DR:111-112).

**Suspected gaps.** G-15 (`clearCloud` alone leaves the row `confirmed` forever ⇒ `syncNow` throws
forever), G-29 (`finishClearOperation` runs *before* the completion marker is deleted — a crash
between 2771 and 2772 leaves `clear-local-complete` with a finished operation; the next clear with a
new id simply overwrites it, so this is benign, but the spec must allow the row to outlive its clear).

---

# SM-9 — Recovery marker + local replacement

**State variables.** `syncMeta['recovery-pending']` → `{key, generation, token}` (DR:10-16);
the business tables / outbox / conflicts / pending lines / undo rows (replaced wholesale).

**Domain.**
- marker: **absent** | `{generation:g, token:uuid}` — `token` is written but **never read**
  (grep: only DR:110 writes it, DR:43 reads only existence).
- replacement transaction: `replacing` (running) | `replaced` (committed, marker present) |
  `cleaned` (marker removed, `yh-sync-disabled='1'`, cursor keys removed).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M075 | DR:83-88 | `runMaintenance('restore'|'clear-local'|'undo-merge')` or an existing lease | — | `captureCurrent` (read tx, `assertLeaseCurrent` DR:54) then `createSnapshot('pre-recovery', current)` in the **separate** `yanhuo-erp-backup` DB | read (main) / own (backup DB) |
| M076 | DR:90-114 | replacement ready | `assertLeaseCurrent` at entry (DR:93) and at exit (DR:113) | clear 7 business tables + outbox + conflicts + remotePendingLines + remoteOrderUndo; bulkPut replacement; re-apply local identity keys (DR:17-20, 94, 108); put marker (DR:110); optional completion (DR:112) | own, one big tx |
| M077 | DR:42-49 (`completeRecoveryCleanup`) | every `syncNow` (SY:2712) and every `useSync.syncNow` (useSync:277) | `if (!await pending.get(KEY)) return`; `if (typeof localStorage==='undefined') return` | `localStorage['yh-sync-disabled']='1'`; remove 11 cursor/state keys (DR:21-25); delete marker | own (`syncMeta` rw) |
| M078 | SR:334 | `confirmReconnect` | inside the reconnect tx | `delete('recovery-pending')` — cleanup is *skipped*, not performed | own |
| M079 | DR:66-79 | `restoreLocalBackup` / `clearLocalSafely` | `clearLocalSafely` keeps `deviceId/deviceName/operator*` (DR:17-20) | builds the replacement `BackupFile`; `clearLocalSafely` also resets `seeded`/`sessionsMigrated` (DR:74-77) | — |
| M080 | DR:71-79 | `clearLocalSafely` with no lease (SettingsPage:759) | — | `runMaintenance('clear-local')` ⇒ **pauses** with `reason='clear-local'` | own |

Σ SM-9 = 6 sites (M075–M080).

**Atomicity boundary.** The pre-recovery safety snapshot lives in a **different IndexedDB database**
(`yanhuo-erp-backup`, backup.ts:34-43) and therefore cannot join the replacement transaction — that
is the stated reason for taking it before the replacement (DR:84-86). `localStorage` writes in
`completeRecoveryCleanup` happen *inside* a `syncMeta` `rw` transaction but are not rolled back if the
transaction aborts (the tx has no other writes; it commits immediately after the synchronous block).

**Invariants intended.**
- I9.1 "恢复/撤销合并只替换本机数据；完成或失败均保持同步暂停" (DR:65).
- I9.2 "marker 的读取、清理及删除共用 syncMeta 事务，避免旧清理删掉新恢复的标记" (DR:39) — **the
  implementation only guarantees "read+delete are in one tx"; it does not bind the delete to the
  marker it read a generation earlier.**
- I9.3 Identity keys are never replaced from a backup file (DR:94, 108; merge.ts:16-29).
- I9.4 "无浏览器存储时也保留 marker，不能把尚未完成的清理当作成功" (DR:44-45).

**Suspected gaps.** G-3 (cleanup deletes any/newer marker — contradicts I9.2), G-30
(`completeRecoveryCleanup` runs after the tx with no lease assert, DR:115), G-31 (marker `token` is
write-only dead state).

---

# SM-10 — Reconnect: pause → preview → per-group choice → confirm → resume

**State variables.**
- control row (SM-1) with `reason ∈ {null,'user','Reconnect confirmation required',
  'Reconnect confirmation'}`.
- `syncMeta['reconnect-recovery:<scope>']` — preview receipt `{generation, localFingerprint,
  remoteFingerprint, counts}` (SR:260-262); deleted SR:333.
- `syncMeta['reconnect-baseline:<scope>']` — `Baseline{key,kind,scope,generation,operationId,
  expectedRows,sentPayload?,sentRows?}` (SRC:26-35); written SRC:97 / SR:329; deleted SRC:145 / SR:332.
- in-memory `memory: Map<token, Memory>` (SR:39) with `Memory.confirming` (SR:36-37).

**Domain (composite).**
1. `syncing` — normal operation.
2. `previewing` — control paused (generation bumped if it was not already paused), `memory` holds one
   token, `reconnect-recovery` row present.
3. `confirming` — `memory[token].confirming = true`, maintenance lease held, generation = preview+1.
4. `confirmed-pending-baseline` — DB replaced, baseline row written with `generation = lease.generation`,
   control released as `paused=true, maintenance=false`, then `resumeSync` ⇒ `paused=false`, same generation.
5. `baseline-valid` — baseline row exists ∧ `row.generation === lease.generation` of the current run.
6. `baseline-stale` — row exists with an older generation (any later pause/maintenance bumps it).
7. `aborted` — preview abandoned (`暂不接入`), control stays paused with reason
   `'Reconnect confirmation required'`; `memory` entry leaks until the next `prepareReconnect` (SR:239 clears).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M081 | SR:240-241 | `prepareReconnect` | `control.paused && !control.maintenance` ⇒ reuse; else `pauseSync('Reconnect confirmation required')` | control paused (generation +1 in the else branch) | own (inside SC) |
| M082 | SR:250-252 | remote/local snapshots | `groupSnapshots` throws on: line shared across orders (SR:192), invalid/missing line parent (SR:193,195), order header missing (SR:209), incomplete `lineIds` (SR:213-215), total mismatch (SR:216-217) | pure in-memory `ReconnectError` (code `RECONNECT_STALE` if the message matches `/changed|stale|snapshot/`, SR:53) | — |
| M083 | SR:257-263 | preview built | `!current.paused \|\| current.maintenance \|\| current.generation !== paused.generation` ⇒ throw | put `reconnect-recovery:<scope>` | own |
| M084 | SR:264-265 | same | — | `memory.clear()` then `memory.set(token, {…, confirming:false})` | none |
| M085 | SR:271-273 | `confirmReconnect` | `!saved \|\| canonicalJson(saved.preview)!==canonicalJson(preview)` ⇒ stale; `saved.confirming` ⇒ throw | read + set `confirming=true` | none |
| M086 | SR:274-277 | same | required = all `different` groups; every required key must be `'local'|'remote'`; **no extra keys** | normalize `choices` | — |
| M087 | SR:281-287 | same | `!current.paused \|\| current.maintenance \|\| current.generation !== preview.generation`; `remote.serial!==saved.remote.serial \|\| local.serial!==saved.local.serial \|\| protocol` changed | re-read both snapshots (network!) and compare | — |
| M088 | SR:288-289 | same | `lease.generation !== preview.generation + 1` ⇒ stale | `runMaintenance('Reconnect confirmation')` | own |
| M089 | SR:293 | inside maintenance tx | `(await localSnapshot(parse)).serial !== saved.local.serial` ⇒ throw | — | inline |
| M090 | SR:295 | same tx | — | put binding (M021) | inline |
| M091 | SR:296 | same tx | — | `db.outbox.clear()` | inline |
| M092 | SR:302-310 | per group | `selectedLive` excludes groups whose remote order header is a tombstone; `choice = localOnly⇒'local', remoteOnly⇒'remote', different⇒choices[key]`; `!choice ⇒ continue` | `tables[kind].delete(item.id)` for local items not in `selectedLive`; `put({...data, ...(choice==='local' ? {updatedAt: timestamp} : {})})` | inline |
| M093 | SR:312-318 | choice `local` ∧ group `different` ∧ order group | remote-extra live lines | `queue.push({kind:'line', id, op:'delete'})` | — |
| M094 | SR:320-321 | same tx | — | `storeProtocol` (M022) + `enqueueInTx(queue)` (M043) | inline |
| M095 | SR:322-324 | same tx | — | `conflicts.clear()`, `remotePendingLines.clear()`, `remoteOrderUndo.clear()` | inline |
| M096 | SR:325-332 | same tx | `queue.length > 0` ⇒ write baseline; requires `remote.expectedRows` ≤ 10 000 and `queue.length` ≤ 10 000 (else `fail`); `queue.length === 0` ⇒ **delete** baseline | put `{operationId: uuid(), expectedRows, generation: lease.generation, localFingerprint, remoteFingerprint, counts}` | inline |
| M097 | SR:333-334 | same tx | — | delete `reconnect-recovery:<scope>` and `recovery-pending` | inline |
| M098 | SR:335-336 | same tx | `assertLeaseCurrent(lease)` | commit + return generation | inline |
| M099 | SR:339 | after `runMaintenance` resolves | — | `memory.delete(preview.token)` | none |
| M100 | SR:340-347 | same | — | write url/anon/ledger, remove 9 cursor/state keys, remove `disabled` | none |
| M101 | SR:348 | same | — | `resumeSync(generation)` (M003) | own |
| M102 | SRC:46-53 (`validateBaseline`) | every `syncNow` while a baseline exists | `kind!=='reconnect-baseline' \| scope mismatch \| row.generation!==lease.generation \| bad operationId regex \| expectedRows not array \| >10000 \| (sentPayload===undefined) !== (sentRows===undefined)` | throw | — |
| M103 | SRC:60-85 | `pushReconnectBaseline` | no baseline ⇒ `undefined` (skip); binding missing/scope/epoch mismatch ⇒ throw; outbox > 10000 ⇒ throw; per row: kind known, id format, scope/epoch match ⇒ else throw; upsert whose local row vanished ⇒ throw | build `sentPayload` in memory (no write) | read tx |
| M104 | SRC:87-99 | second phase | `current.operationId !== snapshot.baseline.operationId` ⇒ throw; `canonicalJson(binding) !== canonicalJson(snapshot.binding)` ⇒ throw | put baseline **with `sentPayload`/`sentRows` frozen** | own |
| M105 | SRC:116-124 | RPC non-2xx | `status===404 \|\| /SYNC_RECONNECT_BASELINE_CHANGED/` | `pauseSync(PAUSE_REASON)` + `disabled='1'` + throw | own |
| M106 | SRC:130-146 | RPC ok + receipt valid | `operationId` match, `pushedCount === sentPayload.length`, current baseline/sentRows/sentPayload unchanged | `bulkDelete(acked)` + `delete(baseline)` | own |
| M107 | SY:2221-2223 | `resolvePullStart` | a baseline row exists for the scope ⇒ **skip the clear-marker probe entirely** | `{cursor: local, cleared:false}` | read |

Σ SM-10 = 27 sites (M081–M107).

**Atomicity boundary.** The whole local rewrite (business tables + outbox + conflicts + pending lines
+ undo + binding + baseline + marker deletions) is one transaction (SR:290-337) — this is the
strongest atomicity in the subsystem. **Outside** that transaction: the three localStorage config
writes and `resumeSync` (M100/M101) happen after commit; `memory` bookkeeping (M085/M099) is outside
both; the HTTP round-trip for the baseline is outside any transaction by design (SRC:54-55 comment
"no network runs in an IDB transaction"), split into three transactions (read → freeze → ack).

**Invariants intended.**
- I10.1 "Only writes the confirmed union locally; cfg storage must succeed before generation-CAS
  resume" (SR:268).
- I10.2 "Pauses persistently, then reads only" (SR:235).
- I10.3 Every `different` group needs an explicit choice; nothing defaults to local (SR:276,
  SyncPanel:395).
- I10.4 The baseline is immutable per operation and stored **before** transport (SRC:55).
- I10.5 The baseline must not be pushed under a different generation (SRC:47) — "账本或清空代际已变化".
- I10.6 The ack must delete exactly the sent rows, and only if still identical (SRC:137-143).
- I10.7 A pause/restore invalidates the run and must never be reclassified as a network failure
  (SRC:148-151).

**Suspected gaps.** **G-2** (stale baseline bricks sync *and* disables clear detection),
G-32 (config written after commit; failure leaves binding/config mismatch), G-33 (`resumeSync`
failure after `memory.delete` strands the preview), G-34 (preview abandonment leaves the app paused
with `needsReconnect` true and no automatic path back), G-35 (`memory.clear()` at SR:239/264 makes any
open preview in another component silently stale).

---

# SM-11 — Conflict ledger rows

**State variable.** `conflicts` table, `SyncConflictRow{id?, at, kind, recordId, local, remote}`
(DB:29-44), deduped by the compound index `[kind+recordId]` (DB:110-137).

**Domain.** Row **absent** | **present** (one per `(kind,recordId)` since v5; legacy duplicates are
collapsed by the upgrade at DB:112-136). There is no "resolved" state — resolution is deletion.

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M108 | SY:1600-1609 (`planRemoteChanges`) | `resolveRemote(...) === 'conflict'` | decision is `'conflict'` only when business times are equal **and** `remoteTime > 0` **and** `sameRecord` is false (syncResolve.ts:77-81) | append `{at: ISO, kind, recordId, local: JSON, remote: JSON}` to `plan.conflicts` | memory |
| M109 | SY:1774 → SY:1786-1798 (`saveConflicts`) | page applied | `existing && typeof existing.id === 'number'` | `put({...row, id: existing.id})` (in-place update) else `add(row)` | inline (apply tx) |
| M110 | SY:1935 | replay round | `if (opts.replay)` | `planned.conflicts = []` — conflicts are **never recorded by a replay round** | memory |
| M111 | SY:2675 (`adoptRemoteConflict`) | user clicked 用云端 | `KNOWN_KINDS.has(kind)`; remote is plain object; `parseRemoteRecord` ok; `canonicalJson(await db.conflicts.get(id)) === canonicalJson(row)` (unchanged) | write business row + `conflicts.delete(id)` in one tx; **no enqueue** (SY:2640) | own |
| M112 | DR:96 | recovery/clear | inside replacement tx | `db.conflicts.clear()` | own |
| M113 | repo.ts:1120 | `clearAllData` | — | `db.conflicts.clear()` | own |
| M114 | SR:322 | reconnect confirm | — | `db.conflicts.clear()` | own |

Σ SM-11 = 7 sites (M108–M114).

**Atomicity boundary.** Recording shares the apply transaction, so a rolled-back page leaves no
conflict — consistent. Adopting is atomic with the business write and the row deletion (M111).

**Invariants intended.**
- I11.1 "复用已有行的自增主键原地更新 `at/local/remote`，一条记录永远只占一行" (SY:1780-1784).
- I11.2 "同一条冲突每天重记一遍会让 `conflicts` 无界增长" (SY:1823-1824, 1934).
- I11.3 "远端快照没通过校验，没有采用" (SY:2652).

**Suspected gaps.** **G-6** (nothing ever deletes a conflict when the local version later wins the
repush ⇒ the count is monotone), **G-7** (`order` adoption writes only the order row; there is no
children snapshot on the conflict row, so `lineIds`/`totalFen` become inconsistent — SY:2669-2673),
G-36 (conflicts are invisible to a replay-only device: M110).

---

# SM-12 — `remotePendingLines`: parent-waiting state

**State variable.** `RemotePendingLine{id (=line id), orderId, row (full remote row snapshot incl.
`record_updated_at`), receivedAt}` (DB:46-60), PK `id`.

**Domain.** Line **absent** | **pending(orderId)** | **applied** (written to `db.lines`, pending row
deleted) | **dropped** (parent tombstoned, or version lost to a newer local/pending version).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M115 | SY:1736-1761 (`applyPlannedChanges`) | a line put whose parent is not usable | `alive = createdOrders.has(id) \|\| parents[i]` **and** `parentQueues[i]?.op !== 'delete'`; if not alive ∧ not `parentTombstones.has` ⇒ `pending.push`; if tombstoned ⇒ `resolved` | `bulkPut(pending)` | inline (apply tx) |
| M116 | SY:1749 | same | `resolved` (alive **or** tombstoned parent) | `bulkDelete(resolved)` | inline |
| M117 | SY:1721-1725 | remote order tombstone in this page | `orderIds.length > 0` | `orders.bulkDelete` + `lines.where(orderId).anyOf().delete()` + `remotePendingLines.where(orderId).anyOf().delete()` | inline |
| M118 | SY:1731 | line deletion | `kind === 'line'` | `remotePendingLines.bulkDelete(set)` | inline |
| M119 | SY:1687-1710 (`drainPendingLines`) | after every apply page (and on the empty page with `drainAll:true`, SY:2326, 2355) | per row: `alive.has(orderId)` ∧ `!queued[i]`; then `resolveRemote('line', local, pending.row.data, record_updated_at) === 'take-remote'` ⇒ put; **always** `done.push(id)` for the non-queued/alive case | `lines.bulkPut(put)`; `remotePendingLines.bulkDelete(done)` | inline |
| M120 | SY:1770-1773 | after the page | `if (await db.remotePendingLines.count() > 10000)` | `appendWarn(...)` + `throw` ⇒ the whole page transaction rolls back | inline (throws) |

Σ SM-12 = 6 sites (M115–M120).

**Atomicity boundary.** M115/M116/M117/M118/M119 all execute inside the single `applyRemoteBatch`
transaction (`SY:1847-1963`), so "line applied" and "pending row deleted" cannot diverge. M120's throw
aborts that same transaction — including the pending rows it just wrote.

**Invariants intended.**
- I12.1 "暂未找到主单的远端明细：持久保留原远端版本，不进入库存/报表" (DB:46).
- I12.2 "父已落库时在同一事务排空待决；本机待推版本始终受 outbox 保护" (SY:1686).
- I12.3 "旧页重放不能替换较新的待决内容" — `compareRemoteLineVersion` (SY:1678-1684) + the filter at
  SY:1857-1859.
- I12.4 "待决容量只保护存储，不允许超限静默丢行" (SY:155).
- I12.5 A pending line blocks whole-order undo: `pending === 0` is required for `canUndo` (SY:1187).

**Suspected gaps.** **G-1** (M120 is a deterministic livelock, not a guard), **G-8** (M119 drops the
remote version even when `keep-local` wins, with no repush), G-37 (pending lines are counted into
`hasMore` forever if the parent never arrives, SY:2724-2727).

---

# SM-13 — Remote order undo snapshots (`remoteOrderUndo`)

**State variable.** `RemoteOrderUndoRow` (ROU:5-18): `orderId` (PK), `capturedAt`, `beforeOrder`,
`beforeLines`, `beforeFingerprint`, `beforeComplete`, `remoteVersionKey`, `remoteOrderLineIds?`,
`remoteOrderTotalFen?`, `afterFingerprint`, `canUndo`, `disabledReason?`.

**Domain.**
- `capturing` — row written with `canUndo=false`, `afterFingerprint=''`, `remoteVersionKey =
  remoteOrderVersionKey(row) | '${orderId}:pending'` (SY:1115).
- `frozen-undoable` — `canUndo=true` ∧ `afterFingerprint≠''`; re-finalization short-circuits (SY:1171-1176).
- `frozen-not-undoable` — `canUndo=false` with a `disabledReason` in {本地旧单明细不完整, 远端订单缺少完整
  明细清单, 明细仍在等待主单同步, 远端订单已删除, 远端明细尚未完整到齐} (SY:1188-1198).
- `evicted` — pruned by retention: newest 20 `canUndo` + newest 100 not (SY:1097-1105).
- absent.

`remoteVersionKey` format: `${id}:${business || updated_at}:${ids===null ? 'legacy' : sortedJson(ids)}`
(ROU:46-58) — so a remote re-write that changes only `updated_at` (push clock) but not the business
time produces the **same** key (deliberate).

### Transition table

| # | site | trigger | guard | effect | tx |
|---|---|---|---|---|---|
| M121 | SY:1108-1151 (`captureRemoteOrderUndo`) | `changedOrders` (SY:1918-1932) before apply | `if (!beforeOrder) return undefined` — locally missing orders get **no** snapshot | reuse if `existing.remoteVersionKey === key` **or** existing is `'${orderId}:pending'` **or** `(!orderRow && !existing.canUndo)`; else new row with `capturedAt = max(now, existing.capturedAt+1)` | inline (apply tx) |
| M122 | SY:1120-1129 | reuse ∧ key differs ∧ `orderRow` present | — | `put({...existing, remoteVersionKey, remoteOrderLineIds, remoteOrderTotalFen})` | inline |
| M123 | SY:1149 | new snapshot | — | `put(row)` with `canUndo:false` | inline |
| M124 | SY:1153-1206 (`finalizeRemoteOrderUndo`) | after apply (SY:1948) and after the whole pass (SY:2389) | no row ⇒ mark changes `canUndo:false` "撤销快照已超过保留范围"; `row.canUndo && row.afterFingerprint` ⇒ **freeze**, only copy to changes; else recompute | `afterFingerprint = orderLineFingerprint(order, lines)`; `canUndo = beforeComplete && order && compareLineSetAndTotal(order, lines, remoteOrderLineIds, remoteOrderTotalFen) && pending === 0`; `put(row)` | inline |
| M125 | SY:1097-1105 (`pruneRemoteOrderUndo`) | after finalize | — | `bulkDelete` everything except newest 20 complete / 100 incomplete | inline |
| M126 | SY:1420 | `restoreLocalSnapshot` order undo succeeded | fingerprints matched (M127) | `remoteOrderUndo.delete(orderId)` | inline |
| M127 | SY:1378-1392 (guard, not a write) | user clicked 撤销 | `change.canUndo!==true \|\| !change.undoVersionKey` ⇒ throw; `undoRows.filter(remoteVersionKey === change.undoVersionKey)` non-empty ∧ `undo.canUndo` ∧ `undo.afterFingerprint`; `!currentOrder \|\| orderLineFingerprint(current) !== undo.afterFingerprint` ⇒ "订单在收到远端改动后又被再次修改，已拒绝撤销" | — | — |
| M128 | SY:1402-1419 | same tx | same | rewrite order + lines, `enqueueInTx` (M034) | inline |
| M129 | SY:1395-1401 (`nextUndoUpdatedAt`) | same | — | `updatedAt = max(now, all involved updatedAt, change.remote.updatedAt) + 1ms` (ROU:60-66) | — |
| M130 | DR:97 / repo.ts:1121 / SR:324 | recovery / clearAllData / reconnect | — | `remoteOrderUndo.clear()` | own |

Σ SM-13 = 10 sites (M121–M130).

**Atomicity boundary.** Capture, apply, finalize and prune all run inside the apply transaction, so
"the order was changed but no undo snapshot exists" is impossible *for changes in this page*. The
second finalize (SY:2389) runs in its own transaction over `[orders, lines, remoteOrderUndo,
remotePendingLines, syncMeta]` — between the page transaction and this one the frozen row can be
stale w.r.t. later pages (see G-19).

**Invariants intended.**
- I13.1 "完整组定稿后冻结 after：旧远端重放不能把用户后来编辑重新授权给旧撤销" (SY:1170).
- I13.2 Undo is authorised by `(canUndo, undoVersionKey, afterFingerprint)` and re-verified against
  the *current* local fingerprint (SY:1385-1392).
- I13.3 `canUndo` requires a complete before-set **and** a complete after-set **and** no pending lines
  (SY:1187) — "否则单回来了、钱却没了" (SY:72).
- I13.4 Retention is bounded (20/100) and pruning keeps the newest by `capturedAt`/`id` (SY:86-90 in
  backup.ts is the analogue; here `capturedAt` order, SY:1098).

**Suspected gaps.** **G-19** (frozen `canUndo` skips the later `pending>0`/order-deleted re-check),
G-38 (capture is skipped entirely for a locally-absent order, so a "restored" order can never be
undone as an order — falls back to `restoreLocalSnapshot`'s generic branch), G-39 (`pruneRemoteOrderUndo`
sorts by `capturedAt` only; two snapshots for the same order are not deduped, SY:1098).

---

# SM-14 — Module-level in-memory sync flags

**State variables.** `runLeases : WeakMap<SyncConfig, SyncLease>` (SY:465), `runProtocols :
WeakMap<SyncConfig, SyncProtocol>` (SY:466), `controllers : Map<SyncLease, AbortController>` (SC:37),
`recordColumnMissing` (SY:629), `schemaColumnMissing` (SY:630), `lastRepushAt : Map<string,number>`
(SY:1055), `memory : Map<string, Memory>` (SR:39).

**Domain.**
- `recordColumnMissing ∈ {false,true}` — monotone within a tab; set by a push 400 (SY:713-714) or a
  pull error (SY:2120); reset only by `__resetSyncFlagsForTest` (SY:1068-1072). Effect: pull `select`
  switches to `PULL_COLUMNS_LEGACY` (SY:2110) and push drops `record_updated_at` (SY:687).
- `schemaColumnMissing` — same, drops `schema_version` (SY:648, 690).
- `runLeases[cfg]` — set at the start of one `syncNow` and **deleted in `finally`** (SY:2739); read by
  the default-argument of `rest()`, `fetchRemoteRows`, `writeRunMarkers`, `pullOnce`.
- `runProtocols[cfg]` — set after negotiation (M018), never deleted (WeakMap GC only).
- `lastRepushAt[key]` — 30 s throttle window; only set after a successful enqueue (SY:1503-1505);
  pruned when `size >= 500` (SY:1463-1468).

### Transition table

| # | site | trigger | guard | effect |
|---|---|---|---|---|
| M131 | SY:629/630 | module init | — | both `false` |
| M132 | SY:713-714 | `postPayload` rejected with `PGRST204` naming the column(s) | `missing ∈ {record,schema,both}` ∧ the flag actually changed | set the flag(s); `warnDegraded` once; retry with stripped payload (SY:718-719) |
| M133 | SY:2120 | `fetchRemoteRows` GET failed | `!recordColumnMissing && pullRecordColumnMissing(e)` | `recordColumnMissing=true`; retry with legacy columns |
| M134 | SY:1055/1505 | `repushLocalVersions` enqueued | per-key throttle not hit ∧ `rows < 200` | `lastRepushAt.set(key, now)` |
| M135 | SY:1463-1468 | every repush pass | `lastRepushAt.size >= 500` | delete entries older than 30 s |
| M136 | SY:2709/2739 | `syncNow` | — | `runLeases.set(cfg, lease)` / `delete` in `finally` |
| M137 | SY:489 | negotiation | — | `runProtocols.set(cfg, cap)` |
| M138 | SY:1068-1072 | tests only | — | reset all three flags |

Σ SM-14 = 8 sites (M131–M138).

**Invariants intended.** The flags are pure caches for degraded servers: "已确认远端缺列后，后续批次直接从
payload 里省掉，避免每次都先撞一次 400" (SY:686). `runLeases` is per-config so concurrent `syncNow`
calls for different configs cannot borrow each other's lease.

**Suspected gaps.** G-26 (`runProtocols` set outside its transaction), G-40 (a transient 400 that
merely *mentions* a column name latches the degraded mode for the whole tab lifetime — SY:633-641
requires `PGRST204`, and SY:2025-2034 accepts loose text matches like `does not exist`).

---

# SM-15 — UI sync status (`useSync` + `SyncPanel`)

**State variables** (useSync.ts). `configured, online, syncing, pending, last, error, remoteChanges`
(175-181); `initialSync : 'idle'|'running'|'done'` (187-189); `pulledCount` (190);
`initialPending : ref<boolean>` (192); `deferredLines`, `hasMore` (193-194); `downloadedOrders : ref`
(195); `changesRef` (196); `busy : ref` (199); `backoff : ref` (200); `retryTimer : ref` (201).

**Domain / transitions.**

| # | site | trigger | guard | effect |
|---|---|---|---|---|
| M139 | useSync:275-284 | `syncNow(silent)` | `await completeRecoveryCleanup()`; `if (!cfg \|\| control.paused \|\| control.maintenance) return` | `configured = !!cfg && !paused`; `error = paused ? reason : lastSyncError()` |
| M140 | useSync:285-288 | same | `!navigator.onLine` | `online=false`, return |
| M141 | useSync:289-291 | same | `busy.current` | `busy=true`, `syncing=true` (single-flight) |
| M142 | useSync:297-301 | before `runSync` | `isInitial = initialPending.current` | `initialSync='running'`, `pulledCount=0` |
| M143 | useSync:303-313 | `runSync` resolved | — | `error=null`, `deferredLines`, `hasMore`, `backoff=0`, clear retry timer, `reportImpact(impact)` |
| M144 | useSync:314-336 | `isInitial` | `!result.hasMore` ⇒ `initialSync='done'`; `downloadedOrders>0` ⇒ toast after 900 ms | `initialPending.current = result.hasMore` |
| M145 | useSync:338-352 | `runSync` rejected | `isInitial ⇒ 'idle'`; `navigator.onLine && !control.paused && shouldRetrySyncError(e)` | `backoff = nextBackoff(backoff)`; `retryTimer = setTimeout(syncRef, backoff)` |
| M146 | useSync:353-357 | finally | — | `busy=false`, `syncing=false`, `refresh()` |
| M147 | useSync:363-410 | event wiring | `yh-sync-wanted` debounced 700 ms; 10 s interval skipped when `retryTimer` set or hidden/offline | triggers `syncNow(true)` |
| M148 | useSync:377-384 | `yh-sync-config` | — | clear retry timer, re-read `initialSyncPending()`, `downloadedOrders=0`, `refresh()`, `syncNow` if config present |

Σ SM-15 = 10 sites (M139–M148).

`SyncPanel` adds a *presentation* machine: `editing` (SyncPanel:34, 101, 131, 163, 184),
`busy`/`gate` (41, 68-78), `previewOpen` (45), `preview`/`previewStale`/`previewError` (46-49, 146-149,
167-170), `choices` (47), and the derived `paused` (51), `needsReconnect = paused && reason !== 'user'`
(52), `choicesComplete` (54). Its guard `if (gate.current || blockedRef.current) return` (69) is the
only thing serialising the user's clicks, and `locked = busy || blocked` (50) disables every button
including the "暂不接入" escape (343, 175). `SettingsPage` clear flow: `clearStep : 0|1|2|3` (686) with
`confirmClearStep` (782-799), `retryClear` (801-811), `cancelClearStep` (814-819) — a 3-step wizard
whose step 3 is the only one that performs the destructive action, and whose "cancel" at step 3 is
labelled 不清了（保留数据）(997).

**Atomicity boundary.** None — all of it is React state. The only cross-boundary effects are the
`localStorage` reads (which are also written by SM-4..SM-8) and the `completeRecoveryCleanup()` call
at the top of `syncNow` (useSync:277), which means **a UI-driven sync can complete a pending recovery
cleanup before the row-level sync checks whether it is paused**.

**Invariants intended.** I15.1 single in-flight sync per tab (`busy`, useSync:289).
I15.2 "首轮失败会退回 idle 并保留标记，下次重试仍然是「下载历史」" (useSync:294-296).
I15.3 non-`SyncControlError` failures are retried, control errors are not (`shouldRetrySyncError`,
useSync:55-57).
I15.4 the paused reason is surfaced verbatim as `error` (useSync:209).

**Suspected gaps.** G-41 (`busy` is per-hook-instance; two mounted roots can run two `syncNow`s — the
DB-level lease is the only real mutex), G-42 (the 10 s timer keeps calling `syncNow` while
`needsReconnect`, which returns after two IDB reads every 10 s forever), G-43 (`error` is set from the
control reason but `lastSyncError()` can overwrite it — useSync:209 vs 304).

---

# Cross-cutting invariants

- **CT-1 (durable-before-network, outbound).** An outbox row is deleted only after the server
  acknowledged the exact revision that was sent: SY:743-749; SRC:137-143.
- **CT-2 (durable-before-network, inbound).** The pull cursor moves only after the page has been
  applied *and* the lease re-checked: SY:2370-2372 (comment), `writeRunMarkers` SY:497-502.
- **CT-3 (local-first).** `paused` never blocks local business writes; only `maintenance` does:
  `assertWritable` SC:72-77, used at repo.ts:50/52, merge.ts:130/135, SY:1377/1439/1455/2655.
- **CT-4 (guard is co-transactional).** Every business write transaction that can race a maintenance
  run must include `db.syncMeta` and re-assert inside the transaction: SC:35-36, repo.ts:51,
  DR:90-93, merge.ts:131-135, SY:1849 + 1851.
- **CT-5 (one lease at a time per DB).** `ownerId ≠ null ∧ expiresAt > now` ⇒ `SYNC_BUSY`
  (SC:113, 108). Enforced by a single-row `rw` transaction, so it holds across tabs.
- **CT-6 (generation is the invalidation token).** `pause` (SC:83) and maintenance acquire (SC:117)
  are the only bumpers; `matches` requires equality (SC:54); `resume` requires an expected value
  (SC:96); the reconcile baseline and the reconnect preview both pin a generation (SRC:47, SR:259, 282).
- **CT-7 (epoch binds the queue to the ledger generation).** Outbox rows carry `(scope, clearEpoch)`
  at enqueue time (OB:94-97) and are rejected at push (SY:730-731) and at baseline freeze (SRC:75-76).
- **CT-8 (clear is absolute and self-healing).** A marker change resets the watermark and drops
  pre-clear queued writes (SY:2218-2241); the clear's own tombstones must not be reported as peer
  deletions (SY:1976-1981, 2319, 2476).
- **CT-9 (idempotent application).** Every inbound operation is `bulkPut`/`delete` keyed by remote id
  (SY:1722-1767); duplicates are absorbed (SY:2404-2405); equality is always decided by
  `canonicalJson` (canonical.ts:14-23) in both the conflict and the repush directions (SY:1079-1082,
  syncResolve.ts:44-50).
- **CT-10 (identity is local-only).** `deviceId/deviceName/operatorSelf/operatorA/operatorB` never
  enter the outbox (OB:24-29, 54, 70), never appear in a pull (SY:587, 1313, 1350, 1575, 1639), and are
  re-applied after any replacement (DR:17-20, 94, 108) and in merge (merge.ts:16-29, 192).
- **CT-11 (pending-line isolation).** A line whose parent is absent never reaches `db.lines`
  (SY:1742-1743); it lives only in `remotePendingLines` (DB:46) and blocks whole-order undo (SY:1187).
- **CT-12 (undo must be re-authorized at click time).** Capability is `(canUndo, undoVersionKey,
  afterFingerprint)` and is re-verified against the live local state (SY:1378-1392, M127).
- **CT-13 (one writer per syncMeta key family).** `state` ← SC; `sync-binding` ← SY/SR;
  `protocol:*` ← SP; `clear:*` ← SP; `recovery-pending` ← DR; `reconnect-*` ← SR/SRC;
  `clear-local-complete:*` ← DR. Violations are only through the shared table, not through key overlap.
- **CT-14 (no network inside an IDB transaction).** Stated at SRC:55 and SP:296-297 and respected
  everywhere except that `prepareReconnect`'s snapshots (SR:250-251) and `confirmReconnect`'s re-read
  (SR:284-287) are network calls made between transactions, not inside them.

# Suspected gaps

Ordered by expected damage. `[H]` = directly readable from the code, `[M]` = needs two paths to
interleave, `[L]` = needs an unusual environment.

**G-1 [H] — `remotePendingLines` overflow is a deterministic livelock, not a guard.**
`applyPlannedChanges` inserts pending rows and *then* checks `count() > 10000` (SY:1770-1773) and
throws. The throw rolls the page transaction back (it is inside `SY:1847-1963`), so the inserts that
pushed the count over the limit never commit: the count stays under the limit, every retry re-inserts
the same rows, and every sync round fails at the same page. The cursor is never advanced because the
throw precedes `writeRunMarkers` (SY:2371-2372). The comment (SY:155) intends "fail this page, never
silently drop"; the actual effect is "fail every page forever" once `pending + pageInserts > 10000`.
`sync.ts:1770-1773`.

**G-2 [H] — a stale `reconnect-baseline` bricks sync *and* disables clear detection.**
`validateBaseline` requires `row.generation === lease.generation` (SRC:47), and `syncNow` always calls
`pushReconnectBaseline` (SY:2721), which rethrows (SRC:52/91) ⇒ every sync fails. In parallel,
`resolvePullStart` returns early whenever a baseline row exists (SY:2223) ⇒ the clear-marker probe is
skipped, so a subsequent cloud clear is never noticed. Any generation bump after `confirmReconnect`
(`saveSyncConfig`'s `pause('user')` SY:249, `clearSyncConfig` SY:260, `negotiateProtocol` stale SY:485,
a restore's `runMaintenance` DR:118/SC:117) leaves the row behind with an old generation, and the UI
offers the preview button only when `reason !== 'user'` (SyncPanel:52, 271/311) — after
`saveSyncConfig` the reason is `null`, so there is **no UI path** to write a fresh baseline.
`src/db/syncReconcile.ts:46-52`, `src/db/sync.ts:2221-2223`, `src/db/sync.ts:2717-2722`,
`src/ui/SyncPanel.tsx:52`.

**G-3 [H] — recovery cleanup deletes whatever marker it finds, so an old cleanup can delete a newer recovery's marker.**
The comment (DR:37-40) claims the shared `syncMeta` transaction prevents "旧清理删掉新恢复的标记", but
`completeRecoveryCleanup` never compares `generation`/`token`; it just `pending.get(KEY)` and
`pending.delete(KEY)` (DR:43, 48). `token` is written (DR:110) and never read. A cleanup that begins
before a second `recoverLocal` writes marker B (M076) can delete B, after which B's
`localStorage['yh-sync-disabled']='1'` and cursor removal never run — the app comes back up with a
replaced ledger and stale cursors. `src/db/dataRecovery.ts:41-49` vs `:110`.

**G-4 [H] — the pre-clear outbox drop is not atomic with the clear mark; a crash resurrects cleared data.**
Order in `resolvePullStart`: `setClearedMark(mark)` + cursor reset (SY:2232) → `dropOutboxQueuedBefore`
(SY:2235, own transaction SY:2252). If the app dies (or `dropOutboxQueuedBefore` throws) between them,
the next round sees `mark === clearedMark()` (SY:2228) and never drops the queue again; `pushOutbox`
(SY:2722) then uploads the pre-clear edits the H1 ordering exists to suppress, and the pull keeps them
as live rows. `src/db/sync.ts:2229-2240`.

**G-5 [M] — the daily replay does not inherit `suppressRemoved`, so a clear looks like a peer deletion.**
The incremental pass gets `suppressRemoved: clearedThisRound` (SY:2476) and the in-loop detector
(2336-2345) only fires when `mark !== clearedMark()` — on a clear discovered by `resolvePullStart` the
mark is already equal, so `suppressRemoved` stays `false`. `dailyReplay` passes no `suppressRemoved` at
all (SY:2417-2421). If the incremental pass was capped before reaching some tombstones, the replay
deletes them and `collectRemoved` (SY:1343-1360) reports "另一台手机删掉了…", complete with an
undo button, letting the user resurrect data they themselves cleared. `src/db/sync.ts:2319`,
`:2336-2345`, `:2413-2421`, `:2472-2478`.

**G-6 [H] — conflict rows are never cleared when the conflict resolves.**
`conflicts` is deleted only by using the remote version (SY:2675) or by a wholesale clear
(DR:96, repo:1120, SR:322). A `keep-local` decision repushes the local version (SY:1610-1616), the
cloud converges, but the row stays, so 设置页「待核对 N 条」 is monotone. `src/db/sync.ts:1786-1798`,
`:2675`.

**G-7 [H] — adopting a remote `order` version does not restore its lines.**
`adoptRemoteConflict` writes exactly one row (`TABLE_BY_KIND[kind].put`, SY:2670) and `SyncConflictRow`
carries no child snapshot (DB:29-44), so after 用云端 on an order the local `lines` still belong to the
old version while `lineIds`/`totalFen` come from the remote — `order.lineIds` no longer enumerates
existing lines, which breaks `compareLineSetAndTotal` (ROU:29-44) and any report that sums lines.
`src/db/sync.ts:2669-2673`.

**G-8 [M] — `drainPendingLines` discards the remote version even when the local one wins, with no repush.**
`done.push(pending.id)` runs unconditionally for a row whose parent is alive and whose own outbox entry
is absent (SY:1700-1707); only a `take-remote` decision writes the line (SY:1702-1703). If
`resolveRemote` returns `keep-local`/`conflict`, the pending row is deleted and the remote line is
never applied, never repushed (repush candidates are only collected in `planRemoteChanges`,
SY:1615), so the two devices stay diverged until some other round happens to include that line.
`src/db/sync.ts:1687-1711`.

**G-9 [M] — an inbound line can be grafted onto an order that has a queued local revision.**
The parent check is existence + "not queued for delete" (SY:1742-1743, 1695): a parent that exists
locally *and* has an outbox `upsert` is considered `alive`, so the incoming line is written immediately
(1765) even though the order's own local revision will be pushed with a different `lineIds`/`totalFen`.
Nothing on the inbound path reconciles `sum(lines) === order.totalFen` or `line.id ∈ order.lineIds`;
that invariant is only checked for undo snapshots (ROU:29-44). `src/db/sync.ts:1736-1765`.

**G-10 [M] — a pause between POST success and ack duplicates the push with a newer `updated_at`.**
`postWithSchemaFallback` returns, then the ack transaction re-asserts the lease (SY:741). If paused or
expired in between, the ack throws, the rows stay queued, and the next round re-sends them with
`updated_at = Date.now()` (SY:682). Server-side `merge-duplicates` absorbs the payload, but the
watermark moves under every other device's cursor, and `record_updated_at` is recomputed from the
*current* local record (SY:688) — so a retry can ship a newer body than the one the user thought was
in flight. `src/db/sync.ts:739-751`.

**G-11 [M] — the cursor advances past rows skipped because a local outbox row exists.**
Rows whose `kind:recordId` is in the outbox are filtered out of `active` (SY:1853-1856) before planning,
yet the page's cursor still advances (SY:2371). If the corresponding push later fails permanently
(schema error, user disables sync, `SYNC_BUSY` loop), the remote change is silently lost locally and
only a full replay (daily or post-clear) will revisit it. `src/db/sync.ts:1853-1856`, `:2371`.

**G-12 [M] — the composite cursor is written as two independent `setItem`s, so a crash can tear it.**
`setLastPullCursor` writes `ts` then `id` (SY:290-291) with no atomicity. A crash between them leaves
`(newTs, oldId)`; because `nextCursor` guarantees `id` only increases *within* one `ts` (SY:2091), the
stale `id` can be larger than the true tail id, and the `or=` predicate (SY:2058-2061) then excludes the
rows with ids between them for that millisecond. Recovery only via a replay pass.
`src/db/sync.ts:289-292`, `:2081-2093`.

**G-13 [M] — the lease expires under background-tab timer throttling.**
`LEASE_MS = 30_000` with a `HEARTBEAT_MS = 10_000` `setInterval` (SC:6-7, 153-158). A hidden tab is
throttled to ~1 timer/minute, so two missed heartbeats are enough for `matches` to fail (SC:55) and for
the next heartbeat to abort the run (SC:155-157). The current page has already been applied and its
cursor persisted (SY:2371-2372), so the abort costs a full retry; if it happens between `bulkPut` and
`saveConflicts` the transaction rolls back consistently, but if it happens after the apply transaction
and before the post-pass `finalizeRemoteOrderUndo` (SY:2387-2390) the undo capability for that pass is
left `canUndo:false` until the next page touches the same order. `src/db/syncControl.ts:6-7`,
`:53-57`, `:131-137`.

**G-14 [M] — abort controllers are per–`SyncCoordinator` instance, so a cross-tab pause is only noticed at the next in-transaction assert.**
`controllers` is an instance field (SC:37) and `abortOlder` only walks that map (SC:59-63). A `pause`
performed by another tab (a second window of the same PWA) bumps the shared row but cannot abort this
tab's in-flight fetch; the run continues until it enters a transaction that calls `assertLeaseCurrent`
(SY:1851, 2388, DR:93/113) — up to one full page of work (500 rows) plus any HTTP time.
`src/db/syncControl.ts:37`, `:59-63`.

**G-15 [H] — `clearCloud` (RPC only) permanently blocks future syncs.**
`clearCloud` calls `clearLedgerRpc` and returns the receipt without `finishClearOperation` and without
clearing local data (SY:2749-2755). The `clear:<scope>` row stays `confirmed`, and `syncNow` hard-throws
whenever `pendingClear` is set (SY:2713). Every later round fails with
"清空操作结果待确认…". The function has no caller today, but it is exported API.
`src/db/sync.ts:2713`, `:2749-2755`, `src/db/syncProtocol.ts:299-309`.

**G-16 [M] — `saveSyncConfig` allows a ledger switch on a v2 server without a reconnect preview.**
The pre-check only refuses when the *old* config exists, the scope differs and `!cap.ledgerScoped`
(SY:241-243). On a v2 ledger-scoped server the new URL/key are written to localStorage (SY:251-253) and
`resumeSync` runs (255); the next `negotiateProtocol` then sees `binding.scope !== scope` and responses
with `pauseSync` + `disabled='1'` (SY:484-488) — after the user's config was already committed, with a
queue full of rows stamped for the old ledger. `src/db/sync.ts:237-256`, `:474-488`.

**G-17 [M] — `confirmReconnect` commits the DB before writing the config.**
The transaction (SR:290-337) commits, then `memory.delete` (339) and three `localStorage.setItem`
(341-343) run outside any guard, then `resumeSync` (348). If a `setItem` throws (quota, denied
storage, private mode), the DB now holds the new `sync-binding`, the cleared/rebuilt tables and a
frozen baseline, while `getSyncConfig()` still returns the **old** scope; `getSyncConfig()` is what
`syncNow` uses (SY:278, useSync:278) so the run aborts in `negotiateProtocol` as stale and the app is
paused. `src/db/syncReconnect.ts:337-349`.

**G-18 [M] — `resumeSync` does not verify ownership, fence, or clear the lease fields.**
M003 only checks `maintenance` and `generation`. Called while another tab holds a non-maintenance lease
(`ownerId ≠ null`), it flips `paused` to false and leaves the lease in place; the holder's `matches`
still passes (`(lease.maintenance || !row.paused)` — SC:56), so a "resume" that the user believes
re-enabled sync silently succeeds even though a *different* generation's work is mid-flight.
`src/db/syncControl.ts:92-101`.

**G-19 [M] — the frozen `canUndo` is not re-validated when a later page changes the same order.**
`finalizeRemoteOrderUndo` returns early when `row.canUndo && row.afterFingerprint` (SY:1171-1176), so
the `pending === 0` and order-exists conditions baked in at SY:1187 are never re-checked. If a later
page deletes the order (tombstone) or adds a pending line for it, the change still advertises
`canUndo:true` with the old `undoVersionKey`; the click then always fails at SY:1390-1392
("订单在收到远端改动后又被再次修改"). `src/db/sync.ts:1153-1206`, `:1378-1392`.

**G-20 [M] — the reconnect preview reads local state without any lease, and the reconcile baseline reads the outbox without one.**
`readLocal` (SR:92-94) opens a plain `r` transaction on the business tables + outbox with **no
`assertLease`** and no pause assertion; the pause it relies on was written two awaits earlier (SR:241).
Similarly `pushReconnectBaseline`'s first snapshot does assert (SRC:61) but the second phase (SRC:87-99)
asserts too, so this one is mostly covered; the preview path is not. A business write that lands
between SR:241 and SR:251 changes `local.serial` and the user reviews a stale diff — caught later at
SR:293, but only after the choices were made. `src/db/syncReconnect.ts:236-266`.

**G-21 [M] — post-transaction side effects run outside the batch's atomicity.**
`refreshClosedSummariesAfterOpeningStock` runs after the apply transaction commits (SY:1966-1970,
guard `await assertLease` only at 1968); a crash there leaves the opening-stock summary replay
incomplete while the batch and the pull cursor are already durable. The same shape exists for
`refreshClosedSessionSummaryAfterRemoteUndo` (SY:1423-1425, reported to the UI as
`sessionSummaryUpdated === false`). `src/db/sync.ts:1966-1970`.

**G-22 [L] — a single stuck pending line pins "initial sync incomplete" forever.**
`deferredLines > 0` ⇒ `hasMore` (SY:2725) ⇒ `LS.initialPending='1'` is written on every round (SY:2731),
and `initialSyncPending()` includes `Boolean(lastReplayCursor)` (SY:2700). The UI therefore keeps
reporting 正在下载历史 (useSync:187-189, 317-318) for a ledger where exactly one orphan line will never
find its parent. `src/db/sync.ts:2699-2701`, `:2724-2733`, `src/ui/useSync.ts:317-318`.

**G-23 [L] — a clear resets the incremental cursor but not the replay resume cursor.**
`resolvePullStart` writes `{ts:0,id:''}` for `last-pull` (SY:2231-2232) and leaves
`last-replay-cursor` untouched; `dailyReplay` then starts from the stale resume point (SY:2415-2417) and,
if that pass completes, sets today's date (M050) without having scanned `[0, resume.ts)`. The region is
normally covered by the incremental pass, but if that pass is capped the two ranges can leave a hole
until the next incremental round. `src/db/sync.ts:2229-2232`, `:2413-2437`.

**G-24 [L] — legacy outbox rows re-enqueued between the reconcile snapshot and the ack are not deleted.**
The ack predicate for a row without `revision` requires `row.revision === undefined` (SRC:141-142 and
SY:747-748). If the same record is written again during the HTTP round-trip, `enqueueInTx` assigns a
`revision`, the ack skips it, but the server already applied the older payload — the new revision is
then pushed again (correct) and the *old* one is lost (also correct), so this is benign for data but
makes "acked ⇒ removed" false, which a TLA+ ack invariant would need to weaken.
`src/db/syncReconcile.ts:137-144`, `src/db/sync.ts:743-749`.

**G-25 [L] — `fence` carries no information the rest of the code uses.**
It is bumped on every acquire (SC:116), compared only for identity in `release`/`matches` (SC:55, 142),
and never persisted into a lease that outlives the process. Its only distinct role is to make a
`release` from a *previous* acquisition by the same `ownerId` impossible — which `ownerId`'s UUID
already guarantees. A spec can model `ownerId` alone without losing reachable behaviour.
`src/db/syncControl.ts:7`, `:116`, `:142`.

**G-26 [L] — `runProtocols` is set outside the transaction that persists it.**
M016/M017 commit together, then M018 sets the in-memory map (SY:489). A `pushOutbox` between 483 and 489
would read `undefined` and build a v1 payload (`clear_epoch` omitted, `on_conflict=id`) against a v2
ledger. Reachable only if `assertLease`-passing code interleaves, which today it cannot (single
`syncNow` per tab), but the ordering is unguarded. `src/db/sync.ts:474-489`, `:653-661`, `:691`.

**G-27 [M] — an `op=upsert` outbox row whose business row vanished is uploaded as a tombstone.**
`deleted: row.op === 'delete' || !local` (SY:684) means a row enqueued by `enqueueAllLocal`/merge for a
record that was later hard-deleted locally (e.g. `clearAllData` without clearing the outbox first, or a
restore that skipped the queue) will delete that record on every other device. The tombstone is
indistinguishable from a deliberate delete downstream (`isClearMarkerRow` aside).
`src/db/sync.ts:674-685`.

**G-28 [L] — `yh-sync-warn` is one blob with five writers and prefix-based rewriting.**
`appendWarn`/`replaceWarnByPrefix`/`clearWarnByPrefix` (SY:387-422) read-modify-write a single
`localStorage` value with no locking; concurrent tabs lose entries, and the 20-line cap can evict a
真正要看的非法行 (the stated purpose, SY:379). `src/db/sync.ts:369-422`.

**G-29 [L] — `finishClearOperation` runs before the completion marker is deleted.**
SY:2771 then 2772. A crash between them leaves `clear-local-complete:<scope>` pointing at a finished
operation; a later clear with a new `operationId` overwrites it (SY:2765), so the row is harmless, but
the spec must not assert "completion marker present ⇒ clear row present".
`src/db/sync.ts:2768-2773`.

**G-30 [L] — `completeRecoveryCleanup` runs after the replacement transaction with no lease re-check.**
DR:115 is outside the `assertLeaseCurrent` at DR:113; a lease lost in that window still gets its
`localStorage` side effects applied and the marker deleted. `src/db/dataRecovery.ts:113-116`.

**G-31 [L] — `recovery-pending.token` is dead state.**
Written (DR:110) and never read; only presence is tested (DR:43). Modelled state can drop it.
`src/db/dataRecovery.ts:11-15`, `:43`, `:110`.

**G-32 [M] — `confirmReconnect` deletes `recovery-pending` without running the cleanup it guards.**
SR:334 removes the marker inside the reconnect transaction, so a pending
"set `yh-sync-disabled` and drop cursors" obligation is silently discharged; SR:344-347 compensates for
most keys but not for `yh-sync-known-ids` (so pre-restore "seen ids" survive, and post-restore rows can
be classified as 复活) and not for `yh-sync-warn`. Deliberate for the enable path, but the invariant
"marker present ⇒ cleanup not yet done" is broken by design here.
`src/db/syncReconnect.ts:333-347`, `src/db/dataRecovery.ts:21-25`.

**G-33 [M] — a `resumeSync` failure strands the confirmed preview.**
`memory.delete(preview.token)` at SR:339 precedes `resumeSync` (348). If `resumeSync` throws (e.g. a
concurrent maintenance acquire set `maintenance=true`), the caller's catch sets `previewStale`
(SyncPanel:166-170) and the user must re-run `prepareReconnect` — but the DB has already been rewritten
and the outbox replaced, so "重新预览" produces a snapshot against an already-merged local state.
`src/db/syncReconnect.ts:339-349`, `src/ui/SyncPanel.tsx:165-171`.

**G-34 [L] — abandoning a preview leaves a non-`user` pause with no self-service exit except re-preview.**
`prepareReconnect` pauses with reason `'Reconnect confirmation required'` (SR:241) and never writes
`yh-sync-disabled`; `useSync` keeps calling `syncNow` every 10 s (useSync:395-398), which returns after
two IDB reads. The only way back is the preview button, which renders only because
`needsReconnect = paused && reason !== 'user'` (SyncPanel:52). If the config is then cleared
(`clearSyncConfig`, SY:258-272) the reason stays non-`user`, so the button remains but `config()` is
empty and `prepare` refuses (SyncPanel:79-85). `src/db/syncReconnect.ts:241`,
`src/ui/SyncPanel.tsx:52,79-85`.

**G-35 [M] — `prepareReconnect` reads the control row, then pauses; the pause may lose a race.**
SR:240 reads, SR:241 pauses in a second transaction. A `syncNow` that acquired a lease in between is
aborted only via `abortOlder` (generation bump) and only at its next transaction; the preview's
`localSnapshot` is then taken with no lease (G-20), so the diff can include rows the aborted run
applied after the user pressed the button. `src/db/syncReconnect.ts:240-251`.

**G-36 [L] — a replay-only device cannot record new conflicts.**
M110 throws away `plan.conflicts` on replay rounds (SY:1935), and the incremental pass only covers the
5-minute overlap plus whatever is above the watermark. A conflict older than the overlap that is first
observed during a replay is therefore never recorded. `src/db/sync.ts:1934-1935`.

**G-37 [L] — `pruneRemoteOrderUndo` keys on `capturedAt`, not on `orderId`.**
`captureRemoteOrderUndo` can create a second row for the same order (new `remoteVersionKey`,
`capturedAt = existing+1`, SY:1133-1149) and pruning only trims by count (SY:1097-1105), so multiple
snapshots per order coexist until eviction; `restoreLocalSnapshot` disambiguates by
`remoteVersionKey` (SY:1381-1383), which is why it works — but the table is not a function of
`orderId`. `src/db/remoteOrderUndo.ts:5-18`, `src/db/sync.ts:1097-1105`.

**G-38 [L] — no undo snapshot exists for a locally-absent order.**
`captureRemoteOrderUndo` returns `undefined` when `db.orders.get(orderId)` is empty (SY:1113), so a
"restored" order (peer un-deleted, or brought back by a clear) can only be undone through the generic
`restoreLocalSnapshot` branch (SY:1433-1447) or `voidOrder` (useSync:168), never as a complete order
with its lines. `src/db/sync.ts:1108-1114`.

**G-39 [L] — `error` can be overwritten by a stale `lastSyncError()` after a successful round.**
`refresh()` reads `control.paused ? reason : lastSyncError()` (useSync:209) and runs in `finally`
(useSync:356) after `setError(null)` (304); `syncNow` only removes `LS.error` at the very end of a
successful round (SY:2735), and `refresh` is awaited after that, so the ordering holds — but any
`refresh()` triggered from an unrelated event (the 10 s timer does not call it, `yh-sync-config` does
not either) reads a value the UI has already cleared. Low impact, but a spec on the UI `error` state
needs the precedence rule "paused reason overrides". `src/ui/useSync.ts:204-210`, `:303-313`, `:356`.

**G-40 [L] — degraded-column flags latch on a loose text match.**
`pullRecordColumnMissing` accepts `does not exist` / `schema cache` / `42703` as long as the message
also mentions `record_updated_at` (SY:2025-2034), and the flag is then permanent for the tab (only
`__resetSyncFlagsForTest` clears it). A proxy/gateway error echoing the query string would degrade
pulls to the legacy column set for the rest of the session.
`src/db/sync.ts:629-630`, `:2025-2034`, `:2118-2122`.

**G-41 [L] — the UI single-flight is per hook instance.**
`busy` is a `useRef` inside `useSync` (useSync:199); two mounted roots (or two tabs) each call
`syncNow`, and the only real mutex is the DB lease (`SYNC_BUSY`, SC:113/109). A second call while the
first holds the lease fails with `SYNC_BUSY`, which `shouldRetrySyncError` classifies as *not*
retriable (useSync:55-57, `SyncControlError`), so no backoff is scheduled and the round is skipped.
`src/ui/useSync.ts:55-57`, `:199`, `:289-291`.
