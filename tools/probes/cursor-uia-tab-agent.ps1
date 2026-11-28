param(
  [string]$Workspace = 'controller-loop',
  [int]$TabIndex = -1,
  [string]$Text = '',
  [switch]$Submit,
  [switch]$Read,
  [switch]$Clear
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FG {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int m);
  public static string Title(IntPtr h){ var sb=new System.Text.StringBuilder(512); GetWindowText(h,sb,512); return sb.ToString(); }
}
"@

$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window)
$wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)

$w = $null
$candidates = @()
foreach ($x in $wins) {
  if ($x.Current.ProcessId -ne 0 -and $x.Current.Name -like "*$Workspace*") { $candidates += $x }
}
# Prefer the main workspace window (the one that owns the agent chat editor group).
foreach ($x in $candidates) { if ($x.Current.Name -like "$Workspace - Cursor") { $w = $x; break } }
if (-not $w -and $candidates.Count -gt 0) { $w = $candidates[0] }
if (-not $w) { Write-Output "ERROR: workspace window '$Workspace' not found"; exit 1 }

# Bring the target window forward so keyboard input lands here
$hwnd = [IntPtr]$w.Current.NativeWindowHandle
[void][FG]::ShowWindowAsync($hwnd, 9)
Start-Sleep -Milliseconds 300
[void][FG]::SetForegroundWindow($hwnd)
Start-Sleep -Milliseconds 400

function Get-Tabs($win) {
  $a = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $t = @()
  foreach ($e in $a) { if ($e.Current.ControlType.ProgrammaticName -eq 'ControlType.TabItem') { $t += $e } }
  return ($t | Sort-Object { $_.Current.BoundingRectangle.X })
}

$tabs = Get-Tabs $w
Write-Output ("TABS total=" + $tabs.Count)

# Identify New Agent tabs and their GUID identity (GUID group is a sibling in the tab's parent)
$agentTabs = @()
$i = 0
foreach ($t in $tabs) {
  $s = $null; $sel = $false
  if ($t.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$s)) { $sel = $s.Current.IsSelected }
  $guid = ''
  $par = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($t)
  if ($par) {
    $sib = $par.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($g in $sib) {
      if ($g.Current.ControlType.ProgrammaticName -eq 'ControlType.Group' -and $g.Current.Name -match '^[0-9a-f]{8}-[0-9a-f]{4}-') { $guid = $g.Current.Name }
    }
  }
  Write-Output ("  TAB[$i] selected=$sel guid=$guid name='" + $t.Current.Name + "'")
  # Agent tabs are chat-editor tabs in an editor group ("..., Chat Editors: Editor Group N").
  # Their own title is unreliable (an agent adopts its prompt as the tab title once
  # submitted), so identity is by position among agent tabs, not by name.
  # 'Control tree for agents' is a non-agent chat tab in the same group and is excluded.
  if ($t.Current.Name -match ', Chat Editors: Editor Group' -and $t.Current.Name -notlike 'Control tree for agents*') {
    $agentTabs += [pscustomobject]@{ Idx=$i; Tab=$t; Guid=$guid }
  }
  $i++
}

if ($TabIndex -ge 0) {
  # -TabIndex is a 0-based ordinal over the New Agent tabs (agent 0..3).
  $target = $null
  $ordinals = @($agentTabs)
  if ($TabIndex -lt $ordinals.Count) { $target = $ordinals[$TabIndex] }
  if (-not $target) { Write-Output "ERROR: no agent tab for index $TabIndex"; exit 1 }
  $s = $null
  if ($target.Tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$s)) { $s.Select() }
  Start-Sleep -Milliseconds 1000
  Write-Output ("SELECTED tab rawIdx=" + $target.Idx + " guid=" + $target.Guid + " title='" + $target.Tab.Current.Name + "'")

  $a = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  # 必须按 ClassName 精确定位 composer。按 Name='' 匹配会先撞上当前激活 tab 的
  # 富文本编辑器（tiptap ProseMirror），导致内容粘到 README 而非 composer。
  # dispatch.ps1 的 Find-FirstByClass 'aislash-editor-input' 是同源做法。
  $edit = $null
  foreach ($e in $a) {
    if ($e.Current.ClassName -eq 'aislash-editor-input') { $edit = $e; break }
  }
  if (-not $edit) { Write-Output 'ERROR: composer Edit (aislash-editor-input) not found'; exit 1 }

  $vp = $null
  $null = $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)

  if ($Clear) {
    $edit.SetFocus(); Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 150
    [System.Windows.Forms.SendKeys]::SendWait('{DELETE}'); Start-Sleep -Milliseconds 400
    Write-Output ("CLEARED value='" + $vp.Current.Value.Replace("`n", '\n') + "'")
  }

  if ($Text -ne '') {
    $edit.SetFocus(); Start-Sleep -Milliseconds 400
    Set-Clipboard -Value $Text
    Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 700
    Write-Output ("AFTER PASTE value='" + $vp.Current.Value.Replace("`n", '\n') + "'")
  }

  if ($Submit) {
    $edit.SetFocus(); Start-Sleep -Milliseconds 300
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds 600
    $null = $edit.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)
    Write-Output ("AFTER SUBMIT value='" + $vp.Current.Value.Replace("`n", '\n') + "'")
  }

  if ($Read) {
    $a2 = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $ct = $null
    foreach ($e in $a2) { if ($e.Current.Name -eq 'Chat transcript') { $ct = $e; break } }
    if ($ct) {
      $kids = $ct.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
      Write-Output ("TRANSCRIPT children=" + $kids.Count)
      $items = @(); foreach ($k in $kids) { $items += $k }
      $start = [Math]::Max(0, $items.Count - 15)
      for ($j = $start; $j -lt $items.Count; $j++) {
        $kc = $items[$j].Current
        $n = $kc.Name
        if ([string]::IsNullOrWhiteSpace($n)) { continue }
        if ($n.Length -gt 160) { $n = $n.Substring(0,160) + '...' }
        Write-Output ("  [" + $j + "] " + $kc.ControlType.ProgrammaticName.Replace('ControlType.','') + " :: " + $n)
      }
    } else {
      Write-Output 'TRANSCRIPT: (no Chat transcript group found)'
    }
  }
}
