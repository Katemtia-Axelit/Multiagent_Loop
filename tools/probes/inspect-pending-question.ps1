param(
  [string]$ExpectedTaskToken,
  [int]$ExpectedProcessId = 0,
  [switch]$MetadataOnly
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Emit($obj) {
  $obj | ConvertTo-Json -Depth 8 -Compress
}

if ($MetadataOnly) {
  if ($ExpectedProcessId -le 0 -or $ExpectedTaskToken -notmatch '^[A-Z0-9_]{12,110}$') {
    Emit ([ordered]@{ ok=$false; code='METADATA_SCOPE_REQUIRED'; pending=$false })
    exit 2
  }
  $proc = Get-Process -Id $ExpectedProcessId -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -eq 'Cursor' -and $_.MainWindowHandle -ne 0 }
} else {
  $proc = Get-Process -Name Cursor -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
}

if (-not $proc) {
  Emit ([ordered]@{ ok=$false; code='CURSOR_WINDOW_NOT_FOUND'; pending=$false })
  exit 2
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$all = $root.FindAll(
  [System.Windows.Automation.TreeScope]::Descendants,
  [System.Windows.Automation.Condition]::TrueCondition
)

$visibleTexts = New-Object System.Collections.Generic.List[string]
$toolbar = $null
$toolbarCount = 0
$visibleToken = $null

for ($i = 0; $i -lt $all.Count; $i++) {
  $e = $all.Item($i)
  try {
    if (-not $e.Current.IsOffscreen -and $e.Current.Name) {
      $name = [string]$e.Current.Name
      if ($name -match 'TASK_TOKEN:\s*([A-Za-z0-9_.:-]+)') { $visibleToken = $Matches[1] }
      if (-not $MetadataOnly) { $visibleTexts.Add($name) }
    }
    if (-not $e.Current.IsOffscreen -and
        $e.Current.ClassName -eq 'composer-questionnaire-toolbar') {
      $toolbar = $e
      $toolbarCount++
    }
  } catch {}
}

# The production observer needs only a scoped signal. Never emit the question,
# options, other UI text, or a different task's token in this mode.
if ($MetadataOnly) {
  $matched = $visibleToken -ceq $ExpectedTaskToken
  $count = 0
  if ($matched -and $toolbarCount -eq 1) {
    $nodes = $toolbar.FindAll([System.Windows.Automation.TreeScope]::Descendants,
      [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($node in $nodes) {
      try {
        if (-not $node.Current.IsOffscreen -and
            $node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
            $node.Current.ClassName -like '*composer-questionnaire-toolbar-option*') { $count++ }
      } catch {}
    }
  }
  $pending = $matched -and $toolbarCount -eq 1 -and $count -gt 0
  $code = if (-not $matched) { 'TASK_TOKEN_UNVERIFIED' }
    elseif ($toolbarCount -gt 1) { 'QUESTION_TOOLBAR_NOT_UNIQUE' }
    elseif ($pending) { 'PENDING_QUESTION' } else { 'NO_PENDING_QUESTION' }
  Emit ([ordered]@{ ok=$true; code=$code; pending=$pending; task_token_match=$matched;
    toolbar_count=$toolbarCount; option_count=$count; process_id=$proc.Id;
    observed_at=[DateTime]::UtcNow.ToString('o'); source='CURSOR_UIA_QUESTIONNAIRE_READ_ONLY' })
  exit 0
}

foreach ($txt in $visibleTexts) {
  if ($txt -match 'TASK_TOKEN:\s*([A-Za-z0-9_.:-]+)') {
    $visibleToken = $Matches[1]
  }
}

if ($ExpectedTaskToken -and $visibleToken -and $visibleToken -ne $ExpectedTaskToken) {
  Emit ([ordered]@{
    ok=$false
    code='TASK_TOKEN_MISMATCH'
    expected=$ExpectedTaskToken
    visible_task_token=$visibleToken
    pending=($null -ne $toolbar)
  })
  exit 3
}

if (-not $toolbar) {
  $stopVisible = $false
  foreach ($txt in $visibleTexts) {
    if ($txt -eq 'Stop' -or $txt -eq 'Stop command') { $stopVisible = $true; break }
  }
  Emit ([ordered]@{
    ok=$true
    code='NO_PENDING_QUESTION'
    pending=$false
    visible_task_token=$visibleToken
    stop_visible=$stopVisible
  })
  exit 0
}

$desc = $toolbar.FindAll(
  [System.Windows.Automation.TreeScope]::Descendants,
  [System.Windows.Automation.Condition]::TrueCondition
)

$texts = New-Object System.Collections.Generic.List[string]
$options = New-Object System.Collections.Generic.List[object]

for ($i = 0; $i -lt $desc.Count; $i++) {
  $e = $desc.Item($i)
  try {
    $name = [string]$e.Current.Name
    if ($name -and $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text) {
      if ($name -notin @('Questions','?','1',' of ','.','Esc','Skip','Continue')) {
        $texts.Add($name)
      }
    }
    if ($name -and
        $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        $e.Current.ClassName -like '*composer-questionnaire-toolbar-option*' -and
        $name -match '^[A-D]\s') {
      $options.Add([ordered]@{ label=$name.Substring(0,1); text=$name.Substring(2) })
    }
  } catch {}
}

Emit ([ordered]@{
  ok=$true
  code='PENDING_QUESTION'
  pending=$true
  visible_task_token=$visibleToken
  question_text=($texts -join ' ')
  options=$options
})
exit 0
