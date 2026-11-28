Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class EdgeInitFocus{
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a,uint b,bool x);
 [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
}
'@
$p=Get-Process msedge -ErrorAction SilentlyContinue|Where-Object MainWindowHandle -ne 0|Select-Object -First 1
if(!$p){throw 'NO_EDGE_WINDOW'}
$h=$p.MainWindowHandle
[uint32]$d=0
$f=[EdgeInitFocus]::GetWindowThreadProcessId([EdgeInitFocus]::GetForegroundWindow(),[ref]$d)
$t=[EdgeInitFocus]::GetWindowThreadProcessId($h,[ref]$d)
$me=[EdgeInitFocus]::GetCurrentThreadId()
[void][EdgeInitFocus]::AttachThreadInput($me,$f,$true)
[void][EdgeInitFocus]::AttachThreadInput($me,$t,$true)
[void][EdgeInitFocus]::SetForegroundWindow($h)
[void][EdgeInitFocus]::AttachThreadInput($me,$t,$false)
[void][EdgeInitFocus]::AttachThreadInput($me,$f,$false)
if([EdgeInitFocus]::GetForegroundWindow() -ne $h){throw 'FOREGROUND_VERIFY_FAILED'}
[System.Windows.Forms.SendKeys]::SendWait('^l')
[System.Windows.Forms.SendKeys]::SendWait('edge://extensions/')
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Start-Sleep -Milliseconds 1250
[pscustomobject]@{ok=$true;code='EDGE_EXTENSIONS_NAVIGATION_SENT'}|ConvertTo-Json -Compress
