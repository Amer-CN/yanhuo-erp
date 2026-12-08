$ErrorActionPreference = 'Continue'
$python = 'C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe'
$root = (Get-Location).Path
$evidence = '.superpowers/sdd/2026-12-09-state-machine-release/e2e'
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
# This deploy workflow action uses a local fake backend; never inherit real sync credentials.
Remove-Item Env:SYNC_URL,Env:SYNC_KEY,Env:SYNC_LEDGER,Env:SYNC_TEST_ONLY,Env:SYNC_TEST_RUN_FILE -ErrorAction SilentlyContinue
$env:PYTHONPATH = (Join-Path $root 'scripts') + ';' + $env:PYTHONPATH
$env:SYNC_TEST_BASE = 'http://127.0.0.1:5173/'
$env:SYNC_RECOVERY_BASE = 'http://127.0.0.1:4173/'
$env:MERGE_BASE = 'http://127.0.0.1:4173/'
$env:SHEET_BASE = 'http://127.0.0.1:4173/'
$env:PAGE_RECOVERY_BASE = 'http://127.0.0.1:4173/'
$env:STABILITY_BASE = 'http://127.0.0.1:4173/'
$results=@()
$checks=@(
 @{name='check-default-sync';args=@('scripts/check-default-sync.py')},
 @{name='e2e-smoke';args=@('scripts/e2e-smoke.py')},
 @{name='e2e-sync-local-mock';args=@('scripts/e2e-sync.py')},
 @{name='e2e-offline';args=@('scripts/e2e-offline.py')},
 @{name='e2e-stability';args=@('scripts/e2e-stability.py','--base','http://127.0.0.1:4173/')},
 @{name='e2e-sync-recovery';args=@('scripts/e2e-sync-recovery.py')},
 @{name='e2e-merge';args=@('scripts/e2e-merge.py')},
 @{name='e2e-sheet-keyboard';args=@('scripts/e2e-sheet-keyboard.py')},
 @{name='e2e-page-recovery';args=@('scripts/e2e-page-recovery.py')},
 @{name='e2e-ui-edge';args=@('scripts/e2e-ui-edge.py','--base','http://127.0.0.1:4173/')},
 @{name='e2e-sync-help';args=@('scripts/e2e-sync-help.py')},
 @{name='e2e-pwa-update';args=@('scripts/e2e-update.py','--dist','dist')},
 @{name='e2e-opening-stock';args=@('scripts/e2e-opening-stock.py','--base','http://127.0.0.1:4173/')},
 @{name='a11y-observation';args=@('scripts/a11y-check.py','http://127.0.0.1:5173/'); nonBlocking=$true}
)
foreach($check in $checks){
 $log=Join-Path $evidence ($check.name+'.log')
 $started=(Get-Date).ToUniversalTime().ToString('o')
 & $python @($check.args) *> $log
 $code=$LASTEXITCODE
 $pass=($code -eq 0)
 $results += [ordered]@{name=$check.name;exitCode=$code;nonBlocking=[bool]$check.nonBlocking;passed=$pass;startedAt=$started;endedAt=(Get-Date).ToUniversalTime().ToString('o');log=$log}
 Write-Output "$($check.name) exit=$code$(if($check.nonBlocking){' (observation only)'})"
}
$summary=[ordered]@{dev='http://127.0.0.1:5173/';preview='http://127.0.0.1:4173/';syncMode='local fake Supabase only; SYNC_URL/KEY/LEDGER/TEST_ONLY removed';cases=$results;blockingFailures=@($results|Where-Object {$_.exitCode -ne 0 -and !$_.nonBlocking}|ForEach-Object name);accepted=@($results|Where-Object {$_.exitCode -ne 0 -and !$_.nonBlocking}).Count -eq 0}
$summary|ConvertTo-Json -Depth 8|Set-Content -Encoding utf8 -LiteralPath (Join-Path $evidence 'summary.json')
Write-Output "E2E accepted=$($summary.accepted), cases=$($results.Count), blockingFailures=$($summary.blockingFailures.Count)"
if(!$summary.accepted){exit 1}
exit 0
