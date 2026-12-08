"""Read-only Pages rollout check. Fresh context; sync disabled, service workers and all non-Pages requests blocked."""
import argparse
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

parser=argparse.ArgumentParser()
parser.add_argument('--sha',required=True)
parser.add_argument('--label',required=True)
args=parser.parse_args()
if not re.fullmatch(r'[a-f0-9]{40}',args.sha):parser.error('sha must be an exact 40-hex commit')
if not re.fullmatch(r'[a-z0-9-]+',args.label):parser.error('label must be local basename-safe')
base='https://amer-cn.github.io/yanhuo-erp/'
expected=args.sha[:8]
output=Path(__file__).resolve().parent
result={'url':base,'expectedCommit':args.sha,'expectedBuild':expected,'checkedAt':datetime.now(timezone.utc).isoformat(),'freshNonpersistentContext':True,'syncDisabledBeforeBootstrap':True,'serviceWorkers':'block','checks':[]}
errors=[];blocked=[];responses=[]
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True)
 context=browser.new_context(viewport={'width':390,'height':844},locale='zh-CN',timezone_id='Asia/Shanghai',service_workers='block')
 context.add_init_script("localStorage.setItem('yh-sync-disabled','1')")
 def guard(route):
  u=urlsplit(route.request.url)
  if u.scheme=='https' and u.hostname=='amer-cn.github.io' and u.port in (None,443) and u.path.startswith('/yanhuo-erp/') and '/rest/v1/' not in u.path:
   route.continue_()
  else:
   blocked.append({'url':route.request.url,'method':route.request.method})
   route.abort()
 context.route('**/*',guard)
 page=context.new_page()
 page.on('pageerror',lambda e:errors.append(str(e)))
 page.on('response',lambda r:responses.append({'url':r.url,'status':r.status}) if urlsplit(r.url).hostname=='amer-cn.github.io' else None)
 try:
  response=page.goto(base+'?deploy-check='+expected,wait_until='domcontentloaded',timeout=45000)
  page.get_by_role('button',name='记一笔',exact=True).last.wait_for(timeout=25000)
  result['title']=page.title();result['indexStatus']=response.status if response else None
  result['checks'].append({'name':'public app home mounts','passed':page.get_by_role('button',name='记一笔',exact=True).count()>0 and result['indexStatus']==200})
  page.get_by_role('button',name='更多',exact=True).click()
  page.locator('.list-item',has_text='设置与同步').click()
  build=page.locator('p').filter(has_text=re.compile(r'当前构建：')).inner_text(timeout=15000).strip()
  result['renderedBuildText']=build
  result['checks'].append({'name':'settings build matches deployed commit','passed':build=='当前构建：'+expected})
  result['syncDisabled']=page.evaluate("localStorage.getItem('yh-sync-disabled')")
  result['checks'].append({'name':'cloud sync disabled throughout verification','passed':result['syncDisabled']=='1'})
  shot=output/f'pages-{args.label}.png'
  page.screenshot(path=str(shot),full_page=True)
  result['screenshot']=str(shot)
  result['screenshotSha256']=hashlib.sha256(shot.read_bytes()).hexdigest()
 except Exception as exc:
  result['verificationError']={'type':type(exc).__name__,'message':str(exc)}
 finally:
  context.close();browser.close()
result['pageErrors']=errors
result['blockedNonPagesRequests']=blocked
result['staticResponses']=responses
result['checks'].append({'name':'no page errors or attempted external requests','passed':not errors and not blocked})
result['passed']=bool(result['checks']) and all(c['passed'] for c in result['checks']) and 'verificationError' not in result
out=output/f'pages-{args.label}.json'
out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
raise SystemExit(0 if result['passed'] else 1)
