$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$modeFile=Join-Path $root 'transport-mode.json'
$mode=Get-Content -Raw -Encoding UTF8 $modeFile|ConvertFrom-Json
$mode.mode='legacy'
[IO.File]::WriteAllText($modeFile,($mode|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
$r=& (Join-Path $root 'start-chatgpt-bridge.ps1')|Select-Object -Last 1|ConvertFrom-Json
if(!$r.ok){throw 'ROLLBACK_START_FAILED'}
[pscustomobject]@{ok=$true;code='LEGACY_BRIDGE_RESTORED';pid=$r.pid}|ConvertTo-Json -Compress
