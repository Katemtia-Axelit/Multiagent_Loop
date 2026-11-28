param(
  [string]$BridgeScript = (Join-Path (Split-Path -Parent $PSScriptRoot) 'src\bridge\chatgpt-bridge.ps1')
)

$ErrorActionPreference = 'Stop'
$TempRoot = Join-Path $env:TEMP ('bridge-reliability-' + [Guid]::NewGuid().ToString('N'))
$Results = @()

function New-TestCase([string]$Name) {
  $root = Join-Path $TempRoot $Name
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  $cfg = Join-Path $root 'bridge-config.json'
  @{
    schema_version = 1
    enabled = $true
    chat_url = 'https://chatgpt.com/g/synthetic-controller-test'
    poll_seconds = 60
    idle_retry_seconds = 60
    allow_open_chat = $false
    handled_event_types = @(
      'TASK_NEEDS_CONTROLLER_DECISION',
      'BATCH_CONTROLLER_DECISION_REQUIRED',
      'BATCH_CONTROLLER_REVIEW_REQUIRED',
      'BATCH_REVIEW_NOT_ACCEPTED',
      'BATCH_TERMINAL',
      'BATCH_TIMEOUT',
      'TASK_TIMEOUT',
      'TASK_CONTROLLER_READY'
    )
  } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $cfg -Encoding UTF8
  return @{ root=$root; config=$cfg }
}

function Invoke-BridgeCase($Case) {
  $old = $env:BRIDGE_ROOT_OVERRIDE
  try {
    $env:BRIDGE_ROOT_OVERRIDE = $Case.root
    $raw = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $BridgeScript -Config $Case.config -Once
    $line = @($raw | Where-Object { $_ -and $_.Trim() })[-1]
    return ($line | ConvertFrom-Json)
  } finally {
    $env:BRIDGE_ROOT_OVERRIDE = $old
  }
}

function Add-Result([string]$Name,[bool]$Pass,[string]$Detail) {
  $script:Results += [pscustomobject]@{name=$Name;pass=$Pass;detail=$Detail}
}

