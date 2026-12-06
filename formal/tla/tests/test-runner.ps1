$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$runner = Join-Path $root 'run.ps1'
$java = $env:TLA_JAVA; $jar = $env:TLA_JAR
if ([string]::IsNullOrWhiteSpace($java) -or [string]::IsNullOrWhiteSpace($jar)) { throw 'Set TLA_JAVA and TLA_JAR environment variables.' }
if (!(Test-Path $java) -or !(Test-Path $jar)) { throw 'TLA_JAVA or TLA_JAR does not exist.' }
$out = Join-Path $root 'results\runner-tests'
New-Item -ItemType Directory -Force $out | Out-Null
$passed = 0
function Invoke-Runner([string[]]$Arguments) {
  $ps = Join-Path $PSHOME 'powershell.exe'
  if (!(Test-Path $ps)) { $ps = (Get-Command pwsh -ErrorAction Stop).Source }
  $quoted = @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $runner + '"')) + $Arguments
  $p = Start-Process -FilePath $ps -ArgumentList $quoted -Wait -PassThru -NoNewWindow
  return $p.ExitCode
}
function Check([string]$Name, [string[]]$Arguments) {
  $code = Invoke-Runner $Arguments
  if ($code -eq 0) { throw "Expected failure: $Name" }
  $script:passed++; Write-Output "PASS $Name (rejected, exit $code)"
}
$common = @('-Java',$java,'-TlaJar',$jar,'-OutDir',$out)
Check 'missing model' (@('-Model','MissingModel','-Config','SessionClose_fixed.cfg') + $common)
Check 'missing config' (@('-Model','SessionClose','-Config','absent.cfg') + $common)
Check 'missing jar' (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg','-TlaJar',(Join-Path $out 'missing.jar'),'-OutDir',$out))
Check 'missing Java executable' (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg','-Java',(Join-Path $out 'missing-java.exe'),'-TlaJar',$jar,'-OutDir',$out))
$badModel = Join-Path $PSScriptRoot 'Malformed.tla'
Set-Content $badModel @('---- MODULE Malformed ----','THIS IS NOT TLA','====') -Encoding utf8
$badCfg = Join-Path $PSScriptRoot 'Malformed.cfg'; Set-Content $badCfg 'SPECIFICATION Spec' -Encoding utf8
Check 'malformed TLA is not an expected counterexample' (@('-Model','tests/Malformed','-Config','tests/Malformed.cfg') + $common + @('-ExpectViolation','InvBogus'))
Check 'wrong expected invariant rejected' (@('-Model','BatchDelete','-Config','BatchDelete_buggy.cfg') + $common + @('-ExpectViolation','InvNotTheFailure'))
Check 'unreachable required action rejected' (@('-Model','BatchDelete','-Config','BatchDelete_fixed.cfg') + $common + @('-Coverage','-RequireActions','NeverReachable'))
$code = Invoke-Runner (@('-Model','SessionClose','-Config','SessionClose_fixed.cfg') + $common + @('-Coverage','-RequireActions','CloseAtomic,PatchAtomic,AddOrder'))
if ($code -ne 0) { throw "Fixed exhaustive run failed with exit $code" }; $passed++; Write-Output 'PASS successful fixed run'
$code = Invoke-Runner (@('-Model','SessionClose','-Config','SessionClose_buggy.cfg') + $common + @('-ExpectViolation','InvSummaryCoversOrders'))
if ($code -ne 0) { throw "Expected buggy invariant counterexample failed with exit $code" }; $passed++; Write-Output 'PASS expected buggy invariant'
Write-Output "$passed runner self-tests passed"
