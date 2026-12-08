# G6 — approved stale conflict action repair

BASE `dec85fbd693cee346993fed2e164aac98d31beef`. User chose new-version invalidation while retaining history and explicitly approved `docs/superpowers/specs/2026-12-08-g6-stale-conflict-actions-design.md`. Earlier `task-sync-G6-report.md` is the preserved investigation before ruling; this report supersedes its pending-policy status.

## Observed transition and RED

Real sync equal-time order conflict local cash/remote WeChat → local-winner repush ACK → newer remote alipay coherently replaces local → conflict snapshot still WeChat → actual `adoptRemoteConflict(id)` used to apply WeChat/old timestamp. The user now requires the old action to be invalidated once its local baseline changes, with history retained.

`task-sync-G6-stale-adoption-red.log`: real public sync/fake-IDB fixture rejects requirement fails because API resolves instead of refusing; no production changes yet. Original conditional payment rollback RED and characterizations remain under G6 task prefix, explicitly not repairs before the ruling.

## Minimal source change

- `ConflictView` exposes eligibility and a reason from current local record vs conflict.local snapshot, canonical JSON (with record ID normalization). Unknown kinds, missing current row or setting baseline without string value fail closed.
- `loadConflicts` reads local records only. `SettingsPage` uses `useLiveQuery` to observe conflicts and current baselines while the sheet is open; it shows the disabled reason and disables the old operation. No historical row is removed.
- `adoptRemoteConflict` rechecks both unchanged conflict row and current local baseline inside the existing business/lines/conflicts/syncMeta RW transaction before any write. Current-state mismatch rejects without changing current ledger, outbox or history. Existing aggregate and maintenance guards still apply.
- No schema/migration/network request/outbox operation; unseen remote changes remain outside a local-baseline test and arrive through normal sync.

## Review loop and evidence

Independent `review-g6` found two actual initial implementation problems: opened list did not update eligibility after background Dexie changes (Important UX contract); missing setting and absent value could compare undefined==undefined (Minor). Both were reproduced in native Chromium and corrected. Their original/mid-edit evidence is preserved and explicitly labelled; the reviewer did not call HMR half-edit output original product evidence.

`task-sync-G6-review-native-green.log` / `.json`: actual SettingsPage opens eligible product conflict; Dexie changes current product row; no click is needed for the button to become disabled with reason. Unknown-kind/missing-setting/missing-value controls also disabled; `passed:true`, zero fetch/external requests/browser errors. Reviewer final Approved bounded after independently running that probe. TypeScript generic overload error discovered during change was corrected (two-parameter useLiveQuery overload); `task-sync-G6-tsc.log` exit0.

Focused runtime `task-sync-G6-focused-final.log`: stale public API rejects and preserves alipay/history/outbox; normal unchanged baseline can still adopt; real `voidOrder` after list eligibility changes baseline and forces refusal. Existing parent manifest/amount adoption and sync inbound/reconcile tests remain passing. Earlier G6-focused-green2files/33pass and final suite raw are retained.

Full `pnpm test`: `task-sync-G6-full-test.log` **39files/674 tests passed**, no fail/skip. Build `task-sync-G6-build.log`: TypeScript/Vite/PWA exit0. Adjacent ParentLine fixed run `task-sync-G6-tlc`:1341generated/374distinct, required16 actions all positive. It covers aggregate/adoption guards only, not the new historical-baseline eligibility or React live-query projection. No new TLC proof is claimed for G6; runtime fixtures are primary evidence.

Disposition **confirmed-fixed under user-approved local-baseline invalidation policy**. Independent review `review-g6` Approved bounded after final native live-query probe. Scoped commit `fb54772`. No real cloud/HTTP/SQL/native crash/device acceptance, and no assertion that any unobserved remote cloud version can be inferred locally.
