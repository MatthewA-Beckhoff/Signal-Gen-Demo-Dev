# Signal Generator (TwinCAT 3 demo)

8-channel signal generator, PLC + TwinCAT HMI, built live in front of an audience.
What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md`. Work one phase at a time and stop at each checkpoint.

## Environment
- TwinCAT 3.1.4026, local runtime in a VM, one isolated real-time core, PlcTask 250 µs. No I/O hardware; outputs are simulated.
- TcXaeShell is open with `SignalGenerator\SignalGenerator.sln` (TwinCAT project `SignalGenerator`, HMI project `SignalGeneratorHMI`). The audience is watching it, so work through the open IDE, not by editing project files on disk.
- Shell is PowerShell. Git is local only.

## Tools and when to use them
Order of preference, for every change to the TwinCAT or HMI project:
1. **MCP servers.** Always check them first. They act through the open IDE, so its in-memory state, dependent files and the audience's view stay consistent.
2. **Automation Interface** (`scripts/TcAutomation.psm1`), only when no MCP tool can do the job. It still goes through the IDE, but it can skip side effects the MCP path handles: a cycle time set with `ConsumeXml` left `PlcTask.TcTTO` stale and failed activation.
3. **Editing project files directly**, only when both fail. Say which file and why, and save in the IDE first so its in-memory state can't overwrite the edit.

| Need | Use |
|---|---|
| PLC code, POUs, build, error list, activate, PLC start/stop | `sysman-mcp` |
| Read/write PLC variables, sample signals for verification | `ads-mcp` |
| HMI symbol mapping, reading/writing HMI symbols, inspecting pages, static pages (Help) | `hmi-designer` (`hmi-server` for server config) |
| HMI pages with bound inputs (Overview, Channel, Self-test) | `scripts/Build-HmiPages.ps1` (generator), then `scripts/Test-HmiPages.ps1` (audit) |
| Beckhoff documentation (functions, libraries, attributes) | `infosys-search` — check here before guessing an API |
| Real-time core, base time, task cycle time | `sysman-mcp` `write_treeitem` via `ItemSettings` (see PLAN 1.1) |
| Saving the solution, interface members, properties, anything the MCP tools lack | `scripts/TcAutomation.psm1` (Automation Interface) |
| HMI MCP ports changed | `scripts/Update-HmiMcpConfig.ps1`, then restart Claude Code |

- `plc_write_code` changes code in memory only. Run `Save-TcSolution` before every commit, otherwise git sees nothing.
- sysman-mcp can't create interface members or properties; use `Add-TcPlcMember`, then write the code with `plc_write_code`.
- Logging the IDE in to the PLC: `Enter-TcPlcOnline` (sysman has no login). Before every activation, log out with `Exit-TcPlcOnline` if the IDE is logged in.
- Before every activation, check that `<CycleTime>` in `SignalGenerator/SignalGenPlc/PlcTask.TcTTO` (µs) matches the task (250). A stale value fails activation while `plc_build` still reports success. If the MCP route can't fix it, editing that file by hand is approved (preference 3).
- Look up tree item ids with `find_treeitems`/`plc_structure`; don't guess them.
- ads-mcp can't write enum values; write those through the HMI (`ReadWrite` on a mapped symbol). After an activation, open a new ADS session (the old one caches symbols).
- The bound HMI pages are generated, not drawn: hmi-designer `CreateControls` can't set a binding mode, so its inputs only display values and never write. This is a documented exception to the order of preference. To change those pages, edit `Build-HmiPages.ps1` and run it with `-CloseDocuments` (it saves and closes the open pages first). Then run `Test-HmiPages.ps1` and build the HMI project. Never hand-edit the generated `.content` files.
- Map new HMI symbols with hmi-designer `ExecuteApiRequest` (`AddSymbol`; array indexes in `MAPPING` are zero-based) and add them to `setup/hmi-symbols.json`.

## PLC conventions
- Structured Text, Beckhoff naming: `FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_` for types; variable prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums get `{attribute 'qualified_only'}`; enums also get `{attribute 'strict'}`.
- Use `LREAL` for signal math. No magic numbers: put them in `GVL_Param` or named constants.
- No `__NEW` or dynamic memory in the real-time task. Use static instances selected through interface references.
- Check every interface reference `<> 0` before calling it.
- One short comment on each interface member and public method; no comments that only restate the code.
- The only `CASE` over `E_Waveform` is the factory in `FB_SignalChannel.M_SelectWaveform`. Adding a waveform must not change other waveforms.

## Definition of done (every phase)
1. `plc_build` reports 0 errors and no warnings in project code.
2. Behaviour is verified on the running target over ADS where the phase calls for it. Report measured numbers, not assumptions.
3. `Save-TcSolution`, then commit `Phase N: <summary>` and tag `phase-N`.
4. Give a short summary of what was built and verified, then stop.

## Boundaries
- Activation, PLC start/stop/reset and ADS writes need the presenter's approval. Ask, and say why.
- Never use `ClearHMI`, `GenerateServerExtension` or `RunPythonCode`, never change routes, and never restart the target.
- If something fails twice the same way, stop and explain rather than trying variations. The presenter may switch to a checkpoint (`checkpoint/phase-N`).
- Keep to the current phase. Note ideas for later in the summary instead of building them.
