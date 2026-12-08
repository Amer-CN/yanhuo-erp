# C5 product mutation gate — approved repair

BASE fb54772. User chose one common save/archive/delete admission gate, no dismissal or repeated mutations while pending, original form/input/error retained for retry. No operation queue or background-dismissal behavior was authorized. The original investigation and conditional-policy menus in task-extra-C5-report.md/policy-options.md remain historical; this report records the implementation after the ruling.

## Actual RED and data flow

ProductsPage save/archive waits on a real native IDB RW lock; X/Escape/backdrop/history used to close form A, permit form B, silently resolve B's blocked save and let A's late completion close B. Save+used-delete could both read the old product, and the later archive whole-row put lost the accepted new name. Original actual component/repository traces and RED are retained.

Approved-policy acceptance on unchanged C5 source: task-extra-C5-acceptance-red-styled.log/raw.json, **21cases/231 checks;16cases and68checks fail**, 0 harness errors. Four real native abort/retry and ordered-save-then-used-delete controls already passed; they were not called fixes.

## Minimal implementation

ProductsPage synchronous mutation ref admits only one save/archive/delete. React saving/deleting expose the same busy state. New/list/edit/save/archive/delete/confirm cancel guards share it. ProductFormModal uses parent busy and own saving to disable fields/buttons and Sheet dismissal (X/Escape/backdrop/history); failed writes leave input and existing failure feedback. Existing repo semantics and outbox transactions unchanged. Sequential successful save then used-delete archives and keeps previously saved fields/batch.

## Independent review correction

`review-c5` independently passed original21/231 suite but found an additional actual Important: Escape starts260ms Sheet close, native mouse still reaches Save in first animation frame, accepted mutation+failure leaves active=false hidden Sheet and invisible error/retry because delayed parent onClose returns under busy. Native raw verifies genuine target, no force/synthetic click.

Original review RED preserved: task-extra-C5-review-close-before-save.py/log/raw.json,3cases/18checks,4failure checks, no harness error. Shared Sheet now cancels an already-started close timer and restores active when dismissible becomes false; the delayed callback also rechecks current dismissible and restores instead of calling close. It does not create an extra history entry. Native GREEN separate runner (only output PREFIX changed)3/3cases18/18 checks. Reviewer independently checked history-before-save/native abort/retry and nested confirmation; no stack/history/timer/focus residual found.

## Final validation and review

- Final primary native acceptance task-extra-C5-acceptance-green-post-dismiss.log/raw (and prior green-final): **21/21cases231/231checks**, 0 harness errors, original evidence unchanged. Real IDB abort once on save/create/archive/delete preserves accepted form and supports retry; successful ordered archive keeps fields.
- Native animation GREEN task-extra-C5-review-close-before-save-green.log/raw:3/3,18/18. Different files preserve original RED.
- Independent final review `review-c5`: **Scoped APPROVED**, no remaining blocking finding. It reran21/231 under review-c5-postfix-full label and independently exercised history/nested confirm schedules; source unchanged by reviewer. Final review record accompanies integration.
- Project full pnpm test task-extra-C5-full-test.log, build task-extra-C5-build-final.log and focused task-extra-C5-focused-final.log all exit0 on final C5 source (before later C6 edits). C6 changes are excluded from C5 commit. Source diff-check clean; raw whitespace left intact.
- No delivered TLC configuration models ProductFormModal/Sheet animation; existing UiSubmit models record submission, not this product-page gate. No finite model proof is claimed for this fix. Final global matrix checks adjacent shared UI models separately.

Bounded local actual component/native IDB/browser evidence, not whole app navigation, arbitrary cross-tab repo product writes, cloud/SQL/real ledger/crash/phone guarantee. The repo updateProduct stale whole-row API is unchanged; this repair prevents the demonstrated same-page overlapping operations under the chosen common gate, not arbitrary external API callers.
