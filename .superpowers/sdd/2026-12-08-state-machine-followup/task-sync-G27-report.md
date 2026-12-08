# sync/G27 — deferred tombstone overrides a newer live local winner

BASE `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`; isolated branch `state-machine-followup`.

**Status: confirmed-fixed (bounded source scope).** Actual source defect was confirmed by public-API RED; minimal repair and focused/full/build/TLC gates passed. Independent scoped source review and independent bounded-model review both approved. Scoped commit `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`; row remains limited to the tested schedule and exact finite model domain.

## Observed failure and root cause

A valid legacy order may omit `lineIds`; legal v1 backup may omit `sessions`. `parseBackup` and `importMerge` preserve that compatibility. A real `voidOrder` during a sync GET queues only its parent upsert and leaves the line live. A remote line tombstone is deferred while that parent is queued. After parent ACK, a later transport write revives the line remotely but carries equal/older business time. `planRemoteChanges` chooses local-wins.

Before this fix the newer live row passed `compareRemoteLineVersion` against the older pending tombstone but was neither placed in linePuts nor recorded as its replacement. The same page's `drainPendingLines` then used the old tombstone to delete the local line. The later best-effort repush enqueued upsert; `buildPushPayload` correctly encoded the now-missing row as a tombstone, deleting the remote live line. When incoming content already equaled local, there was no repush; the local line still disappeared.

This is a new independent runtime reproduction, not a reopening of prior Task3b findings on same-page manifest/adoption, and not proof that the missing-row payload fallback itself is wrong. The selected local live version must survive its page's older deferred intent.

## Minimal observable public-API trace

Fixture `tests/sync-legacy-parent-tombstone.test.ts`:

1. Create a fully validated v1 backup with one product, one order without lineIds, one 100-fen line and no sessions. Actual `parseBackup → importMerge` queues actual rows. No raw outbox or pending writes.
2. Actual `syncNow` ACKs import; GET reads the same simulated cloud Map written by POST. The fixture follows actual ledger, record, timestamp and composite-cursor filters.
3. Remote fixture writes a line tombstone at transport T+10000. During the real GET wait, invoke actual `voidOrder`. Source then stages the tombstone because the parent is pending; local line remains and parent upsert is verified.
4. Remote fixture writes a live line at T+10001, with equal business time and either differing (200 fen) or identical (100 fen) content. Actual sync ACKs parent, admits the newer live row, and chooses the local line.
5. Assert local line, pending/outbox and the next real POST/cloud Map. On old code: different content loses local line and POSTs deleted=true/data={}; identical content loses local line without repush. On fixed code both preserve local 100-fen line; differing content queues/pushes that live version; identical content requires no upload.

Only external HTTP is simulated; network is blocked by requiring exactly fixture origin `http://127.0.0.1:54321`, and localStorage is fixture-only with `yh-sync-disabled=1`. No real service, database, SQL, ledger or phone is used.

## RED provenance, including corrected fixture

- `task-sync-G27-red.log`: first unmodified-source failure, expected actual local line, got undefined.
- `task-sync-G27-red-observable.log`: original simple-page fixture reached final POST and cloud tombstone. This is retained historical evidence; its GET/POST stores were separate, so it is superseded by stateful evidence below.
- `task-sync-G27-same-content-red.log`: additional RED against first narrow repair, showing plan.repush-only filtering misses identical-content live rows. First repair was not accepted/committed.
- `task-sync-G27-baseline-red.log`: **authoritative final stateful-fixture RED**, 2/2 fail. A read-only Vite loader in `g27-baseline.vitest.config.ts` loads exact sync.ts bytes from the preserved opening-stock-carryover candidate; neither checkout is rewritten. That original file matches inherited SHA `BEF89F3206ABFF4385880D5A99195620F08B7843719FF9E121B72EC8A6F5A9C3`. Other runtime dependencies at baseline are unchanged. The exact same final fixture has both failures on original audited source.

Authoritative raw observation (different-content): localLinePreserved=false, oldPendingCleared=true, localLineQueue=upsert, finalPostedLineDeleted=true, finalRemoteLineDeleted=true. Same-content: localLinePreserved=false, no new queue. This is a real source RED, not a model counterexample or a setup failure.

## Minimal repair and transaction boundary

`sync.ts → advancePendingLineForLocalWinner` runs inside the existing page RW transaction before `applyPlannedChanges/drainPendingLines`. For a valid newer live row whose local line is retained (no planned line put/delete and current line exists), it replaces the older pending row with the normalized/projected live row. Existing pending order/manifest guards, resolution, enqueue-before-evidence-delete, revision ACK, and post-commit repush remain authoritative.

No new business policy, missing-row exception, fabricated manifest, global dirty marking, remote operation, or raw timestamp rewrite. Updating an existing pending row does not increase pending capacity. Failure in this helper/drain/enqueue aborts the same transaction. Equal/older remote pending version is not advanced; malformed live data is not stored. Full parent/manifest and failure rules remain covered by existing adjacent suites; arbitrary new schedules are not declared proven.

## Initial control investigation and independent review correction

