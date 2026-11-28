param([int]$Seconds=18)
$ErrorActionPreference='Stop'
$destination=Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'logs\all-new-visible-windows.json'
Add-Type @'
using System;using System.Text;using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WindowClassesWitness{
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc cb,IntPtr p);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder v,int n);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 public delegate bool EnumProc(IntPtr h,IntPtr p);
 public static List<string> AllVisible(){
  var result=new List<string>();
  EnumWindows((h,p)=>{
   if(!IsWindowVisible(h))return true;
   var sb=new StringBuilder(256);
   GetClassName(h,sb,256);
   uint pid;GetWindowThreadProcessId(h,out pid);
   result.Add(h.ToInt64()+":"+pid+":"+sb.ToString());
   return true;
  },IntPtr.Zero);
  return result;
 }
}
'@
$baseline=@([WindowClassesWitness]::AllVisible())
$firstForeground=[WindowClassesWitness]::GetForegroundWindow()
$new=@{}
$rounds=0;$changedForeground=0
$end=(Get-Date).AddSeconds([Math]::Min(45,[Math]::Max(5,$Seconds)))
while((Get-Date) -lt $end){
 foreach($win in [WindowClassesWitness]::AllVisible()){
  if($baseline -notcontains $win){$new[$win]=$true}
 }
 if([WindowClassesWitness]::GetForegroundWindow() -ne $firstForeground){$changedForeground++}
 $rounds++;Start-Sleep -Milliseconds 35
}
$result=@{code='ALL_TOP_LEVEL_VISIBLE_WINDOWS_WITNESS';sample_count=$rounds;baseline_windows=$baseline.Count;
 newly_visible_windows=$new.Count;new_window_pid_class=@($new.Keys|Select-Object -First 30);
 foreground_changed_samples=$changedForeground;captured_at=[DateTime]::UtcNow.ToString('o')}
[System.IO.File]::WriteAllText($destination,($result|ConvertTo-Json -Compress -Depth 3))
