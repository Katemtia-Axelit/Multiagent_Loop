param([switch]$DryRun)
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
if(!(Test-Path -LiteralPath $root)){throw 'CONTROLLER_ROOT_MISSING'}
$relayScript=Join-Path $root 'start-visible-tab-relay.ps1'
$watchScript=Join-Path $root 'start-long-running-watch.ps1'
$lateScript=Join-Path $root 'start-late-handoff-watch.ps1'
$stallScript=Join-Path $root 'start-controller-activity-watchdog.ps1'
$relayStatus=$null;$watchStatus=$null;$lateStatus=$null;$stallStatus=$null
function Invoker([string]$path){
 $result=& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $path 2>&1
 if($LASTEXITCODE -ne 0){throw 'CONTROLLED_SERVICE_START_FAILED'}
 return ($result|Out-String|ConvertFrom-Json)
}
if(!$DryRun){
 $relayStatus=Invoker $relayScript
 $watchStatus=Invoker $watchScript
 $lateStatus=Invoker $lateScript
 $stallStatus=Invoker $stallScript
}
$raw=& node.exe (Join-Path $root 'visible-tab-status.js')
$state=$raw|Out-String|ConvertFrom-Json
$watchdogSettingsPath=Join-Path $root 'state\controller-watchdog\settings.json'
$stallPaused=$false
if(Test-Path $watchdogSettingsPath){try{$stallPaused=(Get-Content -Raw -Encoding UTF8 $watchdogSettingsPath|ConvertFrom-Json).paused -eq $true}catch{}}
$stallRunning=$false
$stallPidFile=Join-Path $root 'controller-activity-watchdog.pid'
if(Test-Path $stallPidFile){
 try{$stallPid=[int](Get-Content -Raw $stallPidFile);$stallProc=Get-CimInstance Win32_Process -Filter "ProcessId=$stallPid" -ErrorAction SilentlyContinue;$stallRunning=($null -ne $stallProc -and $stallProc.Name -eq 'node.exe' -and $stallProc.CommandLine -like '*controller-activity-watchdog.js*')}catch{}
}
# Isolated A/B are retired. Do not spawn their PowerShell guards on every five-minute tick.
$guardMain=& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $root 'cursor-primary-cdp-cutover.ps1') -Stage Verify 2>$null
$curA=$null;$curB=$null;$mainCursor=$null
# A/B remain null by design; retired independent profiles must never be revived here.
try{$mainCursor=$guardMain|Out-String|ConvertFrom-Json}catch{}
$report=[ordered]@{
 observed_at=[DateTime]::UtcNow.ToString('o')
 ok=($state.relay_running -and $state.watcher_running -and $state.late_handoff_watcher_running -and ($stallRunning -or $stallPaused))
 code=if($DryRun){'RUNTIME_STATUS_ONLY'}else{'SERVICES_ENSURED_NO_IDE_ACTIVATION'}
 relay=$state.relay_running
 watcher=$state.watcher_running
 late_handoff_watcher=$state.late_handoff_watcher_running
 watchdog_running=$stallRunning
 watchdog_paused=$stallPaused
 target_heartbeat=$state.target_tab_heartbeat
 queued_events=$state.pending_events
 inflight_events=$state.inflight_events
 primary_original_cursor_cdp_ready=($mainCursor -and $mainCursor.ok -eq $true)
 primary_original_cursor_pid=if($mainCursor -and $mainCursor.ok){$mainCursor.pid}else{$null}
 primary_original_cursor_cdp_port=41383
 formal_cursor_dispatch_route='MAIN_ONLY_NOT_ISOLATED_A_B'
 retired_profiles_probe_skipped=$true
 isolated_A_ready=($curA -and $curA.ok -eq $true)
 isolated_B_ready=($curB -and $curB.ok -eq $true)
 isolated_A_pid=if($curA -and $curA.ok){$curA.process_id}else{$null}
 isolated_B_pid=if($curB -and $curB.ok){$curB.process_id}else{$null}
 restarted_relay=if($relayStatus){$relayStatus.code -eq 'STARTED'}else{$false}
 restarted_watcher=if($watchStatus){$watchStatus.code -eq 'STARTED'}else{$false}
 restarted_late_handoff_watcher=if($lateStatus){$lateStatus.code -eq 'STARTED'}else{$false}
 restarted_watchdog=if($stallStatus){$stallStatus.code -eq 'WATCHDOG_STARTED'}else{$false}
 no_cursor_gui_launch=$true
}
$payload=$report|ConvertTo-Json -Compress
$health=Join-Path $root 'state\controller-runtime-health-last.json'
$tmp=$health+'.'+$PID+'.tmp'
[System.IO.File]::WriteAllText($tmp,$payload+[Environment]::NewLine)
Move-Item -LiteralPath $tmp -Destination $health -Force
Write-Output $payload
if(!$state.relay_running -or !$state.watcher_running -or !$state.late_handoff_watcher_running -or (!$stallRunning -and !$stallPaused)){exit 4}
