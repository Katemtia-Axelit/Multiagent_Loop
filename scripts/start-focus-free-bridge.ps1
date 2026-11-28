$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$modeFile=Join-Path $root 'transport-mode.json'
$m=Get-Content -Raw -Encoding UTF8 -LiteralPath $modeFile|ConvertFrom-Json
if($m.mode -ne 'focus-free'){throw 'TRANSPORT_MODE_NOT_ACTIVE'}
$old=Join-Path $root 'chatgpt-bridge.pid'
if(Test-Path $old){
  $existing=[int](Get-Content -Raw $old)
  $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$existing" -ErrorAction SilentlyContinue
  if($proc -and $proc.CommandLine -like '*chatgpt-bridge.ps1*'){throw 'FOREGROUND_BRIDGE_STILL_RUNNING'}
}
$pidFile=Join-Path $root 'focus-free-bridge.pid'
if(Test-Path $pidFile){
  $existing=[int](Get-Content -Raw $pidFile)
  $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$existing" -ErrorAction SilentlyContinue
  if($proc -and $proc.CommandLine -like '*focus-free-bridge.js*'){
    [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$existing}|ConvertTo-Json -Compress
    exit
  }
}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$logs=Join-Path $root 'logs'
New-Item -Path $logs -ItemType Directory -Force|Out-Null
$p=Start-Process -FilePath $node -ArgumentList @((Join-Path $root 'focus-free-bridge.js'),'serve') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs 'focus-free-bridge.stdout.log') -RedirectStandardError (Join-Path $logs 'focus-free-bridge.stderr.log') -PassThru
Set-Content -Encoding ASCII -LiteralPath $pidFile -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='STARTED';pid=$p.Id;transport='focus-free-headless'}|ConvertTo-Json -Compress
