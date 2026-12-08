"""C6 acceptance: native failure -> explicit error -> real retry -> stored row.

Catches the production regression where a failed list read is mapped to [] and
shown as empty, or retry fails to execute the real loader. App loaders are never
mocked. The only fault injection aborts native readonly IndexedDB list requests.
A separate fresh context checks that successful empty stores still show empty.

Default artifacts use task-extra-C6-acceptance-current-*; pass --label red to
preserve an original-source RED family without overwriting the older probe/raw.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
BASE = "http://127.0.0.1:5181"
HARNESS = BASE + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html"
INIT = """(() => {
  localStorage.setItem('yh-sync-disabled','1');
  window.__c6AcceptanceStage='seed';
  window.__c6AcceptanceFaults={snapshots:false,conflicts:false};
  window.__c6AcceptanceReads=[];
  function wrap(proto,method){
    const native=proto[method];if(!native)return;
    proto[method]=function(...args){
      const tx=this.transaction??this.objectStore?.transaction;
      const store=this.objectStore??this;
      const target=tx?.mode==='readonly' && (
        (tx.db.name==='yanhuo-erp-backup'&&store.name==='snapshots')||
        (tx.db.name==='yanhuo-erp'&&store.name==='conflicts'));
      const request=native.apply(this,args);
      if(target){
        const event={stage:window.__c6AcceptanceStage,db:tx.db.name,store:store.name,method,
          success:false,requestedAbort:false,actualAbort:false,requestError:null,resultCount:null};
        window.__c6AcceptanceReads.push(event);
        request.addEventListener('success',()=>{
          event.success=true;
          const result=request.result;
          event.resultCount=Array.isArray(result)?result.length:typeof result==='number'?result:null;
        });
        request.addEventListener('error',()=>{event.requestError=request.error?.name??null;},{once:true});
        // Count succeeds: it supplies the production 查看 entry for the list.
        if(method!=='count'&&window.__c6AcceptanceFaults[store.name]){
          event.requestedAbort=true;
          tx.addEventListener('abort',()=>{event.actualAbort=true;},{once:true});
          queueMicrotask(()=>{try{tx.abort();}catch(e){event.abortException=String(e);}});
        }
      }
      return request;
    };
  }
  for(const method of ['getAll','openCursor','count'])wrap(IDBObjectStore.prototype,method);
  for(const method of ['getAll','openCursor','count'])wrap(IDBIndex.prototype,method);
})();"""

MOUNT = """async ({seedRows,failReads}) => {
  const React=(await import('/node_modules/.vite/deps/react.js')).default;
  const Client=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
  const Dom=(await import('/node_modules/.vite/deps/react-dom.js')).default;
  const SettingsPage=(await import('__SETTINGS_MODULE__')).default;
  const {AppUpdateProvider}=await import('/src/ui/useAppUpdate.tsx');
  const {db}=await import('/src/db/db.ts');
  const {backupDb}=await import('/src/db/backup.ts');
  await db.open();await backupDb.open();
  if(seedRows){
    const product={id:'task-extra-c6-acceptance-product',name:'C6验收本地商品',category:'烟花',unitBase:'个',
      boxQty:0,priceList:1000,negotiable:false,archived:false,sortOrder:0,
      createdAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-02T00:00:00.000Z'};
    await db.products.put(product);
    await db.conflicts.add({at:'2026-12-08T09:01:00.000Z',kind:'product',recordId:product.id,
      local:JSON.stringify(product),remote:JSON.stringify({...product,name:'C6验收云端商品',priceList:1200})});
    await backupDb.snapshots.add({at:'2026-12-08T09:00:00.000Z',reason:'manual',schemaVersion:8,
      deviceId:'task-extra-c6-acceptance-device',file:{app:'yanhuo-erp',version:2,
        exportedAt:'2026-12-08T09:00:00.000Z',deviceId:'task-extra-c6-acceptance-device',
        data:{products:[],batches:[],orders:[],lines:[],adjustments:[],sessions:[],settings:[]}}});
  }
  await db.syncMeta.put({key:'state',generation:0,paused:false,reason:null,maintenance:false,fence:0,ownerId:null,expiresAt:0});
  const before={snapshots:await backupDb.snapshots.count(),conflicts:await db.conflicts.count(),
    syncDisabled:localStorage.getItem('yh-sync-disabled')};
  const sync={configured:false,online:true,syncing:false,pending:0,lastSyncAt:null,error:null,
    syncNow:async()=>{},remoteChanges:[],clearRemoteChanges:()=>{},initialSync:'done',pulledCount:0,deferredLines:0,hasMore:false};
  const onDone=(...args)=>{(window.__c6AcceptanceToasts||=[]).push(args.map(String));};
  function ActualSettingsFixture(){return React.createElement(AppUpdateProvider,null,
    React.createElement(SettingsPage,{settings:{},deviceId:'task-extra-c6-acceptance-device',sync,
      theme:'dark',onToggleTheme:()=>{},onDone}));}
  window.__c6AcceptanceFaults={snapshots:failReads,conflicts:failReads};
  window.__c6AcceptanceStage='mount';
  window.__c6AcceptanceRoot=Client.createRoot(document.getElementById('fixture'));
  Dom.flushSync(()=>window.__c6AcceptanceRoot.render(React.createElement(ActualSettingsFixture)));
  return before;
}"""


def source_hashes():
    root = Path(__file__).resolve().parents[3]
    return {str(p): hashlib.sha256((root / p).read_bytes()).hexdigest() for p in (
        Path("src/ui/pages/SettingsPage.tsx"), Path("src/db/backup.ts"), Path("src/db/sync.ts"))}

def use_settings_source(label):
    override = os.environ.get('C6_SETTINGS_BASELINE_FILE')
    if not override: return
    source = Path(override)
    if not source.is_file(): raise FileNotFoundError(f'C6_SETTINGS_BASELINE_FILE not found: {source}')
    target = HERE / f'task-extra-C6-baseline-live-{label}.tsx'
    # Keep the old component code unchanged except imports anchored at the Vite root.
    # Both runs use the same actual backing modules; only SettingsPage is replayed.
    text = source.read_text(encoding='utf-8-sig')
    text = text.replace("from '../../", "from '/src/").replace("from '../", "from '/src/ui/")
    with target.open('x', encoding='utf-8') as stream:
        stream.write(text)
    os.environ['C6_SETTINGS_IMPORT_PATH'] = '/.superpowers/sdd/2026-12-08-state-machine-followup/' + target.name


def record(checks, name, passed, actual):
    checks.append({"name": name, "passed": bool(passed), "actual": actual})


def settle(page):
    page.evaluate("() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))")


def error_state(container):
    text = container.inner_text()
    return {"text": text, "readFailure": bool(re.search(r"读取[^\n。]*失败", text)),
            "cannotConfirmEmpty": bool(re.search(r"(?:不能|无法)[^\n。]*(?:为空|空列表|是否为空)", text)),
            "emptyState": "还没有本地备份" in text or "没有冲突，已经全部处理完了" in text,
            "retryButtons": container.get_by_role("button", name=re.compile(r"重试|重新读取")).count()}


def open_fixture(browser, seed_rows, fail_reads):
    errors, blocked = [], []
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.on("pageerror", lambda err: errors.append(str(err)))

    def guard(route):
        u = urlsplit(route.request.url)
        if (u.scheme, u.hostname, u.port) == ("http", "127.0.0.1", 5181) and u.username is None and u.password is None:
            # No REST fixture is required for C6. Reject accidental application networking.
            if "/rest/v1/" in u.path:
                blocked.append(route.request.url)
                route.abort()
            else:
                route.continue_()
        else:
            blocked.append(route.request.url)
            route.abort()

    page.route("**/*", guard)
    page.add_init_script(INIT)
    page.goto(HARNESS, wait_until="domcontentloaded")
    page.wait_for_function("window.fixtureReady===true")
    # Production main.tsx loads GlassKit before app tokens/styles; use that same Sheet geometry.
    page.evaluate("""async () => {
      await new Promise((resolve,reject) => {
        const link=document.createElement('link');link.rel='stylesheet';
        link.href='/node_modules/@jungherz-de/glasskit/glasskit.min.css';
        link.onload=resolve;link.onerror=()=>reject(new Error('GlassKit CSS failed'));
        document.head.insertBefore(link,document.head.querySelector('link'));
      });
    }""")
    module_path = os.environ.get('C6_SETTINGS_IMPORT_PATH','/src/ui/pages/SettingsPage.tsx')
    seeded = page.evaluate(MOUNT.replace('__SETTINGS_MODULE__',module_path), {"seedRows": seed_rows, "failReads": fail_reads})
    return context, page, seeded, errors, blocked


def run():
    checks = []
    result = {"case": "C6 native failure/disclosure/retry acceptance", "checks": checks,
              "resolvedSettingsModule": os.environ.get('C6_SETTINGS_IMPORT_PATH','/src/ui/pages/SettingsPage.tsx'),
              "baselineFileSha256": hashlib.sha256(Path(os.environ['C6_SETTINGS_BASELINE_FILE']).read_bytes()).hexdigest() if os.environ.get('C6_SETTINGS_BASELINE_FILE') else None,
              "sourceHashesBefore": source_hashes(), "expectedPolicy": "failed list reads are unavailable, never empty; retry reads original stored rows"}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        try:
            context, page, seeded, errors, blocked = open_fixture(browser, True, True)
            try:
                result["seeded"] = seeded
                page.wait_for_function("window.__c6AcceptanceReads.some(e=>e.store==='snapshots'&&e.actualAbort)", timeout=10000)
                settle(page)
                snapshots = page.locator(".glass-card").filter(has=page.get_by_role("heading", name="本地备份", exact=True))
                snap_state = error_state(snapshots)
                result["snapshotFailureState"] = snap_state
                record(checks, "snapshot failed read shows explicit unavailable state", snap_state["readFailure"] and snap_state["cannotConfirmEmpty"], snap_state)
                record(checks, "snapshot failed read never shows empty state", not snap_state["emptyState"], snap_state["emptyState"])
                record(checks, "snapshot failed read offers retry", snap_state["retryButtons"] == 1, snap_state["retryButtons"])
                if snap_state["retryButtons"] == 1:
                    page.evaluate("() => {window.__c6AcceptanceFaults.snapshots=false;window.__c6AcceptanceStage='retry-snapshots';}")
                    snapshots.get_by_role("button", name=re.compile(r"重试|重新读取")).click()
                    try:
                        snapshots.get_by_role("button", name="恢复", exact=True).wait_for(state="visible", timeout=5000)
                    except Exception as exc:
                        result["snapshotRetryWait"] = str(exc)
                    settle(page)
                    snap_retry = error_state(snapshots)
                    native = page.evaluate("() => window.__c6AcceptanceReads.filter(e=>e.stage==='retry-snapshots'&&e.store==='snapshots')")
                    row_visible = snapshots.get_by_role("button", name="恢复", exact=True).count() == 1
                    record(checks, "snapshot retry runs native loader and shows original one row", row_visible and any(e["success"] and e["resultCount"] == 1 for e in native), {"visibleOneRow": row_visible, "nativeReads": native})
                    record(checks, "snapshot retry clears unavailable message", not snap_retry["readFailure"] and not snap_retry["emptyState"], snap_retry)
                else:
                    record(checks, "snapshot retry runs native loader and shows original one row", False, "not executed: current UI has no retry control")

                page.get_by_role("button", name="查看", exact=True).wait_for(state="visible", timeout=10000)
                page.evaluate("() => {window.__c6AcceptanceStage='open-conflicts';}")
                page.get_by_role("button", name="查看", exact=True).click()
                page.wait_for_function("window.__c6AcceptanceReads.some(e=>e.store==='conflicts'&&e.actualAbort)", timeout=10000)
                settle(page)
                dialog = page.get_by_role("dialog", name="同步冲突", exact=True)
                conflict_state = error_state(dialog)
                result["conflictFailureState"] = conflict_state
                record(checks, "conflict failed read shows explicit unavailable state", conflict_state["readFailure"] and conflict_state["cannotConfirmEmpty"], conflict_state)
                record(checks, "conflict failed read never shows empty state", not conflict_state["emptyState"], conflict_state["emptyState"])
                record(checks, "conflict failed read offers retry", conflict_state["retryButtons"] == 1, conflict_state["retryButtons"])
                if conflict_state["retryButtons"] == 1:
                    page.evaluate("() => {window.__c6AcceptanceFaults.conflicts=false;window.__c6AcceptanceStage='retry-conflicts';}")
                    dialog.get_by_role("button", name=re.compile(r"重试|重新读取")).click()
                    try:
                        dialog.get_by_text("商品 C6验收本地商品", exact=True).wait_for(state="visible", timeout=5000)
                    except Exception as exc:
                        result["conflictRetryWait"] = str(exc)
                    settle(page)
                    native = page.evaluate("() => window.__c6AcceptanceReads.filter(e=>e.stage==='retry-conflicts'&&e.store==='conflicts')")
                    row_visible = dialog.get_by_text("商品 C6验收本地商品", exact=True).count() == 1
                    record(checks, "conflict retry runs native loader and shows original one row", row_visible and any(e["success"] and e["resultCount"] == 1 for e in native), {"visibleOneRow": row_visible, "nativeReads": native})
                    state_after_retry = error_state(dialog)
                    record(checks, "conflict retry clears unavailable message", not state_after_retry["readFailure"] and not state_after_retry["emptyState"], state_after_retry)
                else:
                    record(checks, "conflict retry runs native loader and shows original one row", False, "not executed: current UI has no retry control")
                retained = page.evaluate("""async () => {
                  window.__c6AcceptanceFaults={snapshots:false,conflicts:false};
                  const {db}=await import('/src/db/db.ts');const {backupDb}=await import('/src/db/backup.ts');
                  return {snapshots:await backupDb.snapshots.count(),conflicts:await db.conflicts.count(),
                    syncDisabled:localStorage.getItem('yh-sync-disabled'),nativeReads:window.__c6AcceptanceReads};
                }""")
                result["retainedRows"] = retained
                record(checks, "read failures and retry never delete persisted original rows", retained["snapshots"] == 1 and retained["conflicts"] == 1, retained)
                record(checks, "native abort fixture actually hit both real list reads", all(any(e["store"] == store and e["actualAbort"] and e["requestError"] == "AbortError" for e in retained["nativeReads"]) for store in ("snapshots", "conflicts")), retained["nativeReads"])
                result["failureContextPageErrors"], result["failureContextBlockedRequests"] = errors, blocked
            finally:
                context.close()

            context, page, seeded, errors, blocked = open_fixture(browser, False, False)
            try:
                page.wait_for_function("window.__c6AcceptanceReads.some(e=>e.store==='snapshots'&&e.success&&e.resultCount===0)&&window.__c6AcceptanceReads.some(e=>e.store==='conflicts'&&e.method==='count'&&e.success&&e.resultCount===0)", timeout=10000)
                settle(page)
                snapshots = page.locator(".glass-card").filter(has=page.get_by_role("heading", name="本地备份", exact=True))
                conflicts = page.locator(".glass-card").filter(has=page.get_by_role("heading", name="同步冲突", exact=True))
                empty_state = {"seeded": seeded, "snapshotText": snapshots.inner_text(), "conflictText": conflicts.inner_text(),
                               "nativeReads": page.evaluate("() => window.__c6AcceptanceReads")}
                result["successfulEmptyContext"] = empty_state
                record(checks, "successful empty snapshot list keeps empty message", "还没有本地备份" in empty_state["snapshotText"] and "读取失败" not in empty_state["snapshotText"], empty_state["snapshotText"])
                record(checks, "successful empty conflict store keeps empty message", "没有冲突" in empty_state["conflictText"] and "读取失败" not in empty_state["conflictText"], empty_state["conflictText"])
                result["emptyContextPageErrors"], result["emptyContextBlockedRequests"] = errors, blocked
            finally:
                context.close()
        finally:
            browser.close()
    result["sourceHashesAfter"] = source_hashes()
    result["failedChecks"] = [c["name"] for c in checks if not c["passed"]]
    result["passedChecks"] = sum(c["passed"] for c in checks)
    result["totalChecks"] = len(checks)
    result["passed"] = not result["failedChecks"]
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--label", default="current", help="artifact family label, e.g. red or green")
    options = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9-]+", options.label):
        parser.error("label must contain lower-case letters, digits, hyphens only")
    use_settings_source(options.label)
    path = Path(__file__).with_name(f"task-extra-C6-acceptance-{options.label}-raw.json")
    try:
        result = run()
    except Exception as exc:
        result = {"passed": False, "harnessError": str(exc), "errorType": type(exc).__name__}
        path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
        raise
    path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"passed": result["passed"], "passedChecks": result["passedChecks"], "totalChecks": result["totalChecks"],
                      "failedChecks": result["failedChecks"], "raw": str(path)}, ensure_ascii=False, indent=2), flush=True)
    if not result["passed"]:
        raise AssertionError("C6 acceptance RED: " + "; ".join(result["failedChecks"]))
