$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'late-handoff-watch.pid'
$program=Join-Path $root 'late-handoff-reconciler.js'
$logs=Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs|Out-Null
if(Test-Path -LiteralPath $pidFile){
 $stored=[int](Get-Content -LiteralPath $pidFile -Raw)
 $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$stored" -ErrorAction SilentlyContinue
 if($proc -and $proc.Name -eq 'node.exe' -and $proc.CommandLine -like '*late-handoff-reconciler.js*'){
  [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$stored}|ConvertTo-Json -Compress
  exit
 }
 if($proc){throw 'LATE_WATCH_PID_REUSED_REFUSE_OVERWRITE'}
}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$stdoutLog=Join-Path $logs "late-handoff-watch.$stamp.stdout.log"
$stderrLog=Join-Path $logs "late-handoff-watch.$stamp.stderr.log"
$p=Start-Process -FilePath $node -ArgumentList @($program,'--serve') -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog
Set-Content -LiteralPath $pidFile -Encoding ASCII -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='STARTED';pid=$p.Id;stdout_log=$stdoutLog;stderr_log=$stderrLog}|ConvertTo-Json -Compress
