$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$modeFile=Join-Path $root 'transport-mode.json'
$inflight=Join-Path $root 'events\inflight'
$seenFile=Join-Path $root 'state\visible-extension\last-tab-observed.json'
if(!(Test-Path $seenFile)){throw 'EDGE_EXTENSION_NOT_OBSERVED'}
$seen=Get-Content -Raw -Encoding UTF8 $seenFile|ConvertFrom-Json
if(!$seen.target_matched -or [DateTime]::UtcNow.Subtract([DateTime]::Parse([string]$seen.observed_at).ToUniversalTime()).TotalSeconds -gt 120){throw 'EXTENSION_HEARTBEAT_STALE'}
if(@(Get-ChildItem -LiteralPath $inflight -File -Filter '*.json' -ErrorAction SilentlyContinue).Count -gt 0){throw 'AMBIGUOUS_INFLIGHT_NEEDS_REVIEW'}
$key=(Get-Content -Raw -Encoding UTF8 (Join-Path $root 'visible-tab-secret.json')|ConvertFrom-Json).key
$health=Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:37951/v1/health' -Headers @{'x-controller-key'=$key} -ContentType 'application/json' -Body '{}' -TimeoutSec 4
if(!$health.ok){throw 'VISIBLE_RELAY_UNHEALTHY'}
$old=Get-Content -Raw -Encoding UTF8 $modeFile
$success=$false
try{
  & (Join-Path $root 'stop-chatgpt-bridge.ps1') | Out-Null
  if(@(Get-ChildItem -LiteralPath $inflight -File -Filter '*.json' -ErrorAction SilentlyContinue).Count -gt 0){throw 'INFLIGHT_AFTER_STOP'}
  $mode=$old|ConvertFrom-Json
  $mode.mode='visible-extension'
  [IO.File]::WriteAllText($modeFile,($mode|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
  $health=Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:37951/v1/health' -Headers @{'x-controller-key'=$key} -ContentType 'application/json' -Body '{}' -TimeoutSec 4
  if($health.mode -ne 'visible-extension'){throw 'MODE_NOT_ACTIVE'}
  $success=$true
  [pscustomobject]@{ok=$true;code='VISIBLE_EXTENSION_ACTIVATED';ui='existing Edge and ChatGPT tab';foreground_required=$false}|ConvertTo-Json -Compress
}finally{
 if(!$success){
   [IO.File]::WriteAllText($modeFile,$old,[Text.UTF8Encoding]::new($false))
   & (Join-Path $root 'start-chatgpt-bridge.ps1')|Out-Null
 }
}
