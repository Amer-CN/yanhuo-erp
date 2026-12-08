# State-machine follow-up — main integration receipt

**State:** local integration on `state-machine-release` from latest fetched `origin/main`; merge and local gates recorded below. This file will receive the actual push/CI/Pages deployment run and deployed SHA after the user-authorized push. Until then, it makes no online deployment claim.

## Bases and selection

- Integration worktree: `F:\AIXM\烟花爆竹\.agents\worktrees\state-machine-followup\.agents\worktrees\state-machine-release`.
- Base parent: `origin/main` SHA `e0a631dfff8f06024e26c5c8ed839ea846750c75` (checked/fetched before merge); at merge base `b738634d2115f67c0d5a133811b5b2dd4a98039f`.
- Follow-up second parent: final candidate commit `1c29bf7a120f45e23cccbe0980dd679b7fa9ddbe`.
- The source candidate itself retains the six scoped runtime commits and their candidate-specific review. Three G19/G33/G40 investigation regression files are in follow-up test-only commit `304df679...`.
- Root `F:\AIXM\烟花爆竹` main worktree had numerous untracked audit screenshots/probes before this operation. It was not used for integration, and all those paths were left untouched.
- No production Supabase/PostgREST/RLS, SQL, real ledger or external sync credentials were accessed; browser E2E sync used the repository's local mock backend only.

## Merge resolution notes

The merge encountered 12 content conflicts; all were resolved semantically rather than choosing either entire branch:

- `backup.ts`: kept main's native database-version threshold, consistent native migration snapshot transaction, rollback clock behavior and newest per-purpose protection snapshots; cross-checked follow-up migration/export behavior.
- `calc.ts`: retained main's cached keys/precomputation and follow-up's chronological opening-stock eligibility, equal-instant deterministic order and averaged-cost behavior.
- `repo.ts`: retained main data-generation/fingerprint protection and follow-up transaction-local guard/atomic close-patch-delete/secondary summary safeguards.
- `merge.ts`: retained main explicit planner/options/metadata/cleanup/undo pointer; combined whole-file validation, post-write order aggregate checks, safe derived-summary rejection and transactional rollback. Preserved default local conflict on divergent complete same-ID orders, explicit incoming-choice replacement, safe complete manifested line repair and legacy no-manifest local retention.
- `SettingsPage.tsx`: retained main merge planning, durable undo point, result details, update UI and committed protection snapshots; combined G6 live stale-action guard and C6 explicit list/count loading/error/retry. Pending snapshot reservations are filtered from user-facing committed snapshots, while all committed protection snapshots remain visible.
- `seed.ts`: corrected an auto-merge duplicate `assertWritable` import; test fixture interleaving moved to actual post-precheck commit gate, with maintenance guard and rollback assertions retained.
- G27/G6, C3/G39/C5 and generation-safe write behavior were specifically checked after combining with main data-generation guards.

All source/test conflict markers were absent before the integration gates. Resolved tracked files are staged with the merge; TLC-generated `.st/.fp/meta-*` files in the candidate worktree are untouched.

## Local merged-tree gates

Authoritative [gate receipt](../../../.superpowers/sdd/2026-12-09-state-machine-release/gates.json) records 114 source/test/workflow/runtime inputs, their before/after SHA-256, and exit/log-hash evidence. It reports `accepted:true`, no runtime input drift. Results:

| Check | Result |
|---|---|
| `pnpm lint` | exit0; no errors (existing warnings remain). |
| `pnpm test:cov` | 41 test files / **743 tests passed**; statements/lines 94.22%, branches 87.64%, functions 95.36%. |
| `pnpm build` | exit0; tsc, Vite 6.4.5, 2127 modules and PWA generation complete; existing backup dynamic/static import advisory remains. |
| Python guard tests | 29 tests passed. One test intentionally prints its expected negative-guard message on the way to success. |
| Focused integration tests after fixes | 10 files / 265 tests passed, including reopen race, seed-versus-maintenance, G6 conflict adoption, G27 pending tombstone, G33 resume retry and backup/merge/recovery. |
| Main deploy workflow local E2E action | 13 blocking cases passed: zero-config, smoke, fake sync, offline, stability, recovery, merge, sheet, page recovery, UI edge, sync help, PWA update and opening stock. A11y observation also exit0; it is advisory in CI. No real credentials/network. |
| C6 original UI integration | Snapshot/conflict read failure/retry + empty case,14/14; count pending/AbortError/retry,10/10. |
| Main+C6 snapshot retention native probe | Four assertions passed: 3 manual dates visible, every committed pre-migrate/pre-recovery/pre-merge protection snapshot visible (six rows total), pending reserved row hidden, native IndexedDB store retained all seven rows. |
| G6 live conflict eligibility native probe | Exit0; actual SettingsPage/Dexie live-query marks a local-baseline-stale action disabled without click; unknown/missing rows remain guarded. |

The first pre-final integration gate had four test/fixture failures: a stale transaction-call-count expectation, seed interleaving probe observing the first rather than post-precheck gate, an outdated error-text assertion under main's generation guard, and missing localRevision in a synthetic conflict fixture. That initial stdout is captured in the session transcript, but the fixed-name local log was replaced by the later GREEN and must not be cited as retained original RED. The tests/fixtures were corrected without reducing assertions; the later focused and full gates above pass. The initial TypeScript unused-import log is retained separately as `tsc-first.log`. This is merge validation, not a new defect-TDD claim.

## Deployment status

Pending actual user-authorized `main` push and GitHub Pages workflow. A successful local build/E2E does not itself prove deployed SHA. The latest `main` Pages workflow run must finish with E2E and build/deploy jobs green; this section will be updated with its run URL, commit SHA and live static artifact observation. Production DB migration/finalization and two real phones remain outside this authorization and are not inferred from Pages deployment.
