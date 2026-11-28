$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'visible-tab-relay.pid'
if(!(Test-Path -LiteralPath $pidFile)){
 [pscustomobject]@{ok=$true;code='NOT_RUNNING'}|ConvertTo-Json -Compress;exit
}
$storedId=[int](Get-Content -Raw -LiteralPath $pidFile)
$proc=Get-CimInstance Win32_Process -Filter "ProcessId=$storedId" -ErrorAction SilentlyContinue
if($proc -and $proc.Name -ne 'node.exe'){throw 'PID_REUSED_UNRELATED_PROCESS'}
if($proc -and $proc.CommandLine -notlike '*visible-tab-relay.js*'){throw 'PID_COMMAND_MISMATCH'}
if($proc){Stop-Process -Id $storedId -ErrorAction Stop}
Remove-Item -LiteralPath $pidFile -Force
[pscustomobject]@{ok=$true;code='RELAY_STOPPED';pid=$storedId}|ConvertTo-Json -Compress
