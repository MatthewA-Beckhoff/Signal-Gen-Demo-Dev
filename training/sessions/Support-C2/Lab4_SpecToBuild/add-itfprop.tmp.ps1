param([string]$Parent, [string]$Specs)  # "P:name:TYPE" itf property, "M:name:TYPE" itf method, "F:name:TYPE" FB property (Get only)
$dte = [Runtime.InteropServices.Marshal]::GetActiveObject('TcXaeShell.DTE.17.0')
$proj = $null
foreach ($p in $dte.Solution.Projects) { if ($p.FullName -like '*.tsproj') { $proj = $p } }
$sm = $proj.Object
$par = $sm.LookupTreeItem($Parent)
foreach ($s in $Specs.Split(';')) {
  $k, $n, $t = $s.Split(':')
  if ($k -eq 'M') { [void]$par.CreateChild($n, 610, '', @($t)); "created itf method $n : $t"; continue }
  if ($k -eq 'P') { $sub = 612; $getSub = 654; $info = @($t); $getInfo = $null }
  else            { $sub = 611; $getSub = 613; $info = @(1, $t); $getInfo = @(1) }
  $prop = $par.CreateChild($n, $sub, '', $info)
  $names = @(); foreach ($c in $prop) { $names += $c.Name }
  if ($names -notcontains 'Get') { [void]$prop.CreateChild('Get', $getSub, '', $getInfo) }
  if ($names -contains 'Set') { $prop.DeleteChild('Set') }
  "created property $n : $t"
}
