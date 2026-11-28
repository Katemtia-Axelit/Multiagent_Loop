$ErrorActionPreference='Stop'
$root= if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$id='2026-10-08T08-24-03-965Z_17084_884fb46f8d9462831a19'
$file=Join-Path $root ('events\inflight\'+$id+'.json')
if(!(Test-Path -LiteralPath $file)) { throw 'EVENT_NOT_INFLIGHT' }
$e=Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json
if($e.event_type -cne 'BATCH_TERMINAL' -or $e.batch_id -cne 'LT_M1_SANDBOX_TESTS_WAVE_20261008' -or
  @($e.detail.accepted_tokens)[0] -cne 'LT_M1_SANDBOX_TESTS_AGENT_TOKEN_20261008') { throw 'EVENT_IDENTITY_MISMATCH' }
# Redirect the existing Edge tab to the exact configured Controller chat, without typing.
$diag=& (Join-Path $root 'chatgpt-bridge.ps1') -Once -DryRun | Select-Object -Last 1 | ConvertFrom-Json
$cfg=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'bridge-config.json')|ConvertFrom-Json
if(!$diag.ok -or $diag.url -cne $cfg.chat_url) { throw 'BRIDGE_CHAT_IDENTITY_MISMATCH' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class M1SafeDraft {
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a,uint b,bool x);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[StructLayout(LayoutKind.Sequential)]public struct LASTINPUTINFO{public uint cbSize;public uint dwTime;}
[DllImport("user32.dll")]public static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
[DllImport("kernel32.dll")]public static extern uint GetTickCount();
}
'@
$last=New-Object M1SafeDraft+LASTINPUTINFO
$last.cbSize=[Runtime.InteropServices.Marshal]::SizeOf($last)
if(![M1SafeDraft]::GetLastInputInfo([ref]$last)) { throw 'USER_IDLE_UNAVAILABLE' }
$idle=([int64][M1SafeDraft]::GetTickCount()-[int64]$last.dwTime+4294967296)%4294967296
if($idle -lt 5000) { throw 'USER_ACTIVE' }
$p=Get-Process -Id ([int]$diag.cursor_pid) -ErrorAction Stop
$rootUI=[System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
$all=$rootUI.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$editor=$null;$url=''
foreach($x in $all) { try {
 if($x.Current.ClassName -eq 'OmniboxViewViews') { $v=$null;if($x.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$v)) { $url=[string]$v.Current.Value } }
 if(!$x.Current.IsOffscreen -and $x.Current.ClassName -eq 'ProseMirror' -and $x.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit) { $editor=$x }
} catch {} }
if($url -cne $cfg.chat_url -or !$editor) { throw 'TARGET_COMPOSER_UNVERIFIED' }
$vp=$null;$tp=$null
$actual=if($editor.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$vp)){[string]$vp.Current.Value}elseif($editor.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$tp)){[string]$tp.DocumentRange.GetText(-1)}else{''}
$expected=@(
 '【系统提示｜本地 Controller Loop 自动通知（非 ChatGPT 平台系统消息）】',
 '本地调度批次进入终态；核实 ACCEPTED 或 FAILED，不要自行假定成功。',
 'CONTROLLER_BRIDGE_EVENT_V1',
 'EVENT_TYPE: BATCH_TERMINAL',
 ('EVENT_ID: '+$id),
 'BATCH_ID: LT_M1_SANDBOX_TESTS_WAVE_20261008',
 ('EVENT_FILE: '+$file),
 '',
 '请读取本机事件文件、对应的 state/collection 和总 Batch ledger；先独立审查证据，再继续当前批次。此消息是唤醒通知，不代表任务已经验收通过。'
) -join [Environment]::NewLine
if(($actual -replace '\s+','') -cne ($expected -replace '\s+','')) { throw 'DRAFT_MISMATCH_UNTOUCHED' }
$h=$p.MainWindowHandle;$junk=[uint32]0
$front=[M1SafeDraft]::GetWindowThreadProcessId([M1SafeDraft]::GetForegroundWindow(),[ref]$junk)
$target=[M1SafeDraft]::GetWindowThreadProcessId($h,[ref]$junk)
$me=[M1SafeDraft]::GetCurrentThreadId()
[void][M1SafeDraft]::AttachThreadInput($me,$front,$true)
[void][M1SafeDraft]::AttachThreadInput($me,$target,$true)
[void][M1SafeDraft]::SetForegroundWindow($h)
[void][M1SafeDraft]::AttachThreadInput($me,$target,$false)
[void][M1SafeDraft]::AttachThreadInput($me,$front,$false)
if([M1SafeDraft]::GetForegroundWindow() -ne $h) { throw 'FOCUS_FAILED' }
$editor.SetFocus()
Start-Sleep -Milliseconds 150
if([System.Windows.Automation.AutomationElement]::FocusedElement.Current.ClassName -ne 'ProseMirror') { throw 'EDIT_FOCUS_UNVERIFIED' }
[System.Windows.Forms.SendKeys]::SendWait('^a')
[System.Windows.Forms.SendKeys]::SendWait('{BACKSPACE}')
Start-Sleep -Milliseconds 450
$vp=$null;$tp=$null
$after=if($editor.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$vp)){[string]$vp.Current.Value}elseif($editor.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$tp)){[string]$tp.DocumentRange.GetText(-1)}else{''}
if($after -ceq ($editor.Current.Name+"`n") -or $after -ceq ($editor.Current.Name+"`r`n")){ $after='' }
if(($after -replace '\s+','').Length -gt 0) { throw 'CLEAR_VERIFICATION_FAILED' }
$dest=Join-Path $root ('events\suppressed\'+$id+'.controller-acknowledged.json')
Move-Item -LiteralPath $file -Destination $dest -ErrorAction Stop
[pscustomobject]@{ok=$true;code='EVENT_DRAFT_CLEARED_AND_ACKNOWLEDGED';path=$dest}|ConvertTo-Json -Compress
