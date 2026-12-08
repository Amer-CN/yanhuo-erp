# Source-coverage extension — implicit state machines

Read-only coverage/triage audit, independent of Formal Task 1 implementation. Worktree: `F:\AIXM\烟花爆竹\.agents\worktrees\opening-stock-carryover`. Requested source baseline: `c90348b`. Observed HEAD: `737c37acb16644c3d6e308f28dafa3f59a36103e`; both `git diff c90348b -- src` and `git diff c90348b HEAD --stat -- src` returned empty. Thus the different HEAD does not change the inspected source baseline. Existing untracked formal/plan/spec material was left untouched.

Only this document was written. No source, tests, inventories, plans, models, branch, or production data were changed. No tests/builds were executed and no agents were spawned. Code references use worktree-relative paths and current source line numbers. This is source coverage and candidate triage, not proof, exhaustive interleaving exploration, or production acceptance.

## Scope and evidence accounting

Read both existing indexes and their scope declarations in full: `.superpowers/formal/state-machines-repo.md:6–32,44–65` (17 business/UI machines) and `.superpowers/formal/state-machines-sync.md:6–10,26–63` (15 sync machines). Their counts concern selected machine groupings, not all source files or all transient states. In particular, “file fully read” in an earlier survey does not establish that every machine in that file was inventoried.

`glob src/**/*.{ts,tsx}` returned **51 files**, including two declaration files. The matrix below accounts for each result exactly once. This pass directly inspected **35 source files: 30 in full, 5 in targeted ranges**. The remaining 16 reuse the expressly documented existing coverage; they are labeled as such rather than falsely claimed as independently re-read. All files omitted entirely by the earlier scopes were read in full here. Existing partial scopes were extended for seed, shell, settings, and transient UI. Search was used to locate state and callers; classification was based on file reads and the existing scopes, not grep counts.

Legend: **E** = covered by existing inventory (scope caveats retained); **N** = new machine(s), including additional machines in an already-covered file; **P** = pure/stateless definitions or presentation (may define state domains); **U** = unreviewed. Read evidence: **F** = full direct read this pass; **T** = targeted direct read this pass; **I** = inherited prior scope. An E label means coverage evidence exists, not that all earlier defect claims are accepted. There are **0 U rows**, but 16 I rows are not independent source re-audits.

## Complete source file matrix

| Source file | Label | This pass | Coverage / residual scope |
|---|---|---|---|
| `src/App.tsx` | N | F | Existing R11/R17 plus X01, X12 routing/boot gating and product-return intent |
| `src/main.tsx` | N | F | X01/X02/X03 provider and StrictMode placement, root error boundary |
| `src/db/backup.ts` | N | F | Existing recovery references; X04 pre-open snapshot, capture/retention/restore lifecycle |
| `src/db/calc.ts` | E | I | Repo survey full read; R2/R6/R7/R10 derived stock/FIFO/report predicates |
| `src/db/canonical.ts` | P | I | Sync survey full read; pure canonical comparison |
| `src/db/dataRecovery.ts` | E | F | Sync S9 replacement/cleanup; false-positive corrections below |
| `src/db/db.ts` | N | F | Existing table/domain coverage plus X05 schema-version upgrade/dedup lifecycle |
| `src/db/merge.ts` | E | F | Sync full read; append-only merge policy confirmed, not a missing overwrite by default |
| `src/db/outbox.ts` | E | I | Both scopes full; S3 queue revision, enqueue, acknowledgement boundaries |
| `src/db/remoteOrderUndo.ts` | P | I | Sync full; pure fingerprint/completeness/version predicates, row domain for S13 |
| `src/db/repo.ts` | N | T | Repo full; direct 61–140 startup settings, X05 complements existing session migration |
| `src/db/seed.ts` | N | F | Earlier sync-relevant scope; X05 entire seed marker/content lifecycle |
| `src/db/sessionLogic.ts` | P | I | Repo full; pure grouping, selection and session-merge transition functions |
| `src/db/sync.ts` | E | T | Sync full; direct 470–510,555–630,780–983,2745–2784 validation/marker/finalization checks |
| `src/db/syncControl.ts` | E | F | S1 control/lease; transaction semantics used in triage |
| `src/db/syncDefaults.ts` | P | I | Sync full; configuration/default definitions, no separate autonomous lifecycle claimed |
| `src/db/syncProtocol.ts` | E | T | S2/S8 existing full scope; direct 250–265,380–404 confirms ambient transaction joining and finalization |
| `src/db/syncReconcile.ts` | E | I | S10 immutable baseline transport/ack; existing full scope |
| `src/db/syncReconnect.ts` | E | I | S10 preview/choices/confirmation; existing full scope |
| `src/db/syncResolve.ts` | P | F | Pure conflict decision/business-time/backoff functions used by sync machines |
| `src/db/syncTypes.ts` | P | I | Sync full; control/lease state and error type declarations |
| `src/db/types.ts` | P | I | Repo full; persistent domains and constants/empty data |
| `src/db/util.ts` | P | I | Repo full; UUID/time/money/quantity helpers, no retained lifecycle |
| `src/types/build.d.ts` | P | F | Build constant and ambient Node API declarations |
| `src/types/glasskit-droplet.d.ts` | P | F | External droplet API declaration only; no local gesture implementation |
| `src/ui/AppShell.tsx` | N | F | X06/X07/X08/X09/X13/X20; former scope covered only editor props/routing fragments |
| `src/ui/CloseSessionFlow.tsx` | E | I | R13 complete close/reopen/result orchestration |
| `src/ui/CloseSessionSheet.tsx` | E | I | Repo full; close-preview/result presentation and advisory predicates |
| `src/ui/ErrorBoundary.tsx` | N | F | X03 error capture/reset by route/reload |
| `src/ui/MorePage.tsx` | P | F | Prop-only summary and sync-status priority projection; actions delegated |
| `src/ui/ProductPicker.tsx` | N | F | X10 q/category/mode-dependent dispatch plus Sheet arming |
| `src/ui/RecordEditor.tsx` | N | F | Existing R11/R12 plus X11/X12 continuous-entry, receipt, pending-product consumption, leave confirmation |
| `src/ui/RecordLineCard.tsx` | N | F | X14 text-edit/commit/hint/gesture ordering |
| `src/ui/SyncPanel.tsx` | E | F | S15 panel presentation machine; help/disable/preview gates expanded in X19 |
| `src/ui/UpdateBar.tsx` | N | F | X02 banner projection/dismiss/update triggers |
| `src/ui/actionSlot.tsx` | P | F | Stateless context/portal selector; dynamic node lifetime owned by X06 in shell |
| `src/ui/kit.tsx` | N | F | X09 Sheet stack/history/focus/scroll locks; X15 ProductForm; stateless controls/Toast rendering |
| `src/ui/pages/HistoryPage.tsx` | N | F | Existing R16 plus X16 date filter/detail/confirm substate |
| `src/ui/pages/ProductsPage.tsx` | N | F | X15 management/search/create/edit/archive/delete/recovery entry flow |
| `src/ui/pages/PurchasePage.tsx` | N | F | Existing R15 plus X17 picker/new-product/today-list/native details/hint substates |
| `src/ui/pages/RecordPage.tsx` | N | F | Existing session UI plus X18 cross-day/empty reminders and reopen flag |
| `src/ui/pages/ReportPage.tsx` | N | T | Existing full read; direct 1–72,550–1177 X16 sort/selection/sheet predicates and correction |
| `src/ui/pages/SettingsPage.tsx` | N | F | Existing S15 clear flow plus X19 setting drafts/import preview/undo/snapshot/conflict/update projections |
| `src/ui/pages/StockPage.tsx` | N | F | Existing R14 plus X17 filter/hint/raw-input-invalid transitions |
| `src/ui/quantityInput.ts` | P | F | Pure normalization result `{text,tooLong}|null`; X14/X17 callers own transient lifecycle |
| `src/ui/recordDraft.ts` | E | I | R12/R17 persistence plus last-pay storage; previous full source scope |
| `src/ui/sellSession.ts` | N | F | X21 dormant sessionStorage cart adapter; no src caller found |
| `src/ui/useAppUpdate.tsx` | N | F | X02 SW registration/check/update/takeover/later lifecycle |
| `src/ui/useBoot.ts` | N | F | X01 startup ordering/errors/retry/export |
| `src/ui/useRecordDraft.ts` | E | I | R12 full draft editing/persistence/validation lifecycle |
| `src/ui/useSync.ts` | N | T | Existing S15; direct 174–418 X20 impact/undo notification retention and startup interaction |

