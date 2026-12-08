"""G39 actual React hook + native IDB; loopback-only context, no app bootstrap/cloud."""
import json
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = 'http://127.0.0.1:5181'
HARNESS = BASE + '/.superpowers/sdd/2026-12-08-state-machine-followup/browser-harness.html'
with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context()
    context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
    context.route('**/*', lambda route: route.continue_() if urlsplit(route.request.url).netloc == '127.0.0.1:5181' else route.abort())
    page = context.new_page()
    page.goto(HARNESS, wait_until='networkidle')
    page.wait_for_function('window.fixtureReady === true')
    result = page.evaluate(r'''async () => {
      const React=(await import('/node_modules/.vite/deps/react.js')).default;
      const {createRoot}=(await import('/node_modules/.vite/deps/react-dom_client.js')).default;
      const {flushSync}=(await import('/node_modules/.vite/deps/react-dom.js')).default;
      const {useSync}=await import('/src/ui/useSync.ts');
      const {pauseSync,resumeSync,readSyncControl,runSyncExclusive}=await import('/src/db/syncControl.ts');
      const {db}=await import('/src/db/db.ts');
      await db.open();
      const host=document.getElementById('fixture'); const root=createRoot(host); let hook;
      function Probe(){hook=useSync();return React.createElement('output',{'data-testid':'error'},hook.error ?? 'NO_ERROR');}
      flushSync(()=>root.render(React.createElement(Probe)));
      // Settle initial refresh while disabled; make no spontaneous network call.
      await new Promise(resolve=>setTimeout(resolve,50));
      localStorage.setItem('yh-sync-url','http://127.0.0.1:54321');
      localStorage.setItem('yh-sync-anon','fixture');localStorage.setItem('yh-sync-ledger','fixture');
      localStorage.removeItem('yh-sync-disabled');
      const fetchBefore=window.fetch;
      window.fetch=async()=>{throw new TypeError('fixture network failed');};
      try{
        await hook.syncNow(true);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const failure={error:hook.error,visibleText:host.textContent,lastSync:hook.lastSyncAt};
        let releaseLease; let enteredLease;
        const entered=new Promise(resolve=>{enteredLease=resolve;});
        const leaseHeld=new Promise(resolve=>{releaseLease=resolve;});
        const holder=runSyncExclusive(async()=>{enteredLease();await leaseHeld;});
        await entered;
        await hook.syncNow(true);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const busyProjection={error:hook.error,visibleText:host.textContent};
        releaseLease(); await holder;
        const paused=await pauseSync('restore');
        await hook.syncNow(true);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const pausedProjection={error:hook.error,control:(await readSyncControl()).reason};
        await resumeSync(paused.generation);
        window.fetch=async(input,init)=>{
          const url=new URL(String(input));
          if(url.pathname.endsWith('/rpc/yh_sync_capabilities'))
            return Response.json({code:'PGRST202',message:'legacy fixture'},{status:404});
          if(url.pathname.endsWith('/yh_records'))return new Response('[]',{status:200,headers:{'Content-Type':'application/json'}});
          throw new Error('unexpected fixture request '+url.pathname);
        };
        await hook.syncNow(true);
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const successProjection={error:hook.error,visibleText:host.textContent,lastSync:hook.lastSyncAt,syncing:hook.syncing};
        return {candidate:'sync/G39',failure,busyProjection,pausedProjection,successProjection};
      }finally{root.unmount();window.fetch=fetchBefore;localStorage.setItem('yh-sync-disabled','1');}
    }''')
    print(json.dumps(result, ensure_ascii=False))
    assert result['failure']['error'] and 'fixture network failed' in result['failure']['visibleText'], 'failed sync must remain visibly failed until success or explicit state change'
    assert result['busyProjection']['error'] and 'fixture network failed' in result['busyProjection']['visibleText'], 'a busy lease is not a successful sync'
    assert result['pausedProjection'] == {'error':'restore','control':'restore'}, 'persistent pause must take display priority'
    assert result['successProjection']['error'] is None and result['successProjection']['visibleText']=='NO_ERROR'
    assert result['successProjection']['lastSync'] and result['successProjection']['syncing'] is False
    context.close()
    browser.close()
