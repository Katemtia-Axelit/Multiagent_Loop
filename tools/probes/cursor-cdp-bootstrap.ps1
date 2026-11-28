param(
 [ValidateSet('A','B')][string]$Slot='A',
 [switch]$Launch
)
$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$exe='D:\Axelit\cursor\Cursor.exe'
$spec=if($Slot -eq 'A'){@{name='scratch-cursor-focusfree';profile='cursor-cdp-isolated-profile';port=41381}}else{@{name='scratch-cursor-focusfree-2';profile='cursor-cdp-isolated-profile-B';port=41382}}
$workspace=Join-Path $root $spec.name
$profile=Join-Path $root $spec.profile
$port=[int]$spec.port
$guard=Join-Path $root 'cursor-cdp-os-guard.ps1'
Add-Type @'
using System;using System.Runtime.InteropServices;
public static class CursorBootstrapNative {
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]public static extern bool ShowWindowAsync(IntPtr hwnd,int nCmdShow);
}
'@
function Guard {
 $lines= & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $guard -Workspace $workspace -ProfilePath $profile -Port $port 2>$null
 try{return ($lines | Select-Object -Last 1 | ConvertFrom-Json)}catch{return $null}
}
if(!(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'CURSOR_EXECUTABLE_NOT_FOUND'}
if(!(Test-Path -LiteralPath $workspace -PathType Container)){throw 'SAFE_WORKSPACE_NOT_FOUND'}
if(!(Test-Path -LiteralPath $profile -PathType Container)){New-Item -ItemType Directory -Path $profile -Force|Out-Null}
$ready=Guard
if($ready -and $ready.ok){
 @{ok=$true;code='ALREADY_RUNNING';slot=$Slot;pid=$ready.process_id;port=$port;no_launch=$true}|ConvertTo-Json -Compress
 exit 0
}
if(!$Launch){
 @{ok=$false;code='ISOLATED_CURSOR_NOT_READY_LAUNCH_DISABLED';slot=$Slot;guard_code=$ready.code;port=$port}|ConvertTo-Json -Compress
 exit 3
}
$listeners=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
if($listeners.Count -gt 0){throw 'PORT_IN_USE_REFUSE_REBIND'}
# An unexpected preexisting isolated process must be reconciled, never duplicated.
$existing=@(Get-CimInstance Win32_Process -Filter "name = 'Cursor.exe'"|Where-Object{
 $_.CommandLine -notmatch '--type=' -and $_.CommandLine -match [regex]::Escape($profile)
})
if($existing.Count -gt 0){throw 'PROFILE_PROCESS_EXISTS_REFUSE_DUPLICATION'}
$foregroundBefore=[CursorBootstrapNative]::GetForegroundWindow()
$arg=@('--user-data-dir='+$profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+$port,
 '--no-first-run','--new-window',('"'+$workspace+'"'))
$started=Start-Process -FilePath $exe -ArgumentList $arg -WindowStyle Minimized -PassThru
$deadline=(Get-Date).AddSeconds(42)
$result=$null
while((Get-Date) -lt $deadline){
 Start-Sleep -Milliseconds 500
 $p=Get-Process -Id $started.Id -ErrorAction SilentlyContinue
 if($p -and $p.MainWindowHandle -ne 0){
   $null=[CursorBootstrapNative]::ShowWindowAsync([IntPtr]$p.MainWindowHandle,6)
 }
 $result=Guard
 if($result -and $result.ok){break}
}
$foregroundAfter=[CursorBootstrapNative]::GetForegroundWindow()
@{
 ok=($result -and $result.ok -eq $true)
 code=if($result -and $result.ok){'ISOLATED_CDP_STARTED_VERIFIED'}else{'STARTUP_NOT_VERIFIED'}
 slot=$Slot;port=$port
 pid=if($result){$result.process_id}else{$started.Id}
 foreground_unchanged_at_end=($foregroundBefore -eq $foregroundAfter)
 setup_may_take_focus=$true
 guard_code=if($result){$result.code}else{'NO_GUARD_RESULT'}
 no_production_workspace=$true
}|ConvertTo-Json -Compress
if(!$result -or !$result.ok){exit 4}