R = numbered machine in repo inventory; S = numbered machine in sync inventory. P classification does not mean irrelevant to modeling: pure functions define transitions or observations for the owner machine. External browser/React/GlassKit internals are outside this source-file matrix; declared external APIs are not evidence that their implementations were audited.

## New machine inventory

IDs X01–X21 group related local machines for readability. A group can contain several independently changing variables; these are explicitly listed. No numerical total of “all machines” is inferred from these groupings.

### X01 — startup orchestration and render readiness

Sites: `src/ui/useBoot.ts:25–62,64–94`, `src/App.tsx:64–67,391–430`, `src/main.tsx:11–20`.

- Variables/domains: `ready:boolean` initially false; `bootError:string|null`; `migrateError:string|null`; effect-local `alive:boolean`; `data:AppData|undefined` from live query. Composite shell gate is `!boot.ready || !data`, not just `ready`.
- Effect order inside the boot task: attempt `snapshotBeforeOpen()` (failure swallowed) → `completeRecoveryCleanup()` → stable device ID → bootstrap settings → seed → migration. Migration failure sets `migrateError` but continues to `ready=true`; earlier failure sets `bootError`, then also sets ready. `alive=false` suppresses state publication after cleanup, **does not cancel DB work**. StrictMode may therefore have two asynchronous boot tasks, relying on subordinate idempotence/transactions.
- Retry migration has success/failure transitions and toast; no separate retry-busy variable (`64–72`). Export-latest has no-snapshot / blob download / failure outcomes and revokes the object URL after 3 s (`74–91`).
- Persistence/tx: no umbrella transaction. Cleanup/device/default/seed/migration have separate boundaries; download is external. Intended predicates: startup failure is visible, migration failure preserves ability to record, no state update from a retired effect, pre-upgrade backup precedes first main DB upgrade (an intended property requiring cross-hook verification; see C1).

### X02 — application update consent, registration and takeover

Sites: `src/ui/useAppUpdate.tsx:4–59,61–125`, `src/ui/UpdateBar.tsx:9–46`, `src/ui/pages/SettingsPage.tsx:632–665`, `src/main.tsx:12–20`.

- Variables/domains: `registration:ServiceWorkerRegistration|undefined`; `error:string|null`; `later:boolean`; `checking/updating/checked:boolean`; synchronous `busy:ref<boolean>`; `initialController:ServiceWorker|null`; external `needRefresh:boolean`, `registration.waiting:SW|null`, current controller; derived `unavailable:string|null` for DEV/unsupported.
- Registration callback stores registration; registration error records error. Dismiss sets later and best-effort sessionStorage `yh-update-later='1'`. Banner appears iff `needRefresh && !later`; settings update entry remains independent of later.
- Check guard `busy || unavailable || !registration` returns; otherwise sets busy/checking, clears error/checked, awaits `registration.update()`, sets checked only on success; finally releases both flags.
- Update guard `busy || unavailable` returns; missing waiting worker throws. Add controllerchange listener and 15 s timeout, send the sole local `updateServiceWorker(true)` request. Only controller equality with the captured waiting worker resolves; initial-controller absence triggers explicit reload. Errors preserve current app and permit retry; finally removes listener/timer and releases busy/updating.
- Boundary: sessionStorage, React/ref state, SW process and reload are non-atomic. Intended predicates: no auto-SKIP_WAITING solely from discovery/dismiss/settings navigation; check/update single-flight; completion requires takeover, not message-send success. Actual browser/plugin behavior needs runtime evidence. Existing regression evidence: `scripts/e2e-update.py:150–195,201–239,246–299` tests real SW discovery/later/settings, both controller branches, one reload/one SKIP_WAITING, check failure/retry and unsupported environment. Read only, not executed here; timeout and all unmount cases are not established by those ranges.

### X03 — error capture, route reset and root reload

Sites: `src/ui/ErrorBoundary.tsx:26–56,60–96`, `src/ui/AppShell.tsx:655–718`, `src/main.tsx:15–18`.

