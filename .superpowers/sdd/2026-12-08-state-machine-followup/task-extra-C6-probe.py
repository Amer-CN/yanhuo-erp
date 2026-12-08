"""Real SettingsPage on native Chromium IDB, with readonly transactions aborted.

The hook is installed before Dexie is imported, so its native-method cache uses
this wrapper. Stored rows are seeded while the hook is disabled, then the real
list read fails with AbortError. Only 127.0.0.1:5181 is routed; sync stays disabled.
"""
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5181"
INIT = """(() => {
  localStorage.setItem('yh-sync-disabled','1');
  window.__taskExtraC6FailuresEnabled = false;
  window.__taskExtraC6ReadEvents = [];
  window.__taskExtraC6NativePatches = [];
  function patchRequest(proto, method) {
    const original = proto[method];
    if (!original) return;
    window.__taskExtraC6NativePatches.push({proto,method,original});
    proto[method] = function(...args) {
      const tx = this.transaction ?? this.objectStore?.transaction;
      const store = this.objectStore ?? this;
      const target = tx?.mode === 'readonly' && (
        (tx.db.name === 'yanhuo-erp-backup' && store.name === 'snapshots') ||
        (tx.db.name === 'yanhuo-erp' && store.name === 'conflicts')
      );
      const request = original.apply(this,args);
      if (window.__taskExtraC6FailuresEnabled && target) {
        const event = {db:tx.db.name,store:store.name,method,mode:tx.mode,
          requestedAbort:true,actualAbortEvent:false,requestError:null};
        window.__taskExtraC6ReadEvents.push(event);
        tx.addEventListener('abort', () => {event.actualAbortEvent=true;}, {once:true});
        request.addEventListener('error', () => {event.requestError=request.error?.name ?? null;}, {once:true});
        queueMicrotask(() => {try {tx.abort();} catch(e) {event.abortException=String(e);}});
      }
      return request;
    };
  }
  // A successful conflict count makes the production 查看 button visible. Native
  // getAll/openCursor list reads alone are aborted, without faking their results.
  for (const method of ['getAll','openCursor']) patchRequest(IDBObjectStore.prototype,method);
  for (const method of ['getAll','openCursor']) patchRequest(IDBIndex.prototype,method);
})();"""


