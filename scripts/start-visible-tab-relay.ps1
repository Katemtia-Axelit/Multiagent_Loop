$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'visible-tab-relay.pid'
$program=Join-Path $root 'visible-tab-relay.js'
$logs=Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs|Out-Null
# Reconcile a listening relay by verified port/process identity before creating another.
# A stale pid file must never cause a second instance to fail EADDRINUSE and overwrite the healthy PID.
$listener=Get-NetTCPConnection -LocalPort 37951 -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq '127.0.0.1' } | Select-Object -First 1
if($listener){
  $ownerProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction SilentlyContinue
  if(!$ownerProcess -or $ownerProcess.Name -ne 'node.exe' -or $ownerProcess.CommandLine -notlike '*controller-loop\visible-tab-relay.js*'){
    throw 'RELAY_PORT_OWNED_BY_OTHER_PROCESS'
  }
  Set-Content -LiteralPath $pidFile -Encoding ASCII -Value ([string]$listener.OwningProcess)
  [pscustomobject]@{ok=$true;code='ALREADY_RUNNING_PORT_VERIFIED';pid=$listener.OwningProcess}|ConvertTo-Json -Compress
  exit 0
}
if(Test-Path $pidFile){
  $pidValue=[int](Get-Content -Raw $pidFile)
  $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$pidValue" -ErrorAction SilentlyContinue
  if($proc -and $proc.CommandLine -like '*visible-tab-relay.js*'){
    [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$pidValue}|ConvertTo-Json -Compress
    exit
  }
}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$p=Start-Process -FilePath $node -ArgumentList @($program) -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs 'visible-tab-relay.stdout.log') -RedirectStandardError (Join-Path $logs 'visible-tab-relay.stderr.log')
Set-Content -Encoding ASCII -LiteralPath $pidFile -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='STARTED';pid=$p.Id}|ConvertTo-Json -Compress
