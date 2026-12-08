"""C5 acceptance for the user-approved shared gate / temporarily nondismissible policy.

Test-only. Imports original fixture helpers read-only; never runs original probe.main().
The original probe/raw/RED/report and all C4 files are neither edited nor overwritten.
Exit 0 = all acceptance assertions pass; 1 = real UI acceptance RED; 2 = harness error.
Use --run-label red / green to retain separate immutable result paths on later runs.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import traceback

sys.dont_write_bytecode = True
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("c5_original_fixture", HERE / "task-extra-C5-probe.py")
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
SOURCE_FILES = [
    "src/ui/pages/ProductsPage.tsx", "src/ui/kit.tsx", "src/ui/AppShell.tsx",
    "src/db/repo.ts", "src/db/db.ts", "src/db/outbox.ts", "src/db/syncControl.ts",
]
ORIGINAL_FILES = [HERE / name for name in [
    "task-extra-C5-probe.py", "task-extra-C5-raw.json", "task-extra-C5-red.log",
    "task-extra-C5-report.md", "task-extra-C4-report.md", "task-extra-C4-raw.json",
    "task-extra-C4-controlled-red.log",
]]
BASE_NAME = "C5 原始商品"
EDIT_NAME = "C5 验收保存内容"
CREATE_NAME = "C5 验收新建商品"
DIRTY_NAME = "C5 未提交但失败后应保留的输入"

NATIVE_ABORT_ONCE = r"""
() => {
  const state = { armed:true, fired:0, events:[], transactionScopes:[] };
  window.__c5AcceptanceAbort = state;
  function maybeAbort(store) {
    if (!state.armed || store.name !== 'products' || store.transaction.mode !== 'readwrite') return;
    state.armed=false;
    state.fired++;
    state.transactionScopes.push(Array.from(store.transaction.objectStoreNames));
    store.transaction.addEventListener('abort', () => state.events.push({event:'abort', native:true}));
    store.transaction.addEventListener('complete', () => state.events.push({event:'complete', native:true}));
    store.transaction.abort();
  }
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...args) {
    const req = put.apply(this, args);
    maybeAbort(this);
    return req;
  };
  const del = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function (...args) {
    const req = del.apply(this, args);
    maybeAbort(this);
    return req;
  };
}
"""


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def check(result, condition, name, observed=None):
    result["checks"].append({"name": name, "passed": bool(condition), "observed": observed})


def detailed_state(page):
    state = fixture.snapshot(page)
    state["ui"] = page.evaluate("""() => ({
      url:location.href,
      overlays:[...document.querySelectorAll('.glass-sheet-overlay')].map(el=>({active:el.classList.contains('is-active')})),
      forms:[...document.querySelectorAll('[role=dialog]')].map(el=>({
        title:el.querySelector('h2')?.textContent,
        values:[...el.querySelectorAll('input')].map(i=>({type:i.type, value:i.value, checked:i.type==='checkbox'?i.checked:null})),
        category:[...el.querySelectorAll('[aria-pressed=true]')].map(x=>x.textContent.trim()),
      })),
    })""")
    return state


def same_ui(a, b):
    return a["ui"] == b["ui"]


def product_form(page):
    return page.get_by_role("dialog", name=re.compile("^(编辑商品|新建商品)$"))


def operation_toast(operation):
    return {"save":"已保存", "create":"商品已建", "archive":"已停用", "delete":"已处理"}[operation]


def actual_styled_fixture(browser, used=False):
    context, page = fixture.create_fixture(browser, used=used)
    # The old empty HTML has app tokens/styles only. Load the same base sheet CSS
    # that production main.tsx imports, before those existing styles, without
    # editing HTML or bootstrapping App. Required for a genuine backdrop target.
    page.evaluate("""async () => {
      await new Promise((resolve,reject) => {
        const link=document.createElement('link');
        link.rel='stylesheet'; link.href='/node_modules/@jungherz-de/glasskit/glasskit.min.css';
        link.onload=resolve; link.onerror=()=>reject(new Error('production GlassKit CSS did not load'));
        document.head.insertBefore(link,document.head.querySelector('link'));
      });
    }""")
    return context,page


def prepare_operation(browser, operation):
    context, page = actual_styled_fixture(browser, used=operation == "delete")
    if operation == "create":
        page.get_by_role("button", name="新建", exact=True).click()
        modal = page.get_by_role("dialog", name="新建商品", exact=True)
        fixture.set_name(modal, CREATE_NAME)
        modal.get_by_label("零售标价（元 / 个）", exact=True).fill("2.50")
    else:
        modal = fixture.open_product(page)
        fixture.set_name(modal, EDIT_NAME if operation == "save" else DIRTY_NAME)
    return context, page


def begin_pending(page, operation):
    fixture.phase(page, "acceptance-native-lock")
    lock = page.evaluate(fixture.LOCK, ["syncMeta"])
    fixture.phase(page, "acceptance-" + operation + "-pending")
    modal = product_form(page)
    if operation in ("save", "create"):
        modal.get_by_role("button", name="保存", exact=True).click()
        modal.get_by_role("button", name="保存中…", exact=True).wait_for()
    elif operation == "archive":
        modal.get_by_role("button", name="停用", exact=True).click()
        page.wait_for_function("document.querySelector('.glass-sheet__actions button.glass-btn--secondary')?.disabled === true")
    else:
        modal.get_by_role("button", name="删除", exact=True).click()
        confirm = page.get_by_role("dialog", name='删除「C5 原始商品」？', exact=True)
        confirm.get_by_role("button", name="删除", exact=True).click()
        confirm.get_by_role("button", name="处理中…", exact=True).wait_for()
    return lock


def buttons_busy_checks(page, result):
    # is_enabled() inspects native disabled state even when a control is behind a modal.
    # Never wait for a disabled control to become clickable and never force-click it.
    states = []
    required = {"保存", "保存中…", "停用", "启用", "删除", "处理中…", "关闭", "取消"}
    dialogs = page.get_by_role("dialog")
    for di in range(dialogs.count()):
        modal = dialogs.nth(di)
        title = modal.locator("h2").inner_text()
        for button in modal.get_by_role("button").all():
            label = button.get_attribute("aria-label") or button.inner_text().strip()
            if label not in required:
                continue
            enabled = button.is_enabled()
            states.append({"dialog":title, "control":label, "enabled":enabled})
            check(result, not enabled, f"pending disables {title}/{label}", enabled)
    new_button = page.get_by_role("button", name="新建", exact=True)
    new_enabled = new_button.is_enabled()
    states.append({"dialog":"page", "control":"新建", "enabled":new_enabled})
    check(result, not new_enabled, "pending disables page 新建", new_enabled)
    check(result, bool(states), "busy controls actually observed", states)
    result["native_control_states"] = states


def attempt_close_route(page, route, result):
    before = detailed_state(page)
    if route == "x":
        close = page.get_by_role("dialog").last.get_by_role("button", name="关闭", exact=True)
        result["route_enabled"] = close.is_enabled()
        if close.is_enabled():
            close.click()
    elif route == "escape":
        page.keyboard.press("Escape")
    elif route == "backdrop":
        # Prove the native mouse click hits the actual overlay, not the panel or
        # a child. This precondition also catches missing production base CSS.
        target = page.evaluate("""() => {
          const overlay=[...document.querySelectorAll('.glass-sheet-overlay')].at(-1);
          const panel=overlay.querySelector('.glass-sheet');
          const rect=overlay.getBoundingClientRect();
          const points=[[8,8],[innerWidth-8,8],[8,innerHeight/2],[innerWidth-8,innerHeight/2],[innerWidth/2,8]];
          const match=points.find(([x,y])=>document.elementFromPoint(x,y)===overlay);
          if(!match) throw new Error('no native exposed backdrop target; panel='+JSON.stringify(panel.getBoundingClientRect().toJSON()));
          return {x:match[0],y:match[1],target:'glass-sheet-overlay',overlay:rect.toJSON(),panel:panel.getBoundingClientRect().toJSON()};
        }""")
        result["native_backdrop_target"] = target
        page.mouse.click(target["x"], target["y"])
    else:
        # Native browser history operation; no synthetic PopStateEvent is dispatched.
        page.evaluate("window.history.back()")
    page.wait_for_timeout(360)
    after = detailed_state(page)
    check(result, same_ui(before, after), f"pending {route} route preserves exact form/active-sheet state", {"before":before["ui"], "after":after["ui"]})
    check(result, len(after["nativeWrites"]) == len(before["nativeWrites"]), f"pending {route} admits no extra storage mutation", {"before":len(before["nativeWrites"]), "after":len(after["nativeWrites"])})
    result["before_close_attempt"] = before
    result["after_close_attempt"] = after


def wait_success(page, operation, prior_count=0):
    page.wait_for_function(
        "([message,n]) => window.__c5ToastEvents.filter(x=>x.message===message).length > n",
        arg=[operation_toast(operation), prior_count],
    )


def verify_successful_write(page, result, operation):
    data = fixture.persisted(page)
    result["persisted_after_success"] = data
    if operation == "create":
        matching = [p for p in data["products"] if p["name"] == CREATE_NAME]
        check(result, len(matching) == 1 and len(data["products"]) == 2, "exactly one new product commits", data["products"])
    else:
        p = next((p for p in data["products"] if p["id"] == "task-extra-C5-A"), None)
        check(result, p is not None, "used/edit product retained", p)
        expected_name = EDIT_NAME if operation == "save" else BASE_NAME
        check(result, p and p["name"] == expected_name, "correct accepted fields persist", p)
        check(result, p and p["archived"] == (operation in ("archive", "delete")), "correct archive state persists", p)
    check(result, len(data["outbox"]) == 1 and data["outbox"][0]["op"] == "upsert", "single successful business/outbox intent", data["outbox"])
    return data


def busy_case(browser, operation, route):
    result = {"case":f"pending-{operation}-{route}", "operation":operation, "route":route, "checks":[]}
    context, page = prepare_operation(browser, operation)
    try:
        result["native_lock_acquired"] = begin_pending(page, operation)
        buttons_busy_checks(page, result)
        attempt_close_route(page, route, result)
        fixture.phase(page, "acceptance-release-" + operation)
        result["native_lock_result"] = fixture.release(page)
        wait_success(page, operation)
        verify_successful_write(page, result, operation)
        return result
    finally:
        fixture.close_fixture(context, page)


def failure_retry_case(browser, operation):
    result = {"case":f"native-abort-{operation}-retry", "operation":operation, "checks":[]}
    context, page = prepare_operation(browser, operation)
    try:
        before_fields = detailed_state(page)["ui"]["forms"][0]
        baseline_data = fixture.persisted(page)
        page.evaluate(NATIVE_ABORT_ONCE)
        result["native_lock_acquired"] = begin_pending(page, operation)
        fixture.phase(page, "acceptance-abort-" + operation)
        result["native_lock_result"] = fixture.release(page)
        page.wait_for_function("window.__c5AcceptanceAbort.events.some(x=>x.event==='abort')")
        # Wait for actual production error UI, not only the test injector's abort flag.
        page.wait_for_function("document.querySelector('[role=dialog] [role=alert]') || window.__c5ToastEvents.some(x=>x.tone==='error')")
        state = detailed_state(page)
        result["failure_state"] = state
        result["native_abort"] = page.evaluate("({fired:window.__c5AcceptanceAbort.fired,events:window.__c5AcceptanceAbort.events,scopes:window.__c5AcceptanceAbort.transactionScopes})")
        result["persisted_after_abort"] = fixture.persisted(page)
        check(result, result["persisted_after_abort"] == baseline_data, "aborted real write atomically preserves products/batches/outbox", result["persisted_after_abort"])
        form_present = len(state["ui"]["forms"]) >= 1
        check(result, form_present, "failure keeps original product form mounted", state["ui"])
        check(result, form_present and state["ui"]["forms"][0] == before_fields, "failure preserves every original form input and category", {"before":before_fields,"after":state["ui"]["forms"][0] if form_present else None})
        check(result, any(d["alerts"] for d in state["dialogs"]) or any(t["tone"] == "error" for t in state["production_toasts"]), "failure has production error feedback", {"dialogs":state["dialogs"],"toasts":state["production_toasts"]})
        modal = product_form(page)
        if operation in ("save", "create"):
            retry = modal.get_by_role("button", name="保存", exact=True)
        elif operation == "archive":
            retry = modal.get_by_role("button", name="停用", exact=True)
        else:
            retry = page.get_by_role("dialog").last.get_by_role("button", name="删除", exact=True)
            check(result, page.get_by_role("dialog").count() == 2, "delete failure retains confirmation and underlying form", page.get_by_role("dialog").count())
        check(result, retry.is_enabled(), "failure releases shared gate for retry", retry.is_enabled())
        fixture.phase(page, "acceptance-retry-" + operation)
        retry.click()
        wait_success(page, operation)
        verify_successful_write(page, result, operation)
        check(result, page.evaluate("window.__c5AcceptanceAbort.fired") == 1, "retry does not inject a second abort", page.evaluate("window.__c5AcceptanceAbort.fired"))
        result["after_retry"] = detailed_state(page)
        return result
    finally:
        fixture.close_fixture(context, page)


def ordered_save_then_delete_used(browser):
    result = {"case":"ordered-save-then-used-delete-retains-fields", "checks":[]}
    context, page = actual_styled_fixture(browser, used=True)
    try:
        modal = fixture.open_product(page)
        modal.get_by_label("商品名", exact=True).fill(EDIT_NAME)
        modal.get_by_label("零售标价（元 / 挂）", exact=True).fill("3.50")
        modal.get_by_label("基本单位", exact=True).fill("支")
        # box label follows base-unit input; select by existing numeric input mode.
        modal.locator('input[inputmode="numeric"]').fill("12")
        modal.get_by_role("button", name="保存", exact=True).click()
        wait_success(page, "save")
        page.wait_for_function("document.querySelectorAll('[role=dialog]').length===0")
        saved = fixture.persisted(page)
        saved_product = saved["products"][0]
        check(result, saved_product["name"] == EDIT_NAME and saved_product["priceList"] == 350 and saved_product["unitBase"] == "支" and saved_product["boxQty"] == 12, "first successful save contains accepted field edits", saved_product)
        fixture.open_product(page)
        modal = product_form(page)
        modal.get_by_role("button", name="删除", exact=True).click()
        page.get_by_role("dialog").last.get_by_role("button", name="删除", exact=True).click()
        wait_success(page, "delete")
        after = fixture.persisted(page)
        result["saved_before_delete"] = saved
        result["after_used_delete"] = after
        expected = {key:value for key,value in saved_product.items() if key not in ("archived","updatedAt")}
        actual = {key:value for key,value in after["products"][0].items() if key not in ("archived","updatedAt")}
        check(result, expected == actual, "later used-delete preserves all previously saved product fields", {"expected":expected,"actual":actual})
        check(result, after["products"][0]["archived"] is True, "used-delete archives instead of hard delete", after["products"])
        check(result, after["batches"] == saved["batches"], "used batch remains unchanged", after["batches"])
        return result
    finally:
        fixture.close_fixture(context, page)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-label", default="red", help="New immutable suffix for this run, e.g. red or green-after-fix.")
    parser.add_argument("--case", default="all", choices=["all","gates","failure","ordered"], help="Optional focused acceptance family.")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9-]+", args.run_label):
        raise SystemExit("run-label must use lowercase letters/digits/hyphens")
    raw_path = HERE / ("task-extra-C5-acceptance-" + args.run_label + "-raw.json")
    if raw_path.exists():
        raise SystemExit("Refusing to overwrite retained acceptance evidence: " + str(raw_path))
    frozen_originals = {str(p.name):sha(p) for p in ORIGINAL_FILES}
    report = {
        "policy":"shared gate for Save/Archive/Delete; all pending close routes and repeat mutations disabled; error retains original form/inputs and retry; sequential used-delete retains saved fields",
        "source_sha256":{name:sha(name) for name in SOURCE_FILES},
        "acceptance_sha256":sha(__file__),
        "original_evidence_sha256":frozen_originals,
        "safety":{"fresh_context_per_case":True,"service_workers":"blocked","sync_disabled_before_fixture":True,"exact_origin":fixture.ORIGIN,"actual_app_bootstrap":False},
        "actual_paths":"actual ProductsPage/ProductFormModal/repo/native IDB/useToast/Toast; original fixture imported read-only; abort injector calls real IDBTransaction.abort once",
        "results":[], "harness_errors":[],
    }
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            cases = []
            if args.case in ("all", "gates"):
                for operation in ("save", "create", "archive", "delete"):
                    for route in ("x", "escape", "backdrop", "history"):
                        cases.append((f"pending-{operation}-{route}", lambda operation=operation, route=route:busy_case(browser,operation,route)))
            if args.case in ("all", "failure"):
                for operation in ("save", "create", "archive", "delete"):
                    cases.append((f"native-abort-{operation}-retry", lambda operation=operation:failure_retry_case(browser,operation)))
            if args.case in ("all", "ordered"):
                cases.append(("ordered-save-then-used-delete-retains-fields", lambda:ordered_save_then_delete_used(browser)))
            for label, run in cases:
                try:
                    result = run()
                    failed = [c["name"] for c in result["checks"] if not c["passed"]]
                    result["passed"] = not failed
                    report["results"].append(result)
                    print(label + ": " + ("PASS" if not failed else "RED: " + "; ".join(failed)), flush=True)
                except Exception:
                    error = traceback.format_exc()
                    report["harness_errors"].append({"case":label,"error":error})
                    print(label + ": HARNESS ERROR\n" + error, flush=True)
        finally:
            browser.close()
    report["original_evidence_unchanged"] = all(sha(p) == frozen_originals[p.name] for p in ORIGINAL_FILES)
    report["summary"] = {
        "cases":len(report["results"]),
        "passing_cases":sum(r["passed"] for r in report["results"]),
        "failing_cases":sum(not r["passed"] for r in report["results"]),
        "checks":sum(len(r["checks"]) for r in report["results"]),
        "failing_checks":sum(not c["passed"] for r in report["results"] for c in r["checks"]),
        "harness_errors":len(report["harness_errors"]),
    }
    with raw_path.open("x", encoding="utf-8") as out:
        json.dump(report,out,ensure_ascii=False,indent=2)
        out.write("\n")
    print(json.dumps({"summary":report["summary"],"original_evidence_unchanged":report["original_evidence_unchanged"],"raw":str(raw_path)},ensure_ascii=False,indent=2),flush=True)
    if report["harness_errors"] or not report["original_evidence_unchanged"]:
        raise SystemExit(2)
    assert not report["summary"]["failing_cases"], "C5 approved-policy acceptance RED on unchanged production source"


if __name__ == "__main__":
    main()