`tests/sync-missing-upsert.test.ts` (2/2 immediate GREEN) proves that delayed local-winner repush following actual `deleteProduct` can produce a missing-row upsert, and the resulting tombstone correctly expresses that explicit deletion. No-delete control pushes a live row. Thus missing upsert is reachable and not itself a bug. Source search also found a remote-parent tombstone can cascade child deletion, legitimately leading to missing child repush. Dormant `enqueueAllLocal/markAllDirty/afterMerge` have no production UI caller.

An initial proposed source-refuted disposition based on that control was **not accepted**. Independent agent `review-g27` identified the distinct pending tombstone/newer live schedule above. The early report draft was replaced by this report; its logs remain. This investigation demonstrates why a passing control must not be generalized into absence of defects.

## Verification evidence

- Baseline: `baseline-test.log` 35 files/636 pass; `baseline-build.log` TypeScript/Vite/PWA exit0.
- `task-sync-G27-stateful-green.log`: final faithful stateful fixture, 2/2 pass; the same-content branch correctly needs no new queue, while the different-content branch posts live local amount=100.
- `task-sync-G27-commit-focused.log`: exact G27-focused files only (legacy replay, missing-upsert control, ACK, parent pages), **4 files /43 tests pass**, exit0. No G19 characterization test included.
- `task-sync-G27-commit-tests.log`: fresh full `pnpm test` after excluding the independent G19 characterization from the G27 patch: **37 files /640 tests pass**, no skips/failures, exit0.
- `task-sync-G27-commit-build.log`: fresh full `pnpm build` after scope separation: TypeScript/Vite/PWA exit0; known backup static/dynamic import chunk warning only.
- `tlc-g27/fixed-final-bytes`: final comment-normalized fixed model, TLC2.19 raw0 exhaustive success **16 generated/14 distinct**, eleven required action labels each positive. `tlc-g27/buggy-final-bytes`: final mutant raw12, exact `InvLocalWinnerPreserved` expected counterexample **9/9**. Mutant is not source proof. `tlc-g27/parent-fixed`: adjacent existing ParentLine fixed run 1341/374 with all listed existing actions. `matrix-validate-final-bytes.log`: validate-only complete top-level config inventory exit0 (50 registered); no full 50-case matrix execution claimed.
- Independent source review: `task-sync-G27-source-review.md`, reviewer `review-g27-fix`, **Approved bounded scope, no Critical/Important/Minor**. It independently ran 3 files/32 tests plus eight in-memory guard probes; transient probes are reviewer-reported, not persistent raw artifacts. Frozen source/test blob ids: sync.ts `60f9aaa2116525eca19af955edaf22d87bc314ba`; legacy replay test `009479ff7b9e55ac6cacf96062e0191d77c36c82`; missing-upsert control `e2e9c99b704a3a41bc530fbba0194497913187cc`.
- Independent model review: reviewer `review-g27-model`, final **Approved scoped; Critical/Important/Minor 0**, for one legacy parent/one local line, equal business time, same/different content only. Strictly-older business-time, crash/concurrency and broader sync are not in the TLC claim. Fixed/buggy logs above were re-run after final model comment bytes.
- `git diff --check` was rerun exit0 before scoped commit. Independent G19 characterization was saved separately in `task-sync-G19-characterization.patch` and excluded from this patch.

## Finite model and accepted limits

New `PendingLineReplay.tla` uses one legacy parent/one line, finite transport 0..3, business 0..1, boolean selected local winner and same/different-content choices. Import/void/ACK/new live are explicit. Internal page phases for pending advance and drain have no outside interposition; they are not separate IDB commits/crash points. It is a bounded algorithm explanation, **not a full implementation refinement**.

- Final fixed run `tlc-g27/fixed-final-bytes`: 16 generated /14 distinct, exhaustive-success raw0; all eleven named import/ACK/void/live/content/advance/drain/repush/push actions have positive coverage. Reachable business-time path is equal only; the 0..1 declaration is not coverage of all orders.
- Final buggy run `tlc-g27/buggy-final-bytes`: expected `InvLocalWinnerPreserved`, 9/9, raw12. Registered conservatively as **model-mutant**; the actual baseline Vitest RED, not this mutant, confirms the source defect. Earlier fixed/buggy/fixed-final/reviewed logs are retained provenance, superseded by the final-byte runs.
- Input bytes after final review are in `task-sync-G27-final-input-sha256.json`; earlier input-sha256.json is historical before model-only queue/prose corrections and must not be used as the final digest.
- Existing ParentLine_fixed re-run `tlc-g27/parent-fixed`: 1341/374, raw0, all manifest/adoption/drain actions required and covered. This unchanged model excludes the legacy tombstone/live version distinction; it is adjacent regression evidence only.
- Full frozen matrix `final-tlc-matrix/matrix-summary.json` accepted 50/50 configurations with all 69 input hashes unchanged and positive declared action coverage. This includes expected counterexample/model-mutant/rejected-abstraction types, not 50 ordinary safety proofs. G27 remains a bounded one-parent/one-child equal-business-time model.
- No runner code changed. Old frozen48 input hashes were LF whereas fresh checkout uses CRLF for 65 inputs; text normalization equals old source, but inherited raw-byte result is not represented as a current byte-identical rerun.

No production HTTP/PostgREST/RLS, SQL, remote concurrency/fencing, native crash, iOS/phone or unbounded liveness claim. External G11/G12/G14/G17 remain unverified.
