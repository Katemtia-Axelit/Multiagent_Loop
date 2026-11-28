param(
  [string]$Config = (Join-Path $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) 'bridge-config.json'),
  [switch]$Once,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

if (-not ('ControllerBridgeWin32' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ControllerBridgeWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
}
"@
}

# Allow tests to redirect all IO to an isolated temp root.
if ($env:BRIDGE_ROOT_OVERRIDE -and (Test-Path -LiteralPath $env:BRIDGE_ROOT_OVERRIDE)) {
  $Root = $env:BRIDGE_ROOT_OVERRIDE
} else {
  $Root = if ($env:BRIDGE_ROOT_OVERRIDE) { $env:BRIDGE_ROOT_OVERRIDE } elseif ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
}
$Events = Join-Path $Root 'events'
$Sent = Join-Path $Events 'sent'
$Failed = Join-Path $Events 'failed'
$Suppressed = Join-Path $Events 'suppressed'
$Inflight = Join-Path $Events 'inflight'
$Batches = Join-Path $Root 'batches'
$States = Join-Path $Root 'state'
$Log = Join-Path $Root 'logs\chatgpt-bridge.log'
foreach($p in @($Events,$Sent,$Failed,$Suppressed,$Inflight,(Split-Path $Log -Parent))){ New-Item -ItemType Directory -Force -Path $p | Out-Null }

function Log([string]$Message) {
  $line = ([DateTime]::UtcNow.ToString('o') + ' ' + $Message)
  Add-Content -Encoding UTF8 -LiteralPath $Log -Value $line
}

function Normalize-Text([string]$Text) {
  if ($null -eq $Text) { return '' }
  return ($Text -replace '\s+', '')
}

function Test-UserIdle([int]$MinimumMs=5000) {
  try {
    $info=New-Object ControllerBridgeWin32+LASTINPUTINFO
    $info.cbSize=[System.Runtime.InteropServices.Marshal]::SizeOf($info)
    if (-not [ControllerBridgeWin32]::GetLastInputInfo([ref]$info)) {
      return @{ok=$false;code='INPUT_IDLE_UNAVAILABLE'}
    }
    $now=[int64][ControllerBridgeWin32]::GetTickCount()
    $elapsed=($now-[int64]$info.dwTime+4294967296) % 4294967296
    if ($elapsed -lt $MinimumMs) {
      return @{ok=$false;code='USER_ACTIVE';idle_ms=[int]$elapsed}
    }
    return @{ok=$true;code='USER_IDLE';idle_ms=[int]$elapsed}
  } catch {
    return @{ok=$false;code='INPUT_IDLE_UNAVAILABLE'}
  }
}

function Focus-WindowVerified([IntPtr]$Hwnd) {
  $null = [ControllerBridgeWin32]::ShowWindow($Hwnd, 9)
  Start-Sleep -Milliseconds 200
  $dummy = 0
  $fg = [ControllerBridgeWin32]::GetForegroundWindow()
  $fgThread = [ControllerBridgeWin32]::GetWindowThreadProcessId($fg, [ref]$dummy)
  $targetThread = [ControllerBridgeWin32]::GetWindowThreadProcessId($Hwnd, [ref]$dummy)
  $me = [ControllerBridgeWin32]::GetCurrentThreadId()
  $null = [ControllerBridgeWin32]::AttachThreadInput($me, $fgThread, $true)
  $null = [ControllerBridgeWin32]::AttachThreadInput($me, $targetThread, $true)
  $null = [ControllerBridgeWin32]::SetForegroundWindow($Hwnd)
  $null = [ControllerBridgeWin32]::AttachThreadInput($me, $targetThread, $false)
  $null = [ControllerBridgeWin32]::AttachThreadInput($me, $fgThread, $false)
  Start-Sleep -Milliseconds 300
  return ([ControllerBridgeWin32]::GetForegroundWindow() -eq $Hwnd)
}

function Root-Element($Proc) {
  return [System.Windows.Automation.AutomationElement]::FromHandle($Proc.MainWindowHandle)
}

function Read-Omnibox($Proc) {
  $root = Root-Element $Proc
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
    'view_1017'
  )
  $e = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if (-not $e) { return $null }
  try {
    return $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  } catch { return $null }
}