- `error:Error|null`, initially null. Descendant render/lazy rejection → error; componentDidCatch logs and calls optional onError. Explicit reset or changed resetKey **while error exists** → null/remount. Rendering selects children or node/function fallback.
- Page resetKey is the shell route fingerprint; shell boundary has no changing key and uses reload. React.lazy caches rejected imports (`ErrorBoundary.tsx:76`), so clearing boundary error alone is not proof of re-fetching a bad chunk.
- No durable state/DB tx. Predicate: failed secondary page must not retain error fallback across a route change or take down the entire shell; reload is explicit user action. No dedicated boundary/chunk-failure regression inspected or claimed.

### X04 — pre-open backup and snapshot retention

Sites: `src/db/backup.ts:22–58,61–106,114–145,159–194`.

- State: raw-open `created:boolean`, `idb.version:number`, snapshot `reason ∈ {close,manual,pre-migrate,pre-recovery}`, persisted snapshots with numeric auto-id and `at`, transient keep/date sets; main DB may be unopened/existing/new/upgraded. Schema current version is 8 (`src/db/db.ts:63`).
- Raw IndexedDB open without version marks newly created DB and returns without snapshot; existing DB requires snapshot iff version < 8 OR migration flag is absent/non-current and any order lacks sessionId. Reads each object store in its **own readonly transaction**; absent store → []; builds v2 backup; persists in independent backup DB; prunes; closes raw main connection in finally. Block/error reject; caller permits startup after snapshot failure.
- Normal createSnapshot obtains device ID/export unless captured data supplied, adds row, then prunes in a later operation; snapshot and main write are not atomic. Retention keeps newest-by-at representative of three UTC date strings, latest pre-migrate, and highest auto-id pre-recovery (`70–95`). Restore requires found snapshot then delegates to paused local replacement.
- Predicates: main clear/upgrade must not clear backup DB; recovery snapshot must precede replacement; clock rollback must not evict latest recovery by insertion order. Different-store snapshot reads are not a whole-ledger transactional snapshot; coherent capture requires its caller's maintenance or a later requirement, not assumed here.
- Evidence already present: `tests/data-recovery.test.ts:241–281` tests marker-write rollback, clear preserving settings/backup, legacy restore and snapshot delegation; this pass read those assertions. Earlier sync inventory documents recovery snapshot ordering. No execution claimed.

### X05 — schema upgrade, stable identity, defaults, seed and legacy session migration

Sites: `src/db/db.ts:79–143`, `src/db/repo.ts:82–125,963–1027` (migration already R1), `src/db/seed.ts:36–71`.

- Version state progresses through declared v1…v8 schema upgrades. v5 transient `keep:Map<kind:recordId,{id,at}>` deletes older duplicate conflicts in the upgrade transaction; malformed id/kind/recordId rows are skipped. v6/v7/v8 add pending/undo/meta stores. Predicate: upgrade preserves business tables while adding stores/indexes; dedup only establishes its stated valid-key grouping, not arbitrary malformed-row repair.
- Device-id state absent/empty → uuid; existing truthy value unchanged. Check/write occurs in settings+syncMeta rw tx with `assertWritable` outside and inside (`repo.ts:83–92`). Device identity is not an ordinary synced setting.
- Defaults: present-key map read before write; only missing keys get defaults, empty strings count as initialized. If operatorSelf key is missing and trimmed legacy operatorA is nonempty, copy it. Write defaults through writeWithOutbox; local-only filtering still applies. This is a distinct missing/empty domain, not generic falsy-defaulting.
- Seed marker `settings.seeded.value ∈ {'yes',other,absent}`; count 0/nonzero; `planted:boolean`. In products+settings+outbox+syncMeta rw tx: already yes → no-op; nonempty products → mark yes only; empty → fixed sample-1…8 rows + marker yes + outbox atomic; signal sync only after planted commit. Fixed IDs and tx recheck make StrictMode duplicate initialization idempotent. Seed includes syncMeta but does not itself call assertWritable: see C2.
- Migration `sessionsMigrated` uses its own exact current marker, grouping of missing-session orders, closed session creation and atomic sessions/orders/settings/outbox write per earlier R1. Existing tests read here: `tests/session-migrate.test.ts:29–89` verifies grouping/totals, idempotence, empty-data marker and preservation of existing bindings. Marker nomenclature must be modeled per implementation rather than assuming all initialization flags use `'yes'`.

### X06 — navigation, lazy page lifecycle, scroll restoration and action-slot ownership

Sites: `src/App.tsx:33–35,274–278,295–307,341–409`; `src/ui/AppShell.tsx:45–57,270–274,501–517,639–718,922–981,1104–1125`; `src/ui/actionSlot.tsx:22–50`.

- Variables: `tab ∈ {record,purchase,stock,report,more}`; `sub ∈ {products,history,settings,null}`; editor null/new/edit/patch (R11); derived route key `${tab}|${sub??''}|${mode}:${orderId??sessionId??''}`; lazy import unresolved/resolved/rejected; idle preload handle. Rendering precedence editor → settings → products/history → tab; no requirement that sub implies tab=more.
- Selecting tab clears product-return intent and sub, sets tab; back clears intent and sub. Editor history shortcut clears editor, sets report and sub null (`AppShell.tsx:702–706`). Open editor remount key is mode/target-specific. Idle preload scheduled after 1200 ms or idle callback timeout 2500 ms, cancelled on unmount; imports themselves have no cancellation state.
- `scrollMemo:Map<routeKey,number>`, `restoringRef:boolean`, main DOM ref. Captured scroll updates map only for contained main/data-scroll-root targets, non-editor, not restoring. Route layout effect restores saved top immediately and on two animation frames; cleanup cancels pending frames and releases restoring; editor uses document scroll and is skipped.
- `actionSlot:HTMLDivElement|null` becomes attached node through callback state. Stateless ActionBar renders inline for null, portal for node; mount/unmount belongs to shell. Portal preserves React state/events but changing target can affect subtree mounting; no independent persistence/DB tx.
- Predicates: restoration must not overwrite remembered user position with its own programmatic scroll; action bar must remain rendered with no provider; route errors reset on same fingerprint. DOM geometry assertions require browser validation; comments claiming structural nonintersection are not treated as proof here.

### X07 — theme preference synchronization

Sites: `src/ui/AppShell.tsx:84–114`, settings theme trigger `src/ui/pages/SettingsPage.tsx:253–260`.

