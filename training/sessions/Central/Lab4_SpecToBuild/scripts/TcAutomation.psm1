<#
    TwinCAT Automation Interface helpers for the running TcXaeShell instance.
    Works in Windows PowerShell 5.1 and PowerShell 7 (attaches through the COM Running Object Table,
    because Marshal.GetActiveObject does not exist in .NET 5+).

    Import-Module ./scripts/TcAutomation.psm1
#>

if (-not ('TcAi.Rot' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace TcAi {
    public static class Rot {
        [DllImport("ole32.dll")] static extern int GetRunningObjectTable(int reserved, out IRunningObjectTable prot);
        [DllImport("ole32.dll")] static extern int CreateBindCtx(int reserved, out IBindCtx ppbc);

        public static Dictionary<string, object> GetObjects(string prefix) {
            var result = new Dictionary<string, object>();
            IRunningObjectTable rot; IEnumMoniker monikers; IBindCtx ctx;
            GetRunningObjectTable(0, out rot);
            CreateBindCtx(0, out ctx);
            rot.EnumRunning(out monikers);
            var one = new IMoniker[1];
            while (monikers.Next(1, one, IntPtr.Zero) == 0) {
                string name;
                one[0].GetDisplayName(ctx, null, out name);
                if (name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) {
                    object obj; rot.GetObject(one[0], out obj);
                    result[name] = obj;
                }
            }
            return result;
        }
    }
}
'@
}

function Get-TcDte {
    <#
    .SYNOPSIS  Returns the DTE of the running TcXaeShell, preferring the instance whose solution is in -Path.
    #>
    [CmdletBinding()]
    param([string]$Path = (Split-Path -Parent $PSScriptRoot))

    $instances = [TcAi.Rot]::GetObjects('!TcXaeShell.DTE')
    if ($instances.Count -eq 0) { throw 'No running TcXaeShell instance found.' }

    $root = [IO.Path]::GetFullPath($Path)
    foreach ($dte in $instances.Values) {
        $sln = $dte.Solution.FullName
        if ($sln -and [IO.Path]::GetFullPath($sln).StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return $dte }
    }
    if ($instances.Count -eq 1) { return @($instances.Values)[0] }
    throw "Several TcXaeShell instances are running and none has a solution under $root."
}

function Get-TcSysManager {
    <#
    .SYNOPSIS  Returns the ITcSysManager of the TwinCAT (.tsproj) project in the open solution.
    #>
    [CmdletBinding()]
    param($Dte = (Get-TcDte))

    foreach ($project in $Dte.Solution.Projects) {
        if ($project.FullName -like '*.tsproj') { return $project.Object }
    }
    throw 'The open solution has no TwinCAT (.tsproj) project.'
}

function Save-TcSolution {
    <#
    .SYNOPSIS  Saves every open document and project so that MCP edits made in memory reach the disk (and git).
    #>
    [CmdletBinding()]
    param($Dte = (Get-TcDte))

    $Dte.ExecuteCommand('File.SaveAll')
    Write-Host "Saved: $($Dte.Solution.FullName)"
}

function Get-TcTaskConfig {
    <#
    .SYNOPSIS  Returns the XML configuration of a real-time task (e.g. PlcTask).
    #>
    [CmdletBinding()]
    param([string]$TaskName = 'PlcTask', $SysManager = (Get-TcSysManager))

    [xml]$SysManager.LookupTreeItem("TIRT^$TaskName").ProduceXml($false)
}

function Set-TcTaskCycleTime {
    <#
    .SYNOPSIS  Sets a task's cycle time in microseconds. Must be a multiple of the real-time base time.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][int]$CycleTimeUs,
        [string]$TaskName = 'PlcTask',
        $SysManager = (Get-TcSysManager)
    )

    $task = $SysManager.LookupTreeItem("TIRT^$TaskName")
    # CycleTime is stored in 100 ns units.
    $xml = "<TreeItem><TaskDef><CycleTime>$($CycleTimeUs * 10)</CycleTime></TaskDef></TreeItem>"
    if ($PSCmdlet.ShouldProcess($TaskName, "Set cycle time to $CycleTimeUs us")) {
        $task.ConsumeXml($xml)
        $actual = [int]([xml]$task.ProduceXml($false)).TreeItem.TaskDef.CycleTime / 10
        if ($actual -ne $CycleTimeUs) { throw "Cycle time readback is $actual us, expected $CycleTimeUs us (check the base time)." }
        Write-Host "$TaskName cycle time = $actual us"
    }
}

