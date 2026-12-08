$ErrorActionPreference = 'Stop'
$evidence = '.superpowers/sdd/2026-12-09-state-machine-release'
$node = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'
$env:PATH = (Split-Path $node) + ';' + $env:PATH
$paths=@(& git ls-files -- src tests .github package.json pnpm-lock.yaml tsconfig.json vite.config.ts vitest.config.ts eslint.config.js)
$paths=@($paths | Sort-Object -Unique | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
function CaptureHashes {
 $hashes=[ordered]@{}
 foreach($p in $paths) { $hashes[$p]=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash }
 return $hashes
}
$before=CaptureHashes
$results=@()
foreach($check in @(
 @{name='pnpm lint'; args=@($pnpm,'lint'); log="$evidence/lint.log"},
 @{name='pnpm test:cov';args=@($pnpm,'test:cov');log="$evidence/test-coverage.log"},
 @{name='pnpm build';args=@($pnpm,'build');log="$evidence/build.log"}
)) {
 $start=(Get-Date).ToUniversalTime().ToString('o')
 & $node @($check.args) *> $check.log
 $code=$LASTEXITCODE
 $results+=[ordered]@{command=$check.name;exitCode=$code;startedAt=$start;endedAt=(Get-Date).ToUniversalTime().ToString('o');log=$check.log;logSha256=(Get-FileHash -LiteralPath $check.log -Algorithm SHA256).Hash}
 Write-Output "$($check.name) exit=$code"
}
$after=CaptureHashes
$changed=@($paths|Where-Object {$before[$_] -ne $after[$_]})
$result=[ordered]@{mainParent=(& git rev-parse HEAD).Trim();candidateParent=(& git rev-parse MERGE_HEAD 2>$null);inputCount=$paths.Count;inputSha256Before=$before;inputSha256After=$after;unchangedInputs=($changed.Count -eq 0);changedInputs=$changed;commands=$results;accepted=($changed.Count -eq 0 -and @($results|Where-Object {$_.exitCode -ne 0}).Count -eq 0)}
$result|ConvertTo-Json -Depth 9|Set-Content -LiteralPath "$evidence/gates.json" -Encoding utf8
Write-Output "INTEGRATION accepted=$($result.accepted) inputs=$($paths.Count) unchanged=$($result.unchangedInputs)"
if(!$result.accepted){exit 1}
exit 0
