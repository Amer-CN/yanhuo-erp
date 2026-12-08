# sync/G39 — hook finally refresh erased a runtime sync failure

Audited under objective `goal-08434216-a4c4-4567-8d43-c5ecd9f0cf63`; baseline branch `state-machine-followup`, source start `9e1b5b2` (after separately committed G27 fix).

**Disposition: confirmed-fixed** in bounded hook/runtime-projection scope. The error was user-observable in the actual hook state, and `SyncDot` derives its error display from this projection. This is not a persistence/network/back-end defect.

## Source → public hook → observation

- `useSync.syncNow` calls public `runSync`. On thrown network error it enters `catch` and calls `setError(message)`, then its `finally` clears busy/syncing and always awaits `refresh()`.
- `refresh` reads persistent control state and `lastSyncError()` from localStorage. Ordinary `syncNow` only clears `LS.error` after a successful round; it does not persist the caught transient exception. Thus `finally → refresh` set the hook error back to null.
- Actual `AppShell.SyncDot` chooses error state, title/accessible label and red status solely from `sync.error` at `src/ui/AppShell.tsx:127–160`; after refresh it shows normal/offline/pending status. This is the relevant observable. `SyncPanel` also reads `sync.error`.
- Persistent pause reason must remain dominant over an older transient error. A subsequent `SyncBusyError` or other control error is neither success nor explicit state change, so it retains the previous runtime error. Successful sync and explicit config-change events clear it.

## Minimal original RED

`scripts/e2e-followup-sync-error.py` creates an isolated nonpersistent Chromium context, initial `yh-sync-disabled=1`, and installs an origin allowlist restricted to loopback fixture `127.0.0.1:5181`; all other URLs are aborted. It imports and mounts the actual `useSync` module on a DOM element. Only after initial refresh settles does it install a local fixture config, then replaces `window.fetch` with a rejected `TypeError('fixture network failed')`.

- Original source raw `task-sync-G39-red.log` (exit1): actual `useSync.syncNow(true)` returns after finally; observed hook error `null`, rendered content `NO_ERROR`, `lastSync:null`, `syncing:false`, `configured:true`. Assertion fails because the visible error disappears.
- No actual Supabase, PostgREST, SQL, service, saved account or ledger. This observation is the actual React hook/native DOM projection; network is a deliberate local rejected promise. Browser is desktop Chromium, not phone.

## Minimal repair and final native RED/GREEN

`src/ui/useSync.ts` now holds transient runtime error in a hook-local ref:

1. `catch` stores ordinary thrown error text in the ref before `setError`.
2. `refresh` projects persistent `control.reason` first; otherwise runtime error; otherwise persisted `lastSyncError`.
3. successful round clears runtime error; `SyncControlError` is not stored as a transient network failure.
4. explicit `yh-sync-config` event clears runtime error, since this is a user-selected reconfiguration boundary.

No DB/localStorage schema, retry, pause, sync, business data, toast or cloud behavior changed. The same native browser fixture exercises: network failure stays visible across finally/refresh; a real held exclusive lease produces Busy but retains that network error; `pauseSync('restore')` overrides it with persistent reason; after resume a successful legacy-empty fake response clears it and updates lastSyncAt. The first review's Busy finding was reproduced as `task-sync-G39-busy-red.log` before the final one-line correction. Final raw `task-sync-G39-green-final.log`, exit0:

```json
{"candidate":"sync/G39","failure":{"error":"fixture network failed","visibleText":"fixture network failed","lastSync":null},"busyProjection":{"error":"fixture network failed","visibleText":"fixture network failed"},"pausedProjection":{"error":"restore","control":"restore"},"successProjection":{"error":null,"visibleText":"NO_ERROR","lastSync":1796716740021,"syncing":false}}
```

The independent second review approved this code scope and found only the report's missing busyProjection field; this corrected summary resolves that evidence-only Minor.

## Verification

- Exact native browser RED → GREEN logs above; only fetch/network edge is controlled, actual React/Dexie source modules run.
- Focused existing sync projection/control/reconnect suites: `task-sync-G39-focused.log` (exit0).
- Full test final after Busy correction: `task-sync-G39-final-full.log` **39 files /672 tests passed**, 0 skip/failure, exit0. The uncommitted G6/G32 characterization tests (not G6 new-policy acceptance) and G19/G33 API characterizations were present in that integration run; they are not included in the G39 scoped commit.
- `pnpm build` final after Busy correction: `task-sync-G39-final-build.log` tsc/Vite/PWA exit0; established backup chunk warning only.
- Final focused `task-sync-G39-final-focused.log` and repeated browser `task-sync-G39-final-browser.log` exit0. Earlier full/build runs are retained provenance, not substituted for final runs.
- Adjacent `SyncLease_fixed` finite coverage run, `task-sync-G39-tlc/SyncLease-SyncLease_fixed-20261208-154250-468.log`: 220,837 generated /78,192 distinct, raw0, all listed lease actions positive. This model concerns the persisted lease only and does **not** prove the hook projection. No new UI TLC model exists.
- Native browser context allowed only the local Vite fixture origin; its test fetch was replaced by local throwing/success responses. No external HTTP, cloud, SQL, actual ledger, deployment, or physical device test.

Independent source reviews `review-g39` and `review-g39-final` Approved bounded; scoped commit `a1407edb6773caba29d86e85fae2764dbb1e1ad7`. Remaining limit: concurrent separate hook instances can each hold a local runtime error; this fix only prevents the same hook instance's finally refresh from erasing its own failure. Retry scheduling/backoff and actual external server errors retain existing behavior.
