param([int]$CursorPid=17784)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$p=Get-Process -Id $CursorPid -ErrorAction Stop
if($p.ProcessName -ne 'Cursor' -or $p.MainWindowHandle -eq 0){throw 'WRONG_TARGET'}
$w=[System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
$all=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
$match=@()
for($i=0;$i -lt $all.Count;$i++){
 $e=$all.Item($i)
 try{
  $name=[string]$e.Current.Name
  if($e.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button -or
     $name -notmatch '^(Claude|Grok|Auto|GPT|Gemini|Composer|Sonnet|Opus)'){continue}
  $rect=$e.Current.BoundingRectangle
  $parent=$e
  $anc=@()
  for($j=0;$j -lt 4;$j++){
   $parent=[System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($parent)
   if(!$parent){break}
   $anc+=@{type=$parent.Current.ControlType.ProgrammaticName;
     name=([string]$parent.Current.Name).Substring(0,[Math]::Min(65,([string]$parent.Current.Name).Length));
     class=([string]$parent.Current.ClassName).Substring(0,[Math]::Min(80,([string]$parent.Current.ClassName).Length))}
  }
  $legacy=$null
  $hasLegacy=$e.TryGetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern,[ref]$legacy)
  $match+=@{name=$name;aid=[string]$e.Current.AutomationId;
    x=[Math]::Round($rect.X);y=[Math]::Round($rect.Y);width=[Math]::Round($rect.Width);height=[Math]::Round($rect.Height);
    visible=(-not $e.Current.IsOffscreen);hasLegacy=$hasLegacy;ancestors=$anc}
 }catch{}
}
@{ok=$true;code='PRIMARY_MODEL_BUTTONS_READONLY';pid=$p.Id;matches=$match}|ConvertTo-Json -Compress -Depth 6
