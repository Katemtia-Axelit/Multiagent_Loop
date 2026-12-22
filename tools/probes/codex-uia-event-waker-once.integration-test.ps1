# codex-uia-event-waker-once.integration-test.ps1
# End-to-end regression fixture for codex-uia-event-waker-once.ps1.
#
# TASK_ID:    DOT-INFRA-36-E2E-CODE-20261218-03
# TASK_TOKEN: DOT_INFRA_36_CODE_E2E_BUILD_20261218_03
# PLAN_TOKEN: PLAN_INFRA_36_CODE_E2E_PLAN_20261218_03
#
# This fixture NEVER touches a real trace, a Cursor/ChatGPT window, or any external
# service. Every input is synthetic JSONL written under a unique temp root outside
# the repository, and the real production entry point is invoked in a child
# PowerShell host (the production script calls `exit`).
#
# Case 1 (matching PlanReady) drives the REAL watcher loop with -ValidateOnly and
# NO -ExpectedGenerationId: it waits for the production WATCHER_ARMED record, then
# writes a task-bound terminal-token plan and appends one matching afterAgentResponse
# row with an ISO-8601 Z timestamp after listener start. Only then can the positive
# last_scan_diagnostics counters below prove the UTC timestamp scanner actually ran;
# the fast ExpectedGenerationId validation alone would exit before that scan.
#
# Case 1 also proves the sessionStart model may be stale after a model switch;
# the matching generation row remains authoritative. Cases 2-5 are fail-closed
# negatives through -ValidateOnly -ExpectedGenerationId:
# row-level wrong workspace, row-level wrong model, invalid task token, duplicate
# generation. None of them may reach a UIA window lookup or a UI send.
#
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File codex-uia-event-waker-once.integration-test.ps1

$ErrorActionPreference = 'Stop'

$script:TaskId = 'DOT-INFRA-36-E2E-CODE-20261218-03'
$script:TaskToken = 'DOT_INFRA_36_CODE_E2E_BUILD_20261218_03'
$script:PlanToken = 'PLAN_INFRA_36_CODE_E2E_PLAN_20261218_03'

$script:pass = 0
$script:fail = 0
$script:failures = @()

function Assert-True([bool]$Condition, [string]$Name, [string]$Detail = '') {
  if ($Condition) { $script:pass++; "  PASS  $Name" }
  else { $script:fail++; $script:failures += ($Name + ' :: ' + $Detail); "  FAIL  $Name  $Detail" }
}

function Assert-Equal($Expected, $Actual, [string]$Name) {
  Assert-True ($Expected -eq $Actual) $Name ("expected='" + [string]$Expected + "' actual='" + [string]$Actual + "'")
}

# ---------------------------------------------------------------- fixture writing

$script:Utf8NoBom = [Text.UTF8Encoding]::new($false)

function Now-Z { return [DateTime]::UtcNow.ToString('o') }

