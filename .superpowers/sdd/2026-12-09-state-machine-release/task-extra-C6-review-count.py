"""C6 review count-gate RED: native conflict-count pending/error can look empty.

Repro steps (from the worktree):
  C:\\Users\\Admin\\AppData\\Local\\Programs\\Python\\Python310\\python.exe \\
    .superpowers/sdd/2026-12-08-state-machine-followup/task-extra-C6-review-count.py

Case 1 seeds one real conflict, starts a native readwrite IndexedDB transaction
on conflicts and keeps it alive with actual get requests. The SettingsPage then
issues its real readonly conflicts.count() request, which remains pending behind
that lock. The probe records the summary before aborting that actual count
transaction and records the UI after the native AbortError. No application loader
is stubbed. Case 2 lets the real native count succeed, aborts only the later
native conflicts.getAll() request, and confirms the existing list-abort affordance
still opens and reports its list-read failure.

Artifacts are intentionally isolated as task-extra-C6-review-count-*; this probe
never writes production source/tests and does not overwrite C6 acceptance RED/GREEN.
"""
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = os.environ.get('C6_REVIEW_BASE', 'http://127.0.0.1:5181')
BASE_PARTS = urlsplit(BASE)
ALLOWED_ORIGIN = (BASE_PARTS.scheme, BASE_PARTS.hostname, BASE_PARTS.port)
HARNESS = BASE + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html"
INIT = r"""(() => {
  localStorage.setItem('yh-sync-disabled','1');
  window.__c6ReviewStage='seed';
  window.__c6ReviewFaults={conflictList:false};
  window.__c6ReviewReads=[];
  window.__c6ReviewGate={countTx:null,lockHold:true,lockDone:false,abortError:null};
  function wrap(proto,method){
    const native=proto[method];if(!native)return;
    proto[method]=function(...args){
      const tx=this.transaction??this.objectStore?.transaction;
      const store=this.objectStore??this;
      const target=tx?.db?.name==='yanhuo-erp'&&store?.name==='conflicts'&&tx.mode==='readonly';
      const request=native.apply(this,args);
      if(target&&(method==='count'||method==='getAll'||method==='openCursor')){
        const event={stage:window.__c6ReviewStage,db:tx.db.name,store:store.name,method,
          success:false,requestError:null,actualAbort:false,resultCount:null,transactionComplete:false};
        window.__c6ReviewReads.push(event);
        request.addEventListener('success',()=>{
          event.success=true;
          const result=request.result;
          event.resultCount=Array.isArray(result)?result.length:typeof result==='number'?result:null;
        });
        request.addEventListener('error',()=>{event.requestError=request.error?.name??null;},{once:true});
        tx.addEventListener('abort',()=>{event.actualAbort=true;},{once:true});
        tx.addEventListener('complete',()=>{event.transactionComplete=true;},{once:true});
        if(method==='count')window.__c6ReviewGate.countTx=tx;
        if(method!=='count'&&window.__c6ReviewFaults.conflictList){
          event.abortRequested=true;
          queueMicrotask(()=>{try{tx.abort();}catch(e){event.abortException=String(e);}});
        }
      }
      return request;
    };
  }
  for(const method of ['count','getAll','openCursor'])wrap(IDBObjectStore.prototype,method);
  for(const method of ['count','getAll','openCursor'])wrap(IDBIndex.prototype,method);
})();"""
MOUNT = r"""async ({failList}) => {
  const React=(await import('/node_modules/.vite/deps/react.js')).default;
  const Client=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
  const Dom=(await import('/node_modules/.vite/deps/react-dom.js')).default;
  const SettingsPage=(await import('/src/ui/pages/SettingsPage.tsx')).default;
  const {AppUpdateProvider}=await import('/src/ui/useAppUpdate.tsx');
  const {db}=await import('/src/db/db.ts');
  const {backupDb}=await import('/src/db/backup.ts');
  await db.open();await backupDb.open();
  const product={id:'task-extra-c6-review-count-product',name:'C6计数门禁本地商品',category:'烟花',unitBase:'个',
    boxQty:0,priceList:1000,negotiable:false,archived:false,sortOrder:0,
    createdAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-02T00:00:00.000Z'};
  await db.products.put(product);
  await db.conflicts.add({at:'2026-12-08T10:01:00.000Z',kind:'product',recordId:product.id,
    local:JSON.stringify(product),remote:JSON.stringify({...product,name:'C6计数门禁云端商品',priceList:1200})});
  await db.syncMeta.put({key:'state',generation:0,paused:false,reason:null,maintenance:false,fence:0,ownerId:null,expiresAt:0});
  const before={conflicts:await db.conflicts.count(),syncDisabled:localStorage.getItem('yh-sync-disabled')};
  const sync={configured:false,online:true,syncing:false,pending:0,lastSyncAt:null,error:null,
    syncNow:async()=>{},remoteChanges:[],clearRemoteChanges:()=>{},initialSync:'done',pulledCount:0,deferredLines:0,hasMore:false};
  const onDone=(...args)=>{(window.__c6ReviewToasts||=[]).push(args.map(String));};
  if(!failList){
    // Open a second native connection and hold a readwrite transaction on the
    // conflicts store. Its repeated real get() requests keep the transaction
    // active; the app's subsequent readonly count remains queued behind it.
    const lockDb=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('yanhuo-erp');
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const lockTx=lockDb.transaction(['conflicts'],'readwrite');
    const lockStore=lockTx.objectStore('conflicts');
    const gate=window.__c6ReviewGate;gate.lockTx=lockTx;gate.lockDb=lockDb;
    lockTx.addEventListener('complete',()=>{gate.lockDone=true;},{once:true});
    lockTx.addEventListener('abort',()=>{gate.lockDone=true;gate.lockError=lockTx.error?.name??null;},{once:true});
    await new Promise((resolve,reject)=>{
      const first=lockStore.get(-999999);
      first.onsuccess=()=>{
        const pump=()=>{
          if(!gate.lockHold)return;
          const next=lockStore.get(-999999);
          next.onsuccess=pump;
          next.onerror=()=>{gate.lockPumpError=next.error?.name??null;};
        };
        pump();resolve();
      };
      first.onerror=()=>reject(first.error);
    });
    gate.lockAcquired=true;
    gate.abortPendingCount=()=>{
      const tx=gate.countTx;
      if(!tx)return {called:false,reason:'no native readonly count transaction captured'};
      try{tx.abort();return {called:true};}
      catch(error){gate.abortError=String(error);return {called:false,error:String(error)};}
    };
    gate.releaseLock=()=>{gate.lockHold=false;return true;};
    gate.waitLockDone=()=>new Promise(resolve=>{
      if(gate.lockDone)return resolve({done:true,error:gate.lockError??null});
      lockTx.addEventListener('complete',()=>resolve({done:true,error:null}),{once:true});
      lockTx.addEventListener('abort',()=>resolve({done:true,error:lockTx.error?.name??null}),{once:true});
    });
  }else{
    window.__c6ReviewFaults.conflictList=true;
  }
  window.__c6ReviewStage=failList?'list-abort-mount':'count-pending';
  function ActualSettingsFixture(){return React.createElement(AppUpdateProvider,null,
    React.createElement(SettingsPage,{settings:{},deviceId:'task-extra-c6-review-count-device',sync,
      theme:'dark',onToggleTheme:()=>{},onDone}));}
  window.__c6ReviewRoot=Client.createRoot(document.getElementById('fixture'));
  Dom.flushSync(()=>window.__c6ReviewRoot.render(React.createElement(ActualSettingsFixture)));
  return before;
}"""