function Set-TcRealtime {
    <#
    .SYNOPSIS  Fallback only: puts a task on one real-time core through the Automation Interface.
               Prefer sysman-mcp write_treeitem (docs/PLAN.md 1.1): this path doesn't update the PLC task copy (.TcTTO).
    .EXAMPLE   Set-TcRealtime -Core 2 -BaseTimeUs 1000 -CycleTimeUs 1000
    #>
    [CmdletBinding(SupportsShouldProcess)]
    param(
        [Parameter(Mandatory)][int]$Core,
        [Parameter(Mandatory)][int]$BaseTimeUs,
        [Parameter(Mandatory)][int]$CycleTimeUs,
        [string]$TaskName = 'PlcTask',
        $SysManager = (Get-TcSysManager)
    )

    if ($CycleTimeUs % $BaseTimeUs) { throw "Cycle time ($CycleTimeUs us) must be a multiple of the base time ($BaseTimeUs us)." }
    $rt = $SysManager.LookupTreeItem('TIRS')
    $info = ([xml]$rt.ProduceXml($false)).TreeItem.RTimeSetDef.TargetCPUInfo
    $first = [int]$info.AvailabeCPUs - [int]$info.NonWindowsCPUs
    if ($Core -lt $first -or $Core -ge [int]$info.AvailabeCPUs) {
        Write-Warning "Core $Core is not an isolated core (isolated: $first..$([int]$info.AvailabeCPUs - 1))."
    }

    $mask = '#x{0:x}' -f (1 -shl $Core)
    if (-not $PSCmdlet.ShouldProcess("core $Core / $TaskName", "base time $BaseTimeUs us, cycle $CycleTimeUs us")) { return }

    # Times are stored in 100 ns units.
    $rt.ConsumeXml("<TreeItem><RTimeSetDef><Affinity>$mask</Affinity><CPUs><CPU id=`"$Core`"><LoadLimit>80</LoadLimit><BaseTime>$($BaseTimeUs * 10)</BaseTime></CPU></CPUs></RTimeSetDef></TreeItem>")
    $task = $SysManager.LookupTreeItem("TIRT^$TaskName")
    $task.ConsumeXml("<TreeItem><TaskDef><CpuAffinity>$mask</CpuAffinity><CycleTime>$($CycleTimeUs * 10)</CycleTime></TaskDef></TreeItem>")

    # The PLC keeps its own copy of the task (<PLC>\<Task>.TcTTO, cycle time in us). ConsumeXml does NOT update it;
    # a stale copy makes activation fail with "build for platform 'TwinCAT RT (x64)' failed".
    # sysman write_treeitem on ItemSettings.cycletime does update it, so prefer that path (see docs/PLAN.md 1.1).
    Save-TcSolution | Out-Null
    $slnDir = Split-Path -Parent (Get-TcDte).Solution.FullName
    $plcCycle = @()
    foreach ($tto in Get-ChildItem $slnDir -Recurse -Filter '*.TcTTO') {
        $text = [IO.File]::ReadAllText($tto.FullName)
        if ($text -notmatch "<Task Name=`"$TaskName`"") { continue }
        $plcCycle += [int][regex]::Match($text, '<CycleTime>(\d+)</CycleTime>').Groups[1].Value
    }
    if ($plcCycle | Where-Object { $_ -ne $CycleTimeUs }) {
        Write-Warning "PLC task copy ($TaskName.TcTTO) still has $($plcCycle -join ', ') us. Set the cycle time with sysman write_treeitem (ItemSettings.cycletime) or fix the file before activating."
    }

    $rtBack = ([xml]$rt.ProduceXml($false)).TreeItem.RTimeSetDef
    $cpu = $rtBack.CPUs.CPU | Where-Object { $_.id -eq "$Core" }
    $taskBack = ([xml]$task.ProduceXml($false)).TreeItem.TaskDef
    [pscustomobject]@{
        RtAffinity   = $rtBack.Affinity
        Core         = $Core
        BaseTimeUs   = [int]$cpu.BaseTime / 10
        Task         = $TaskName
        TaskAffinity = $taskBack.CpuAffinity
        CycleTimeUs  = [int]$taskBack.CycleTime / 10
        PlcTaskUs    = $plcCycle -join ', '    # from <PLC>\<Task>.TcTTO; must equal CycleTimeUs
    }
}

