# Tank Filling Control System (TwinCAT 3)

Level control for N simulated tanks, with alarms and a custom HTML/JS web interface.
What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md`. Work one phase at a time and stop at each checkpoint.

This file overrides the Signal Generator `CLAUDE.md` in a parent folder: ignore its HMI pages, 250 µs task, scripts and signal-generator rules.

## Environment
- TwinCAT 3.1.4026, local runtime in a VM. No I/O hardware; the tanks are simulated in the PLC.
- TcXaeShell has `Lab4_SpecToBuild.sln` open. Work through the open IDE, not by editing TwinCAT project files on disk.
- PlcTask cycle 10 ms.
- Gateway: Node 22 + `ads-client` in `gateway/`, web files in `gateway/public/`. Binds 127.0.0.1 only.
- Shell is PowerShell. Git is local only.

## Tools
For TwinCAT changes, use in this order: MCP servers first, Automation Interface only if no MCP tool can do the job, and direct file edits as a last resort (say which file and why, and save in the IDE first).

| Need | Use |
|---|---|
| PLC project, POUs, build, error list, activate, PLC start/stop, task settings | `sysman-mcp` |
| Read/write PLC variables, sample signals for verification | `ads-mcp` |
| Beckhoff APIs (EventLogger, attributes, libraries) | `infosys-search`: check before guessing an API |

- Look up tree item paths with `find_treeitems`/`plc_structure`; don't guess them.
- `plc_write_code` changes code in memory only. Save the solution in the IDE before every commit, otherwise git sees nothing.
- ads-mcp can't write enum values. Write them through the gateway, or expose an INT command. Open a new ADS session after each activation, because the old one caches symbols.
- Before activation, check that the task cycle in the `.TcTTO` file matches 10 ms. A stale value fails activation even when the build succeeds.

## PLC conventions
- Structured Text, Beckhoff naming: `FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_`; variable prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums: `{attribute 'qualified_only'}`; enums also `{attribute 'strict'}`.
- OOP: components behind interfaces (`I_Tank`, `I_LevelSensor`, `I_Valve`, `I_Controller`, `I_TankProcess`, `I_Alarm`). Static instances wired by reference; no `__NEW` or dynamic memory. Check every interface reference `<> 0` before calling it.
- Tank count comes only from `GVL_Param.nTankCount`. Nothing else (PLC, gateway, UI) may hard-code it.
- `LREAL` for signal math. No magic numbers: defaults go in `GVL_Param` or named constants.
- The PLC validates every setting. Reject invalid values, keep the last valid one, and expose a reason.
- One short comment on each interface member and public method; no comments that only restate the code.

## Definition of done (every phase)
1. `plc_build`: 0 errors, no warnings in project code. Gateway starts without errors.
2. Behaviour verified on the running target over ADS where the phase calls for it. Report measured numbers, not assumptions.
3. Save the solution, then commit `Phase N: <summary>` and tag `phase-N`.
4. Give a short summary of what was built and verified, then stop.

## Boundaries
- Activation, PLC start/stop/reset and ADS writes need the user's approval. Ask, and say why.
- Never change ADS routes or restart the target.
- If something fails twice the same way, stop and explain rather than trying variations.
- Keep to the current phase. Note ideas for later in the summary instead of building them.

## Working in the project
Use tools in this order of preference for all development work:

1. **TwinCAT PLC and HMI MCP servers (always first).** Use them to create, edit, and build POUs, DUTs, GVLs, and HMI content, and to log in, read, and write variables.
2. **TwinCAT Automation Interface via PowerShell (second).** Use it only when the MCP servers can't do the task. Before running a script, say what the task is and why the MCP servers can't handle it.
3. **Editing project files by hand (last resort, with approval).** This covers .tsproj, .plcproj, .TcPOU, .TcDUT, .TcGVL, and HMI files. Use it only when options 1 and 2 can't do the task. Before you touch any file, stop and tell the developer:
   - which files will change, by full path;
   - what will change in each one (the specific section, element, or lines, and the before/after content);
   - why the MCP servers and the Automation Interface can't do it;
   - what the developer needs to do around the edit, such as closing the solution in XAE first and reloading it afterwards.

   Wait for explicit approval. Approval covers only the edit you described. After the edit, reload and build to confirm the project still opens and compiles.
