$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$pidFile=Join-Path $root 'chatgpt-bridge.pid'
if(-not (Test-Path -LiteralPath $pidFile)){ [pscustomobject]@{ok=$true;code='NOT_RUNNING'}|ConvertTo-Json -Compress; exit 0 }
$pidValue=[int](Get-Content -Raw -LiteralPath $pidFile)
$p=Get-Process -Id $pidValue -ErrorAction SilentlyContinue
if($p){ Stop-Process -Id $pidValue -Force }
Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
[pscustomobject]@{ok=$true;code='STOPPED';pid=$pidValue}|ConvertTo-Json -Compress
