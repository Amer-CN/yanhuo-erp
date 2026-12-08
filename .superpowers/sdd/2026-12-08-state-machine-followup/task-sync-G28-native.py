"""Local Chromium two-tab audit. Fake fetch never forwards; no App is mounted.
Both tabs use one new nonpersistent browser context (shared native IDB/localStorage).
Static module requests are confined to the lead-owned loopback Vite fixture.
"""
import asyncio
import json
import sys
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
ORIGIN = 'http://127.0.0.1:5181'
URL = ORIGIN + '/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html'

BOOT = r"""async ({name}) => {
  window.auditName = name;
  window.auditEvents = [];
  window.auditClock = 2000000000000;
  Date.now = () => window.auditClock;
  const nativeInterval = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...args) => ms === 10000 ? 0 : nativeInterval(fn, ms, ...args);
  window.auditCfg = {url:'http://127.0.0.1:54321',anonKey:'fake-local-key',ledgerKey:'fixture-ledger'};
  window.auditMode = 'invalid';
  window.auditHoldFetch = false;
  window.auditRequests = [];
  window.fetch = async (input, init) => {
    const u = new URL(String(input));
    window.auditRequests.push({path:u.pathname,query:u.search,method:init?.method||'GET'});
    if (u.origin !== 'http://127.0.0.1:54321') throw new Error('blocked non-fixture fetch '+u.origin);
    if (u.pathname.endsWith('/rpc/yh_sync_capabilities')) return Response.json({code:'PGRST202'},{status:404});
    if (u.pathname.endsWith('/yh_records') && init?.method === 'POST') throw new Error('fixture forbids business POST');
    if (u.searchParams.has('id')) return Response.json([]);
    if (window.auditHoldFetch) {
      window.auditAtFetch = true;
      await new Promise(resolve => {window.auditReleaseFetch=resolve;});
      window.auditHoldFetch = false;
    }
    if (window.auditMode === 'invalid') return Response.json([{
      id:'product:bad-'+name,record_id:'bad-'+name,kind:'product',
      data:{name:'incomplete-'+name},updated_at:1000,deleted:false
    }]);
    if (window.auditMode === 'pending') return Response.json([{
      id:'line:orphan-'+name,record_id:'orphan-'+name,kind:'line',deleted:false,updated_at:1000,
      data:{id:'orphan-'+name,orderId:'absent-parent',productId:'p',qtyBase:1,unit:'base',qty:1,
        listUnitPriceFen:100,unitPriceFen:100,amountFen:100,discountFen:0}
    }]);
    return Response.json([]);
  };
  const nativeGet = Storage.prototype.getItem;
  const nativeSet = Storage.prototype.setItem;
  const nativeRemove = Storage.prototype.removeItem;
  Storage.prototype.getItem = function(k) {
    const value = nativeGet.call(this,k);
    if (k === 'yh-sync-warn') window.auditEvents.push({op:'get',value,at:performance.now()});
    return value;
  };
  Storage.prototype.setItem = function(k,v) {
    if (k === 'yh-sync-warn') window.auditEvents.push({op:'set',value:String(v),at:performance.now()});
    return nativeSet.call(this,k,v);
  };
  Storage.prototype.removeItem = function(k) {
    if (k === 'yh-sync-warn') window.auditEvents.push({op:'remove',at:performance.now()});
    return nativeRemove.call(this,k);
  };
  window.auditDb = (await import('/src/db/db.ts')).db;
  window.auditSync = await import('/src/db/sync.ts');
  window.auditControl = await import('/src/db/syncControl.ts');
  await window.auditDb.open();
  return {name,disabled:localStorage.getItem('yh-sync-disabled'),db:window.auditDb.name};
}"""

START = r"""() => {
  window.auditDone = false;
  window.auditRun = window.auditSync.syncNow(window.auditCfg).then(
    result => {window.auditResult={ok:true,result};window.auditDone=true;},
    error => {window.auditResult={ok:false,code:error.code,message:error.message};window.auditDone=true;});
}"""

STATE = r"""async () => ({
 name:window.auditName,result:window.auditResult,requests:window.auditRequests,events:window.auditEvents,
 warning:localStorage.getItem('yh-sync-warn'),disabled:localStorage.getItem('yh-sync-disabled'),
 control:await window.auditControl.readSyncControl(),pending:await window.auditDb.remotePendingLines.toArray(),
 products:await window.auditDb.products.toArray()
})"""

async def fresh_context(browser):
    context = await browser.new_context(service_workers='block')
    blocked = []
    async def route(request_route):
        if request_route.request.url.startswith(ORIGIN + '/'):
            await request_route.continue_()
        else:
            blocked.append(request_route.request.url)
            await request_route.abort()
    await context.route('**/*', route)
    await context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
    a, b = await context.new_page(), await context.new_page()
    await asyncio.gather(a.goto(URL), b.goto(URL))
    boots = await asyncio.gather(a.evaluate(BOOT, {'name':'A'}),b.evaluate(BOOT, {'name':'B'}))
    return context, a, b, blocked, boots