`theme ∈ {dark,light}`; only saved exact `light` initializes light, all else/error → dark. Toggle flips; effect updates root dataset, best-effort localStorage `yh-theme`, then meta theme-color. Storage failure leaves in-memory/DOM transition active. No cross-tab storage-event synchronization exists in this hook. Intended predicate: dataset/meta correspond to current state after effect; persistence failure does not stop meta update. No DB tx.

### X08 — global toast priority, expiry, pause and action

Sites: `src/ui/AppShell.tsx:381–496`, `src/ui/kit.tsx:246–295`, hide gate `src/App.tsx:417`.

- `toast/toastRef:ToastItem|null` with `msg,tone ∈ success/error/warning,action?`; timer handle/undefined; end/remaining milliseconds. A new toast replaces existing unless current action label includes 撤销, its end > now, incoming has no action and tone is not error. No queue. Duration action 6000; else error 5200, warning 4000, success 2600.
- Arm clears old timer, sets remaining/end, schedules clear. Hover/focus pauses and records max(0,end-now); leave/blur resumes or clears when remaining <= 0. Action invokes captured callback then clears. Error close clears. Hidden (close preview/result) suppresses render, not the timer or underlying toast.
- Memory/timer only; undo callback may cross DB boundary independently. Predicate: ordinary notification should not replace live undo opportunity; errors may replace it; displayed action is not itself proof undo succeeded. Candidate C3 records an independently visible timer ordering concern, not a proven ledger defect.

### X09 — Sheet animation, dismissal, top-layer focus, body lock and browser history

Sites: `src/ui/kit.tsx:301–495,540–713`.

This is several coupled transient machines, all absent from the original indexes:

| Submachine | Exact state/domain | Triggers, guards and effects | Boundary / intended predicate |
|---|---|---|---|
| Animation/close | per-instance `active:boolean`; stable Symbol token; closeTimer/undefined; latest onClose/dismissible refs | mount rAF → active; close → false, replace 260 ms timeout → latest callback; unmount cancels rAF/timeout. Backdrop only when dismissible && !arming, X disabled when !dismissible; Esc checks top and latest dismissible. | No storage; component presence and active differ during exit. Repeated close reschedules callback. |
| Visible layer stack | module `sheetStack:symbol[]` | active effect pushes/pops token; immediate exit relinquishes stack before delayed parent removal; cleanup removes last matching token | Only top active sheet handles Esc/Tab; stack identity must remain stable across renders. |
| Scroll lock | module `sheetLockCount:nonnegative integer`, savedY:number, lockScroller:HTMLElement|null | mount increments; only 0→1 chooses contained marked scroll root/main unless editor/overflow visible, else fixed body. Cleanup decrements; only 1→0 unlocks/restores original top. | DOM effect, no tx. Nested layer may not replace original saved scroll position. |
| Focus trap/return | prevFocus:HTMLElement|null, panel ref, initialFocus ∈ panel/first, current focus and query-derived focusables | mount focuses panel by default or first non-close control; top-only Tab wraps, no controls focuses panel; unmount removes listener, unlocks and restores previous focus | Background must not receive keyboard focus through top sheet Tab; nested lower layers must not steal it. |
| History guard | `sheetHistory:symbol[]`, `sheetHistoryEntry:Map<token,{close,dismissible}>`, `suppressNextPop:boolean`, `popGuardBound:boolean`, `pendingPops:integer`, popTimer/undefined, external history.state `__yhSheet` | mount pushes token and either consumes pending pop or pushes history; cleanup removes token and adds debt only if current history state is ours. Flush decrements debt, marks suppression and calls back; resets debt if state isn't ours. User pop first consumes suppression or repushes placeholder, then dismisses top only if allowed. | Browser history is asynchronous, non-atomic with effects. Deferred debt handles StrictMode cleanup/remount; do not model history stack as identical to active stack. Busy return must not escape app. |
| Entry arming | `arming:boolean` supplied by owner | suppress backdrop callback; CSS consumes pointer interaction while armed; keyboard intentionally remains usable | No timer in Sheet itself: owner X11 owns 400 ms release. |

`ConfirmSheet` is a stateless adapter (`kit.tsx:717–754`): busy disables buttons and supplies `dismissible=!busy`. SearchField's clear action focuses its input (`187–211`); rowProps keyboard dispatch requires target===currentTarget (`223–239`), so nested actions do not dispatch a row a second time. These are guarded transitions with DOM focus effects, not persisted business states.

Read regression evidence: `scripts/e2e-sheet-keyboard.py:35–47,55–86` asserts initial reverse-Tab containment, nested Tab/Shift+Tab reachability and one-layer Escape. `scripts/e2e-ui-edge.py:121–154,159–173` exercises X/Esc/backdrop/browser-back stock cancellation, isolated drafts and hint timer clearing. Those assertions do not prove all history-debt/StrictMode/rapid multiple-pop interleavings or actual phone gesture behavior.

### X10 — product picker search/category and add/pick dispatch

Sites: `src/ui/ProductPicker.tsx:23–83,89–105,117–155,163–198`.

`q:string`, `cat ∈ {全部,炮,烟花,儿童,组合}`; external `mode ∈ add/pick`, arming boolean, selected quantity map and product list. Search/category change derives nonarchived list, category+casefolded name filter and stable sort. Clear search empties q only (does not reset category). Pick row calls onPick and returns; add row calls onAdd and remains open. Closure belongs to parent in pick mode; onDone for X/backdrop/back/done via Sheet. No durable state or own DB write. Predicate: a pick dispatch must not also add to cart; archived products are excluded at render time. `selectedKinds=map.size` is owner-supplied and is not re-derived from positive quantities.

### X11 — continuous record entry, picker arming, receipt expiry and leave confirmation

Sites: `src/ui/RecordEditor.tsx:35–47,135–159,183–237,239–319,339–343,548–566,605–633`.

