# Task4c scoped spec and quality review

Assessment: **Needs fixes**. SpecCompliance: **❌** — the new session-only summary correction drops unknown nested summary fields, contrary to the binding preservation requirement. No Critical finding; one Important finding and one Minor finding.

Reviewed exact base `02f91db` → commit `4f5985ace80ad54219a6aba8458172852ac6fc0c` (`fix: validate backup inputs before import and recovery`). HEAD matched that commit when reviewed. The supplied brief, implementation report and review package were each read once. Commit scope is seven files, 428 insertions and 20 deletions; other active sync/UI/model edits were excluded. No source/test edits, agents, broad test rerun, build, network access or real-ledger writes were performed. The only durable write is this review.

## SpecCompliance

| Result | Requirement and evidence |
| --- | --- |
| ✅ | Pure shared gate: [backupValidation.ts:1](../../../src/db/backupValidation.ts#L1) imports only a type; all seven included known collections and row shapes are checked. No sync parser, runtime dependency, schema or cloud protocol change. |
| ✅ | Unknown/missing Session.status and closed sessions without a calendar-valid closedAt reject the entire input, with table/field and preservation guidance: [backupValidation.ts:109](../../../src/db/backupValidation.ts#L109). No inferred history or row filtering. Omitted v1 sessions remain legal. |
| ✅ | Direct import calls validation at [merge.ts:120](../../../src/db/merge.ts#L120), before assertWritable at line135 and the transaction at line136. Restore validates at [dataRecovery.ts:68](../../../src/db/dataRecovery.ts#L68), before recoverLocal/runMaintenance, captureCurrent, independent safety snapshot creation and replacement. [backup.ts:102](../../../src/db/backup.ts#L102) routes stored snapshots through the same restore boundary. |
| ✅ | Rejection evidence compares exact arrays rather than counts alone. [data-recovery.test.ts:271](../../../tests/data-recovery.test.ts#L271) covers parsed import, direct typed restore and stored snapshot rejection; captures seven business tables, outbox/conflicts/pending/undo, every syncMeta row, the independent snapshot list and localStorage. [backup-validation.test.ts:44](../../../tests/backup-validation.test.ts#L44) additionally covers direct typed import. Review-time manual direct-import/restore probes also retained all these stores exactly. |
| ✅ | Known persisted numeric fields use finite safe integers, including optional qty/patchedCount and report extension fields. Opening quantities additionally remain positive and costs zero. Ordinary signed prices/adjustments and future non-session enum strings remain accepted: [backupValidation.ts:58](../../../src/db/backupValidation.ts#L58). This review does not invent further sign restrictions. |
| ✅ | Dates check calendar components before Date.parse, reject rollover dates/time components, and preserve supported timezone-less timestamps: [backupValidation.ts:17](../../../src/db/backupValidation.ts#L17). Money poisoning via actual JSON exponent 1e999 and unsafe boundaries is exercised in [backup-validation.test.ts:30](../../../tests/backup-validation.test.ts#L30). |
| ✅ | Root/data metadata and ordinary row extra properties survive parser spreads at [merge.ts:83](../../../src/db/merge.ts#L83). Manual valid v1 input without sessions/batches/adjustments/settings, without order.lineIds/sessionId, without line.qty and without product.sample preserved the original order/line objects through parse, import and direct restore. No missing display/history fields were invented. |
| ❌ | Unknown extra fields inside a closed session's summary are lost by the newly added session-only derivation at [merge.ts:202](../../../src/db/merge.ts#L202). See Important I1. |
| ✅ | Session-only closed winners derive from actual orders/lines/batches read after append-only union inside the existing transaction, before canonical comparison; enqueue stays in that transaction: [merge.ts:191](../../../src/db/merge.ts#L191). The committed stale-summary test checks a literal full actual report, unchanged ledger and exact repeat no-op at [merge.test.ts:57](../../../tests/merge.test.ts#L57). A manual older-closed/newer-open status-only winner also derived revenue100, preserved max lifetime patchedCount5 and repeated with exact session/empty outbox. |
| ✅ | Existing append-only UUID behavior and aggregate validation remain at [merge.ts:161](../../../src/db/merge.ts#L161); immutable existing headers, compatible complete missing-child repair and transaction/outbox rollback evidence remain in [merge.test.ts:82](../../../tests/merge.test.ts#L82). mergeSessionPair's selection/max-counter implementation is unchanged. |
| ⚠️ | The assertion at [backupValidation.ts:139](../../../src/db/backupValidation.ts#L139) overstates accepted raw data as full AppData. parseBackup actually supplies collection defaults afterward; the validator itself does not. Current import/restore callers guard optional tables, so no current destructive failure was demonstrated. See Minor M1. |

## Strengths

- Boundary placement is correct and easy to audit. Invalid direct API input is rejected before control-generation initialization or maintenance, and before the independent backup store can be pruned by a safety snapshot.
- The validation gate inspects even included rows whose IDs would later be skipped by append-only import. It neither silently repairs malformed sessions nor catches validation failures as success.
- Compatibility is explicit: whole optional collections and historical optional fields can remain absent; lawful signed values and unknown non-session strings are not blanket-rejected. Raw root/data metadata are preserved.
- Session derivation uses the authoritative transaction-local union and canonical comparison. The stale summary is not written first, preventing the timestamp/outbox churn targeted by the task. Lifetime patch-count policy is retained.
- Tests exercise actual source entry points against fake-indexeddb, with exact state comparisons and failure injection. The report correctly makes no abstract model-proof claim and separates focused evidence from the lead's final integration gate.

## Findings

### Critical

None identified in the changed commit. Existing adjacent writer/aggregate arithmetic, UI and sync issues are not expanded into this gate.

### Important I1 — session-only derivation silently drops unknown summary metadata

Location: [merge.ts:202–204](../../../src/db/merge.ts#L202).

`sessionReport(...)` returns only today's known summary fields. `const corrected = { ...session, summary }` replaces the entire incoming/winning summary object. A valid closed session with `summary.futureAudit = { retained: true }` passes validation and parsing, but a session-only import removes `futureAudit` while correcting its stale known totals. Before this commit, a session-only import did not enter this derivation, so the newly added path introduces this loss. The pre-existing append-induced recomputation is not a reason to broaden this finding to unrelated code.

Review-time reproduction used the actual importMerge, parseBackup, Dexie schema and fake-indexeddb entirely in memory: a closed session with a complete safe-integer summary plus `futureAudit` retained that object after parseBackup; after importMerge with no ledger additions, the stored summary's `futureAudit` was absent. The probe exited0 and printed the observed absence as `null`. The new positive fixture in [backup-validation.test.ts:87](../../../tests/backup-validation.test.ts#L87) only tests an open session, so it never executes the replacing branch.

Effect: valid unknown backup metadata is silently discarded at an advertised preserving entry point. This contradicts the binding instruction to preserve unknown extra fields; it is not merely a missing test or a hypothetical future sign policy.

Fix: retain unknown winning summary properties while overwriting the known authoritative derived fields, and use that complete preserved object for canonical comparison/no-op detection. Add a parsed and direct session-only closed-session regression with an unknown nested summary field; verify corrected known totals, retained metadata and exact second-import session/updatedAt/outbox. Reuse the existing transaction and lifetime winner policy.

### Minor M1 — validator assertion promises normalized collections it does not create

Location: [backupValidation.ts:139](../../../src/db/backupValidation.ts#L139), contrasted with optional collection acceptance at lines41–44 and parser normalization at [merge.ts:89](../../../src/db/merge.ts#L89).

The exported assertion narrows an unknown value to `{ app: string; data: AppData }`, even though `{ app: 'yanhuo-erp', data: { products: [], orders: [] } }` is intentionally accepted with data.sessions/settings/etc still undefined. Review-time validation of an omitted-table v1 object confirmed data.sessions remained undefined. Thus a caller may compile `validateBackup(raw); raw.data.sessions.length` and fail at runtime. Allowed missing legacy qty/patchedCount and tolerated future enum strings further show that this is a validated raw backup shape, not the strict current domain model.

Effect: misleading public type contract, currently contained because the parser normalizes collection defaults and direct import/restore use optional-table fallbacks. No present data corruption or rejection bypass was demonstrated.

Fix: assert an explicit validated raw backup shape with only products/orders required and the legacy optional collections/fields represented accurately; let parseBackup own normalization. Preserve the side-effect-free/non-projecting validator behavior rather than filling fields during validation.

## Verification evidence and limits

Implementation report evidence, reviewed but not independently rerun here:

- Initial actual RED: **20 failed / 36 passed**. Missing gates allowed invalid data, unrelated rows, recovery-generation/safety-snapshot changes, and stale session-only summary99/999.
- First GREEN: **5 files / 140 passed**.
- Supplemental RED: **3 failed / 44 passed** for invalid opening qty/cost and lost root/data metadata; then **1 failed** for uncoveredQty escaping validation; then **4 failed** for raw JSON/envelope preservation-message omissions.
- Final focused evidence: **6 actual files / 176 passed, zero failed/skipped**, despite seven requested patterns because no separate session-reports file matched. Earlier TypeScript noEmit passed. The last reported concurrent TypeScript failure was the unrelated active sync scanCursor type issue; the lead states that issue is now fixed and owns the fresh combined full suite/build. Neither a final build pass nor full-suite pass is claimed by this review.

Fresh review-only verification: one ephemeral Node process transpiled the already-inspected TypeScript modules in memory and used fake-indexeddb; no source/test file or persistent database was created. It confirmed (1) legal minimal v1/optional-field preservation through parse/import/direct restore; (2) status-only older-closed precedence, union-derived summary, lifetime max and exact repeat no-op; (3) invalid direct import/restore preservation of every table, independent snapshots and localStorage; and (4) the concrete nested-summary metadata loss in I1. No network calls were allowed. Exit code was0.

Source-boundary tests are evidence for the specific executed cases. No new TLA model, model-to-source refinement proof, production HTTP/concurrency or device acceptance is claimed.

Required disposition: address Important I1, then perform a scoped re-review of that correction. M1 is a nonblocking quality correction. The lead's already-owned combined full test/build remains the integration gate; this review adds no unrelated side-effect gate.
