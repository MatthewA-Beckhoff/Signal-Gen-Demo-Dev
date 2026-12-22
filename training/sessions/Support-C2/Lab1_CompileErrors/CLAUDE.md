# MiniSignalGen (training project)

A small TwinCAT 3 PLC project: three signal channels (sine, square, triangle), simulated outputs, no I/O hardware. PLC only.

## Environment
- TwinCAT 3.1.4026, local runtime, PlcTask at 1 ms. The shell is PowerShell.
- TcXaeShell is open with `MiniSignalGen.sln`. Work through the open IDE rather than editing project files on disk.

## Tools
- `sysman-mcp`: read and write PLC code, build, error list, activate, PLC start/stop, real-time settings.
- `infosys-search`: Beckhoff documentation. Check it before guessing at a function, library or attribute.
- There is no ADS MCP server here. To read and write live PLC values, use the TcXaeMgmt module. Put the commands in a temporary `.tmp.ps1` file and run it with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>`, because the default script policy can block the module. If the module is missing, ask me to run `..\Install-TcXaeMgmt-Backup.ps1`.

```powershell
Import-Module TcXaeMgmt
$s = New-TcSession -NetId Local -Port 851
Read-TcValue -Session $s -Path 'GVL_Status.aOutput[1]'
Write-TcValue -Session $s -Path 'GVL_Config.aChannel[1].fAmplitude' -Value ([double]3) -Force -Quiet -Confirm:$false
Close-TcSession -Session $s
```

- To measure signals, use the capture tool. It records all three channels in the PLC, saves `capture.csv` and prints frequency, peaks, mean, high time and the largest step:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Invoke-Capture.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Invoke-Capture.ps1 -Divider 80
```

  It holds 2000 samples: 2 s at the default divider, 160 s at divider 80. Pick a window that fits what you are looking for.

## Code style
- Structured Text with Beckhoff naming: `FB_`, `ST_`, `E_`, `GVL_`; variable prefixes `b n f s st e a fb`.
- Keep it simple. Methods are fine. No interfaces or properties unless I ask for them.
- `LREAL` for signal math. No dynamic memory in the real-time task.

## Working rules
- Report measured numbers, not assumptions. A clean build does not prove the signal is right.
- If a fix involves a judgment call, such as units or intended behavior, stop and ask me.
- Activating, starting, stopping or resetting the PLC, and writing PLC values, need my OK. Ask first and say why.
- Code written through `sysman-mcp` may only be in the IDE's memory. Before a git commit, ask me to press Save All in TcXaeShell.
- Commit only when I ask.
