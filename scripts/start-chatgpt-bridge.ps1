$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$transportFile=Join-Path $root 'transport-mode.json'
if(Test-Path -LiteralPath $transportFile){
  $mode=(Get-Content -Raw -Encoding UTF8 -LiteralPath $transportFile|ConvertFrom-Json).mode
  if($mode -ne 'legacy'){
    [pscustomobject]@{ok=$false;code='FOREGROUND_BRIDGE_DISABLED_BY_TRANSPORT_MODE';mode=$mode}|ConvertTo-Json -Compress
    exit 0
  }
}
$pidFile=Join-Path $root 'chatgpt-bridge.pid'
$script=Join-Path $root 'chatgpt-bridge.ps1'
# Long-running review watchdog is separately owned and never terminates Workers.
& (Join-Path $root 'start-long-running-watch.ps1') | Out-Null
$out=Join-Path $root 'logs\chatgpt-bridge.stdout.log'
$err=Join-Path $root 'logs\chatgpt-bridge.stderr.log'
if(Test-Path -LiteralPath $pidFile){
  try{
    $old=[int](Get-Content -Raw -LiteralPath $pidFile)
    if(Get-Process -Id $old -ErrorAction SilentlyContinue){
      [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$old}|ConvertTo-Json -Compress
      exit 0
    }
  }catch{}
}
$p=Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$script) -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Set-Content -Encoding ASCII -LiteralPath $pidFile -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='STARTED';pid=$p.Id}|ConvertTo-Json -Compress