function Write-Jsonl([string]$Path, [object[]]$Rows, [switch]$Append) {
  $text = (($Rows | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join "`n")
  if (-not [string]::IsNullOrEmpty($text)) { $text += "`n" }
  if ($Append) { [IO.File]::AppendAllText($Path, $text, $script:Utf8NoBom) }
  else { [IO.File]::WriteAllText($Path, $text, $script:Utf8NoBom) }
}

function New-SessionRow([string]$Conversation, [string]$Workspace, [string]$Model, [string]$Timestamp) {
  return [ordered]@{
    conversation_id = $Conversation
    hook_event_name = 'sessionStart'
    workspace_root = $Workspace
    model = $Model
    timestamp = $Timestamp
  }
}

function New-ResponseRow([string]$Conversation, [string]$Generation, [string]$Workspace, [string]$Model, [string]$Timestamp, [string]$Transcript) {
  return [ordered]@{
    conversation_id = $Conversation
    hook_event_name = 'afterAgentResponse'
    generation_id = $Generation
    workspace_root = $Workspace
    model = $Model
    timestamp = $Timestamp
    transcript_path = $Transcript
    text = 'synthetic fixture response'
  }
}

function Write-Transcript([string]$Path) {
  Write-Jsonl $Path @([ordered]@{ type = 'turn_ended'; status = 'success' })
}

function Write-PlanFile([string]$PlansDirectory, [string]$Name, [string]$TaskId, [string]$TaskToken, [string]$PlanToken) {
  $lines = @(
    '# Synthetic fixture plan',
    ('TASK_ID: ' + $TaskId),
    ('TASK_TOKEN: ' + $TaskToken),
    ('PLAN_TOKEN: ' + $PlanToken)
  )
  [IO.File]::WriteAllText((Join-Path $PlansDirectory $Name), (($lines -join "`n") + "`n"), $script:Utf8NoBom)
}

function New-CaseDirectory([string]$Root, [string]$Name) {
  $case = Join-Path $Root $Name
  $trace = Join-Path $case ('trace\' + $Name)
  $plans = Join-Path $case 'plans'
  [void](New-Item -ItemType Directory -Path $trace -Force)
  [void](New-Item -ItemType Directory -Path $plans -Force)
  return [pscustomobject]@{ case = $case; trace = $trace; plans = $plans }
}

# ------------------------------------------------------- child process plumbing
#
# StandardOutput.ReadLineAsync() runs the read on the thread pool, so waiting on it
# with a timeout keeps the main test thread nonblocking and enforces a real
# deadline. A synchronous ReadLine() could block forever and would defeat it.

$script:HostExe = if (Get-Command pwsh -ErrorAction SilentlyContinue) { (Get-Command pwsh).Source } else { (Get-Command powershell.exe).Source }
$script:WakerScript = Join-Path $PSScriptRoot 'codex-uia-event-waker-once.ps1'

function New-WakerArguments([System.Collections.Specialized.OrderedDictionary]$Values) {
  $list = @()
  foreach ($key in $Values.Keys) {
    $value = $Values[$key]
    if ($null -eq $value) { continue }
    if ($value -is [bool]) { if ($value) { $list += ('-' + $key) }; continue }
    $list += ('-' + $key)
    $list += [string]$value
  }
  return $list
}

function Start-Waker([string[]]$ArgumentList) {
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $script:HostExe
  $full = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script:WakerScript) + $ArgumentList
  $psi.Arguments = (($full | ForEach-Object { '"' + ($_ -replace '"', '\"') + '"' }) -join ' ')
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $proc = [System.Diagnostics.Process]::new()
  $proc.StartInfo = $psi
  [void]$proc.Start()
  return [pscustomobject]@{
    proc = $proc
    lines = [System.Collections.Generic.List[string]]::new()
    pending = $null
    errorTask = $proc.StandardError.ReadToEndAsync()
  }
}

function Read-WakerLine([object]$Handle, [int]$WaitMilliseconds = 200) {
  if ($null -eq $Handle.pending) {
    try { $Handle.pending = $Handle.proc.StandardOutput.ReadLineAsync() }
    catch { return [pscustomobject]@{ Read = $false; Line = $null } }
  }
  $completed = $false
  try { $completed = $Handle.pending.Wait($WaitMilliseconds) } catch { $completed = $true }
  if (-not $completed) { return [pscustomobject]@{ Read = $false; Line = $null } }
  $line = $null
  try { $line = $Handle.pending.Result } catch { $line = $null }
  $Handle.pending = $null
  if ($null -ne $line) { $Handle.lines.Add($line) }
  return [pscustomobject]@{ Read = $true; Line = $line }
}

function Wait-WakerLine([object]$Handle, [string]$Pattern, [int]$TimeoutMs) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $read = Read-WakerLine $Handle 200
    if (-not $read.Read) { continue }
    if ($null -eq $read.Line) { return $null }
    if ($read.Line -match $Pattern) { return $read.Line }
  }
  return $null
}

