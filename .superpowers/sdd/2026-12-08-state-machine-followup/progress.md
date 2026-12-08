# SDD ledger — plan: docs/superpowers/plans/2026-12-08-state-machine-followup.md

Goal: goal-08434216-a4c4-4567-8d43-c5ecd9f0cf63 (created explicitly this session; not inherited).
Baseline: a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5.
Workspace: F:\AIXM\烟花爆竹\.agents\worktrees\state-machine-followup; branch state-machine-followup.

## Preflight

- Root cwd was F:\AIXM\烟花爆竹, branch main, HEAD eac272f1c8e6e5672f65acacecf26385a0377303. Handoff missing there. Existing untracked screenshots/scripts untouched.
- Located/read handoff at opening-stock-carryover worktree. Actual candidate HEAD a2a38c4 matches; no tracked changes, many untracked historical formal logs/states untouched.
- Read final report, classification (12 candidates: G6/G19/G27/G28/G32/G33/G39/G40/C3/C4/C5/C6), traceability, final branch review, inventory and formal runner boundary.
- Native create_worktree(from exact baseline) created clean follow-up checkout; original candidate unchanged.
- pnpm install --offline --frozen-lockfile using bundled node+pnpm: exit0; 533 packages reused; no lockfile changes. Job pwsh-a0eea0728d6647a2 collected complete.
- Initial byte checks in fresh checkout: 3/52 source and 65/66 formal hashes differ from inherited hashes; Git tracked status clean. Investigate checkout newline conversion before claiming input identity.
- Toolchain: bundled node C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe, pnpm sibling dependencies\pnpm\bin\pnpm.mjs; E:\tools\jdk-21\bin\java.exe and E:\tools\tla\tla2tools.jar exist.
- Pre-flight shared interfaces: G27/G19/G40 share sync.ts; all repairs sequential. G33 shares reconnect/control with G32. UI tasks share AppShell/kit; no concurrent source mutations authorized. Reports/evidence scoped per task.
- Ruling: Execute the already authorized investigation plan inline without a new plan-approval gate — user explicitly requests start and no repeated handoff questions — risk if wrong: ordering preference only, no product policy inferred.
- Ruling: User's independent scoped review for each source fix overrides executing-plans defaults (end-only review/no rereview). Keep evidence rather than skill cleanup — required provenance and user preservation rules override scratch deletion — risk if wrong: additional local artifacts only.

## Task 0: complete

BASE a2a38c4. Baseline `pnpm test` exit0: 35 files/636 tests passed, no skipped/failed summary; raw baseline-test.log. Baseline `pnpm build` exit0: TypeScript/Vite/PWA complete, known backup static/dynamic import chunk warning retained; raw baseline-build.log. Jobs pwsh-bc812d59a4804b33 and pwsh-2344b93991404042 collected complete.

`baseline-input-comparison.json`: original opening-stock-carryover bytes still match all 52 source + 66 formal inherited hashes. Follow-up checkout differs in 68 files (3 source+65 formal), entirely CRLF vs LF; normalized text matches all, zero non-newline diffs. Do not represent the old raw SHA as a fresh-checkout raw hash. Leave native checkout newline policy unchanged; fresh TLC when needed will capture current input bytes.

## Task 1 sync/G27: confirmed-fixed; independent final source and model reviews Approved

BASE a2a38c4. Initial minimal alleged failure: a legal production writer leaves upsert with absent business row without user deletion, then buildPushPayload emits tombstone deleting cloud-only value. Refutation criterion: reachable missing upsert only follows intentional deletion/replacement, or stale producer lacks a production caller.

Read outbox.ts in full; sync.ts payload/push/apply/pending/repush; repo product+batch+order+line deletion, merge/recovery/reconnect writers, callers and prior reviews. Explicit delete control: 2 GREEN, missing-upsert reachable and preserves deletion semantics. Initial broad source-refuted hypothesis was rejected after independent review found pending tombstone/newer live path.

Actual RED: legal v1 parse/import (no sessions, legacy parent no lineIds) → sync ACK → GET boundary real voidOrder → tombstone pending → parent ACK + newer transport equal-time live local-wins → stale pending drains line → next POST tombstone. Authoritative exact-baseline/stateful raw `task-sync-G27-baseline-red.log`: both different/same content fail. First simple fixture and first narrow plan.repush-only repair are superseded provenance; all logs retained.

Minimal fix inside existing page RW transaction: advance older pending row to valid admitted live local-winner before drain; same-content included, no payload fallback change. G27 scoped commit `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`, source/model reviews Approved. Independent model scope is equal business time, one legacy parent/one child; fixed16/14 with11 required actions, buggy mutant9/9 raw12; adjacent ParentLine1341/374. Full final50-case matrix is now recorded in `final-tlc-matrix/matrix-summary.json`; current formal input hashes still match.

Independent review docs persisted; source reviewer temporary probes reported but not raw-saved are explicitly labeled. No production effects. G27 scoped commit: `9e1b5b22b1878cdbe1f592945880ab023b7ae20a` (source/tests/model/classification/reviews/raw evidence only). Commit command `git diff --cached --check` reported whitespace at raw stdout/log EOF/Vite messages; raw logs intentionally preserved, not altered. Source/test/model/doc diff-check is clean; do not claim raw-output whitespace clean. No root file cleanup, push or deploy.

Ruling: Do not accept initial source-refuted control as a blanket conclusion — new review yielded independent public RED — cost if wrong: classification would hide loss; corrected before acceptance. Ruling: scope new TLC strictly to equal business-time path actually reached, register buggy as model-mutant — avoids source/theorem overclaim; runtime RED is primary proof.

Goal resume was initially rejected when the request arrived through a continuation, then succeeded when the user directly steered the top-level agent. Current Goal is re-armed (revision2); no blocked objective remains. The earlier rejection is retained only as execution history.

## Final state (2026-12-08)

All12 original local candidates have a bounded disposition; full technical/status summary lives in [`docs/superpowers/reports/2026-12-08-state-machine-followup.md`](../../../docs/superpowers/reports/2026-12-08-state-machine-followup.md). Six fixes G27/G39/G6/C3/C5/C6 received their own source/user-visible RED→GREEN evidence and scoped approval; G19/G33 source-refute only the tested unsafe-data path; G28/G32 are explicitly user-accepted policy; C4/G40 remain local unverified. G11/G12/G14/G17 remain external-unverified.

Final delivery command receipts and runtime input SHA before/after are in `final-verification.json` and `task-final-source-sha256.json`: `pnpm test`39files/674tests, `pnpm build`, C6 native list14/14 and count10/10, all exit0; 108 runtime source/test/tool inputs unchanged during the recorded gate. The full frozen TLC matrix is 50/50 accepted with unchanged model/runner/manifest bytes and positive declared action coverage; expected counterexamples are correctly classified, not called safety passes. No production PostgREST/RLS/SQL/multi-connection external run/phone/real ledger/push/deploy. C6 scoped commit is `99b641e83fd21b7c208fdff778a30b493c915c32`; three investigation tests are separately committed as `304df67971d35dbaaccab6057e80b61b22571ffc`. Current report and handoff include both independent final reviewer receipts; documentation commit id is recorded in Git history after commit.
