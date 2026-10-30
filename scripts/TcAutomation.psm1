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

function Get-TcRealtimeConfig {
    <#
    .SYNOPSIS  Returns the real-time settings XML (base time, cores, isolation) of the TwinCAT project.
    #>
    [CmdletBinding()]
    param($SysManager = (Get-TcSysManager))

    [xml]$SysManager.LookupTreeItem('TIRS').ProduceXml($false)
}

Export-ModuleMember -Function Get-TcDte, Get-TcSysManager, Save-TcSolution, Get-TcTaskConfig, Set-TcTaskCycleTime, Get-TcRealtimeConfig