try {
  # T1: empty events -> NO_PENDING_EVENTS
  $c = New-TestCase 'T1-empty'
  $r = Invoke-BridgeCase $c
  Add-Result 'T1_empty_events' ($r.code -eq 'NO_PENDING_EVENTS') ('code=' + $r.code)

  # T2: stale BATCH_CONTROLLER_REVIEW_REQUIRED -> suppressed/*.stale.json
  $c = New-TestCase 'T2-stale-batch-review'
  $events = Join-Path $c.root 'events'
  $batches = Join-Path $c.root 'batches'
  New-Item -ItemType Directory -Force -Path $events,$batches | Out-Null
  @{
    schema_version=1; batch_id='SYNTH_BATCH'; status='ACCEPTED'; wait_reason=$null
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $batches 'SYNTH_BATCH.json') -Encoding UTF8
  @{
    schema_version=1; event_id='SYNTH_T2'; event_type='BATCH_CONTROLLER_REVIEW_REQUIRED';
    batch_id='SYNTH_BATCH'; emitted_at=[DateTime]::UtcNow.ToString('o')
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $events 't2.json') -Encoding UTF8
  $r = Invoke-BridgeCase $c
  $stale = @(Get-ChildItem -LiteralPath (Join-Path $events 'suppressed') -File -Filter '*.stale.json' -ErrorAction SilentlyContinue)
  Add-Result 'T2_stale_batch_review' ($stale.Count -eq 1) ('code=' + $r.code + '; stale=' + $stale.Count)

  # T3: stale TASK_NEEDS_CONTROLLER_DECISION -> suppressed/*.stale.json
  $c = New-TestCase 'T3-stale-task-decision'
  $events = Join-Path $c.root 'events'
  $states = Join-Path $c.root 'state'
  New-Item -ItemType Directory -Force -Path $events,$states | Out-Null
  @{
    schema_version=1; task_token='SYNTH_TASK'; state='TIMEOUT'; updated_at=[DateTime]::UtcNow.ToString('o')
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $states 'SYNTH_TASK.json') -Encoding UTF8
  @{
    schema_version=1; event_id='SYNTH_T3'; event_type='TASK_NEEDS_CONTROLLER_DECISION';
    task_token='SYNTH_TASK'; emitted_at=[DateTime]::UtcNow.ToString('o')
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $events 't3.json') -Encoding UTF8
  $r = Invoke-BridgeCase $c
  $stale = @(Get-ChildItem -LiteralPath (Join-Path $events 'suppressed') -File -Filter '*.stale.json' -ErrorAction SilentlyContinue)
  Add-Result 'T3_stale_task_decision' ($stale.Count -eq 1) ('code=' + $r.code + '; stale=' + $stale.Count)

  # T4: preset inflight -> AMBIGUOUS_INFLIGHT_PRESENT and root event untouched
  $c = New-TestCase 'T4-inflight'
  $events = Join-Path $c.root 'events'
  $inflight = Join-Path $events 'inflight'
  New-Item -ItemType Directory -Force -Path $events,$inflight | Out-Null
  '{"event_type":"BATCH_TERMINAL","batch_id":"SYNTH_BATCH"}' | Set-Content -LiteralPath (Join-Path $inflight 'ambiguous.json') -Encoding UTF8
  '{"event_type":"BATCH_TERMINAL","batch_id":"SYNTH_BATCH"}' | Set-Content -LiteralPath (Join-Path $events 'root.json') -Encoding UTF8
  $r = Invoke-BridgeCase $c
  $rootStill = Test-Path -LiteralPath (Join-Path $events 'root.json')
  Add-Result 'T4_ambiguous_inflight' (($r.code -eq 'AMBIGUOUS_INFLIGHT_PRESENT') -and $rootStill) ('code=' + $r.code + '; root_still=' + $rootStill)

  # T5: simulated successful UI submit must archive into events/sent.
  # The real Bridge source and Process-Once are used, but ALL UI functions are
  # mocked and the root is a fresh random TEMP directory. No browser interaction.
  $c = New-TestCase 'T5-successful-finalize'
  $previousOverride = $env:BRIDGE_ROOT_OVERRIDE
  try {
    $env:BRIDGE_ROOT_OVERRIDE = $c.root
    $source=[IO.File]::ReadAllText($BridgeScript,[Text.Encoding]::UTF8)
    $mainMarker='$cfg=Get-Content -Raw -Encoding UTF8 -LiteralPath $Config | ConvertFrom-Json'
    $cut=$source.LastIndexOf($mainMarker,[StringComparison]::Ordinal)
    if($cut -lt 0){ throw 'T5_BRIDGE_MAIN_MARKER_NOT_FOUND' }
    Invoke-Expression $source.Substring(0,$cut)

    function Test-UserIdle([int]$MinimumMs=5000) { return @{ok=$true;code='USER_IDLE';idle_ms=6000} }
    function Ensure-TargetEdge($Cfg) { return @{Id=1;MainWindowHandle=[IntPtr]1} }
    function Assistant-Busy($Proc) { return $false }
    function Send-Message($Proc,[string]$Message) { return @{ok=$true;code='SENT'} }

    New-Item -ItemType Directory -Force -Path (Join-Path $c.root 'batches') | Out-Null
    @{
      schema_version=1;batch_id='SYNTH_T5';status='WAITING_CONTROLLER';wait_reason='CONTROLLER_REVIEW_REQUIRED'
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $c.root 'batches\SYNTH_T5.json') -Encoding UTF8
    @{
      schema_version=1;event_type='BATCH_CONTROLLER_REVIEW_REQUIRED';batch_id='SYNTH_T5'
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Events 't5.json') -Encoding UTF8
    $cfg=Get-Content -Raw -Encoding UTF8 -LiteralPath $c.config | ConvertFrom-Json
    $r=Process-Once $cfg $false
    $archived=@(Get-ChildItem -LiteralPath $Sent -File -Filter '*.sent.json' -ErrorAction SilentlyContinue)
    $claims=@(Get-ChildItem -LiteralPath $Inflight -File -Filter '*.json' -ErrorAction SilentlyContinue)
    $pass=($r.code -eq 'EVENT_SENT' -and $archived.Count -eq 1 -and $claims.Count -eq 0 -and -not(Test-Path -LiteralPath (Join-Path $Events 't5.json')))
    Add-Result 'T5_successful_finalize' $pass ('code='+$r.code+'; archived='+$archived.Count+'; inflight='+$claims.Count)

    # T6: a real actionable event must remain queued while user activity is
    # recent. If the browser hook is reached, the test fails immediately.
    function Test-UserIdle([int]$MinimumMs=5000) { return @{ok=$false;code='USER_ACTIVE';idle_ms=100} }
    function Ensure-TargetEdge($Cfg) { throw 'T6_BROWSER_ACCESSED' }
    @{
      schema_version=1;event_type='BATCH_CONTROLLER_REVIEW_REQUIRED';batch_id='SYNTH_T5'
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $Events 't6.json') -Encoding UTF8
    try { $guard=Process-Once $cfg $false } catch { $guard=@{code='T6_BROWSER_ACCESSED'} }
    $rootStill=Test-Path -LiteralPath (Join-Path $Events 't6.json')
    $claims=@(Get-ChildItem -LiteralPath $Inflight -File -Filter '*.json' -ErrorAction SilentlyContinue)
    Add-Result 'T6_user_active_no_browser' (($guard.code -eq 'USER_ACTIVE') -and $rootStill -and $claims.Count -eq 0) ('code='+$guard.code+'; root_still='+$rootStill+'; inflight='+$claims.Count)
  } finally {
    $env:BRIDGE_ROOT_OVERRIDE = $previousOverride
  }

  $passed = @($Results | Where-Object pass).Count
  [pscustomobject]@{passed=$passed;total=$Results.Count;results=$Results} | ConvertTo-Json -Depth 6
  if($passed -ne $Results.Count){ exit 1 }
}
finally {
  if(Test-Path -LiteralPath $TempRoot){
    Remove-Item -LiteralPath $TempRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