function Find-TargetEdge([string]$Url) {
  $wins = @(Get-Process -Name msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
  foreach($p in $wins) {
    $value = Read-Omnibox $p
    if ($value -eq $Url) { return $p }
  }
  return $null
}

function Ensure-TargetEdge($Cfg) {
  $p = Find-TargetEdge ([string]$Cfg.chat_url)
  if ($p) { return $p }
  if (-not [bool]$Cfg.allow_open_chat) { return $null }

  Start-Process -FilePath 'msedge.exe' -ArgumentList @([string]$Cfg.chat_url) | Out-Null
  $deadline = [DateTime]::UtcNow.AddSeconds(20)
  while([DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $p = Find-TargetEdge ([string]$Cfg.chat_url)
    if ($p) { return $p }
  }
  return $null
}

function Find-Composer($Proc) {
  $root = Root-Element $Proc
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  for($i=0;$i -lt $all.Count;$i++) {
    $e=$all.Item($i)
    try {
      if (-not $e.Current.IsOffscreen -and
          $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
          [string]$e.Current.ClassName -match '(^|\s)ProseMirror(\s|$)') { return $e }
    } catch {}
  }
  return $null
}

function Assistant-Busy($Proc) {
  $root = Root-Element $Proc
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $stopZh = ([string][char]0x505C) + ([char]0x6B62)
  $stopGeneratingZh = $stopZh + ([char]0x751F) + ([char]0x6210)
  foreach($e in $all) {
    try {
      if ($e.Current.IsOffscreen) { continue }
      if ($e.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) { continue }
      $n=[string]$e.Current.Name
      if ($n -eq 'Stop' -or $n -eq $stopZh -or $n -eq $stopGeneratingZh) { return $true }
    } catch {}
  }
  return $false
}

function Task-Event-BatchDisposition([string]$TaskToken) {
  if (-not $TaskToken -or -not (Test-Path -LiteralPath $Batches)) { return 'ALLOW' }
  foreach($f in Get-ChildItem -LiteralPath $Batches -File -Filter '*.json' -ErrorAction SilentlyContinue) {
    try {
      $b=Get-Content -Raw -Encoding UTF8 -LiteralPath $f.FullName | ConvertFrom-Json
      if ($b.status -notin @('RUNNING','WAITING_CONTROLLER','WAITING_CONTROLLER_FOLLOWUP')) { continue }
      if (@($b.workers | Where-Object { [string]$_.task_token -eq $TaskToken }).Count -ne 1) { continue }
      $updated=[datetime]::Parse([string]$b.updated_at).ToUniversalTime()
      $age=[datetime]::UtcNow.Subtract($updated).TotalSeconds
      if ($b.status -eq 'RUNNING') {
        # Wait briefly for the live scheduler to aggregate the batch; if it dies,
        # the single-task event is preserved and becomes the fallback wakeup.
        if ($age -lt 60) { return 'DEFER' }
        return 'ALLOW'
      }
      # Scheduler already handed this batch to Controller or decided follow-up.
      return 'SUPPRESS'
    } catch { return 'DEFER' }
  }
  return 'ALLOW'
}

function Read-JsonMaybe([string]$Path) {
  try {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    return (Get-Content -Raw -Encoding UTF8 -LiteralPath $Path | ConvertFrom-Json)
  } catch { return $null }
}

function Event-StillActionable($Event) {
  $type=[string]$Event.event_type
  $batchId=[string]$Event.batch_id
  $taskToken=[string]$Event.task_token

  if ($type -like 'BATCH_*') {
    if (-not $batchId) { return @{ok=$false;code='EVENT_IDENTITY_MISSING'} }
    $bp=Join-Path $Batches (($batchId -replace '[^A-Za-z0-9_.-]+','_')+'.json')
    $b=Read-JsonMaybe $bp
    if (-not $b) { return @{ok=$false;code='EVENT_STATE_UNAVAILABLE'} }
    switch($type) {
      'BATCH_CONTROLLER_REVIEW_REQUIRED' { return @{ok=$true;actionable=($b.status -eq 'WAITING_CONTROLLER' -and $b.wait_reason -eq 'CONTROLLER_REVIEW_REQUIRED')} }
      'BATCH_CONTROLLER_DECISION_REQUIRED' { return @{ok=$true;actionable=($b.status -eq 'WAITING_CONTROLLER' -and $b.wait_reason -eq 'TASK_NEEDS_CONTROLLER_DECISION')} }
      'BATCH_REVIEW_NOT_ACCEPTED' { return @{ok=$true;actionable=($b.status -eq 'WAITING_CONTROLLER_FOLLOWUP')} }
      'BATCH_TERMINAL' { return @{ok=$true;actionable=($b.status -in @('ACCEPTED','FAILED'))} }
      'BATCH_TIMEOUT' { return @{ok=$true;actionable=($b.status -eq 'TIMEOUT')} }
      'BATCH_LONG_RUNNING_REVIEW_REQUIRED' {
        $token=[string]$Event.detail.task_token
        if (-not $token -or $b.status -ne 'RUNNING') { return @{ok=$true;actionable=$false} }
        $row=@($b.workers | Where-Object { [string]$_.task_token -eq $token })
        if ($row.Count -ne 1) { return @{ok=$true;actionable=$false} }
        $sp=Join-Path $States (($token -replace ':','_')+'.json')
        $state=Read-JsonMaybe $sp
        return @{ok=$true;actionable=($null -ne $state -and [string]$state.state -in @('RUNNING','DISPATCHED','HANDOFF_FOUND'))}
      }
      default { return @{ok=$true;actionable=$true} }
    }
  }

  if ($type -like 'TASK_*') {
    if (-not $taskToken) { return @{ok=$false;code='EVENT_IDENTITY_MISSING'} }
    $sp=Join-Path $States (($taskToken -replace ':','_')+'.json')
    $s=Read-JsonMaybe $sp
    if (-not $s) { return @{ok=$false;code='EVENT_STATE_UNAVAILABLE'} }
    switch($type) {
      'TASK_NEEDS_CONTROLLER_DECISION' { return @{ok=$true;actionable=($s.state -eq 'NEEDS_CONTROLLER_DECISION')} }
      'TASK_CONTROLLER_READY' { return @{ok=$true;actionable=($s.state -eq 'CONTROLLER_READY')} }
      'TASK_TIMEOUT' { return @{ok=$true;actionable=($s.state -eq 'TIMEOUT')} }
      default { return @{ok=$true;actionable=$true} }
    }
  }

  return @{ok=$true;actionable=$true}
}

function Move-Event($File, [string]$DestinationDir, [string]$Suffix='') {
  $name=[IO.Path]::GetFileNameWithoutExtension($File.Name)
  $dest=Join-Path $DestinationDir ($name+$Suffix+'.json')
  Move-Item -LiteralPath $File.FullName -Destination $dest -Force
  return $dest
}

function Claim-Event($File) {
  $dest=Join-Path $Inflight $File.Name
  Move-Item -LiteralPath $File.FullName -Destination $dest
  return (Get-Item -LiteralPath $dest)
}

function Return-Claim($File) {
  $dest=Join-Path $Events $File.Name
  Move-Item -LiteralPath $File.FullName -Destination $dest
  return $dest
}

function Build-WakeMessage($Event, [string]$EventPath) {
  $type = [string]$Event.event_type
  $id = [string]$Event.event_id
  if (-not $id) { $id = [IO.Path]::GetFileNameWithoutExtension($EventPath) }
  $batch = [string]$Event.batch_id
  $task = [string]$Event.task_token
  $reviewTokens = @($Event.detail.review_tokens | Where-Object { $_ })
  $lines = New-Object System.Collections.Generic.List[string]
  $lines.Add('【系统提示｜本地 Controller Loop 自动通知（非 ChatGPT 平台系统消息）】')
  switch ($type) {
    'BATCH_CONTROLLER_REVIEW_REQUIRED' {
      $lines.Add('Cursor 工作批次已完成当前执行阶段，等待 Controller 验收。')
      if ($reviewTokens.Count -gt 0) { $lines.Add('待验收任务：'+($reviewTokens -join ', ')) }
    }
    'TASK_CONTROLLER_READY' { $lines.Add('Cursor 任务已完成，待 Controller 审查结果。') }
    'BATCH_CONTROLLER_DECISION_REQUIRED' { $lines.Add('Cursor 批次需要 Controller 作出决定；先读取阻塞问题。') }
    'TASK_NEEDS_CONTROLLER_DECISION' { $lines.Add('Cursor 任务遇到需要 Controller 决策的问题；先读取问题并回复。') }
    'BATCH_REVIEW_NOT_ACCEPTED' { $lines.Add('上一轮验收未通过；检查 review 后继续修正流程。') }
    'BATCH_TERMINAL' { $lines.Add('本地调度批次进入终态；核实 ACCEPTED 或 FAILED，不要自行假定成功。') }
    'BATCH_LONG_RUNNING_REVIEW_REQUIRED' {
      $lines.Add('Cursor 工作时间超出工程预算，请 Controller 诊断任务范围、重复探索、AskQuestion、Handoff 缺失或进程异常。')
      $lines.Add('任务仍在运行，本通知不会自动终止 Cursor，也不是超时失败。')
      $lines.Add('待检查任务：'+[string]$Event.detail.task_token)
      $lines.Add('已运行约 '+[string]$Event.detail.elapsed_minutes+' 分钟；检查阈值 '+[string]$Event.detail.threshold_minutes+' 分钟。')
    }
    default { $lines.Add('本地自动化发生状态变化，需 Controller 继续处理。') }
  }
  $lines.Add('CONTROLLER_BRIDGE_EVENT_V1')
  $lines.Add('EVENT_TYPE: '+$type)
  $lines.Add('EVENT_ID: '+$id)
  if ($batch) { $lines.Add('BATCH_ID: '+$batch) }
  if ($task) { $lines.Add('TASK_TOKEN: '+$task) }
  $lines.Add('EVENT_FILE: '+$EventPath)
  $lines.Add('')
  $lines.Add('请读取本机事件文件、对应的 state/collection 和总 Batch ledger；先独立审查证据，再继续当前批次。此消息是唤醒通知，不代表任务已经验收通过。')
  return ($lines -join [Environment]::NewLine)
}

function Read-ComposerText($Composer) {
  try {
    $source=''
    $raw=''
    $valuePattern=$null
    if ($Composer.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$valuePattern)) {
      $raw=[string]$valuePattern.Current.Value
      $source='ValuePattern'
    } else {
      $textPattern=$null
      if (-not $Composer.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$textPattern)) {
        return @{ok=$false;code='COMPOSER_PATTERN_UNAVAILABLE'}
      }
      $raw=[string]$textPattern.DocumentRange.GetText(-1)
      $source='TextPattern'
    }
    # Chromium exposes an EMPTY ProseMirror composer as accessible Name + newline.
    # Match only that exact UIA placeholder shape; never erase arbitrary drafts.
    $name=[string]$Composer.Current.Name
    if ($name -and ($raw -ceq ($name+"`n") -or $raw -ceq ($name+"`r`n"))) {
      $raw=''
    }
    return @{ok=$true;value=$raw;source=$source}
  } catch {
    return @{ok=$false;code='COMPOSER_READ_FAILED'}
  }
}

