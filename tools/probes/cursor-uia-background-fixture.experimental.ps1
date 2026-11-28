# Disposable no-focus WinForms UIA fixture; no real Cursor, chats, files or clipboard.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Threading;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class BackgroundCursorFixture : Form {
 public static IntPtr WinHandle=IntPtr.Zero;
 public static string Sent="";
 public static int NewChats=0;
 public TextBox Editor;
 public Button NewAgent,Mode,Send;
 protected override bool ShowWithoutActivation {get{return true;}}
 protected override CreateParams CreateParams {
  get {CreateParams cp=base.CreateParams;cp.ExStyle|=0x08000000;return cp;}
 }
 public BackgroundCursorFixture(){
  this.Text="Synthetic Cursor Focusfree Fixture";
  this.Width=540;this.Height=180;
  NewAgent=new Button(){Text="New Agent",Name="New Agent",Left=8,Top=8,Width=110};
  Mode=new Button(){Text="Mode",Name="Mode",Left=130,Top=8,Width=100};
  Editor=new TextBox(){Name="Fixture Composer",Left=8,Top=45,Width=380};
  Send=new Button(){Text="Send",Name="Send",Left=400,Top=45,Width=90,Enabled=false};
  this.Controls.AddRange(new Control[]{NewAgent,Mode,Editor,Send});
  NewAgent.Click+=(s,e)=>{NewChats++;Editor.Text="";};
  Mode.Click+=(s,e)=>{Mode.Text="Plan";};
  Editor.TextChanged+=(s,e)=>{Send.Enabled=Editor.Text.Length>0;};
  Send.Click+=(s,e)=>{Sent=Editor.Text;Editor.Text="";};
 }
 public static void Start(){
  var ready=new ManualResetEvent(false);
  var t=new Thread(()=>{
    Application.EnableVisualStyles();
    var w=new BackgroundCursorFixture();
    WinHandle=w.Handle;
    ready.Set();
    Application.Run(w);
  });
  t.IsBackground=true;t.SetApartmentState(ApartmentState.STA);t.Start();
  if(!ready.WaitOne(5000))throw new Exception("FIXTURE_TIMEOUT");
 }
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@ -ReferencedAssemblies 'System.Windows.Forms.dll','System.Drawing.dll'
$before=[BackgroundCursorFixture]::GetForegroundWindow()
[BackgroundCursorFixture]::Start()
Start-Sleep -Milliseconds 250
$root=[System.Windows.Automation.AutomationElement]::FromHandle([BackgroundCursorFixture]::WinHandle)
if(-not $root){throw 'FIXTURE_WINDOW_UNAVAILABLE'}
function Named([string]$name){
 $q=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,$name)
 return $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$q)
}
$agent=Named 'New Agent'
$mode=Named 'Mode'
$editorCond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
$composer=$root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$editorCond)
$send=Named 'Send'
if(!$agent -or !$mode -or !$composer -or !$send){
 $all=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
 $names=@();for($i=0;$i -lt [Math]::Min(15,$all.Count);$i++){$e=$all.Item($i);$pv=$null;$pi=$null;$canValue=$e.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pv);$canInvoke=$e.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$pi);$names+=([string]$e.Current.ControlType.ProgrammaticName+':'+[string]$e.Current.Name+':V='+$canValue+':I='+$canInvoke)}
 throw ('UIA_FIXTURE_CONTROLS_NOT_FOUND agents='+[bool]$agent+' mode='+[bool]$mode+' editor='+[bool]$composer+' send='+[bool]$send+' descendant_count='+$all.Count+' samples='+($names -join '|'))
}
$act=$agent.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
$act.Invoke()
$mode.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
$editorPattern=$composer.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$payload='TASK_TOKEN: SYNTHETIC_BACKGROUND_UIA_001'
$editorPattern.SetValue($payload)
Start-Sleep -Milliseconds 300
$observed=[string]$editorPattern.Current.Value
$send=Named 'Send'
$send.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
Start-Sleep -Milliseconds 200
$after=[BackgroundCursorFixture]::GetForegroundWindow()
[ordered]@{
 ok=($observed -eq $payload -and [BackgroundCursorFixture]::Sent -eq $payload -and [BackgroundCursorFixture]::NewChats -eq 1 -and $before -eq $after)
 code='BACKGROUND_UIA_SYNTHETIC_FIXTURE'
 focus_unchanged=($before -eq $after)
 new_chat_invoked=([BackgroundCursorFixture]::NewChats -eq 1)
 mode_invoked=([string](Named 'Plan').Current.Name -eq 'Plan')
 value_pattern_roundtrip=($observed -eq $payload)
 send_invoked=([BackgroundCursorFixture]::Sent -eq $payload)
 real_cursor_touched=$false
}|ConvertTo-Json -Compress
