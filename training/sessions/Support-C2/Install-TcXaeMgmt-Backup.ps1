<#
.SYNOPSIS
    Installs the copy of TcXaeMgmt included with the labs, for machines that can't reach the PowerShell Gallery.

.DESCRIPTION
    Copies the module into the current user's Windows PowerShell module folder. Needs no admin rights
    and no internet. Files from a downloaded zip are unblocked so Windows will load them.
    If that version is already installed, nothing is changed.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\Install-TcXaeMgmt-Backup.ps1
#>
[CmdletBinding()]
param([string]$DocumentsPath = [Environment]::GetFolderPath('MyDocuments'))

$ErrorActionPreference = 'Stop'

$sourceRoot = Join-Path $PSScriptRoot 'Backup-TcXaeMgmt\TcXaeMgmt'
$versionDir = Get-ChildItem -LiteralPath $sourceRoot -Directory | Select-Object -First 1
if (-not $versionDir) { throw "No bundled module found in $sourceRoot" }

$target = Join-Path $DocumentsPath "WindowsPowerShell\Modules\TcXaeMgmt\$($versionDir.Name)"
if (Test-Path -LiteralPath (Join-Path $target 'TcXaeMgmt.psd1')) {
    "TcXaeMgmt $($versionDir.Name) is already installed in $target"
    return
}

New-Item -ItemType Directory -Force -Path $target | Out-Null
Copy-Item -Path (Join-Path $versionDir.FullName '*') -Destination $target -Recurse -Force
Get-ChildItem -LiteralPath $target -Recurse -File | Unblock-File

"Installed TcXaeMgmt $($versionDir.Name) to $target"
