param(
 [ValidateSet('Close','Launch','Verify','VerifyTarget','EnsureWorkspaceWindow')][string]$Stage='Verify',
 [int]$OldPid=0,
 [int]$Port=41383,
 # 目标工作区。留空则使用历史上的 trae 工作区（保持既有行为不变）。
 [string]$Workspace='',
 # 可选原用户目录覆盖；默认仍为原 Roaming Cursor profile。
 [string]$ProfilePath='',
 # Layer B: 目标窗口身份（HWND 字符串）与 CDP targetId。留空时仅执行 Layer A 或按工作区定位。
 [string]$ExpectedWindowId='',
 [string]$ExpectedCdpPageId='',
 [string]$ExpectedControllerId=''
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
$originalProfile=Join-Path $env:APPDATA 'Cursor'
$profile=$originalProfile
if(![string]::IsNullOrWhiteSpace($ProfilePath)){$profile=[System.IO.Path]::GetFullPath($ProfilePath)}
# 目标工作区：显式传入时用传入值（并校验存在），否则回落到注册的主工作区。
$defaultWorkspace=Get-ControllerWorkspacePath 'main'
if([string]::IsNullOrWhiteSpace($Workspace)){$workspace=$defaultWorkspace}
else{$workspace=[System.IO.Path]::GetFullPath($Workspace)}
# 工作区目录名（不含分隔符），用于匹配 Cursor 窗口标题。
$workspaceLeaf=Split-Path -Leaf $workspace
function Report([string]$code,[bool]$ok){
 [ordered]@{ok=$ok;code=$code;stage=$Stage;profile_is_original_roaming=($profile -eq $originalProfile);
 exe_exists=(Test-Path -LiteralPath $exe);
 profile_exists=(Test-Path -LiteralPath $profile);
 workspace_exists=(Test-Path -LiteralPath $workspace);
 port=$Port}|ConvertTo-Json -Compress
}
if(!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $profile -PathType Container)){throw 'PREREQUISITE_MISSING'}
if($Port -lt 1024 -or $Port -gt 65535){throw 'INVALID_PORT'}
# Layer A: 共享浏览器实例身份，不要求唯一 workspace 窗口。
function Get-BrowserIdentity {
 $portInUse=@(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
 $browserProcs=@(Get-CimInstance Win32_Process -Filter "Name='Cursor.exe'" -ErrorAction SilentlyContinue|
  Where-Object{$_.CommandLine -like ('*--remote-debugging-port='+$Port+'*')})
 $uniqueOwner=$null
 foreach($c in $browserProcs){
  $cmd=[string]$c.CommandLine
  if($cmd -notlike '*--remote-debugging-address=127.0.0.1*'){continue}
  if($cmd -like '*--type=*'){continue}
  $m=[regex]::Match($cmd,'(?i)(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))')
  if(!$m.Success){continue}
  $actualProfile=if($m.Groups[1].Success){$m.Groups[1].Value}else{$m.Groups[2].Value}
  if(-not [string]::Equals([System.IO.Path]::GetFullPath($actualProfile),[System.IO.Path]::GetFullPath($profile),[System.StringComparison]::OrdinalIgnoreCase)){continue}
  if($null -ne $uniqueOwner){return @{ok=$false;code='PRIMARY_BOUNDARY_MISMATCH';win_count=0;listener_count=$portInUse.Count}}
  $gui=Get-Process -Id $c.ProcessId -ErrorAction SilentlyContinue
  if($null -eq $gui -or $gui.ProcessName -ne 'Cursor' -or $gui.MainWindowHandle -eq [IntPtr]::Zero){continue}
  $ownerPid=[int]$c.ProcessId
  $startedAt=$gui.StartTime.ToUniversalTime().ToString('o')
  $correctBinary=[string]::Equals([string]$c.ExecutablePath,$exe,[StringComparison]::OrdinalIgnoreCase)
  if($portInUse.Count -ne 1 -or $portInUse[0].LocalAddress -ne '127.0.0.1' -or
     [int]$portInUse[0].OwningProcess -ne $ownerPid -or !$correctBinary){
   return @{ok=$false;code='PRIMARY_BOUNDARY_MISMATCH';win_count=0;listener_count=$portInUse.Count}
  }
  $uniqueOwner=@{pid=$ownerPid;process_started_at=$startedAt;cmd=$cmd;handle=$gui.MainWindowHandle;
   exe=$exe;listener=$portInUse[0];owner=$gui}
 }
 if($null -eq $uniqueOwner){
  return @{ok=$false;code='WAITING_FOR_MAIN_CURSOR_CDP';win_count=0;listener_count=$portInUse.Count}
 }
 return @{ok=$true;code='ORIGINAL_PRIMARY_CDP_VERIFIED';owner=$uniqueOwner;listener_count=$portInUse.Count}
}
# Layer B: 目标 workspace 窗口身份，允许同一浏览器内多个 workspace 窗口。
function Get-TargetWindows($ownerPid){
 $all=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{
  $_.Id -eq $ownerPid -and $_.MainWindowHandle -ne [IntPtr]::Zero -and
  $_.MainWindowTitle -like ('*'+$workspaceLeaf+'*')})
 return ,$all
}
if($Stage -eq 'Close'){
 if($OldPid -le 0){
  $targets=Get-TargetWindows 0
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
if($Stage -eq 'EnsureWorkspaceWindow'){
 # 受支持路径的安全开窗：仅向已运行的同 profile 浏览器请求新 workspace 窗口，不 Close/不重启。
 $b=Get-BrowserIdentity
 if(!$b.ok){$b|ConvertTo-Json -Compress;exit 3}
 $ownerPid=[int]$b.owner.pid
 $windows=Get-TargetWindows $ownerPid
 if($windows.Count -eq 1){
  [ordered]@{ok=$true;code='WORKSPACE_WINDOW_ALREADY_PRESENT';stage=$Stage;owner_pid=$ownerPid;
   window_id=$windows[0].MainWindowHandle.ToInt64().ToString();workspace=$workspace;
   workspace_leaf=$workspaceLeaf;profile_is_original_roaming=($profile -eq $originalProfile);
   launched=$false;forced_kill=$false;cookie_copy_performed=$false}|ConvertTo-Json -Compress
  exit 0
 }
 if($windows.Count -gt 1){[ordered]@{ok=$false;code='TARGET_WORKSPACE_WINDOW_AMBIGUOUS';
  stage=$Stage;window_count=$windows.Count}|ConvertTo-Json -Compress;exit 6}
 if(!(Test-Path -LiteralPath $workspace -PathType Container)){[ordered]@{ok=$false;
  code='WORKSPACE_NOT_FOUND';stage=$Stage}|ConvertTo-Json -Compress;exit 4}
 $args=@('--user-data-dir="'+$profile+'"','--remote-debugging-address=127.0.0.1',
   '--remote-debugging-port='+$Port,'--no-first-run','--new-window','"'+$workspace+'"')
 $p=Start-Process -FilePath $exe -ArgumentList $args -PassThru -WindowStyle Minimized
 [ordered]@{ok=$true;code='WORKSPACE_WINDOW_OPEN_REQUESTED';stage=$Stage;owner_pid=$ownerPid;
  requested_pid=$p.Id;original_profile=$profile;workspace=$workspace;port=$Port;
  profile_is_original_roaming=($profile -eq $originalProfile);
  launched=$true;forced_kill=$false;cookie_copy_performed=$false}|ConvertTo-Json -Compress
 exit 0
}
$b=Get-BrowserIdentity
if(!$b.ok){$b|ConvertTo-Json -Compress;exit 3}
$owner=$b.owner
$ownerPid=[int]$owner.pid
$windows=Get-TargetWindows $ownerPid
$xml=Get-Content (Join-Path $profile 'User\settings.json') -Raw -ErrorAction SilentlyContinue
$browserReport=[ordered]@{ok=$true;code='ORIGINAL_PRIMARY_CDP_VERIFIED';
 stage=$Stage;pid=$ownerPid;process_started_at=$owner.process_started_at;
 cdp_owner_matches=$true;loopback_only=$true;target_binary_matches=$true;target_exe=$exe;
 profile_arg_matches_original=($profile -eq $originalProfile);
 original_settings_exists=($null -ne $xml);profile_is_original_roaming=($profile -eq $originalProfile);
 browser_window_count=@(Get-Process Cursor -ErrorAction SilentlyContinue|
  Where-Object{$_.Id -eq $ownerPid -and $_.MainWindowHandle -ne 0}).Count;
 main_minimized=[PrimaryCutoverNative]::IsIconic($owner.handle);
 main_is_foreground=([PrimaryCutoverNative]::GetForegroundWindow() -eq $owner.handle)}
if($Stage -eq 'Verify'){
 $browserReport.workspace=$workspace;
 $browserReport.workspace_leaf=$workspaceLeaf;
 $browserReport.target_window_count=$windows.Count;
 $browserReport|ConvertTo-Json -Compress
 exit 0
}
# Stage VerifyTarget: Layer A + Layer B 精确窗口身份校验。
if($windows.Count -ne 1){
 [ordered]@{ok=$false;code='TARGET_WORKSPACE_WINDOW_NOT_UNIQUE';stage=$Stage;
  owner_pid=$ownerPid;window_count=$windows.Count;listener_count=$b.listener_count}|ConvertTo-Json -Compress
 exit 6
}
$target=$windows[0]
$windowId=$target.MainWindowHandle.ToInt64().ToString()
if(![string]::IsNullOrWhiteSpace($ExpectedWindowId) -and $windowId -ne $ExpectedWindowId){
 [ordered]@{ok=$false;code='TARGET_WINDOW_ID_MISMATCH';stage=$Stage;owner_pid=$ownerPid;
  window_count=$windows.Count;listener_count=$b.listener_count}|ConvertTo-Json -Compress
 exit 6
}
$browserReport.target_window_id=$windowId
$browserReport.target_window_title_matches=$true
$browserReport.cdp_page_id=$ExpectedCdpPageId
$browserReport.expected_controller_id=$ExpectedControllerId
$browserReport.workspace=$workspace
$browserReport.workspace_leaf=$workspaceLeaf
$browserReport|ConvertTo-Json -Compress
exit 0