function Send-Message($Proc, [string]$Message) {
  $phase='BEFORE_PASTE'
  $old=$null; $had=$false
  try {
    $idle=Test-UserIdle 5000
    if (-not $idle.ok) { return @{ok=$false;code=[string]$idle.code} }
    if (Assistant-Busy $Proc) { return @{ok=$false;code='CHATGPT_BUSY'} }
    if (-not (Focus-WindowVerified $Proc.MainWindowHandle)) { return @{ok=$false;code='FOCUS_FAILED'} }
    $composer=Find-Composer $Proc
    if (-not $composer) { return @{ok=$false;code='COMPOSER_NOT_FOUND'} }
    $composer.SetFocus() | Out-Null
    Start-Sleep -Milliseconds 200
    $initial=Read-ComposerText $composer
    if (-not $initial.ok) {
      return @{ok=$false;code=[string]$initial.code}
    }
    if ((Normalize-Text ([string]$initial.value)).Length -ne 0) {
      return @{ok=$false;code='COMPOSER_NOT_EMPTY';chars=([string]$initial.value).Length}
    }

    # Recheck after focus and composer inspection: typing may have started meanwhile.
    $idle=Test-UserIdle 5000
    if (-not $idle.ok) { return @{ok=$false;code=[string]$idle.code} }
    if ([ControllerBridgeWin32]::GetForegroundWindow() -ne $Proc.MainWindowHandle) {
      return @{ok=$false;code='USER_FOCUS_CHANGED'}
    }

    try { $old=Get-Clipboard -Raw -ErrorAction Stop; $had=$null -ne $old } catch {}
    Set-Clipboard -Value $Message
    Start-Sleep -Milliseconds 150
    $phase='PASTE_STARTED'
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 350
    $pasted=Read-ComposerText $composer
    if (-not $pasted.ok) {
      return @{ok=$false;code='PASTE_VERIFY_AMBIGUOUS';reason=[string]$pasted.code}
    }
    if ((Normalize-Text ([string]$pasted.value)) -ne (Normalize-Text $Message)) {
      # Do not clear or overwrite a user's draft if the UI changed during paste.
      return @{ok=$false;code='PASTE_VERIFY_AMBIGUOUS';expected=$Message.Length;actual=([string]$pasted.value).Length}
    }

    $phase='ENTER_STARTED'
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    Start-Sleep -Milliseconds 700
    $composer2=Find-Composer $Proc
    if (-not $composer2) {
      return @{ok=$false;code='SUBMIT_VERIFY_FAILED';reason='COMPOSER_DISAPPEARED'}
    }
    $after=Read-ComposerText $composer2
    if (-not $after.ok) {
      return @{ok=$false;code='SUBMIT_VERIFY_FAILED';reason=[string]$after.code}
    }
    if ((Normalize-Text ([string]$after.value)).Length -ne 0) {
      return @{ok=$false;code='SUBMIT_VERIFY_FAILED';remaining=([string]$after.value).Length}
    }
    return @{ok=$true;code='SENT'}
  } catch {
    if ($phase -eq 'BEFORE_PASTE') {
      return @{ok=$false;code='COMPOSER_UI_ERROR';stage=$phase}
    }
    return @{ok=$false;code='AMBIGUOUS_SEND_ERROR';stage=$phase}
  } finally {
    try { if($had){Set-Clipboard -Value $old} } catch {}
  }
}

