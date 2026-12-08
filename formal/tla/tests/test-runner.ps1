$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$runner = Join-Path $root 'run.ps1'
$java = $env:TLA_JAVA; $jar = $env:TLA_JAR
if ([string]::IsNullOrWhiteSpace($java) -or [string]::IsNullOrWhiteSpace($jar)) { throw 'Set TLA_JAVA and TLA_JAR environment variables.' }
if (!(Test-Path $java) -or !(Test-Path $jar)) { throw 'TLA_JAVA or TLA_JAR does not exist.' }
$out = Join-Path $root ('results\runner-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $out | Out-Null
$fakeOut = Join-Path $out 'fake-classes'; New-Item -ItemType Directory -Force $fakeOut | Out-Null
& (Get-Command javac -ErrorAction Stop).Source -d $fakeOut (Join-Path $PSScriptRoot 'FakeTLC.java')
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile the synthetic TLC test double.' }
$fakeJar = Join-Path $out 'fake-tlc.jar'
& (Get-Command jar -ErrorAction Stop).Source --create --file $fakeJar -C $fakeOut .
if ($LASTEXITCODE -ne 0) { throw 'Failed to package the synthetic TLC test double.' }
$passed = 0
function Invoke-Runner([string[]]$Arguments) {
  $ps = Join-Path $PSHOME 'powershell.exe'
  if (!(Test-Path $ps)) { $ps = (Get-Command pwsh -ErrorAction Stop).Source }
  $quoted = @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $runner + '"')) + $Arguments
  $p = Start-Process -FilePath $ps -ArgumentList $quoted -Wait -PassThru -NoNewWindow
  return $p.ExitCode
}
function Check([string]$Name, [string[]]$Arguments, [string]$ExpectedStatus = '') {
  $code = Invoke-Runner $Arguments
  if ($ExpectedStatus) {
    $summaryFile = Get-ChildItem -LiteralPath $out -Filter '*.json' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $summary = [IO.File]::ReadAllText($summaryFile.FullName) | ConvertFrom-Json
    if ($summary.status -ne $ExpectedStatus) { throw "$Name expected status $ExpectedStatus; got $($summary.status)" }
  }
  if ($code -eq 0) { throw "Expected failure: $Name" }
  $script:passed++; Write-Output "PASS $Name (exit $code, status $ExpectedStatus)"
}
function CheckPreflight([string]$Name, [string[]]$Arguments) {
  $code = Invoke-Runner $Arguments
  if ($code -ne 2) { throw "$Name should be rejected by config preflight with exit 2; got $code" }
  if ((Get-ChildItem -LiteralPath $out -Filter '*.json' -File).Count -ne 0) {
    throw "$Name launched TLC and wrote run metadata instead of failing preflight"
  }
  $script:passed++; Write-Output "PASS $Name (preflight exit 2; no TLC metadata)"
}
$common = @('-Java',$java,'-TlaJar',$jar,'-OutDir',$out)
CheckPreflight 'reject globally disabled deadlock checks' (@('-Model','tests/ExhaustedPatch','-Config','tests/DisabledDeadlock.cfg') + $common)
CheckPreflight 'reject constant false action constraint' (@('-Model','tests/ExhaustedPatch','-Config','tests/DisabledActions.cfg') + $common)
Check 'missing model' (@('-Model','MissingModel','-Config','SessionClose_fixed.cfg') + $common)
Check 'missing config' (@('-Model','SessionClose','-Config','absent.cfg') + $common)
Check 'missing jar' (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg','-TlaJar',(Join-Path $out 'missing.jar'),'-OutDir',$out))
Check 'missing Java executable' (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg','-Java',(Join-Path $out 'missing-java.exe'),'-TlaJar',$jar,'-OutDir',$out))
$badModel = Join-Path $PSScriptRoot 'Malformed.tla'
Set-Content $badModel @('---- MODULE Malformed ----','THIS IS NOT TLA','====') -Encoding utf8
$badCfg = Join-Path $PSScriptRoot 'Malformed.cfg'; Set-Content $badCfg 'SPECIFICATION Spec' -Encoding utf8
Check 'malformed TLA is not an expected counterexample' (@('-Model','tests/Malformed','-Config','tests/Malformed.cfg') + $common + @('-ExpectViolation','InvBogus'))
Check 'wrong expected invariant rejected' (@('-Model','BatchDelete','-Config','BatchDelete_buggy.cfg') + $common + @('-ExpectViolation','InvNotTheFailure'))
Check 'disabled real action rejected by coverage gate' (@('-Model','BatchDelete','-Config','BatchDelete_fixed.cfg') + $common + @('-Coverage','-RequireActions','DeleteCheck')) 'missing-action-coverage'
$coverageFile = Get-ChildItem -LiteralPath $out -Filter 'BatchDelete-BatchDelete_fixed-*.log' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ([IO.File]::ReadAllText($coverageFile.FullName) -notmatch '<DeleteCheck\b[^>]*>: 0:0') { throw 'Disabled DeleteCheck action was not present with zero coverage.' }
$code = Invoke-Runner (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg') + $common + @('-Coverage','-RequireActions','CloseAtomic,PatchAtomic,AddOrder'))
if ($code -ne 0) { throw "Fixed exhaustive run failed with exit $code" }; $passed++; Write-Output 'PASS successful fixed run'
$code = Invoke-Runner (@('-Model','SessionClose','-Config','SessionClose_buggy.cfg') + $common + @('-ExpectViolation','InvSummaryCoversOrders'))
if ($code -ne 0) { throw "Expected buggy invariant counterexample failed with exit $code" }; $passed++; Write-Output 'PASS expected buggy invariant'
$code = Invoke-Runner (@('-Model','tests/ExhaustedPatch','-Config','tests/ExhaustedPatch_buggy.cfg') + $common)
if ($code -eq 0) { throw 'Expected the legacy exhausted PatchRead to deadlock.' }
$summaryFile = Get-ChildItem -LiteralPath $out -Filter 'ExhaustedPatch-ExhaustedPatch_buggy-*.json' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$summary = [IO.File]::ReadAllText($summaryFile.FullName) | ConvertFrom-Json
$legacyLog = [IO.File]::ReadAllText($summary.rawLog)
if ($summary.status -ne 'runtime-error' -or $legacyLog -notmatch 'PatchReadLegacy' -or $legacyLog -notmatch 'phase = "patching"') { throw 'Legacy exhausted patch trace did not reach the stuck patching phase.' }
$passed++; Write-Output 'PASS legacy exhausted patch enters stuck patching'
$code = Invoke-Runner (@('-Model','tests/ExhaustedPatch','-Config','tests/ExhaustedPatch_fixed.cfg') + $common)
if ($code -ne 0) { throw 'Guarded exhausted patch should complete.' }; $passed++; Write-Output 'PASS guarded exhausted patch terminal'
foreach ($case in @(@('runtime','runtime-error'), @('truncated','truncated-search'), @('wrong-exit','runtime-error'))) {
  $env:TLC_TEST_MODE = $case[0]
  Check "synthetic invariant followed by $($case[0])" (@('-Model','SessionClose','-Config','SessionClose_buggy.cfg','-Java',$java,'-TlaJar',$fakeJar,'-OutDir',$out,'-ExpectViolation','InvSummaryCoversOrders')) $case[1]
}
Remove-Item Env:TLC_TEST_MODE
Write-Output "$passed runner self-tests passed; evidence kept at $out"
