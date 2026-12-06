[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Model,
  [Parameter(Mandatory)][string]$Config,
  [string]$Java = 'java',
  [string]$TlaJar,
  [string]$OutDir = (Join-Path $PSScriptRoot 'results\run'),
  [string]$ExpectViolation,
  [int]$TimeoutSeconds = 120,
  [switch]$Coverage,
  [string[]]$RequireActions = @()
)
$ErrorActionPreference = 'Stop'
function Fail([string]$Message) { Write-Error $Message; exit 2 }
$base = $PSScriptRoot
$modelFile = Join-Path $base "$Model.tla"
$configFile = Join-Path $base $Config
if (!(Test-Path -LiteralPath $modelFile -PathType Leaf)) { Fail "Model not found: $modelFile" }
if (!(Test-Path -LiteralPath $configFile -PathType Leaf)) { Fail "Config not found: $configFile" }
if ([string]::IsNullOrWhiteSpace($TlaJar) -or !(Test-Path -LiteralPath $TlaJar -PathType Leaf)) { Fail "TlaJar missing or not found: $TlaJar" }
if (!(Test-Path -LiteralPath $Java -PathType Leaf) -and $Java -ne 'java') { Fail "Java not found: $Java" }
$resolvedOut = [IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $resolvedOut | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$configName = [IO.Path]::GetFileNameWithoutExtension((Split-Path -Leaf $Config))
$modelName = [IO.Path]::GetFileNameWithoutExtension((Split-Path -Leaf $Model))
$raw = Join-Path $resolvedOut "$modelName-$configName-$stamp.log"
$rawStdout = "$raw.stdout.txt"; $rawStderr = "$raw.stderr.txt"
$meta = Join-Path $resolvedOut "$modelName-$configName-$stamp.json"
$versionOut = ''
$args = @('-cp', $TlaJar, 'tlc2.TLC', '-config', $configFile, '-metadir', (Join-Path $resolvedOut "meta-$stamp"))
if ($Coverage) { $args += @('-coverage','1') }
$args += "$Model.tla"
$psi = [Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $Java
$psi.WorkingDirectory = $base
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
foreach ($a in $args) { [void]$psi.ArgumentList.Add($a) }
$p = [Diagnostics.Process]::new(); $p.StartInfo = $psi
$stdout = ''; $stderr = ''; $rawExit = $null; $timedOut = $false
try {
  [void]$p.Start()
  $outTask = $p.StandardOutput.ReadToEndAsync(); $errTask = $p.StandardError.ReadToEndAsync()
  if (!$p.WaitForExit($TimeoutSeconds * 1000)) { $timedOut = $true; $p.Kill($true); $p.WaitForExit() }
  $stdout = $outTask.Result; $stderr = $errTask.Result; $rawExit = $p.ExitCode
} catch { $stderr += "`nRunner exception: $_"; $rawExit = -1 }
$combined = $stdout + "`n" + $stderr
Set-Content -LiteralPath $raw -Value ($combined) -Encoding utf8
Set-Content -LiteralPath $rawStdout -Value $stdout -Encoding utf8
Set-Content -LiteralPath $rawStderr -Value $stderr -Encoding utf8
$status = 'runtime-error'
$matchedViolation = $null
if ($timedOut) { $status = 'timeout' }
elseif ($combined -match 'Parsing or semantic analysis failed|Lexical error|Syntax error|Could not parse|Errors:|Unable to parse') { $status = 'parse-error' }
elseif ($combined -match 'Invariant ([A-Za-z0-9_]+) is violated') { $matchedViolation = $Matches[1]; $status = 'invariant-violation' }
elseif ($rawExit -eq 0 -and $combined -match 'Model checking completed\. No error has been found\.') { $status = 'exhaustive-success' }
elseif ($rawExit -eq 0) { $status = 'truncated-search' }
elseif ($combined -match 'TLC2 Version ([^\r\n]+)') { $null = $Matches[1] }
$expected = $false
$missingActions = @()
foreach ($action in ($RequireActions | ForEach-Object { $_ -split ',' })) { if ($combined -notmatch "(?m)^\s*<$([regex]::Escape($action))\b[^>]*>:\s*[0-9]*[1-9][0-9]*:[0-9]*[1-9][0-9]*\s*$") { $missingActions += $action } }
if ($missingActions.Count -gt 0 -and $status -eq 'exhaustive-success') { $status = 'missing-action-coverage' }
if ($ExpectViolation) {
  if ($status -eq 'invariant-violation' -and $matchedViolation -eq $ExpectViolation) { $expected = $true; $status = 'expected-counterexample' }
  elseif ($status -in @('exhaustive-success','invariant-violation')) { $status = 'expected-violation-mismatch' }
}
$states = $null; $distinct = $null
if ($combined -match '([0-9,]+) states generated, ([0-9,]+) distinct states found') { $states = [long]($Matches[1] -replace ',',''); $distinct = [long]($Matches[2] -replace ',','') }
$versionMatch = [regex]::Match($combined, 'TLC2 Version [^\r\n]+')
$summary = [ordered]@{ model=$Model; config=[IO.Path]::GetFileName($configFile); java=$Java; tlaJar=$TlaJar; version=$versionMatch.Value; rawExitCode=$rawExit; status=$status; timedOut=$timedOut; expectedViolation=$ExpectViolation; matchedViolation=$matchedViolation; statesGenerated=$states; distinctStates=$distinct; rawLog=$raw; stdoutLog=$rawStdout; stderrLog=$rawStderr }
$summary | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $meta -Encoding utf8
Write-Output "STATUS=$status RAW_EXIT=$rawExit STATES=$states DISTINCT=$distinct"
Write-Output "VERSION=$($versionMatch.Value)"
Write-Output "LOG=$raw SUMMARY=$meta"
if ($status -in @('exhaustive-success','expected-counterexample')) { exit 0 }
exit 1
