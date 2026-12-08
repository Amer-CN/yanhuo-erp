# Formal audit follow-up — handoff

> This is the handoff for the isolated `state-machine-followup` worktree. The original `opening-stock-carryover` handoff remains untouched in that worktree at `F:\AIXM\烟花爆竹\.agents\worktrees\opening-stock-carryover\docs\superpowers\reports\2026-12-08-formal-state-machine-audit-handoff.md`; read that for the pre-follow-up audit history. For current candidate status, use the [follow-up report](2026-12-08-state-machine-followup.md) and unique [classification](../../../.superpowers/formal/final-candidate-classification.md).

## Current branch and baseline

- Worktree: `F:\AIXM\烟花爆竹\.agents\worktrees\state-machine-followup`
- Branch: `state-machine-followup`
- Investigation baseline: `a2a38c4c6dc5c7f4d0a6d330d176dddabb1ca3a5`
- Current runtime fixes committed separately: G27 `9e1b5b22b1878cdbe1f592945880ab023b7ae20a`; G39 `a1407edb6773caba29d86e85fae2764dbb1e1ad7`; C3 `dec85fbd693cee346993fed2e164aac98d31beef`; G6 `fb54772ebf54ac46eae89faad1368168f344ad0e`; C5 `0123acea376ca5fca600be6d817b0ad5d9d56d9c`; C6 `99b641e83fd21b7c208fdff778a30b493c915c32`.
- Test-only investigation commit: `304df67971d35dbaaccab6057e80b61b22571ffc` (G19/G33/G40 focused evidence sources).
- Final reports/classification/traceability commits: `c96af845a35db86b00f4a89d796c148562c2bfdd`, `e95a2151899585279ff3a2da291c7478114eed2f`, `31a94248fa70e092ff9cc54af655660c276e9827`, `cc8306cda13870c44574c60df42eced14d12a0f0`, `878299eb486608b36e7958905fa89a0601b12e40`.
- `c7d184e47c79c985722a9e7f476a9260a7161c1f` adds baselines, G19 probe, C5 original raw RED and TLC stdout/stderr streams. `2b59b36d79b85f16fa3332a22a3397076300bd78` binds the final documentation-link and HEAD/input checks; `c68a99def217a6fa7aa336a5c823fecae74491ec` rebinds the input-membership check to the current documentation HEAD. Generated `.st/.fp` artifacts remain untracked and preserved in this worktree.
- Do not merge, push, deploy, run production SQL, call real Supabase/PostgREST, or write real ledger without new explicit authorization. No such actions were performed here.

## Candidate dispositions

- Confirmed fixes with candidate-specific runtime RED/GREEN and scoped independent approval: **G6, G27, G39, C3, C5, C6**.
- Source-refuted only for the tested unsafe-data schedule: **G19** (old Toast retained by user policy but click refuses safely) and **G33** (retired preview token cannot be reused; fresh choices recover).
- Explicitly accepted policies, no source changes: **G28** transient warning is best-effort; **G32** recent seen IDs are device-wide across ledger scopes and may rarely misattribute a reused/copied ID.
- Remain unverified local: **C4** actual iOS/WebKit focus/blur/pointer schedule; **G40** no real contrary PostgREST error response.
- Remain unverified external: **G11/G12/G14/G17**. Their exact required isolated HTTP/RLS/storage/crash acceptance is listed in the final report.
- Current unique named inventory accounting: original73 =29 fixed/24 policy/14 refuted/4 external/2 local-unverified; +2 already inventoried findings =75 rows =31 fixed/24 policy/14 refuted/4 external/2 local-unverified. These are enumerated candidates, not the count of all possible bugs.

## Final verification and evidence

Authoritative [final verification manifest](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-verification.json) is available in the evidence directory. It records exact command, exit, time, output log SHA, and before/after SHA for 108 source/test/tool runtime inputs. The final receipt was executed at committed HEAD `304df67971d35dbaaccab6057e80b61b22571ffc`, after C6 source and the G19/G33/G40 investigation tests were all committed. An independent `git hash-object`/HEAD tree check confirms all108 runtime inputs are present in that commit with matching bytes: [membership check](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-head-input-membership-check.json).

- `pnpm test`: 39 files /674 tests, exit0.
- `pnpm build`: tsc, Vite 2131 modules, PWA, exit0; existing backup static/dynamic import chunk warning retained.
- C6 actual native list/failure/retry/empty: 14/14 ([raw](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-acceptance-green-delivery-raw.json)); count pending/native AbortError/error/retry:10/10 ([raw](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-review-count-green-delivery-raw.json)).
- TLC [50-case summary](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-tlc-matrix/matrix-summary.json) records 50/50 accepted, all69 formal inputs and TLC JAR matching; raw reviewer audit counted303/303 required actions positive. Types are mixed; 21 expected counterexample/mutant cases are not safety “passes.” TLC ran at HEAD `0123ace`; after it, C6 source and the three investigation tests committed, without changing formal inputs. The delivery runner revalidated all current formal input bytes and reports them matching.

C6 provenance: original actual list-read RED4/12; old count-code replay [count baseline RED4/10](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-review-count-baseline-count-proof-raw.json). This replay loads a clone of `0123ace` SettingsPage. Raw `sourceHashBefore/After` names the unchanged current worktree module; execution module is separately named by `resolvedSettingsModule`. The identity evidence contains Git blob SHA, clone SHA and import-reversal content comparison. Old fixed-filename `review-count-red-raw.json` was overwritten by a later GREEN, do not cite it as RED. Early `NameError`, wrong URL, Vite fixture bootstrap errors and timeouts are harness failures, not product RED. Corrected details are in the [C6 report/review](../../../.superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-fix-report.md).

Independent integration conclusions: [source final review](../../../.superpowers/sdd/2026-12-08-state-machine-followup/final-branch-source-review.md) found no additional C/I/M in bounded source scope; evidence reviewer final report is in the same [evidence directory](../../../.superpowers/sdd/2026-12-08-state-machine-followup/). C6/C5 each also have candidate-specific scoped review records.

## Immediate next steps for a future maintainer

1. Read [final report](2026-12-08-state-machine-followup.md), [unique classification](../../../.superpowers/formal/final-candidate-classification.md), [traceability](../../../.superpowers/formal/traceability.md), and `AGENTS.md` before making changes.
2. If pursuing unverified items, first obtain authorization and the isolated test resource: physical iOS Safari for C4; actual versioned PostgREST/RLS response for G40; isolated service/storage/crash environments for G11/G12/G14/G17. Do not downgrade missing environment to pass/fail.
3. Keep the accepted G19/G28/G32/G6/C5/C6 product choices intact unless the user explicitly changes policy.
4. Do not claim full-app verification. No physical two-phone/browser crash, production server, SQL, deployment, or real ledger was exercised.
