param(
 [ValidateSet('Inspect','NewAgent','WritePrompt','SubmitInvoke')][string]$Stage='Inspect',
 [string]$Workspace='',
 [string]$Token='',
 [switch]$AllowForegroundInScratch
)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CFFUiaNative{
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
'@
function Fail([string]$Code) {
 [ordered]@{ok=$false;code=$Code;stage=$Stage;mutation_performed=$false}|ConvertTo-Json -Compress
 exit 2
}
if(!$Workspace -or !(Test-Path -LiteralPath $Workspace)){Fail 'WORKSPACE_NOT_FOUND'}
if(($Stage -ne 'Inspect') -and ((Split-Path -Leaf $Workspace) -ne 'scratch-cursor-focusfree')){Fail 'NOT_ISOLATED_SCRATCH_WORKSPACE'}
$win=@(Get-Process -Name Cursor -ErrorAction SilentlyContinue | Where-Object {
 $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*'+(Split-Path -Leaf $Workspace)+'*')
})
if($win.Count -ne 1){Fail 'CURSOR_WINDOW_NOT_UNIQUE'}
$proc=$win[0]
$before=[CFFUiaNative]::GetForegroundWindow()
if($Stage -ne 'Inspect' -and !$AllowForegroundInScratch -and $before -eq [IntPtr]$proc.MainWindowHandle){Fail 'CURSOR_MUST_NOT_BE_FOREGROUND'}
$root=[System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
function Children(){
 $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
}
function OneEditor(){
 $elems=Children;$items=@()
 for($i=0;$i -lt $elems.Count;$i++){
  $e=$elems.Item($i)
  try{if([string]$e.Current.ClassName -eq 'aislash-editor-input'){$items+=($e)}}catch{}
 }
 if($items.Count -ne 1){throw 'CURSOR_EDITOR_NOT_UNIQUE'}
 return $items[0]
}
function Mode(){
 $els=Children
 for($i=0;$i -lt $els.Count;$i++){
  $e=$els.Item($i)
  try{
   if($e.Current.ControlType -ne [System.Windows.Automation.ControlType]::Group -or [string]$e.Current.AutomationId -notlike '*unifieddropdown'){continue}
   $sub=$e.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
   foreach($m in @('Agent','Ask','Plan','Debug')){
    for($j=0;$j -lt $sub.Count;$j++){
     $z=$sub.Item($j)
     if($z.Current.ControlType -eq [System.Windows.Automation.ControlType]::Text -and [string]$z.Current.Name -eq $m){return $m}
    }
   }
  }catch{}
 }
 return ''
}
function Draft(){
 $ed=OneEditor
 $pat=$ed.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
 return [string]$pat.Current.Value
}
try {
 $ed=OneEditor;$value=$ed.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
 $draft=[string]$value.Current.Value
 $result=[ordered]@{ok=$true;code='READONLY';stage=$Stage;
  window_pid=$proc.Id;mode=(Mode);editor_chars=($draft -replace '\s+','').Length;
  editor_short_codepoint=if($draft.Length -le 3){@($draft.ToCharArray()|ForEach-Object{[int]$_})}else{$null};
  foreground_is_cursor=($before -eq [IntPtr]$proc.MainWindowHandle);
  window_minimized=[CFFUiaNative]::IsIconic($proc.MainWindowHandle);
  mutation_performed=$false}
 if($Stage -eq 'NewAgent'){
  if(($draft -replace '\s+','').Length -ne 0){throw 'EXISTING_CURSOR_DRAFT'}
  $all=Children;$matches=@()
  for($i=0;$i -lt $all.Count;$i++){
   $e=$all.Item($i)
   try{if($e.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and [string]$e.Current.Name -like 'New Agent*'){$matches+=($e)}}catch{}
  }
  if($matches.Count -ne 1){throw 'NEW_AGENT_BUTTON_NOT_UNIQUE'}
  $invoke=$matches[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $invoke.Invoke()
  Start-Sleep -Milliseconds 450
  $result.code='NEW_AGENT_INVOKED'
  $result.mutation_performed=$true
  $result.mode_after=Mode
  $result.editor_chars_after=((Draft) -replace '\s+','').Length
 }
 if($Stage -eq 'WritePrompt'){
  if($Token -notmatch '^[A-Za-z0-9_]{15,90}$'){throw 'BAD_TOKEN'}
  if(($draft -replace '\s+','').Length -ne 0){throw 'EXISTING_CURSOR_DRAFT'}
  $prompt='TEST ONLY. Task Token: '+$Token+'. Read-only isolated Cursor background control test. Do not run commands or write files; do not start subagents. Reply with the exact TASK_TOKEN: '+$Token+' and one word: OK.'
  $value.SetValue($prompt)
  Start-Sleep -Milliseconds 300
  $got=Draft
  $result.code=if($got -ceq $prompt){'BACKGROUND_VALUEPATTERN_ROUNDTRIP'}else{'VALUEPATTERN_DID_NOT_ROUNDTRIP'}
  $result.mutation_performed=$true
  $result.prompt_characters_expected=$prompt.Length
  $result.prompt_characters_observed=$got.Length
  $result.match=($got -ceq $prompt)
 }
 if($Stage -eq 'SubmitInvoke'){
  if($Token -notmatch '^[A-Za-z0-9_]{15,90}$'){throw 'BAD_TOKEN'}
  if(-not $draft.Contains($Token)){throw 'DRAFT_DOES_NOT_CONTAIN_TOKEN'}
  $all=Children;$candidates=@()
  for($i=0;$i -lt $all.Count;$i++){
   $e=$all.Item($i)
   try{
    $aid=[string]$e.Current.AutomationId
    $name=[string]$e.Current.Name
    $pat=$null
    if(($name -match '^(Send|Submit|发送|發送)( |$)' -or $aid -match 'send-with-mode|submit') -and $e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pat)){
      $candidates+=([ordered]@{element=$e;name=$name;aid=$aid;control=$e.Current.ControlType.ProgrammaticName})
    }
   }catch{}
  }
  $result.code='SUBMIT_CANDIDATE_DISCOVERY_ONLY'
  $result.submit_candidates=$candidates.Count
  $result.submit_patterns=@($candidates | ForEach-Object {@{control=$_.control;aid=$_.aid;is_named=!!$_.name}})
  # Never invoke an unproven submit candidate.
 }
 $after=[CFFUiaNative]::GetForegroundWindow()
 $result.foreground_unchanged=($before -eq $after)
 $result.foreground_is_cursor_after=($after -eq [IntPtr]$proc.MainWindowHandle)
 $result|ConvertTo-Json -Compress -Depth 6
}catch{
 [ordered]@{ok=$false;code=($_.Exception.Message -replace '[^A-Za-z0-9_:-]','_');stage=$Stage;foreground_unchanged=($before -eq [CFFUiaNative]::GetForegroundWindow())}|ConvertTo-Json -Compress
 exit 1
}
