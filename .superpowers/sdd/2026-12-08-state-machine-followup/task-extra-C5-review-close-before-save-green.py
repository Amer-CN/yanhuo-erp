"""Independent read-only C5 review: native close-before-save animation interleaving.

Uses the supplied acceptance's styled production fixture, exact-origin allowlist,
fresh nonpersistent context, real IDB transaction lock, and native abort injector.
No synthetic DOM click, force click, CSS mutation, app bootstrap, cloud, or SQL.
Writes only new task-extra-C5-review-* evidence; never overwrites retained files.
Exit 1 = reproduced approved-policy RED; exit 2 = harness/safety precondition error.
"""
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import traceback

sys.dont_write_bytecode = True
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
PREFIX = "task-extra-C5-review-close-before-save-green"
RAW = HERE / (PREFIX + "-raw.json")
spec = importlib.util.spec_from_file_location("c5_review_acceptance", HERE / "task-extra-C5-acceptance.py")
acceptance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(acceptance)

GEOMETRY = r"""
() => {
  const overlay = document.querySelector('.glass-sheet-overlay');
  const panel = overlay?.querySelector('.glass-sheet');
  const alert = panel?.querySelector('[role=alert]');
  const save = [...(panel?.querySelectorAll('.glass-sheet__actions button') ?? [])]
    .find(b => ['保存', '保存中…'].includes(b.textContent.trim()));
  const r = save?.getBoundingClientRect();
  const a = alert?.getBoundingClientRect();
  return {
    viewport: {width: innerWidth, height: innerHeight},
    active: overlay?.classList.contains('is-active') ?? false,
    opacity: overlay ? getComputedStyle(overlay).opacity : null,
    pointerEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
    panel: panel?.getBoundingClientRect().toJSON() ?? null,
    save: save ? {text:save.textContent.trim(), enabled:!save.disabled, rect:r.toJSON(),
      onScreen:r.top >= 0 && r.bottom <= innerHeight} : null,
    error: alert ? {text:alert.textContent, rect:a.toJSON(),
      onScreen:a.top >= 0 && a.bottom <= innerHeight} : null,
  };
}
"""

SAVE_POINT = r"""
() => {
  const button = [...document.querySelectorAll('.glass-sheet__actions button')]
    .find(b => b.textContent.trim() === '保存');
  if (!button) throw new Error('actual production save button missing');
  const rect = button.getBoundingClientRect();
  const x = rect.x + rect.width/2, y = rect.y + rect.height/2;
  const hit = document.elementFromPoint(x, y);
  if (button.disabled || hit !== button) {
    throw new Error('save not a genuine enabled native pointer target: ' + JSON.stringify({
      disabled:button.disabled, hitTag:hit?.tagName, hitText:hit?.textContent,
      rect:rect.toJSON(), x, y,
    }));
  }
  return {x,y,hitTag:hit.tagName,hitText:hit.textContent.trim(),enabled:!button.disabled,
    active:document.querySelector('.glass-sheet-overlay').classList.contains('is-active'),
    rect:rect.toJSON()};
}
"""


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def check(result, name, condition, observed=None):
    result["checks"].append({"name":name,"passed":bool(condition),"observed":observed})


def snapshot(page):
    return {"state":acceptance.detailed_state(page),"geometry":page.evaluate(GEOMETRY)}