function Recover-InFlightPaste($Cfg, $Claim) {
  $attemptMarker=Join-Path $Inflight ($Claim.BaseName+'.submit-attempted')
  # A prior Enter may already have submitted: never send that event twice.
  if (Test-Path -LiteralPath $attemptMarker) {
    return @{ok=$false;code='INFLIGHT_SUBMIT_ALREADY_ATTEMPTED';event=$Claim.FullName}
  }
  $e=Read-JsonMaybe $Claim.FullName
  if (-not $e) { return @{ok=$false;code='INFLIGHT_INVALID'} }
  $action=Event-StillActionable $e
  if (-not $action.ok -or -not $action.actionable) { return @{ok=$false;code='INFLIGHT_NOT_ACTIONABLE'} }
  $idle=Test-UserIdle 5000
  if (-not $idle.ok) { return @{ok=$false;code=[string]$idle.code} }
  $target=Ensure-TargetEdge $Cfg
  if (-not $target) { return @{ok=$false;code='TARGET_CHAT_NOT_FOUND'} }
  if (Assistant-Busy $target) { return @{ok=$false;code='CHATGPT_BUSY'} }
  if (-not (Focus-WindowVerified $target.MainWindowHandle)) { return @{ok=$false;code='FOCUS_FAILED'} }
  $composer=Find-Composer $target
  if (-not $composer) { return @{ok=$false;code='COMPOSER_NOT_FOUND'} }
  $read=Read-ComposerText $composer
  if (-not $read.ok) { return @{ok=$false;code='INFLIGHT_COMPOSER_UNREADABLE'} }
  $expected=Build-WakeMessage $e $Claim.FullName
  if ((Normalize-Text ([string]$read.value)) -cne (Normalize-Text $expected)) {
    # Unknown draft or already submitted: never retry, clear, or overwrite.
    return @{ok=$false;code='INFLIGHT_DRAFT_MISMATCH'}
  }
  $idle=Test-UserIdle 5000
  if (-not $idle.ok -or (Assistant-Busy $target)) { return @{ok=$false;code='INFLIGHT_NOT_IDLE'} }
  # Persist attempted submission BEFORE Enter: after an uncertain result no retry.
  New-Item -ItemType File -Path $attemptMarker -ErrorAction Stop | Out-Null
  $composer.SetFocus() | Out-Null
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 800
  $afterComposer=Find-Composer $target
  if (-not $afterComposer) { return @{ok=$false;code='INFLIGHT_SUBMIT_AMBIGUOUS'} }
  $after=Read-ComposerText $afterComposer
  if (-not $after.ok -or (Normalize-Text ([string]$after.value)).Length -ne 0) {
    return @{ok=$false;code='INFLIGHT_SUBMIT_AMBIGUOUS'}
  }
  try {
    $dest=Move-Event $Claim $Sent '.sent'
  }catch { return @{ok=$false;code='INFLIGHT_FINALIZE_FAILED'} }
  Log ('RECOVERED_SENT '+[string]$e.event_type+' '+$dest)
  return @{ok=$true;code='INFLIGHT_RECOVERED_SENT';destination=$dest}
}

