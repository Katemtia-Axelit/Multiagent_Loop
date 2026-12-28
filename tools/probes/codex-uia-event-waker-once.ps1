param(
  [Parameter(Mandatory=$true)][string]$TraceDirectory,
  [Parameter(Mandatory=$true)][string]$PlansDirectory,
  [string]$ConversationId='',
  [Parameter(Mandatory=$true)][string]$ExpectedWorkspace,
  [Parameter(Mandatory=$true)][string]$ExpectedModel,
  [Parameter(Mandatory=$true)][string]$TaskId,
  [Parameter(Mandatory=$true)][string]$TaskToken,
  [Parameter(Mandatory=$true)][string]$PlanToken,
  [ValidateSet('PlanReady','BuildComplete','BuildAnomaly')][string]$Phase='PlanReady',
  [string]$TaskStartedUtc='',
  [Parameter(Mandatory=$true)][string]$CodexThreadId,
  [string]$CodexThreadTitle='',
  [string]$ExpectedGenerationId='',
  [switch]$ValidateOnly,
  [int]$TimeoutSeconds=180,
  [int]$IdleWaitSeconds=180,
  [string]$CodexThreadTitleBase64='',
  [switch]$DiagnosticLog,
  [switch]$InspectOnly,
  [switch]$ReceiptOnly,
  [string]$DataRoot=''
)

$ErrorActionPreference = 'Stop'
$localizedStopLabel = ([char]0x505c).ToString() + ([char]0x6b62).ToString()

function Normalize-Workspace([string]$Value) {
  if ($Value -match '^/([A-Za-z]):/(.*)$') {
    $Value = $Matches[1] + ':\' + $Matches[2].Replace('/', '\')
  }
  return [System.IO.Path]::GetFullPath($Value).TrimEnd('\').ToLowerInvariant()
}

function ConvertTo-UtcDateTime([object]$Value) {
  if ($Value -is [DateTimeOffset]) { return $Value.UtcDateTime }
  if ($Value -is [DateTime]) { return ([DateTime]$Value).ToUniversalTime() }
  return [DateTime]::Parse(
    [string]$Value,
    [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::RoundtripKind
  ).ToUniversalTime()
}

function Read-JsonLines([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return @() }
  $rows = @()
  foreach ($line in (Get-Content -LiteralPath $Path -Encoding UTF8)) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    try { $rows += ($line | ConvertFrom-Json) } catch { }
  }
  return $rows
}

function Get-TraceDirectories([string]$Root,[string]$Conversation) {
  if (-not [string]::IsNullOrWhiteSpace($Conversation)) {
    if (Test-Path -LiteralPath (Join-Path $Root 'session.jsonl') -PathType Leaf) { return @($Root) }
    $specific = Join-Path $Root $Conversation
    if (Test-Path -LiteralPath $specific -PathType Container) { return @($specific) }
    return @()
  }
  return @(Get-ChildItem -LiteralPath $Root -Directory -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
}

function Get-BoundSession([string]$Directory,[string]$Conversation) {
  $sessionRows = @(Read-JsonLines (Join-Path $Directory 'session.jsonl'))
  return $sessionRows | Where-Object {
    $_.conversation_id -eq $Conversation -and $_.hook_event_name -eq 'sessionStart'
  } | Select-Object -Last 1
}

function Get-ResponseRows([string]$Root,[string]$Conversation) {
  $rows = @()
  foreach ($directory in (Get-TraceDirectories $Root $Conversation)) {
    $rows += @(Read-JsonLines (Join-Path $directory 'responses.jsonl'))
  }
  return $rows
}

function Wait-ForTraceQuiet([System.IO.FileSystemWatcher]$Watcher,[int]$QuietMilliseconds=750,[int]$MaxMilliseconds=10000) {
  $quietDeadline = [DateTime]::UtcNow.AddMilliseconds($QuietMilliseconds)
  $hardDeadline = [DateTime]::UtcNow.AddMilliseconds($MaxMilliseconds)
  $watchTypes = [IO.WatcherChangeTypes]::Changed -bor [IO.WatcherChangeTypes]::Created
  while ([DateTime]::UtcNow -lt $hardDeadline) {
    $remainingQuiet = ($quietDeadline - [DateTime]::UtcNow).TotalMilliseconds
    $remainingHard = ($hardDeadline - [DateTime]::UtcNow).TotalMilliseconds
    $waitMilliseconds = [int][Math]::Max(1,[Math]::Min($remainingQuiet,$remainingHard))
    $change = $Watcher.WaitForChanged($watchTypes,$waitMilliseconds)
    if ($change.TimedOut) { return ([DateTime]::UtcNow -ge $quietDeadline) }
    $quietDeadline = [DateTime]::UtcNow.AddMilliseconds($QuietMilliseconds)
  }
  return $false
}

function Test-JsonlTailComplete([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  $tail = Get-Content -LiteralPath $Path -Tail 1 -Encoding UTF8
  if ([string]::IsNullOrWhiteSpace([string]$tail)) { return $false }
  try { $null = $tail | ConvertFrom-Json; return $true } catch { return $false }
}

function Test-TranscriptSucceeded([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-JsonlTailComplete $Path)) { return $false }
  try {
    $tail = Get-Content -LiteralPath $Path -Tail 1 -Encoding UTF8 | ConvertFrom-Json
    return $tail.type -eq 'turn_ended' -and $tail.status -eq 'success'
  } catch { return $false }
}

function Wait-ForTranscriptSucceeded([string]$Path,[int]$MaxMilliseconds=10000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($MaxMilliseconds)
  while ([DateTime]::UtcNow -lt $deadline) {
    if (Test-TranscriptSucceeded $Path) { return $true }
    Start-Sleep -Milliseconds 100
  }
  return (Test-TranscriptSucceeded $Path)
}

function Test-PlanTerminalTokenText([string]$Document,[string]$Token) {
  $normalized = [regex]::Replace($Document,'\r\n?',"`n")
  $normalized = $normalized.TrimEnd([char[]]@([char]10))
  if ([string]::IsNullOrEmpty($normalized)) { return $false }
  $lastLine = $normalized.Substring($normalized.LastIndexOf([char]10) + 1)
  return [string]::Equals($lastLine,('PLAN_TOKEN: ' + $Token),[StringComparison]::Ordinal)
}

function Test-PlanTerminalToken([string]$Path,[string]$Token) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  return Test-PlanTerminalTokenText (Get-Content -LiteralPath $Path -Raw -Encoding UTF8) $Token
}

function Select-UniqueBoundPlan([object[]]$Plans) {
  if ($Plans.Count -eq 1) { return $Plans[0] }
  if ($Plans.Count -lt 1) { return $null }
  $windows = @(Get-Process -Name 'Cursor' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
  if ($windows.Count -ne 1) { return $null }
  $titleMatch = [regex]::Match([string]$windows[0].MainWindowTitle,'^(?<plan>.*\.plan\.md)\s+-\s+.*\s+-\s+Cursor$')
  if (-not $titleMatch.Success) { return $null }
  $selectedName = [string]$titleMatch.Groups['plan'].Value
  $selected = @($Plans | Where-Object { $_.Name -ceq $selectedName })
  if ($selected.Count -eq 1) { return $selected[0] }
  return $null
}

function Test-TerminalTaskTokenText([string]$Text,[string]$Token) {
  if ([string]::IsNullOrWhiteSpace($Text)) { return $false }
  $lastLine = [string]$Text.Trim().Split([char]10)[-1].Trim()
  if ($lastLine.Length -ge 2 -and $lastLine[0] -eq [char]96 -and $lastLine[$lastLine.Length - 1] -eq [char]96) {
    $lastLine = $lastLine.Substring(1,$lastLine.Length - 2)
  }
  return $lastLine -ceq ('TASK_TOKEN: ' + $Token) -or
    $lastLine -ceq ('End exactly: TASK_TOKEN: ' + $Token) -or
    $lastLine -ceq $Token
}

function Test-BoundTaskHandoff([string]$Directory,[string]$Conversation,[string]$Generation,[string]$Token) {
  $deadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    $files = @()
    $latest = Join-Path $Directory 'LATEST_HANDOFF.md'
    if (Test-Path -LiteralPath $latest -PathType Leaf) { $files += $latest }
    $handoffDirectory = Join-Path $Directory 'handoffs'
    if (Test-Path -LiteralPath $handoffDirectory -PathType Container) {
      $files += @(Get-ChildItem -LiteralPath $handoffDirectory -File -Filter '*.md' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    }
    foreach ($file in $files) {
      try {
        $text = Get-Content -LiteralPath $file -Raw -Encoding UTF8
        $conversationMatch = [regex]::IsMatch($text,'(?m)^\|\s*Conversation ID\s*\|\s*' + [regex]::Escape($Conversation) + '\s*\|\s*$')
        $generationMatch = [regex]::IsMatch($text,'(?m)^\|\s*Generation ID\s*\|\s*' + [regex]::Escape($Generation) + '\s*\|\s*$')
        if ($conversationMatch -and $generationMatch -and $text.Contains('TASK_TOKEN: ' + $Token)) { return $true }
      } catch { }
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  return $false
}

function Normalize-Message([string]$Value) {
  $normalized = [regex]::Replace([string]$Value, '\r\n?', "`n")
  return $normalized.TrimEnd([char[]]@([char]10))
}

function Get-ValuePatternSafe([System.Windows.Automation.AutomationElement]$Element) {
  if (-not $Element) { return $null }
  $pattern = $null
  try {
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) { return $pattern }
  } catch { }
  # Some WebView-backed composer nodes expose the pattern through GetCurrentPattern
  # even when TryGetCurrentPattern transiently returns false during a tree refresh.
  try {
    $pattern = $Element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    if ($pattern -is [System.Windows.Automation.ValuePattern]) { return $pattern }
  } catch { }
  return $null
}

function Test-ElementContainsMarker([System.Windows.Automation.AutomationElement]$Element,[string]$Marker) {
  if ([string]$Element.Current.Name -like ('*' + $Marker + '*')) { return $true }
  if ($Element.Current.ControlType.ProgrammaticName -ne 'ControlType.Document') { return $false }
  $textPattern = $null
  try {
    if ($Element.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$textPattern)) {
      return ([string]$textPattern.DocumentRange.GetText(-1)).Contains($Marker)
    }
  } catch { }
  return $false
}

function Get-CodexModeReadback([object]$Elements) {
  $surfaceCount = 0
  $legacy = @()
  foreach ($element in $Elements) {
    if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Pane' -and
        $element.Current.Name -ceq 'ChatGPT') { $surfaceCount++ }
    if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
        $element.Current.Name -match 'ChatGPT$') { $legacy += $element }
  }
  if ($surfaceCount -eq 1) { return 'ChatGPT' }
  if ($legacy.Count -eq 1) { return [string]$legacy[0].Current.Name }
  return ''
}

