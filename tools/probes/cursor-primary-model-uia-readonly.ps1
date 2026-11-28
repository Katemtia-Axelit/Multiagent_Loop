param([int]$CursorPid=17784)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$proc=Get-Process -Id $CursorPid -ErrorAction Stop
if($proc.ProcessName -ne 'Cursor' -or $proc.MainWindowHandle -eq 0){throw 'PRIMARY_CURSOR_WINDOW_NOT_FOUND'}
$root=[System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$matching=@()
for($i=0;$i -lt $all.Count;$i++){
 $e=$all.Item($i)
 try{
  $name=[string]$e.Current.Name
  $aid=[string]$e.Current.AutomationId
  $ctype=[string]$e.Current.ControlType.ProgrammaticName
  $cls=[string]$e.Current.ClassName
  if($name -match '^(Auto|Claude|Grok|GPT|Gemini|Composer|Opus|Sonnet|Model)' -or $aid -match 'model|picker' -or $cls -match 'model-picker'){
   if($matching.Count -gt 55){break}
   $pattern=$null
   $canInvoke=$e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)
   $matching+=@{name=$name.Substring(0,[Math]::Min(95,$name.Length));
     type=$ctype;class=$cls.Substring(0,[Math]::Min(110,$cls.Length));aid=$aid.Substring(0,[Math]::Min(90,$aid.Length));invoke=$canInvoke;
     offscreen=[bool]$e.Current.IsOffscreen}
  }
 }catch{}
}
@{ok=$true;code='MAIN_CURSOR_READONLY_UIA_MODEL_DISCOVERY';pid=$proc.Id;
 scanned=$all.Count;match_count=$matching.Count;matches=$matching;no_focus_change_requested=$true}|ConvertTo-Json -Compress -Depth 6
