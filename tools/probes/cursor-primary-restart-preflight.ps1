param([int]$MainPid=17784)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PreflightWnd{
 [DllImport("user32.dll")]public static extern bool IsIconic(IntPtr w);
 [DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();
}
'@
$proc=Get-Process -Id $MainPid -ErrorAction Stop
if($proc.ProcessName -ne 'Cursor' -or $proc.MainWindowHandle -eq 0){throw 'MAIN_WINDOW_WRONG'}
$root=[System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$ed=@();$busy=@();$dirty=@();$agentLabels=@()
for($i=0;$i -lt $all.Count;$i++){
 try{
  $item=$all.Item($i);$cl=[string]$item.Current.ClassName;$name=[string]$item.Current.Name
  $aid=[string]$item.Current.AutomationId
  if($cl -eq 'aislash-editor-input'){
    $value=$null
    $supported=$item.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$value)
    $chars=if($supported){([string]$value.Current.Value).Trim().Length}else{-1}
    $ed+=@{nonwhitespace_characters=$chars;valuepattern=$supported}
  }
  if($name -match '^(Stop generating|Stop agent|Cancel generation|Stop response|Abort request)$' -or $aid -match 'stopGeneration|stopGenerating|cancelResponse'){
   $busy+=@{name=$name.Substring(0,[Math]::Min(65,$name.Length));aid=$aid;offscreen=$item.Current.IsOffscreen}
  }
  if($name -match 'unsaved|save before closing|dirty file|modified file' -or $aid -match 'dirty-indicator'){
    $dirty+=@{name=$name.Substring(0,[Math]::Min(60,$name.Length));aid=$aid}
  }
  if($name -match '^(Agent|Ask|Plan|Debug|Multitask)$' -and $agentLabels.Count -lt 12){$agentLabels+=($name)}
 }catch{}
}
$mainWindows=@(Get-Process Cursor -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowHandle -ne 0 -and $_.Id -ne 18276})
$pending=@(Get-ChildItem -LiteralPath (Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }) 'state\cursor-focus-free') -Filter '*.json' -File -ErrorAction SilentlyContinue|Where-Object{$_.LastWriteTime -gt (Get-Date).AddMinutes(-10)})
@{ok=$true;code='PRIMARY_RESTART_READ_ONLY_PREFLIGHT';pid=$MainPid;
 title_has_modified_marker=($proc.MainWindowTitle -match '\u25cf|\u2022|\* ');main_windows=$mainWindows.Count;
 editor_count=$ed.Count;editors=$ed;busy_control_count=$busy.Count;busy_controls=$busy;
 suspicious_dirty_controls=$dirty.Count;mode_labels=$agentLabels;
 current_window_minimized=[PreflightWnd]::IsIconic($proc.MainWindowHandle);
 foreground_is_main=([PreflightWnd]::GetForegroundWindow() -eq $proc.MainWindowHandle);
 recent_test_journals=$pending.Count}|ConvertTo-Json -Compress -Depth 5