def run():
    console_errors, page_errors, blocked = [], [], []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(service_workers="block")
        try:
            page = context.new_page()
            page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            def guard(route):
                u = urlsplit(route.request.url)
                if (u.scheme, u.hostname, u.port) == ("http", "127.0.0.1", 5181) and u.username is None and u.password is None:
                    route.continue_()
                else:
                    blocked.append(route.request.url)
                    route.abort()

            page.route("**/*", guard)
            page.add_init_script(INIT)
            page.goto(BASE + "/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html", wait_until="domcontentloaded")
            page.wait_for_function("window.fixtureReady === true")
            seeded = page.evaluate("""async () => {
              const React = (await import('/node_modules/.vite/deps/react.js')).default;
              const Client = (await import('/node_modules/.vite/deps/react-dom_client.js')).default;
              const Dom = (await import('/node_modules/.vite/deps/react-dom.js')).default;
              const SettingsPage = (await import('/src/ui/pages/SettingsPage.tsx')).default;
              const {AppUpdateProvider} = await import('/src/ui/useAppUpdate.tsx');
              const {db} = await import('/src/db/db.ts');
              const {backupDb} = await import('/src/db/backup.ts');
              await db.open(); await backupDb.open();
              const snap = {
                at:'2026-12-08T09:00:00.000Z',reason:'manual',schemaVersion:8,deviceId:'task-extra-c6-device',
                file:{app:'yanhuo-erp',version:2,exportedAt:'2026-12-08T09:00:00.000Z',deviceId:'task-extra-c6-device',
                  data:{products:[],batches:[],orders:[],lines:[],adjustments:[],sessions:[],settings:[]}}
              };
              const snapshotId = await backupDb.snapshots.add(snap);
              const conflictId = await db.conflicts.add({
                at:'2026-12-08T09:01:00.000Z',kind:'product',recordId:'task-extra-c6-product',
                local:JSON.stringify({id:'task-extra-c6-product',name:'本地商品',priceList:1000}),
                remote:JSON.stringify({id:'task-extra-c6-product',name:'云端商品',priceList:1200})
              });
              const seeded = {snapshotRowsStored:await backupDb.snapshots.count(),
                conflictRowsStored:await db.conflicts.count(),snapshotId,conflictId,
                syncDisabled:localStorage.getItem('yh-sync-disabled')};
              await db.syncMeta.put({key:'state',generation:0,paused:false,reason:null,maintenance:false,fence:0,ownerId:null,expiresAt:0});
              const sync = {configured:false,online:true,syncing:false,pending:0,lastSyncAt:null,error:null,
                syncNow:async()=>{},remoteChanges:[],clearRemoteChanges:()=>{},initialSync:'done',pulledCount:0,deferredLines:0,hasMore:false};
              const onDone = (...args) => { (window.__taskExtraC6Toasts ||= []).push(args.map(String)); };
              function Fixture() {
                return React.createElement(AppUpdateProvider,null,
                  React.createElement(SettingsPage,{settings:{},deviceId:'task-extra-c6-device',sync,
                    theme:'dark',onToggleTheme:()=>{},onDone}));
              }
              window.__taskExtraC6FailuresEnabled=true;
              window.__taskExtraC6Root=Client.createRoot(document.getElementById('fixture'));
              Dom.flushSync(() => window.__taskExtraC6Root.render(React.createElement(Fixture)));
              return seeded;
            }""")
            page.wait_for_function("window.__taskExtraC6ReadEvents.some(e=>e.store==='snapshots' && e.actualAbortEvent)", timeout=10000)
            page.get_by_text("还没有本地备份。", exact=True).wait_for(state="visible", timeout=10000)
            page.get_by_text("待核对 1 条。两台设备改过同一条记录时会出现；本地记录已保留，没有自动覆盖。", exact=True).wait_for(state="visible", timeout=10000)
            page.get_by_role("button", name="查看", exact=True).click()
            page.get_by_text("没有冲突，已经全部处理完了。", exact=True).wait_for(state="visible", timeout=10000)
            visible = {
                "snapshotEmptyText": page.get_by_text("还没有本地备份。", exact=True).is_visible(),
                "conflictCountStillShowsOne": page.get_by_text("待核对 1 条。两台设备改过同一条记录时会出现；本地记录已保留，没有自动覆盖。", exact=True).is_visible(),
                "conflictEmptyText": page.get_by_text("没有冲突，已经全部处理完了。", exact=True).is_visible(),
                "storageErrorVisible": page.locator("[role=alert]").count() > 0,
                "bodyText": page.locator("body").inner_text()[-2200:]
            }
            after = page.evaluate("""async () => {
              window.__taskExtraC6FailuresEnabled=false;
              const {db}=await import('/src/db/db.ts');
              const {backupDb}=await import('/src/db/backup.ts');
              const {listSnapshots}=await import('/src/db/backup.ts');
              const {loadConflicts}=await import('/src/db/sync.ts');
              return {readFailureEvents:window.__taskExtraC6ReadEvents,
                snapshotRowsStillStored:await backupDb.snapshots.count(),
                conflictRowsStillStored:await db.conflicts.count(),
                actualListSnapshotsAfterFaultRemoved:(await listSnapshots()).map(row=>({id:row.id,reason:row.reason})),
                actualLoadConflictsAfterFaultRemoved:await loadConflicts(),
                toastCalls:window.__taskExtraC6Toasts ?? [],syncDisabled:localStorage.getItem('yh-sync-disabled')};
            }""")
            assert seeded["snapshotRowsStored"] == 1 and seeded["conflictRowsStored"] == 1, seeded
            assert after["snapshotRowsStillStored"] == 1 and after["conflictRowsStillStored"] == 1, after
            assert any(e["store"] == "snapshots" and e["actualAbortEvent"] for e in after["readFailureEvents"]), after
            assert any(e["store"] == "conflicts" and e["actualAbortEvent"] for e in after["readFailureEvents"]), after
            result = {
                "probe":"task-extra-C6", "browser":"Chromium non-persistent context", "allowedOrigin":BASE,
                "actualComponent":"SettingsPage default + AppUpdateProvider; real SnapshotSection/SyncPanel/Sheet",
                "nativeFailure":"actual readonly IndexedDB transactions aborted on native list requests; live conflict count allowed",
                "seededBeforeFailure":seeded,"visibleStateWhileFailed":visible,"afterFailure":after,
                "blockedExternalRequests":blocked,"browserConsoleErrors":console_errors[:20],"pageErrors":page_errors[:20]
            }
            page.evaluate("""async () => {
              window.__taskExtraC6Root.unmount();
              const {db}=await import('/src/db/db.ts');db.close();
              const {backupDb}=await import('/src/db/backup.ts');backupDb.close();
            }""")
            return result
        finally:
            context.close()
            browser.close()

if __name__ == "__main__":
    result=run()
    out=Path(__file__).with_name("task-extra-C6-probe-raw.json")
    out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print(json.dumps(result,ensure_ascii=False,indent=2))
    if "--require-distinguish-empty" in sys.argv:
        visible = result["visibleStateWhileFailed"]
        if visible["snapshotEmptyText"] or visible["conflictEmptyText"]:
            raise AssertionError(
                "C6 conditional-policy RED: a native list-read failure was rendered with successful-empty-state copy"
            )
