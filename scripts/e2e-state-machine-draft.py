"""Isolated local-only UI evidence for draft/session submit flows."""
from __future__ import annotations

import argparse
import sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ALLOWED_ORIGINS = {("http", "127.0.0.1", 5173), ("http", "localhost", 5173)}


def parsed_origin(url: str) -> tuple[str, str, int]:
    parts = urlsplit(url)
    if parts.username is not None or parts.password is not None:
        raise ValueError("credentials are forbidden")
    if parts.scheme not in {"http", "https"} or not parts.hostname:
        raise ValueError("an absolute HTTP(S) URL is required")
    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError as exc:
        raise ValueError("invalid port") from exc
    host = parts.hostname.lower()
    return parts.scheme.lower(), host, port


def validate_base(url: str) -> str:
    origin = parsed_origin(url)
    if origin not in ALLOWED_ORIGINS:
        raise ValueError(f"base must use an exact approved loopback origin, got {origin}")
    parts = urlsplit(url)
    if parts.path not in {"", "/"} or parts.query or parts.fragment:
        raise ValueError("base path, query, and fragment are not allowed")
    return url


IDB_HELPERS = r"""
const closeOnce = db => { if (db && db.readyState !== 'closed') db.close(); };
const withDB = (work) => new Promise((resolve,reject) => {
  const req=indexedDB.open('yanhuo-erp'); let db=null, settled=false;
  const finish=(err,value)=>{ if(settled)return; settled=true; closeOnce(db); err?reject(err):resolve(value); };
  req.onerror=()=>finish(req.error || new Error('IDB open failed'));
  req.onblocked=()=>finish(new Error('IDB open blocked'));
  req.onsuccess=()=>{
    db=req.result;
    if(settled){closeOnce(db);return;}
    db.onversionchange=()=>closeOnce(db);
    let tx;
    try { tx=work(db); } catch(e) { finish(e); return; }
    tx.oncomplete=()=>finish(null,tx.__result);
    tx.onerror=()=>finish(tx.error || new Error('IDB transaction failed'));
    tx.onabort=()=>finish(tx.error || new Error('IDB transaction aborted'));
  };
});
const readDevice=()=>withDB(db=>{
  const tx=db.transaction('settings','readonly');
  const r=tx.objectStore('settings').get('deviceId');
  r.onsuccess=()=>{tx.__result={deviceId:r.result?.value ?? null,version:db.version};};
  r.onerror=()=>{try{tx.abort()}catch{}};
  return tx;
});
const writeSessions=(rows)=>withDB(db=>{
  const tx=db.transaction('sessions','readwrite'), store=tx.objectStore('sessions');
  for (const row of rows) store.put(row);
  return tx;
});
const readSessions=()=>withDB(db=>{
  const tx=db.transaction('sessions','readonly'), r=tx.objectStore('sessions').getAll();
  r.onsuccess=()=>{tx.__result=r.result.map(s=>({id:s.id,status:s.status}));};
  r.onerror=()=>{try{tx.abort()}catch{}};
  return tx;
});
const countStore=(name)=>withDB(db=>{
  const tx=db.transaction(name,'readonly'), r=tx.objectStore(name).count();
  r.onsuccess=()=>{tx.__result=r.result;};
  r.onerror=()=>{try{tx.abort()}catch{}};
  return tx;
});
"""


def check_request_url(request_url: str, base_origin: tuple[str, str, int]) -> bool:
    try:
        return parsed_origin(request_url) == base_origin
    except ValueError:
        return False


