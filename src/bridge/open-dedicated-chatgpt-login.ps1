# One-time interactive authentication only. Does not touch the user's normal Edge profile.
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
# 机器本地路径一律经 src/core/workspace-registry.json 解析，禁止硬编码。
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'core\workspace-registry.ps1')
$profile=Join-Path $root 'dedicated-chatgpt-profile'
$cfg=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'bridge-config.json') | ConvertFrom-Json
$uri=[Uri]$cfg.chat_url
if($uri.Scheme -ne 'https' -or $uri.Host -ne 'chatgpt.com'){throw 'UNEXPECTED_CHATGPT_TARGET'}
$edge=Get-ControllerToolPath 'edge'
if(!(Test-Path $edge)){throw 'EDGE_MISSING'}
New-Item -Path $profile -ItemType Directory -Force|Out-Null
# Opening a window once is needed only to authenticate this independent profile.
$p=Start-Process -FilePath $edge -ArgumentList @("--user-data-dir=`"$profile`"",'--no-first-run',$cfg.chat_url) -PassThru
[pscustomobject]@{ok=$true;code='DEDICATED_PROFILE_LOGIN_WINDOW_OPENED';pid=$p.Id;profile=$profile;instruction='Sign in to ChatGPT in this dedicated window; close it when done.'}|ConvertTo-Json -Compress
