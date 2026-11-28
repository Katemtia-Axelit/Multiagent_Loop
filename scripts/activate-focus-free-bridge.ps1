# Explicit, rollback-capable cutover after dedicated browser profile sign-in.
# This script is NOT run automatically by the staging installation.
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$node=(Get-Command node.exe -ErrorAction Stop).Source
$bridge=Join-Path $root 'focus-free-bridge.js'
$modePath=Join-Path $root 'transport-mode.json'
$probeText=& $node $bridge 'auth-probe' 2>&1
if($LASTEXITCODE -ne 0){throw ('AUTH_PROBE_FAILED: '+($probeText -join ' '))}
$probe=($probeText|Select-Object -Last 1)|ConvertFrom-Json
if($probe.code -ne 'READY' -or !$probe.url_match -or !$probe.editor_available){throw ('DEDICATED_PROFILE_NOT_READY: '+$probe.code)}
$inflight=Join-Path $root 'events\inflight'
if(@(Get-ChildItem -File -LiteralPath $inflight -Filter '*.json' -ErrorAction SilentlyContinue).Count -ne 0){
  throw 'AMBIGUOUS_INFLIGHT_EVENT_NEEDS_RECONCILIATION'
}
$original=Get-Content -Raw -Encoding UTF8 -LiteralPath $modePath
$switched=$false
try{
  & (Join-Path $root 'stop-chatgpt-bridge.ps1')|Out-Null
  if(@(Get-ChildItem -File -LiteralPath $inflight -Filter '*.json' -ErrorAction SilentlyContinue).Count -ne 0){
    throw 'INFLIGHT_AFTER_LEGACY_STOP'
  }
  $config=$original|ConvertFrom-Json
  $config.mode='focus-free'
  [System.IO.File]::WriteAllText($modePath,($config|ConvertTo-Json -Depth 5),[System.Text.UTF8Encoding]::new($false))
  $result=& (Join-Path $root 'start-focus-free-bridge.ps1')|Select-Object -Last 1|ConvertFrom-Json
  if(!$result.ok){throw 'FOCUS_FREE_START_FAILED'}
  $switched=$true
  [pscustomobject]@{ok=$true;code='CUTOVER_COMPLETE';transport='focus-free';pid=$result.pid}|ConvertTo-Json -Compress
}finally{
  if(-not $switched){
    [System.IO.File]::WriteAllText($modePath,$original,[System.Text.UTF8Encoding]::new($false))
    & (Join-Path $root 'start-chatgpt-bridge.ps1')|Out-Null
  }
}
