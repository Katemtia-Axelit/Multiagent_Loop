param(
  [Parameter(Mandatory=$true)][string]$Envelope,
  [int]$WatchTimeoutSec = 7200,
  [int]$PollSec = 5,
  [int]$UiLockTimeoutSec = 45,
  [switch]$NoWatch,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

if (-not ('ControllerLoopWin32' -as [type])) {
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class ControllerLoopWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
}
"@
}

$ControllerRoot = if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { $(if ($env:CONTROLLER_LOOP_ROOT) { $env:CONTROLLER_LOOP_ROOT } else { Join-Path $HOME '.cursor\controller-loop' }) }
$LoopJs = Join-Path $ControllerRoot 'controller-loop.js'

function Emit-Json($obj) {
  $obj | ConvertTo-Json -Depth 10
}

function Invoke-Loop([string[]]$Arguments) {
  $out = & node $LoopJs @Arguments 2>&1
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    throw "controller-loop.js failed ($code): $($out -join [Environment]::NewLine)"
  }
  return ($out -join [Environment]::NewLine)
}

function Mark-State([string]$Token, [string]$State, $Detail) {
  $detailJson = if ($null -ne $Detail) { $Detail | ConvertTo-Json -Compress -Depth 6 } else { '{}' }
  & node $LoopJs mark $Token $State $detailJson | Out-Null
}

function Acquire-UiDispatchLock([string]$TaskToken, [int]$TimeoutSec) {
  $lockPath = Join-Path $ControllerRoot 'dispatch-ui.lock'
  $deadline = [DateTime]::UtcNow.AddSeconds([Math]::Max(1, $TimeoutSec))
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $stream = [System.IO.File]::Open(
        $lockPath,
        [System.IO.FileMode]::OpenOrCreate,
        [System.IO.FileAccess]::ReadWrite,
        [System.IO.FileShare]::None
      )
      $meta = [ordered]@{
        pid = $PID
        task_token = $TaskToken
        acquired_at = [DateTime]::UtcNow.ToString('o')
      } | ConvertTo-Json -Compress
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($meta + [Environment]::NewLine)
      $stream.SetLength(0)
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Flush()
      return $stream
    } catch [System.IO.IOException] {
      Start-Sleep -Milliseconds 150
    }
  }
  throw "UI_DISPATCH_LOCK_TIMEOUT: another dispatcher held the IDE UI lock for more than $TimeoutSec seconds."
}

function Release-UiDispatchLock($Stream) {
  if ($null -ne $Stream) {
    try { $Stream.Dispose() } catch {}
  }
}

function Focus-ComposerVerified($Proc, $InputElement, [int]$Attempts = 3) {
  for ($attempt = 1; $attempt -le [Math]::Max(1, $Attempts); $attempt++) {
    try {
      if (-not (Focus-WindowVerified $Proc.MainWindowHandle)) {
        throw 'Cursor IDE could not be verified as foreground.'
      }
      $InputElement.SetFocus() | Out-Null
      Start-Sleep -Milliseconds 250
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      if ($null -ne $focused -and $focused.Current.ClassName -eq 'aislash-editor-input') {
        return
      }
      $got = if ($null -eq $focused) { '<null>' } else { $focused.Current.ClassName }
      throw "expected aislash-editor-input, got '$got'"
    } catch {
      if ($attempt -ge $Attempts) {
        throw "UI_FOCUS_FAILED after $Attempts attempts: $($_.Exception.Message)"
      }
      Start-Sleep -Milliseconds (200 * $attempt)
    }
  }
}

