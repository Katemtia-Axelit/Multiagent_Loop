param(
 [string]$Workspace=(Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'scratch-cursor-focusfree'),
 [string]$ProfilePath=(Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'cursor-cdp-isolated-profile'),
 [int]$Port=41381
)
$ErrorActionPreference='Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class CursorCdpWitness {
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")]public static extern bool IsIconic(IntPtr h);
}
'@
function Refuse([string]$reason){
 @{ok=$false;code=$reason;process_id=$null}|ConvertTo-Json -Compress
 exit 2
}
if($Port -lt 1024 -or $Port -gt 65535){Refuse 'INVALID_PORT'}
if(!(Test-Path -LiteralPath $Workspace -PathType Container)){Refuse 'WORKSPACE_MISSING'}
if(!(Test-Path -LiteralPath $ProfilePath -PathType Container)){Refuse 'ISOLATED_PROFILE_MISSING'}
$leaf=Split-Path -Leaf $Workspace
$matching=@()
foreach($proc in @(Get-Process -Name Cursor -ErrorAction SilentlyContinue|Where-Object {$_.MainWindowHandle -ne 0})){
 $cim=Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction SilentlyContinue
 $line=[string]$cim.CommandLine
 if($line -match '--type='){continue}
 $argMatches=[regex]::Matches($line,'(?i)(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))')
 if($argMatches.Count -ne 1){continue}
 $actualProfile=if($argMatches[0].Groups[1].Success){$argMatches[0].Groups[1].Value}else{$argMatches[0].Groups[2].Value}
 if(-not ([string]::Equals([System.IO.Path]::GetFullPath($actualProfile),[System.IO.Path]::GetFullPath($ProfilePath),[System.StringComparison]::OrdinalIgnoreCase))){continue}
 if(-not $line.Contains('--remote-debugging-port='+$Port)){continue}
 if(-not $line.Contains('--remote-debugging-address=127.0.0.1')){continue}
 if($proc.MainWindowTitle.IndexOf($leaf,[System.StringComparison]::OrdinalIgnoreCase) -lt 0){continue}
 $matching+=($proc)
}
if($matching.Count -ne 1){Refuse 'ISOLATED_CURSOR_WINDOW_NOT_UNIQUE'}
$proc=$matching[0]
$listeners=@(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
if($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or
 $listeners[0].OwningProcess -ne $proc.Id){Refuse 'CDP_LISTENER_NOT_ISOLATED_LOOPBACK'}
$handle=[IntPtr]$proc.MainWindowHandle
$minimized=[CursorCdpWitness]::IsIconic($handle)
$foreground=[CursorCdpWitness]::GetForegroundWindow()
[ordered]@{
 ok=($minimized -and $foreground -ne $handle)
 code=if($minimized -and $foreground -ne $handle){'SAFE_MINIMIZED_ISOLATED_CURSOR'}else{'FOREGROUND_OR_NOT_MINIMIZED'}
 isolated_process=$true
 target_minimized=$minimized
 foreground_is_target=($foreground -eq $handle)
 process_id=$proc.Id
 process_started_at=$proc.StartTime.ToUniversalTime().ToString('o')
 port=$Port
 workspace_leaf=$leaf
 loopback_only=$true
}|ConvertTo-Json -Compress
