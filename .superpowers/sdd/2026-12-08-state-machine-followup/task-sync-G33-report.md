# sync/G33 — reconnect resume CAS failure and stale preview token

**Disposition: source-refuted for unsafe old-token reuse.** This report supersedes “unverified UI schedule” wording in the inherited candidate table only for the tested public API transition. No production code change was needed.

## Actual source → public API schedule

`confirmReconnect` atomically commits selected union/receipts under the current lease, publishes durable sync metadata, then retires the in-memory preview token before updating localStorage and attempting resume (`src/db/syncReconnect.ts:345-368`). A generation change during metadata storage/resume rejects the operation and leaves sync paused. The UI catches failure, retains the stale notice/preview state and exposes re-preview rather than silently reusing old choices (`SyncPanel.tsx` reconnect UI).

Added regression at `tests/sync-reconnect.test.ts:238-264`:

1. Seed local product and create actual public `prepareReconnect(CFG)` preview.
2. Intercept actual `localStorage.removeItem('yh-sync-disabled')` during confirm; a concurrent `pauseSync('concurrent user pause')` changes generation at the resume boundary.
3. Assert `confirmReconnect(preview,{})` fails; persistent pause/reason remain; capture product and queue unchanged.
4. Attempt old token again; it rejects stale, and product/outbox stay exactly as after the first refusal.
5. Read a fresh preview from an updated fake remote version; its token differs, choices are required, and explicit fresh choice succeeds with sync resumed.

Focused run `task-sync-G19-G33-final.log` includes the test's emitted trace (`resumeCasFailed`, `oldTokenRejected`, `freshChoicesRequired`, `freshConfirmResumed` all true); final full39/674 suite and build also pass.

## Correct scope and rejected intermediate assertion

The first G33 assertion expected a particular refusal wording (`暂停状态已改变，请重新确认`), but the actual correct message was `暂停状态已改变`; this was a test matcher mismatch, not product RED. The assertion was corrected and the focused public source schedule passed. The chosen unsafe-data claim—old token re-applies/replays union after resume failure—is refuted. This is not a browser-mounted SyncPanel visual acceptance and does not prove real storage crash semantics or every storage failure schedule.

No source repair/commit is claimed for G33; the test is retained in `tests/sync-reconnect.test.ts`. External cloud/HTTP/SQL/RLS, phone and crash acceptance remain unverified.