function Write-DispatchReceipt($Proc, $Env, [string]$VerifiedMode, [string]$Status) {
  $dir = Join-Path $ControllerRoot 'dispatches'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $safe = ([string]$Env.task_token) -replace ':','_'
  $target = Join-Path $dir ($safe + '.json')
  $tmp = $target + '.' + $PID + '.tmp'
  $obj = [ordered]@{
    schema_version = 1
    task_id = [string]$Env.task_id
    task_token = [string]$Env.task_token
    status = $Status
    updated_at = [DateTime]::UtcNow.ToString('o')
    cursor_pid = $Proc.Id
    cursor_window = $Proc.MainWindowTitle
    workspace = [string]$Env.workspace
    chat = [string]$Env.chat
    requested_mode = [string]$Env.mode
    verified_mode = $VerifiedMode
    ui_transport = 'Windows_UIAutomation'
  }
  $json = $obj | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($tmp, $json + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
  Move-Item -LiteralPath $tmp -Destination $target -Force
  return $target
}

function Focus-WindowVerified([IntPtr]$Hwnd) {
  $null = [ControllerLoopWin32]::ShowWindow($Hwnd, 9)
  Start-Sleep -Milliseconds 250
  $dummy = 0
  $fgThread = [ControllerLoopWin32]::GetWindowThreadProcessId([ControllerLoopWin32]::GetForegroundWindow(), [ref]$dummy)
  $targetThread = [ControllerLoopWin32]::GetWindowThreadProcessId($Hwnd, [ref]$dummy)
  $myThread = [ControllerLoopWin32]::GetCurrentThreadId()
  $null = [ControllerLoopWin32]::AttachThreadInput($myThread, $fgThread, $true)
  $null = [ControllerLoopWin32]::AttachThreadInput($myThread, $targetThread, $true)
  $null = [ControllerLoopWin32]::SetForegroundWindow($Hwnd)
  $null = [ControllerLoopWin32]::AttachThreadInput($myThread, $targetThread, $false)
  $null = [ControllerLoopWin32]::AttachThreadInput($myThread, $fgThread, $false)
  Start-Sleep -Milliseconds 350
  return ([ControllerLoopWin32]::GetForegroundWindow() -eq $Hwnd)
}

function Normalize-EditorText([string]$Text) {
  if ($null -eq $Text) { return '' }
  # Cursor's rich composer ValuePattern normalizes blank lines/whitespace.
  # Verify all non-whitespace characters exactly, matching the proven IDE UIA path.
  return ($Text -replace '\s+', '')
}

function Paste-PromptVerified($Proc, $InputElement, [string]$Prompt) {
  Focus-ComposerVerified $Proc $InputElement 3

  # Ensure the composer is empty. UIA SetValue('') is unreliable on this rich editor;
  # Ctrl+A + Backspace was previously validated in the OpenClaw IDE dispatcher.
  [System.Windows.Forms.SendKeys]::SendWait('^a')
  Start-Sleep -Milliseconds 100
  [System.Windows.Forms.SendKeys]::SendWait('{BACKSPACE}')
  Start-Sleep -Milliseconds 200
  $vp = $InputElement.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  if ((Normalize-EditorText ([string]$vp.Current.Value)).Length -ne 0) {
    throw 'COMPOSER_CLEAR_FAILED'
  }

  $oldTextClipboard = $null
  $hadTextClipboard = $false
  try {
    $oldTextClipboard = Get-Clipboard -Raw -ErrorAction Stop
    $hadTextClipboard = $null -ne $oldTextClipboard
  } catch {}

  try {
    Set-Clipboard -Value $Prompt
    Start-Sleep -Milliseconds 250
    $clip = Get-Clipboard -Raw
    if ((Normalize-EditorText $clip) -ne (Normalize-EditorText $Prompt)) {
      throw 'CLIPBOARD_VERIFY_FAILED'
    }

    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 500

    $actual = [string]$vp.Current.Value
    if ((Normalize-EditorText $actual) -ne (Normalize-EditorText $Prompt)) {
      [System.Windows.Forms.SendKeys]::SendWait('^a')
      Start-Sleep -Milliseconds 100
      [System.Windows.Forms.SendKeys]::SendWait('{BACKSPACE}')
      throw "PROMPT_VERIFY_FAILED: expected=$($Prompt.Length) actual=$($actual.Length)"
    }
  }
  finally {
    try {
      if ($hadTextClipboard) {
        Set-Clipboard -Value $oldTextClipboard
      }
    } catch {}
  }
}

function Get-CursorIdeWindow([string]$Workspace) {
  $wins = @(Get-Process -Name Cursor -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
  if ($wins.Count -eq 0) { throw 'WORKSPACE_NOT_OPEN: no visible Cursor IDE window found.' }

  $leaf = Split-Path -Leaf ([string]$Workspace).TrimEnd('\','/')
  if (-not $leaf) { throw 'WORKSPACE_NOT_OPEN: workspace basename is empty.' }

  $matches = @($wins | Where-Object {
    $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($leaf, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
  })

  if ($matches.Count -eq 0) {
    $titles = ($wins | ForEach-Object { $_.MainWindowTitle }) -join ' | '
    throw "WORKSPACE_NOT_OPEN: no visible Cursor IDE window title contains workspace '$leaf'. Visible: $titles"
  }
  if ($matches.Count -gt 1) {
    $titles = ($matches | ForEach-Object { "PID=$($_.Id) TITLE=$($_.MainWindowTitle)" }) -join ' | '
    throw "AMBIGUOUS_WORKSPACE_WINDOW: multiple Cursor IDE windows match '$leaf': $titles"
  }
  return $matches[0]
}

function Get-RootElement($proc) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  return [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
}

function Find-FirstByClass($root, [string]$className) {
  $cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ClassNameProperty,
    $className
  )
  return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
}

function Find-NewAgentButton($root) {
  $all = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  for ($i = 0; $i -lt $all.Count; $i++) {
    $e = $all.Item($i)
    try {
      if (
        $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        $e.Current.Name -like 'New Agent*'
      ) {
        return $e
      }
    } catch {}
  }
  return $null
}

function Find-ModeDropdown($root) {
  $all = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  for ($i = 0; $i -lt $all.Count; $i++) {
    $e = $all.Item($i)
    try {
      $aid = [string]$e.Current.AutomationId
      if (
        $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Group -and
        $aid -like '*unifieddropdown'
      ) {
        return $e
      }
    } catch {}
  }
  return $null
}

function Get-CurrentMode($root) {
  $drop = Find-ModeDropdown $root
  if ($null -eq $drop) { return $null }

  $modes = @('Agent','Ask','Plan','Debug','Multitask')
  $texts = $drop.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  for ($i = 0; $i -lt $texts.Count; $i++) {
    $e = $texts.Item($i)
    try {
      if (
        $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text -and
        $modes -contains ([string]$e.Current.Name)
      ) {
        return [string]$e.Current.Name
      }
    } catch {}
  }
  return $null
}

function Set-CursorMode($Proc, [string]$TargetMode) {
  if (@('Agent','Ask','Plan','Debug') -notcontains $TargetMode) {
    throw "MODE_UNSUPPORTED: '$TargetMode'. Internal Multitask is intentionally disabled."
  }

  $root = Get-RootElement $Proc
  $current = Get-CurrentMode $root
  if ($current -eq $TargetMode) { return $current }
  if (-not $current) { throw 'MODE_DETECT_FAILED: current Cursor mode not found.' }

  $drop = Find-ModeDropdown $root
  if ($null -eq $drop) { throw 'MODE_DROPDOWN_NOT_FOUND' }
  $dropId = [string]$drop.Current.AutomationId
  $suffixMap = @{
    'Agent' = 'agent'
    'Plan' = 'plan'
    'Debug' = 'debug'
    'Ask' = 'chat'
  }

  $invoke = $drop.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $invoke.Invoke()
  Start-Sleep -Milliseconds 350

  $root = Get-RootElement $Proc
  $targetAid = 'composer-mode-' + $dropId + '-' + $suffixMap[$TargetMode]
  $all = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  $item = $null
  for ($i = 0; $i -lt $all.Count; $i++) {
    $e = $all.Item($i)
    try {
      if ([string]$e.Current.AutomationId -eq $targetAid) {
        $item = $e
        break
      }
    } catch {}
  }
  if ($null -eq $item) {
    throw "MODE_MENU_ITEM_NOT_FOUND: $TargetMode ($targetAid)"
  }

  $itemInvoke = $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $itemInvoke.Invoke()
  Start-Sleep -Milliseconds 450

  $root = Get-RootElement $Proc
  $actual = Get-CurrentMode $root
  if ($actual -ne $TargetMode) {
    throw "MODE_VERIFY_FAILED: requested=$TargetMode actual=$actual"
  }
  return $actual
}

$resolvedEnvelope = (Resolve-Path -LiteralPath $Envelope).Path
$env = Get-Content -Raw -LiteralPath $resolvedEnvelope -Encoding UTF8 | ConvertFrom-Json

if ($env.schema_version -ne 1) { throw 'Unsupported envelope schema_version.' }
if ($env.chat -ne 'NEW') { throw 'Dispatcher v0 requires chat=NEW.' }
if (@('Agent','Ask','Plan','Debug') -notcontains [string]$env.mode) { throw "Dispatcher v0.2 unsupported mode: $($env.mode)" }
if ($env.subagent_policy -ne 'DENY_INTERNAL') { throw 'Dispatcher v0 requires subagent_policy=DENY_INTERNAL.' }
if ($env.handoff_policy -ne 'HISTORICAL_BY_TASK_TOKEN') { throw 'Unsupported handoff_policy.' }
if (-not $env.task_token) { throw 'task_token missing.' }
if (-not $env.workspace) { throw 'workspace missing.' }
if (-not $env.prompt) { throw 'prompt missing.' }
if (-not ([string]$env.prompt).Contains([string]$env.task_token)) {
  throw 'Prompt does not contain the exact TASK_TOKEN.'
}
if (-not (Test-Path -LiteralPath ([string]$env.workspace))) {
  throw "Workspace does not exist: $($env.workspace)"
}
if (-not (Test-Path -LiteralPath $LoopJs)) { throw "Missing controller-loop.js: $LoopJs" }

# Register first. Token collisions fail here before any UI action.
$register = Invoke-Loop @('register', $resolvedEnvelope)

if ($DryRun) {
  $dryLock = $null
  try {
    $dryLock = Acquire-UiDispatchLock ([string]$env.task_token) $UiLockTimeoutSec
    $proc = Get-CursorIdeWindow ([string]$env.workspace)
    $root = Get-RootElement $proc
    $newAgent = Find-NewAgentButton $root
    $input = Find-FirstByClass $root 'aislash-editor-input'
    Emit-Json ([ordered]@{
      ok = $true
      code = 'DRY_RUN_OK'
      task_token = [string]$env.task_token
      workspace = [string]$env.workspace
      cursor_pid = $proc.Id
      cursor_window = $proc.MainWindowTitle
      target = 'EXISTING_IDE'
      new_agent_button_found = ($null -ne $newAgent)
      chat_input_found = ($null -ne $input)
      prompt_chars = ([string]$env.prompt).Length
      current_mode = (Get-CurrentMode $root)
      requested_mode = [string]$env.mode
      ui_lock = 'ACQUIRED'
    })
  }
  finally {
    Release-UiDispatchLock $dryLock
  }
  exit 0
}

$uiLock = $null
try {
  # Serialize the physical IDE composer. Multiple top-level dispatch processes may
  # be launched concurrently by the Controller, but only one may manipulate Cursor UI at a time.
  $uiLock = Acquire-UiDispatchLock ([string]$env.task_token) $UiLockTimeoutSec

  # IDE-first: target the already-open project IDE. Never open/reuse a different workspace/window.
  $proc = Get-CursorIdeWindow ([string]$env.workspace)
  $root = Get-RootElement $proc

  # NEW CHAT: invoke the exposed Cursor "New Agent" control directly via UIA.
  $newAgent = Find-NewAgentButton $root
  if ($null -eq $newAgent) { throw 'UIA could not find Cursor New Agent button.' }
  $invoke = $newAgent.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $invoke.Invoke()
  Start-Sleep -Milliseconds 700

  # Re-query after the chat UI changes and deterministically select the requested mode.
  $root = Get-RootElement $proc
  $input = Find-FirstByClass $root 'aislash-editor-input'
  if ($null -eq $input) { throw 'UIA could not find Cursor Agent input.' }

  $verifiedMode = Set-CursorMode $proc ([string]$env.mode)

  # Mode switching may rebuild the composer subtree.
  $root = Get-RootElement $proc
  $input = Find-FirstByClass $root 'aislash-editor-input'
  if ($null -eq $input) { throw 'UIA could not find Cursor input after mode selection.' }

  Paste-PromptVerified $proc $input ([string]$env.prompt)
  $dispatchReceipt = Write-DispatchReceipt $proc $env ([string]$verifiedMode) 'PREPARED'

  # Submit through the proven IDE composer path: verified focus + Enter.
  # Invoking the surrounding send-with-mode group does not reliably submit.
  Focus-ComposerVerified $proc $input 3
  Start-Sleep -Milliseconds 150
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Start-Sleep -Milliseconds 600

  # Successful submission clears the composer to whitespace/newline only.
  $root = Get-RootElement $proc
  $postInput = Find-FirstByClass $root 'aislash-editor-input'
  if ($null -ne $postInput) {
    $postVp = $postInput.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ((Normalize-EditorText ([string]$postVp.Current.Value)).Length -ne 0) {
      throw 'SUBMIT_VERIFY_FAILED: composer still contains non-whitespace text after Enter.'
    }
  }

  $dispatchReceipt = Write-DispatchReceipt $proc $env ([string]$verifiedMode) 'SUBMITTED'

  Mark-State ([string]$env.task_token) 'DISPATCHED' ([ordered]@{
    cursor_pid = $proc.Id
    workspace = [string]$env.workspace
    mode = [string]$env.mode
    verified_mode = [string]$verifiedMode
    ui_transport = 'Windows_UIAutomation'
    dispatch_receipt = [string]$dispatchReceipt
  })

  $watchPid = $null
  if (-not $NoWatch) {
    $safe = ([string]$env.task_token) -replace ':','_'
    $stdout = Join-Path $ControllerRoot ("logs\$safe.watch.log")
    $stderr = Join-Path $ControllerRoot ("logs\$safe.watch.err.log")
    $watch = Start-Process -FilePath 'node.exe' -ArgumentList @(
      $LoopJs, 'watch', [string]$env.task_token, [string]$WatchTimeoutSec, [string]$PollSec
    ) -RedirectStandardOutput $stdout -RedirectStandardError $stderr -WindowStyle Hidden -PassThru
    $watchPid = $watch.Id
  }

  Emit-Json ([ordered]@{
    ok = $true
    code = 'DISPATCHED'
    task_id = [string]$env.task_id
    task_token = [string]$env.task_token
    workspace = [string]$env.workspace
    mode = [string]$env.mode
    verified_mode = [string]$verifiedMode
    dispatch_receipt = [string]$dispatchReceipt
    cursor_pid = $proc.Id
    watcher_pid = $watchPid
    watcher_enabled = (-not $NoWatch)
  })
}
catch {
  try {
    Mark-State ([string]$env.task_token) 'DISPATCH_FAILED' ([ordered]@{ error = $_.Exception.Message })
  } catch {}
  Emit-Json ([ordered]@{
    ok = $false
    code = 'DISPATCH_FAILED'
    task_token = [string]$env.task_token
    error = $_.Exception.Message
  })
  exit 1
}
finally {
  Release-UiDispatchLock $uiLock
}
