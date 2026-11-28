$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'long-running-watch.pid'
$script=Join-Path $root 'long-running-watch.js'
$logs=Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs|Out-Null
if(Test-Path -LiteralPath $pidFile){
  try{
    $old=[int](Get-Content -Raw -LiteralPath $pidFile)
    $proc=Get-CimInstance Win32_Process -Filter "ProcessId=$old" -ErrorAction SilentlyContinue
    if($proc -and $proc.Name -eq 'node.exe' -and $proc.CommandLine -like '*long-running-watch.js*'){
      [pscustomobject]@{ok=$true;code='ALREADY_RUNNING';pid=$old}|ConvertTo-Json -Compress
      exit 0
    }
  }catch{}
}
$node=(Get-Command node.exe -ErrorAction Stop).Source
$p=Start-Process -FilePath $node -ArgumentList @($script) -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs 'long-running-watch.stdout.log') -RedirectStandardError (Join-Path $logs 'long-running-watch.stderr.log') -PassThru
Set-Content -Encoding ASCII -LiteralPath $pidFile -Value ([string]$p.Id)
[pscustomobject]@{ok=$true;code='STARTED';pid=$p.Id}|ConvertTo-Json -Compress
