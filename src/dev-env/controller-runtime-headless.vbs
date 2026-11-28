Option Explicit
' Windows Script Host runs as a GUI-subsystem process, avoiding the
' console-window creation that occurs for direct powershell.exe task actions.
Dim shell, fso, root, command, rc
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(WScript.ScriptFullName)
command = "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & root & "\controller-runtime-ensure.ps1" & """"
rc = shell.Run(command, 0, True)
WScript.Quit rc