def run_case(browser, close_before_save, repetition=0):
    result = {
        "case":("native-escape-before-save-abort-" + str(repetition)) if close_before_save else "control-native-pending-before-escape-abort",
        "close_before_save":close_before_save,"checks":[],
    }
    context, page = acceptance.prepare_operation(browser, "save")
    try:
        page.wait_for_function("document.querySelector('.glass-sheet-overlay').classList.contains('is-active')")
        page.wait_for_timeout(300)
        result["initial"] = snapshot(page)
        baseline_data = acceptance.fixture.persisted(page)
        page.evaluate(acceptance.NATIVE_ABORT_ONCE)
        acceptance.fixture.phase(page, result["case"] + "-lock")
        result["lock_acquired"] = page.evaluate(acceptance.fixture.LOCK, ["syncMeta"])
        acceptance.fixture.phase(page, result["case"] + "-save")
        if close_before_save:
            # Real browser keyboard closes the actual production Sheet. The save
            # target is still enabled/at its rendered position in its first frame.
            page.keyboard.press("Escape")
            point = page.evaluate(SAVE_POINT)
            page.mouse.click(point["x"], point["y"])
            result["native_pointer_target_before_mouse_click"] = point
        else:
            acceptance.product_form(page).get_by_role("button", name="保存", exact=True).click()
            acceptance.product_form(page).get_by_role("button", name="保存中…", exact=True).wait_for()
            page.keyboard.press("Escape")
        page.wait_for_function("[...document.querySelectorAll('.glass-sheet__actions button')].some(b=>b.textContent.trim()==='保存中…')")
        # Beyond the production 260ms delayed callback (Sheet.close), before IDB settles.
        page.wait_for_timeout(340)
        result["pending_after_close_timer"] = snapshot(page)
        check(result, "accepted pending operation keeps the original sheet active", result["pending_after_close_timer"]["geometry"]["active"], result["pending_after_close_timer"]["geometry"])
        acceptance.fixture.phase(page, result["case"] + "-abort")
        result["lock_result"] = acceptance.fixture.release(page)
        page.wait_for_function("window.__c5AcceptanceAbort.events.some(e=>e.event==='abort')")
        page.wait_for_function("document.querySelector('[role=dialog] [role=alert]')")
        page.wait_for_function("[...document.querySelectorAll('.glass-sheet__actions button')].some(b=>b.textContent.trim()==='保存' && !b.disabled)")
        # Let any CSS transition settle before judging visible retry/error.
        page.wait_for_timeout(400)
        result["after_failure"] = snapshot(page)
        result["abort"] = page.evaluate("({fired:window.__c5AcceptanceAbort.fired,events:window.__c5AcceptanceAbort.events,scopes:window.__c5AcceptanceAbort.transactionScopes})")
        result["persisted_before"] = baseline_data
        result["persisted_after"] = acceptance.fixture.persisted(page)
        observed = result["after_failure"]
        check(result, "the real IDB products transaction aborts once", result["abort"]["fired"] == 1 and any(e["event"] == "abort" for e in result["abort"]["events"]), result["abort"])
        check(result, "native abort leaves products batches and outbox unchanged", result["persisted_after"] == baseline_data, result["persisted_after"])
        check(result, "failure retains exact original form inputs and category", observed["state"]["ui"]["forms"] == result["initial"]["state"]["ui"]["forms"], observed["state"]["ui"]["forms"])
        check(result, "failure releases gate for save retry", observed["geometry"]["save"]["enabled"], observed["geometry"]["save"])
        visible_retry = observed["geometry"]["active"] and float(observed["geometry"]["opacity"]) > 0.99 and observed["geometry"]["save"]["onScreen"] and observed["geometry"]["error"]["onScreen"]
        check(result, "failure exposes original error and retry controls on screen", visible_retry, observed["geometry"])
        result["passed"] = all(c["passed"] for c in result["checks"])
        return result
    finally:
        acceptance.fixture.close_fixture(context, page)


def main():
    if RAW.exists():
        raise SystemExit("Refusing to overwrite retained review evidence: " + str(RAW))
    protected = acceptance.ORIGINAL_FILES + [
        HERE / "task-extra-C5-acceptance.py",
        HERE / "task-extra-C5-acceptance-red-styled-raw.json",
        HERE / "task-extra-C5-acceptance-red-styled.log",
        HERE / "task-extra-C5-acceptance-green-after-fix-raw.json",
    ]
    frozen = {p.name:sha(p) for p in protected}
    source_hashes = {p:sha(p) for p in acceptance.SOURCE_FILES}
    report = {
        "source_sha256":source_hashes,
        "review_sha256":sha(__file__),
        "protected_evidence_sha256":frozen,
        "safety":{
            "exact_origin":acceptance.fixture.ORIGIN,
            "fresh_nonpersistent_context_per_case":True,
            "service_workers":"blocked",
            "sync_disabled_before_fixture":True,
            "actual_app_bootstrap":False,
            "actual_paths":"ProductsPage, ProductFormModal, Sheet, repo, native IndexedDB, useToast",
            "native_inputs":"page.keyboard.press Escape + page.mouse.click at elementFromPoint-confirmed enabled save button",
            "synthetic_or_force_click":False,
            "css_mutation":False,
            "css":"provided acceptance styled fixture loads production GlassKit CSS",
        },
        "results":[],"harness_errors":[],
    }
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            for close_first, repetition in [(False,0),(True,1),(True,2)]:
                try:
                    result = run_case(browser,close_first,repetition)
                    report["results"].append(result)
                    failed = [c["name"] for c in result["checks"] if not c["passed"]]
                    print(result["case"] + ": " + ("PASS" if not failed else "RED: " + "; ".join(failed)), flush=True)
                except Exception:
                    error = traceback.format_exc()
                    report["harness_errors"].append({"close_before_save":close_first,"repetition":repetition,"error":error})
                    print("HARNESS ERROR\n" + error, flush=True)
        finally:
            browser.close()
    report["protected_evidence_unchanged"] = all(sha(p) == frozen[p.name] for p in protected)
    report["production_unchanged"] = all(sha(p) == source_hashes[p] for p in source_hashes)
    report["summary"] = {
        "cases":len(report["results"]),
        "passing_cases":sum(r["passed"] for r in report["results"]),
        "failing_cases":sum(not r["passed"] for r in report["results"]),
        "checks":sum(len(r["checks"]) for r in report["results"]),
        "failing_checks":sum(not c["passed"] for r in report["results"] for c in r["checks"]),
        "harness_errors":len(report["harness_errors"]),
    }
    with RAW.open("x",encoding="utf-8") as out:
        json.dump(report,out,ensure_ascii=False,indent=2)
        out.write("\n")
    print(json.dumps({"summary":report["summary"],"protected_evidence_unchanged":report["protected_evidence_unchanged"],"production_unchanged":report["production_unchanged"],"raw":str(RAW)},ensure_ascii=False,indent=2),flush=True)
    if report["harness_errors"] or not report["protected_evidence_unchanged"] or not report["production_unchanged"]:
        raise SystemExit(2)
    if report["summary"]["failing_cases"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
