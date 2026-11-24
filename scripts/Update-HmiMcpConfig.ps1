<#
.SYNOPSIS
    Finds the TwinCAT HMI MCP server endpoints for an HMI project in this repo and writes .mcp.json.

.DESCRIPTION
    The HMI MCP server (NuGet Beckhoff.TwinCAT.HMI.McpServer) runs inside the HMI engineering server
    and listens on WebSocket ports that can change per project and per start. This script:
      1. finds python processes running the McpServer package from a path inside this repo,
      2. probes each of their listening ports with an MCP 'initialize' + 'tools/list',
      3. classifies the endpoint as hmi-designer (has CreateControls) or hmi-server (has GetServerConfigProperty),
      4. writes both entries to .mcp.json at the repo root.
    Restart Claude Code (claude -c) afterwards so it loads the servers.

.EXAMPLE
    ./scripts/Update-HmiMcpConfig.ps1
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'

function Invoke-McpProbe {
    param([int]$Port)
    $ws = [System.Net.WebSockets.ClientWebSocket]::new()
    $ws.Options.AddSubProtocol('mcp')
    $ct = [Threading.CancellationToken]::None
    try {
        if (-not $ws.ConnectAsync([Uri]"ws://127.0.0.1:$Port", $ct).Wait(3000)) { return $null }

        $send = {
            param($obj)
            $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Depth 10 -Compress))
            $ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, $ct).Wait()
        }
        $receive = {
            $buf = New-Object byte[] 65536
            $ms = [IO.MemoryStream]::new()
            do {
                $t = $ws.ReceiveAsync([ArraySegment[byte]]::new($buf), $ct)
                if (-not $t.Wait(10000)) { return $null }
                $ms.Write($buf, 0, $t.Result.Count)
            } while (-not $t.Result.EndOfMessage)
            [Text.Encoding]::UTF8.GetString($ms.ToArray())
        }

        & $send @{ jsonrpc = '2.0'; id = 1; method = 'initialize'; params = @{
                protocolVersion = '2025-06-18'; capabilities = @{}; clientInfo = @{ name = 'hmi-mcp-discovery'; version = '1.0' } } }
        do { $r = & $receive } while ($r -and $r -notmatch '"id":\s*1\b')
        & $send @{ jsonrpc = '2.0'; method = 'notifications/initialized' }
        & $send @{ jsonrpc = '2.0'; id = 2; method = 'tools/list'; params = @{} }
        do { $r = & $receive } while ($r -and $r -notmatch '"id":\s*2\b')
        if (-not $r) { return $null }
        return @(($r | ConvertFrom-Json).result.tools.name)
    }
    catch { return $null }
    finally { $ws.Dispose() }
}

$repo = (Resolve-Path $RepoRoot).Path
$mcpProcs = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
    Where-Object { $_.CommandLine -match 'Beckhoff\.TwinCAT\.HMI\.McpServer' }

if (-not $mcpProcs) { throw 'No HMI MCP server process found. Open the HMI project in TcXaeShell and wait for the HMI engineering server to start.' }

$found = @{}
foreach ($proc in $mcpProcs) {
    # Windows only quotes the path when it contains a space.
    $mainMatch = [regex]::Match($proc.CommandLine, '"([^"]*main\.py)"|(\S+main\.py)')
    $mainPy = if ($mainMatch.Groups[1].Success) { $mainMatch.Groups[1].Value } else { $mainMatch.Groups[2].Value }
    $fullPath = if ($mainPy) { [IO.Path]::GetFullPath($mainPy) } else { '' }
    if (-not $fullPath.StartsWith($repo, [StringComparison]::OrdinalIgnoreCase)) {
        Write-Verbose "Skipping PID $($proc.ProcessId): not in this repo ($fullPath)"
        continue
    }
    $ports = Get-NetTCPConnection -State Listen -OwningProcess $proc.ProcessId -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty LocalPort -Unique
    foreach ($port in $ports) {
        $tools = Invoke-McpProbe -Port $port
        if (-not $tools) { continue }
        # The package also exposes an internal extension-generator endpoint (StorePythonCode, ...); skip it.
        $kind = if ($tools -contains 'CreateControls') { 'hmi-designer' }
                elseif ($tools -contains 'GetServerConfigProperty') { 'hmi-server' }
                else { Write-Verbose "Skipping port ${port}: not a designer/server endpoint"; continue }
        $found[$kind] = $port
        Write-Host ("{0,-13} ws://127.0.0.1:{1}  ({2} tools, PID {3})" -f $kind, $port, $tools.Count, $proc.ProcessId)
    }
}

if ($found.Count -eq 0) { throw 'HMI MCP process found, but no port answered as an MCP server.' }

$mcpPath = Join-Path $repo '.mcp.json'
$config = if (Test-Path $mcpPath) { Get-Content -Raw $mcpPath | ConvertFrom-Json -AsHashtable } else { @{} }
if (-not $config.ContainsKey('mcpServers')) { $config['mcpServers'] = @{} }
foreach ($kind in $found.Keys) {
    $config['mcpServers'][$kind] = [ordered]@{ type = 'ws'; url = "ws://127.0.0.1:$($found[$kind])" }
}

if ($WhatIf) { $config | ConvertTo-Json -Depth 5; return }
$config | ConvertTo-Json -Depth 5 | Set-Content -Path $mcpPath -Encoding utf8
Write-Host "Updated $mcpPath. Restart Claude Code (claude -c) to load the HMI MCP servers."