function Get-CodexComposerControls([object]$Elements) {
  $composers = @()
  foreach ($element in $Elements) {
    if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit' -and
        ($element.Current.AutomationId -ceq 'aislash-editor-input' -or
         $element.Current.ClassName -match '(^|\s)ProseMirror(\s|$)' -or
         $element.Current.Name -match 'ChatGPT')) {
      $composers += $element
    }
  }
  return ,$composers
}

function Get-CodexComposerSnapshot([IntPtr]$WindowHandle,[string]$ThreadTitle,[string]$Marker) {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
  $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $document = $null
  $mode = $null
  $composers = @()
  $duplicate = $false
  foreach ($element in $elements) {
    if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Document') { $document = [string]$element.Current.Name }
    if (Test-ElementContainsMarker $element $Marker) { $duplicate = $true }
  }
  $mode = Get-CodexModeReadback $elements
  $composers = Get-CodexComposerControls $elements
  return [pscustomobject]@{root=$root;elements=$elements;document=$document;mode=$mode;composers=$composers;duplicate=$duplicate}
}

function Wait-ForCodexComposerSnapshot([IntPtr]$WindowHandle,[string]$ThreadTitle,[string]$Marker,[int]$MaxMilliseconds=5000) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($MaxMilliseconds)
  do {
    $snapshot = Get-CodexComposerSnapshot $WindowHandle $ThreadTitle $Marker
    if ($snapshot.document -ceq $ThreadTitle -and $snapshot.mode -match 'ChatGPT$' -and $snapshot.composers.Count -eq 1) {
      return $snapshot
    }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $deadline)
  return (Get-CodexComposerSnapshot $WindowHandle $ThreadTitle $Marker)
}

