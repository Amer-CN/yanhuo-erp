# Liquid glass and action-bar implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore the existing light Liquid Glass material while moving Record and Purchase actions back into content flow.

**Architecture:** Restore the semantic theme tokens that feed GlassKit and remove app-level overrides that explicitly disabled blur, inset highlight, shadow, and the active tab lens. Move Record's action into its list header, move Purchase's save button into its form, and remove the now-unused shell action-slot infrastructure after verifying its consumers. Preserve the record editor's separate actions and all business logic.

**Tech Stack:** React, TypeScript, CSS, GlassKit 1.40.0, Playwright (Python), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-liquid-glass-action-bar-design.md`

## Global Constraints

- Preserve existing smoke-orange palette, system/light/dark preferences, offline write flow, data model, and labels except placement changes explicitly approved in the spec.
- Reuse GlassKit and existing semantic tokens; add no dependency or page-specific hard-coded color.
- Retain reduced-transparency and increased-contrast fallbacks, minimum 44px touch controls, and existing save/feedback state.
- All browser E2E contexts disable sync before app code and use loopback only.
- Do not edit or overwrite pre-existing unrelated working-tree changes. The user later explicitly authorized only this reviewed UI release; database and real-ledger operations remain outside scope.

## Review Focus

- Surface transparency must not make text illegible in either theme: HIG browser checks computed tokens/material and retains current contrast-mode border assertions.
- Increased contrast must remove blur and provide opaque backing: HIG browser checks the computed `backdrop-filter` and panel background. The bundled Chromium cannot emulate CSS `prefers-reduced-transparency`, so that fallback is code-reviewed but not device-tested here.
- The new Record button must remain reachable with 320px width and 200% root type without clipping: HIG browser checks visibility and horizontal overflow.
- Purchase save must remain usable after form details, show the existing saving/disabled state, and not be a descendant of `.app-actionbar`: HIG browser checks DOM order, height, and successful save via the existing smoke flow.
- Removing the action slot must not remove the editor's distinct sticky save controls or main navigation: HIG browser checks editor submission controls and navigation structure.

---

### Task 1: Restore GlassKit material

**Files:**
- Modify: `src/tokens.css`
- Modify: `src/styles.css`
- Modify: `scripts/e2e-hig.py`

**Interfaces:** Existing theme variables and GlassKit classes only; no new runtime API.

- [x] **Step 1: Add browser assertions first.** Check that light/dark `--gl-surface-2` tokens are translucent (computed alpha between 0 and 1), ordinary `.glass-card` has blur and card shadow, and `.glass-tab-bar` retains its blur/gradient material. Under increased contrast, check blur is `none` and surfaces become opaque. Reduced-transparency CSS cannot be emulated in bundled Chromium; HIG output showed that DevTools media emulation reports it while computed CSS does not activate, so no false passing assertion was kept.
- [x] **Step 2: Restore the restrained token values in `src/tokens.css`.** Kept current canvas and ink/accent values; restored translucent surfaces, subtle theme borders/insets/card shadows, low-intensity ambient light and the active tab spotlight without changing the brand palette.
- [x] **Step 3: Remove only content-surface flattening overrides in `src/styles.css`.** Cards, lists, secondary controls and floating navigation use GlassKit blur/inset/card depth again. Layout, radii, orange primary actions, nested list treatment and accessibility fallbacks are retained.
- [x] **Step 4: Run `python scripts/e2e-hig.py http://127.0.0.1:<port>/`; material assertions and existing high-contrast, typography, layout, product form and theme assertions passed.**

### Task 2: Move Record and Purchase actions; remove obsolete shell slot

**Files:**
- Modify: `src/ui/pages/RecordPage.tsx`
- Modify: `src/ui/pages/PurchasePage.tsx`
- Modify: `src/ui/AppShell.tsx`
- Delete: `src/ui/actionSlot.tsx` (only after confirming these are its sole production consumers)
- Modify: `src/styles.css`
- Modify: `src/ui/record.css`
- Modify: `scripts/e2e-hig.py`

