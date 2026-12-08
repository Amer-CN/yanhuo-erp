"""Real sync -> reportImpact -> useToast/ToastHost in an isolated Chromium.

Only exact 127.0.0.1:5181 is allowed. REST is fulfilled by the local fixture.
--direct-show-toast supplies production showToast directly (no observer wrapper).
--require-details-visible adds the deliberate presentation expectation RED.
"""
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5181"
NOW = 1_798_800_000_000
REMOTE = []
for pid, name, price in [("task-extra-c3-p1", "云端礼花甲", 2300), ("task-extra-c3-p2", "云端礼花乙", 3400)]:
    REMOTE.append({"id": f"product:{pid}", "record_id": pid, "kind": "product",
        "data": {"id": pid, "name": name, "category": "烟花", "unitBase": "个",
                 "boxQty": 0, "priceList": price, "negotiable": False, "archived": False,
                 "sortOrder": 0, "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-12-01T10:00:00.000Z"},
        "updated_at": NOW, "record_updated_at": 1_798_000_000_000, "deleted": False})
CAPABILITIES = {"protocolVersion": 2, "conflictTarget": "ledger,id", "ledgerScoped": True,
    "clearRpcEnabled": True, "clearEpoch": 0, "epochHeader": "x-yh-clear-epoch", "epochHeaderRequired": False}


