param([int]$Seconds=20,[string]$OutputPath='')
$ErrorActionPreference='Stop'
if(!$OutputPath){$OutputPath=Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'logs\remote-shell-window-witness.json'}
Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RemoteShellWindowWatch {
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc cb,IntPtr p);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 public delegate bool EnumProc(IntPtr h,IntPtr p);
 public static List<string> Capture(){
  var list=new List<string>();
  EnumWindows((h,p)=>{
   if(!IsWindowVisible(h))return true;
   var s=new StringBuilder(180);GetClassName(h,s,180);
   string k=s.ToString();
   if(k=="ConsoleWindowClass"||k=="CASCADIA_HOSTING_WINDOW_CLASS"||k=="PseudoConsoleWindow"){
    uint pid;GetWindowThreadProcessId(h,out pid);
    list.Add(h.ToInt64()+":"+pid+":"+k);
   }
   return true;
  },IntPtr.Zero);
  return list;
 }
}
'@
$baseline=@([RemoteShellWindowWatch]::Capture())
$seen=@{};$samples=0;$fg=[RemoteShellWindowWatch]::GetForegroundWindow();$fgChanged=0
$until=(Get-Date).AddSeconds([Math]::Min(60,[Math]::Max(5,$Seconds)))
while((Get-Date) -lt $until){
 foreach($window in [RemoteShellWindowWatch]::Capture()){
  if($baseline -notcontains $window){$seen[$window]=1}
 }
 if([RemoteShellWindowWatch]::GetForegroundWindow() -ne $fg){$fgChanged++}
 $samples++
 Start-Sleep -Milliseconds 30
}
$result=@{
 code='REMOTE_EXECUTOR_VISIBLE_CONSOLE_WITNESS';samples=$samples;
 baseline_count=$baseline.Count;
 new_visible_console_count=$seen.Count;
 new_windows=@($seen.Keys|Select-Object -First 16);
 changed_foreground_samples=$fgChanged;
 recorded_at=(Get-Date).ToUniversalTime().ToString('o')
}
[System.IO.File]::WriteAllText($OutputPath,($result|ConvertTo-Json -Compress -Depth 3))