function Add-TcPlcMember {
    <#
    .SYNOPSIS  Adds a method or property (with accessors) to a PLC function block or interface.
               sysman-mcp can't create interface members or properties; this fills the gap through the Automation Interface.
               Write the code afterwards with sysman plc_write_code (tid of the parent, child_name = member;
               for accessors use the property tid and accessor 'get'/'set').
    .EXAMPLE   Add-TcPlcMember -Parent 'TIPC^ElevatorPlc^ElevatorPlc Project^Interfaces^I_Door' -Name Open -Kind Method
    .EXAMPLE   Add-TcPlcMember -Parent '...^Interfaces^I_Hoist' -Name Position -Kind Property -Type LREAL
    .EXAMPLE   Add-TcPlcMember -Parent '...^Interfaces^I_Button' -Name Lamp -Kind Property -Type BOOL -Accessors GetSet
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Parent,        # full tree path (TIPC^...)
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][ValidateSet('Method', 'Property')][string]$Kind,
        [string]$Type = 'LREAL',                      # property type
        [ValidateSet('Get', 'Set', 'GetSet')][string]$Accessors = 'Get',
        $SysManager = (Get-TcSysManager)
    )

    $p = $SysManager.LookupTreeItem($Parent)
    $isItf = $p.ItemType -eq 618                      # TREEITEMTYPE_PLCITF
    # Tree item sub types: method 609 / interface method 610, property 611 / 612, get 613 / 654, set 614 / 655
    if ($Kind -eq 'Method') {
        $m = $p.CreateChild($Name, $(if ($isItf) { 610 } else { 609 }), '', $null)
    }
    else {
        if ($isItf) { $null = $p.CreateChild($Name, 612, '', [string[]]@($Type)) }
        else        { $null = $p.CreateChild($Name, 611, '', [string[]]@('1', $Type)) }   # 1 = Structured Text
        $m = $SysManager.LookupTreeItem("$Parent^$Name")   # CreateChild doesn't always return the new item
        if ($Accessors -in 'Get', 'GetSet') { $null = $m.CreateChild('Get', $(if ($isItf) { 654 } else { 613 }), '', $null) }
        if ($Accessors -in 'Set', 'GetSet') { $null = $m.CreateChild('Set', $(if ($isItf) { 655 } else { 614 }), '', $null) }
    }
    $m.PathName
}

function Add-TcPlcInterface {
    <#
    .SYNOPSIS  Creates a PLC interface (optionally extending one or more interfaces) in a PLC folder.
               sysman-mcp can't create interfaces. Add members afterwards with Add-TcPlcMember.
    .DESCRIPTION
      CreateChild with sub type 618 (TREEITEMTYPE_PLCITF). Infosys documents vInfo for 618 only as
      "[0, optional]: Extension type" with no sample, so the interface is created with a null vInfo and EXTENDS is
      written into the declaration header through ITcPlcDeclaration.DeclarationText (documented for interfaces).
    .EXAMPLE   Add-TcPlcInterface -Parent 'TIPC^ElevatorPlc^ElevatorPlc Project^Interfaces' -Name I_Door
    .EXAMPLE   Add-TcPlcInterface -Parent '...^Interfaces' -Name I_HallCalls -Extends I_HallCallStatus
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Parent,        # full tree path of the folder (TIPC^...)
        [Parameter(Mandatory)][string]$Name,
        [string[]]$Extends,                           # base interface(s); several are allowed for interfaces
        $SysManager = (Get-TcSysManager)
    )

    $folder = $SysManager.LookupTreeItem($Parent)
    $null = $folder.CreateChild($Name, 618, '', $null)
    $itf = $SysManager.LookupTreeItem("$Parent^$Name")   # CreateChild doesn't always return the new item
    if ($itf.ItemType -ne 618) { throw "$Parent^$Name is not an interface (item type $($itf.ItemType))." }

    if ($Extends) {
        $bases = ($Extends | ForEach-Object { $_.Trim() }) -join ', '
        $decl = [string]$itf.DeclarationText
        $header = [regex]"(?im)^(\s*INTERFACE\s+$([regex]::Escape($Name)))\b[^\r\n]*"
        if (-not $header.IsMatch($decl)) { throw "No 'INTERFACE $Name' header in the generated declaration:`n$decl" }
        $itf.DeclarationText = $header.Replace($decl, "`$1 EXTENDS $bases", 1)
        $back = [string]$SysManager.LookupTreeItem("$Parent^$Name").DeclarationText
        if ($back -notmatch "(?im)^\s*INTERFACE\s+$([regex]::Escape($Name))\s+EXTENDS\s+") {
            throw "EXTENDS did not stick. Declaration now:`n$back"
        }
    }
    $itf.PathName
}