def source_hash():
    root = Path(__file__).resolve().parents[3]
    path = root / "src/ui/pages/SettingsPage.tsx"
    return hashlib.sha256(path.read_bytes()).hexdigest()


def record(checks, name, passed, actual):
    checks.append({"name": name, "passed": bool(passed), "actual": actual})


def settle(page):
    page.evaluate("() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))")


def summary_state(page):
    card = page.locator(".glass-card").filter(has=page.get_by_role("heading", name="同步冲突", exact=True))
    text = card.inner_text()
    action_names = [name for name in ("查看", "重新读取", "重试") if card.get_by_role("button", name=re.compile(name)).count()]
    return {"text": text, "claimsNoConflicts": "没有冲突" in text,
            "hasAvailableAction": bool(action_names), "availableActions": action_names}


def open_fixture(browser, fail_list):
    errors, blocked = [], []
    context = browser.new_context(service_workers="block")
    page = context.new_page()
    page.on("pageerror", lambda err: errors.append(str(err)))

    def guard(route):
        u = urlsplit(route.request.url)
        if (u.scheme, u.hostname, u.port) == ALLOWED_ORIGIN and u.username is None and u.password is None:
            if "/rest/v1/" in u.path:
                blocked.append(route.request.url);route.abort()
            else:route.continue_()
        else:
            blocked.append(route.request.url);route.abort()

    page.route("**/*", guard)
    page.add_init_script(INIT)
    page.goto(HARNESS, wait_until="domcontentloaded")
    page.wait_for_function("window.fixtureReady===true")
    page.evaluate("""async () => new Promise((resolve,reject) => {
      const link=document.createElement('link');link.rel='stylesheet';
      link.href='/node_modules/@jungherz-de/glasskit/glasskit.min.css';
      link.onload=resolve;link.onerror=()=>reject(new Error('GlassKit CSS failed'));
      document.head.insertBefore(link,document.head.querySelector('link'));
    })""")
    module_path = os.environ.get('C6_REVIEW_SETTINGS_PATH', '/src/ui/pages/SettingsPage.tsx')
    seeded = page.evaluate(MOUNT.replace('/src/ui/pages/SettingsPage.tsx', module_path), {"failList": fail_list})
    return context, page, seeded, errors, blocked