function New-Result([string]$Code,[bool]$Ok,[hashtable]$Extra=@{}) {
  $result = [ordered]@{ok=$Ok;code=$Code;task_id=$TaskId;task_token=$TaskToken;plan_token=$PlanToken;conversation_id=$ConversationId;codex_thread_id=$CodexThreadId}
  foreach ($key in $Extra.Keys) { $result[$key] = $Extra[$key] }
  return $result
}
function Get-MessageSha256([string]$Text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','').ToUpperInvariant()
  } finally { $sha.Dispose() }
}
function Clear-ExactMachineDraft([System.Windows.Automation.ValuePattern]$ValuePattern,[string]$ExpectedMessage) {
  $draftCleanup = 'NOT_EXACT_DRAFT_PRESERVED'
  $matchedBefore = $false
  $matchesAfter = $false
  $normalizedExpected = Normalize-Message $ExpectedMessage
  try {
    $currentBefore = [string]$ValuePattern.Current.Value
    if ((Normalize-Message $currentBefore) -ceq $normalizedExpected) {
      $matchedBefore = $true
      $ValuePattern.SetValue('')
      Start-Sleep -Milliseconds 100
      $currentAfter = [string]$ValuePattern.Current.Value
      if ([string]::IsNullOrWhiteSpace($currentAfter)) {
        $draftCleanup = 'CLEARED'
      } else {
        $draftCleanup = 'CLEAR_READBACK_FAILED'
        $matchesAfter = (Normalize-Message $currentAfter) -ceq $normalizedExpected
      }
    }
  } catch { $draftCleanup = 'CLEAR_FAILED' }
  return [ordered]@{
    draft_cleanup = $draftCleanup
    composer_matched_machine_message_before_cleanup = $matchedBefore
    current_composer_matches_machine_message = $matchesAfter
  }
}
function Resolve-EffectiveDataRoot {
  if (-not [string]::IsNullOrWhiteSpace($DataRoot)) { return $DataRoot }
  if (-not [string]::IsNullOrWhiteSpace($env:CONTROLLER_LOOP_ROOT)) { return $env:CONTROLLER_LOOP_ROOT }
  return ''
}
function Enter-SendBoundaryAdmission([string]$Root) {
  if ([string]::IsNullOrWhiteSpace($Root)) { return @{ ok=$true; lock_stream=$null; lock_path='' } }
  $stateDir = Join-Path $Root 'state'
  $lockPath = Join-Path $stateDir 'runtime-maintenance-admission.lock'
  $stream = $null
  try {
    if (-not (Test-Path -LiteralPath $stateDir -PathType Container)) {
      New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
    }
    $stream = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $meta = (@{ owner='codex-uia-event-waker-send-boundary'; pid=$PID; acquired_at=[DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress) + "`n"
    $bytes = [Text.Encoding]::UTF8.GetBytes($meta)
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
  } catch [System.IO.IOException] {
    return @{ ok=$false; code='RUNTIME_ADMISSION_BUSY_NO_SEND'; lock_stream=$null; lock_path='' }
  } catch {
    return @{ ok=$false; code='RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND'; lock_stream=$null; lock_path='' }
  }
  try {
    $maintPath = Join-Path $stateDir 'runtime-maintenance.json'
    if (Test-Path -LiteralPath $maintPath -PathType Leaf) {
      $maint = Get-Content -LiteralPath $maintPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($maint.schema_version -ne 1 -or -not $maint.state) {
        throw 'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND'
      }
      if ([string]$maint.state -ne 'OPEN') {
        throw 'RUNTIME_QUIESCING_NO_SEND'
      }
    }
    $scopedPath = Join-Path (Join-Path $stateDir 'cursor-wake-bindings') ($TaskToken + '.json')
    $activePath = Join-Path $stateDir 'cursor-wake-binding.json'
    $bindingPath = if (Test-Path -LiteralPath $scopedPath -PathType Leaf) { $scopedPath } elseif (Test-Path -LiteralPath $activePath -PathType Leaf) { $activePath } else { '' }
    if (-not $bindingPath) {
      throw 'SEND_BOUNDARY_BINDING_MISMATCH_NO_SEND'
    }
    $rawBinding = Get-Content -LiteralPath $bindingPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $binding = if ($rawBinding.record_kind -eq 'BINDING_SNAPSHOT' -and $rawBinding.binding) { $rawBinding.binding } else { $rawBinding }
    if ($binding.state -ne 'ARMED' -or $binding.no_retry -ne $true -or
        [string]$binding.task_id -cne $TaskId -or [string]$binding.task_token -cne $TaskToken -or
        [string]$binding.plan_token -cne $PlanToken -or [string]$binding.phase -cne $Phase -or
        [string]$binding.codex_thread_id -cne $CodexThreadId -or
        [string]$binding.expected_model -cne $ExpectedModel -or
        (Normalize-Workspace ([string]$binding.expected_workspace)) -ne (Normalize-Workspace $ExpectedWorkspace) -or
        (-not [string]::IsNullOrWhiteSpace([string]$binding.conversation_id) -and [string]$binding.conversation_id -cne $ConversationId)) {
      throw 'SEND_BOUNDARY_BINDING_MISMATCH_NO_SEND'
    }
    return @{ ok=$true; lock_stream=$stream; lock_path=$lockPath }
  } catch {
    Exit-SendBoundaryAdmission @{ lock_stream=$stream; lock_path=$lockPath }
    $errCode = [string]$_.Exception.Message
    if ($errCode -notmatch '^[A-Z0-9_]{3,80}$') { $errCode = 'RUNTIME_ADMISSION_UNAVAILABLE_NO_SEND' }
    return @{ ok=$false; code=$errCode; lock_stream=$null; lock_path='' }
  }
}
function Exit-SendBoundaryAdmission([hashtable]$Admission) {
  if (-not $Admission) { return }
  if ($Admission.lock_stream) {
    try { $Admission.lock_stream.Dispose() } catch { }
  }
  if ($Admission.lock_path) {
    try { Remove-Item -LiteralPath $Admission.lock_path -Force -ErrorAction SilentlyContinue } catch { }
  }
}

function Write-Diagnostic([string]$Stage) {
  if ($DiagnosticLog) { [Console]::Error.WriteLine('UIA_WAKE_STAGE:' + $Stage) }
}
function Get-TargetReadbackDiagnostics([string]$ObservedTitle,[string]$ObservedMode,[int]$ComposerCount) {
  $titleText = [string]$ObservedTitle
  $modeText = [string]$ObservedMode
  if ($titleText.Length -gt 180) { $titleText = $titleText.Substring(0,180) }
  if ($modeText.Length -gt 80) { $modeText = $modeText.Substring(0,80) }
  return [ordered]@{
    expected_title = $CodexThreadTitle
    observed_title = $titleText
    title_matches = ([string]$ObservedTitle -ceq $CodexThreadTitle)
    title_present = -not [string]::IsNullOrWhiteSpace([string]$ObservedTitle)
    mode_matches = ($modeText -match 'ChatGPT$')
    observed_mode = $modeText
    composer_count = $ComposerCount
    composer_unique = ($ComposerCount -eq 1)
  }
}
function Get-ComposerValueDiagnostics([object]$Snapshot,[System.Windows.Automation.AutomationElement]$Composer,
    [System.Windows.Automation.ValuePattern]$ValuePattern,[string]$Value) {
  $valueState = if ($Value.Length -eq 0) { 'EMPTY' }
    elseif ([string]::IsNullOrWhiteSpace($Value)) { 'WHITESPACE_ONLY' }
    else { 'NONEMPTY' }
  $visible = $null; $enabled = $null; $readOnly = $null; $controlType = $null
  try { $visible = -not [bool]$Composer.Current.IsOffscreen } catch { }
  try { $enabled = [bool]$Composer.Current.IsEnabled } catch { }
  try { $controlType = [string]$Composer.Current.ControlType.ProgrammaticName } catch { }
  try { $readOnly = [bool]$ValuePattern.Current.IsReadOnly } catch { }
  return [ordered]@{
    composer_count = [int]$Snapshot.composers.Count
    composer_unique = ($Snapshot.composers.Count -eq 1)
    value_pattern_available = $true
    composer_value_read_state = 'READABLE'
    composer_value_state = $valueState
    composer_value_length = $Value.Length
    composer_visible = $visible
    composer_enabled = $enabled
    composer_read_only = $readOnly
    composer_control_type = $controlType
    observed_at_utc = [DateTime]::UtcNow.ToString('o')
  }
}
Write-Diagnostic 'script_started'

if (-not [string]::IsNullOrWhiteSpace($CodexThreadTitleBase64)) {
  try {
    $decodedThreadTitle = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($CodexThreadTitleBase64))
    if (-not [string]::IsNullOrWhiteSpace($CodexThreadTitle) -and $CodexThreadTitle -cne $decodedThreadTitle) {
      New-Result 'CODEX_THREAD_TITLE_BINDING_MISMATCH' $false | ConvertTo-Json -Compress
      exit 2
    }
    $CodexThreadTitle = $decodedThreadTitle
  } catch {
    New-Result 'CODEX_THREAD_TITLE_BASE64_INVALID' $false | ConvertTo-Json -Compress
    exit 2
  }
}
if ([string]::IsNullOrWhiteSpace($CodexThreadTitle)) {
  New-Result 'CODEX_THREAD_TITLE_REQUIRED' $false | ConvertTo-Json -Compress
  exit 2
}

if (-not (Test-Path -LiteralPath $TraceDirectory -PathType Container)) {
  New-Result 'TRACE_DIRECTORY_MISSING' $false | ConvertTo-Json -Compress
  exit 2
}
Write-Diagnostic 'trace_root_verified'
if (-not (Test-Path -LiteralPath $PlansDirectory -PathType Container)) {
  New-Result 'PLANS_DIRECTORY_MISSING' $false | ConvertTo-Json -Compress
  exit 2
}
Write-Diagnostic 'plans_root_verified'
if ($TaskToken -notmatch '^[A-Za-z0-9_.:-]{8,}$' -or $PlanToken -notmatch '^[A-Za-z0-9_.:-]{8,}$' -or $TaskToken -ceq $PlanToken) {
  New-Result 'TASK_OR_PLAN_TOKEN_INVALID' $false | ConvertTo-Json -Compress
  exit 2
}
if ($Phase -eq 'BuildComplete') {
  $buildStart = [DateTime]::MinValue
  if (-not [DateTime]::TryParse($TaskStartedUtc,[ref]$buildStart)) {
    New-Result 'BUILD_START_TIME_REQUIRED' $false | ConvertTo-Json -Compress
    exit 2
  }
  $TaskStartedUtc = $buildStart.ToUniversalTime().ToString('o')
}

$listenerStartedUtc = [DateTime]::UtcNow
$traceDirectories = @(Get-TraceDirectories $TraceDirectory $ConversationId)
if (-not [string]::IsNullOrWhiteSpace($ConversationId)) {
  if ($traceDirectories.Count -ne 1) {
    New-Result 'SESSION_TRACE_DIRECTORY_NOT_UNIQUE' $false @{directory_count=$traceDirectories.Count} | ConvertTo-Json -Compress
    exit 2
  }
  $session = Get-BoundSession $traceDirectories[0] $ConversationId
  if (-not $session) {
    New-Result 'SESSION_BINDING_MISSING' $false | ConvertTo-Json -Compress
    exit 2
  }
  if ((Normalize-Workspace ([string]$session.workspace_root)) -ne (Normalize-Workspace $ExpectedWorkspace)) {
    New-Result 'SESSION_WORKSPACE_MISMATCH' $false @{observed_workspace=$session.workspace_root} | ConvertTo-Json -Compress
    exit 2
  }
  # A sessionStart model is only the model observed when the conversation was
  # created. Cursor can switch models later; the exact afterAgentResponse row
  # below is the authoritative model for the requested generation.
  $sessionStartedUtc = ConvertTo-UtcDateTime $session.timestamp
}
Write-Diagnostic 'session_binding_verified'

$responsesFile = if (-not [string]::IsNullOrWhiteSpace($ConversationId)) { Join-Path $traceDirectories[0] 'responses.jsonl' } else { '' }
$baseline = @{}
$responseRows = @(Get-ResponseRows $TraceDirectory $ConversationId)
Write-Diagnostic 'response_journal_read'
foreach ($row in $responseRows) {
  if ($row.generation_id) { $baseline[[string]$row.generation_id] = $true }
}
$event = $null
if (-not [string]::IsNullOrWhiteSpace($ExpectedGenerationId)) {
  if ([string]::IsNullOrWhiteSpace($ConversationId)) {
    New-Result 'EXPECTED_GENERATION_REQUIRES_CONVERSATION_BINDING' $false @{expected_generation_id=$ExpectedGenerationId} | ConvertTo-Json -Compress
    exit 3
  }
  $existingEvents = @($responseRows | Where-Object {
    $_.hook_event_name -eq 'afterAgentResponse' -and
    $_.conversation_id -eq $ConversationId -and
    [string]$_.generation_id -eq $ExpectedGenerationId
  })
  if ($existingEvents.Count -ne 1) {
    New-Result 'EXPECTED_GENERATION_NOT_UNIQUE' $false @{expected_generation_id=$ExpectedGenerationId;matches=$existingEvents.Count} | ConvertTo-Json -Compress
    exit 3
  }
  $candidate = $existingEvents[0]
  $conversationResponses = @($responseRows | Where-Object {
    $_.hook_event_name -eq 'afterAgentResponse' -and
    $_.conversation_id -eq $ConversationId
  })
  if ($conversationResponses.Count -eq 0 -or
      [string]$conversationResponses[-1].generation_id -ne $ExpectedGenerationId) {
    New-Result 'EXPECTED_GENERATION_SUPERSEDED' $false @{expected_generation_id=$ExpectedGenerationId} | ConvertTo-Json -Compress
    exit 3
  }
  Write-Diagnostic 'expected_generation_found'
  $candidateModelMatches = [string]$candidate.model -ceq $ExpectedModel
  $candidateModelIsAnomaly = -not [string]::IsNullOrWhiteSpace([string]$candidate.model) -and -not $candidateModelMatches
  $candidateModelAccepted = if ($Phase -eq 'BuildAnomaly') { $candidateModelIsAnomaly } else { $candidateModelMatches }
  if ((Normalize-Workspace ([string]$candidate.workspace_root)) -ne (Normalize-Workspace $ExpectedWorkspace) -or
      -not $candidateModelAccepted) {
    New-Result 'EXPECTED_GENERATION_BINDING_MISMATCH' $false @{expected_generation_id=$ExpectedGenerationId} | ConvertTo-Json -Compress
    exit 3
  }
  if (-not (Wait-ForTranscriptSucceeded ([string]$candidate.transcript_path))) {
    New-Result 'EXPECTED_GENERATION_TRANSCRIPT_NOT_SUCCESSFUL' $false @{expected_generation_id=$ExpectedGenerationId} | ConvertTo-Json -Compress
    exit 3
  }
  Write-Diagnostic 'transcript_success_verified'
  $taskBoundPlans = @(Get-ChildItem -LiteralPath $PlansDirectory -File -Filter '*.plan.md' -ErrorAction SilentlyContinue |
    Where-Object {
      $_.LastWriteTimeUtc -ge $sessionStartedUtc -and
      (Select-String -LiteralPath $_.FullName -Encoding UTF8 -SimpleMatch $TaskId -Quiet) -and
      (Select-String -LiteralPath $_.FullName -Encoding UTF8 -SimpleMatch $TaskToken -Quiet)
    })
  $matchingPlans = @($taskBoundPlans | Where-Object { Test-PlanTerminalToken $_.FullName $PlanToken })
  $selectedPlan = Select-UniqueBoundPlan $matchingPlans
  if (-not $selectedPlan) {
    $code = if ($taskBoundPlans.Count -gt 0) { 'EXPECTED_GENERATION_PLAN_TOKEN_NOT_FINAL_LINE' } else { 'EXPECTED_GENERATION_PLAN_BINDING_MISSING' }
    New-Result $code $false @{expected_generation_id=$ExpectedGenerationId} | ConvertTo-Json -Compress
    exit 3
  }
  Write-Diagnostic 'plan_binding_verified'
  $event = $candidate
  Write-Diagnostic 'bound_generation_validated'
  if ($ValidateOnly) {
    New-Result 'VALIDATED_NO_SEND' $true @{
      generation_id=$candidate.generation_id
      plan_file_name=$selectedPlan.Name
      transcript_status='success'
    } | ConvertTo-Json -Compress
    exit 0
  }
}
$watchPath = if (-not [string]::IsNullOrWhiteSpace($responsesFile)) {
  [System.IO.Path]::GetDirectoryName($responsesFile)
} else { $TraceDirectory }
$watcher = [System.IO.FileSystemWatcher]::new($watchPath, 'responses.jsonl')
$watcher.NotifyFilter = [IO.NotifyFilters]::LastWrite -bor [IO.NotifyFilters]::FileName -bor [IO.NotifyFilters]::Size
$watcher.IncludeSubdirectories = [string]::IsNullOrWhiteSpace($ConversationId)
$watcher.EnableRaisingEvents = $true
$watcherReady = [ordered]@{status='WATCHER_ARMED';task_id=$TaskId;phase=$Phase;conversation_id=$ConversationId;started_utc=$listenerStartedUtc.ToString('o')}
$watcherReady | ConvertTo-Json -Compress | Write-Output
$deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
$scanCount = 0
$responseChangeCount = 0
$lastScanUtc = $null
$lastScanDiagnostics = $null

try {
  while ([DateTime]::UtcNow -lt $deadline -and -not $event) {
    $remaining = [int][Math]::Max(1,[Math]::Min(5000,($deadline - [DateTime]::UtcNow).TotalMilliseconds))
    $change = $watcher.WaitForChanged(([IO.WatcherChangeTypes]::Changed -bor [IO.WatcherChangeTypes]::Created),$remaining)
    if (-not $change.TimedOut) {
      $responseChangeCount++
      if (-not (Wait-ForTraceQuiet $watcher 750 10000)) { continue }
    }
    # FileSystemWatcher notifications can be dropped while trace directories are
    # created or rapidly appended. Rescan the durable journal every 5 seconds too.
    $scanCount++
    $lastScanUtc = [DateTime]::UtcNow.ToString('o')
    $scanDiagnostics = [ordered]@{
      trace_directories=0
      complete_response_files=0
      response_rows=0
      after_agent_response_rows=0
      new_generation_rows=0
      workspace_match_rows=0
      model_match_rows=0
      bound_workspace_model_rows=0
      bound_session_rows=0
      successful_transcripts=0
      task_bound_plans=0
      terminal_plan_tokens=0
      timestamp_after_listener_rows=0
    }
    $matchingEvents = @()
    foreach ($directory in (Get-TraceDirectories $TraceDirectory $ConversationId)) {
      $scanDiagnostics.trace_directories++
      $candidateResponses = Join-Path $directory 'responses.jsonl'
      if (-not (Test-JsonlTailComplete $candidateResponses)) { continue }
      $scanDiagnostics.complete_response_files++
      foreach ($row in (Read-JsonLines $candidateResponses)) {
        $scanDiagnostics.response_rows++
        if ($row.hook_event_name -ne 'afterAgentResponse') { continue }
        $scanDiagnostics.after_agent_response_rows++
        if ([string]::IsNullOrWhiteSpace([string]$row.conversation_id) -or
            (-not [string]::IsNullOrWhiteSpace($ConversationId) -and $row.conversation_id -ne $ConversationId) -or
            [string]::IsNullOrWhiteSpace([string]$row.generation_id) -or
            $baseline.ContainsKey([string]$row.generation_id) -or
            [string]::IsNullOrWhiteSpace([string]$row.timestamp)) { continue }
        $scanDiagnostics.new_generation_rows++
        $rowTimestampUtc = ConvertTo-UtcDateTime $row.timestamp
        if ($rowTimestampUtc -lt $listenerStartedUtc) { continue }
        $scanDiagnostics.timestamp_after_listener_rows++
        $rowWorkspaceMatches = (Normalize-Workspace ([string]$row.workspace_root)) -eq (Normalize-Workspace $ExpectedWorkspace)
        if ($rowWorkspaceMatches) { $scanDiagnostics.workspace_match_rows++ }
        $rowModelMatches = [string]$row.model -ceq $ExpectedModel
        if ($rowModelMatches) { $scanDiagnostics.model_match_rows++ }
        $rowModelIsAnomaly = -not [string]::IsNullOrWhiteSpace([string]$row.model) -and -not $rowModelMatches
        if (-not $rowWorkspaceMatches -or
            ($Phase -eq 'BuildAnomaly' -and -not $rowModelIsAnomaly) -or
            ($Phase -ne 'BuildAnomaly' -and -not $rowModelMatches)) { continue }
        $scanDiagnostics.bound_workspace_model_rows++
        $candidateSession = Get-BoundSession $directory ([string]$row.conversation_id)
        if (-not $candidateSession -or
            (Normalize-Workspace ([string]$candidateSession.workspace_root)) -ne (Normalize-Workspace $ExpectedWorkspace)) { continue }
        $scanDiagnostics.bound_session_rows++
        $sessionStartedUtc = ConvertTo-UtcDateTime $candidateSession.timestamp
        if ($sessionStartedUtc -gt $rowTimestampUtc) { continue }
        if (-not (Wait-ForTranscriptSucceeded ([string]$row.transcript_path))) { continue }
        $scanDiagnostics.successful_transcripts++

        $taskBoundPlans = @(Get-ChildItem -LiteralPath $PlansDirectory -File -Filter '*.plan.md' -ErrorAction SilentlyContinue |
          Where-Object {
            $_.LastWriteTimeUtc -ge $sessionStartedUtc -and
            ($Phase -ne 'PlanReady' -or $_.LastWriteTimeUtc -ge $listenerStartedUtc) -and
            (Select-String -LiteralPath $_.FullName -Encoding UTF8 -SimpleMatch $TaskId -Quiet) -and
            (Select-String -LiteralPath $_.FullName -Encoding UTF8 -SimpleMatch $TaskToken -Quiet)
          })
        $scanDiagnostics.task_bound_plans += $taskBoundPlans.Count
        $matchingPlans = @($taskBoundPlans | Where-Object { Test-PlanTerminalToken $_.FullName $PlanToken })
        $scanDiagnostics.terminal_plan_tokens += $matchingPlans.Count
        $selectedPlan = Select-UniqueBoundPlan $matchingPlans
        if (-not $selectedPlan) { continue }
        if ($Phase -eq 'PlanReady') {
          $matchingEvents += $row
        } elseif ($Phase -eq 'BuildComplete' -or $Phase -eq 'BuildAnomaly') {
          $eventTime = $rowTimestampUtc
          $buildStart = ConvertTo-UtcDateTime $TaskStartedUtc
          if ($eventTime -lt $buildStart -or -not (Test-TerminalTaskTokenText ([string]$row.text) $TaskToken)) { continue }
          if ($Phase -eq 'BuildAnomaly' -and [string]$row.model -ceq $ExpectedModel) { continue }
          if (-not (Test-BoundTaskHandoff $directory ([string]$row.conversation_id) ([string]$row.generation_id) $TaskToken)) { continue }
          $matchingEvents += $row
        }
      }
    }
    $lastScanDiagnostics = $scanDiagnostics
    if ($matchingEvents.Count -gt 1) {
      New-Result 'PLAN_EVENT_BINDING_AMBIGUOUS_NO_SEND' $false @{matches=$matchingEvents.Count;scan_count=$scanCount} | ConvertTo-Json -Compress
      exit 3
    }
    if ($matchingEvents.Count -eq 1) {
      $event = $matchingEvents[0]
      $ConversationId = [string]$event.conversation_id
    }
  }
} finally {
  $watcher.EnableRaisingEvents = $false
  $watcher.Dispose()
}

if (-not $event) {
  New-Result 'BOUND_PLAN_EVENT_TIMEOUT' $false @{
    requires_reconcile=$true
    scan_count=$scanCount
    response_change_count=$responseChangeCount
    last_scan_utc=$lastScanUtc
    last_scan_diagnostics=$lastScanDiagnostics
  } | ConvertTo-Json -Compress
  exit 3
}
if ($ValidateOnly) {
  New-Result 'VALIDATED_NO_SEND' $true @{
    generation_id=$event.generation_id
    model=$event.model
    workspace=$event.workspace_root
    scan_count=$scanCount
    response_change_count=$responseChangeCount
    last_scan_diagnostics=$lastScanDiagnostics
  } | ConvertTo-Json -Compress
  exit 0
}

$phaseToken = if ($Phase -eq 'PlanReady') { $PlanToken } else { $TaskToken }
$marker = 'UIA_WAKE:' + $Phase.ToUpperInvariant() + ':' + $phaseToken
$completionDescription = if ($Phase -eq 'PlanReady') { 'Plan artifact completed' } elseif ($Phase -eq 'BuildAnomaly') {
  'Build terminal task token observed with model mismatch; expected ' + $ExpectedModel + ', observed ' + [string]$event.model
} else { 'Build terminal task token verified with model ' + [string]$event.model }
$messageLines = @(
  $marker,
  ('Task: ' + $TaskId),
  ('Task token: ' + $TaskToken),
  ('Plan token: ' + $PlanToken),
  ('Cursor conversation: ' + $ConversationId),
  ('Generation: ' + [string]$event.generation_id),
  ($completionDescription + ' in the prebound workspace.')
)
if ($ReceiptOnly) {
  $messageLines += 'This is a receipt-only delivery check. Do not run commands, edit files, dispatch work, enter Build, or continue the task.'
} else {
  if ($Phase -eq 'PlanReady') {
    $messageLines += 'PlanReady：请审查这份计划；符合原任务范围和验收条件后，按原授权继续 Build。若有问题，报告具体差异。不要重新派发任务。'
  } elseif ($Phase -eq 'BuildComplete') {
    $messageLines += 'BuildComplete：请审查同一任务的实际产物、测试和终态回执并完成结算。唤醒本身不代表成功；不要重跑或重新派发。'
  } else {
    $messageLines += 'BuildAnomaly：请检查同一任务的异常证据并报告具体原因；不要重跑或重新派发。'
  }
}
$message = $messageLines -join [Environment]::NewLine
$machineMessageSha256 = Get-MessageSha256 $message

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Write-Diagnostic 'before_chatgpt_window_lookup'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CodexUiaWakerNative {
  [StructLayout(LayoutKind.Sequential)] public struct KBD { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit, Size=40)] public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KBD ki; }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetForegroundWindow(IntPtr h);
  public static void Enter() {
    INPUT down = new INPUT(); down.type = 1; down.ki.vk = 0x0D;
    INPUT up = down; up.ki.flags = 2;
    INPUT[] inputs = new INPUT[] { down, up };
    uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent != 2) throw new Exception("ENTER_SEND_FAILED:" + sent + ":" + Marshal.GetLastWin32Error());
  }
}
'@