def check_hook_lifecycle(page) -> None:
    result = page.evaluate(r"""async () => {
      const React=(await import('/node_modules/.vite/deps/react.js')).default;
      const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
      const {flushSync}=(await import('/node_modules/.vite/deps/react-dom.js')).default;
      const {useRecordDraft}=await import('/src/ui/useRecordDraft.ts');
      const host=document.createElement('div');document.body.append(host);
      const root=createRoot(host);let hook;
      const options={products:[],avgCost:new Map(),operators:['001'],deviceId:'fixture',mode:'edit'};
      function Probe({id}){hook=useRecordDraft({...options,orderId:id});return null;}
      const mount=id=>flushSync(()=>root.render(React.createElement(React.StrictMode,null,
        React.createElement(Probe,{id,key:id}))));
      const read=id=>JSON.parse(localStorage.getItem('yh-record-draft:edit:'+id)||'null');
      try {
        mount('probe-A');
        const a=hook;
        flushSync(()=>a.setDraft(d=>({...d,note:'pending-A'})));
        mount('probe-B');
        if(read('probe-A')?.note!=='pending-A')throw Error('unmount lost pending A');
        if(a.ownsDraft())throw Error('retired A retained ownership');
        flushSync(()=>hook.setDraft(d=>({...d,note:'pending-B'})));
        hook.persistDraftNow();
        a.discardDraft();a.flushDraft();
        if(read('probe-B')?.note!=='pending-B')throw Error('retired A changed target B');
        root.unmount();
        if(read('probe-B')?.note!=='pending-B')throw Error('unmount lost B');
        return 'StrictMode setup/cleanup, target remount, pending flush and retired callbacks passed';
      } finally {
        try{root.unmount();}catch{}
        host.remove();
        localStorage.removeItem('yh-record-draft:edit:probe-A');
        localStorage.removeItem('yh-record-draft:edit:probe-B');
      }
    }""")
    print(result)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:5173/")
    args = parser.parse_args()
    try:
        base = validate_base(args.base)
        base_origin = parsed_origin(base)
    except ValueError as exc:
        parser.error(str(exc))

    with sync_playwright() as p:
        browser = None
        context = None
        try:
            browser = p.chromium.launch()
            context = browser.new_context(
                viewport={"width": 390, "height": 844},
                timezone_id="Asia/Shanghai", locale="zh-CN", service_workers="block"
            )
            context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
            def route_guard(route):
                if check_request_url(route.request.url, base_origin):
                    route.continue_()
                else:
                    route.abort()
            context.route("**/*", route_guard)
            page = context.new_page()
            page.goto(base, wait_until="networkidle")
            page.get_by_role("button", name="库存").wait_for(timeout=25000)
            check_hook_lifecycle(page)
            cleanup = page.evaluate(f"""async () => {{ {IDB_HELPERS}
              const original=IDBDatabase.prototype.close; let closes=0;
              IDBDatabase.prototype.close=function(){{closes++;return original.call(this);}};
              try {{
                let aborted=false, thrown=false;
                try {{await withDB(db=>{{const tx=db.transaction('settings','readonly');tx.abort();return tx;}});}}
                catch {{aborted=true;}}
                try {{await withDB(()=>{{throw new Error('fixture work failure');}});}}
                catch {{thrown=true;}}
                return {{aborted,thrown,closes}};
              }} finally {{IDBDatabase.prototype.close=original;}}
            }}""")
            assert cleanup == {'aborted': True, 'thrown': True, 'closes': 2}, cleanup
            print('native IDB helper abort and thrown-work paths reject and close handles')
            db_data = page.evaluate(f"""async () => {{ {IDB_HELPERS} return await readDevice(); }}""")
            if not db_data["deviceId"]:
                raise AssertionError(f"local device identity missing: {db_data}")

            foreign = {
                "id":"foreign-closed-today", "deviceId":"other-phone", "status":"closed",
                "startedAt":"2026-12-07T08:00:00.000Z", "closedAt":"2026-12-07T09:00:00.000Z",
                "closedBy":"002", "openedBy":"002", "patchedCount":0,
                "updatedAt":"2026-12-07T09:00:00.000Z",
                "summary":{"orderCount":1,"revenueFen":1250,"cashFen":1250,"wechatFen":0,"alipayFen":0}
            }
            page.evaluate(f"""async row => {{ {IDB_HELPERS} return await writeSessions([row]); }}""", foreign)
            page.reload(wait_until="networkidle")
            page.get_by_role("button", name="库存").wait_for(timeout=25000)
            if page.locator(".last-session-bar").count():
                raise AssertionError("foreign device's closed session is exposed as this phone's local undo target")
            if not page.get_by_text("还没开张", exact=True).count():
                raise AssertionError("fixture did not reach the no-local-session RecordPage")

            local = {**foreign, "id":"local-closed-today", "deviceId":db_data["deviceId"],
                     "startedAt":"2026-12-07T09:50:00.000Z", "closedAt":"2026-12-07T09:59:00.000Z"}
            page.evaluate(f"""async row => {{ {IDB_HELPERS} return await writeSessions([row]); }}""", local)
            page.reload(wait_until="networkidle")
            page.get_by_label("撤销结账，让这一场回到进行中").click()
            page.get_by_text("已撤销结账，这一场回到进行中", exact=True).wait_for()
            sessions = page.evaluate(f"""async () => {{ {IDB_HELPERS} return await readSessions(); }}""")
            assert {s['id']:s['status'] for s in sessions} == {
                'foreign-closed-today':'closed','local-closed-today':'open'
            }, sessions

            page.get_by_role("button", name="记一笔", exact=True).first.click()
            page.get_by_role("button", name="添加商品", exact=False).first.click()
            page.locator('.prod-btn', has_text='大地红').first.click()
            page.get_by_role("button", name="完成（回单据）", exact=True).click()
            page.get_by_role("button", name="只保存", exact=True).evaluate('(el)=>{el.click();el.click()}')
            page.get_by_text("已记 1 单", exact=False).first.wait_for()
            count = page.evaluate(f"""async () => {{ {IDB_HELPERS} return await countStore('orders'); }}""")
            assert count == 1, f'two synchronous native clicks created {count} orders'
            print(f'local reopen target verified; two synchronous clicks: {count} order')

            page.get_by_role('button', name='进货', exact=True).click()
            page.locator('.picker-trigger').click()
            page.locator('.prod-btn', has_text='大地红').first.click()
            page.get_by_label('进价（元 / 挂）', exact=True).fill('2')
            page.get_by_role('button', name='保存这一条', exact=True).evaluate('(el)=>{el.click();el.click()}')
            page.get_by_role('button', name='今天已录 1 条', exact=False).wait_for(timeout=8000)
            batch_count = page.evaluate(f"""async () => {{ {IDB_HELPERS} return await countStore('batches'); }}""")
            assert batch_count == 1, f'two synchronous purchase clicks created {batch_count} batches'
            print(f'two synchronous purchase clicks: {batch_count} batch')
            page.get_by_role('button', name='记账', exact=True).click()
            page.get_by_role('button', name='记一笔', exact=True).first.click()
            page.get_by_role('button', name='添加商品', exact=False).first.click()
            page.locator('.prod-btn', has_text='大地红').first.click()
            page.get_by_role('button', name='完成（回单据）', exact=True).click()
            page.get_by_label('备注（可选）', exact=True).fill('submitted-A')
            await_barrier = """async () => {
              await new Promise((resolve,reject)=>{
                const req=indexedDB.open('yanhuo-erp');
                req.onerror=()=>reject(req.error);
                req.onsuccess=()=>{
                  const db=req.result, tx=db.transaction(['orders','lines'],'readwrite');
                  window.__draftBarrier={entered:false,released:false,release:()=>{window.__draftBarrier.released=true;}};
                  tx.oncomplete=()=>db.close();
                  tx.onabort=tx.onerror=()=>{db.close();reject(tx.error);};
                  const keepAlive=()=>{
                    if(window.__draftBarrier.released)return;
                    const r=tx.objectStore('orders').count();
                    r.onsuccess=()=>{window.__draftBarrier.entered=true;resolve();keepAlive();};
                    r.onerror=()=>{try{tx.abort()}catch{}};
                  };
                  keepAlive();
                };
              });
            }"""
            page.evaluate(await_barrier)
            page.get_by_role('button', name='只保存', exact=True).click()
            page.wait_for_function('window.__draftBarrier.entered')
            page.get_by_role('button', name='返回', exact=True).click()
            page.get_by_role('button', name='离开', exact=True).click()
            page.get_by_role('button', name='记一笔', exact=True).first.click()
            page.get_by_label('备注（可选）', exact=True).fill('newer-B')
            page.wait_for_function("JSON.parse(localStorage.getItem('yh-record-draft:new')||'null')?.note==='newer-B'")
            page.evaluate('window.__draftBarrier.release()')
            page.wait_for_function("async () => { const {db}=await import('/src/db/db.ts'); return (await db.orders.count())===2; }")
            page.wait_for_timeout(300)
            kept = page.evaluate("JSON.parse(localStorage.getItem('yh-record-draft:new')||'null')?.note ?? null")
            assert kept == 'newer-B', f'late submit A removed newer draft B: stored note={kept}'
            assert page.locator('.record-page').count() == 1, 'late submit A closed editor B'
            assert page.get_by_label('备注（可选）', exact=True).input_value() == 'newer-B'
            order_notes = page.evaluate(f"""async () => {{ {IDB_HELPERS}
              return await withDB(db=>{{const tx=db.transaction('orders','readonly');
                const r=tx.objectStore('orders').getAll();
                r.onsuccess=()=>{{tx.__result=r.result.map(o=>o.note);}}; return tx;}});
            }}""")
            assert 'submitted-A' in order_notes, f'order A not durable: {order_notes}'
            print('late old submit: durable order A retained; newer-B stored; editor B remains active')
        finally:
            try:
                if context is not None:
                    context.close()
            finally:
                if browser is not None:
                    browser.close()
    print("OK: isolated local UI flows passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
