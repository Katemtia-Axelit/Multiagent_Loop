param([string]$Workspace='')
# READ ONLY: Cursor UI Automation pattern discovery without focus, clicks, typing or clipboard.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$wins=@(Get-Process -Name Cursor -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
$leaf=if($Workspace){Split-Path -Leaf ([string]$Workspace).TrimEnd([char]92,[char]47)}else{''}
$matched=0
$out=@()
foreach($w in $wins){
 $match=($leaf -and $w.MainWindowTitle -and $w.MainWindowTitle.IndexOf($leaf,[System.StringComparison]::OrdinalIgnoreCase) -ge 0)
 if($match){$matched++}
 $res=[ordered]@{pid=$w.Id;workspace_match=[bool]$match;window_present=$true;editor_count=0;editor_patterns=@();new_agent_count=0;new_agent_invokable=$false;mode_dropdown_count=0;mode_dropdown_invokable=$false;send_candidate_count=0;send_invokable_count=0;ui_available=$false}
 try{
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($w.MainWindowHandle)
  $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
  $res.ui_available=$true
  for($i=0;$i -lt $all.Count;$i++){
   $e=$all.Item($i)
   try{
    $c=[string]$e.Current.ClassName
    if($c -eq 'aislash-editor-input'){
      $res.editor_count++
      if($res.editor_patterns.Count -eq 0){
       $pv=$null;$pt=$null;$pi=$null
       $hasValue=$e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pv)
       $hasText=$e.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pt)
       $hasInvoke=$e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pi)
       $res.editor_patterns=@([ordered]@{
          value=$hasValue;text=$hasText;invoke=$hasInvoke;enabled=[bool]$e.Current.IsEnabled;
          offscreen=[bool]$e.Current.IsOffscreen;control_type=$e.Current.ControlType.ProgrammaticName;
          readonly=if($hasValue){[bool]$pv.Current.IsReadOnly}else{$null}
       })
      }
    }
    if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button){
      $name=[string]$e.Current.Name
      if($name -like 'New Agent*'){
        $res.new_agent_count++
        $pattern=$null
        if($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$res.new_agent_invokable=$true}
      }
      if($name -match '^(Send|Submit|发送|發送)( |$)' -or [string]$e.Current.AutomationId -match 'send-with-mode|submit'){
        $res.send_candidate_count++
        $pattern=$null
        if($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$res.send_invokable_count++}
      }
    }
    if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Group -and [string]$e.Current.AutomationId -like '*unifieddropdown'){
      $res.mode_dropdown_count++
      $pattern=$null
      if($e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)){$res.mode_dropdown_invokable=$true}
    }
   }catch{}
  }
 }catch{$res.error_code='UIA_UNAVAILABLE'}
 $out+=($res)
}
@{ok=$true;code='UIA_READONLY_BACKGROUND_CAPABILITIES';window_count=$wins.Count;workspace_matches=$matched;windows=$out;mutated=$false;focus_changed_by_probe=$false}|ConvertTo-Json -Depth 8 -Compress