$windows = @(Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -eq 'ChatGPT' })
if ($windows.Count -ne 1) {
  New-Result 'CHATGPT_WINDOW_NOT_UNIQUE' $false @{window_count=$windows.Count;generation_id=$event.generation_id} | ConvertTo-Json -Compress
  exit 4
}
$windowHandle = [IntPtr]$windows[0].MainWindowHandle
if (-not $oldForeground) { $oldForeground = [CodexUiaWakerNative]::GetForegroundWindow() }
Write-Diagnostic 'chatgpt_window_found'
$root = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
Write-Diagnostic 'initial_control_tree_read'
$document = $null
$mode = $null
$composer = $null
$duplicate = $false
foreach ($element in $elements) {
  if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Document') { $document = $element.Current.Name }
  if (Test-ElementContainsMarker $element $marker) { $duplicate = $true }
}
$mode = Get-CodexModeReadback $elements
$composers = Get-CodexComposerControls $elements
if ($composers.Count -eq 1) { $composer = $composers[0] }
if ($document -ne $CodexThreadTitle) {
  $targetButtons = @($elements | Where-Object {
    $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
    $_.Current.Name -ceq $CodexThreadTitle -and
    $_.Current.ClassName.Contains('sidebar-item')
  })
  if ($targetButtons.Count -eq 1) {
    $invokePattern = $null
    if ($targetButtons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invokePattern)) {
      Write-Diagnostic 'target_sidebar_invoke_start'
      $invokePattern.Invoke()
      Write-Diagnostic 'target_sidebar_invoke_returned'
      $selectionDeadline = [DateTime]::UtcNow.AddSeconds(5)
      do {
        Start-Sleep -Milliseconds 100
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
        $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
        $document = $null; $mode = $null; $composers = @(); $duplicate = $false
        foreach ($element in $elements) {
          if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Document') { $document = $element.Current.Name }
          if (Test-ElementContainsMarker $element $marker) { $duplicate = $true }
        }
        $mode = Get-CodexModeReadback $elements
        $composers = Get-CodexComposerControls $elements
      } while (($document -cne $CodexThreadTitle -or $mode -notmatch 'ChatGPT$' -or $composers.Count -ne 1) -and [DateTime]::UtcNow -lt $selectionDeadline)
      Write-Diagnostic 'target_selection_readback_complete'
      if ($InspectOnly -and [CodexUiaWakerNative]::GetForegroundWindow() -ne $oldForeground) {
        [void][CodexUiaWakerNative]::SetForegroundWindow($oldForeground)
        Write-Diagnostic 'original_foreground_restored_after_selection'
      }
      if ($composers.Count -eq 1) { $composer = $composers[0] } else { $composer = $null }
    }
  }
}
if ($duplicate) {
  New-Result 'DUPLICATE_NO_SEND' $true @{generation_id=$event.generation_id} | ConvertTo-Json -Compress
  exit 0
}
if ($document -cne $CodexThreadTitle) {
  New-Result 'TARGET_THREAD_OR_MODE_MISMATCH' $false @{
    generation_id=$event.generation_id
    diagnostics=(Get-TargetReadbackDiagnostics $document $mode $composers.Count)
  } | ConvertTo-Json -Compress
  exit 4
}

