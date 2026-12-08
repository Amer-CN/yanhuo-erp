[CmdletBinding()]
param([Parameter(Mandatory)][string]$Java,[Parameter(Mandatory)][string]$TlaJar)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$runner = Join-Path $root 'run-matrix.ps1'
$manifest = [IO.File]::ReadAllText((Join-Path $root 'matrix.json')) | ConvertFrom-Json
$out = Join-Path $root ('results\matrix-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null
$psExe = (Get-Process -Id $PID).Path
$passed = 0
function Check([string]$Name, $Value, [int]$ExpectedExit) {
  $path = Join-Path $out "$Name.json"
  $Value | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $path -Encoding utf8
  & $psExe -NoProfile -File $runner -Manifest $path -Java $Java -TlaJar $TlaJar -ValidateOnly
  if ($LASTEXITCODE -ne $ExpectedExit) { throw "$Name expected exit $ExpectedExit; got $LASTEXITCODE" }
  $script:passed++; Write-Output "PASS matrix $Name (exit $ExpectedExit)"
}
Check 'complete-inventory' $manifest 0
Check 'empty-inventory' @{ schemaVersion=1; cases=@() } 2
Check 'duplicate-config' @{ schemaVersion=1; cases=@($manifest.cases) + @($manifest.cases[0]) } 2
Check 'missing-config' @{ schemaVersion=1; cases=@($manifest.cases | Select-Object -Skip 1) } 2
$falseSafety = [IO.File]::ReadAllText((Join-Path $root 'matrix.json')) | ConvertFrom-Json
($falseSafety.cases | Where-Object config -eq 'SessionClose_fixed_coverage.cfg').kind = 'safety'
Check 'coverage-is-not-safety' $falseSafety 2
$noActions = [IO.File]::ReadAllText((Join-Path $root 'matrix.json')) | ConvertFrom-Json
($noActions.cases | Where-Object config -eq 'SessionClose_fixed.cfg').requireActions = @()
Check 'missing-required-actions' $noActions 2
Write-Output "$passed matrix preflight self-tests passed; fixtures=$out"
exit 0