- `pickOpen/pickArmed:boolean`; openTimer/armTimer; `swallowSubmitRef:boolean`; `receipt:{text,undo?}|null`; `receiptLeaving/receiptBusy/confirmClose/busy:boolean`; original draft ref. Submission guards busy, swallow and blocked reason plus draft validation. `effectiveNext = mode !== edit && andNext`.
- Success+next clears draft storage/debounce and draft lines/note, sets inline receipt/undo; swallow=true; after 600 ms opens picker, armed=true, swallow=false; after 400 ms disarms. Manual open cancels both pending timers, clears swallow/armed and opens immediately; close clears open/armed. Unmount clears open/arm timers.
- Receipt timer exists only while receipt && !pickOpen; schedules fade at 5740 and removal at 6000 ms; opening picker cancels these timers; closing restarts full interval (not remaining-time accounting). Undo requires receipt.undo && !receiptBusy; success replaces with plain success receipt, failure with error text, finally releases. Own business undo closure chooses update/delete/undoPatchedRecord according to mode (R11/R12).
- Close request: blocked editor cancels directly; otherwise nonempty lines or trimmed note opens confirmation; empty cancels. Confirm leaves; cancel keeps editing. Payment-only draft is treated as empty for this close guard.
- Persistence is owned by R12 and repository atomic business/outbox writes, not these timers. Predicates: no extra submission during auto-picker gap; edit never becomes a continuous new order; receipt opportunity should be available after picker closes; leaving does not silently write an order.

### X12 — create-product round trip, stale-return fencing and pending consumption

Sites: `src/App.tsx:40–63,251–262,295–307,341–385,400–409`; `src/ui/RecordEditor.tsx:173–181,613–616`.

`createProductIntentRef:EditorState|null`, `createProductReturnRef:object|null` identity token, `pendingProductId:string|null`, consumedPendingRef:string|null; recovery draft is existing R17. Editor snapshots synchronously before navigation; if editor exists, stores full mode/target/resumeDraft and opens product subpage. Product-create callback only acts if intent exists; consumes intent before async reads, allocates return token. For edit/patch re-read ledger and require token equality; edit requires existing nonvoid order+existing open session, patch existing closed session. Invalid/unreadable target retains blocked recovery rather than redirecting to a new target. Valid result clears sub, sets pending id, restores original editor. Finally clears only matching token. Back/tab/cancel invalidates old tokens so late reads cannot reopen editor.

Editor waits until productById contains pending ID, marks consumed ref **before** acknowledgement and addProduct, then parent clears pending. Memory intent is one-use, while explicit recovery persists separately. No cross-navigation transaction; product creation is committed before return validation. Predicates: normal management create never steals route; returned edit/patch preserves target and complete draft (including empty lines/payment); add exactly once after live-query product arrival.

Concrete regression evidence read: `scripts/e2e-stability.py:256–266,286–309,312–360,363–426,429–449` verifies unchanged/empty draft preservation, payment, cancelled intent, ordinary create staying on products, same original order, and second-page close invalidating the edit with blocked retained recovery. This does not establish every post-validation race.

### X13 — sample onboarding acknowledgement and per-session deduplication

Sites: `src/ui/AppShell.tsx:81–82,983–1008`, `src/App.tsx:82–83`.

`hasSample:boolean`, durable `sampleNoticeDismissed == '1'`, memory sampleToastShown:boolean, sessionStorage `yh-sample-toast-shown == '1'`; editor/tab guard. Only sample && !dismissed && !editor && record && not shown triggers; session flag and ref set before toast. Acknowledgement invokes `setSetting(sampleNoticeDismissed,'1')` asynchronously; missing storage falls back to ref. Predicate: remind at most once per tab session unless previously acknowledged persistently. Display can be suppressed by toast priority even after session marker is written; that is a coverage concern, not proof of lost data.

### X14 — record-line text editing and pointer/blur commit ordering

Sites: `src/ui/RecordLineCard.tsx:45–108,126–150,156–199`; pure normalization `src/ui/quantityInput.ts:16–43`.

`editing:boolean`, `qtyText:string`, `qtyHint:string`, hintTimer/undefined; derived factor and display from draft qtyBase. External display synchronizes text only while !editing. Focus enters editing and selects immediately plus next frame; normalize fullwidth digits → ASCII; decimal/comma returns null and restores current display with hint; overlong returns truncated text and hint; positive text updates parent live, empty/0 waits for blur. Commit leaves editing, invalid/empty/<1 → 1; else rounds display text and sends numeric qty. Pointerdown prime commits before ± and base-unit click; subsequent blur may also commit. **Box button lacks onPointerDown prime at 147**, so the comment that both unit controls share prime is not literally true (C4).

Hints replace prior timeout, clear after 2200 ms, cancel on unmount. Enter blurs. Amount focus also selects now/next frame. All line/price business mutation belongs to parent hook; this is transient raw text versus accepted draft state. Intended predicate: typing should not be overwritten while editing; pointer/blur order must not apply stale typed quantity after a button mutation; illegal decimal never becomes concatenated integer. No dedicated assertion for the missing box pointerdown was inspected.

### X15 — product form validation and product-management lifecycle

Sites: `src/ui/kit.tsx:759–914`; `src/ui/pages/ProductsPage.tsx:44–101,127–152,187–265`.

- Form variables: name/unitBase/boxQty/price/err:string; category enum; negotiable/saving:boolean. Init copies Product or defaults once. Submit guard saving; require trimmed name, valid nonnegative money, finite integer bq>=0; set saving and await onSave. Trim/fallback unitBase '个'; error stays in form; finally releases saving. Inputs remain editable; Sheet has default dismissible (no busy override here).
- Management variables: q:string, `editing:Product|'new'|null`, delConfirm/saving/deleting:boolean, delError:string. List search then sorts archived after active. Create/edit save guard saving, commits repo action; success closes, create invokes onCreated; failure thrown back to form. Archive toggle independently uses saving and flips **captured editing.archived**, success closes, failure toast. Delete requires editing existing product and !deleting, calls repository delete/archive semantics, success clears both sheets, failure keeps confirmation with error.
- No new persistence other than repo operations (R9), which own product+outbox tx. Predicate: failed write must keep actionable error; create callback must not fire for edit/archive; used product deletion archives. Captured editing object is not a live row. ProductForm's saving and ProductsPage's saving/deleting are distinct gates, not one globally serialized lifecycle. Busy dismissal/concurrent action interaction is candidate material (C5), not a confirmed duplicate.
- Product form boxQty change filters nondigits (`kit.tsx:877`), unlike the explicit decimal rejection used by quantityInput callers. This is an observable normalization difference; whether box-rule policy requires rejection is not decided here.

