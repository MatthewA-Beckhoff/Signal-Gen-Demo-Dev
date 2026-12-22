$dte = [Runtime.InteropServices.Marshal]::GetActiveObject('TcXaeShell.DTE.17.0')
$dte.ExecuteCommand('File.SaveAll')
'saved'
