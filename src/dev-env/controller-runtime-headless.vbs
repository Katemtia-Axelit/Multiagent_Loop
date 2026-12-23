Option Explicit
' A GUI-subsystem keeper launcher. It runs only the transaction-bound
' repository ensure entry point, waits for its actual exit code, and does not
' open the Cursor GUI or dispatch a task.
Dim shell, fso, scriptFolder, sourceFolder, codeRoot, ensureScript, maintenanceId, command, rc
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

If WScript.Arguments.Count <> 1 Then WScript.Quit 64
maintenanceId = WScript.Arguments(0)
If Not IsValidMaintenanceId(maintenanceId) Then WScript.Quit 65

scriptFolder = fso.GetParentFolderName(WScript.ScriptFullName)
sourceFolder = fso.GetParentFolderName(scriptFolder)
codeRoot = fso.GetParentFolderName(sourceFolder)
ensureScript = fso.BuildPath(codeRoot, "scripts\ensure-multiagent-runtime.ps1")
If Not fso.FileExists(ensureScript) Then WScript.Quit 66

command = "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden " & _
  "-ExecutionPolicy Bypass -File """ & ensureScript & """ -MaintenanceId " & maintenanceId
rc = shell.Run(command, 0, True)
WScript.Quit rc

Function IsValidMaintenanceId(value)
  Dim regex
  Set regex = New RegExp
  regex.Pattern = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
  regex.IgnoreCase = True
  regex.Global = False
  IsValidMaintenanceId = regex.Test(value)
End Function