function Wait-WakerExit([object]$Handle, [int]$TimeoutMs) {
  if (-not $Handle.proc.WaitForExit($TimeoutMs)) { return $false }
  $drainDeadline = [DateTime]::UtcNow.AddSeconds(10)
  while ([DateTime]::UtcNow -lt $drainDeadline) {
    $read = Read-WakerLine $Handle 2000
    if (-not $read.Read) { break }
    if ($null -eq $read.Line) { break }
  }
  return $true
}

function Get-WakerOutput([object]$Handle) {
  $output = @($Handle.lines)
  try {
    $err = $Handle.errorTask.Result
    if (-not [string]::IsNullOrEmpty($err)) { $output += $err }
  } catch { }
  return $output
}

function Stop-WakerProcess([object]$Handle) {
  if ($null -eq $Handle) { return }
  try {
    if (-not $Handle.proc.HasExited) {
      $Handle.proc.Kill()
      [void]$Handle.proc.WaitForExit(5000)
    }
  } catch { }
  try { if (-not $Handle.proc.HasExited) { [void]$Handle.proc.WaitForExit(5000) } } catch { }
  try { $Handle.proc.Dispose() } catch { }
}

function Get-ResultRecords([string[]]$Lines) {
  $records = @()
  foreach ($line in $Lines) {
    $trimmed = ([string]$line).Trim()
    if (-not $trimmed.StartsWith('{')) { continue }
    try { $records += ($trimmed | ConvertFrom-Json) } catch { }
  }
  return $records
}

function Get-FinalResult([string[]]$Lines) {
  $records = @(Get-ResultRecords $Lines | Where-Object { $_.PSObject.Properties.Name -contains 'code' })
  if ($records.Count -eq 0) { return $null }
  return $records[-1]
}

function Invoke-WakerCase([string[]]$ArgumentList, [int]$TimeoutMs = 60000) {
  $handle = Start-Waker $ArgumentList
  try {
    $exited = Wait-WakerExit $handle $TimeoutMs
    if (-not $exited) { return [pscustomobject]@{ TimedOut = $true; ExitCode = $null; Output = @() } }
    return [pscustomobject]@{ TimedOut = $false; ExitCode = $handle.proc.ExitCode; Output = @(Get-WakerOutput $handle) }
  } finally {
    Stop-WakerProcess $handle
  }
}

function Assert-NoUiSend([string[]]$Lines, [string]$Name, [bool]$AllowArmed = $false) {
  $text = ($Lines -join "`n")
  foreach ($marker in @('before_chatgpt_window_lookup', 'chatgpt_window_found', 'UIA_WAKE_CONFIRMED', 'SEND_UNCERTAIN_NO_RETRY')) {
    Assert-True (-not $text.Contains($marker)) ($Name + ': no ' + $marker)
  }
  if (-not $AllowArmed) { Assert-True (-not $text.Contains('WATCHER_ARMED')) ($Name + ': no WATCHER_ARMED') }
}

# ------------------------------------------------------------------------ setup

$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('codex-uia-waker-it-' + [guid]::NewGuid().ToString('n'))
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')).TrimEnd('\')
$repoPrefix = $repoRoot + '\'

