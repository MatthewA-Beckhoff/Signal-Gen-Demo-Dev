# Traffic Light Controller (TwinCAT 3 training demo, Lab 4)

A semi-actuated 8-phase traffic signal controller with a software conflict monitor, simulator, self-test and TwinCAT HMI. There's no I/O hardware.
What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md`. Work one phase at a time and stop at each checkpoint, unless the user asks for several phases in one go.

This file takes precedence over the parent Signal Generator `CLAUDE.md`, which also loads. Its general rules still apply: tool order, conventions, boundaries. Its Signal-Generator-specific details don't apply here:
- 250 µs task
- `SignalGenPlc` paths
- `E_Waveform` factory
- `setup/hmi-symbols.json` of the Signal Generator
- its HMI pages and scripts

## Environment
- TwinCAT 3.1.4026, local runtime in a VM, isolated real-time core 2 (affinity mask `4`). **PlcTask 10 ms.** Outputs are simulated.
- TcXaeShell is open with `Lab4_SpecToBuild.sln`. It contains TwinCAT project `Lab4_SpecToBuild` and PLC project `TrafficPlc`; from Phase 9 it also contains HMI project `TrafficHMI`. Work through the open IDE, not by editing project files on disk.
- Activating this project replaces whatever configuration runs on the local target.
- Shell is PowerShell. Git is local only; this folder is its own repository.

## Tools and when to use them
Order of preference for every change to the TwinCAT or HMI project: **MCP servers** → **Automation Interface** (`scripts/TcAutomation.psm1`) → **editing project files** (say which file and why, and save in the IDE first).

| Need | Use |
|---|---|
| PLC code, POUs, build, error list, activate, PLC start/stop/reset | `sysman-mcp` |
| Read/write PLC variables, files on the target | `ads-mcp` |
| Beckhoff documentation | `infosys-search`. Check it before guessing an API. |
| Real-time core, base time, task cycle time | `sysman-mcp` `write_treeitem` via `ItemSettings` (PLAN 1.1) |
| Saving the solution, interface members, properties, IDE login | `scripts/TcAutomation.psm1` |
| Timing and sequence measurements | `GVL_Test.aTrace` read over ADS, decoded by `scripts/Measure-Trace.ps1` |
| HMI symbol mapping, reads/writes, page inspection (from Phase 9) | `hmi-designer` (`hmi-server` for server config) |
| HMI pages with bound inputs (from Phase 9) | `scripts/Build-TrafficHmiPages.ps1` (generator), then `scripts/Test-TrafficHmiPages.ps1` (audit) |
| HMI MCP ports changed | `scripts/Update-HmiMcpConfig.ps1`, then restart Claude Code |

- `plc_write_code` changes code in memory only. Run `Save-TcSolution` before every commit.
- sysman-mcp can't create interface members or properties. Use `Add-TcPlcMember`, then `plc_write_code`.
- Before every activation:
  - log out with `Exit-TcPlcOnline` if the IDE is logged in
  - check that `<CycleTime>` in `TrafficPlc/PlcTask.TcTTO` is `10000` (µs); a stale value fails activation while `plc_build` still succeeds, and a hand edit of that file is approved
- Look up tree item paths with `find_treeitems`/`plc_structure`; don't guess them.
- ads-mcp can't write enums. Everything written from outside is BOOL or numeric. After an activation, open a new ADS session.
- Bound HMI pages are generated, never drawn with hmi-designer `CreateControls`, because it can't set a binding mode. Never hand-edit the generated `.content` files.

## PLC conventions
- Structured Text, Beckhoff naming: `FB_`, `F_`, `I_`, `ST_`, `E_`, `GVL_` for types; variable prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums get `{attribute 'qualified_only'}`; enums also get `{attribute 'strict'}`.
- `LREAL` for time math. No magic numbers: put them in `GVL_Param` or named constants.
- No `__NEW` or dynamic memory. Use static instances; interface references are checked `<> 0` before every call.
- One short comment on each interface member and public method; no comments that only restate the code.
- `FB_TrafficController.M_SelectStage` is the only place that turns calls into a stage. Stage displays come from `GVL_Param.aSTAGE_GREEN` plus the FYA and walk rules.
- The conflict monitor never references the controller or its stage data. Its permissive table is written independently.
- Every interval latches its duration at its start and counts simulated time from `FB_SimClock`.

## Definition of done (every phase)
1. `plc_build` reports 0 errors and no warnings in project code.
2. Behaviour is verified on the running target with measured numbers (trace + `Measure-Trace.ps1`, or ADS reads), as the phase in `docs/PLAN.md` describes.
3. `Save-TcSolution`, then commit `Phase N: <summary>` and tag `phase-N`.
4. Short summary of what was built and measured.

## Boundaries
- Activation, PLC start/stop/reset and ADS writes need the user's approval. Ask, and say why, unless the user has approved them for the current run.
- Never use `ClearHMI`, `GenerateServerExtension` or `RunPythonCode`, never change routes, and never restart the target.
- If something fails twice the same way, stop and explain rather than trying variations.
- Keep to the plan. Note ideas for later in the summary instead of building them.
