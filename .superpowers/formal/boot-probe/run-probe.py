"""Independent native-browser probes. Only use disposable contexts on loopback Vite.
Run: Python310/python.exe .superpowers/formal/boot-probe/run-probe.py
Requires the managed project's Vite at http://127.0.0.1:5173/.
"""
from pathlib import Path
import hashlib, ipaddress, json, traceback, uuid
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
import sys
sys.stdout.reconfigure(encoding='utf-8',errors='replace')
ROOT=Path(__file__).resolve().parents[3]
OUT=Path(__file__).resolve().parent
BASE='http://127.0.0.1:5173/'
JS=(OUT/'probe-browser.js').read_text(encoding='utf-8')
SOURCES=['src/db/db.ts','src/db/backup.ts','src/db/seed.ts','src/db/syncControl.ts','src/db/outbox.ts','src/db/sync.ts','src/ui/useBoot.ts','src/ui/useSync.ts','src/App.tsx']
def hashes():
    return {s:hashlib.sha256((ROOT/s).read_bytes()).hexdigest() for s in SOURCES}
def save(name,data):
    (OUT/(name+'.json')).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8')
def same_source(before,after):
    return all(before['rows'][s]==after['rows'][s] for s in ['products','orders','lines','sessions'])

results=[]
with sync_playwright() as p:
    browser=p.chromium.launch()
    meta={'runId':str(uuid.uuid4()),'base':BASE,'browserVersion':browser.version,'chromiumExecutable':p.chromium.executable_path,'sourceHashesBefore':hashes(),'contextIsolation':'new nonpersistent browser context per case; service workers blocked','cleanup':[]}
    def run(name,kind,migration=False):
        context=browser.new_context(viewport={'width':390,'height':844},service_workers='block')
        network=[]; errors=[]; hmr=[]
        def route(r):
            u=urlsplit(r.request.url)
            try: local=(u.hostname=='localhost' or ipaddress.ip_address(u.hostname or '').is_loopback)
            except ValueError: local=False
            if not local:
                network.append({'url':r.request.url,'action':'aborted'})
                r.abort(); return
            if u.path=='/__boot_probe_blank.html':
                r.fulfill(status=200,content_type='text/html',body='<!doctype html><title>Isolated boot fixture</title><div id="root"></div>'); return
            r.continue_()
        context.route('**/*',route)
        context.add_init_script(JS)
        page=context.new_page()
        page.on('pageerror',lambda e: errors.append(str(e)[:1800]))
        page.on('console',lambda m: hmr.append(m.text[:900]) if '[vite]' in m.text else None)
        data={'name':name,'kind':kind,'migrationRequired':migration,'nonloopback':network,'pageErrors':errors,'viteEvents':hmr}
        try:
            response=page.goto(BASE+'__boot_probe_blank.html',wait_until='domcontentloaded')
            assert response.status==200
            assert page.evaluate("localStorage.getItem('yh-sync-disabled')")=='1'
            data['freshDatabases']=page.evaluate('indexedDB.databases()')
            assert data['freshDatabases']==[]
            if kind!='seed':
                data['fixture']=page.evaluate('(m)=>window.probeFixture(m)',migration)
                assert data['fixture']['source']['version']==70
                assert 'syncMeta' not in data['fixture']['source']['stores']
                assert data['fixture']['backup']['exists'] is False
            if kind=='direct':
                data['call']=page.evaluate("""async()=>{
                  const b=await import('/src/db/backup.ts');
                  const d=await import('/src/db/db.ts');
                  const result=await b.snapshotBeforeOpen();
                  return {result,dexieVerno:d.db.verno};
                }""")
                data['after']=page.evaluate('window.probeRead()')
                data['backup']=page.evaluate("window.probeRead('yanhuo-erp-backup')")
                assert data['after']['version']==70
                assert same_source(data['fixture']['source'],data['after'])
                snaps=data['backup']['rows'].get('snapshots',[])
                if migration:
                    assert len(snaps)==1
                    for s in ['products','orders','lines','sessions','settings']:
                        assert snaps[0]['file']['data'][s]==data['fixture']['source']['rows'][s]
                    data['outcome']='migration-fallback-reproduced'
                else:
                    assert snaps==[]
                    assert data['call']['result']=={'created':False,'version':70}
                    data['outcome']='schema-snapshot-omission-confirmed'
            elif kind=='app':
                response=page.goto(BASE,wait_until='domcontentloaded')
                data['http']={'status':response.status,'url':page.url}
                assert response.status==200 and page.url==BASE
                expect(page.get_by_role('button',name='记一笔',exact=True).last).to_be_visible(timeout=30000)
                data['after']=page.evaluate('window.probeRead()')
                data['backup']=page.evaluate("window.probeRead('yanhuo-erp-backup')")
                data['visibleText']=page.locator('body').inner_text()[:2000]
                assert data['after']['version']==80
                snaps=data['backup']['rows'].get('snapshots',[])
                if migration:
                    assert all(o.get('sessionId') for o in data['after']['rows']['orders'])
                    assert snaps
                    for s in ['products','orders','lines','sessions','settings']:
                        assert snaps[0]['file']['data'][s]==data['fixture']['source']['rows'][s]
                    data['outcome']='app-migration-backup-preserved'
                else:
                    assert snaps==[]
                    assert same_source(data['fixture']['source'],data['after'])
                    data['outcome']='app-schema-snapshot-omission-confirmed'
            else:
                data['call']=page.evaluate("""async()=>{
                  const {db}=await import('/src/db/db.ts');
                  const {runMaintenance,assertWritable}=await import('/src/db/syncControl.ts');
                  const {seedIfEmpty}=await import('/src/db/seed.ts');
                  await db.open();
                  const before=await window.probeRead();
                  let error=null, result=null, insideBefore=null, insideAfter=null, gateError=null;
                  try { result=await runMaintenance('fixture',async()=>{
                    insideBefore=await window.probeRead();
                    try { await assertWritable(); } catch(e) {gateError={name:e.name,code:e.code,message:e.message};}
                    const seeded=await seedIfEmpty();
                    insideAfter=await window.probeRead();
                    return seeded;
                  }); } catch(e) {error={name:e.name,code:e.code??null,message:e.message};}
                  return {before,result,error,insideBefore,insideAfter,gateError,after:await window.probeRead()};
                }""")
                c=data['call']
                assert c['before']['rows']['products']==[] and c['before']['rows']['settings']==[] and c['before']['rows']['outbox']==[]
                assert c['insideBefore']['rows']['syncMeta'][0]['maintenance'] is True
                assert c['gateError']['code']=='SYNC_MAINTENANCE'
                assert c['error'] is None and c['result'] is True
                assert len(c['insideAfter']['rows']['products'])==8 and len(c['insideAfter']['rows']['outbox'])==8
                assert c['insideAfter']['rows']['settings']==[{'key':'seeded','value':'yes'}]
                assert c['insideAfter']['rows']['syncMeta'][0]['maintenance'] is True
                assert c['after']['rows']['syncMeta'][0]['maintenance'] is False
                data['outcome']='maintenance-seed-write-confirmed'
            data['events']=page.evaluate('window.probeEvents')
            assert not errors, errors
            assert not any('hot updated' in x or 'page reload' in x for x in hmr),hmr
            data['status']='observed'
        except Exception as e:
            data['status']='inconclusive';data['failure']=str(e);data['traceback']=traceback.format_exc()
            try:data['events']=page.evaluate('window.probeEvents')
            except Exception:pass
        finally:
            context.close()
            meta['cleanup'].append({'case':name,'contextClosed':True})
            save(name,data)
            results.append({'name':name,'status':data['status'],'outcome':data.get('outcome'),'failure':data.get('failure')})
            print(json.dumps(results[-1],ensure_ascii=False),flush=True)
    try:
        run('direct-native70-schema','direct')
        for i in range(1,4):run(f'app-native70-schema-{i}','app')
        run('direct-native70-migration','direct',True)
        run('app-native70-migration','app',True)
        run('maintenance-seed','seed')
    finally:
        browser.close();meta['browserClosed']=True
        meta['sourceHashesAfter']=hashes()
        meta['sourceHashesStable']=meta['sourceHashesBefore']==meta['sourceHashesAfter']
        meta['results']=results
        save('summary',meta)
print(json.dumps({'completed':len(results),'inconclusive':sum(r['status']=='inconclusive' for r in results),'sourceHashesStable':meta['sourceHashesStable']},ensure_ascii=False))
sys.exit(1 if any(r['status']=='inconclusive' for r in results) else 0)
