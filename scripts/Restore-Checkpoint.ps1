<#
.SYNOPSIS
    Restores the TwinCAT solution to a git checkpoint (e.g. checkpoint/phase-3) inside the running TcXaeShell.

.DESCRIPTION
    Fallback for the live demo when a phase overruns or fails:
      1. closes the open solution in TcXaeShell without saving,
      2. restores SignalGenerator/, SignalGeneratorHMI/, the HMI page generator and symbol list (Phase 6 edits both)
         (and docs/USER_GUIDE.md, scope/ if the tag has them)
         from the tag and removes untracked files in those folders (ignored files such as Packages/ stay),
      3. commits the restored state on the current branch,
      4. reopens the solution and waits for the HMI engineering server,
      5. optionally activates the configuration and starts TwinCAT in RUN (-Activate),
      6. refreshes .mcp.json and warns if the HMI MCP ports changed (then restart Claude Code with: claude -c).

.EXAMPLE
    ./scripts/Restore-Checkpoint.ps1 -Tag checkpoint/phase-3 -Activate
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Tag,
    [switch]$Activate,
    [switch]$NoCommit
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $PSScriptRoot 'TcAutomation.psm1') -Force

Push-Location $repo
try {
    git rev-parse --verify --quiet "$Tag^{commit}" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Tag '$Tag' not found. Available: $((git tag --list) -join ', ')" }

    $dte = Get-TcDte -Path $repo
    $sln = $dte.Solution.FullName
    if (-not $sln) { throw 'TcXaeShell has no solution open.' }
    $oldMcp = if (Test-Path .mcp.json) { Get-Content -Raw .mcp.json } else { '' }

    Write-Host "Closing $sln (not saving)..."
    $dte.Solution.Close($false)
    Start-Sleep -Seconds 3

    $paths = @('SignalGenerator', 'SignalGeneratorHMI', 'scripts/Build-HmiPages.ps1', 'setup/hmi-symbols.json')
    foreach ($optional in 'docs/USER_GUIDE.md', 'scope') {
        git cat-file -e "${Tag}:$optional" 2>$null
        if ($LASTEXITCODE -eq 0) { $paths += $optional }
    }
    Write-Host "Restoring from ${Tag}: $($paths -join ', ')"
    git restore --source=$Tag --staged --worktree -- @paths
    if ($LASTEXITCODE -ne 0) { throw 'git restore failed.' }
    git clean -fd -- SignalGenerator SignalGeneratorHMI | Out-Host

    if (-not $NoCommit) {
        git add -A -- @paths
        git diff --cached --quiet
        if ($LASTEXITCODE -ne 0) { git commit -q -m "Restore checkpoint $Tag"; Write-Host "Committed: Restore checkpoint $Tag" }
        else { Write-Host 'Working tree already matched the checkpoint.' }
    }

    Write-Host 'Reopening solution...'
    $dte.Solution.Open($sln)
    Start-Sleep -Seconds 5

    if ($Activate) {
        $sm = Get-TcSysManager -Dte $dte
        Write-Host 'Activating configuration and restarting TwinCAT in RUN...'
        $sm.ActivateConfiguration()
        $sm.StartRestartTwinCAT()
    }

    Write-Host 'Waiting for the HMI MCP server (up to 120 s)...'
    $deadline = (Get-Date).AddSeconds(120)
    do {
        Start-Sleep -Seconds 5
        $up = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
            Where-Object { $_.CommandLine -match 'Beckhoff\.TwinCAT\.HMI\.McpServer' -and $_.CommandLine -match [regex]::Escape($repo) }
    } until ($up -or (Get-Date) -gt $deadline)

    if ($up) {
        Start-Sleep -Seconds 5
        & (Join-Path $PSScriptRoot 'Update-HmiMcpConfig.ps1') | Out-Host
        $newMcp = Get-Content -Raw .mcp.json
        if ($newMcp -ne $oldMcp) { Write-Warning 'HMI MCP ports changed. Restart Claude Code with: claude -c' }
        else { Write-Host 'HMI MCP ports unchanged; no Claude Code restart needed.' }
    }
    else { Write-Warning 'HMI MCP server not detected yet. Open the HMI project, then run ./scripts/Update-HmiMcpConfig.ps1.' }

    Write-Host "Restored $Tag."
}
finally { Pop-Location }