def run():
    checks=[]
    result={"case":"C6 conflict-count pending/error gate review", "checks":checks,
            "resolvedSettingsModule":os.environ.get('C6_REVIEW_SETTINGS_PATH','/src/ui/pages/SettingsPage.tsx'),
            "sourceHashBefore":source_hash(),
            "expectedPolicy":"pending/failed conflict count must not claim no conflicts and must offer retry or viewing conflicts",
            "fixture":"actual SettingsPage, real Dexie loaders, native IndexedDB only; no loader stubs"}
    with sync_playwright() as p:
        browser=p.chromium.launch(headless=True)
        try:
            context,page,seeded,errors,blocked=open_fixture(browser,False)
            try:
                result["countCaseSeeded"]=seeded
                page.wait_for_function("window.__c6ReviewReads.some(e=>e.method==='count'&&e.store==='conflicts')",timeout=10000)
                settle(page)
                card=page.locator(".glass-card").filter(has=page.get_by_role("heading",name="同步冲突",exact=True))
                pending=page.evaluate("""() => {
                  const e=[...window.__c6ReviewReads].reverse().find(x=>x.method==='count'&&x.store==='conflicts');
                  return {event:{stage:e.stage,success:e.success,requestError:e.requestError,actualAbort:e.actualAbort},
                    lockAcquired:window.__c6ReviewGate.lockAcquired,lockDone:window.__c6ReviewGate.lockDone};
                }""")
                pending["ui"]=summary_state(page)
                result["nativeCountPending"]=pending
                record(checks,"real conflicts.count remains pending behind native readwrite lock",
                       pending["lockAcquired"] and not pending["lockDone"] and not pending["event"]["success"] and pending["event"]["requestError"] is None,pending)
                record(checks,"pending count does not present successful empty summary",
                       not pending["ui"]["claimsNoConflicts"],pending["ui"])
                record(checks,"pending count clearly remains loading, not empty",
                       "正在读取冲突数量" in pending["ui"]["text"] and not pending["ui"]["claimsNoConflicts"],pending["ui"])
                if os.environ.get('C6_EXPECT_PENDING_ACTION') == '1':
                    record(checks,"optional proposed rule: pending count has an action",
                           pending["ui"]["hasAvailableAction"],pending["ui"])
                abort_result=page.evaluate("() => window.__c6ReviewGate.abortPendingCount()")
                result["abortCall"]=abort_result
                page.evaluate("() => window.__c6ReviewGate.releaseLock()")
                lock_done=page.evaluate("() => window.__c6ReviewGate.waitLockDone()")
                result["lockRelease"]=lock_done
                page.wait_for_function("window.__c6ReviewReads.some(e=>e.method==='count'&&e.store==='conflicts'&&e.actualAbort&&e.requestError==='AbortError')",timeout=10000)
                settle(page)
                failed={"ui":summary_state(page),"native":page.evaluate("""() => {
                  const e=[...window.__c6ReviewReads].reverse().find(x=>x.method==='count'&&x.store==='conflicts');
                  return {success:e.success,requestError:e.requestError,actualAbort:e.actualAbort,
                    transactionComplete:e.transactionComplete,abortRequested:undefined};
                }"""),"abortCall":abort_result}
                result["nativeCountFailure"]=failed
                record(checks,"count request really aborts with native AbortError",abort_result.get("called") and failed["native"]["actualAbort"] and failed["native"]["requestError"]=="AbortError",failed)
                record(checks,"failed count does not present successful empty summary",
                       not failed["ui"]["claimsNoConflicts"],failed["ui"])
                record(checks,"failed count leaves a view or retry action available",
                       failed["ui"]["hasAvailableAction"],failed["ui"])
                retained=page.evaluate("""async () => {
                  const {db}=await import('/src/db/db.ts');
                  return {conflicts:await db.conflicts.count(),syncDisabled:localStorage.getItem('yh-sync-disabled'),reads:window.__c6ReviewReads};
                }""")
                result["countCaseRetained"]=retained
                record(checks,"failed count did not delete the stored conflict",retained["conflicts"]==1,retained)
                if failed["ui"]["hasAvailableAction"]:
                    page.evaluate("() => {window.__c6ReviewStage='retry-count';}")
                    card.get_by_role("button",name=re.compile(r"重新读取|重试")).click()
                    page.wait_for_function("window.__c6ReviewReads.some(e=>e.stage==='retry-count'&&e.method==='count'&&e.success&&e.resultCount===1)",timeout=5000)
                    page.get_by_role("button",name="查看",exact=True).wait_for(state="visible",timeout=5000)
                    retried=summary_state(page)
                    result["nativeCountRetry"]={"ui":retried,"native":page.evaluate("window.__c6ReviewReads.filter(e=>e.stage==='retry-count'&&e.method==='count')")}
                    record(checks,"count retry calls real native count and shows one stored conflict", "待核对 1 条" in retried["text"] and not retried["claimsNoConflicts"],result["nativeCountRetry"])
                else:
                    record(checks,"count retry calls real native count and shows one stored conflict",False,"not executed: retry unavailable")
                result["countCasePageErrors"]=errors
                result["countCaseBlockedRequests"]=blocked
            finally:
                context.close()

            context,page,seeded,errors,blocked=open_fixture(browser,True)
            try:
                result["listAbortSeeded"]=seeded
                page.wait_for_function("window.__c6ReviewReads.some(e=>e.method==='count'&&e.store==='conflicts'&&e.success&&e.resultCount===1)",timeout=10000)
                count=page.evaluate("""() => [...window.__c6ReviewReads].filter(e=>e.method==='count'&&e.store==='conflicts')""")
                result["listAbortNativeCount"]=count
                record(checks,"existing list-abort fixture permits real successful conflict count",any(e["success"] and e["resultCount"]==1 for e in count),count)
                page.get_by_role("button",name="查看",exact=True).click()
                page.wait_for_function("window.__c6ReviewReads.some(e=>e.method==='getAll'&&e.store==='conflicts'&&e.actualAbort)",timeout=10000)
                dialog=page.get_by_role("dialog",name="同步冲突",exact=True)
                text=dialog.inner_text()
                result["listAbortState"]={"text":text,"actualReads":page.evaluate("() => window.__c6ReviewReads")}
                record(checks,"allowed count still reaches existing native list-abort UI", "读取失败，不能确认为空" in text and "没有冲突，已经全部处理完了" not in text,result["listAbortState"])
                result["listAbortPageErrors"]=errors
                result["listAbortBlockedRequests"]=blocked
            finally:
                context.close()
        finally:
            browser.close()
    result["sourceHashAfter"]=source_hash()
    result["failedChecks"]=[c["name"] for c in checks if not c["passed"]]
    result["passedChecks"]=sum(c["passed"] for c in checks)
    result["totalChecks"]=len(checks)
    result["passed"]=not result["failedChecks"]
    return result


if __name__=="__main__":
    label = os.environ.get('C6_REVIEW_LABEL', 'green')
    if not re.fullmatch(r'[a-z0-9-]+', label): raise SystemExit('invalid C6_REVIEW_LABEL')
    out=Path(__file__).with_name(f"task-extra-C6-review-count-{label}-raw.json")
    try:
        result=run()
    except Exception as exc:
        result={"passed":False,"harnessError":str(exc),"errorType":type(exc).__name__}
        out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
        print(json.dumps(result,ensure_ascii=False,indent=2),flush=True)
        raise
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps({"passed":result["passed"],"passedChecks":result["passedChecks"],"totalChecks":result["totalChecks"],
      "failedChecks":result["failedChecks"],"raw":str(out)},ensure_ascii=False,indent=2),flush=True)
    if not result["passed"]:
        raise AssertionError("C6 review count RED: "+"; ".join(result["failedChecks"]))

