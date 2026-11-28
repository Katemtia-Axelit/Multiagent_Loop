$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'focus-free-bridge.pid'
if(!(Test-Path $pidFile)){[pscustomobject]@{ok=$true;code='NOT_RUNNING'}|ConvertTo-Json -Compress;exit}
$id=[int](Get-Content -Raw $pidFile)
$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
if($proc -and $proc.CommandLine -like '*focus-free-bridge.js*'){Stop-Process -Id $id -ErrorAction Stop}
elseif($proc){throw 'PID_REUSED_NOT_STOPPING_UNRELATED_PROCESS'}
Remove-Item -LiteralPath $pidFile -Force
[pscustomobject]@{ok=$true;code='STOPPED';pid=$id}|ConvertTo-Json -Compress