### X16 — history/report view selection, sorting and auxiliary sheets

Sites: `src/ui/pages/HistoryPage.tsx:37–83,150–172,204–209,255–345`; `src/ui/pages/ReportPage.tsx:38,566–595,821–829,895–935,1011–1018,1028–1033,1068–1173`.

History `range ∈ {7,30,all}`, openId:string|null, voidConfirm/voiding:boolean, restoring:string|null, voidError:string. Changing range changes derived date window only; detail target resolves from entire orders array independently of filtered range. Open/close detail and void confirm are separate booleans; remote deletion can remove derived open while flags persist. Existing R16 covers business void/undo; this extends its navigation/filter state and missing-target render predicates.

Report `mode ∈ current/history`, pickedId:string|null, pickerOpen/patchedOpen:boolean, voidedSheet ∈ today/session/null, restoring:string|null; MarginTable `sort ∈ gross/revenue/qty`. Current selects local open else newest closed; history selected id else newest closed. Picker “current” sets mode+closes; history sets pickedId+mode+closes. Patched requires selected; deleted list selects today/session; sorting always prioritizes incomplete-cost rows then descending selected metric. No DB writes for view transitions; copy uses current selection/predicate, clipboard success/error feedback (`970–997`). Predicates: view choice does not change today's total or ledger; visible session status comes from selected.status; sorting never hides unknown cost.

Verified correction: old R16 claimed stale pickedId makes aria-pressed point at the missing id. Actual `ReportPage.tsx:1135` uses `mode==='history' && s.id===selected?.id`, **not pickedId**. Fallback may be implicit, but the claimed aria mismatch is false.

### X17 — stock/purchase filters, hints, raw-input rejection and nested entry paths

Sites: `src/ui/pages/StockPage.tsx:32–130,203–232,273–303,398–448,580–595`; `src/ui/pages/PurchasePage.tsx:41–79,112–147,283–299,323–371,413–523`.

- Stock adds q:string, onlyLow:boolean; low filter `inv<=0` + active/search. Toggle/reset/clear affect list only; openId still resolves from all products. Hint string/timer reset when opening/closing or switching product. Opening input adds openingQty:string, openingUnit base/box, openingError:string, `openingInputInvalid:boolean`; decimal rejection sets invalid+error without replacing old qty; overlong stores truncated qty **and invalid=true**; valid edit resets invalid. Submit explicitly blocks invalid even if retained numeric text is valid; existing R14 covers ref-based write fence and subview return.
- Purchase adds pickerOpen/newProduct/todayOpen:boolean; qtyHint/timer and errors; picker selection resets unit base and product error then closes/focuses qty next frame. Empty-picker create closes picker and opens product modal. Product modal save creates row, sets productId, closes modal, toast; this path does **not** call changeProduct/reset unit (`497–502`). Today drawer closes and clears delError; delete confirm separately keyed by batch id. Native `<details>` open/closed is browser DOM-owned, uncontrolled and reset by remount (323–371).
- Purchase/adjustment rejected decimal only changes hint and retains prior accepted quantity; overlong accepts normalized truncated text with hint. They lack openingInputInvalid's sticky commit veto. This difference is a real guard/domain distinction; it is not automatically a policy defect.
- All search/hint/drawer state is memory/DOM; only save crosses repo tx. Intended predicates: product-specific adjustment drafts/timers reset; opening cannot submit previously accepted value after illegal input; pick focus lands after Sheet focus-return cleanup. Existing read assertions: `scripts/e2e-opening-stock.py:59–118` checks illegal/overlong veto, retained display, double-click one write and base/box conversion; `120–127` excludes opening from purchase list. `scripts/e2e-ui-edge.py:133–173,176–203` checks cancel/failure drafts and timer cleanup. Not run here.

### X18 — cross-day and empty-session reminder lifecycle

Sites: `src/ui/pages/RecordPage.tsx:75–102,119–188,401–459`.

`crossDayDismissed/crossDayOpen:boolean`, crossDayHint/stockHint:string|null, reopening:boolean; derived crossDay is started-local-date < today, empty=orderCount==0. Cross-day hint guarded by date-specific sessionStorage key and dismissed flag; empty hint by session-id-specific key. Each expires after 6 s with effect cleanup. Open cross-day clears both hints and opens sheet; dismiss sets dismissed+closes; “go close” also calls close flow. Render priority cross-day hint over stock hint, neither while panel open. Reopen guard+finally provides progress while delegated App action handles errors. Reminders persist dedup markers per sessionStorage; dismiss state is component-lifetime and not per session id. Predicate: continuing is an explicit acknowledgment of session accounting, not a session migration; hints must not obscure the panel. Clock advance alone does not schedule rerender in this file.

### X19 — settings drafts, shared operation gate, backup/import/undo and list-loading states

Sites: `src/ui/pages/SettingsPage.tsx:166–230,294–306,360–443,541–625,682–821,1027–1071`; `src/ui/SyncPanel.tsx:34–54,68–185,330–468`.

