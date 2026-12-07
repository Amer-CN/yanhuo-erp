# Implicit state machines — `repo.ts` / `sessionLogic.ts` / `calc.ts` / record UI

Branch `opening-stock-carryover`, commit under analysis = worktree HEAD.
Read-only survey. Every claim below is tied to a `file:line` from that worktree.

Files fully read for this survey:

| File | Lines |
| --- | --- |
| `src/db/types.ts` | 199 |
| `src/db/repo.ts` | 1131 (fully) |
| `src/db/sessionLogic.ts` | 79 (fully) |
| `src/db/calc.ts` | 550 (fully) |
| `src/db/outbox.ts` | 128 (fully) |
| `src/db/db.ts` | 147 (fully) |
| `src/db/syncControl.ts` | 214 (fully) |
| `src/db/util.ts` | 92 (fully) |
| `src/db/dataRecovery.ts` | 119 (recovery path only) |
| `src/db/merge.ts` | 213 (session/order merge path only) |
| `src/ui/useRecordDraft.ts` | 520 (fully) |
| `src/ui/recordDraft.ts` | 223 (fully) |
| `src/ui/RecordEditor.tsx` | 637 (fully) |
| `src/ui/CloseSessionFlow.tsx` | 177 (fully) |
| `src/ui/CloseSessionSheet.tsx` | 220 (fully) |
| `src/ui/pages/RecordPage.tsx` | 463 (fully) |
| `src/ui/pages/StockPage.tsx` | 619 (fully) |
| `src/ui/pages/PurchasePage.tsx` | 528 (fully) |
| `src/ui/pages/HistoryPage.tsx` | 348 (fully) |
| `src/ui/pages/ReportPage.tsx` | 1177 (fully) |
| `src/App.tsx` | 443 (fully) |
| `src/ui/AppShell.tsx` | editor routing + props (600–760, 1000–1080) |
| `src/ui/useSync.ts` | undo dispatch (120–175) |

Note on filenames: the request listed `src/ui/pages/ReportsPage.tsx`; the actual file is
`src/ui/pages/ReportPage.tsx` (singular). There is no `src/ui/useRecordDraft.tsx` — the hook is
`src/ui/useRecordDraft.ts`.

Convention: `⊥` = field absent (`undefined`, not `false`/`0`). `T(n)` = transition row n in the
machine's table. Confidence: **H** = directly readable from code; **M** = requires a specific
interleaving/external input; **L** = requires corrupt or hand-edited data.

---

# 0. Index

| # | Machine | State variable(s) | Primary site | Rows |
| --- | --- | --- | --- | --- |
| SM-1 | Session.status | `Session.status`, `closedAt`, `closedBy` | `repo.ts:683`, `712`, `379`, `963` | 15 |
| SM-2 | Session summary snapshot | `Session.summary`, `updatedAt` | `repo.ts:691`, `758`, `810` | 15 |
| SM-3 | Patch counter | `Session.patchedCount` | `repo.ts:764`, `663` | 7 |
| SM-4 | Order void flag | `SalesOrder.voided` | `repo.ts:1034`, `1048` | 6 |
| SM-5 | Order↔Session binding & edit window | `SalesOrder.sessionId`, guard on `session.status` | `repo.ts:549`, `587`, `626`, `737` | 8 |
| SM-6 | Batch origin / effective-time gate | `Batch.origin`, `Batch.createdAt` | `repo.ts:229`, `calc.ts:59` | 6 |
| SM-7 | Batch remaining & deletability | derived `batchRemaining` | `calc.ts:146`, `repo.ts:313` | 5 |
| SM-8 | Adjustment sign/type | `Adjustment.qtyBase`, `.type` | `repo.ts:1065` | 5 |
| SM-9 | Product lifecycle | `Product.archived`, `.sample` | `repo.ts:140`, `165`, `187` | 4 |
| SM-10 | Stock quantity (derived, signed) | `inventoryMap` | `calc.ts:15` | 3 |
| SM-11 | Editor mode | `EditorState.mode`, `.saveBlockedReason` | `AppShell.tsx:668`, `App.tsx:274` | 8 |
| SM-12 | Record draft (line + storage) | `RecordDraft`, `RecordLineDraft.{unit,qtyBase,gift,amountTouched,amountFen}` | `useRecordDraft.ts` | 18 |
| SM-13 | Close/reopen UI flow | `closeOpen`, `closeDone`, `reopenAsk`, `closing`, `reopening` | `CloseSessionFlow.tsx` | 9 |
| SM-14 | Stock sheet (adjust / opening subview) | `openId`, `openingEntry`, `dir`, `saving` | `StockPage.tsx` | 10 |
| SM-15 | Purchase form & batch-delete | `form`, `saving`, `delBatchId`, `delConfirmError` | `PurchasePage.tsx` | 8 |
| SM-16 | Void/undo UI | `openId`, `voidConfirm`, `voiding`, `restoring` | `HistoryPage.tsx`, `ReportPage.tsx` | 6 |
| SM-17 | Recovery draft | `RecoveryDraft` (+ `transientOnly`) | `recordDraft.ts:53`, `App.tsx:251` | 6 |
| | **Total transition sites** | | | **139** |

---

# SM-1 `Session.status` — open ⇄ closed (+ limbo)

## 1. State variables

```
src/db/types.ts:70   status: 'open' | 'closed'
src/db/types.ts:69   closedAt?: string          // "结账时间；空 = 进行中"
src/db/types.ts:72   closedBy?: string
src/db/types.ts:67   startedAt: string
src/db/types.ts:71   openedBy: string
src/db/types.ts:79   updatedAt: string
```

## 2. Domain

Declared: `'open' | 'closed'` (`types.ts:70`).

Implicit members that the code actually has to handle:

* `status === undefined` — reachable from old Supabase rows / hand-made backups / `restoreLocalSnapshot`
  (`sync.ts:1429-1448` writes a `Session` row verbatim). TypeScript says it cannot happen; the
  runtime does not enforce it. Call this **limbo**.
* `status === null` — JSON round-trip of a hand-edited backup; unconditional branches treat it like
  limbo.

Derived sub-state that is part of the same machine: `closedAt` present/absent. `status` and
`closedAt` are two encodings of the same fact and every guard uses one or the other.

## 3. Transition table

| # | Site | Trigger | Guard (exact) | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:379-400` (`ensureOpenSession`) | first `saveRecord` of a session (`repo.ts:552`); also called directly by UI? no | `existing = getOpenSession(deviceId)`; if truthy → no transition (`repo.ts:380-381`). **Read and write are not in one transaction.** | create `Session{status:'open', startedAt:now, openedBy:operator, patchedCount:0, updatedAt:now}`, no `closedAt/closedBy/summary`; outbox `session:upsert` (`repo.ts:398`) |
| T2 | `repo.ts:683-709` (`closeSession`) | `CloseSessionFlow.handleCloseSession` (`CloseSessionFlow.tsx:55`) via `App.tsx:271-273` | `session` exists else `RecordError('SESSION_NOT_FOUND')` (`685`); `session.status === 'closed'` → `RecordError('ALREADY_CLOSED')` (`686-688`). **No `deviceId` check; no emptiness check; any non-`'closed'` value (incl. limbo) passes.** | `status='closed'`, `closedAt=nowIso()`, `closedBy=operator`, `summary=sessionReport(...)`, `updatedAt=nowIso()`; outbox `session` (`701-707`) |
| T3 | `repo.ts:686-688` | closing an already closed session | forbidden → `ALREADY_CLOSED` "这一场已经结过账了" | none |
| T4 | `repo.ts:712-733` (`reopenSession`) | `CloseSessionFlow.handleReopen` (`CloseSessionFlow.tsx:76`), `App.onReopenLastClosed` (`App.tsx:289`) from `RecordPage.tsx:319` | `exists` else `SESSION_NOT_FOUND` (`714`); `status !== 'closed'` → `NOT_CLOSED` (`715-717`); `db.sessions.where('startedAt').above(session.startedAt).count() > 0` → `NEXT_SESSION_STARTED` (`718-721`). Count is **global, not per device**. | `status='open'`, `delete closedAt`, `delete closedBy`, `delete summary`, `updatedAt=now` (`722-725`); `patchedCount` **kept**; outbox `session` (`726-732`) |
| T5 | `repo.ts:715-717` | reopening an open session | forbidden → `NOT_CLOSED` "这一场还没结账" | none |
| T6 | `repo.ts:718-721` | reopening a non-latest session | forbidden → `NEXT_SESSION_STARTED` | none |
| T7 | `repo.ts:737-742` (`addPatchedRecord`) | patch flow | `status !== 'closed'` → `NOT_CLOSED` (`740-742`). No status write. | (see SM-2/SM-3) |
| T8 | `repo.ts:554-556` (`saveRecord`) | new/continued order into `input.sessionId` | `session.status !== 'open'` → `SESSION_CLOSED` "这一场已结账，用补记" | none |
| T9 | `repo.ts:590-593` (`updateRecord`) | edit a line of an existing order | `!session \|\| session.status !== 'open'` → `SESSION_CLOSED` | none |
| T10 | `repo.ts:629-632` (`deleteRecord`) | undo a just-saved order | `!session \|\| session.status !== 'open'` → `SESSION_CLOSED` | none |
| T11 | `repo.ts:963-1027` (`migrateSessions`) | boot, once (`sessionsMigrated`) | `pending = orders.filter(o => !o.sessionId)`; no pending → write flag, return 0 (`968-973`) | creates `Session{status:'closed', closedAt:last.createdAt, closedBy:first.operator, openedBy:first.operator, patchedCount:0}` per group (`985-997`); writes sessions+orders+setting in one tx (`1009-1025`) |
| T12 | `sessionLogic.ts:63-79` (`mergeSessionPair`) | import/merge (`merge.ts:182`), sync inbound (`sync.ts:1632`, `2666`), resolve (`syncResolve.ts:91`) | `incClosed !== curClosed` → closed wins, **regardless of `updatedAt`** (`66-73`); else later `updatedAt` wins | returns winner wholesale, then forces `patchedCount = max(cur, incoming)` (`77`). `summary` and `closedAt` come from the winner only |
| T13 | `dataRecovery.ts:105` (restore/undo-merge/clear-local) | user restore (`SettingsPage.tsx:742`, `759`), clear (`sync.ts:2766`) | none — `db.sessions.bulkPut(data.sessions ?? [])` after clearing all tables (`95-105`) | arbitrary status/`closedAt`/`summary` combinations can be installed; no post-restore normalisation |
| T14 | `sync.ts:1429-1448` (`restoreLocalSnapshot`, kind=`session`) | user undoes a remote change (`useSync.ts:160`) | none | writes the old session row verbatim (can resurrect `closed` → `open` or install limbo) |
| T15 | `repo.ts:1105-1129` (`clearAllData`) | **tests only** (`tests/repo.test.ts:827`); no UI caller | `assertWritable()` | deletes all sessions, clears outbox with no tombstones |

UI-only guards that belong to this machine (the model must include them, otherwise T2 is reachable
with an empty session):

* `RecordPage.tsx:245` — 收摊结账 button `disabled={empty}` where `empty = summary.orderCount === 0` (`RecordPage.tsx:121`).
* `App.tsx:271-273` — the sheet only opens when `openSession` (from `pickOpenSession`) is non-⊥.
* `CloseSessionSheet.tsx:57` — "检查项不阻止结账，只提示": pending-sync, uncovered-cost and
  negative-stock checks never block T2.

## 4. Cross-object coupling

* T2 writes **only** `sessions`; the summary is computed from `db.orders/lines/batches` read
  **outside** the write transaction (`repo.ts:690-691`).
* T4 must be followed by a change of session binding: after reopen, `saveRecord` targets it again via
  `ensureOpenSession` → `pickOpenSession`, which sorts by `startedAt` desc
  (`sessionLogic.ts:51-55`).
* T11 writes `sessions + orders + settings` atomically — the only place where `order.sessionId` is
  set outside T1.
* T12/T13/T14 can change `status` without touching any `order`, so `orders.sessionId` may point at a
  session whose state contradicts the orders' `createdAt` ordering.

## 5. Intended invariants

