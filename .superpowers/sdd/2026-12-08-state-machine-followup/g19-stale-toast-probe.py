"""G19 local-only actual React useSync + ToastHost stale undo action probe."""
import json
from datetime import datetime
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright

APP = 'http://127.0.0.1:5181'
API = 'http://127.0.0.1:54321'
LEDGER = 'g19-throwaway-fixture'
T0 = '2026-11-01T10:00:00.000Z'
T1 = '2026-11-02T10:00:00.000Z'
T2 = '2026-11-03T10:00:00.000Z'
MS1 = int(datetime.fromisoformat(T1.replace('Z','+00:00')).timestamp()*1000)
MS2 = int(datetime.fromisoformat(T2.replace('Z','+00:00')).timestamp()*1000)
orders = {'id':'o1','deviceId':'fixture','operator':'001','createdAt':T0,'updatedAt':T0,'payMethod':'cash','totalFen':100,'sessionId':'s1','lineIds':['l1']}
line = {'id':'l1','orderId':'o1','productId':'p1','qtyBase':1,'qty':1,'unit':'base','listUnitPriceFen':100,'unitPriceFen':100,'amountFen':100,'discountFen':0,'gift':False,'updatedAt':T0}
product = {'id':'p1','name':'fixture','category':'炮','unitBase':'个','boxQty':10,'priceList':100,'negotiable':False,'archived':False,'sortOrder':0,'createdAt':T0,'updatedAt':T0}
server_rows = {}
for row in [
    {'id':'order:o1','record_id':'o1','ledger':LEDGER,'kind':'order','data':{**orders,'totalFen':200,'updatedAt':T1},'updated_at':MS1,'record_updated_at':MS1,'device_id':'remote','deleted':False},
    {'id':'line:l1','record_id':'l1','ledger':LEDGER,'kind':'line','data':{**line,'amountFen':200,'unitPriceFen':200,'updatedAt':T1},'updated_at':MS1+1,'record_updated_at':MS1,'device_id':'remote','deleted':False},
]: server_rows[row['id']] = row
posted = []

