# Extra/C4 — box-unit quantity pointer/blur evidence

## Disposition

**Unverified candidate; bounded browser control counterexample only. No production change.** The production box-unit button lacks the `pointerdown` prime used by the base-unit button and ± controls. A deliberately injected no-blur sequence against the real `RecordLineCard` + `useRecordDraft` produced a wrong line quantity (40 base units where the selected box clamp plus one increment should be 20). However, both trusted natural event flows available here—desktop Chromium mouse and Chromium mobile touch emulation—blurred the input before click and persisted the correct quantity. No iOS device/WebKit was available, so native iOS pointer/focus behavior remains **unverified**. Do not upgrade this to a physical-phone defect or claim device acceptance.

## Exact source and caller path

- `src/ui/RecordLineCard.tsx:85-108`: `commitQty` commits the displayed text through `onSetQty`; `primeQty` runs it only if `editing`.
- `src/ui/RecordLineCard.tsx:126-150`: base-unit button has `onPointerDown={primeQty}`; box button at line 147 does not.
- `src/ui/RecordLineCard.tsx:156-201`: minus/plus also prime on pointerdown; numeric input change immediately applies positive values via `onSetQty`, and blur commits once more.
- Actual parent: `src/ui/RecordEditor.tsx:465-499` passes `useRecordDraft`'s `setQty`, `changeQty`, and `switchUnit` to the actual card.
- `src/ui/useRecordDraft.ts:318-344`: `setQty` converts displayed quantity through the current unit factor; `changeQty` increments by that same factor.
- `src/ui/useRecordDraft.ts:365-392`: switching base→box preserves the current accepted base quantity except the documented `< boxQty` clamp to one full box, then sets unit to box.
- `src/ui/useRecordDraft.ts:450-470`: `buildInput` emits the stored `qtyBase` and displayed quantity. No database or repository write was made in this probe.

Relevant prior classification: `.superpowers/formal/final-candidate-classification.md` lines 103 and 158; Task 5a report lines 62 and 82; source extension X14 lines 199–205; Task 5a review's boundary discussion is summarized in its lines 128–129. These all leave C4 device behavior unverified rather than treating the source asymmetry alone as a proven defect. Historical repository log includes `740f66e fix(ui): 连点穿透、数量小数、离线可见性与列表一致性`; no C4-specific physical-phone evidence was found in the reviewed task history.

## Probe and observations

The independent headless Playwright Chromium probe imports the real `RecordLineCard.tsx` and `useRecordDraft.ts` into the existing empty harness; it uses one test-only product (`boxQty=10`), an isolated non-persistent browser context, `yh-sync-disabled=1` before fixture bootstrap, service workers blocked, and an exact `http://127.0.0.1:5181` route allowlist (everything else aborts). It does not start the actual app bootstrap, call a repository writer, or access the real ledger/cloud.

| Sequence | Event evidence | `buildInput()` result after box tap then plus | Meaning |
|---|---|---:|---|
| Trusted desktop mouse: type 3 base units → box → plus | `isTrusted=true`; `pointerdown → mousedown → blur/focusout (relatedTarget=box) → focus → pointerup → click` | `qtyBase=20`, box `qty=2`; visible text 2 | Natural event sequence in this Chromium desktop run is correct. |
| Trusted Chromium mobile touch emulation: same flow | `isTrusted=true`, `pointerType=touch`; `pointerdown → touchstart → pointerup → touchend → mousedown → blur/focusout → focus → mouseup → click` | `qtyBase=20`, box `qty=2`; visible text 2 | Natural event sequence in this Chromium emulation is correct; it is **not iOS/WebKit or a physical phone**. |
| Programmed no-blur control: dispatch `pointerdown` + `click` on box without moving focus, then same on plus | Events are `isTrusted=false`; focus remains in quantity input; no `blur`/`focusout` observed | Box handler first clamps state to 1 box (`qtyBase=10`) but editor still displays `3`; plus prime interprets stale `3` as boxes and adds one more box → `qtyBase=40`, box `qty=4`, visible text 4 | Minimal source-reachable counterexample **conditional on the no-blur ordering**. Synthetic injection is not evidence that a native platform naturally emits this sequence. |

The first box action in the control does call the real `switchUnit`, which updates draft state. Since `editing` remains true, the component intentionally keeps stale `qtyText`. On the subsequent plus `pointerdown`, `primeQty` calls `commitQty`; the real hook interprets the still-visible 3 according to current box factor 10; then the plus click adds another box. The resulting incorrect quantity is both visible and present in `buildInput()`; it is not merely a DOM display discrepancy.

## Verification artifacts and boundary

- Probe source: `task-extra-C4-probe.py`.
- Structured raw results, including per-event `isTrusted`, `pointerType`, visible text and built line payload: `task-extra-C4-raw.json`.
- Captured console transcript: `task-extra-C4-run.log`.
- Natural desktop/touch success cases are summarized separately in `task-extra-C4-natural-green-control.log`; this is a baseline control only, **not** a post-fix GREEN.
- The explicit conditional no-blur assertion fails as intended in `task-extra-C4-controlled-red.log`; this retains the synthetic `isTrusted=false` RED evidence separately from natural controls.
- All three cases ran successfully in headless Playwright Chromium after a first harness-only React export-loading correction. That initial harness error did not execute application assertions and is not product evidence.
- No tests/build/full suite were run; no production files or harness HTML were changed; no commits or server controls were exercised.
- Browser inventory found Chromium installed, but Playwright WebKit and Firefox executables absent; no phone was attached. `unverified-phone`: real iOS Safari/WebKit pointerdown/blur/click ordering and final persisted order remain unknown.

## Decision boundary

Keep C4 separate from C5. The code asymmetry is established, and the controlled no-blur order is enough to show what can go wrong **if** the native event ordering occurs. Current Chromium natural input does not trigger it. Before changing behavior or classifying a confirmed product bug, obtain actual iOS Safari device evidence for: focus/type a base quantity below one box, tap box, observe focus/blur order and field/draft payload, then tap ± and inspect saved order quantity. Do not infer that result from Chromium emulation, a synthetic `isTrusted=false` sequence, or the comment in source.
