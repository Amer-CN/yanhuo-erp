import argparse
import hashlib
import json
from pathlib import Path
import time
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ORIGIN = "http://127.0.0.1:5181"
HARNESS = ORIGIN + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html"
RAW = ".superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C4-raw.json"

PRODUCT = {
    "id": "task-extra-c4-box",
    "name": "C4 探针商品",
    "category": "炮",
    "unitBase": "挂",
    "boxQty": 10,
    "priceList": 100,
    "negotiable": True,
    "archived": False,
    "sortOrder": 1,
    "createdAt": "2026-12-08T00:00:00.000Z",
    "updatedAt": "2026-12-08T00:00:00.000Z",
}

BOOTSTRAP = r"""
(async () => {
  const [ReactModule, ReactDOMModule, lineModule, draftModule] = await Promise.all([
    import('/node_modules/.vite/deps/react.js'),
    import('/node_modules/.vite/deps/react-dom_client.js'),
    import('/src/ui/RecordLineCard.tsx'),
    import('/src/ui/useRecordDraft.ts'),
  ]);
  const React = ReactModule.default || ReactModule;
  const ReactDOM = ReactDOMModule.default || ReactDOMModule;
  window.__c4DomKeys = Object.keys(ReactDOMModule);
  const { useRecordDraft, newLine } = draftModule;
  const RecordLineCard = lineModule.default;
  const product = __PRODUCT__;
  const initial = {
    payMethod: '现金', operator: '001', note: '',
    lines: [newLine(product)],
  };
  function Fixture() {
    const api = useRecordDraft({
      mode: 'new', products: [product], avgCost: new Map([[product.id, 50]]),
      operators: ['001'], deviceId: 'task-extra-c4-fixture', initial,
    });
    const line = api.draft.lines[0];
    return React.createElement(React.Fragment, null,
      React.createElement(RecordLineCard, {
        line, index: 0, product, avgCost: new Map([[product.id, 50]]),
        errorIndex: api.errorIndex, errorText: api.errorText,
        amountRef: (el) => api.registerAmountRef(line.key, el), qtyRef: (el) => api.registerQtyRef(line.key, el),
        onRemove: () => {},
        onChangeQty: (delta) => api.changeQty(0, delta),
        onSetQty: (qty) => api.setQty(0, qty),
        onSwitchUnit: (unit) => api.switchUnit(0, unit),
        onToggleGift: () => api.toggleGift(0),
        onSetAmount: (text) => api.setAmount(0, text),
      }),
      React.createElement('pre', { id: 'c4-state' }, JSON.stringify({
        unit: line.unit, qtyBase: line.qtyBase, amountFen: line.amountFen,
        inputText: document.querySelector('input[aria-label*="数量"]')?.value ?? null,
        builtLine: api.buildInput().lines[0],
      }))
    );
  }
  const createRoot = ReactDOM.createRoot || ReactDOM.default?.createRoot;
  if (!createRoot) throw new Error(`ReactDOM exports: ${window.__c4DomKeys.join(',')}`);
  window.__c4Root = createRoot(document.querySelector('#fixture'));
  window.__c4Root.render(React.createElement(Fixture));
  window.__c4Ready = true;
})();
""".replace("__PRODUCT__", json.dumps(PRODUCT, ensure_ascii=False))


def only_origin(route):
    parsed = urlsplit(route.request.url)
    if (parsed.scheme, parsed.hostname, parsed.port) == ("http", "127.0.0.1", 5181):
        route.continue_()
    else:
        route.abort()


def attach_fixture(page):
    page.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
    page.route("**/*", only_origin)
    page.goto(HARNESS, wait_until="networkidle")
    page.wait_for_function("window.fixtureReady === true")
    page.evaluate(BOOTSTRAP)
    page.wait_for_function("window.__c4Ready === true && document.querySelector('#c4-state')")
    page.wait_for_timeout(100)
    page.evaluate("""() => {
      window.__c4Events = [];
      const watched = new Set(['pointerdown','mousedown','touchstart','pointerup','mouseup','touchend','focusout','blur','focus','click']);
      for (const type of watched) document.addEventListener(type, (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const relevant = target.matches('input[aria-label*="数量"]') || target.closest('.record-line__controls');
        if (!relevant) return;
        const label = (el) => el?.getAttribute?.('aria-label') || el?.textContent?.trim()?.slice(0,24) || el?.tagName || null;
        window.__c4Events.push({
          type, isTrusted: event.isTrusted,
          pointerType: event.pointerType || null,
          target: label(target), relatedTarget: label(event.relatedTarget),
          active: label(document.activeElement),
        });
      }, true);
    }""")