with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context()
    context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
    def route_request(route):
        request = route.request
        parts = urlsplit(request.url)
        origin = f'{parts.scheme}://{parts.netloc}'
        if origin == APP:
            route.continue_(); return
        if origin != API:
            route.abort(); return
        cors = {'Access-Control-Allow-Origin': APP, 'Access-Control-Allow-Methods':'GET,POST,OPTIONS',
                'Access-Control-Allow-Headers':'apikey,authorization,content-type,prefer,x-ledger-key,x-yh-clear-epoch'}
        if request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors); return
        if parts.path.endswith('/rpc/yh_sync_capabilities'):
            route.fulfill(status=404, headers={**cors,'Content-Type':'application/json'},
                          body=json.dumps({'code':'PGRST202','message':'legacy fixture'})); return
        if parts.path.endswith('/yh_records') and request.method == 'POST':
            body=json.loads(request.post_data or '[]')
            for row in body:
                server_rows[row['id']]=row
            posted.extend(body)
            route.fulfill(status=201, headers=cors); return
        if parts.path.endswith('/yh_records') and request.method == 'GET':
            query=parse_qs(parts.query)
            if query.get('ledger') != [f'eq.{LEDGER}']:
                route.fulfill(status=400, headers=cors, body='ledger filter required'); return
            rows=[row for row in server_rows.values() if row.get('ledger')==LEDGER]
            for field in ('id','kind','record_id'):
                value=query.get(field,[None])[0]
                if value is None: continue
                if field=='record_id' and value.startswith('in.('):
                    ids=json.loads('['+value[4:-1]+']')
                    rows=[row for row in rows if row['record_id'] in ids]
                elif value.startswith('eq.'):
                    rows=[row for row in rows if row.get(field)==value[3:]]
                else:
                    route.fulfill(status=400,headers=cors,body='unsupported filter'); return
            updated=query.get('updated_at',[None])[0]
            if updated:
                op,stamp=updated.split('.',1); stamp=int(stamp)
                rows=[row for row in rows if row['updated_at']>=stamp] if op=='gte' else [row for row in rows if row['updated_at']>stamp]
            rows.sort(key=lambda row:(row['updated_at'],row['id']))
            route.fulfill(status=200,headers={**cors,'Content-Type':'application/json'},body=json.dumps(rows[:int(query.get('limit',['1000'])[0])]))
            return
        route.fulfill(status=404,headers=cors,body=f'unexpected {request.method} {parts.path}')
    context.route('**/*', route_request)
    page=context.new_page()
    page.goto(APP+'/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html',wait_until='networkidle')
    page.evaluate(r'''async ({product,order,line,ledger}) => {
      const {db}=await import('/src/db/db.ts');
      await db.open(); await db.transaction('rw',[db.products,db.orders,db.lines,db.sessions],async()=>{
        await db.products.put(product); await db.sessions.put({id:'s1',deviceId:'fixture',startedAt:order.createdAt,status:'open',openedBy:'001',patchedCount:0,updatedAt:order.updatedAt});
        await db.orders.put(order); await db.lines.put(line);
      });
      localStorage.setItem('yh-sync-url','http://127.0.0.1:54321');
      localStorage.setItem('yh-sync-anon','fixture'); localStorage.setItem('yh-sync-ledger',ledger);
      localStorage.removeItem('yh-sync-disabled');
      const React=(await import('/node_modules/.vite/deps/react.js')).default;
      const {createRoot}= (await import('/node_modules/.vite/deps/react-dom_client.js')).default;
      const {flushSync}= (await import('/node_modules/.vite/deps/react-dom.js')).default;
      const {useSync}=await import('/src/ui/useSync.ts');
      const {useToast,ToastHost}=await import('/src/ui/AppShell.tsx');
      const host=document.getElementById('fixture'); const root=createRoot(host); let api,toast;
      function Probe(){toast=useToast();api=useSync(toast.showToast);window.g19={get api(){return api},get toast(){return toast},db};return React.createElement(ToastHost,{api:toast,hidden:false});}
      flushSync(()=>root.render(React.createElement(Probe)));
      window.g19Unmount=()=>root.unmount();
    }''', {'product':product,'order':orders,'line':line,'ledger':LEDGER})
    page.get_by_role('button',name='撤销',exact=True).wait_for(timeout=10000)
    page.wait_for_function("window.g19.api.syncing === false && window.g19.toast.toast?.action?.label === '撤销'", timeout=10000)
    first=page.evaluate('''() => ({toast:window.g19.toast.toast, changes:window.g19.api.remoteChanges.length, order:window.g19.db.orders.get('o1')})''')
    # Next fetch has only a newer line row; line impacts intentionally do not produce a new remote-change toast.
    server_rows['line:l1']={**server_rows['line:l1'],'data':{**server_rows['line:l1']['data'],'amountFen':300,'unitPriceFen':300,'updatedAt':T2},'updated_at':MS2+1,'record_updated_at':MS2}
    page.evaluate('''async()=>{ await window.g19.api.syncNow(); }''')
    stale=page.evaluate('''async() => ({toast:window.g19.toast.toast,changes:window.g19.api.remoteChanges.length,undo:await window.g19.db.remoteOrderUndo.get('o1')})''')
    visible_before=page.locator('.glass-toast__action').inner_text()
    page.get_by_role('button',name='撤销',exact=True).click()
    page.get_by_role('alert').wait_for(timeout=5000)
    final=page.evaluate('''async() => ({toast:window.g19.toast.toast,order:await window.g19.db.orders.get('o1'),lines:await window.g19.db.lines.where('orderId').equals('o1').toArray(),outbox:await window.g19.db.outbox.toArray()})''')
    print(json.dumps({'candidate':'sync/G19','firstAction':first['toast']['action']['label'],'sameToastStillVisible':visible_before,
      'changeCount':stale['changes'],'undoRow':stale['undo'],'capabilityNowUndo':(stale.get('undo') or {}).get('canUndo'),'staleClickMessage':final['toast']['msg'],
      'latestTotalFen':final['order']['totalFen'],'lineAmountFen':final['lines'][0]['amountFen'],'outboxCount':len(final['outbox'])},ensure_ascii=False))
    assert stale['changes']==1 and visible_before=='撤销'
    assert stale['undo']['canUndo'] is True  # frozen capability remains, click-time fingerprint is authoritative
    assert '撤销失败' in final['toast']['msg']
    assert final['order']['totalFen']==200 and final['lines'][0]['amountFen']==300
    assert len(final['outbox'])==0
    page.evaluate('window.g19Unmount()')
    context.close(); browser.close()