try {
  Assert-True (-not $tempRoot.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) 'temp root is outside the repository'
  Assert-True (Test-Path -LiteralPath $script:WakerScript -PathType Leaf) 'waker script entry point exists'
  [void](New-Item -ItemType Directory -Path $tempRoot -Force)

  # =============================================================== Case 1: pass
  '=== Case 1: matching PlanReady event passes the LIVE watcher scan (no ExpectedGenerationId) ==='
  $paths = New-CaseDirectory $tempRoot 'case-success'
  $conversation = 'conv-fixture-success'
  $generation = 'gen-fixture-' + [guid]::NewGuid().ToString('n')
  $workspace = Join-Path $tempRoot 'workspace'
  $model = 'fixture-model'
  $transcript = Join-Path $paths.trace 'transcript.jsonl'
  $planName = 'dot-infra-36-e2e.plan.md'
  Write-Transcript $transcript
  Write-Jsonl (Join-Path $paths.trace 'session.jsonl') @((New-SessionRow $conversation $workspace 'fixture-session-start-model' ([DateTime]::UtcNow.AddMinutes(-5).ToString('o'))))
  Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @()

  $successArgs = New-WakerArguments ([ordered]@{
    TraceDirectory = $paths.trace
    PlansDirectory = $paths.plans
    ConversationId = $conversation
    ExpectedWorkspace = $workspace
    ExpectedModel = $model
    TaskId = $script:TaskId
    TaskToken = $script:TaskToken
    PlanToken = $script:PlanToken
    Phase = 'PlanReady'
    CodexThreadId = 'fixture-thread'
    CodexThreadTitle = 'Fixture Thread'
    ValidateOnly = $true
    TimeoutSeconds = 60
    DiagnosticLog = $true
  })

  $handle = Start-Waker $successArgs
  try {
    $armedLine = Wait-WakerLine $handle 'WATCHER_ARMED' 30000
    Assert-True ($null -ne $armedLine) 'success: WATCHER_ARMED observed before the deadline'
    if ($null -eq $armedLine) {
      Stop-WakerProcess $handle
    } else {
      Write-PlanFile $paths.plans $planName $script:TaskId $script:TaskToken $script:PlanToken
      Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @((New-ResponseRow $conversation $generation $workspace $model (Now-Z) $transcript)) -Append
      $exited = Wait-WakerExit $handle 60000
      Assert-True $exited 'success: watcher exited before the deadline'
      $output = @(Get-WakerOutput $handle)
      $exitCode = if ($exited) { $handle.proc.ExitCode } else { $null }
      $final = Get-FinalResult $output
      Assert-Equal 0 $exitCode 'success: exit code 0'
      Assert-True ($null -ne $final) 'success: a JSON result record was emitted'
      if ($null -ne $final) {
        Assert-Equal $true $final.ok 'success: ok true'
        Assert-Equal 'VALIDATED_NO_SEND' $final.code 'success: VALIDATED_NO_SEND'
        Assert-Equal $generation $final.generation_id 'success: bound generation id'
        # The watcher path's result carries the bound event identity; plan_file_name is
        # only emitted by the ExpectedGenerationId fast path.
        Assert-Equal $model $final.model 'success: bound model'
        Assert-Equal $workspace $final.workspace 'success: bound workspace'
        Assert-True ([int]$final.scan_count -gt 0) 'success: watcher performed at least one scan' ('scan_count=' + [string]$final.scan_count)
        foreach ($key in @('timestamp_after_listener_rows', 'workspace_match_rows', 'model_match_rows', 'bound_session_rows', 'successful_transcripts', 'terminal_plan_tokens')) {
          $count = $null
          if ($null -ne $final.last_scan_diagnostics) { $count = $final.last_scan_diagnostics.$key }
          Assert-True ($null -ne $count -and [int]$count -gt 0) ('success: last_scan_diagnostics.' + $key + ' > 0') ('observed=' + [string]$count)
        }
      }
      $text = ($output -join "`n")
      Assert-True $text.Contains('WATCHER_ARMED') 'success: watcher was armed'
      Assert-NoUiSend $output 'success' $true
      Assert-True (-not $text.Contains('BOUND_PLAN_EVENT_TIMEOUT')) 'success: no watcher timeout'
    }
  } finally {
    Stop-WakerProcess $handle
  }

  # ============================================== Case 2: row-level wrong workspace
  '=== Case 2: wrong workspace fails closed ==='
  $paths = New-CaseDirectory $tempRoot 'case-wrong-workspace'
  $conversation = 'conv-fixture-workspace'
  $generation = 'gen-fixture-' + [guid]::NewGuid().ToString('n')
  $workspace = Join-Path $tempRoot 'workspace'
  $model = 'fixture-model'
  $transcript = Join-Path $paths.trace 'transcript.jsonl'
  Write-Transcript $transcript
  Write-Jsonl (Join-Path $paths.trace 'session.jsonl') @((New-SessionRow $conversation $workspace $model ([DateTime]::UtcNow.AddMinutes(-5).ToString('o'))))
  # The session row matches; only the response row carries the wrong workspace, so the
  # mismatch is probed at the generation-binding layer instead of the session check.
  Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @((New-ResponseRow $conversation $generation (Join-Path $tempRoot 'other-workspace') $model (Now-Z) $transcript))
  Write-PlanFile $paths.plans 'dot-infra-36-e2e.plan.md' $script:TaskId $script:TaskToken $script:PlanToken
  $run = Invoke-WakerCase (New-WakerArguments ([ordered]@{
    TraceDirectory = $paths.trace; PlansDirectory = $paths.plans; ConversationId = $conversation
    ExpectedWorkspace = $workspace; ExpectedModel = $model
    TaskId = $script:TaskId; TaskToken = $script:TaskToken; PlanToken = $script:PlanToken
    CodexThreadId = 'fixture-thread'; CodexThreadTitle = 'Fixture Thread'
    ExpectedGenerationId = $generation; ValidateOnly = $true
  }))
  Assert-True (-not $run.TimedOut) 'wrong workspace: process exited before the deadline'
  Assert-Equal 3 $run.ExitCode 'wrong workspace: exit code 3'
  Assert-Equal 'EXPECTED_GENERATION_BINDING_MISMATCH' (Get-FinalResult $run.Output).code 'wrong workspace: result code'
  Assert-NoUiSend $run.Output 'wrong workspace'

  # ================================================== Case 3: row-level wrong model
  '=== Case 3: wrong model fails closed ==='
  $paths = New-CaseDirectory $tempRoot 'case-wrong-model'
  $conversation = 'conv-fixture-model'
  $generation = 'gen-fixture-' + [guid]::NewGuid().ToString('n')
  $workspace = Join-Path $tempRoot 'workspace'
  $model = 'fixture-model'
  $transcript = Join-Path $paths.trace 'transcript.jsonl'
  Write-Transcript $transcript
  Write-Jsonl (Join-Path $paths.trace 'session.jsonl') @((New-SessionRow $conversation $workspace $model ([DateTime]::UtcNow.AddMinutes(-5).ToString('o'))))
  Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @((New-ResponseRow $conversation $generation $workspace 'other-model' (Now-Z) $transcript))
  Write-PlanFile $paths.plans 'dot-infra-36-e2e.plan.md' $script:TaskId $script:TaskToken $script:PlanToken
  $run = Invoke-WakerCase (New-WakerArguments ([ordered]@{
    TraceDirectory = $paths.trace; PlansDirectory = $paths.plans; ConversationId = $conversation
    ExpectedWorkspace = $workspace; ExpectedModel = $model
    TaskId = $script:TaskId; TaskToken = $script:TaskToken; PlanToken = $script:PlanToken
    CodexThreadId = 'fixture-thread'; CodexThreadTitle = 'Fixture Thread'
    ExpectedGenerationId = $generation; ValidateOnly = $true
  }))
  Assert-True (-not $run.TimedOut) 'wrong model: process exited before the deadline'
  Assert-Equal 3 $run.ExitCode 'wrong model: exit code 3'
  Assert-Equal 'EXPECTED_GENERATION_BINDING_MISMATCH' (Get-FinalResult $run.Output).code 'wrong model: result code'
  Assert-NoUiSend $run.Output 'wrong model'

  # ======================================================= Case 4: invalid token
  '=== Case 4: invalid task token fails closed ==='
  $paths = New-CaseDirectory $tempRoot 'case-invalid-token'
  $conversation = 'conv-fixture-token'
  $generation = 'gen-fixture-' + [guid]::NewGuid().ToString('n')
  $workspace = Join-Path $tempRoot 'workspace'
  $model = 'fixture-model'
  $transcript = Join-Path $paths.trace 'transcript.jsonl'
  Write-Transcript $transcript
  Write-Jsonl (Join-Path $paths.trace 'session.jsonl') @((New-SessionRow $conversation $workspace $model ([DateTime]::UtcNow.AddMinutes(-5).ToString('o'))))
  Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @((New-ResponseRow $conversation $generation $workspace $model (Now-Z) $transcript))
  Write-PlanFile $paths.plans 'dot-infra-36-e2e.plan.md' $script:TaskId $script:TaskToken $script:PlanToken
  # -TaskToken is mandatory, so "missing" is expressed as a value that fails the
  # script's own format guard instead of a PowerShell binding error.
  $run = Invoke-WakerCase (New-WakerArguments ([ordered]@{
    TraceDirectory = $paths.trace; PlansDirectory = $paths.plans; ConversationId = $conversation
    ExpectedWorkspace = $workspace; ExpectedModel = $model
    TaskId = $script:TaskId; TaskToken = 'SHORT'; PlanToken = $script:PlanToken
    CodexThreadId = 'fixture-thread'; CodexThreadTitle = 'Fixture Thread'
    ExpectedGenerationId = $generation; ValidateOnly = $true
  }))
  Assert-True (-not $run.TimedOut) 'invalid token: process exited before the deadline'
  Assert-Equal 2 $run.ExitCode 'invalid token: exit code 2'
  Assert-Equal 'TASK_OR_PLAN_TOKEN_INVALID' (Get-FinalResult $run.Output).code 'invalid token: result code'
  Assert-NoUiSend $run.Output 'invalid token'

  # =================================================== Case 5: duplicate generation
  '=== Case 5: duplicate generation fails closed ==='
  $paths = New-CaseDirectory $tempRoot 'case-duplicate-generation'
  $conversation = 'conv-fixture-duplicate'
  $generation = 'gen-fixture-' + [guid]::NewGuid().ToString('n')
  $workspace = Join-Path $tempRoot 'workspace'
  $model = 'fixture-model'
  $transcript = Join-Path $paths.trace 'transcript.jsonl'
  Write-Transcript $transcript
  Write-Jsonl (Join-Path $paths.trace 'session.jsonl') @((New-SessionRow $conversation $workspace $model ([DateTime]::UtcNow.AddMinutes(-5).ToString('o'))))
  Write-Jsonl (Join-Path $paths.trace 'responses.jsonl') @(
    (New-ResponseRow $conversation $generation $workspace $model (Now-Z) $transcript),
    (New-ResponseRow $conversation $generation $workspace $model (Now-Z) $transcript)
  )
  Write-PlanFile $paths.plans 'dot-infra-36-e2e.plan.md' $script:TaskId $script:TaskToken $script:PlanToken
  $run = Invoke-WakerCase (New-WakerArguments ([ordered]@{
    TraceDirectory = $paths.trace; PlansDirectory = $paths.plans; ConversationId = $conversation
    ExpectedWorkspace = $workspace; ExpectedModel = $model
    TaskId = $script:TaskId; TaskToken = $script:TaskToken; PlanToken = $script:PlanToken
    CodexThreadId = 'fixture-thread'; CodexThreadTitle = 'Fixture Thread'
    ExpectedGenerationId = $generation; ValidateOnly = $true
  }))
  Assert-True (-not $run.TimedOut) 'duplicate generation: process exited before the deadline'
  Assert-Equal 3 $run.ExitCode 'duplicate generation: exit code 3'
  $duplicateResult = Get-FinalResult $run.Output
  Assert-Equal 'EXPECTED_GENERATION_NOT_UNIQUE' $duplicateResult.code 'duplicate generation: result code'
  Assert-Equal 2 $duplicateResult.matches 'duplicate generation: matches 2'
  Assert-NoUiSend $run.Output 'duplicate generation'
}
finally {
  Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  Assert-True (-not (Test-Path -LiteralPath $tempRoot)) 'temp root removed'
}

''
'RESULT: ' + $script:pass + ' passed, ' + $script:fail + ' failed'
if ($script:fail -gt 0) {
  foreach ($failure in $script:failures) { '  - ' + $failure }
  exit 1
}
exit 0
