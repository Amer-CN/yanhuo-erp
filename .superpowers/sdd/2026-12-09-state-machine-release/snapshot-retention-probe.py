"""Merged-main SettingsPage snapshot retention probe; actual React/Dexie/native IDB, loopback-only."""
import hashlib
import importlib.util
import json
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

HERE=Path(__file__).resolve().parent
EVIDENCE=Path(__file__).resolve().parents[1]/'2026-12-08-state-machine-followup'
BASE='http://127.0.0.1:5181'
HARNESS=BASE+'/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html'
PY=EVIDENCE/'task-extra-C6-acceptance.py'
spec=importlib.util.spec_from_file_location('c6_acceptance_helpers',PY)
fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
source=Path('src/ui/pages/SettingsPage.tsx')
result={'allowedOrigin':BASE,'syncDisabledBeforeBootstrap':True,'sourceSha256Before':hashlib.sha256(source.read_bytes()).hexdigest(),'checks':[]}
errors=[];blocked=[]
def check(name,ok,actual): result['checks'].append({'name':name,'passed':bool(ok),'actual':actual})
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True)
 context=browser.new_context(service_workers='block',viewport={'width':390,'height':844})
 page=context.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
 def guard(route):
  u=urlsplit(route.request.url)
  if (u.scheme,u.hostname,u.port)==('http','127.0.0.1',5181) and u.username is None and u.password is None:
   if '/rest/v1/' in u.path: blocked.append(route.request.url);route.abort()
   else: route.continue_()
  else: blocked.append(route.request.url);route.abort()
 page.route('**/*',guard);page.add_init_script(fixture.INIT)
 page.goto(HARNESS,wait_until='domcontentloaded');page.wait_for_function('window.fixtureReady===true')
 page.evaluate("""async()=>await new Promise((resolve,reject)=>{const l=document.createElement('link');l.rel='stylesheet';l.href='/node_modules/@jungherz-de/glasskit/glasskit.min.css';l.onload=resolve;l.onerror=reject;document.head.insertBefore(l,document.head.querySelector('link'));})""")
 module=fixture.MOUNT.replace('__SETTINGS_MODULE__','/src/ui/pages/SettingsPage.tsx')
 page.evaluate(module,{'seedRows':False,'failReads':False})
 page.get_by_role('heading',name='本地备份',exact=True).wait_for()
 page.get_by_text('还没有本地备份。',exact=True).wait_for()
 page.evaluate('() => window.__c6AcceptanceRoot.unmount()')
 seeded=page.evaluate("""async()=>{const {backupDb}=await import('/src/db/backup.ts');await backupDb.snapshots.clear();const deviceId='merge-release-retention-fixture';const data={products:[],batches:[],orders:[],lines:[],adjustments:[],sessions:[],settings:[]};const rows=[
 ['manual','2026-12-08T10:00:00.000Z',false],['manual','2026-12-07T10:00:00.000Z',false],['manual','2026-12-06T10:00:00.000Z',false],
 ['pre-migrate','2026-12-05T10:00:00.000Z',false],['pre-recovery','2026-12-04T10:00:00.000Z',false],['pre-merge','2026-12-03T10:00:00.000Z',false],
 ['pre-merge','2026-12-09T10:00:00.000Z',true]];
 for(const [reason,at,pending] of rows) await backupDb.snapshots.add({at,reason,schemaVersion:8,deviceId,file:{app:'yanhuo-erp',version:2,exportedAt:at,deviceId,data},...(pending?{pending:true,reservationToken:'fixture-active-reservation',reservationExpiresAt:Date.now()+60000}:{})});
 return {total:await backupDb.snapshots.count(),rows:await backupDb.snapshots.toArray()};}""")
 page.evaluate(module,{'seedRows':False,'failReads':False})
 card=page.locator('.glass-card').filter(has=page.get_by_role('heading',name='本地备份',exact=True))
 page.wait_for_function("() => document.querySelectorAll('.glass-card').length>0 && document.querySelector('.glass-card')")
 page.wait_for_function("() => [...document.querySelectorAll('.glass-card')].some(c=>c.querySelector('h2')?.textContent==='本地备份'&&c.textContent.includes('2026-12-03'))")
 text=card.inner_text()
 expected=['2026-12-08 10:00','2026-12-07 10:00','2026-12-06 10:00','2026-12-05 10:00','2026-12-04 10:00','2026-12-03 10:00']
 check('three recent manual dates and all committed protection snapshots are visible',all(x in text for x in expected),{'visibleExpected':{x:x in text for x in expected},'text':text})
 check('pending reserved snapshot is hidden', '2026-12-09 10:00' not in text, text)
 rows=page.evaluate("() => window.__c6AcceptanceReads.filter(e=>e.store==='snapshots'&&e.stage==='mount')")
 check('actual native readonly loader reads all seven stored snapshots',any(e.get('success') and e.get('resultCount')==7 for e in rows),rows)
 state=page.evaluate("""async()=>{const {backupDb}=await import('/src/db/backup.ts');return {count:await backupDb.snapshots.count(),pending:(await backupDb.snapshots.toArray()).filter(row=>row.pending).length,syncDisabled:localStorage.getItem('yh-sync-disabled')}}""")
 check('fixture retained all six committed rows plus one active pending reservation',state=={'count':7,'pending':1,'syncDisabled':'1'},state)
 result.update({'seededCount':seeded['total'],'databaseState':state,'nativeReads':rows,'blockedExternalRequests':blocked,'pageErrors':errors})
 context.close();browser.close()
result['sourceSha256After']=hashlib.sha256(source.read_bytes()).hexdigest()
result['passed']=all(c['passed'] for c in result['checks']) and not blocked and not errors and result['sourceSha256Before']==result['sourceSha256After']
path=HERE/'snapshot-retention-result.json';path.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
raise SystemExit(0 if result['passed'] else 1)
