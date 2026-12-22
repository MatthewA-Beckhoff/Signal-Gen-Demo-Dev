# Tank Management (TwinCAT 3 lab project)

4 independent simulated tanks: a TwinCAT 3 PLC application plus a local browser UI (Node.js bridge using `ads-client`).
What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md`. Work one phase at a time and stop at each checkpoint.

**This file is the only CLAUDE.md for this project.** Claude Code also loads `CLAUDE.md` files from parent folders. The one in `Signal Gen Demo Dev\` belongs to a different project (Signal Generator, TwinCAT HMI, 250 µs task, its own scripts). Ignore it completely. If the two disagree, this file wins.

## Environment
- TwinCAT 3.1.4026, local runtime, no I/O hardware; all process I/O is simulated in the PLC.
- TcXaeShell has `Lab4_SpecToBuild.sln` open (TwinCAT project `Lab4_SpecToBuild`). Work through the open IDE so that its in-memory state stays consistent.
- PLC project `TankPlc`, task `PlcTask` at **1 ms**, on the real-time core the presenter approved (PLAN phase 1).
- Shells: PowerShell (primary) and Git Bash. Git is local only.

## Tools: order of preference
For every change to the TwinCAT project and every interaction with the runtime:

1. **MCP servers first, always.**
   - `sysman-mcp`: project tree, PLC project/POUs/DUTs/GVLs, writing code, build, error list, real-time settings, task cycle time, activation, PLC start/stop.
   - `infosys-search`: Beckhoff documentation. Look up functions, libraries and attributes here before guessing an API.
   - `ads-mcp` (if connected): reading and writing live PLC variables.
2. **Automation Interface, only if no MCP tool can do the job.** Attach to the running IDE from Windows PowerShell 5.1 (`[Runtime.InteropServices.Marshal]::GetActiveObject('TcXaeShell.DTE.17.0')`) and use `ITcSysManager` from there. For live values without `ads-mcp`, use the `TcXaeMgmt` module. Put these in a temporary script named `*.tmp.ps1` (git ignores them) and run it with
   `powershell -NoProfile -ExecutionPolicy Bypass -File <script>.tmp.ps1`, because the default execution policy can block the module. Delete the script when you are done.
3. **If that fails too, stop and ask the presenter for the next step.** Say what you tried, what failed, and the options. Don't edit TwinCAT project files on disk (`.tsproj`, `.plcproj`, `.TcPOU`, `.TcTTO`, …) without explicit approval.

Notes:
- Look up tree item paths and ids with the MCP tools; don't guess them.
- Code written through the MCP may exist only in IDE memory. Save all in the IDE (MCP if possible, otherwise Automation Interface `ExecuteCommand('File.SaveAll')`, otherwise ask the presenter to press Save All) before every commit, otherwise git sees nothing.
- Before every activation, check that the task cycle time is still 1 ms and that the IDE isn't logged in to the PLC.
- After an activation or PLC restart, open a new ADS connection, because cached symbol info goes stale.
- The web UI (`ui/`) is ordinary Node.js and HTML/JS. Edit those files directly and run them with `node`/`npm`. Start the bridge as a background process and stop only that process, by its id.

## Boundaries (need the presenter's OK, every time)
Ask, and say why, before any of the following:
- Activating the configuration, and PLC start, stop or reset.
- Writing PLC values (ADS writes from any tool, including tests and the bridge against the live PLC).
- Changing real-time core, base time or core isolation settings.

Also:
- Never restart the target or change ADS routes.
- If something fails twice the same way, stop and explain instead of trying variations.
- Keep to the current phase. Put ideas for later in the phase summary instead of building them.

## PLC conventions
- Structured Text, Beckhoff naming: `FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_` for types; variable prefixes `b n f s st e a itf fb p ref t`.
- GVLs and enums get `{attribute 'qualified_only'}`; enums also get `{attribute 'strict'}`.
- `LREAL` for levels, rates and limits. No magic numbers: defaults and constants go in `GVL_Param`.
- No `__NEW` or dynamic memory. Static instances are connected through interface references.
- Check every interface reference `<> 0` before calling it.
- One short comment on each interface member and public method; no comments that only restate the code.
- PLC folders: `DUTs`, `GVLs`, `Interfaces`, `POUs/Tank`, `POUs/Alarms`, `POUs/Simulation`.

## Web UI conventions
- `ui/bridge/` Node.js bridge (`ads-client`, `ws`), `ui/public/` static front end with plain HTML/CSS/JS and no build step.
- Listen on `127.0.0.1` only. Config comes from `ui/config.json` or environment variables; defaults are AMS Net ID `127.0.0.1.1.1`, ADS port 851, HTTP port 3100 (3000 is taken by the TwinCAT HMI server, TcHmiSrv).
- The browser never talks ADS. Only the bridge does.

## How to verify work
- Build: the error list from `sysman-mcp` shows 0 errors and no warnings in project code.
- Behaviour: measured on the running PLC over ADS (sample values with timestamps; report numbers, not assumptions). Each phase in `docs/PLAN.md` lists its checks.
- UI: measure the update latency and exercise the commands through the bridge against the running PLC (needs the OK for writes).

## Definition of done (every phase)
1. Build is clean (0 errors, no project-code warnings).
2. The phase's checks pass on the running target, with the measured values reported.
3. Save all in the IDE, then `git commit -m "Phase N: <summary>"` and `git tag phase-N`.
4. Give a short summary of what was built and verified, then stop and wait.
