$ErrorActionPreference = 'Stop'
$evidence = '.superpowers/sdd/2026-12-08-state-machine-followup'
$node = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = 'C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'
$python = 'C:\Users\Admin\AppData\Local\Programs\Python\Python310\python.exe'
$env:PATH = (Split-Path $node) + ';' + $env:PATH
$startedAt = (Get-Date).ToUniversalTime().ToString('o')
$paths = @(& git ls-files -- src tests) + @('tests/sync-error-fallback-audit.test.ts', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'vite.config.ts', 'vitest.config.ts', "$evidence/task-extra-C6-acceptance.py", "$evidence/task-extra-C6-review-count.py", "$evidence/browser-harness.html")
$paths += "$evidence/verify-delivery.ps1"
$paths = @($paths | Sort-Object -Unique | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
function InputHashes {
  $result = [ordered]@{}
  foreach ($path in $paths) { $result[$path] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
  return $result
}
$before = InputHashes
$results = @()
$checks = @(
  @{ name='pnpm test'; log="$evidence/delivery-test.log"; exe=$node; args=@($pnpm,'test') },
  @{ name='pnpm build'; log="$evidence/delivery-build.log"; exe=$node; args=@($pnpm,'build') },
  @{ name='C6 actual native list failure/retry/empty'; log="$evidence/delivery-c6-list.log"; exe=$python; args=@("$evidence/task-extra-C6-acceptance.py",'--label','bound-delivery') },
  @{ name='C6 actual native count pending/abort/retry'; log="$evidence/delivery-c6-count.log"; exe=$python; args=@("$evidence/task-extra-C6-review-count.py") }
)
Remove-Item Env:C6_SETTINGS_BASELINE_FILE,Env:C6_SETTINGS_IMPORT_PATH,Env:C6_REVIEW_SETTINGS_PATH,Env:C6_EXPECT_PENDING_ACTION -ErrorAction SilentlyContinue
$env:C6_REVIEW_BASE='http://127.0.0.1:5181'
$env:C6_REVIEW_LABEL='bound-delivery'
foreach ($check in $checks) {
  $begin = (Get-Date).ToUniversalTime().ToString('o')
  & $check.exe @($check.args) *> $check.log
  $code = $LASTEXITCODE
  $results += [ordered]@{ command=$check.name; executable=$check.exe; arguments=$check.args; startedAt=$begin; endedAt=(Get-Date).ToUniversalTime().ToString('o'); exitCode=$code; log=$check.log; logSha256=(Get-FileHash -LiteralPath $check.log -Algorithm SHA256).Hash }
  Write-Output "$($check.name) exit=$code"
}
$after = InputHashes
$changes = @($before.Keys | Where-Object { $before[$_] -ne $after[$_] })
$matrixPath="$evidence/final-tlc-matrix/matrix-summary.json"
$matrix=Get-Content -LiteralPath $matrixPath -Raw | ConvertFrom-Json
$matrixChanges=@($matrix.inputSha256.PSObject.Properties | Where-Object { (Get-FileHash -LiteralPath $_.Name -Algorithm SHA256).Hash -ne $_.Value } | ForEach-Object Name)
$summary=[ordered]@{
  startedAt=$startedAt; endedAt=(Get-Date).ToUniversalTime().ToString('o'); head=(& git rev-parse HEAD).Trim(); runtimeInputCount=$paths.Count;
  inputSha256Before=$before; inputSha256After=$after; unchangedRuntimeInputs=($changes.Count -eq 0); changedRuntimeInputs=$changes;
  commands=$results;
  matrix=[ordered]@{ path=$matrixPath; sha256=(Get-FileHash -LiteralPath $matrixPath -Algorithm SHA256).Hash; recordedHead=$matrix.head; caseCount=$matrix.caseCount; acceptedCount=$matrix.acceptedCount; unchangedDuringTlc=$matrix.unchangedInputs; currentInputMatch=($matrixChanges.Count -eq 0); mismatches=$matrixChanges; note='Matrix is a prior full TLC execution on unchanged formal inputs; runtime source is bound to commands above, not proved by this matrix.' };
  accepted=(@($results | Where-Object { $_.exitCode -ne 0 }).Count -eq 0 -and $changes.Count -eq 0 -and $matrixChanges.Count -eq 0 -and $matrix.acceptedCount -eq $matrix.caseCount)
}
$summary | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 -LiteralPath "$evidence/final-verification.json"
$after | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 -LiteralPath "$evidence/task-final-source-sha256.json"
Write-Output "DELIVERY accepted=$($summary.accepted) runtimeInputs=$($paths.Count) unchanged=$($summary.unchangedRuntimeInputs) matrix=$($matrix.acceptedCount)/$($matrix.caseCount) currentFormalInputs=$($summary.matrix.currentInputMatch)"
if (!$summary.accepted) { exit 1 }
exit 0