def run(direct=False):
    requests, console_errors, blocked = [], [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers="block")
        try:
            page = context.new_page()
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)

            def guard(route):
                u = urlsplit(route.request.url)
                if (u.scheme, u.hostname, u.port) != ("http", "127.0.0.1", 5181) or u.username is not None or u.password is not None:
                    blocked.append(route.request.url)
                    route.abort()
                    return
                if u.path == "/fake-supabase/rest/v1/rpc/yh_sync_capabilities":
                    requests.append({"method": route.request.method, "path": u.path, "fixture": "capabilities"})
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(CAPABILITIES))
                elif u.path == "/fake-supabase/rest/v1/yh_records":
                    requests.append({"method": route.request.method, "path": u.path, "query": u.query[:240], "fixture": "records"})
                    if route.request.method == "GET":
                        rows = [] if "id=eq.__ledger_cleared__" in u.query else REMOTE
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(rows))
                    else:
                        route.fulfill(status=201, body="")
                else:
                    route.continue_()

            page.route("**/*", guard)
            page.add_init_script("localStorage.setItem('yh-sync-disabled','1');")
            page.goto(BASE + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html", wait_until="domcontentloaded")
            page.wait_for_function("window.fixtureReady === true")
            page.evaluate("""async (direct) => {
              const React=(await import('/node_modules/.vite/deps/react.js')).default;
              const Client=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
              const Dom=(await import('/node_modules/.vite/deps/react-dom.js')).default;
              const shell=await import('/src/ui/AppShell.tsx');
              const syncModule=await import('/src/ui/useSync.ts');
              const {db}=await import('/src/db/db.ts');await db.open();
              const common={category:'烟花',unitBase:'个',boxQty:0,negotiable:false,archived:false,sortOrder:0,
                createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-02T00:00:00.000Z'};
              await db.products.bulkPut([
                {id:'task-extra-c3-p1',name:'本机礼花甲',priceList:1000,...common},
                {id:'task-extra-c3-p2',name:'本机礼花乙',priceList:1100,...common}]);
              window.__taskExtraC3ToastCalls=[];
              function ActualProductionFixture(){
                const toastApi=shell.useToast();
                const observe=React.useCallback((msg,tone,action)=>{
                  window.__taskExtraC3ToastCalls.push({msg,tone,actionLabel:action?.label??null});
                  // Observe/forward only; reportImpact owns the action.onClick callback.
                  toastApi.showToast(msg,tone,action);
                },[toastApi.showToast]);
                const sync=syncModule.useSync(direct ? toastApi.showToast : observe);
                window.__taskExtraC3={toastApi,sync};
                return React.createElement(shell.ToastHost,{api:toastApi,hidden:false});
              }
              window.__taskExtraC3Root=Client.createRoot(document.getElementById('fixture'));
              Dom.flushSync(()=>window.__taskExtraC3Root.render(React.createElement(ActualProductionFixture)));
            }""", direct)
            page.wait_for_function("window.__taskExtraC3 && window.__taskExtraC3.sync")
            before = page.evaluate("""async () => {
              await new Promise(resolve=>setTimeout(resolve,50));
              localStorage.setItem('yh-sync-url','http://127.0.0.1:5181/fake-supabase');
              localStorage.setItem('yh-sync-anon','task-extra-c3-fixture-key');
              localStorage.setItem('yh-sync-ledger','task-extra-c3-fixture-ledger');
              localStorage.removeItem('yh-sync-disabled');
              await window.__taskExtraC3.sync.syncNow();
              await new Promise(resolve=>setTimeout(resolve,0));
              const {db}=await import('/src/db/db.ts');
              return {localPricesAfterActualSync:await Promise.all([
                db.products.get('task-extra-c3-p1').then(r=>r?.priceList),db.products.get('task-extra-c3-p2').then(r=>r?.priceList)]),
                toastText:document.querySelector('.glass-toast__text')?.textContent??null,
                actionText:document.querySelector('.glass-toast__action')?.textContent??null,
                actualShowToastCalls:window.__taskExtraC3ToastCalls};
            }""")
            page.get_by_role("button", name="查看", exact=True).wait_for(state="visible", timeout=15000)
            toast_before=page.locator(".glass-toast__text").inner_text()
            action_before=page.locator(".glass-toast__action").inner_text()
            page.get_by_role("button", name="查看", exact=True).click()
            # One browser frame permits React's discrete click commit and paint.
            page.evaluate("() => new Promise(resolve=>requestAnimationFrame(()=>resolve()))")
            after=page.evaluate("""() => ({toastText:document.querySelector('.glass-toast__text')?.textContent??null,
              actionText:document.querySelector('.glass-toast__action')?.textContent??null,
              toastNodes:document.querySelectorAll('.glass-toast').length,
              toastStateMessage:window.__taskExtraC3.toastApi.toast?.msg??null,
              allActualShowToastCalls:window.__taskExtraC3ToastCalls})""")
            assert before["localPricesAfterActualSync"] == [2300,3400], before
            assert action_before == "查看", action_before
            if direct and "--require-details-visible" in sys.argv:
                assert after["toastText"] and "云端礼花甲" in after["toastText"] and "云端礼花乙" in after["toastText"], after
                page.get_by_role('button', name='知道了', exact=True).click()
                assert page.locator('.glass-toast').count() == 0, 'acknowledgement must dismiss its toast'
            if not direct:
                assert after["allActualShowToastCalls"][-1]["actionLabel"] == "知道了", after
            result={"probe":"task-extra-C3","browser":"Chromium non-persistent context","allowedOrigin":BASE,
                "syncDisabledBeforeFixtureBootstrap":True,"directProductionShowToast":direct,
                "actualProductionModules":["src/ui/useSync.ts","src/ui/AppShell.tsx useToast/ToastHost","src/ui/kit.tsx Toast"],
                "actualSyncBeforeClick":before,"toastBeforeClick":toast_before,"actionBeforeClick":action_before,
                "afterActualToastHostAction":after,"fakeRequests":requests,"blockedExternalRequests":blocked,
                "browserConsoleErrors":console_errors[:20],
                "interpretation":"actual sync ingestion generates reportImpact action; the real ToastHost invokes it then clears the replacement"}
            page.evaluate("""async () => {window.__taskExtraC3Root.unmount();const {db}=await import('/src/db/db.ts');db.close();}""")
            return result
        finally:
            context.close()
            browser.close()

if __name__ == "__main__":
    direct="--direct-show-toast" in sys.argv
    result=run(direct)
    suffix="task-extra-C3-direct-probe-raw.json" if direct else "task-extra-C3-probe-raw.json"
    Path(__file__).with_name(suffix).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(result,ensure_ascii=False,indent=2),flush=True)
    if "--require-details-visible" in sys.argv:
        actual=result["afterActualToastHostAction"]["toastText"]
        if not actual or "云端礼花甲" not in actual:
            raise AssertionError("C3 conditional presentation RED: clicking 查看 did not leave the actual two-change detail text visible")
