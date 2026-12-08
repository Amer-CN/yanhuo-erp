[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Java,
  [Parameter(Mandatory)][string]$TlaJar,
  [string]$Manifest = (Join-Path $PSScriptRoot 'matrix.json'),
  [string]$OutDir,
  [int]$TimeoutSeconds = 600,
  [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
function Refuse([string]$Message) { [Console]::Error.WriteLine($Message); exit 2 }
try { $matrix = [IO.File]::ReadAllText($Manifest) | ConvertFrom-Json } catch { Refuse "Invalid matrix JSON: $_" }
$cases = @($matrix.cases)
if ($matrix.schemaVersion -ne 1 -or $cases.Count -eq 0 -or $null -eq $cases[0]) { Refuse 'Matrix must have schemaVersion 1 and at least one case.' }
$allowedKinds = @('safety','coverage-only','source-counterexample','model-mutant','rejected-abstraction-mutant')
$seenConfigs = @{}
$inputs = @((Resolve-Path -LiteralPath $Manifest).Path, (Join-Path $PSScriptRoot 'run.ps1'), $PSCommandPath)
foreach ($case in $cases) {
  if ($case.model -notmatch '^[A-Za-z][A-Za-z0-9_]*$' -or $case.config -notmatch '^[A-Za-z][A-Za-z0-9_]*\.cfg$') { Refuse 'Model/config names must be single local basenames.' }
  if ($seenConfigs.ContainsKey($case.config)) { Refuse "Duplicate matrix config: $($case.config)" }
  $seenConfigs[$case.config] = $true
  if ($case.kind -notin $allowedKinds) { Refuse "Unclassified config: $($case.config)" }
  $modelPath = Join-Path $PSScriptRoot "$($case.model).tla"
  $cfgPath = Join-Path $PSScriptRoot $case.config
  if (!(Test-Path -LiteralPath $modelPath -PathType Leaf) -or !(Test-Path -LiteralPath $cfgPath -PathType Leaf)) { Refuse "Missing matrix model/config: $($case.config)" }
  $cfg = [IO.File]::ReadAllText($cfgPath) -replace '(?m)\\\*.*$', ''
  if ($case.kind -eq 'safety' -and $cfg -notmatch '\bINVARIANTS?\b') { Refuse "Safety case has no invariant declaration: $($case.config)" }
  if ($case.kind -in @('safety','coverage-only')) {
    if (@($case.requireActions).Count -eq 0 -or $case.expectedInvariant) { Refuse "Exhaustive case must name reachable actions, not an expected violation: $($case.config)" }
  } elseif ($case.expectedInvariant -notmatch '^[A-Za-z][A-Za-z0-9_]*$') { Refuse "Counterexample must name its exact invariant: $($case.config)" }
  $inputs += $modelPath, $cfgPath
}
$actualConfigs = @(Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.cfg' | ForEach-Object Name)
if ($actualConfigs.Count -eq 0) { Refuse 'No top-level configs discovered; refusing an empty audit.' }
$missing = @($actualConfigs | Where-Object { !$seenConfigs.ContainsKey($_) })
$extra = @($seenConfigs.Keys | Where-Object { $_ -notin $actualConfigs })
if ($missing.Count -gt 0 -or $extra.Count -gt 0) { Refuse "Matrix/config set mismatch; unregistered=$($missing -join ','); absent=$($extra -join ',')" }
$hashes = @{}
foreach ($path in ($inputs | Sort-Object -Unique)) { $hashes[$path] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
Write-Output "Validated $($cases.Count) classified configs; every exhaustive case requires action coverage."
if ($ValidateOnly) { exit 0 }
if (!(Test-Path -LiteralPath $Java -PathType Leaf) -or !(Test-Path -LiteralPath $TlaJar -PathType Leaf)) { Refuse 'Supply existing external Java executable and tla2tools JAR paths.' }
if ([string]::IsNullOrWhiteSpace($OutDir)) { $OutDir = Join-Path $PSScriptRoot ('results\audit-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)) }
$out = [IO.Path]::GetFullPath($OutDir)
if (Test-Path -LiteralPath $out) { Refuse "Use a new matrix evidence directory: $out" }
New-Item -ItemType Directory -Path $out | Out-Null
$results = @()
$pwshExe = (Get-Process -Id $PID).Path
$head = (& git rev-parse HEAD).Trim()
foreach ($case in $cases) {
  Write-Output "CHECK $($case.config) [$($case.kind)]"
  $caseOut = Join-Path $out ([IO.Path]::GetFileNameWithoutExtension($case.config))
  $runnerArgs = @('-NoProfile','-File',(Join-Path $PSScriptRoot 'run.ps1'),'-Model',$case.model,'-Config',$case.config,'-Java',$Java,'-TlaJar',$TlaJar,'-OutDir',$caseOut,'-TimeoutSeconds',[string]$TimeoutSeconds,'-Coverage')
  if ($case.expectedInvariant) { $runnerArgs += @('-ExpectViolation',$case.expectedInvariant) }
  if (@($case.requireActions).Count -gt 0) { $runnerArgs += @('-RequireActions',($case.requireActions -join ',')) }
  & $pwshExe @runnerArgs
  $code = $LASTEXITCODE
  $summaries = @(Get-ChildItem -LiteralPath $caseOut -File -Filter '*.json' -ErrorAction SilentlyContinue)
  $summary = if ($summaries.Count -eq 1) { [IO.File]::ReadAllText($summaries[0].FullName) | ConvertFrom-Json } else { $null }
  $expectedStatus = if ($case.expectedInvariant) { 'expected-counterexample' } else { 'exhaustive-success' }
  $ok = $code -eq 0 -and $null -ne $summary -and $summary.status -eq $expectedStatus -and $summary.statesGenerated -gt 0 -and $summary.distinctStates -gt 0
  $results += [pscustomobject]@{ model=$case.model; config=$case.config; kind=$case.kind; accepted=$ok; runnerExit=$code; requiredActions=@($case.requireActions); evidence=$summary }
  $results | ConvertTo-Json -Depth 9 | Set-Content -LiteralPath (Join-Path $out 'cases.json') -Encoding utf8
}
$changed = @($hashes.Keys | Where-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash -ne $hashes[$_] })
$afterConfigs = @(Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.cfg' | ForEach-Object Name)
if (@(Compare-Object ($actualConfigs | Sort-Object) ($afterConfigs | Sort-Object)).Count -gt 0) { $changed += 'top-level config set' }
$failed = @($results | Where-Object { !$_.accepted })
$final = [ordered]@{ head=$head; tlcJarSha256=(Get-FileHash -LiteralPath $TlaJar -Algorithm SHA256).Hash; caseCount=$cases.Count; acceptedCount=($cases.Count-$failed.Count); unchangedInputs=($changed.Count -eq 0); changedInputs=$changed; inputSha256=$hashes; cases=$results }
$final | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $out 'matrix-summary.json') -Encoding utf8
Write-Output "MATRIX accepted=$($cases.Count-$failed.Count)/$($cases.Count) unchanged=$($changed.Count -eq 0) summary=$out\matrix-summary.json"
if ($failed.Count -gt 0 -or $changed.Count -gt 0) { exit 1 }
exit 0