* `status='closed' ⇒ closedAt ≠ ⊥` — enforced by the only two producers (T2, T11).
* `status='closed' ⇒ closedBy ≠ ⊥` — T2/T11.
* `status='open' ⇒ closedAt = ⊥ ∧ summary = ⊥` — T4 (`delete next.closedAt`, `delete next.summary`)
  intends this; T1 creates that shape. **Grossly violated by `refreshSessionSummary`** (SM-2 T9).
* `≤ 1 open session per device` — implied by `pickOpenSession` (`sessionLogic.ts:41-55`, "异常情况下
  出现多条时取 `startedAt` 最晚的一场"): the comment admits multiple open sessions are *expected*
  as an abnormal state, i.e. the invariant is *not* enforced, only tolerated.
* `closed` is absorbing under merge: `sessionLogic.ts:59` "closed 优先于 open（避免已结账场次被拉回进行中）".
* Reopen is legal only while no later session exists (`repo.ts:711` comment "仅下一场尚未开始时允许").

## 6. Suspected gaps

* **G3** — `ensureOpenSession` is check-then-act across two transactions (`repo.ts:380-381` then
  `393-400`), so two tabs/devices can produce two open sessions for one device; the extra one is
  never closable from the UI (it is not `pickOpenSession`'s result) and never appears anywhere.
  **Confidence: M (needs concurrent tabs), code-level: H.**
* **G9** — `reopenSession` has no `deviceId` parameter and `App.lastClosed` has no `deviceId` filter
  (`App.tsx:133-141`), so phone A can reopen phone B's session from the 记录页 上一场 bar
  (`RecordPage.tsx:304-324`) without a confirm sheet (unlike SM-13 T5, which does confirm).
  **H**.
* **G11** — limbo: `closeSession` only rejects `=== 'closed'` (`repo.ts:686`) so a limbo session is
  closable *if reached*, but `pickOpenSession` only accepts `=== 'open'` (`sessionLogic.ts:53`) so the
  UI never reaches it; `dayReport` treats any non-closed session as in-progress if started today
  (`calc.ts:458-484`). Net: invisible revenue counter that can never be closed. **M (data), H (code).**
* **G4** — the open-session check (`repo.ts:550-556`) happens before the write transaction
  (`repo.ts:572`): a concurrent `closeSession` (T2) in another tab lets an order land in a now-closed
  session **without** `patchedCount+1` and **without** a summary rewrite. **M (interleaving), H (code).**

---

# SM-2 Session summary snapshot (`summary`) vs live recompute

## 1. State variables

```
src/db/types.ts:76   summary?: SessionSummary       // "结账汇总快照；避免历史被后续补录影响，补记后重算"
src/db/types.ts:79   updatedAt: string
```

Live counterpart: `sessionReport(sessionId, orders, lines, fifo)` (`calc.ts:283-339`), which returns
`SessionReport` = `SessionSummary` **plus** `voidedCount`, `voidedFen`, `uncoveredQty`
(`calc.ts:270-274`). Those three extra keys are what actually gets stored inside `summary`
(structural typing allows it), which matters for the canonical-JSON comparison in T10.

## 2. Domain

`none` (never closed) | `fresh` (= current `sessionReport`) | `stale` (≠) | `foreign-shaped`
(missing the three extra keys ⇒ never equal to a recomputed value).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:691-700` (`closeSession`) | 收摊 | status ≠ closed | `summary = summarize(sessionId, loadLedger())`; single write tx (`701-707`) |
| T2 | `repo.ts:758-767` (`addPatchedRecord`) | 补记 | session closed (`740-742`) | `summary = summarize(session.id, ledger ∪ thisOrder)`; written with order+lines (`769-781`) |
| T3 | `repo.ts:657-666` (`undoPatchedRecord`) | undo of a patch | session exists ∧ closed (else delegate, `652-655`) | `summary = summarize(session.id, ledger ∖ order)`; written with order+lines delete (`667-679`) |
| T4 | `repo.ts:1044` → `841-844` → `810-835` (`voidOrder`) | 删除这笔 (`HistoryPage.tsx:134`) | sessionId ≠ ⊥, then `writeClosedSummaries` filters `status === 'closed'` (`814`) | rewrite only if `canonicalJson` differs (`820-824`); separate tx **after** the order tx, wrapped in `bestEffortSnapshot` (`949-955`) |
| T5 | `repo.ts:1053-1060` (`restoreOrder`) | 撤销删除 | same as T4 | same as T4 |
| T6 | `repo.ts:297-300` → `879-906` (`createBatch`) | 进货 | short-circuit: `!fifoReordered` ∧ no `opening` sibling ∧ `soldQty <= stockedAfter` ∧ `soldQty <= stockedBefore` → return 0 (`886-899`) | replay all sessions that contain an active order of that product (`901-905`) |
| T7 | `repo.ts:336-338` (`deleteBatch`) | delete purchase | `fifoReordered=false`, delta `-qtyBase` | same replay |
| T8 | `repo.ts:288` → `919-942` (`createOpeningStock`) | 录入结转库存 | per product: `allSessionProducts.has(p) ∨ ∃b∈affected isBatchEffectiveAt(b, o.createdAt)` (`935`) | For a locally created opening batch `createdAt = now`, so **no existing order is strictly later** ⇒ the filter selects nothing and the whole refresh is a guaranteed no-op on this path |
| T9 | `repo.ts:790-803` (`refreshSessionSummary`) | exported, **only tests call it** (`tests/repo.test.ts:251`) | session exists (`792`) | writes `summary` **for any status**, including `open` (`798`) |
| T10 | `repo.ts:810-835` (`writeClosedSummaries`) | internal batch refresh | `status === 'closed'` only (`814`); canonical-JSON equality (`822`) | `updatedAt = nowIso()` for all changed; outbox rows per session (`827-833`) |
| T11 | `repo.ts:1006-1007` (`migrateSessions`) | boot | — | `summary = sessionReport(...)` from one shared `fifoAllocate` |
| T12 | `repo.ts:722-725` (`reopenSession`) | 撤销结账 | closed | `delete summary` |
| T13 | `merge.ts:182-188` (import merge) | 导入备份 / 合并 | `canonicalJson(merged) !== canonicalJson(cur)` | session row replaced **without recomputing `summary`** |
| T14 | `dataRecovery.ts:105` | restore | — | stored `summary` restored verbatim |
| T15 | `sync.ts:1423-1425` (`refreshClosedSessionSummaryAfterRemoteUndo`) | undo of remote order change | closed only | recompute, failure → `console.warn` (`repo.ts:852`) and `false` |

## 4. Cross-object coupling

* Anything that changes `orders`/`lines`/`batches`/`origin` **must** be followed by a rewrite for
  every affected **closed** session. `sessionReport` is a pure function of
  `(sessionId, orders, lines, fifo)`, so "snapshot = live" is a derived invariant.
* Coupled writes: T2/T3 atomic (session + order + lines in one tx). T4/T5/T6/T7/T8 **not** atomic
  (business row first, snapshot second, failure only logged — `repo.ts:944-955`).
* Outbox coupling: every snapshot write enqueues `session:<id>`; a stale snapshot therefore also
  *pushes* the stale number to the cloud until a later refresh rewrites it.

## 5. Intended invariants

* `status='closed' ∧ summary ≠ ⊥ ⇒ summary = sessionReport(id, orders, lines, fifo)` — stated at
  `types.ts:75` ("补记后重算") and `repo.ts:820-822` ("只改键顺序不算变化").
* `status='open' ⇒ summary = ⊥` (是 `calc.ts:839-840` 注释的依据: "open 场次的报表本来就按 sessionReport 实时算，写快照只会给它凭空造一份 summary").
* "No cost impact ⇒ no rewrite" — `repo.ts:861-871` enumerates the three cost-changing cases and the
  exact exception for `opening` (`868-870`).
* A snapshot rewrite must not fire when content is unchanged (`repo.ts:819`, `repo.ts:866`).

## 6. Suspected gaps

* **G6** — the two-step (row tx → snapshot tx) pattern at `repo.ts:1037-1044`, `1053-1060`,
  `264-300`, `326-339`: a crash/close between them leaves `summary ≠ live` with no repair pass
  (only `console.warn`, `repo.ts:952-954`). **H**.
* **G5** — the ledger is read *before* the write tx in T1/T2/T3 (`repo.ts:690`, `758`, `657`), so two
  concurrent writers each compute a summary from a stale universe; the last commit wins and silently
  drops the other's contribution to the snapshot (the orders themselves survive).
  **M (interleaving), H (code)**.
* **G12** — T9 can persist a `summary` on an **open** session, breaking `status='open' ⇒ summary=⊥`
  and (worse) `App.lastClosed` uses `s.summary` for display when present (`App.tsx:130-140`).
  **H (code), L (production reachability: only tests call it)**.
* **G19** — T13 keeps the winner's `summary` but takes `patchedCount = max(...)` (`sessionLogic.ts:75-78`),
  so counter and snapshot can describe different histories; import never recomputes. **H**.
* **G21** — T10's equality test compares whole canonical objects (`repo.ts:822`); a legacy 12-key
  `summary` can never equal the 15-key computed report, so every trigger rewrites it (`updatedAt`
  churn + extra outbox rows). **L**.

---

# SM-3 `Session.patchedCount` (and the identity of a "patched" order)

## 1. State variables

```
src/db/types.ts:74   patchedCount: number     // "结账后补记的单数"
```
There is **no** `patched` flag on `SalesOrder` (`types.ts:97-113`); the identity of a patched order is
*inferred* from time: `createdAt > closedAt` (`ReportPage.tsx:926-935`, comment at `306-312`).

## 2. Domain

`ℕ` (intended). `NaN` is reachable (see gaps). Conceptually `0 | 1 | …`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:390` | session creation | — | `patchedCount: 0` |
| T2 | `repo.ts:993` (`migrateSessions`) | boot migration | — | `patchedCount: 0` even when historical orders exist |
| T3 | `repo.ts:764` (`addPatchedRecord`) | 补记保存 | session closed | `patchedCount: session.patchedCount + 1` (**no `?? 0`**) |
| T4 | `repo.ts:663` (`undoPatchedRecord`) | 撤销补记 | session closed | `Math.max(0, session.patchedCount - 1)` |
| T5 | `repo.ts:722-725` (`reopenSession`) | 撤销结账 | closed, no later session | **unchanged** — not reset |
| T6 | `sessionLogic.ts:77` (`mergeSessionPair`) | import/sync | — | `Math.max(cur.patchedCount ?? 0, incoming.patchedCount ?? 0)` |
| T7 | `dataRecovery.ts:105` / `sync.ts:1440` | restore / snapshot undo | — | carried as stored |

## 4. Cross-object coupling

`patchedCount` must equal the number of orders in that session created after `closedAt` and not
voided — the derivation used by `ReportPage.tsx:929-935`. It is *not* maintained by `voidOrder`
(voiding a patched order leaves the counter) and not by `restoreOrder`.

## 5. Intended invariants

* `patchedCount = |{o : o.sessionId=s ∧ o.createdAt > s.closedAt ∧ ¬o.voided}|` — implied by
  `ReportPage.tsx:306-312` ("补记只允许发生在结账之后，所以「本场里 createdAt 晚于 closedAt 的未删除单」就是补记单"),
  which also **admits** the mismatch: "补记单如果后来被删除，这里列出的会比 patchedCount 少；副标题如实给出总数".
* `patchedCount ≥ 0` — T4's clamp.

## 6. Suspected gaps

* **G1** — T5 never resets the counter while T-list identity is derived from `closedAt`: after
  reopen→re-close, `closedAt` moves past every patched order, so `patchedCount = 3` but
  `PatchedSheet` lists 0 rows (`ReportPage.tsx:929-935` vs `448-460`). **H**.
* **G2** — T3/T4 do raw arithmetic on a field that `mergeSessionPair` treats as nullable
  (`sessionLogic.ts:77`). A session restored from an older backup or a cloud row without the column
  yields `NaN` (`undefined + 1`, `Math.max(0, NaN)`), and `NaN` then flows into the copied summary
  text (`ReportPage.tsx:988`). **H (code), M (data)**.
* **G7** — T4 has no "was this really a patch?" guard: `undoPatchedRecord(id)` deletes any order of a
  closed session and decrements. **M**.

---

# SM-4 `SalesOrder.voided`

## 1. State variables

```
src/db/types.ts:108  voided?: boolean      // "整单作废（退货/录错），报表里不计"
```

## 2. Domain

`true | ⊥`. `false` is *not* produced by the app (`restoreOrder` deletes the key, `repo.ts:1051-1052`),
but `false` may arrive from the cloud/import and behaves exactly like ⊥ because every reader tests
truthiness (`calc.ts:10`, `calc.ts:152`, `calc.ts:289`, `calc.ts:318`, `RecordPage.tsx:113`).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:1034-1045` (`voidOrder`) | 删除这笔 (`HistoryPage.tsx:134`), undo of a remote revival (`useSync.ts:168`) | `order` exists, else silent `return` (`1035-1036`). **No session-status guard; no `already voided` guard.** | `voided=true`, `updatedAt=nowIso()`; outbox `order`; then best-effort closed-session snapshot |
| T2 | `repo.ts:1048-1061` (`restoreOrder`) | 撤销删除 (`HistoryPage.tsx:113`, `ReportPage.tsx:961`), undo of remote void (`useSync.ts:154`) | order exists, else silent `return` (`1049-1050`); no `voided === true` guard | `delete next.voided`, `updatedAt=nowIso()`; outbox; best-effort snapshot |
| T3 | `repo.ts:1035-1036` | void a missing order (another phone cleared it) | silent no-op | **UI still reports success** unless it pre-checked (`HistoryPage.tsx:99-110` does; `ReportPage.tsx:953-958` does) |
| T4 | `repo.ts:1049-1050` | restore a missing order | silent no-op | same |
| T5 | `merge.ts:156-168` (`addOnly`) | 导入备份 | id not present locally | an incoming `voided:true` for an **existing** local order is ignored entirely — deletion is unrepresentable in merge |
| T6 | UI: `HistoryPage.tsx:128-144`, `HistoryPage.tsx:99-122`, `ReportPage.tsx:953-968` | user taps | `restoring` / `voiding` re-entrancy flags only | 3 entry points, all session-status agnostic |

## 4. Cross-object coupling

* `voidOrder`/`restoreOrder` change: (a) revenue/cost for that session's report
  (`calc.ts:289`, `calc.ts:317-321`), (b) `inventoryMap` (`calc.ts:25` skips voided order lines),
  (c) FIFO replay order (`calc.ts:152`, `calc.ts:174-175` filter `voided` out of `orderTime`),
  (d) the closed-session snapshot (SM-2 T4/T5), (e) `patchedCount` — **not** coupled (gap G1/G7
  family), (f) `voidedCount/voidedFen` in the snapshot.
* FIFO coupling is subtle: voiding one order *reallocates batches for every later line of that
  product* (`calc.ts:195-220` replays in time order), i.e. voiding an old order can change other
  lines' costs without any of those rows being touched. The snapshot rewrite (SM-2 T4) is what
  compensates.

## 5. Intended invariants

* `voided ⇒` excluded from revenue, cost, gift totals, inventory consumption, and margin table —
  but **reported** as excluded (`calc.ts:280-281`, `ReportPage.tsx:101-125`).
* `restoreOrder` must produce a byte-for-byte un-voided order (`delete`, not `=false`).
* `voidOrder` must be idempotent and safe on open sessions (open sessions have no snapshot to fix: `repo.ts:838-840`).

## 6. Suspected gaps

* **G20** — T5: a backup containing a voided order cannot void it locally (add-only for `orders`),
  so restore-then-merge silently keeps deleted orders alive. **H**.
* `voidOrder` is the only mutator that bypasses the session edit window (compare SM-5 T4/T5), so an
  order in an **open** session can be voided but not edited/deleted — two different answers to
  "am I allowed to change an order". **H** (deliberate per UI copy `HistoryPage.tsx:333`, but the
  asymmetry is real and must be modelled).
* **G10-adjacent** — voiding an order whose `sessionId` is ⊥ never refreshes any snapshot
  (`repo.ts:1044` `refreshClosedSessionSummary(undefined)` returns immediately, `842`). **H**, low impact.

---

# SM-5 Order ↔ Session binding and the edit window

## 1. State variables

```
src/db/types.ts:105  sessionId?: string      // "迁移前的旧数据为空，由 migrateSessions 补齐"
src/db/types.ts:112  lineIds?: string[]      // "新格式订单的完整明细清单"
```

## 2. Domain

`sessionId`: `⊥` (legacy) | `sid` of an existing session | `sid` of a **deleted** session (after
`clearAllData`/restore/remote hard-delete) — there is no referential integrity anywhere.

Edit window (derived): `editable = ∃s: s.id=o.sessionId ∧ s.status='open'`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:549-584` (`saveRecord`) | 记一笔 | no `input.sessionId` ⇒ `ensureOpenSession` (`552`); then `status !== 'open'` → `SESSION_CLOSED` (`554-556`) | order gets `sessionId = session.id` (`567`), `lineIds` (`544`), `totalFen = Σ line.amountFen` (`540`); outbox order+lines (`578-581`) |
| T2 | `repo.ts:550-553` | `input.sessionId` points at a missing session | `SESSION_NOT_FOUND` | none |
| T3 | `repo.ts:737-756` (`addPatchedRecord`) | 补记 | `status !== 'closed'` → `NOT_CLOSED` (`740-742`) | order `sessionId = session.id`; `createdAt = nowIso()` (⇒ > `closedAt`) |
| T4 | `repo.ts:587-623` (`updateRecord`) | 改这一单 (`RecordPage.tsx:351`) | order exists else `SESSION_NOT_FOUND` ("这单找不到了", `589`); `!session \|\| status !== 'open'` → `SESSION_CLOSED` | replaces **all** lines: old ids deleted + new ids inserted (`612-614`), `lineIds` replaced (`606`), `updatedAt=nowIso()`, `voided` preserved by `...old` |
| T5 | `repo.ts:626-645` (`deleteRecord`) | undo of a new order (`RecordEditor.tsx:265`) | session open required | order + all its lines deleted; outbox tombstones for both |
| T6 | `repo.ts:963-1027` (`migrateSessions`) | boot | order has no `sessionId` | assigns `sessionId` grouped by 4h/day rule (`sessionLogic.ts:6-38`) |
| T7 | `repo.ts:1034-1061` | void/restore | — | does **not** consult the session window |
| T8 | `repo.ts:648-680` (`undoPatchedRecord`) | undo of a patch | `!session \|\| status !== 'closed'` ⇒ delegate to `deleteRecord` (`652-655`) | deletes order+lines, `patchedCount-1` |

## 4. Cross-object coupling

Order ⇄ lines (`orderId`), order ⇄ `lineIds`, order ⇄ session summary, order ⇄ outbox
(`order` + one `line` row per line), order ⇄ `remoteOrderUndo` snapshots keyed by `orderId`
(`db.ts:141`, `sync.ts:1376-1421`) and `remotePendingLines` (`db.ts:47-60`) — a line inserted by T4
gets a brand-new id, so any `remotePendingLines` row that was waiting for the old id can never bind.

## 5. Intended invariants

* `o.sessionId ≠ ⊥` after migration (`types.ts:104`).
* `totalFen = Σ_{lines(o)} amountFen` (`repo.ts:540`, `repo.ts:598`).
* `o.lineIds = ids of the lines currently stored with orderId = o.id` (`repo.ts:544`, `606`);
  comment `types.ts:111-112` uses `lineIds` for "整单撤销" (remote undo), so a stale `lineIds` breaks
  a different subsystem.
* `order editable ⇔ its session is open` (`repo.ts:586`, `625`, comments: "编辑进行中的单（仅本场 open）").

## 6. Suspected gaps

* **G4** (shared with SM-1) — window check before tx.
* **G7** — T8 has no "is a patch" identity check.
* **G14-adjacent** — T4 rewrites line ids on every edit and on every undo-of-edit
  (`RecordEditor.tsx:257-262` re-enters `updateRecord` with the original draft), churning
  `lineIds`; nothing reconciles `remotePendingLines`/`remoteOrderUndo` against the new ids. **M**.
* T4/T5 guard on `session.status` but T7 does not ⇒ "voidable but not editable" state; model needs
  both guards or the spec will over-approximate the void transition.

---

# SM-6 `Batch.origin` (`purchase` | `opening` | ⊥) and the effective-time gate

## 1. State variables

```
src/db/types.ts:43   origin?: 'purchase' | 'opening'   // "旧数据缺失时按普通进货处理"
src/db/types.ts:57   createdAt: string                 // opening 的生效时点
src/db/types.ts:50   qtyBase: number
src/db/types.ts:52   unitCostFen: number
src/db/calc.ts:59-64 isBatchEffectiveAt(batch, orderCreatedAt)
```

## 2. Domain

`'purchase'` | `'opening'` | `⊥` (legacy ⇒ treated as purchase, `calc.ts:60`).
Derived: *effective at order time* — `origin ≠ 'opening' ⇒ always true`;
`origin = 'opening' ⇒ Date.parse(o.createdAt) > Date.parse(b.createdAt)` (strict, `calc.ts:63`).
Both `NaN` operands yield `false` (comment `calc.ts:62`).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:229-272` (`writeBatch`), `origin='purchase'` via `repo.ts:292-293` | 进货保存 (`PurchasePage.tsx:167`) | `qty = Math.floor(input.qtyBase)`; `!Number.isFinite(qty) \|\| qty <= 0` → `INVALID_QTY` (`237-240`); `!Number.isFinite(unitCostFen) \|\| unitCostFen < 0` → `INVALID_AMOUNT` (`243-245`) | `createdAt=nowIso()`, `receivedAt || localDate()` (`259`), outbox `batch` (`269`) |
| T2 | `repo.ts:275-290` (`createOpeningStock`) → `writeBatch(..., 'opening')` | 录入结转库存 (`StockPage.tsx:220`) | caller ignores everything except `productId`/`qtyBase`; `unitCostFen` forced `0` (`281`); `origin='opening'` forces `Number.isSafeInteger(qty)` (`237-240`) | same, plus `refreshClosedSummariesAfterOpeningStock([b])` (`288`) which is a guaranteed no-op locally (SM-2 T8) |
| T3 | *(absent)* — no `updateBatch` in the module | — | — | `origin`, `qtyBase`, `unitCostFen`, dates are immutable after creation; documented at `repo.ts:304-310` ("仓库里目前没有「修改批次」能力") |
| T4 | `repo.ts:313-340` (`deleteBatch`) | 删除这条进货 (`PurchasePage.tsx:197`) | see SM-7 | row gone; outbox `batch` `op:'delete'` |
| T5 | sync/merge overwrite (`sync.ts` batch apply; `merge.ts:157` add-only) | 云同步 | n/a | `origin` **can** change under a rewritten batch; this is exactly why `refreshClosedSummariesAfterOpeningStock` takes `allSessionProductIds` (`repo.ts:914-921`, comment "opening ↔ purchase 的来源转换…需额外传入新旧商品") |
| T6 | `calc.ts:112-137` (`takeFromBatches`) / `calc.ts:73-84` (`productAvgCostFen`) | read-only | `isBatchEffectiveAt` | decides *visibility*, not a write; must be modelled as a state predicate, not a transition |

## 4. Cross-object coupling

* `opening` couples batch ⇄ every earlier order's cost: quantity counts **immediately**
  (`calc.ts:24` adds every batch) while cost does **not** (`calc.ts:77`, `211`). So "stock at time T"
  and "cost at time T" use different timelines by design.
* `createBatch` ⇄ closed-session snapshots (SM-2 T6) via the FIFO-order predicate
  `isFifoLast(siblings, batch)` (`repo.ts:224-227`) which must stay byte-identical to
  `batchOrderKey` (`calc.ts:96-101`; comment `repo.ts:221-222` names this as a drift hazard).

## 5. Intended invariants

* `origin='opening' ⇒ unitCostFen = 0` (`repo.ts:281`, `StockPage.tsx:430` "零成本固定为 0，不可修改").
* `origin='opening' ⇒ Number.isSafeInteger(qtyBase)` and `qtyBase > 0` (`repo.ts:238`).
* `origin` absolut: `opening` visible to an order **strictly later** than `createdAt`
  (`calc.ts:53-54`, `calc.ts:63`, comment "等时刻的不同写法仍不可消费 opening").
* Single source of the gate: `calc.ts:56-57` "这是生效门槛的**唯一来源**".
* A shared FIFO ordering key: `calc.ts:88-91` "`fifoAllocate` 的批次排序与 `repo.createBatch` … 必须逐字节一致".

## 6. Suspected gaps

* T3 means the only way to correct a batch is a compensating `Adjustment` (message
  `repo.ts:309-310`), yet adjustments never affect FIFO cost (`calc.ts:26` only touches quantity) ⇒
  a wrong `unitCostFen` is **permanently uncorrectable** except by deleting the batch (only allowed
  when unused, SM-7 T3). **H** (design gap, acknowledged by `PurchasePage.tsx:199-205` for delete).
* T5 has no code path that validates `origin='opening' ⇒ unitCostFen=0` on inbound rows; a remote
  opening batch with a non-zero cost silently becomes zero-cost in FIFO but non-zero in
  `productAvgCostFen`. **M**.
* `receivedAt` is not bounds-checked against `createdAt`; `batchOrderKey` orders by `receivedAt`
  first (`calc.ts:100`), so a future/backdated `receivedAt` can move a batch ahead of one with an
  earlier `createdAt`, while `isBatchEffectiveAt` still keys on `createdAt` ⇒ ordering and
  effectivity disagree. **H (code), M (data)**.

---

# SM-7 FIFO remaining / batch deletability

## 1. State variables (derived, never stored)

```
src/db/calc.ts:30-47    FifoResult { lineCost, batchRemaining, uncoveredQty, uncoveredCostFen, uncoveredQtyByLine }
src/db/calc.ts:169-171  queueIdx, batchRemaining initialised to qtyBase
```

## 2. Domain

`batchRemaining(b) ∈ [0, qtyBase(b)]` per replay; `uncoveredQty ≥ 0` per product.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `calc.ts:122-133` | each sale line, in order-time order (`calc.ts:174-188`) | `remain <= 0 ∨ !isBatchEffectiveAt` → skip forward without consuming; `take = min(remain, left)` | `batchRemaining -= take`, `cost += take*unitCostFen` |
| T2 | `calc.ts:134-136` | cursor update | cursor stops at the first batch with remaining > 0, **including a not-yet-effective opening batch** (comment `calc.ts:108-110`) | shared cursor not advanced past skipped batches |
| T3 | `calc.ts:208-216` | leftover need | — | fallback unit cost from effective batches only; records `uncoveredQtyByLine` |
| T4 | `repo.ts:313-325` (`deleteBatch`) | 删除进货 | batch exists; `(batchRemaining.get(id) ?? 0) < batch.qtyBase` → `RecordError('BATCH_IN_USE', …)` (`322-324`), message at `repo.ts:309-310` | **forbidden**: any batch ever touched by FIFO cannot be deleted |
| T5 | `repo.ts:326-332` | delete allowed (`remaining === qtyBase`) or batch missing | — | `db.batches.delete(id)` + outbox delete; then best-effort snapshot replay (`335-339`) |

## 4. Cross-object coupling

`batchRemaining` depends on `orders` (voided filter), `lines`, and `batch.qtyBase` — so
`voidOrder`/`restoreOrder`/`updateRecord`/`deleteRecord` all change it without writing any batch.
`deleteBatch` re-derives it from a **single-product** ledger (`repo.ts:320-321`) relying on
`fifoAllocate`'s per-product grouping (`repo.ts:437-441`).

## 5. Intended invariants

* `∀b: batchRemaining(b) ≥ 0` (`calc.ts:129-131`).
* `delete(b) ⇒ consumed(b) = 0`, i.e. `batchRemaining(b) = qtyBase(b)` — the exact predicate is
  `repo.ts:322`; rationale "删了历史成本会变" (`repo.ts:312`, `repo.ts:309-310`).
* `Σ_b remaining + uncoveredQty = Σ_b qtyBase` per product+time-window (implied by construction).
* Queue order is total and stable: `receivedAt | ISO(createdAt) | id` (`calc.ts:96-101`).

## 6. Suspected gaps

* `deleteBatch` recomputes the decision **outside** the delete transaction (`repo.ts:320-332`), so a
  concurrent `saveRecord` for the same product can consume the batch between check and delete ⇒ a
  consumed batch is deleted and historical cost changes irreversibly. **M (interleaving), H (code)**.
* T5 deletes a batch that does not exist and still enqueues a tombstone — harmless locally, but it
  also runs the "cost may have changed" replay with `stockedDeltaQty = 0`… (guarded by `if (batch)`,
  `335`). **L** (no observable defect, listed for completeness).
* `batchRemaining` is never used to bound `qtyBase` at write time, so `inventoryMap` (SM-10) and FIFO
  can disagree in sign; that disagreement is *intended* and surfaced as "调整未分摊到批次"
  (`StockPage.tsx:167-168`, `480-483`).

---

# SM-8 `Adjustment` sign vs type

## 1. State variables

```
src/db/types.ts:145  qtyBase: number   // "有符号：正=入库，负=出库"
src/db/types.ts:146  type: AdjustType  // 'return' | 'loss' | 'correction'
src/db/types.ts:15   AdjustType
```

## 2. Domain

`qtyBase`: any integer; `type`: three strings; the two are *independent* — no code couples them.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:1065-1088` (`createAdjustment`) | 记一笔调整 / 结转 | **none**: no finiteness, no `≠ 0`, no sign/type consistency | `qtyBase = Math.round(input.qtyBase)`, `createdAt/updatedAt = nowIso()`, outbox `adjustment` |
| T2 | `StockPage.tsx:170-201` (`submitAdjust`) | 少了 | `Number(adjust)` finite ∧ `≠ 0` (`173-176`) | `signed = -Math.abs(n)`, `type: 'loss'` (`178`, `186`) |
| T3 | `StockPage.tsx:170-201` | 多了 | same | `signed = +Math.abs(n)`, `type: 'correction'` (`178`, `186`) |
| T4 | *(absent)* | `type: 'return'` | — | no UI path produces `'return'`; only imports/sync/scripts can |
| T5 | `calc.ts:26` | read | — | `inventoryMap` adds `a.qtyBase` with no type awareness |

## 4. Cross-object coupling

Adjustment ⇄ stock only (`calc.ts:26`). Adjustments deliberately do **not** enter FIFO cost
(`calc.ts:26` vs `calc.ts:195-220`), so they never trigger a snapshot rewrite — the comment at
`StockPage.tsx:479-483` makes that user-visible.

## 5. Intended invariants

* `sign(qtyBase) = -1 ⇔ type = 'loss'`; `sign(qtyBase) = +1 ⇔ type ∈ {'correction','return'}` —
  only implied, per `StockPage.tsx:550` ("先点方向，数量只填正数").
* `qtyBase ≠ 0` — implied by `StockPage.tsx:173-176`.
* `inventoryMap` result must stay finite (an implied invariant of every comparison in `StockPage`
  and `CloseSessionFlow`, e.g. `inv.get(p.id) ?? 0) < 0`).

## 6. Suspected gaps

* **G8** — T1 has **no numeric guard at all** (`repo.ts:1073`): `NaN`, `±Infinity` and `0` are all
  persisted. `Math.round(NaN)` is `NaN`, and `NaN` is poisonous for every consumer
  (`calc.ts:23`, `StockPage.tsx:127`, `CloseSessionFlow.tsx:47`). Contrast `writeBatch`, which got an
  explicit guard for exactly this reason (`repo.ts:234-245`). **H**.
* Sign/type may disagree with no error (T1 + T4). A `'loss'` with `+qty` still increases stock.
  **H**.

---

# SM-9 `Product.archived` / `.sample`

## 1. State variables

```
src/db/types.ts:32   sample?: boolean     // "种子示例商品（用户改过任意字段后自动清除）"
src/db/types.ts:33   archived: boolean
```

## 2. Domain

`archived`: `false | true` (never `⊥` — created as `false`, `repo.ts:150`).
`sample`: `true | false | ⊥`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:140-163` (`createProduct`) | 新建商品 | clamps: `boxQty ≥ 0` floored, `priceList ≥ 0` rounded (`147-148`) | `archived=false`; no `sample` key |
| T2 | `repo.ts:165-185` (`updateProduct`) | edit | `old` exists else silent return (`166-167`) | `sample=false` when any of name/category/unitBase/boxQty/priceList/negotiable is in the patch (`170-173`) |
| T3 | `repo.ts:187-196` (`deleteProduct`, `used > 0`) | 删除商品 | `batches+lines+adjustments` count for the product > 0 (`189-193`) | delegates to **T2** with `{archived:true}` — same transaction semantics, one extra `updatedAt` |
| T4 | `repo.ts:197-204` | delete unused product | count = 0 | hard delete + outbox `product` `op:'delete'` |

## 4. Cross-object coupling

`deleteProduct` exists *because* `lines`/`batches`/`adjustments` reference `productId` with no FK;
archiving is the only removal that preserves report rows (`calc.ts` never filters archived, so
archived products still render in history/margins — `ReportPage.tsx:659`).

## 5. Intended invariants

* `used > 0 ⇒ ¬(product row deleted)` (comment `repo.ts:188` "有流水的商品不能删，只能停用").
* `sample=false` after any content edit (`types.ts:30`, `repo.ts:169-173`).

## 6. Suspected gaps

* T2's `touched` list omits `sortOrder`/`archived`, so re-ordering or archiving a sample product
  leaves `sample=true` and the sample notice can keep firing (`AppShell.tsx:1002`). **L**.
* `archived` is never validated in `saveRecord`/`addPatchedRecord`: an archived product can still be
  sold if a stale editor holds it. **L/M**.

---

# SM-10 Stock quantity (derived, signed)

Not a stored state machine — listed because `repo.ts` mutators are its only writers and the sign
domain is load-bearing.

## 1. State variable

`inventoryMap(batches, orders, lines, adjustments)` — `calc.ts:15-28`; consumed as `inv` in
`App.tsx:89-98`.

## 2. Domain

`ℤ` — negative is a first-class, user-visible state ("负库存", `StockPage.tsx:140-147`, `380-385`).

## 3. Transition table

| # | Site | Trigger | Guard | Δstock |
| --- | --- | --- | --- | --- |
| T1 | `repo.ts:264-270` / `323-339` (batch create/delete) | 进货 / 删进货 / 结转 | SM-6, SM-7 | `±qtyBase` (immediately, regardless of `origin`) |
| T2 | `repo.ts:1034-1061` (void/restore) | 删除/撤销 | — | `∓qtyBase` via `activeOrderIds` (`calc.ts:21-25`) |
| T3 | `repo.ts:1065-1088` (adjustment) | 盘亏/盘盈 | none | `+qtyBase` (signed) |

## 4. Cross-object coupling

Stock reads `orders.voided` and adjustment signs only; it never reads FIFO. The gap between stock
and batch-remaining is displayed (`StockPage.tsx:167-168`).

## 5. Intended invariants

`inv(p) = Σ_{b∈batches(p)} b.qtyBase − Σ_{l∈lines(p), active(l.orderId)} l.qtyBase + Σ_{a∈adjustments(p)} a.qtyBase`
(verbatim from `calc.ts:24-26`). Negatives are legal (`calc.ts:14` comment).

## 6. Suspected gaps

See **G8** (NaN poisoning). Otherwise none in scope.

---

# SM-11 Record-editor mode (`new` | `edit` | `patch`) + `saveBlockedReason`

## 1. State variables

```
src/ui/AppShell.tsx:49-50   EditorState { mode: 'new' | 'edit' | 'patch'; orderId?; sessionId?; resumeDraft?; saveBlockedReason? }
src/App.tsx:35              const [editor, setEditor] = useState<EditorState | null>(null)
src/ui/RecordEditor.tsx:76  mode prop
src/ui/RecordEditor.tsx:159 swallowSubmitRef, :148 busy
```

## 2. Domain

`⊥` (no editor) | `{new}` | `{edit, orderId}` | `{patch, sessionId}` | any of those `+ saveBlockedReason`
(recovery review). `edit` without `orderId` and `patch` without `sessionId` are *reachable* shapes
(they fall through to `saveRecord` — see gap).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `AppShell.tsx:736` → `App.tsx:277` | 记一笔 (`RecordPage.tsx:388`) | — | `{mode:'new'}` |
| T2 | `AppShell.tsx:737` | tap a flow row (`RecordPage.tsx:351`) | — | `{mode:'edit', orderId}`; `initial` built from DB (`App.tsx:143-149`) |
| T3 | `App.tsx:274` | 补记 (`ReportPage.tsx:461-465`, only `status==='closed' && isLocal`) | UI shows it only for closed+local sessions | `{mode:'patch', sessionId}` |
| T4 | `AppShell.tsx:699` (`onCancel`) | back | — | `⊥` |
| T5 | `App.tsx:188` | save without `andNext` | `!andNext` | `⊥` |
| T6 | `App.tsx:311-314` | 查看保留草稿 | `recovery` non-null | `{mode, orderId?, sessionId?, resumeDraft, saveBlockedReason}` |
| T7 | `RecordEditor.tsx:239-241` (`submit`) | any save button | `busy ∨ swallowSubmitRef ∨ saveBlockedReason` → return | none |
| T8 | `RecordEditor.tsx:253-255` | dispatch | `mode==='edit' && orderId` → `updateRecord`; `mode==='patch' && sessionId` → `addPatchedRecord`; **else** `saveRecord` | commit |
| T9 | `repo.ts:740-742` | patch against a session that was reopened in the meantime | `NOT_CLOSED` | editor stays open, error toast (`RecordEditor.tsx:308-315`) — **guard disagreement with T3's render-time check** |

## 4. Cross-object coupling

Mode ⇄ `AppShell.tsx:670-676` `key` (`edit-${orderId}`, `patch-${sessionId}`, `new`) — changing the
key remounts the editor and resets the draft; mode ⇄ draft storage key (`recordDraft.ts:93-97`);
mode ⇄ `sessionOrderCount` shown in the subtitle (`AppShell.tsx:688-692`).

## 5. Intended invariants

* `mode='edit' ⇒ order's session is open at save time` (`repo.ts:590-593`).
* `mode='patch' ⇒ session is closed at save time` (`repo.ts:740-742`).
* `saveBlockedReason ≠ ⊥ ⇒ no write` (`RecordEditor.tsx:241`, `590`, `595`, `598`).

## 6. Suspected gaps

* **T8's `else`** — `mode='edit'` **without** `orderId`, or `mode='patch'` **without** `sessionId`,
  silently degrades to `saveRecord`, i.e. creates a *new* order instead of failing. Reachable via
  `App.onReviewRecovery` (`App.tsx:311-314`) if the stored recovery lacks the id, or via any future
  caller. **H (code), L (reachability today: `retainRecovery` only stores targets with ids).**
* T9 — a legitimate race between render and save produces `NOT_CLOSED` ("这一场还在进行中，直接记一笔就行")
  in the patch flow; the UI does not offer a one-tap fallback. **H**.

---

# SM-12 Record draft — per-line state + durable draft lifecycle

## 1. State variables

```
src/ui/recordDraft.ts:9-25    RecordLineDraft { key, productId, unit, qtyBase, baseBefore?, listUnitPriceFen,
                                                amountText, amountFen, amountTouched?, gift }
src/ui/recordDraft.ts:27-36   RecordDraft { sessionId?, orderId?, payMethod, operator, note, lines }
src/ui/recordDraft.ts:38      DRAFT_KEY = 'yh-record-draft'  (per-mode suffix, :93-97)
src/ui/useRecordDraft.ts:125  draft  (+ currentDraftRef :127)
src/ui/useRecordDraft.ts:133-136 errorIndex, errorText, showDraftHint, draftRestored
```

## 2. Domain

Per line:
* `unit`: `'base' | 'box'`; `baseBefore` is write-only legacy (`useRecordDraft.ts:337`, "已不再被任何代码读取").
* `qtyBase`: `ℕ⁺` in practice (all mutators clamp to ≥ 1) — but `0`/`NaN` are representable in the type.
* `amountFen`: `-1` = invalid input (`recordDraft.ts:21`), `0`, or `> 0`.
* `amountTouched`: `true | ⊥` — sticky "user typed a price".
* `gift`: `true | false`; `gift ⇒ amountFen = 0 ∧ amountText = '0.00'`.

Draft (durable, localStorage): `absent` | `stored` | `restored-this-mount` | `discarded`;
`matched` on restore depends on mode (`useRecordDraft.ts:86-91`).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `useRecordDraft.ts:290-294` (`addProduct`, merge) | add a product already in the draft | same `productId` ∧ `unit==='base'` ∧ `!gift` ∧ `listUnitPriceFen === p.priceList` ∧ `!amountTouched` | `qtyBase+1` + `syncAmount` |
| T2 | `useRecordDraft.ts:296` (`addProduct`, append) | any other add | — | new line from `newLine` (`26-37`): qty 1, price = `priceList`, `amountTouched` unset |
| T3 | `useRecordDraft.ts:301-308` (`changeQty`) | ± buttons | clamp `Math.max(1, qtyBase + delta*f)` | `qtyBase`, plus `syncAmount` |
| T4 | `useRecordDraft.ts:317-326` (`setQty`) | typed qty | `Math.max(1, round(qty)*f)`; **`next === qtyBase` ⇒ no mutation** (`323`) | `qtyBase` + `syncAmount` |
| T5 | `useRecordDraft.ts:365-366` (`switchUnit`→box) | tap 箱 | `line ∧ p ∧ p.boxQty > 1 ∧ line.unit !== 'box'` (`354`) | `unit='box'`, `baseBefore=qtyBase`, `qtyBase = max(1, floor(qtyBase/boxQty)) * boxQty`; returns `bumpedToBox` |
| T6 | `useRecordDraft.ts:369` (`switchUnit`→base) | tap 个 | same guard | `unit='base'`, `qtyBase` unchanged (truth-preserving rule `332-337`) |
| T7 | `useRecordDraft.ts:391` (`toggleGift` on) | 赠品 | `!l.gift` | `gift=true`, `amountText='0.00'`, `amountFen=0`; **`amountTouched` untouched** |
| T8 | `useRecordDraft.ts:383-389` (`toggleGift` off) | 取消赠品 | `l.gift` | `gift=false`, **`amountTouched=false`**, amount reset to `qtyBase * listUnitPriceFen` |
| T9 | `useRecordDraft.ts:396-400` (`setAmount`) | typing an amount | — | `amountText`, `amountFen = amountFromText` (`-1` if unparsable), `amountTouched=true` |
| T10 | `useRecordDraft.ts:43-50` (`syncAmount`) | helper for T1/T3/T4/T5/T6 | `line.amountTouched ∨ line.gift` → no-op | recalculates `amountText/amountFen` |
| T11 | `RecordEditor.tsx:321-337` (`onRemoveLine`) | row delete | index exists | removes line, `setErrorIndex(null)`, offers undo that re-inserts at the same index (`334-336`) |
| T12 | `useRecordDraft.ts:468-482` (`resetDraft`) | 丢弃 | — | `discardDraft()`, baseline = `initial` or blank, `line=[]`, `draftRestored=false`, `showDraftHint=false` |
| T13 | `useRecordDraft.ts:234-243` (effect) | any `draft` change | empty ⇒ T15 instead; `!draftRestored ∧ JSON.stringify(draft) === mountBaseline` ⇒ skip | schedules `flushDraft` after 200 ms |
| T14 | `useRecordDraft.ts:175-183` (`flushDraft`) | debounce / unload / blur / visibility | pending exists | `saveDraft(pending)` |
| T15 | `useRecordDraft.ts:221-229` (effect, empty) | draft becomes empty | `lines.length === 0 ∧ !note.trim()` | cancel timer + `clearDraft(key)` |
| T16 | `useRecordDraft.ts:211-218` (`discardDraft`) | save success / reset | — | clears timer **and** pending, `clearDraft` |
| T17 | `useRecordDraft.ts:186-204` (`persistDraftNow`) | 去建商品 (`RecordEditor.tsx:614`) | — | synchronous save with `sessionId/orderId` re-attached |
| T18 | `useRecordDraft.ts:74-124` (mount init) + `recordDraft.ts:128-163` (`loadDraft`) | mount | `resumeDraft` wins (`76-84`); else `saved ∧ matched(mode)` (`86-100`); else `initial` (`101-113`); else blank (`115-123`). `loadDraft` returns ⊥ unless `lines.length>0 ∨ note.trim()` (`135-139`) | operator normalised to `operators[]` in all four branches (`80`, `96`, `110`, `118`) |

## 4. Cross-object coupling

Draft ⇄ `RecordInput` via `buildInputFrom` (`useRecordDraft.ts:432-452`): `qty = round(qtyBase/f)`,
`unitPriceFen = gift ? 0 : round(amount/qtyBase)`, `amountFen = gift ? 0 : max(0, amountFen)`, and
`sessionId` **only** in patch mode (`436`). Draft ⇄ commit: `validate` (`409-430`) is the only gate
between draft and `saveRecord`/`updateRecord`/`addPatchedRecord`.

## 5. Intended invariants

* `gift ⇒ amountFen = 0 ∧ unitPriceFen = 0 ∧ discountFen = 0` — enforced again at `repo.ts:502-514`.
* `¬gift ⇒ amountFen > 0` — `useRecordDraft.ts:402-406` ("0 元，是赠品吗？") + `repo.ts:499-501`.
* `qtyBase ≥ 1` — every mutator clamps; `validate` double-checks (`414`).
* `amountTouched ⇒` qty changes never overwrite the typed amount (`43-50`, comment C7 `40-41`).
* `unit` switch is quantity-truth-preserving: `qtyBase` is the only truth, `baseBefore` is dead
  (`332-337`, "**别改回**").
* `draft stored ⇔ lines > 0 ∨ note ≠ ''` (`recordDraft.ts:135-139`, `useRecordDraft.ts:221`).
* `save success ⇒ storage AND debounce queue cleared` (`useRecordDraft.ts:206-210`, "只清 storage 不清队列…").

## 6. Suspected gaps

* **G13** — `draftKey('new')` is a single global key (`recordDraft.ts:96`) and `RecordDraft` carries
  no session identity in `new` mode (`buildInputFrom` passes `sessionId: undefined`, `436`): a draft
  staged in session A is committed into session B, or auto-opens a new session after A was closed.
  Nothing compares the draft's origin to the current open session. **H**.
* **G14** — T8 force-resets `amountTouched` and overwrites a manually typed price with the list price;
  T7 leaves `amountTouched` as-is while the amount is forced to 0. Net effect: gift→ungift is
  *lossy* for a negotiated price. **H (code), L (annoyance)**.
* **G15** — `baseBefore` is written at T5 (`366`) and never read (declared dead at `337`), yet it is
  persisted into every draft (`recordDraft.ts:15`, `152`). Dead field in the persisted schema. **H**.
* **T11 undo** re-inserts `removed` at index (`RecordEditor.tsx:334-336`) without re-validating
  `amountTouched`/`gift` — it restores the snapshot, so fine, but it can resurrect the exact line the
  user just fixed. **L**.
* `loadDraft` normalises `qtyBase: Number(l.qtyBase) || 1` (`recordDraft.ts:151`) — a persisted `0`
  or `NaN` becomes `1`, i.e. the invalid state is *silently repaired*, so `validate`'s
  `qtyBase <= 0` branch (`useRecordDraft.ts:414`) is unreachable from a restored draft. **H** (model
  note: the guard is dead for restored drafts, live for in-memory edits).

---

# SM-13 Close / reopen UI flow

## 1. State variables

```
src/ui/CloseSessionFlow.tsx:32  closeOpen: Session | null     // 预览弹层
src/ui/CloseSessionFlow.tsx:33  closeDone: Session | null     // 结果弹层
src/ui/CloseSessionFlow.tsx:34  closing: boolean
src/ui/CloseSessionFlow.tsx:35  reopenAsk: boolean
src/ui/CloseSessionFlow.tsx:36  reopening: boolean
```

## 2. Domain

`idle` | `preview(closeOpen)` | `result(closeDone)` | `result+ask(reopenAsk)`.
`closing`/`reopening` are in-flight flags layered on top.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `App.tsx:271-273` | 收摊结账 (`RecordPage.tsx:246`) | `openSession` non-⊥ | `closeOpen = openSession`; summary computed live (`CloseSessionFlow.tsx:38-44`) |
| T2 | `CloseSessionFlow.tsx:51-70` | 确认收摊 | `closeOpen ∧ !closing` (`52`) | repo SM-1 T2; success ⇒ `closeOpen=null`, `closeDone=s`, `createSnapshot('close')` fire-and-forget, toast with `summary` (`55-64`) |
| T3 | `CloseSessionFlow.tsx:65-67` | repo error | — | toast `没结上：…`; **state unchanged, sheet stays open** |
| T4 | `CloseSessionFlow.tsx:131` (`onCancel`) | dismiss | — | `closeOpen = null` |
| T5 | `CloseSessionFlow.tsx:159` | 撤销结账 (`CloseSessionSheet.tsx:209`) | `closeDone` non-⊥ | `reopenAsk = true` |
| T6 | `CloseSessionFlow.tsx:72-86` | 确认撤销 | `closeDone ∧ !reopening` (`73`) | repo SM-1 T4; success ⇒ `reopenAsk=false`, `closeDone=null`; toast |
| T7 | `CloseSessionFlow.tsx:80-82` | reopen error | — | toast; **confirm sheet stays open** (`81` comment) |
| T8 | `CloseSessionFlow.tsx:160` | 完成 | — | `closeDone=null` (only path that drops the result sheet) |
| T9 | `CloseSessionFlow.tsx:135-138` | 再记一笔 | — | `closeOpen=null` **and** `setEditor({mode:'new'})` — a second mutation site for SM-11 |

## 4. Cross-object coupling

`closeOpen` ⇄ live `summary` (`38-44`) ⇄ `fifo.uncoveredQty` (`CloseSessionSheet.tsx:85`);
`closeDone` ⇄ `session.summary` snapshot (`CloseSessionSheet.tsx:176-220`); `closeDone` also gates the
toast layer (`App.tsx:417`).

## 5. Intended invariants

* A confirmed close produces exactly one `closeSession` call (`closing` guard).
* The result sheet is only shown for a session that was really closed (it uses `s` returned by
  `closeSession`, `CloseSessionFlow.tsx:55`, `57`).
* Advisory checks never block (SM-1 §3 UI-only guards).

## 6. Suspected gaps

* **T8 leaves `reopenAsk` untouched** (`160`): if a confirm was open, `reopenAsk` stays `true` but
  the `ConfirmSheet` is not rendered (`164` requires `closeDone`), so the flag is stranded — harmless
  today, but it means the UI state machine has an unreachable-but-true state. **H (code), L (effect).**
* `handleReopen` is only reachable from `closeDone`; the other reopen entry point lives in
  `RecordPage` (`onReopenLastClosed`, `RecordPage.tsx:319`) and **has no confirm sheet at all** and no
  device filter (**G9**). **H**.
* `closeDone` keeps a Session object that becomes stale immediately; `CloseSessionResult` renders
  `session.closedAt` from that snapshot (`CloseSessionSheet.tsx:194`). Cosmetic. **L**.

---

# SM-14 Stock sheet — adjustment vs opening subview

## 1. State variables

```
src/ui/pages/StockPage.tsx:39   openId: string | null
src/ui/pages/StockPage.tsx:57   openingEntry: boolean
src/ui/pages/StockPage.tsx:48   dir: 'loss' | 'more'
src/ui/pages/StockPage.tsx:40-41 adjust, reason
src/ui/pages/StockPage.tsx:51   submitting: useRef(false)
src/ui/pages/StockPage.tsx:50   saving: boolean
src/ui/pages/StockPage.tsx:61   openingInputInvalid
```

## 2. Domain

`closed` | `adjust(product)` | `adjust(product)+opening-subview`. Plus `busy` overlay (`saving`).

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `StockPage.tsx:101-107` | tap product row (`358`) | `!submitting.current` | resets adjust+opening, `openId=id` |
| T2 | `StockPage.tsx:108-114` | close | `!submitting.current` | all reset |
| T3 | `StockPage.tsx:91-95` | 录入结转库存 (`540`) | `!submitting.current` | `openingEntry=true` |
| T4 | `StockPage.tsx:96-100` | back from opening | `!submitting.current` | `openingEntry=false` |
| T5 | `StockPage.tsx:115-118` (`closeStockSheet`) | Sheet close | — | dispatch to T4 or T2 |
| T6 | `StockPage.tsx:170-201` (`submitAdjust`) | 记一笔调整 | `open ∧ !submitting`; `Number(adjust)` finite ∧ ≠0 (`172-176`) | repo SM-8 T2/T3; success ⇒ toast + `closeAdjustment()` (`191-193`) |
| T7 | `StockPage.tsx:194-196` | repo error | — | toast; sheet stays open |
| T8 | `StockPage.tsx:203-232` (`submitOpeningStock`) | 保存结转库存 | `!submitting`; `!openingInputInvalid`; `Number.isSafeInteger(qty) ∧ qty > 0` (`206-209`); `Number.isSafeInteger(openingQtyBase) ∧ > 0` (`211-214`) | `createOpeningStock`; success ⇒ `openingEntry=false`, reset |
| T9 | `StockPage.tsx:224-231` | repo error | — | in-place `openingError` + toast |
| T10 | `StockPage.tsx:77-90` | helper resets | — | `resetAdjustment` / `resetOpeningEntry` |

## 4. Cross-object coupling

`dir` ⇄ sign ⇄ `type` (SM-8); `openingUnit` ⇄ `openingFactor` ⇄ `openingQtyBase`
(`StockPage.tsx:161-162`); the whole sheet is gated on `open = products.find(p => p.id === openId)`
(`156`) — if the product disappears (sync delete) the sheet unmounts but `openId` stays non-null.

## 5. Intended invariants

* `saving ∨ submitting ⇒` no second write and no close (`disabled={saving}` on every control, `411`,
  `437`, `578`, `603`, `608`; `submitting.current` fences T1–T5).
* `submitting` is always released in `finally` (`197-200`, `228-231`).

## 6. Suspected gaps

* T6 sets `submitting.current = false` **before** calling `closeAdjustment()` (`192-193`) even though
  `finally` also clears it — correct but fragile: if `closeAdjustment` ever gains an await, the fence
  is open. **L**.
* `openId` is not cleared when the product vanishes (T-gap): the Sheet's `open` is `undefined`, so
  `Sheet` unmounts but the next row tap runs `openAdjustment` again — benign. **L**.
* Opening-stock entry has **no** "how many already exist" guard: repeated taps create multiple
  zero-cost openings, which is allowed by design but means `origin='opening'` is not unique per
  product per year. **M (spec-relevant)**.

---

# SM-15 Purchase form & batch-delete

## 1. State variables

```
src/ui/pages/PurchasePage.tsx:41-51  form: PurchaseForm (productId, qty, unit, cost, batchNo, produceDate, expiryDate, supplier, receivedAt)
src/ui/pages/PurchasePage.tsx:77     saving: boolean        // "写库中禁止再点"
src/ui/pages/PurchasePage.tsx:65     delBatchId: string | null
src/ui/pages/PurchasePage.tsx:68     delError / :78 delConfirmError / :79 deleting
src/ui/pages/PurchasePage.tsx:69     errors
```

## 2. Domain

`editing` | `saving` | `saved(reset)`; delete dialog: `closed | confirming | deleting | failed`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `PurchasePage.tsx:53` (`patchForm`) | any input | — | form update |
| T2 | `PurchasePage.tsx:133-136` (`changeProduct`) | pick product | — | `productId`, **`unit` reset to 'base'`** |
| T3 | `PurchasePage.tsx:149-188` (`save`) | 保存这一条 | `saving` → return (`150`); `!product` → error; `qtyBase <= 0` → error; `strToFen(cost) === null` → error; `rawCost < 0` → "进价不能是负数" (`151-163`) | `createBatch`; success ⇒ toast + `resetForm()` (`180-181`, keeps product/batch fields) |
| T4 | `PurchasePage.tsx:163` | validation fail | — | `errors` set, no write |
| T5 | `PurchasePage.tsx:182-184` | repo error (`INVALID_QTY`/`INVALID_AMOUNT`) | — | toast; form preserved |
| T6 | `PurchasePage.tsx:191-216` (`doDeleteBatch`) | 确认删除 | `delBatchId ∧ !deleting` | `deleteBatch`; success ⇒ `delBatchId=null`, warning toast with the manual recovery path (`199-206`) |
| T7 | `PurchasePage.tsx:208-212` | `BATCH_IN_USE` | — | `delConfirmError` + in-place `delError`, **dialog stays open** |
| T8 | `PurchasePage.tsx:520-523` | cancel | — | `delBatchId=null`, `delConfirmError=''` |

## 4. Cross-object coupling

`cost` → `unitCostFen = round(costFen/factor)` (`92`) → `createBatch.unitCostFen`; `qty` →
`qtyBase = round(qtyNum*factor)` (`85`). **The rounding happens in the UI**; `writeBatch` only
floors/validates. `todayBatches` filters `origin !== 'opening'` (`98`, `104`), so `opening` batches are
not deletable from the UI even though `deleteBatch` would allow it.

## 5. Intended invariants

* One write per tap: `saving` guard (comment `76` "同一批货录两遍会直接改写 FIFO 成本").
* Negative cost never stored (`161` + `repo.ts:243-245`).
* `resetForm` keeps product and batch metadata (comment `374`).

## 6. Suspected gaps

* **G16** — the re-entrancy fence is React state only (`saving`, `150`), not a ref; contrast
  `StockPage.tsx:51`/`179`. Two taps delivered before a re-render both pass `if (saving) return`, and
  `writeBatch` always mints a fresh `uuid()` (`repo.ts:250`), so a duplicate batch is *not* deduped
  and permanently shifts FIFO cost. **M (interleaving), H (code)**.
* T6 has intentionally no undo (`199-205`), and the only recovery is a full backup import — i.e. the
  delete transition is **not invertible in-app**. Must be modelled as an absorbing effect. **H**.
* `receivedAt` is free-form (`334-341`), including future dates, feeding `batchOrderKey` (SM-6 gap). **M**.

---

# SM-16 Void / undo UI (History + Report)

## 1. State variables

```
src/ui/pages/HistoryPage.tsx:37-42  openId, voidConfirm, voiding, restoring, voidError
src/ui/pages/HistoryPage.tsx:49     range: '7' | '30' | 'all'
src/ui/pages/ReportPage.tsx:829     restoring
src/ui/pages/ReportPage.tsx:827     voidedSheet: 'today' | 'session' | null
src/ui/pages/ReportPage.tsx:821-825 mode, pickedId, pickerOpen, patchedOpen
```

## 2. Domain

per order: `active | voided`; per screen: `list | detail | confirm | busy`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `HistoryPage.tsx:128-144` (`doVoid`) | 删除这笔 | `open ∧ !voiding` | `voidOrder`; success ⇒ toast with inline 撤销 (`136`), close sheet |
| T2 | `HistoryPage.tsx:139-141` | repo error | — | `voidError` in-place, dialog stays |
| T3 | `HistoryPage.tsx:99-122` (`undoDelete`) | 撤销 | `!restoring`; **order must still exist locally** (`106-110`) | `restoreOrder`; success ⇒ close detail |
| T4 | `HistoryPage.tsx:116-118` | repo error | — | error toast |
| T5 | `ReportPage.tsx:953-968` (`undoDelete`) | 撤销 from the excluded list | `!restoring`; order exists (`955-958`) | `restoreOrder` |
| T6 | `ReportPage.tsx:895-898` | session switch | `mode` + `pickedId` | selects `openSession ?? closed[0]` / `closed.find(pickedId) ?? closed[0]` |

## 4. Cross-object coupling

Void ⇄ SM-2 T4/T5 snapshot ⇄ SM-4 (inventory & FIFO replay). The UI's "撤销" toast
(`HistoryPage.tsx:136`) captures the id in a closure — it survives list refreshes, so it can undo an
order that is no longer visible. Correct, but it means the undo target is not re-validated against
`range`.

## 5. Intended invariants

* `voided` rows stay visible and are marked (`HistoryPage.tsx:196-230`), never filtered out of history
  but always excluded from totals (`180-190`).
* Undo is only offered for orders that still exist (`106-110`, comment L-05 `101-105`).

## 6. Suspected gaps

* **G10-family** — `ReportPage.undoDelete` does not check the session status; combined with SM-1 T12
  (a session can be reopened and re-closed) a restored order can end up in a session whose snapshot
  was computed without it (best-effort path). **M**.
* T6 `selected = closed.find(pickedId) ?? closed[0]` (`898`): selecting a session that was deleted
  remotely silently falls back to the newest closed session while the `aria-pressed` state still
  points at `pickedId` — a UI state that lies about which session is shown. **L**.

---

# SM-17 Recovery draft (blocked editor)

## 1. State variables

```
src/ui/recordDraft.ts:44-52   RecoveryDraft { mode: 'edit'|'patch'; orderId?; sessionId?; draft; reason; transientOnly? }
src/ui/recordDraft.ts:53      RECOVERY_KEY = 'yh-record-recovery'
src/App.tsx:36                recovery: RecoveryDraft | null
```

## 2. Domain

`none` | `stored` | `stored+transientOnly` (write failed, in-memory only) | `reviewed` (editor opened
with `saveBlockedReason`) | `discarded`.

## 3. Transition table

| # | Site | Trigger | Guard | Effects |
| --- | --- | --- | --- | --- |
| T1 | `App.tsx:251-262` (`retainRecovery`) | returning to a stale target | `mode !== 'new' ∧ resumeDraft` (`252`) | `saveRecoveryDraft`; `transientOnly = !saved`; two different toasts (`259-261`) |
| T2 | `recordDraft.ts:55-63` (`saveRecoveryDraft`) | — | write + read-back equality | `false` on quota/private-mode |
| T3 | `App.tsx:308-315` (`onReviewRecovery`) | 核对 | `recovery` non-⊥ | opens editor with `saveBlockedReason` (`313`) — SM-11 T6 |
| T4 | `App.tsx:316-322` (`onDiscardRecovery`) | 丢弃 | `clearRecoveryDraft()` succeeded | else error toast and **keeps** the recovery |
| T5 | `App.tsx:323-331` (`onExportRecovery`) | 导出 | — | blob download of the JSON |
| T6 | `recordDraft.ts:65-79` (`loadRecoveryDraft`) | mount | mode/orderId/sessionId must match the embedded draft (`73-74`); payMethod must be one of three (`72`) | invalid ⇒ ⊥ |

## 4. Cross-object coupling

`recovery.draft` is a `RecordDraft` serialised through `persistDraftNow` (`App.tsx:296-298`), so it
carries `orderId`/`sessionId`; `saveBlockedReason` flows into `RecordEditor` and disables **every**
save button (`RecordEditor.tsx:590-600`).

## 5. Intended invariants

* `saveBlockedReason ≠ ⊥ ⇒ no write` (SM-11).
* `transientOnly ⇒` the UI must say so and offer export (`App.tsx:259-261`).
* A recovery draft can only address the order/session it was captured for (`recordDraft.ts:73-74`).

## 6. Suspected gaps

* **SM-11 T8 fallback** applies here: if a recovery is built for a target without `orderId`/
  `sessionId` (possible only if `retainRecovery` were called with such a target — its guard does not
  check the ids, only `mode !== 'new'`), reviewing it and pressing save would fall through to
  `saveRecord` and create a new order. Currently unreachable because `retainRecovery` callers pass
  `EditorState`s built with ids. **L**.
* `transientOnly` recovery is lost on reload with no stronger warning than a toast — the export
  button is the only mitigation (`App.tsx:261`). **L**.

---

# A. `RecordError` catalog — the complete guard set

Declared at `repo.ts:344-354`; class at `repo.ts:356-363`. All throws:

| Code | Thrown at | Precise condition | User-facing message |
| --- | --- | --- | --- |
| `EMPTY_LINES` | `repo.ts:489` (`buildLines`) | `input.length === 0`; reached from `saveRecord:560`, `updateRecord:597`, `addPatchedRecord:746` | 先加一个商品 |
| `INVALID_QTY` | `repo.ts:493` (`buildLines`) | `!Number.isFinite(Math.round(l.qtyBase)) \|\| Math.round(l.qtyBase) <= 0` | 数量要大于 0 |
| `INVALID_QTY` | `repo.ts:239` (`writeBatch`) | `!Number.isFinite(qty) \|\| qty <= 0 \|\| (origin==='opening' && !Number.isSafeInteger(qty))` where `qty = origin==='opening' ? raw : floor(raw)` | 数量要大于 0 |
| `INVALID_AMOUNT` | `repo.ts:496` (`buildLines`) | `!Number.isFinite(l.amountFen) \|\| l.amountFen < 0` | 成交金额填个数字 |
| `INVALID_AMOUNT` | `repo.ts:244` (`writeBatch`) | `!Number.isFinite(unitCostFen) \|\| unitCostFen < 0` (reused deliberately — comment `repo.ts:241-242`) | 进价要填个数字，且不能是负数 |
| `ZERO_AMOUNT_NOT_GIFT` | `repo.ts:500` (`buildLines`) | `!gift ∧ Math.round(l.amountFen) === 0` | 0 元，是赠品吗？ |
| `SESSION_CLOSED` | `repo.ts:555` (`saveRecord`) | explicit `input.sessionId` whose `status !== 'open'` | 这一场已结账，用补记 |
| `SESSION_CLOSED` | `repo.ts:592` (`updateRecord`) | session missing **or** not open | 这一场已结账，用补记 |
| `SESSION_CLOSED` | `repo.ts:631` (`deleteRecord`) | session missing **or** not open | 这一场已结账，不能删除 |
| `SESSION_NOT_FOUND` | `repo.ts:553` (`saveRecord`) | `input.sessionId` given but row missing (`session` ⊥) | 这场找不到了，刷新看看 |
| `SESSION_NOT_FOUND` | `repo.ts:589` (`updateRecord`) | **order** missing — code reused for a different entity | 这单找不到了，刷新看看 |
| `SESSION_NOT_FOUND` | `repo.ts:685` (`closeSession`) | session missing | 这场找不到了，刷新看看 |
| `SESSION_NOT_FOUND` | `repo.ts:714` (`reopenSession`) | session missing | 这场找不到了，刷新看看 |
| `SESSION_NOT_FOUND` | `repo.ts:739` (`addPatchedRecord`) | session missing | 这场找不到了，刷新看看 |
| `ALREADY_CLOSED` | `repo.ts:687` (`closeSession`) | `session.status === 'closed'` | 这一场已经结过账了 |
| `NOT_CLOSED` | `repo.ts:716` (`reopenSession`) | `session.status !== 'closed'` | 这一场还没结账 |
| `NOT_CLOSED` | `repo.ts:741` (`addPatchedRecord`) | `session.status !== 'closed'` | 这一场还在进行中，直接记一笔就行 |
| `NEXT_SESSION_STARTED` | `repo.ts:720` (`reopenSession`) | `Σ{s : s.startedAt > session.startedAt} > 0` (global, all devices) | 下一场已经开始，不能撤销结账 |
| `BATCH_IN_USE` | `repo.ts:323` (`deleteBatch`) | `(batchRemaining(id) ?? 0) < batch.qtyBase` | 这批货已经卖出去了，不能删（删了历史成本会变）；数量对不上请到「库存」里记一笔修正库存 |

Silent no-op paths (the "missing guard" complement — these are *not* errors):

| Site | Condition | Effect |
| --- | --- | --- |
| `repo.ts:167` `updateProduct` | product missing | return, no outbox |
| `repo.ts:316` `deleteBatch` | batch missing | still deletes + enqueues tombstone |
| `repo.ts:553` → `repo.ts:380` | no open session | **creates one** (SM-1 T1) |
| `repo.ts:653-655` `undoPatchedRecord` | session open or missing | delegates to `deleteRecord` |
| `repo.ts:1036` `voidOrder` | order missing | return |
| `repo.ts:1049` `restoreOrder` | order missing | return |
| `repo.ts:791` `refreshSessionSummary` | session missing | return `undefined` |
| `repo.ts:842` `refreshClosedSessionSummary` | no `sessionId` | return |
| `repo.ts:814` `writeClosedSummaries` | session not closed | filtered out, no write |
| `repo.ts:898` `refreshClosedSummariesAfterBatchChange` | no cost impact | return 0 |

Non-`RecordError` failures that also abort a write: `SyncMaintenanceError('SYNC_MAINTENANCE')` from
`assertWritable` (`syncControl.ts:72-77`), thrown at `repo.ts:50` and again inside the transaction at
`repo.ts:52` (double check so a maintenance flag set between the two aborts the write), plus Dexie
`TransactionScopeError` if a caller passes a table list missing `db.outbox` (`outbox.ts:82-85`).

---

# B. Cross-cutting invariants

Predicates intended to hold across the whole slice. `s` ranges over `sessions`, `o` over `orders`,
`l` over `lines`, `b` over `batches`, `a` over `adjustments`.

| # | Predicate | Stated/implied at |
| --- | --- | --- |
| I1 | `s.status='closed' ⇒ s.closedAt ≠ ⊥ ∧ s.closedBy ≠ ⊥ ∧ s.summary ≠ ⊥` | `repo.ts:693-700`, `types.ts:68-76` |
| I2 | `s.status='open' ⇒ s.closedAt = ⊥ ∧ s.summary = ⊥` | `repo.ts:722-725`; broken by SM-2 T9 |
| I3 | `≤ 1 open session per device` | intended by `sessionLogic.ts:41-44`, **not enforced** (its own comment allows several) |
| I4 | `∀o: o.sessionId ≠ ⊥ ∧ ∃s: s.id = o.sessionId` | `types.ts:104` ("由 migrateSessions 补齐"); no FK, no enforcement after import/restore |
| I5 | `s.status='closed' ⇒ s.summary = sessionReport(s.id, O, L, fifoAllocate(B,O,L))` | `types.ts:75`, `repo.ts:819-824`; disturbed by the two-tx paths (G6) and merge (G19) |
| I6 | `s.patchedCount = \|{o : o.sessionId=s ∧ o.createdAt > s.closedAt ∧ ¬o.voided}\|` | `ReportPage.tsx:306-312`; broken by G1, G7 |
| I7 | `o.totalFen = Σ_{l: l.orderId=o.id} l.amountFen` | `repo.ts:540`, `repo.ts:598` |
| I8 | `∀l: l.qtyBase > 0` | `repo.ts:492-494` |
| I9 | `∀l: l.amountFen ≥ 0 ∧ (l.gift ⇒ l.amountFen = 0 ∧ l.unitPriceFen = 0 ∧ l.discountFen = 0) ∧ (¬l.gift ⇒ l.amountFen > 0)` | `repo.ts:495-516` |
| I10 | `∀l: l.unitPriceFen = round(l.amountFen / l.qtyBase)` (non-gift) | `repo.ts:512` |
| I11 | `∀l: l.discountFen = max(0, l.listUnitPriceFen * l.qtyBase − l.amountFen)` (non-gift); `= 0` for gift | `repo.ts:514`, `calc.ts:310-311` |
| I12 | `∀b: b.qtyBase > 0 ∧ b.unitCostFen ≥ 0 ∧ (b.origin='opening' ⇒ b.unitCostFen = 0 ∧ safeInteger(b.qtyBase))` | `repo.ts:237-247`, `repo.ts:281` |
| I13 | `∀b,o: effective(b,o) ⇔ b.origin ≠ 'opening' ∨ Date.parse(o.createdAt) > Date.parse(b.createdAt)` | `calc.ts:59-64` (single source: `calc.ts:56-57`) |
| I14 | `∀b: 0 ≤ batchRemaining(b) ≤ b.qtyBase` | `calc.ts:122-133` |
| I15 | `delete(b) ⇒ batchRemaining(b) = b.qtyBase` | `repo.ts:322-324` |
| I16 | `inv(p) = Σ_{b∈p} qtyBase − Σ_{l∈p, active} qtyBase + Σ_{a∈p} qtyBase` (may be negative) | `calc.ts:15-28`, `calc.ts:14` |
| I17 | `voided(o) ⇒ o` excluded from revenue/cost/inventory/FIFO, **included** in `voidedCount/voidedFen` | `calc.ts:8-12`, `calc.ts:152`, `calc.ts:289`, `calc.ts:317-321`, `calc.ts:371-379` |
| I18 | every business write is enqueued in the **same** Dexie transaction (outbox atomicity) | `repo.ts:29-57`; exception: `ensureDeviceId` (`85-92`) and `clearAllData` (`1108-1128`) |
| I19 | no write while `syncMeta.maintenance` | `syncControl.ts:72-77`, `repo.ts:50-52` |
| I20 | draft stored ⇔ `lines ≠ [] ∨ note.trim() ≠ ''` | `recordDraft.ts:135-139`, `useRecordDraft.ts:221-229` |
| I21 | commit-time draft validity: `∀l: qtyBase > 0 ∧ (gift ⇒ amountFen = 0) ∧ (¬gift ⇒ amountFen > 0)` | `useRecordDraft.ts:402-430` |
| I22 | `gift ⇒` cost counted, revenue not; `discountFen` counted only for non-gift | `calc.ts:296-313`, `calc.ts:383-388` |
| I23 | a day's total only counts sessions whose `closedAt` is that local day; open sessions are reported but not summed | `calc.ts:398-427`, `calc.ts:456-484` |

Two structural notes for the spec:

1. **Two encodings, one fact.** `status`/`closedAt` and `voided`/`!voided` and
   `qtyBase` sign/`Adjustment.type` are each redundant pairs; every guard reads a different member of
   the pair (`status` in `pickOpenSession`, `closedAt` in `dayReport`, `voided` truthiness in `calc`,
   sign only in `calc`). A model that unifies them will hide the very bugs listed in §C.
2. **Snapshot vs derived.** Only `summary` and `batchRemaining`-adjacent quantities are *stored*
   conclusions; everything else is recomputed. That makes `I5` a safety property with a repair
   obligation, not an invariant that the code preserves atomically.

---

# C. Suspected gaps (ranked)

Every item was checked against the code above; no item is speculative about *reachability* without
saying so.

| # | Gap | Evidence | Confidence |
| --- | --- | --- | --- |
| G1 | `reopenSession` deletes `summary` but **keeps `patchedCount`**; the patched-order identity is derived from `createdAt > closedAt`, so after reopen→re-close the badge says "补过 3 单" while the detail sheet is empty (and after further patches the count exceeds the rows). Field read but never reset. | `repo.ts:722-725` vs `ReportPage.tsx:929-935`, `448-460` | **H** |
| G2 | `patchedCount` arithmetic is unguarded against a missing field: `+1` / `Math.max(0, ·−1)` produce `NaN` and then poison every display; the merge path defends with `?? 0` while `repo` does not — two guards disagree. | `repo.ts:764`, `repo.ts:663` vs `sessionLogic.ts:77` | **H** code / **M** data |
| G3 | `ensureOpenSession` is a non-transactional check-then-act ⇒ two open sessions per device; the loser is invisible (`pickOpenSession` takes the newest) and **unclosable** from any UI path. | `repo.ts:380-392` | **M** interleaving / **H** code |
| G4 | The "session must be open" guard runs **before** the write transaction in `saveRecord`/`updateRecord`/`deleteRecord`, so a concurrent `closeSession` lets an order be created/edited/deleted **inside a closed session** with no `patchedCount+1` and no snapshot rewrite. | `repo.ts:550-556` vs `572`; `590-593` vs `609`; `629-632` vs `634` | **M** / **H** |
| G5 | Snapshot inputs are read **outside** the write transaction (`closeSession`, `addPatchedRecord`, `undoPatchedRecord`), so two concurrent writers each compute from a stale universe; the later commit silently drops the other's contribution to `summary` while its orders survive. | `repo.ts:690-691`, `758-761`, `657-660` | **M** / **H** |
| G6 | Order/batch write and snapshot rewrite are **two separate transactions** wrapped in `bestEffortSnapshot`; a failure in between leaves `summary ≠ live` with only a `console.warn` and no repair pass. | `repo.ts:1037-1044`, `1053-1060`, `264-300`, `326-339`, `949-955` | **H** |
| G7 | `undoPatchedRecord` has **no** "this order really is a patch" guard; on any closed session it deletes the order and decrements the counter, and for an open/missing session it silently degrades to `deleteRecord`. | `repo.ts:648-666` (guard at `652`), identity never checked | **M** |
| G8 | `createAdjustment` performs **no** numeric or sign/type validation: `NaN`, `±Infinity` and `0` are persisted, and sign may contradict `type`. `NaN` then contaminates `inventoryMap` and every comparison in `StockPage`/`CloseSessionFlow`. Asymmetric with `writeBatch`, which was hardened for exactly this. | `repo.ts:1065-1088` (esp. `1073`) vs `repo.ts:237-245` | **H** |
| G9 | Reopen has no device scope: `reopenSession` takes no `deviceId`, its "later session" count is global, and `App.lastClosed` filters by date only — so the 上一场 bar can reopen **the other phone's** session, with **no confirm sheet** (unlike the in-flow confirm). | `repo.ts:712-721`, `App.tsx:133-141`, `RecordPage.tsx:304-324`, `CloseSessionFlow.tsx:164-174` | **H** |
| G10 | A `closed` session with no `closedAt` is invisible in **every** `dayReport` (skipped at `460`), so its revenue disappears from 今天 totals; also invisible to `lastClosed`. Only imports/restores/snapshot-undo can create that shape (no writer in `repo`). | `calc.ts:458-461`, `App.tsx:136-140` | **M** |
| G11 | "Limbo" sessions (`status` missing): invisible to `pickOpenSession` (`=== 'open'`), un-editable (`updateRecord` throws `SESSION_CLOSED`), un-patchable (`NOT_CLOSED`), but counted as an **in-progress** session by `dayReport` (else-branch) and still closable by `closeSession` (which only rejects `'closed'`). | `sessionLogic.ts:53`, `calc.ts:479-484`, `repo.ts:686` | **M** / **H** code |
| G12 | `refreshSessionSummary` writes `summary` for **any** status, creating `summary` on an open session and breaking I2; it also has no freshness comparison, unlike `writeClosedSummaries`. Production callers: none (tests only). | `repo.ts:790-803` (`798`) | **H** code / **L** reach |
| G13 | The `new`-mode draft key is global and the draft carries **no** session identity when committed (`sessionId: undefined`), so a draft staged in session A lands in session B (or opens a new session). No guard compares draft origin to the current open session. | `recordDraft.ts:93-97`, `useRecordDraft.ts:436`, `repo.ts:550-552` | **H** |
| G14 | `toggleGift(off)` force-resets `amountTouched` and overwrites the user's typed amount with the list price; `toggleGift(on)` leaves `amountTouched` alone. Gift is therefore a lossy toggle for a negotiated price. | `useRecordDraft.ts:383-391` | **H** / impact **L** |
| G15 | `baseBefore` is written on every box switch and **never read** (declared dead in a comment) but is persisted into localStorage drafts — a dead field in a durability contract. | `useRecordDraft.ts:366` vs `337`; `recordDraft.ts:15`, `152` | **H** |
| G16 | Purchase and record editors guard double-submit with React state (`saving`, `busy`) instead of a ref; `writeBatch`/`saveRecord` mint a fresh `uuid()` each call, so a duplicate submission is a *distinct* batch/order — permanently changing FIFO cost. `StockPage` does use a ref fence, so the codebase disagrees with itself. | `PurchasePage.tsx:150`, `RecordEditor.tsx:241` vs `StockPage.tsx:51`, `179`; `repo.ts:250`, `505` | **M** / **H** code |
| G17 | `deleteBatch` decides `BATCH_IN_USE` **outside** the delete transaction: a concurrent sale for the same product can consume the batch between check and delete, and the batch is then deleted with consumed stock. | `repo.ts:320-332` | **M** / **H** code |
| G18 | `clearAllData` clears `db.outbox` without per-record tombstones and without any device guard — the cloud copy would resurrect on the next pull. Currently test-only (`tests/repo.test.ts:827`), superseded by `clearLocalSafely`, but still exported. | `repo.ts:1105-1129` vs `dataRecovery.ts:71-79` | **L** reach / **H** code |
| G19 | `mergeSessionPair` keeps the **winner's** `summary` but takes `patchedCount = max(...)`, so a merged session can advertise a patch count its snapshot was not computed for; import never recomputes the snapshot afterwards. | `sessionLogic.ts:75-78`, `merge.ts:182-188` | **H** |
| G20 | Import is add-only for `orders` (`addOnly`), so an incoming `voided: true` can never void an existing local order — a deletion made on the other phone and shipped in a backup is unrepresentable. | `merge.ts:156-168` | **H** |
| G21 | `writeClosedSummaries` compares full canonical JSON; a legacy 12-key `summary` can never equal the 15-key `sessionReport`, so every batch-change trigger rewrites it (`updatedAt` + outbox churn) even when nothing changed numerically. | `repo.ts:820-824`, `calc.ts:270-274` | **H** code / impact **L** |
| G22 | Closing an **empty** session is forbidden only by the UI (`disabled={empty}`); `closeSession` itself has no emptiness guard, so an API/test caller can produce a `closed` session with `summary.orderCount = 0`, which `dayReport` then counts as a closed session (inflating `sessionCount`). | `RecordPage.tsx:245` vs `repo.ts:683-709` | **H** code / **M** impact |
| G23 | `voidOrder` is allowed regardless of session status while `updateRecord`/`deleteRecord` are not — three different answers to "may I change this order". Deliberate per the UI copy, but the spec must pick one guard set or it will mis-predict. | `repo.ts:1034-1061` vs `587-645` | **H** |
| G24 | `remotePendingLines` / `remoteOrderUndo` are keyed by line id, and `updateRecord` re-creates every line with a **new** id on each edit (and again on undo-of-edit), so anything waiting on the old ids can never bind. | `repo.ts:612-619`, `RecordEditor.tsx:257-262`, `db.ts:46-60` | **M** |

Not listed as a gap (accepted, documented deviations that a spec must nonetheless encode):
`RecordPage`'s cross-day merge ("继续记" folds today's orders into yesterday's session,
`RecordPage.tsx:401-433`); the advisory nature of every pre-close check
(`CloseSessionSheet.tsx:57`); negative stock as a legal state (`StockPage.tsx:140-147`);
FIFO fallback cost as an estimate flagged by `uncoveredQtyByLine` (`calc.ts:39-47`);
`opening` quantities counting immediately while their cost only applies forward (`calc.ts:24-26` vs
`calc.ts:73-84`).

---

# D. Where the transition sites live (count basis)

| File | Persistent write sites | Rows in this doc |
| --- | --- | --- |
| `src/db/repo.ts` | 21 × `writeWithOutbox(...)` (`66,119,155,178,197,264,326,393,572,609,634,667,701,726,769,795,827,1009,1037,1053,1080`) + 2 raw transactions (`85`, `1108`) = **23** | SM-1 (15), SM-2 (15), SM-3 (7), SM-4 (6), SM-5 (8), SM-6 (6), SM-7 (5), SM-8 (5), SM-9 (4), SM-10 (3) — shared rows |
| `src/db/sessionLogic.ts` | 1 (`mergeSessionPair`) | SM-1 T12, SM-2 T13, SM-3 T6 |
| `src/db/calc.ts` | 0 (pure) | SM-6 T6, SM-7 T1-T3, SM-8 T5, SM-10 |
| `src/ui/useRecordDraft.ts` + `recordDraft.ts` | 15 draft transitions + 3 storage transitions | SM-12 (18) |
| `src/ui/RecordEditor.tsx` | commits via repo (counted once) + 8 local transitions | SM-11 (8) |
| `src/ui/CloseSessionFlow.tsx` | 9 | SM-13 (9) |
| `src/ui/pages/StockPage.tsx` | 10 | SM-14 (10) |
| `src/ui/pages/PurchasePage.tsx` | 8 | SM-15 (8) |
| `src/ui/pages/HistoryPage.tsx` + `ReportPage.tsx` | 6 | SM-16 (6) |
| `src/App.tsx` + `recordDraft.ts` recovery | 6 | SM-17 (6) |
| **Total rows in SM tables** | | **139** |

Of those 139, **28** are writes that reach Dexie through `repo.ts` (the 23 sites above plus the
five delegating entry points `createOpeningStock`, `createBatch`, `deleteBatch`, `voidOrder`,
`restoreOrder` → `refreshClosedSessionSummary`), **19** are forbidden-transition guards (rows marked
forbidden or `RecordError` throws), and the remainder are UI/sub-state transitions.
