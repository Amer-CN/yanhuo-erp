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
function Fail([string]$Message) { [Console]::Error.WriteLine($Message); exit 2 }
$base = $PSScriptRoot
$modelFile = Join-Path $base "$Model.tla"
$configFile = Join-Path $base $Config
if (!(Test-Path -LiteralPath $modelFile -PathType Leaf)) { Fail "Model not found: $modelFile" }
if (!(Test-Path -LiteralPath $configFile -PathType Leaf)) { Fail "Config not found: $configFile" }
# These literal switches previously hid unfinished work or disabled the entire graph.
# Reject them before launching TLC; action coverage is still required for semantic vacuity.
$configText = [IO.File]::ReadAllText($configFile) -replace '(?m)\\\*.*$', ''
if ($configText -match '(?is)\b(?:ACTION_CONSTRAINT|CONSTRAINT)\s*(?:=\s*)?\(*\s*FALSE\b') {
  Fail 'Invalid acceptance config: a constant FALSE state/action constraint disables exploration.'
}
if ($configText -match '(?is)\bCHECK_DEADLOCK\s*(?:=\s*)?FALSE\b') {
  Fail 'Invalid acceptance config: CHECK_DEADLOCK FALSE hides unfinished operations.'
}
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
$args = @("-DTLA-Library=$base", '-cp', $TlaJar, 'tlc2.TLC', '-config', (Join-Path $base $Config), '-metadir', (Join-Path $resolvedOut "meta-$stamp"))
if ($Coverage) { $args += @('-coverage','1') }
$args += "$modelName.tla"
$psi = [Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $Java
$psi.WorkingDirectory = Split-Path -Parent $modelFile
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
$versionMatch = [regex]::Match($combined, 'TLC2 Version ([^\r\n]+)')
$parseFailure = $combined -match 'Parsing or semantic analysis failed|Lexical error|Syntax error|Could not parse|Errors:|Unable to parse'
$runtimeFailure = $combined -match '(?i)\b(Fatal error|Fatal errors|[\w.]*Exception|Runtime error|TLC worker failed|interrupted|aborted|timeout|timed out|truncated)\b' -or $combined -match '(?m)^Error: (?!Invariant [A-Za-z0-9_]+ is violated\.|The behavior up to this point is:).+'
$stateMatch = [regex]::Match($combined, '(?m)^\s*([0-9,]+) states generated, ([0-9,]+) distinct states found, [0-9,]+ states left on queue\.\r?$')
$finishedMatch = [regex]::Match($combined, '(?m)^Finished in .+ at \(.+\)\s*$')
$traceComplete = $combined -match '(?s)The behavior up to this point is:.*?State 1:.*?State [0-9]+:'
$violationMatch = [regex]::Match($combined, 'Invariant ([A-Za-z0-9_]+) is violated\.')
if ($violationMatch.Success) { $matchedViolation = $violationMatch.Groups[1].Value }
if ($timedOut) { $status = 'timeout' }
elseif ($parseFailure) { $status = 'parse-error' }
elseif ($runtimeFailure) { $status = 'runtime-error' }
elseif ($ExpectViolation) {
  if ($matchedViolation -ne $ExpectViolation) { $status = 'expected-violation-mismatch' }
  elseif ($versionMatch.Value -notmatch '^TLC2 Version 2\.19\b' -or $rawExit -ne 12) { $status = 'runtime-error' }
  elseif (!$traceComplete -or !$stateMatch.Success -or !$finishedMatch.Success) { $status = 'truncated-search' }
  else { $status = 'expected-counterexample' }
}
elseif ($violationMatch.Success) { $status = 'invariant-violation' }
elseif ($rawExit -eq 0 -and $combined -match 'Model checking completed\. No error has been found\.' -and $stateMatch.Success -and $finishedMatch.Success) { $status = 'exhaustive-success' }
elseif ($rawExit -eq 0) { $status = 'truncated-search' }
$expected = $false
$missingActions = @()
foreach ($action in ($RequireActions | ForEach-Object { $_ -split ',' })) { if ($combined -notmatch "(?m)^\s*<$([regex]::Escape($action))\b[^>]*>:\s*[0-9]*[1-9][0-9]*:[0-9]*[1-9][0-9]*\s*$") { $missingActions += $action } }
if ($missingActions.Count -gt 0 -and $status -eq 'exhaustive-success') { $status = 'missing-action-coverage' }
if ($ExpectViolation -and $status -eq 'expected-counterexample') { $expected = $true }
elseif ($ExpectViolation -and $status -eq 'invariant-violation') { $status = 'expected-violation-mismatch' }
$states = $null; $distinct = $null
if ($stateMatch.Success) { $states = [long]($stateMatch.Groups[1].Value -replace ',',''); $distinct = [long]($stateMatch.Groups[2].Value -replace ',','') }
$summary = [ordered]@{ model=$Model; config=[IO.Path]::GetFileName($configFile); java=$Java; tlaJar=$TlaJar; version=$versionMatch.Value; rawExitCode=$rawExit; status=$status; timedOut=$timedOut; expectedViolation=$ExpectViolation; matchedViolation=$matchedViolation; statesGenerated=$states; distinctStates=$distinct; rawLog=$raw; stdoutLog=$rawStdout; stderrLog=$rawStderr }
$summary | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $meta -Encoding utf8
Write-Output "STATUS=$status RAW_EXIT=$rawExit STATES=$states DISTINCT=$distinct"
Write-Output "VERSION=$($versionMatch.Value)"
Write-Output "LOG=$raw SUMMARY=$meta"
if ($status -in @('exhaustive-success','expected-counterexample')) { exit 0 }
exit 1
