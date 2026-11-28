$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$test=Join-Path $root 'cursor-windowless-dispatch-probe.js'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class PopupWitness {
 [DllImport("user32.dll")]public static extern bool EnumWindows(EnumProc cb,IntPtr p);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 public delegate bool EnumProc(IntPtr h,IntPtr p);
 public static List<string> VisibleConsoles(){
  var x=new List<string>();
  EnumWindows((h,unused)=>{
   if(!IsWindowVisible(h))return true;
   var c=new StringBuilder(255);
   GetClassName(h,c,255);
   var k=c.ToString();
   if(k=="ConsoleWindowClass"||k=="CASCADIA_HOSTING_WINDOW_CLASS"||k=="PseudoConsoleWindow"){
    uint pid;GetWindowThreadProcessId(h,out pid);x.Add(h.ToInt64()+":"+pid+":"+k);
   }
   return true;
  },IntPtr.Zero);
  return x;
 }
}
'@
$baseline=@([PopupWitness]::VisibleConsoles())
$foreground=[PopupWitness]::GetForegroundWindow()
$created=@{}
$p=Start-Process -FilePath 'node.exe' -ArgumentList @('"' + $test + '"') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'logs\windowless-dispatch.stdout.log') -RedirectStandardError (Join-Path $root 'logs\windowless-dispatch.stderr.log')
$deadline=(Get-Date).AddSeconds(48)
$rounds=0;$foreground_changed=$false
while((Get-Date) -lt $deadline){
 $rounds++
 foreach($w in [PopupWitness]::VisibleConsoles()){
  if($baseline -notcontains $w){$created[$w]=$true}
 }
 if([PopupWitness]::GetForegroundWindow() -ne $foreground){$foreground_changed=$true}
 if($p.HasExited){break}
 Start-Sleep -Milliseconds 25
 $p.Refresh()
}
if(!$p.HasExited){throw 'WINDOWLESS_PROBE_PROCESS_TIMEOUT'}
try{$p.WaitForExit()}catch{}
$stdoutPath=Join-Path $root 'logs\windowless-dispatch.stdout.log'
$stderrPath=Join-Path $root 'logs\windowless-dispatch.stderr.log'
$out=[string]([System.IO.File]::ReadAllText($stdoutPath))
$err=[string]([System.IO.File]::ReadAllText($stderrPath))
$parsed=$null
try{$parsed=$out|ConvertFrom-Json}catch{}
@{
 ok=($parsed -and $parsed.ok -eq $true -and $parsed.guard_calls -eq 5 -and $parsed.lock_acquired -eq 5 -and $created.Count -eq 0 -and !$foreground_changed)
 code='NO_GUI_TASK_DISPATCH_CHILD_PROCESS_WINDOW_WITNESS'
 probe_completed=$p.HasExited
 baseline_console_count=$baseline.Count
 new_visible_console_windows=$created.Count
 observed_window_identities=@($created.Keys|Select-Object -First 8)
 foreground_window_changed=$foreground_changed
 samples=$rounds
 guard_calls=if($parsed){$parsed.guard_calls}else{$null}
 lock_acquired=if($parsed){$parsed.lock_acquired}else{$null}
 child_stdout_excerpt=$out.Substring(0,[Math]::Min($out.Length,500))
 stderr_length=$err.Length
 no_task_submitted=$true
}|ConvertTo-Json -Compress -Depth 4
