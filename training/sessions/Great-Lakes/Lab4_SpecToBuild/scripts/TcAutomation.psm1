<#
    TwinCAT Automation Interface helpers for the running TcXaeShell instance.
    Works in Windows PowerShell 5.1 and PowerShell 7 (attaches through the COM Running Object Table,
    because Marshal.GetActiveObject does not exist in .NET 5+).

    Import-Module ./scripts/TcAutomation.psm1

    Lab 4 (tank filling) copy: only the functions this project needs (docs/PLAN.md D14).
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

function Add-TcPlcMember {
    <#
    .SYNOPSIS  Adds a method or property (with accessors) to a PLC function block or interface.
               sysman-mcp can't create interface members or properties; this fills the gap through the Automation Interface.
               Write the code afterwards with sysman plc_write_code (tid of the parent, child_name = member;
               for accessors use the property tid and accessor 'get'/'set').
    .EXAMPLE   Add-TcPlcMember -Parent 'TIPC^TankPlc^TankPlc Project^Interfaces^I_Valve' -Name Execute -Kind Method
    .EXAMPLE   Add-TcPlcMember -Parent '...^Interfaces^I_Valve' -Name Command -Kind Property -Type LREAL -Accessors GetSet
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
    .EXAMPLE   Enter-TcPlcOnline -Open GVL_Tank, MAIN
    #>
    [CmdletBinding()]
    param([string[]]$Open = @('GVL_Tank', 'MAIN'), $Dte = (Get-TcDte))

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
Export-ModuleMember -Function Get-TcDte, Get-TcSysManager, Save-TcSolution, Add-TcPlcMember, Enter-TcPlcOnline, Exit-TcPlcOnline