async def run():
    results = {'scope':'local native Chromium; two JS realms; shared IDB/localStorage; fetch fake; no App', 'cases':[]}
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            # 1. A's actual sync holds a native-IDB lease during fake HTTP. B must not reach a writer.
            context,a,b,blocked,boots = await fresh_context(browser)
            await a.evaluate('() => {window.auditHoldFetch=true;}')
            await a.evaluate(START)
            await a.wait_for_function('window.auditAtFetch === true')
            during = await b.evaluate("async () => {try {await window.auditSync.syncNow(window.auditCfg);return {ok:true};} catch(e) {return {ok:false,code:e.code,message:e.message,requests:window.auditRequests.length};}}")
            assert during['code'] == 'SYNC_BUSY' and during['requests'] == 0, during
            await a.evaluate('() => window.auditReleaseFetch()')
            await a.wait_for_function('window.auditDone === true')
            first = await a.evaluate(STATE)
            assert first['result']['ok'] and 'product:bad-A' in first['warning'], first
            await b.evaluate(START)
            await b.wait_for_function('window.auditDone === true')
            second = await b.evaluate(STATE)
            assert second['result']['ok'] and 'product:bad-A' in second['warning'] and 'product:bad-B' in second['warning'], second
            results['cases'].append({'name':'active lease serializes actual writers','boots':boots,'busy':during,'a':first,'b':second,'blockedExternalRequests':blocked})
            await context.close()

            # 2. Disable the heartbeat and advance only fixture clocks. A's delayed HTTP response
            # arrives after B takes over; the real post-fetch lease check must reject A before warn.
            context,a,b,blocked,boots = await fresh_context(browser)
            await a.evaluate('() => {window.auditHoldFetch=true;}')
            await a.evaluate(START)
            await a.wait_for_function('window.auditAtFetch === true')
            await asyncio.gather(a.evaluate('() => {window.auditClock += 31000;}'),b.evaluate('() => {window.auditClock += 31000;}'))
            await b.evaluate(START)
            await b.wait_for_function('window.auditDone === true')
            takeover = await b.evaluate(STATE)
            assert takeover['result']['ok'] and 'product:bad-B' in takeover['warning'], takeover
            await a.evaluate('() => window.auditReleaseFetch()')
            await a.wait_for_function('window.auditDone === true')
            stale = await a.evaluate(STATE)
            assert stale['result']['code'] == 'SYNC_LEASE_LOST', stale
            assert 'product:bad-A' not in stale['warning'] and 'product:bad-B' in stale['warning'], stale
            results['cases'].append({'name':'expired delayed response is fenced before diagnostics','boots':boots,'takeover':takeover,'stale':stale,'blockedExternalRequests':blocked})
            await context.close()

            # 3. Pause A after the native read that precedes its final warning writers has finished.
            # B then takes over and stages a real orphan line. A resumes with its older counts.
            # No localStorage result is forged: this probes a stale actual writer after lease expiry.
            context,a,b,blocked,boots = await fresh_context(browser)
            await a.evaluate(r"""() => {
              window.auditMode='empty';
              const table=window.auditDb.orders;
              const native=table.toArray.bind(table);
              table.toArray=async (...args)=>{
                const rows=await native(...args);
                window.auditAtFinalRead=true;
                await new Promise(resolve=>{window.auditReleaseRead=resolve;});
                return rows;
              };
            }""")
            await a.evaluate(START)
            await a.wait_for_function('window.auditAtFinalRead === true')
            await asyncio.gather(a.evaluate('() => {window.auditClock += 31000;}'),b.evaluate("() => {window.auditClock += 31000;window.auditMode='pending';}"))
            await b.evaluate(START)
            await b.wait_for_function('window.auditDone === true')
            before_stale = await b.evaluate(STATE)
            assert before_stale['result']['ok'] and '明细等待主单同步' in before_stale['warning'], before_stale
            await a.evaluate('() => window.auditReleaseRead()')
            await a.wait_for_function('window.auditDone === true')
            after_stale = await a.evaluate(STATE)
            assert after_stale['result']['code'] == 'SYNC_LEASE_LOST', after_stale
            assert after_stale['pending'] == before_stale['pending'] and after_stale['pending'], after_stale
            assert '明细等待主单同步' not in (after_stale['warning'] or ''), after_stale
            await b.evaluate(START)
            await b.wait_for_function('window.auditDone === true')
            healed = await b.evaluate(STATE)
            assert healed['result']['ok'] and '明细等待主单同步' in healed['warning'], healed
            results['cases'].append({'name':'expired final-count writer clears newer waiting warning','boots':boots,'before':before_stale,'after':after_stale,'nextSync':healed,'blockedExternalRequests':blocked})
            await context.close()
        finally:
            await browser.close()
    policy_probe = '--expect-current-warning' in sys.argv
    path = ROOT / ('task-sync-G28-preserve-warning-red-raw.json' if policy_probe else 'task-sync-G28-final-native-raw.json')
    path.write_text(json.dumps(results,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'characterizationPass':True,'cases':[case['name'] for case in results['cases']],'raw':str(path)},ensure_ascii=False))
    if policy_probe:
        actual = results['cases'][2]['after']['warning'] or ''
        assert '明细等待主单同步' in actual, 'conditional policy RED: current pending rows should retain the newer waiting warning after stale lease fails; actual='+repr(actual)

asyncio.run(run())