**Interfaces:** Keep existing `RecordPage.onNewRecord` and the Purchase `save()` local function; the save success/error `onDone` and saving guard stay unchanged.

- [x] **Step 1: Add HIG assertions first.** At record home, assert `.record-dock` is absent, `.app-actionbar` is empty/absent, and the empty state retains a “记一笔” button. At purchase, assert “保存这一条” is after the form note, before “今天已录”, inside the form card and outside `.app-actionbar`; verify touch height ≥44px. Run HIG E2E and confirm these assertions fail against the old UI, then pass after moving the controls.
- [x] **Step 2: Move Record action.** Removed the dock and its import; the same `onNewRecord` handler now serves the populated list-header button. The empty-state action is unchanged. HIG creates a real test order in an isolated sync-disabled context, then verifies the populated header at 320px/200%, its 44px target, no horizontal overflow and successful entry into a new record.
- [x] **Step 3: Move Purchase save.** The existing button is after the form note, inside its card. Saving/disabled states and the original save handler and feedback flow are preserved; smoke testing saved a purchase successfully.
- [x] **Step 4: Delete action-slot code only after confirming no other runtime consumer.** Removed the two consumers, shell state/provider/DOM and obsolete CSS; deleted `actionSlot.tsx`. The four-row shell retains normal/booting navigation and the editor's independent save controls.
- [x] **Step 5: Update HIG assertions for removal/reachability.** Check the normal `AppShell` has no actionbar node, the Record empty-state button is visible, the Purchase save button is visible and in-flow, and navigation geometry remains within viewport. Existing smoke flow checks the non-empty Record header action; RecordEditor save is exercised through the existing open/save smoke path.
- [x] **Step 6: Run HIG E2E; passed at 320px enlarged, 844×390 landscape and 1024px sidebar, with new placement and 44px checks passing.**

### Task 3: Full validation and visual evidence

**Files:** No further product files unless a test reveals a regression.

- [x] **Step 1: Run `pnpm build`; TypeScript and Vite build exited 0.**
- [x] **Step 2: Run `pnpm test`; 52 test files and 893 tests passed.**
- [x] **Step 3: Start/reuse a loopback Vite server, run the HIG regression, and run the full existing smoke script with sync disabled; Record creation and Purchase save succeeded.**
- [x] **Step 4: Capture dark/light at 320, 390, and 768px.** Reviewed twelve built-preview screenshots, including populated Record and Purchase at all six theme/width combinations. Evidence is in `docs/screenshots/e2e/liquid-glass-release/{dark,light}-{320,390,768}-{record,purchase}.png` (ignored local test artifacts); cards and navigation retain glass depth, actions are in normal content flow and all six combinations have no horizontal overflow. Actual phone keyboard, safe-area, VoiceOver and reduced-transparency preference remain unverified.
- [x] **Step 5: Review `git diff --check` and isolate the candidate.** The release worktree is based on remote `main` at `838d440`; it excludes the source worktree's other local changes/commits. The generated text-audit inventory is not part of the UI release.

## Local release verification — 2026-12-23

- Final product build and 52-file / 893-test coverage run passed; lint reported 0 errors and 32 existing warnings. Text-audit scanner tests and the blocking text audit passed.
- The full local deployment E2E sequence passed, including smoke, fake-backend synchronization, offline reload/write, recovery, merge, keyboard, lazy-page recovery, UI edges, update, opening stock and stocktake.
- HIG's product-confirmation history cleanup now waits for actual `popstate` events rather than fixed delays; two consecutive final HIG runs passed. A separate isolated populated-Record context checks the narrow/enlarged header without contaminating the appearance/product-form scenarios.
- Removed-dock cleanup initially merged the statistic selector and removed long-number wrapping. A 320px/200% synthetic display-only regression reproduced clipping, and restoring `overflow-wrap:anywhere` made it pass.
- These are local/browser results, not evidence of a completed production deployment or physical-device acceptance. Production publication must additionally be confirmed through the Pages deployment and actual public assets.