- Machine settings draft deviceName/opSelf/warn:string, initialized from props once, edited locally; blur writes fallback deviceName 本机, operatorSelf 001 if blank, warn 30 if blank. Failure toast retains typed local state; local displayed draft and durable setting may differ. Theme is X07.
- Shared `pending:PendingMerge|null`, busy:boolean, gate:ref<boolean>; run checks gate synchronously, sets before await and releases finally. File select clears native file input for reselection; parse/read current+diff → pending; errors toast. Counts are incoming rows, **not guaranteed actual writes**.
- Danger merge `backupFirst:boolean`, result:MergeResult|null, preMerge:string|null, undoConfirm:boolean; pending-change resets backupFirst. Confirmation captures pre-export JSON in memory regardless of checkbox, optional share/download then importMerge. Success stores preMerge/result, clears pending, writes import timestamp separately. Undo requires preMerge and shared gate, restores local snapshot under maintenance, then clears result/preMerge/confirm and dispatches config event. Native share failure falls back to download (`135–149`). Result-close only clears result, not preMerge. Reload loses in-memory undo snapshot.
- Snapshot UI `snapshots:SnapshotRow[]`, restoreTarget:row|null, snapshotBusy:boolean, helpOpen/conflictOpen:boolean, `conflictRows:ConflictView[]|null` (null=loading), conflictBusy:number|null. Load/read errors become [] in catch; manual backup creates+refreshes, restore uses shared gate+snapshotBusy and paused recovery; conflict adoption sets row busy, writes via sync API then reloads rows, errors toast. These list/loading states are not the same as persisted S11 conflicts.
- Clear `clearStep:0|1|2|3`, pendingCfg:SyncConfig|null, clearOperation:row|undefined, clearError:string|null remain S15, now explicitly coupled to shared ref gate. Step1→2; step2 chooses local clear if no active cfg else captures cfg+step3; step3 requires cfg. Unknown/confirmed retry reloads stored config and reuses durable protocol operation. Cancel does nothing while shared gate busy. Clear-result refresh in finally can itself set read error.
- SyncPanel existing S15 needs its auxiliary gates too: url/key/ledger:string; editing/help/disableConfirm/busy/previewOpen/previewStale booleans; preview nullable; choices dictionary local/remote; previewError nullable; gate and blockedRef guard all tasks/close/edit. Preparing clears old preview/choices/error; confirm requires preview && !stale && choicesComplete; error marks stale; help/disable confirmation are independent layers. Durable transactions belong to S1/S8/S9/S10/S11, not these booleans.
- Intended predicates: no destructive second action before React render because ref gate is authoritative; failed import preserves preview; unknown clear must retry same operation; adopting failure cannot claim success; unavailable list is not proof there are zero stored rows. The read code's catch→[] means some error/empty distinctions are intentionally collapsed and should be retained in future models.

### X20 — remote-impact notification retention and status projections

Sites: `src/ui/useSync.ts:181,195–233,241–272,320–335`; `src/ui/AppShell.tsx:127–233`; `src/ui/MorePage.tsx:44–58`; `src/ui/SyncPanel.tsx:50–66`.

`remoteChanges/changesRef:RemoteChange[]`, toastRef current callback; reportImpact merges bounded latest list, single-change action chooses undo or view reason; multiple changes offer detail action. Clear badge empties ref/state; undo removes only matching type/kind/id on **success**, failure keeps notification. Delayed 900 ms initial-download acknowledgement has no stored cancel handle in this code. This extends S15's scheduling/status machine with the actual notification transitions.

Status projections differ by view: SyncDot checks error first, configured next, online next, initial running next, pending else ok; More checks configured, initial running, offline, syncing, error, deferred, hasMore, connected; SyncPanel prioritizes persisted paused/maintenance then configured/offline/syncing/error/connected. These are pure observations, not independent durable sync truth. Model separately rather than assuming a single global “connected” enum. No ledger tx for badge/notification; undo API rechecks durable authorization (S13).

### X21 — dormant legacy sell-session adapter

Sites: `src/ui/sellSession.ts:3–51`.

State domain stored under sessionStorage `yh-sell-session`: `{cart:CartLine[],operator:string,cat:'全部'|Category,q:string}`; CartLine productId, unit box/base, qtyBase, optional baseBefore, listUnitPriceFen/unitPriceFen. `loadSell`: absent/JSON error/storage failure → shallow EMPTY_SELL; parsed cart must be array, strings type-checked, cat nullish-defaulted without enum validation. `saveSell` best-effort serializes whole state; error swallowed. No own DB tx, timeout or observed mutation reducer. Source-wide caller search found only definitions in this file: **dormant API, not a currently reachable checkout/cart UI**. Still inventory its persisted shape; do not report its obsolete unit-switch comment as a live RecordEditor defect. No concrete regression evidence inspected for this unused adapter.

## Triage: validated corrections before new implementation work

These corrections concern the earlier inventories, not source modifications.

| Earlier claim | Source-backed result | Consequence for later tasks |
|---|---|---|
| Sync G-3: old cleanup reads marker A, recovery writes marker B, cleanup deletes B because token not compared | **Verified false-positive for that interleaving.** `dataRecovery.ts:42–49` reads and deletes in one rw transaction on syncMeta. Recovery writes marker in rw tx including syncMeta (`90–113`). IndexedDB conflicting readwrite transactions serialize, including across connections. Recovery cannot commit B between the cleanup get/delete. If cleanup runs after B it performs B's required disabled/cursor cleanup before removing B. | Absence of token comparison is not evidence of this marker race. Model transaction-level serialization. Does not imply localStorage and IDB are atomic under crash/throw; that separate boundary remains real. |
| Sync G-29: process crash between finishClearOperation and completion deletion can leave partial finalized state | **Verified false-positive for an ordinary transactional crash.** Both awaited deletes plus binding update occur inside one syncMeta rw transaction (`sync.ts:2768–2773`). `finishClearOperation` joins the ambient transaction per existing S8/SP scope. A crash does not expose the midpoint of a committed IDB transaction. | Preserve one commit/rollback action in model, not one crash point per await. Independently persisted replacement completion before finalization remains meaningful. |
| Sync G-37 (and S13 prose): multiple undo rows per order coexist | **Verified false-positive.** Schema is `remoteOrderUndo:'orderId, capturedAt'` (`db.ts:141`), table primary key orderId (`76`). A put at same orderId replaces row, not appends a version. | Model at most one row per orderId. Retention ordering does not imply multiversion identity. |
| Repo G20: incoming void flag ignored in add-only import is a defect by itself | **Policy mismatch, not established defect.** `merge.ts:1–3,98–115,156–168` explicitly specifies append-only ledger union. Settings UI states “合并只增不减” (`SettingsPage.tsx:923`). Same-id edit/void propagation belongs to sync, not this import policy. | Model add-only import. A future policy change needs a separate requirement; do not “fix” by overwriting orders from backup on this evidence. |
| Repo SM6 T5 gap: inbound opening with nonzero cost passes sync validation | **Verified false-positive for validated remote path.** `sync.ts:905–910,956–959` rejects nonzero opening cost and requires parseable explicit timestamp; origin restricted to absent/purchase/opening. | Keep import/raw restore as distinct less-validated boundaries; do not generalize absence of checks there to validated inbound sync. |
| Any broad “legacy line defaults are missing” concern | **Already normalized on sync path** at `sync.ts:961–978`: discount=0, gift=false, unit=base, base qty from qtyBase, unit/list prices derived, finite result recheck. Box display qty is deliberately not fabricated. | Narrow any residual claim to the exact missing field/path; session patchedCount is not normalized by this block. |
| Repo R16 stale pickedId causes aria-pressed to reference removed id | **Verified false-positive for aria claim.** `ReportPage.tsx:1135` checks actual selected?.id. | Implicit fallback selection can remain UX triage, but wrong aria-selected explanation should not be carried forward. |
| Repo R2 G21: legacy 12-key summary can *never* equal 15-key report, so *every* later trigger rewrites | **Overstatement.** First rewrite replaces stored summary with computed report; a second unchanged computation can compare equal. Earlier R2 T10 itself describes whole-object canonical comparison and replacement. | Potential one-time legacy shape normalization is not inherently unbounded repeated churn. Requires actual repeated-shape producer to support churn. |
| Sync G-26: push can use undefined protocol between commit and runProtocols.set | Existing inventory itself concedes no current caller interleaving. `sync.ts:470–489` returns from negotiation only after map set; a hypothetical future call to internal push is not current defect evidence. | Keep as cache-order modeling detail, not a demonstrated reachable failure. |

