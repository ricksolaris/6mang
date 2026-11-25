Option Explicit
Dim shell, fso, appDir, nodePath, probe, exitCode
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "apps\marketing-studio")
On Error Resume Next
Set probe = shell.Exec("where.exe node.exe")
nodePath = Trim(Split(probe.StdOut.ReadAll, vbCrLf)(0))
On Error GoTo 0
If Len(nodePath) = 0 Then
  MsgBox "Node.js 22.13+ is required. Please install from https://nodejs.org/", 48, "6mang Brand Studio"
  WScript.Quit 1
End If
shell.CurrentDirectory = appDir
exitCode = shell.Run("""" & nodePath & """ """ & fso.BuildPath(appDir, "server.js") & """", 0, True)
If exitCode <> 0 Then
  MsgBox "Could not start Brand Studio. Run apps\marketing-studio\start.cmd to see details.", 48, "6mang Brand Studio"
End If