# A newly selected thread can expose its title before its composer and mode
# controls are rebuilt. If the bound Codex thread is still generating, wait
# for that exact thread to become idle first; its composer may not exist yet.
$idleDeadline = [DateTime]::UtcNow.AddSeconds($IdleWaitSeconds)
while ($true) {
  $busy = @($elements | Where-Object {
    $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
    $_.Current.Name -eq $localizedStopLabel -or $_.Current.Name -match '^(Stop|Stop generating)$'
  }).Count -gt 0
  if (-not $busy) { break }
  Write-Diagnostic 'target_thread_busy_waiting'
  if ([DateTime]::UtcNow -ge $idleDeadline) {
    if ($InspectOnly -and $oldForeground -ne [IntPtr]::Zero -and [CodexUiaWakerNative]::GetForegroundWindow() -ne $oldForeground) {
      [void][CodexUiaWakerNative]::SetForegroundWindow($oldForeground)
    }
    New-Result 'TARGET_BUSY_IDLE_TIMEOUT' $false @{generation_id=$event.generation_id;requires_reconcile=$true;send_attempted=$false} | ConvertTo-Json -Compress
    exit 5
  }
  Start-Sleep -Milliseconds 500
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
  $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $document = $null
  $mode = $null
  $composers = @()
  foreach ($element in $elements) {
    if ($element.Current.ControlType.ProgrammaticName -eq 'ControlType.Document') { $document = $element.Current.Name }
  }
  $mode = Get-CodexModeReadback $elements
  $composers = Get-CodexComposerControls $elements
  if ($document -cne $CodexThreadTitle) {
    $targetButtons = @($elements | Where-Object {
      $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
      $_.Current.Name -ceq $CodexThreadTitle -and
      $_.Current.ClassName.Contains('sidebar-item')
    })
    $invokePattern = $null
    if ($targetButtons.Count -eq 1 -and $targetButtons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invokePattern)) {
      $invokePattern.Invoke()
      Start-Sleep -Milliseconds 300
      continue
    }
    New-Result 'TARGET_CHANGED_WHILE_WAITING_NO_SEND' $false @{
      generation_id=$event.generation_id
      diagnostics=(Get-TargetReadbackDiagnostics $document $mode $composers.Count)
    } | ConvertTo-Json -Compress
    exit 4
  }
}
Write-Diagnostic 'target_thread_idle_readback_complete'

