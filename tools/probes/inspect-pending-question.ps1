param(
  [string]$ExpectedTaskToken
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Emit($obj) {
  $obj | ConvertTo-Json -Depth 8 -Compress
}

$proc = Get-Process -Name Cursor -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1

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

for ($i = 0; $i -lt $all.Count; $i++) {
  $e = $all.Item($i)
  try {
    if (-not $e.Current.IsOffscreen -and $e.Current.Name) {
      $visibleTexts.Add([string]$e.Current.Name)
    }
    if (-not $e.Current.IsOffscreen -and
        $e.Current.ClassName -eq 'composer-questionnaire-toolbar') {
      $toolbar = $e
    }
  } catch {}
}

$visibleToken = $null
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
