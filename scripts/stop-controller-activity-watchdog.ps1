param([string]$Reason='User explicitly paused watchdog')
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$program=Join-Path $root 'controller-activity-watchdog.js'
$pidFile=Join-Path $root 'controller-activity-watchdog.pid'
# Pause is durable across reboots and periodic runtime-ensure invocations.
& node.exe $program pause $Reason
if($LASTEXITCODE -ne 0){throw 'WATCHDOG_PAUSE_FAILED'}
$stopped=$false
if(Test-Path -LiteralPath $pidFile){
 $stored=[int](Get-Content -LiteralPath $pidFile -Raw)
 $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$stored" -ErrorAction SilentlyContinue
 if($proc){
  if($proc.Name -ne 'node.exe' -or $proc.CommandLine -notlike '*controller-activity-watchdog.js*'){throw 'WATCHDOG_PID_REUSED_REFUSE_STOP'}
  Stop-Process -Id $stored -ErrorAction Stop
  $stopped=$true
 }
 Remove-Item -LiteralPath $pidFile -Force
}
[pscustomobject]@{ok=$true;code='WATCHDOG_PAUSED_AND_STOPPED';process_stopped=$stopped;resume_command='node controller-activity-watchdog.js resume; .\start-controller-activity-watchdog.ps1'}|ConvertTo-Json -Compress