# The chat UI can replace its composer element when a running turn ends. Do not
# retain the AutomationElement captured before the idle wait; rebind to the
# exact selected thread and obtain a fresh ValuePattern immediately before use.
$postIdleSnapshot = Get-CodexComposerSnapshot $windowHandle $CodexThreadTitle $marker
if ($postIdleSnapshot.duplicate) {
  New-Result 'DUPLICATE_NO_SEND' $true @{generation_id=$event.generation_id} | ConvertTo-Json -Compress
  exit 0
}
if ($postIdleSnapshot.document -cne $CodexThreadTitle -or $postIdleSnapshot.mode -notmatch 'ChatGPT$') {
  $postIdleTargetButtons = @($postIdleSnapshot.elements | Where-Object {
    $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
    $_.Current.Name -ceq $CodexThreadTitle -and
    $_.Current.ClassName.Contains('sidebar-item')
  })
  $postIdleInvokePattern = $null
  if ($postIdleTargetButtons.Count -ne 1 -or -not $postIdleTargetButtons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$postIdleInvokePattern)) {
    New-Result 'TARGET_THREAD_OR_MODE_MISMATCH' $false @{
      generation_id=$event.generation_id
      diagnostics=(Get-TargetReadbackDiagnostics $postIdleSnapshot.document $postIdleSnapshot.mode $postIdleSnapshot.composers.Count)
    } | ConvertTo-Json -Compress
    exit 4
  }
  Write-Diagnostic 'post_idle_target_reselect_start'
  $postIdleInvokePattern.Invoke()
  Write-Diagnostic 'post_idle_target_reselect_returned'
}
$postIdleSnapshot = Wait-ForCodexComposerSnapshot $windowHandle $CodexThreadTitle $marker 5000
if ($postIdleSnapshot.duplicate) {
  New-Result 'DUPLICATE_NO_SEND' $true @{generation_id=$event.generation_id} | ConvertTo-Json -Compress
  exit 0
}
if ($postIdleSnapshot.document -cne $CodexThreadTitle -or $postIdleSnapshot.mode -notmatch 'ChatGPT$' -or $postIdleSnapshot.composers.Count -ne 1) {
  New-Result 'TARGET_THREAD_OR_MODE_MISMATCH' $false @{
    generation_id=$event.generation_id
    diagnostics=(Get-TargetReadbackDiagnostics $postIdleSnapshot.document $postIdleSnapshot.mode $postIdleSnapshot.composers.Count)
  } | ConvertTo-Json -Compress
  exit 4
}
$composer = $postIdleSnapshot.composers[0]
Write-Diagnostic 'target_thread_and_composer_verified'
$valuePattern = $null
$patternDeadline = [DateTime]::UtcNow.AddSeconds(3)
do {
  $valuePattern = Get-ValuePatternSafe $composer
  if ($valuePattern) { break }
  Start-Sleep -Milliseconds 100
  $postIdleSnapshot = Get-CodexComposerSnapshot $windowHandle $CodexThreadTitle $marker
  if ($postIdleSnapshot.duplicate) {
    New-Result 'DUPLICATE_NO_SEND' $true @{generation_id=$event.generation_id} | ConvertTo-Json -Compress
    exit 0
  }
  if ($postIdleSnapshot.document -cne $CodexThreadTitle -or $postIdleSnapshot.mode -notmatch 'ChatGPT$' -or $postIdleSnapshot.composers.Count -ne 1) { break }
  $composer = $postIdleSnapshot.composers[0]
} while ([DateTime]::UtcNow -lt $patternDeadline)
if (-not $valuePattern) {
  New-Result 'COMPOSER_VALUE_PATTERN_UNAVAILABLE_NO_SEND' $false @{
    generation_id=$event.generation_id
    diagnostics=(Get-TargetReadbackDiagnostics $postIdleSnapshot.document $postIdleSnapshot.mode $postIdleSnapshot.composers.Count)
    value_pattern_available=$false
  } | ConvertTo-Json -Compress
  exit 4
}
Write-Diagnostic 'post_idle_composer_pattern_verified'
if ($InspectOnly) {
  if ([CodexUiaWakerNative]::GetForegroundWindow() -ne $oldForeground) {
    [void][CodexUiaWakerNative]::SetForegroundWindow($oldForeground)
  }
  New-Result 'UIA_INSPECTED_NO_SEND' $true @{generation_id=$event.generation_id;observed_title=$postIdleSnapshot.document;observed_mode=$postIdleSnapshot.mode;composer_found=$true;value_pattern_available=$true} | ConvertTo-Json -Compress
  exit 0
}