function Process-Once($Cfg, [bool]$IsDryRun) {
  if (-not $IsDryRun) {
    $ambiguous=@(Get-ChildItem -LiteralPath $Inflight -File -Filter '*.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime,Name)
    if ($ambiguous.Count -gt 0) {
      if ($ambiguous.Count -eq 1) { return (Recover-InFlightPaste $Cfg $ambiguous[0]) }
      return @{
        ok=$false; code='AMBIGUOUS_INFLIGHT_PRESENT';
        files=@($ambiguous | ForEach-Object { $_.FullName })
      }
    }
  }

  $files=@(Get-ChildItem -LiteralPath $Events -File -Filter '*.json' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime,Name)
  if (-not $IsDryRun -and $files.Count -eq 0) {
    return @{ok=$true;code='NO_PENDING_EVENTS'}
  }

  if ($IsDryRun) {
    $target=Ensure-TargetEdge $Cfg
    if (-not $target) {
      Log 'TARGET_CHAT_NOT_FOUND'
      return @{ok=$false;code='TARGET_CHAT_NOT_FOUND'}
    }
    $busy=Assistant-Busy $target
    $composer=Find-Composer $target
    $composerRead=if ($composer) { Read-ComposerText $composer } else { $null }
    return @{
      ok=$true; code='DRY_RUN_OK'; url=(Read-Omnibox $target);
      chatgpt_busy=$busy; composer_found=($null -ne $composer); cursor_pid=$target.Id;
      composer_readable=($null -ne $composerRead -and $composerRead.ok);
      composer_empty=($null -ne $composerRead -and $composerRead.ok -and (Normalize-Text ([string]$composerRead.value)).Length -eq 0);
      input_idle=(Test-UserIdle 5000)
    }
  }

  foreach($f in $files) {
    try { $e=Get-Content -Raw -Encoding UTF8 -LiteralPath $f.FullName | ConvertFrom-Json }
    catch {
      Move-Event $f $Failed '.invalid-json' | Out-Null
      continue
    }

    if (@($Cfg.handled_event_types) -notcontains [string]$e.event_type) {
      Move-Event $f $Suppressed '.unhandled' | Out-Null
      continue
    }

    $action=Event-StillActionable $e
    if (-not $action.ok) {
      Log ('DEFER '+[string]$e.event_type+' '+[string]$action.code)
      return @{ok=$false;code=[string]$action.code;event=$f.FullName}
    }
    if (-not $action.actionable) {
      $dest=Move-Event $f $Suppressed '.stale'
      Log ('SUPPRESS_STALE '+[string]$e.event_type+' '+$dest)
      continue
    }

    if ($e.event_type -eq 'TASK_CONTROLLER_READY') {
      $disposition=Task-Event-BatchDisposition ([string]$e.task_token)
      if ($disposition -eq 'SUPPRESS') {
        Move-Event $f $Suppressed '.batch-owned' | Out-Null
        continue
      }
      if ($disposition -eq 'DEFER') {
        Log ('DEFER_TASK_READY_FOR_BATCH '+[string]$e.task_token)
        return @{ok=$false;code='WAIT_BATCH_AGGREGATION';event=$f.FullName}
      }
    }

    # Do not open a browser, change tabs or steal focus while the user is active.
    $idle=Test-UserIdle 5000
    if (-not $idle.ok) {
      return @{ok=$false;code=[string]$idle.code;event=$f.FullName}
    }
    $target=Ensure-TargetEdge $Cfg
    if (-not $target) {
      Log 'TARGET_CHAT_NOT_FOUND'
      return @{ok=$false;code='TARGET_CHAT_NOT_FOUND';event=$f.FullName}
    }

    if (Assistant-Busy $target) {
      return @{ok=$false;code='CHATGPT_BUSY';event=$f.FullName}
    }

    try { $claim=Claim-Event $f }
    catch {
      Log ('CLAIM_FAILED '+[string]$e.event_type+' '+[string]$_.Exception.Message)
      return @{ok=$false;code='EVENT_CLAIM_FAILED';event=$f.FullName}
    }

    $msg=Build-WakeMessage $e $claim.FullName
    try {
      # PowerShell variables are case-insensitive: $sent would shadow the $Sent
      # destination directory. Keep the send result in a distinct variable.
      $sendResult=Send-Message $target $msg
    } catch {
      # An unexpected exception after claiming must not crash the daemon or
      # retry an event whose submit state is unknown.
      $sendResult=@{ok=$false;code='UNCAUGHT_SEND_EXCEPTION'}
      Log ('SEND_EXCEPTION '+[string]$e.event_type+' '+[string]$_.Exception.GetType().Name)
    }
    if ($sendResult.ok) {
      if (-not (Test-Path -LiteralPath $claim.FullName)) {
        Log ('FINALIZE_SOURCE_MISSING '+[string]$e.event_type+' '+$claim.FullName)
        return @{ok=$false;code='EVENT_FINALIZE_SOURCE_MISSING';event=$claim.FullName}
      }
      try {
        $dest=Move-Event $claim $Sent '.sent'
      } catch {
        Log ('FINALIZE_FAILED '+[string]$e.event_type+' '+$claim.FullName)
        return @{ok=$false;code='EVENT_FINALIZE_FAILED';event=$claim.FullName}
      }
      Log ('SENT '+[string]$e.event_type+' '+$dest)
      return @{ok=$true;code='EVENT_SENT';event_type=$e.event_type;destination=$dest}
    }

    if ($sendResult.code -in @('USER_ACTIVE','INPUT_IDLE_UNAVAILABLE','USER_FOCUS_CHANGED','CHATGPT_BUSY','COMPOSER_NOT_FOUND','COMPOSER_NOT_EMPTY','FOCUS_FAILED','COMPOSER_PATTERN_UNAVAILABLE','COMPOSER_READ_FAILED','COMPOSER_UI_ERROR')) {
      $returned=Return-Claim $claim
      Log ('DEFER '+[string]$e.event_type+' '+[string]$sendResult.code+' '+$returned)
      return @{ok=$false;code=$sendResult.code;event=$returned}
    }

    # Only a failure after Enter is ambiguous: ChatGPT may already have accepted
    # the message even when the post-submit composer verification failed.
    Log ('AMBIGUOUS '+[string]$e.event_type+' '+[string]$sendResult.code+' '+$claim.FullName)
    return @{
      ok=$false; code='AMBIGUOUS_SUBMIT';
      send_code=$sendResult.code; event=$claim.FullName
    }
  }

  return @{ok=$true;code='NO_PENDING_EVENTS'}
}

$cfg=Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json
if (-not $cfg.enabled) {
  Write-Output (@{ok=$true;code='BRIDGE_DISABLED'}|ConvertTo-Json -Compress)
  exit 0
}

do {
  $result=Process-Once $cfg ([bool]$DryRun)
  Write-Output ($result|ConvertTo-Json -Depth 6 -Compress)
  if ($Once -or $DryRun) { break }
  Start-Sleep -Seconds ([Math]::Max(1,[int]$cfg.poll_seconds))
} while ($true)
