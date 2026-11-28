param(
 [ValidateSet('Close','Launch','Verify')][string]$Stage='Verify',
 [int]$OldPid=0,
 [int]$Port=41383,
 # 目标工作区。留空则使用历史上的 trae 工作区（保持既有行为不变）。
 [string]$Workspace=''
)
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PrimaryCutoverNative {
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int how);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
# 机器本地路径一律经 src/core/workspace-registry.json 解析，禁止硬编码。
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'core\workspace-registry.ps1')
$exe=Get-ControllerToolPath 'cursor'
$profile=Join-Path $env:APPDATA 'Cursor'
# 目标工作区：显式传入时用传入值（并校验存在），否则回落到注册的主工作区。
$defaultWorkspace=Get-ControllerWorkspacePath 'main'
if([string]::IsNullOrWhiteSpace($Workspace)){$workspace=$defaultWorkspace}
else{$workspace=[System.IO.Path]::GetFullPath($Workspace)}
# 工作区目录名（不含分隔符），用于匹配 Cursor 窗口标题。
$workspaceLeaf=Split-Path -Leaf $workspace
function Report([string]$code,[bool]$ok){
 [ordered]@{ok=$ok;code=$code;stage=$Stage;profile_is_original_roaming=($profile -eq (Join-Path $env:APPDATA 'Cursor'));
 exe_exists=(Test-Path -LiteralPath $exe);
 profile_exists=(Test-Path -LiteralPath $profile);
 workspace_exists=(Test-Path -LiteralPath $workspace);
 port=$Port}|ConvertTo-Json -Compress
}
if(!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $profile -PathType Container)){throw 'PREREQUISITE_MISSING'}
if($Stage -eq 'Close'){
 if($OldPid -le 0){
  $targets=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*'+$workspaceLeaf+'*')})
  if($targets.Count -ne 1){throw 'MAIN_GUI_NOT_UNIQUE'}
  $OldPid=$targets[0].Id
 }
 $proc=Get-Process -Id $OldPid -ErrorAction Stop
 if($proc.ProcessName -ne 'Cursor' -or $proc.MainWindowHandle -eq [IntPtr]::Zero){throw 'MAIN_PID_NOT_GUI'}
 if($proc.MainWindowTitle -notlike ('*'+$workspaceLeaf+'*')){throw 'MAIN_TITLE_MISMATCH'}
 $other=@(Get-Process Cursor|Where-Object{$_.MainWindowHandle -ne 0 -and $_.Id -in @(18276,43552)})
 $sent=[PrimaryCutoverNative]::PostMessage($proc.MainWindowHandle,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)
 if(!$sent){throw 'WM_CLOSE_NOT_SENT'}
 $didExit=$false
 for($i=0;$i -lt 48;$i++){
   Start-Sleep -Milliseconds 250
   if(!(Get-Process -Id $OldPid -ErrorAction SilentlyContinue)){$didExit=$true;break}
 }
 [ordered]@{ok=$didExit;code=if($didExit){'PRIMARY_GUI_GRACEFUL_EXIT'}else{'PRIMARY_STILL_OPEN_NO_FORCE_KILL'};
 stage=$Stage;old_pid=$OldPid;isolated_windows_seen=$other.Count;forced_kill=$false}|ConvertTo-Json -Compress
 if(!$didExit){exit 7}
 exit 0
}
if($Stage -eq 'Launch'){
 if(!(Test-Path -LiteralPath $workspace -PathType Container)){throw 'WORKSPACE_NOT_FOUND'}
 if($OldPid -gt 0 -and (Get-Process -Id $OldPid -ErrorAction SilentlyContinue)){throw 'OLD_MAIN_STILL_RUNNING'}
 $portInUse=@(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
 if($portInUse.Count){throw 'PORT_ALREADY_LISTENING'}
 $win=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*'+$workspaceLeaf+'*')})
 if($win.Count){throw 'MAIN_WINDOW_STILL_PRESENT'}
 $args=@('--user-data-dir="'+$profile+'"','--remote-debugging-address=127.0.0.1',
   '--remote-debugging-port='+$Port,'--no-first-run','--new-window','"'+$workspace+'"')
 $p=Start-Process -FilePath $exe -ArgumentList $args -PassThru -WindowStyle Minimized
 [ordered]@{ok=$true;code='PRIMARY_CDP_LAUNCH_REQUESTED';stage=$Stage;requested_pid=$p.Id;
  original_profile=$profile;workspace=$workspace;port=$Port;cookie_copy_performed=$false}|ConvertTo-Json -Compress
 exit 0
}
if($Stage -eq 'Verify'){
 $win=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*'+$workspaceLeaf+'*')})
 $portInUse=@(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
 if($win.Count -ne 1 -or $portInUse.Count -ne 1){
  [ordered]@{ok=$false;code='WAITING_FOR_MAIN_CURSOR_CDP';stage=$Stage;win_count=$win.Count;listener_count=$portInUse.Count}|ConvertTo-Json -Compress
  exit 3
 }
 $proc=$win[0]
 $procInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)"
 $cmd=[string]$procInfo.CommandLine
 $correctBinary=[string]::Equals([string]$procInfo.ExecutablePath,$exe,[StringComparison]::OrdinalIgnoreCase)
 $match=($correctBinary -and $cmd -like ('*--remote-debugging-port='+$Port+'*') -and $cmd -like '*--user-data-dir*' -and
 $cmd.IndexOf($profile,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
 $portInUse[0].OwningProcess -eq $proc.Id -and $portInUse[0].LocalAddress -eq '127.0.0.1')
 $xml=Get-Content (Join-Path $profile 'User\settings.json') -Raw -ErrorAction SilentlyContinue
 [ordered]@{ok=$match;code=if($match){'ORIGINAL_PRIMARY_CDP_VERIFIED'}else{'PRIMARY_BOUNDARY_MISMATCH'};
 stage=$Stage;pid=$proc.Id;process_started_at=$proc.StartTime.ToUniversalTime().ToString('o');title_matches=$true;target_binary_matches=$correctBinary;target_exe=$exe;cdp_owner_matches=($portInUse[0].OwningProcess -eq $proc.Id);
 loopback_only=($portInUse[0].LocalAddress -eq '127.0.0.1');
 profile_arg_matches_original=($cmd.IndexOf($profile,[StringComparison]::OrdinalIgnoreCase) -ge 0);
 workspace=$workspace;workspace_leaf=$workspaceLeaf;
 main_minimized=[PrimaryCutoverNative]::IsIconic($proc.MainWindowHandle);
 main_is_foreground=([PrimaryCutoverNative]::GetForegroundWindow() -eq $proc.MainWindowHandle);
 original_settings_exists=($null -ne $xml)}|ConvertTo-Json -Compress
 if(!$match){exit 6}
}