function Get-TcRealtimeConfig {
    <#
    .SYNOPSIS  Returns the real-time settings XML (base time, cores, isolation) of the TwinCAT project.
    #>
    [CmdletBinding()]
    param($SysManager = (Get-TcSysManager))

    [xml]$SysManager.LookupTreeItem('TIRS').ProduceXml($false)
}

function Build-TcSolution {
    <#
    .SYNOPSIS  Builds the whole solution (PLC and HMI) in the open IDE and returns the error list entries.
    .DESCRIPTION
      The HMI project is not reachable by name through the Automation Interface, so the solution is built.
      This only compiles; it does not activate anything.
    #>
    [CmdletBinding()]
    param($Dte = (Get-TcDte))

    $Dte.Solution.SolutionBuild.Build($true)
    $failed = $Dte.Solution.SolutionBuild.LastBuildInfo
    $items = $Dte.ToolWindows.ErrorList.ErrorItems
    $list = for ($i = 1; $i -le $items.Count; $i++) {
        $e = $items.Item($i)
        [pscustomobject]@{ Level = $e.ErrorLevel; Project = $e.Project; File = (Split-Path $e.FileName -Leaf); Line = $e.Line; Text = $e.Description }
    }
    Write-Host "Build finished: $failed failed project(s), $(@($list).Count) error list item(s)."
    $list
}

function Invoke-TcIdeCommand {
    # Runs the first available IDE command whose name matches $Pattern; retries while the IDE is busy (RPC_E_CALL_REJECTED).
    param($Dte, [string]$Pattern)

    $cmd = foreach ($c in $Dte.Commands) { try { if ($c.Name -match $Pattern -and $c.IsAvailable) { $c; break } } catch {} }
    if (-not $cmd) { throw "No available IDE command matches '$Pattern'." }
    for ($try = 1; ; $try++) {
        try { $Dte.ExecuteCommand($cmd.Name); return $cmd.Name }
        catch [Runtime.InteropServices.COMException] { if ($_.Exception.HResult -ne -2147418111 -or $try -ge 5) { throw }; Start-Sleep -Seconds 2 }
    }
}

function Enter-TcPlcOnline {
    <#
    .SYNOPSIS  Logs the IDE in to the active PLC (the toolbar's Login button) and opens PLC objects, which then show live values.
    .DESCRIPTION
      sysman-mcp has no login. Log in right after an activation, when the running code matches the IDE; otherwise the IDE
      shows a download/online-change dialog that the presenter has to answer. Log out (Exit-TcPlcOnline) before the next activation.
    .EXAMPLE   Enter-TcPlcOnline -Open GVL_Sim, MAIN
    #>
    [CmdletBinding()]
    param([string[]]$Open = @('GVL_Sim', 'MAIN'), $Dte = (Get-TcDte))

    Write-Host "Ran $(Invoke-TcIdeCommand $Dte '^PLC\.Loginto')"
    $slnDir = Split-Path -Parent $Dte.Solution.FullName
    foreach ($name in $Open) {
        $file = Get-ChildItem $slnDir -Recurse -File -Filter "$name.Tc*" | Select-Object -First 1
        if (-not $file) { Write-Warning "No PLC object named $name."; continue }
        $null = $Dte.ItemOperations.OpenFile($file.FullName)
        Write-Host "Opened $name"
    }
}

function Exit-TcPlcOnline {
    <#
    .SYNOPSIS  Logs the IDE out of the active PLC. Do this before activating the configuration again.
    #>
    [CmdletBinding()]
    param($Dte = (Get-TcDte))

    Write-Host "Ran $(Invoke-TcIdeCommand $Dte '^PLC\.Logoutfrom')"
}
Export-ModuleMember -Function Enter-TcPlcOnline, Exit-TcPlcOnline, Build-TcSolution, Get-TcDte, Get-TcSysManager, Save-TcSolution, Get-TcTaskConfig, Set-TcTaskCycleTime, Set-TcRealtime, Add-TcPlcInterface, Add-TcPlcMember, Get-TcRealtimeConfig