$effectiveDataRoot = Resolve-EffectiveDataRoot
$sendAdmission = Enter-SendBoundaryAdmission $effectiveDataRoot
if (-not $sendAdmission.ok) {
  New-Result $sendAdmission.code $false @{
    generation_id=$event.generation_id
    send_attempted=$false
  } | ConvertTo-Json -Compress
  exit 4
}
try {
$currentValue = $valuePattern.Current.Value
if (-not [string]::IsNullOrWhiteSpace([string]$currentValue)) {
  $composerValue = [string]$currentValue
  New-Result 'COMPOSER_NOT_EMPTY' $false @{
    generation_id=$event.generation_id
    send_attempted=$false
    diagnostics=(Get-ComposerValueDiagnostics $postIdleSnapshot $composer $valuePattern $composerValue)
  } | ConvertTo-Json -Compress
  exit 4
}
try { $valuePattern.SetValue($message) } catch {
  New-Result 'COMPOSER_SET_VALUE_FAILED_NO_SEND' $false @{generation_id=$event.generation_id;send_attempted=$false} | ConvertTo-Json -Compress
  exit 4
}
Write-Diagnostic 'draft_written'
Start-Sleep -Milliseconds 200
$valuePattern = Get-ValuePatternSafe $composer
if (-not $valuePattern) {
  New-Result 'COMPOSER_VALUE_PATTERN_LOST_NO_SEND' $false @{generation_id=$event.generation_id;send_attempted=$false} | ConvertTo-Json -Compress
  exit 4
}
$draft = $valuePattern.Current.Value
if ((Normalize-Message ([string]$draft)) -cne (Normalize-Message $message)) {
  $cleanupResult = Clear-ExactMachineDraft $valuePattern $message
  Write-Diagnostic ('draft_cleanup_' + ([string]$cleanupResult.draft_cleanup).ToLowerInvariant())
  New-Result 'DRAFT_READBACK_MISMATCH_NO_SEND' $false @{
    generation_id=$event.generation_id
    send_attempted=$false
    draft_length=([string]$draft).Length
    expected_length=$message.Length
    draft_lines=(Normalize-Message ([string]$draft)).Split([char]10).Count
    expected_lines=(Normalize-Message $message).Split([char]10).Count
    machine_message_length=$message.Length
    machine_message_sha256=$machineMessageSha256
    draft_cleanup=$cleanupResult.draft_cleanup
    composer_matched_machine_message_before_cleanup=$cleanupResult.composer_matched_machine_message_before_cleanup
    current_composer_matches_machine_message=$cleanupResult.current_composer_matches_machine_message
  } | ConvertTo-Json -Compress
  exit 4
}
Write-Diagnostic 'draft_readback_verified'
$root = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$sendButtons = @($elements | Where-Object {
  $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' -and
  -not $_.Current.IsOffscreen -and
  $_.Current.Name -match '^(Send|Send message|Send prompt|发送|发送消息|发送提示|发送提示词)$'
})
$sendPattern = $null
if ($sendButtons.Count -ne 1 -or -not $sendButtons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$sendPattern)) {
  $cleanupResult = Clear-ExactMachineDraft $valuePattern $message
  Write-Diagnostic ('draft_cleanup_' + ([string]$cleanupResult.draft_cleanup).ToLowerInvariant())
  New-Result 'SEND_BUTTON_INVOKE_UNAVAILABLE_NO_SEND' $false @{
    generation_id=$event.generation_id
    send_attempted=$false
    visible_send_button_count=$sendButtons.Count
    draft_cleanup=$cleanupResult.draft_cleanup
    machine_message_length=$message.Length
    machine_message_sha256=$machineMessageSha256
    composer_matched_machine_message_before_cleanup=$cleanupResult.composer_matched_machine_message_before_cleanup
    current_composer_matches_machine_message=$cleanupResult.current_composer_matches_machine_message
    foreground_is_target=([CodexUiaWakerNative]::GetForegroundWindow() -eq $windowHandle)
  } | ConvertTo-Json -Compress
  exit 4
}
$foregroundBeforeSend = [CodexUiaWakerNative]::GetForegroundWindow()
Write-Diagnostic 'uia_send_button_invoke_start'
try { $sendPattern.Invoke() } catch {
  $composerMatchesMachineMessageAfterInvokeError = $false
  try {
    $composerMatchesMachineMessageAfterInvokeError =
      (Normalize-Message ([string]$valuePattern.Current.Value)) -ceq (Normalize-Message $message)
  } catch { $composerMatchesMachineMessageAfterInvokeError = $false }
  New-Result 'SEND_UNCERTAIN_NO_RETRY' $false @{
    generation_id=$event.generation_id
    error=$_.Exception.Message
    send_method='UIA_INVOKE_NO_FOCUS'
    machine_message_length=$message.Length
    machine_message_sha256=$machineMessageSha256
    draft_readback_verified=$true
    current_composer_matches_machine_message=$composerMatchesMachineMessageAfterInvokeError
  } | ConvertTo-Json -Compress
  exit 5
}
Write-Diagnostic 'uia_send_button_invoke_returned'
} finally {
  Exit-SendBoundaryAdmission $sendAdmission
}

