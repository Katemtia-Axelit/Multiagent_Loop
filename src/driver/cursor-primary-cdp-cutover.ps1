param(
 [ValidateSet('Close','Launch','Verify','VerifyTarget','EnsureWorkspaceWindow','ObserveTarget')][string]$Stage='Verify',
 [int]$OldPid=0,
 [int]$Port=41383,
 # 目标工作区。留空则使用历史上的 trae 工作区（保持既有行为不变）。
 [string]$Workspace='',
 [string]$ProfilePath='',
 [string]$BoundWindowHandle='',
 [string]$BoundPageId='',
 [int]$BoundPid=0,
 [string]$BoundStartedAt='',
 [string]$SuccessorToken='',
 [switch]$PendingObservation,
 # Layer B: expected native HWND and CDP targetId, compared against independently observed identity.
 [string]$ExpectedWindowId='',
 [string]$ExpectedCdpPageId='',
 # Synthetic read-only injection for unit tests (JSON files under a temp root). Never used in production.
 [string]$SyntheticInventoryFile='',
 [string]$SyntheticCdpPagesFile=''
)
$ErrorActionPreference='Stop'
if($PendingObservation -and ($Stage -notin @('VerifyTarget','ObserveTarget') -or
   $SuccessorToken -notmatch '^[A-Z0-9_]{12,110}$')){throw 'PENDING_OBSERVATION_SCOPE_REQUIRED'}
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PrimaryWindowInventory {
 public delegate bool Callback(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb,IntPtr l);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int size);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder text,int size);
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect rect);
 public sealed class Window {
  public string Handle, Title, Class;
  public int Left, Top, Right, Bottom;
 }
 public static Window[] List(uint pid) {
  var result=new System.Collections.Generic.List<Window>();
  EnumWindows((h,l)=>{uint owner;GetWindowThreadProcessId(h,out owner);
   if(owner==pid && IsWindowVisible(h)){
    var text=new StringBuilder(1024); var cls=new StringBuilder(256); Rect r;
    GetWindowText(h,text,1024); GetClassName(h,cls,256); GetWindowRect(h,out r);
    result.Add(new Window{Handle=h.ToInt64().ToString(),Title=text.ToString(),Class=cls.ToString(),
     Left=r.Left,Top=r.Top,Right=r.Right,Bottom=r.Bottom});
   }
   return true;},IntPtr.Zero);return result.ToArray();
 }
}
public static class PrimaryCutoverNative {
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
 [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int how);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
Add-Type -AssemblyName UIAutomationClient
# 机器本地路径一律经 src/core/workspace-registry.json 解析，禁止硬编码。
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'core\workspace-registry.ps1')
$exe=Get-ControllerToolPath 'cursor'
$originalProfile=Join-Path $env:APPDATA 'Cursor'
$profile=$originalProfile
if($ProfilePath -and ![string]::Equals([IO.Path]::GetFullPath($ProfilePath),[IO.Path]::GetFullPath($originalProfile),[StringComparison]::OrdinalIgnoreCase)){throw 'PRIMARY_PROFILE_MISMATCH'}
# 目标工作区：显式传入时用传入值（并校验存在），否则回落到注册的主工作区。
$defaultWorkspace=Get-ControllerWorkspacePath 'main'
if([string]::IsNullOrWhiteSpace($Workspace)){$workspace=$defaultWorkspace}
else{$workspace=[System.IO.Path]::GetFullPath($Workspace)}
$workspaceLeaf=Split-Path -Leaf $workspace
$workspaceNorm=$workspace.TrimEnd('\','/').ToLowerInvariant()
function FailReport([string]$code,[int]$exitCode,[int]$listenerCount=0,[int]$windowCount=0){
 [ordered]@{ok=$false;code=$code;stage=$Stage;listener_count=$listenerCount;
  window_count=$windowCount}|ConvertTo-Json -Compress
 exit $exitCode
}
$synthetic=([bool]$SyntheticInventoryFile -or [bool]$SyntheticCdpPagesFile)
if($synthetic -and (!$SyntheticInventoryFile -or !$SyntheticCdpPagesFile -or
   $Stage -notin @('VerifyTarget','ObserveTarget','EnsureWorkspaceWindow'))){throw 'SYNTHETIC_OBSERVATION_ONLY'}
if(!$synthetic -and (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $profile -PathType Container))){throw 'PREREQUISITE_MISSING'}
if($Port -lt 1024 -or $Port -gt 65535){throw 'INVALID_PORT'}
# Layer A: 共享浏览器实例身份，必须绑定原 profile、原可执行文件与唯一 loopback CDP 监听者。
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
# Enumerate ALL visible top-level windows belonging to the verified browser PID.
function Get-NativeWindows([int]$ownerPid){
 if(![string]::IsNullOrWhiteSpace($SyntheticInventoryFile)){
  $raw=Get-Content -LiteralPath $SyntheticInventoryFile -Raw -Encoding UTF8|ConvertFrom-Json
  return @($raw)
 }
 $all=@([PrimaryWindowInventory]::List([uint32]$ownerPid))
 $result=New-Object System.Collections.Generic.List[object]
 foreach($w in $all){
  $result.Add([ordered]@{handle=$w.Handle;pid=$ownerPid;title=$w.Title;class=$w.Class;
   rect=@($w.Left,$w.Top,$w.Right,$w.Bottom)})
 }
 return ,$result.ToArray()
}
# UIA corroboration for one HWND: exact workspace path and/or document/tab subtree rooted at that window.
function Get-UiaEvidence([string]$hwndStr,[string]$expectedPath){
 try{
  $el=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new([long]$hwndStr))
  $cond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
  $docs=@($el.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)|ForEach-Object{[string]$_.Current.Name})
  $text=($docs -join ' ')+' '+[string]$el.Current.Name
  return [ordered]@{available=$true;exact_workspace_match=($text.IndexOf($expectedPath,[System.StringComparison]::OrdinalIgnoreCase) -ge 0);document_names=$docs}
 }catch{return [ordered]@{available=$false;exact_workspace_match=$false;document_names=@()}}
}
# Independently enumerate CDP pages from loopback /json/list (no HWND assumption).
function Get-CdpPages([int]$port){
 if(![string]::IsNullOrWhiteSpace($SyntheticCdpPagesFile)){
  $raw=Get-Content -LiteralPath $SyntheticCdpPagesFile -Raw -Encoding UTF8|ConvertFrom-Json
  return @($raw)
 }
 $uri='http://127.0.0.1:'+$port+'/json/list'
 $raw=(Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 5 -ErrorAction Stop)
 $pages=New-Object System.Collections.Generic.List[object]
 foreach($p in @($raw)){
  if($p.type -ne 'page'){continue}
  $pages.Add([ordered]@{target_id=[string]$p.id;title=[string]$p.title;url=[string]$p.url})
 }
 return ,$pages.ToArray()
}
function Get-WorkspaceEvidence([string]$text,[string]$expectedPath){
 # Exact normalized workspace path, never a bare basename.
 $normText=([string]$text).Replace('/','\').TrimEnd('\','/').ToLowerInvariant()
 return ($normText.IndexOf($expectedPath,[System.StringComparison]::Ordinal) -ge 0)
}
# Observe a unique native HWND <-> CDP targetId association for the requested workspace.
function Observe-Target([int]$ownerPid,[string]$expectedPath,[string]$workspaceLeaf){
 $windows=@((Get-NativeWindows $ownerPid) | ForEach-Object { $_ })
 $cdp=@((Get-CdpPages $Port) | ForEach-Object { $_ })
 # Real Cursor titles need not contain an absolute workspace path. Require
 # independent native and CDP observations, then the existing settled
 # conversation/dispatch/Plan proof for this exact title and workspace.
 if(!$SyntheticInventoryFile){
  $native=@($windows|Where-Object{
   $_.class -eq 'Chrome_WidgetWin_1' -and $_.title -and
   ([string]$_.title).IndexOf($workspaceLeaf,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
   $_.rect[2] -gt $_.rect[0] -and $_.rect[3] -gt $_.rect[1]
  })
  $pairs=@(foreach($w in $native){
   foreach($p in $cdp){if([string]$p.title -ceq [string]$w.title){@{win=$w;page=$p}}}
  })
  if($pairs.Count -gt 1){return @{ok=$false;code='TARGET_WORKSPACE_WINDOW_NOT_UNIQUE';window_count=$windows.Count;cdp_page_count=$cdp.Count}}
  if($pairs.Count -eq 1){
   $pair=$pairs[0]
   $proofArgs=@($expectedPath,$pair.win.title,[string]$Port)
   if($SuccessorToken){$proofArgs+=@('-',$SuccessorToken)}
   if($PendingObservation -and $SuccessorToken){$proofArgs+='--pending-observation'}
   $proofText=& node (Join-Path $PSScriptRoot 'cursor-primary-existing-window-proof.js') @proofArgs
   if($LASTEXITCODE -eq 0){
    $proof=($proofText -join "`n")|ConvertFrom-Json
    if($proof.ok -and ($proof.code -in @('EXISTING_SETTLED_WINDOW_BOUND','EXISTING_REVIEWED_ACTIVE_WINDOW_BOUND','EXISTING_FRESH_REGISTERED_WINDOW_BOUND') -or
       ($PendingObservation -and $proof.code -eq 'EXISTING_PENDING_TASK_WINDOW_BOUND')) -and
       [string]$proof.page_id -ceq [string]$pair.page.target_id){
     return @{ok=$true;code='TARGET_IDENTITY_OBSERVED';window_id=[string]$pair.win.handle;
      cdp_page_id=[string]$pair.page.target_id;observed_page_title=[string]$pair.page.title;
      evidence=if($proof.code -eq 'EXISTING_PENDING_TASK_WINDOW_BOUND'){'NATIVE_ENUM_PENDING_TASK_CDP'}elseif($proof.code -eq 'EXISTING_REVIEWED_ACTIVE_WINDOW_BOUND'){'NATIVE_ENUM_REVIEWED_ACTIVE_PLAN_CDP'}elseif($proof.code -eq 'EXISTING_FRESH_REGISTERED_WINDOW_BOUND'){'NATIVE_ENUM_FRESH_WORKSPACE_CDP'}else{'NATIVE_ENUM_SETTLED_CDP'};
      window_count=$windows.Count;cdp_page_count=$cdp.Count}
    }
   }
  }
  return @{ok=$false;code='POOL_TARGET_OBSERVATION_UNPROVEN';window_count=$windows.Count;cdp_page_count=$cdp.Count}
 }
 $windowCandidates=New-Object System.Collections.Generic.List[object]
 $uiaSeen=$false
 foreach($w in $windows){
  $titleEvidence=Get-WorkspaceEvidence ([string]$w.title) $expectedPath
  $uia=Get-UiaEvidence ([string]$w.handle) $expectedPath
  if($uia.available){$uiaSeen=$true}
  $leafInTitle=([string]$w.title).IndexOf($workspaceLeaf,[System.StringComparison]::OrdinalIgnoreCase) -ge 0
  # Synthetic tests set uia_exact_workspace_match explicitly with no real UIA subtree.
  if($SyntheticInventoryFile){$corroborated=([bool]$w.uia_exact_workspace_match)}
  else{$corroborated=($uia.available -and $uia.exact_workspace_match) -or
                 ($uia.available -and $leafInTitle -and ([string]$w.class -eq 'Chrome_WidgetWin_1'))}
  if($titleEvidence -and $corroborated){$windowCandidates.Add($w)}
 }
 $pageCandidates=New-Object System.Collections.Generic.List[object]
 foreach($p in $cdp){
  $cdpText=[string]$p.title+' '+[string]$p.url
  $cdpExact=Get-WorkspaceEvidence $cdpText $expectedPath
  $cdpLeaf=($cdpText.IndexOf($workspaceLeaf,[System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  if($cdpExact -and ($cdpLeaf -or [bool]$p.workspace_exact_match)){$pageCandidates.Add($p)}
 }
 if($windowCandidates.Count -eq 0 -or $pageCandidates.Count -eq 0){
  return @{ok=$false;code='POOL_TARGET_OBSERVATION_UNPROVEN';window_count=$windows.Count;cdp_page_count=$cdp.Count}
 }
 if($windowCandidates.Count -ne 1 -or $pageCandidates.Count -ne 1){
  return @{ok=$false;code='TARGET_WORKSPACE_WINDOW_NOT_UNIQUE';window_count=$windowCandidates.Count;cdp_page_count=$pageCandidates.Count}
 }
 $win=$windowCandidates[0];$page=$pageCandidates[0]
 if($uiaSeen -eq $false -and -not [bool]$win.uia_exact_workspace_match){
  return @{ok=$false;code='POOL_TARGET_OBSERVATION_UNPROVEN';window_count=$windows.Count;cdp_page_count=$cdp.Count}
 }
 $targetTitle=([string]$page.title).Trim()
 $nativeTitle=([string]$win.title).Trim()
 $leafSensitive=$nativeTitle.IndexOf($workspaceLeaf,[System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
  ($targetTitle -eq '' -or $nativeTitle.IndexOf($targetTitle,[System.StringComparison]::OrdinalIgnoreCase) -ge 0)
 if(-not $leafSensitive){
  return @{ok=$false;code='TARGET_PAGE_WINDOW_MISMATCH';window_count=$windowCandidates.Count;cdp_page_count=$pageCandidates.Count}
 }
  return [ordered]@{ok=$true;code='TARGET_IDENTITY_OBSERVED';window_id=[string]$win.handle;
  cdp_page_id=[string]$page.target_id;observed_page_title=$targetTitle;
  evidence='EXACT_WORKSPACE_PATH_AND_UIA_DOCUMENT_CORROBORATION';
  window_count=$windows.Count;observed_window_count=$windows.Count;cdp_page_count=$cdp.Count}
}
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
# All remaining stages require a verified shared browser identity (Layer A).
if($synthetic){
 $b=@{ok=$true;listener_count=1;owner=@{pid=0;process_started_at='synthetic';handle=[IntPtr]::Zero}}
}else{$b=Get-BrowserIdentity}
if(!$b.ok){$b|ConvertTo-Json -Compress;exit 3}
$owner=$b.owner
$ownerPid=[int]$owner.pid
$xml=Get-Content (Join-Path $profile 'User\settings.json') -Raw -ErrorAction SilentlyContinue
$allWindows=@((Get-NativeWindows $ownerPid) | ForEach-Object { $_ })
function Browser-Report {
 [ordered]@{ok=$true;code='ORIGINAL_PRIMARY_CDP_VERIFIED';stage=$Stage;pid=$ownerPid;
  process_started_at=$owner.process_started_at;cdp_owner_matches=$true;loopback_only=$true;
  target_binary_matches=$true;target_exe=$exe;
  profile_arg_matches_original=($profile -eq $originalProfile);
  original_settings_exists=($null -ne $xml);profile_is_original_roaming=($profile -eq $originalProfile);
  browser_window_count=$allWindows.Count;listener_count=$b.listener_count;
  main_minimized=[PrimaryCutoverNative]::IsIconic($owner.handle);
  main_is_foreground=([PrimaryCutoverNative]::GetForegroundWindow() -eq $owner.handle)}
}
if($Stage -eq 'ObserveTarget'){
 $o=Observe-Target $ownerPid $workspaceNorm $workspaceLeaf
 if(!$o.ok){FailReport ([string]$o.code) 6 ([int]$b.listener_count) ([int]$o.window_count)}
 $o.stage=$Stage;$o.pid=$ownerPid;$o.process_started_at=$owner.process_started_at
 $o|ConvertTo-Json -Compress
 exit 0
}
if($Stage -eq 'EnsureWorkspaceWindow'){
 $o=Observe-Target $ownerPid $workspaceNorm $workspaceLeaf
 if($o.ok){
  [ordered]@{ok=$true;code='WORKSPACE_WINDOW_ALREADY_PRESENT';stage=$Stage;owner_pid=$ownerPid;
   window_id=$o.window_id;cdp_page_id=$o.cdp_page_id;workspace=$workspace;
   launched=$false;forced_kill=$false;cookie_copy_performed=$false}|ConvertTo-Json -Compress
  exit 0
 }
 # Unproven identity does not establish absence. Never open another window.
 FailReport 'TARGET_WORKSPACE_ABSENCE_UNPROVEN' 6 ([int]$b.listener_count) $allWindows.Count
}
if($Stage -eq 'Verify'){
 # Backward-compatible single-slot verification: bounded code/counts on failure.
 $win=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*'+$workspaceLeaf+'*')})
 $targetHandle=[IntPtr]::Zero
 $fallback=$false
 $boundRequested=([bool]$BoundWindowHandle -or [bool]$BoundPageId -or $BoundPid -ne 0 -or [bool]$BoundStartedAt)
 if($boundRequested){
  if($BoundWindowHandle -notmatch '^\d+$' -or $BoundPageId -notmatch '^[A-Fa-f0-9]{32}$' -or
     $BoundPid -le 0 -or !$BoundStartedAt -or $b.listener_count -ne 1 -or
     $b.owner.listener.LocalAddress -ne '127.0.0.1' -or [int]$b.owner.listener.OwningProcess -ne $BoundPid){throw 'BOUND_WINDOW_IDENTITY_INVALID'}
  $p=Get-Process -Id $BoundPid -ErrorAction Stop
  if($p.StartTime.ToUniversalTime().ToString('o') -ne $BoundStartedAt){throw 'BOUND_PROCESS_CHANGED'}
  $native=@($allWindows|Where-Object{[string]$_.handle -eq $BoundWindowHandle -and [string]$_.title -like ('*'+$workspaceLeaf+'*')})
  if($native.Count -ne 1){throw 'BOUND_WINDOW_CHANGED'}
  $proofText=& node (Join-Path $PSScriptRoot 'cursor-primary-existing-window-proof.js') $workspace $native[0].title $Port $BoundPageId
  if($LASTEXITCODE -ne 0){throw 'BOUND_PAGE_CHANGED'}
  $proof=($proofText -join "`n")|ConvertFrom-Json
  if(!$proof.ok -or $proof.code -ne 'PHYSICAL_PAGE_CONTINUITY' -or $proof.page_id -ne $BoundPageId){throw 'BOUND_PAGE_CHANGED'}
  $win=@($p);$targetHandle=[IntPtr]::new([long]$native[0].handle);$fallback=$true
  $pageId=$proof.page_id
 }
 if(!$boundRequested -and $win.Count -eq 0 -and $b.listener_count -eq 1 -and $b.owner.listener.LocalAddress -eq '127.0.0.1'){
  # MainWindowHandle can point at a blank window in the same browser process.
  # Only recover a unique actual top-level window with a settled CDP binding.
  $owner2=[int]$b.owner.listener.OwningProcess
  $native=@($allWindows|Where-Object{[string]$_.title -like ('*'+$workspaceLeaf+'*')})
  if($native.Count -eq 1){
   $proofText=& node (Join-Path $PSScriptRoot 'cursor-primary-existing-window-proof.js') $workspace $native[0].title $Port
   $proofExit=$LASTEXITCODE
   try{$proof=($proofText -join "`n")|ConvertFrom-Json}catch{$proof=$null}
   if($proofExit -eq 0 -and $proof.ok -eq $true -and $proof.code -eq 'EXISTING_SETTLED_WINDOW_BOUND'){
    $win=@(Get-Process -Id $owner2 -ErrorAction SilentlyContinue)
    $targetHandle=[IntPtr]::new([long]$native[0].handle)
    $pageId=$proof.page_id
    $fallback=$true
   }
  }
 }
 if($win.Count -ne 1 -or $b.listener_count -ne 1){
  [ordered]@{ok=$false;code='WAITING_FOR_MAIN_CURSOR_CDP';stage=$Stage;win_count=$win.Count;listener_count=$b.listener_count}|ConvertTo-Json -Compress
  exit 3
 }
 $proc=$win[0]
 if(!$fallback){$targetHandle=$proc.MainWindowHandle}
 $procInfo=Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)"
 $cmd=[string]$procInfo.CommandLine
 $correctBinary=[string]::Equals([string]$procInfo.ExecutablePath,$exe,[StringComparison]::OrdinalIgnoreCase)
 $match=($correctBinary -and $cmd -like ('*--remote-debugging-port='+$Port+'*') -and $cmd -like '*--user-data-dir*' -and
 $cmd.IndexOf($profile,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
 [int]$b.owner.listener.OwningProcess -eq $proc.Id -and $b.owner.listener.LocalAddress -eq '127.0.0.1')
 $report=Browser-Report
 $report.window_handle=$targetHandle.ToInt64().ToString()
 $report.page_id=$pageId
 $report.window_discovery=if($fallback){'NATIVE_ENUM_SETTLED_CDP'}else{'MAIN_WINDOW'}
 $report.title_matches=$true
 $report.workspace=$workspace
 $report.workspace_leaf=$workspaceLeaf
 $report.ok=$match
 $report.code=if($match){'ORIGINAL_PRIMARY_CDP_VERIFIED'}else{'PRIMARY_BOUNDARY_MISMATCH'}
 $report|ConvertTo-Json -Compress
 if(!$match){exit 6}
 exit 0
}
# Stage VerifyTarget: Layer A + independently observed Layer B, never echoing expected IDs as observation.
$o=Observe-Target $ownerPid $workspaceNorm $workspaceLeaf
if(!$o.ok){FailReport ([string]$o.code) 6 ([int]$b.listener_count) ([int]$o.window_count)}
if(![string]::IsNullOrWhiteSpace($ExpectedWindowId) -and [string]$o.window_id -ne $ExpectedWindowId){
 FailReport 'TARGET_WINDOW_ID_MISMATCH' 6 ([int]$b.listener_count) ([int]$o.window_count)
}
if(![string]::IsNullOrWhiteSpace($ExpectedCdpPageId) -and [string]$o.cdp_page_id -ne $ExpectedCdpPageId){
 FailReport 'TARGET_PAGE_ID_MISMATCH' 6 ([int]$b.listener_count) ([int]$o.window_count)
}
$report=Browser-Report
$report.target_window_id=[string]$o.window_id
$report.target_window_title_matches=$true
$report.cdp_page_id=[string]$o.cdp_page_id
$report.observed_page_title=[string]$o.observed_page_title
$report.identity_evidence=[string]$o.evidence
$report.workspace=$workspace
$report.workspace_leaf=$workspaceLeaf
$report|ConvertTo-Json -Compress
exit 0