`writeRunMarkers` (`sync.ts:497–502`) opens an r transaction on syncMeta and asserts lease in it (`syncControl.ts:41–44` joins ambient scope) before synchronous localStorage effects. A conflicting pause/maintenance rw transaction cannot commit between that assertion and those synchronous effects. LocalStorage torn multi-key writes and failure-after-write are still possible; **cross-tab stale-marker-after-pause** must not be claimed without honoring the shared IDB transaction lock. Conversely no blanket conclusion that all external I/O is safe follows from these corrections.

The repo's R3 intended equality between patchedCount and live nonvoided patch-list size is also too strong as a universal invariant: `ReportPage.tsx:306–312` is quoted by the original survey as explicitly acknowledging deletion can reduce displayed rows while lifetime count remains. Distinguish lifetime patch-operation count from current visible rows before declaring every mismatch a bug. Missing patchedCount arithmetic on unvalidated backup/raw restore remains a separate candidate; session schema requires status as string (`sync.ts:844–852`), so claims that ordinary validated sync installs undefined/null status need narrower path evidence.

## Prioritized new candidates — no fixes or execution in this audit

| ID | Candidate and concrete evidence | Status / intended predicate / next evidence needed |
|---|---|---|
| C1 | **Pre-migration snapshot ordering across boot consumers.** useBoot awaits raw snapshot first (`useBoot.ts:34–40`), but App mounts `useLiveQuery(loadAll)` and useSync without ready gating (`App.tsx:64–67`). useSync effect immediately invokes readSyncControl/refresh and syncNow (`useSync.ts:204–209,392–393`), both capable of opening main Dexie while raw snapshot is still awaiting store reads. | High-impact **candidate**, not a reproduced lost-backup defect. Intended predicate is “pre-migrate snapshot before first upgrade/main mutation,” not merely first await in one hook. Need cold old-schema browser fixture observing raw-open/upgrade/snapshot order and backed-up row content; existing session-migration unit assertions do not establish cross-hook ordering. |
| C2 | **Startup seeding bypasses maintenance write assertion.** seed tx includes syncMeta but contains no assertWritable (`seed.ts:56–69`); useBoot reaches it after earlier identity/default operations, so another tab could enter maintenance between these operations. | High-impact interleaving **candidate**: including a table alone is serialization, not checking its maintenance bit. Require explicit maintenance-acquire versus seed schedule before proposing changes. Fixed IDs and seed tx already prevent duplicate StrictMode seed; do not report that as a defect. |
| C3 | Global toast clear/action does not cancel timer (`AppShell.tsx:406–409,484–489`); an action can synchronously show another toast through callback before clear runs, or a paused undo uses end-time to determine priority (`421–457`). | Transient notification **candidate**. Direct code establishes ordering, not a corrupt ledger. Need trace for synchronous replacement and hover/focus timing; asynchronous repo undo completion often emits later, so not every action loses feedback. |
| C4 | Box unit button omits primeQty pointerdown while base/± use it (`RecordLineCard.tsx:132,147,157,199`), contrary to blanket comment at 85–89. | Verified coverage/guard asymmetry; behavioral **candidate** on iOS/blur ordering. Need real input→box gesture trace checking qtyBase and displayed qty, rather than infer from missing handler alone. |
| C5 | ProductFormModal default Sheet is dismissible while saving (`kit.tsx:797–829`), extra archive/delete actions use separate ProductsPage flags (`ProductsPage.tsx:203–229`), and no synchronous ref fence exists for these actions. | **Candidate**, not proven duplicate-write defect. Need slow IDB write + close/reopen/archive/delete schedule, checking exact persisted product and one-use product-return intent. Existing sheet-keyboard regression tests navigation, not pending-write serialization. |
| C6 | SnapshotSection load failure maps to empty list; conflict load failure maps to zero rows (`SettingsPage.tsx:369–380,418–425`); local setting drafts can differ from failed persisted blur writes (`166–182`). | Lower-impact **candidate** for misleading empty/saved view. Source behavior confirmed, product defect status depends on expected disclosure. No speculative whole-settings redesign justified. |

Existing high-impact repository/session/sync candidates remain in their original inventories unless corrected above. They have **not** all been independently verified in this extension. In particular, a code-level absence of a guard, unused field, tolerated invalid state, designed best-effort snapshot, bounded retry, or user-requested append-only merge is not enough to label an actual defect. Source safety claims need reachable transitions and the correct transaction scope; concurrency/clock/browser behavior needs targeted evidence.

## Regression evidence limits and completion boundary

Read relevant concrete script/test assertions only as evidence links, never as passing results. The inspected update, keyboard, opening-stock, UI-edge, stability, recovery and session-migration scripts/tests cover particular paths enumerated above. No test was executed and no count of passing tests is claimed. No dedicated inspected assertion establishes boot-vs-first-Dexie ordering, all nested browser-history schedules, dormant sellSession behavior, every SW timeout/unmount path, or physical iOS pointer/blur behavior.

The matrix has all 51 glob results with no unclassified/unreviewed row. That is **source-file coverage accounting**, with explicit inherited scope for 16 files; it does not prove that 17+15+21 is a canonical or complete count of semantic machines. Later formal work should preserve these transient/UI/storage/browser domains, split or combine groups as needed, and revisit inherited source where a particular property depends on uninspected transitions. This artifact neither changes Formal Task 1's implementation nor accepts production behavior.