$verifyDeadline = [DateTime]::UtcNow.AddSeconds(30)
$confirmed = $false
while ([DateTime]::UtcNow -lt $verifyDeadline -and -not $confirmed) {
  Start-Sleep -Milliseconds 250
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($windowHandle)
  $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $markerVisible = $false
  $composerValue = ''
  $composers = Get-CodexComposerControls $elements
  foreach ($element in $elements) {
    if (Test-ElementContainsMarker $element $marker) { $markerVisible = $true }
  }
  if ($composers.Count -eq 1) {
    $pattern = Get-ValuePatternSafe $composers[0]
    if ($pattern) { $composerValue = $pattern.Current.Value }
  }
  $confirmed = $markerVisible
}

if (-not $confirmed) {
  $foregroundAfterSend = [CodexUiaWakerNative]::GetForegroundWindow()
  $focusChanged = $foregroundBeforeSend -ne $foregroundAfterSend
  if ($focusChanged -and $oldForeground -ne [IntPtr]::Zero -and $foregroundAfterSend -eq $windowHandle) {
    [void][CodexUiaWakerNative]::SetForegroundWindow($oldForeground)
  }
  New-Result 'SEND_UNCERTAIN_NO_RETRY' $false @{
    generation_id=$event.generation_id
    focus_was_changed=$focusChanged
    send_method='UIA_INVOKE_NO_FOCUS'
    composer_empty_after_send=([string]::IsNullOrWhiteSpace([string]$composerValue))
    machine_message_length=$message.Length
    machine_message_sha256=$machineMessageSha256
    draft_readback_verified=$true
    current_composer_matches_machine_message=(
      (Normalize-Message ([string]$composerValue)) -ceq (Normalize-Message $message))
  } | ConvertTo-Json -Compress
  exit 5
}
Write-Diagnostic 'message_marker_readback_verified'

$foregroundAfterSend = [CodexUiaWakerNative]::GetForegroundWindow()
$focusChanged = $foregroundBeforeSend -ne $foregroundAfterSend
$focusRestored = $true
if ($focusChanged -and $oldForeground -ne [IntPtr]::Zero -and $foregroundAfterSend -eq $windowHandle) {
  $focusRestored = [CodexUiaWakerNative]::SetForegroundWindow($oldForeground)
}
$composerEmptyAfterSend = [string]::IsNullOrWhiteSpace([string]$composerValue)
New-Result 'UIA_WAKE_CONFIRMED' $true @{
  generation_id=$event.generation_id
  model=$event.model
  workspace=$event.workspace_root
  focus_was_changed=$focusChanged
  focus_restore_requested=$focusRestored
  composer_empty_after_send=$composerEmptyAfterSend
  send_method='UIA_INVOKE_NO_FOCUS'
  machine_message_length=$message.Length
  machine_message_sha256=$machineMessageSha256
} | ConvertTo-Json -Compress
exit 0
