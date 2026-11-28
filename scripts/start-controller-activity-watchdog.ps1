$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$exe=Join-Path $root 'controller-activity-watchdog.js'
$pidFile=Join-Path $root 'controller-activity-watchdog.pid'
$stateFile=Join-Path $root 'state\controller-watchdog\settings.json'
$logs=Join-Path $root 'logs'
if(!(Test-Path -LiteralPath $exe)){throw 'WATCHDOG_SOURCE_MISSING'}
if(Test-Path $stateFile){
 $settings=Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8|ConvertFrom-Json
 if($settings.paused -eq $true){
  [pscustomobject]@{ok=$true;code='PAUSED_NO_AUTOSTART';reason=$settings.reason}|ConvertTo-Json -Compress
  exit 0
 }
}
if(Test-Path $pidFile){
 $pidValue=[int](Get-Content -LiteralPath $pidFile -Raw)
 $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
 if($proc){
  if($proc.Name -ne 'node.exe' -or $proc.CommandLine -notlike '*controller-activity-watchdog.js*'){
   throw 'WATCHDOG_PID_REUSED_REFUSE_OVERWRITE'
  }
  [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$pidValue}|ConvertTo-Json -Compress
  exit 0
 }
}
New-Item -ItemType Directory -Force -Path $logs|Out-Null
$node=(Get-Command node.exe -ErrorAction Stop).Source
$p=Start-Process -FilePath $node -ArgumentList @($exe,'serve') -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs 'controller-activity-watchdog.stdout.log') -RedirectStandardError (Join-Path $logs 'controller-activity-watchdog.stderr.log')
Set-Content -LiteralPath $pidFile -Encoding ASCII -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='WATCHDOG_STARTED';pid=$p.Id;poll_seconds=60;stale_minutes=5}|ConvertTo-Json -Compress