def state(page):
    return page.locator("#c4-state").evaluate("el => ({...JSON.parse(el.textContent), inputText: document.querySelector('input[aria-label*=\"数量\"]').value})")


def tap(page, locator, touch):
    if touch:
        box = locator.bounding_box()
        page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    else:
        locator.click()


def run_case(browser, label, mobile, event_kind):
    context = browser.new_context(
        viewport={"width": 390, "height": 844} if mobile else {"width": 1280, "height": 900},
        is_mobile=mobile,
        has_touch=mobile,
        service_workers="block",
    )
    page = context.new_page()
    attach_fixture(page)
    qty = page.locator('input[aria-label*="数量"]')
    qty.focus()
    qty.fill("3")
    page.wait_for_function("JSON.parse(document.querySelector('#c4-state').textContent).qtyBase === 3")
    page.evaluate("window.__c4Events = []")

    box_button = page.get_by_role("button", name="箱", exact=True)
    if event_kind == "synthetic-no-blur":
        box_button.evaluate("""el => {
          el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, pointerType:'touch', isPrimary:true, button:0}));
          el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, view:window}));
        }""")
    else:
        tap(page, box_button, mobile)
    page.wait_for_timeout(100)
    after_box = state(page)
    focus_after_box = page.evaluate("document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName")
    events_after_box = page.evaluate("window.__c4Events.slice()")

    if event_kind == "synthetic-no-blur":
        plus = page.get_by_role("button", name="增加", exact=True)
        plus.evaluate("""el => {
          el.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true, pointerType:'touch', isPrimary:true, button:0}));
          el.dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, view:window}));
        }""")
    else:
        plus = page.get_by_role("button", name="增加", exact=True)
        tap(page, plus, mobile)
    page.wait_for_timeout(100)
    after_plus = state(page)
    events_after_plus = page.evaluate("window.__c4Events.slice()")

    result = {
        "label": label,
        "input": "actual RecordLineCard + actual useRecordDraft, no app/repository write",
        "input_before_action": {"unit": "base", "qtyBase": 3, "visibleQty": "3"},
        "after_box": after_box,
        "focus_after_box": focus_after_box,
        "after_plus": after_plus,
        "expected_after_documented_box_clamp_then_plus": {"unit": "box", "qtyBase": 20, "displayQty": "2"},
        "events_after_box": events_after_box,
        "events_after_plus": events_after_plus,
        "interpretation": (
            "synthetic injected no-blur ordering; not a natural browser/iOS result"
            if event_kind == "synthetic-no-blur"
            else ("trusted Chromium mobile touch emulation; not physical iOS" if mobile else "trusted Chromium mouse sequence")
        ),
    }
    context.close()
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--assert-no-red', action='store_true', help='Fail on the explicitly synthetic no-blur control quantity counterexample.')
    args = parser.parse_args()
    source_files = ['src/ui/RecordLineCard.tsx', 'src/ui/useRecordDraft.ts', 'src/ui/RecordEditor.tsx', 'src/ui/quantityInput.ts', 'src/ui/recordDraft.ts']
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            results.append(run_case(browser, "programmed-ios-no-blur-control", True, "synthetic-no-blur"))
            results.append(run_case(browser, "desktop-native-mouse", False, "native"))
            results.append(run_case(browser, "mobile-emulated-native-touch", True, "native"))
        finally:
            browser.close()
    report = {
        "source_sha256":{name:hashlib.sha256(Path(name).read_bytes()).hexdigest() for name in source_files},
        "probe_sha256":hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "probe": "extra/C4 box-unit pointerdown prime / blur ordering",
        "headless": True,
        "browser": "Playwright Chromium",
        "origin_allowlist": ORIGIN,
        "sync_disabled_before_bootstrap": True,
        "service_workers": "blocked",
        "external_requests": "aborted by exact scheme/host/port route",
        "real_phone": "not tested; no iOS device attached",
        "results": results,
    }
    with open(RAW, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    for result in results:
        if result['label'] != 'programmed-ios-no-blur-control':
            assert result['after_plus']['qtyBase'] == 20, 'Unexpected natural Chromium flow failure: ' + result['label']
    if args.assert_no_red:
        control = next(r for r in results if r['label'] == 'programmed-ios-no-blur-control')
        assert control['after_plus']['qtyBase'] == 20, f"C4 SYNTHETIC no-blur conditional RED: expected qtyBase=20, actual={control['after_plus']['qtyBase']}; no physical iOS result"


if __name__ == "__main__":
    main()
