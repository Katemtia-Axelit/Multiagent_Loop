param(
  [Parameter(Mandatory=$true)]
  [ValidateSet('A','B','C','D')]
  [string]$Option,
  [string]$ExpectedTaskToken,
  [string]$FreeformText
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
if (-not $proc) { throw 'Cursor window not found' }

$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$all = $root.FindAll(
  [System.Windows.Automation.TreeScope]::Descendants,
  [System.Windows.Automation.Condition]::TrueCondition
)

$toolbar = $null
$visibleToken = $null
for ($i=0; $i -lt $all.Count; $i++) {
  $e=$all.Item($i)
  try {
    if (-not $e.Current.IsOffscreen -and $e.Current.Name -match 'TASK_TOKEN:\s*([A-Za-z0-9_.:-]+)') {
      $visibleToken=$Matches[1]
    }
    if (-not $e.Current.IsOffscreen -and $e.Current.ClassName -eq 'composer-questionnaire-toolbar') {
      $toolbar=$e
    }
  } catch {}
}

if ($ExpectedTaskToken -and $visibleToken -ne $ExpectedTaskToken) {
  Emit ([ordered]@{
    ok=$false; code='TASK_TOKEN_MISMATCH';
    expected=$ExpectedTaskToken; visible_task_token=$visibleToken
  })
  exit 3
}

if (-not $toolbar) {
  Emit ([ordered]@{ ok=$false; code='NO_PENDING_QUESTION'; visible_task_token=$visibleToken })
  exit 4
}

$desc=$toolbar.FindAll(
  [System.Windows.Automation.TreeScope]::Descendants,
  [System.Windows.Automation.Condition]::TrueCondition
)

$optionButton=$null
$freeform=$null
for($i=0; $i -lt $desc.Count; $i++) {
  $e=$desc.Item($i)
  try {
    $name=[string]$e.Current.Name
    if ($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and
        $e.Current.ClassName -like '*composer-questionnaire-toolbar-option*' -and
        $name -like ($Option + ' *')) {
      $optionButton=$e
    }
    if ($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and
        $e.Current.ClassName -eq 'composer-questionnaire-toolbar-freeform-input') {
      $freeform=$e
    }
  } catch {}
}

if (-not $optionButton) { throw "Option $Option not found" }

$optionButton.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
Start-Sleep -Milliseconds 200

if ($Option -eq 'D' -and $FreeformText) {
  if (-not $freeform) { throw 'Freeform input not found' }
  $value=$freeform.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $value.SetValue($FreeformText)
  Start-Sleep -Milliseconds 150
}

# Re-query because selection may re-render the toolbar.
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$all = $root.FindAll(
  [System.Windows.Automation.TreeScope]::Descendants,
  [System.Windows.Automation.Condition]::TrueCondition
)
$continue=$null
for($i=0; $i -lt $all.Count; $i++) {
  $e=$all.Item($i)
  try {
    if (-not $e.Current.IsOffscreen -and
        $e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Group -and
        $e.Current.ClassName -like '*composer-run-button*') {
      $continue=$e
    }
  } catch {}
}
if (-not $continue) { throw 'Continue control not found' }
$continue.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()

Start-Sleep -Milliseconds 700

Emit ([ordered]@{
  ok=$true
  code='QUESTION_ANSWERED'
  task_token=$visibleToken
  option=$Option
  freeform_used=([bool]$FreeformText)
})
exit 0
