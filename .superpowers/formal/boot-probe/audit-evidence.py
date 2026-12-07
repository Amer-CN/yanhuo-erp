"""Read only the browser's recorded native-IDB evidence and emit a bounded digest."""
import json
from pathlib import Path
P=Path(__file__).resolve().parent
summary=json.loads((P/'summary.json').read_text(encoding='utf-8'))
out={'runId':summary['runId'],'sourceHashesStable':summary['sourceHashesStable'],'cases':[]}
assert len(summary['results'])==7
for result in summary['results']:
    d=json.loads((P/(result['name']+'.json')).read_text(encoding='utf-8'))
    assert d['status']=='observed' and not d['pageErrors'] and not d['nonloopback']
    assert not any('hot updated' in s or 'page reload' in s for s in d['viteEvents'])
    events=d['events']
    row={'name':d['name'],'outcome':d['outcome'],'nativeEvents':[{k:e[k] for k in ['seq','type','name','version','oldVersion','newVersion','store'] if k in e} for e in events if e['type'] in ['open-request','upgrade','backup-write-committed','business-write-request']]}
    if d['kind']=='seed':
        c=d['call']; before=c['before']['rows']; after=c['insideAfter']['rows']
        for store in ['adjustments','batches','conflicts','lines','orders','remoteOrderUndo','remotePendingLines','sessions']:
            assert before[store]==after[store]==c['after']['rows'][store]==[]
        assert len(after['products'])==8 and len(after['outbox'])==8
        assert all(after[s]==c['after']['rows'][s] for s in ['products','settings','outbox'])
        row.update({'businessBefore':{s:len(v) for s,v in before.items()},'businessDuring':{s:len(v) for s,v in after.items()},'gateError':c['gateError'],'seedError':c['error'],'seedResult':c['result'],'maintenanceDuring':after['syncMeta'][0]['maintenance'],'maintenanceAfter':c['after']['rows']['syncMeta'][0]['maintenance']})
    else:
        snaps=d['backup']['rows'].get('snapshots',[])
        row.update({'nativeBefore':d['fixture']['source']['version'],'nativeAfter':d['after']['version'],'call':d.get('call'),'snapshots':[{'id':s['id'],'reason':s['reason'],'schemaVersion':s['schemaVersion'],'productName':s['file']['data']['products'][0]['name'],'orderTotalFen':s['file']['data']['orders'][0]['totalFen'],'lineAmountFen':s['file']['data']['lines'][0]['amountFen'],'sessionCount':len(s['file']['data']['sessions'])} for s in snaps]})
        if d['migrationRequired'] and d['kind']=='app':
            commits=[e['seq'] for e in events if e['type']=='backup-write-committed']
            upgrades=[e['seq'] for e in events if e['type']=='upgrade' and e['name']=='yanhuo-erp' and e['newVersion']==80]
            writes=[e['seq'] for e in events if e['type']=='business-write-request']
            assert commits and upgrades and writes and max(commits)<min(upgrades)<min(writes)
            row['backupCommittedBeforeUpgradeAndMigration']=True
    out['cases'].append(row)
assert all(c['contextClosed'] for c in summary['cleanup']) and summary['browserClosed']
out['cleanup']={'contextsClosed':len(summary['cleanup']),'browserClosed':True}
(P/'evidence-digest.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'verifiedCases':len(out['cases']),'sourceHashesStable':summary['sourceHashesStable'],'contextsClosed':len(summary['cleanup']),'browserClosed':True},ensure_ascii=False))
