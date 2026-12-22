# Elevator Group Control (TwinCAT 3, Lab 4)

A PLC that controls 4 simulated elevators, plus a Node.js ADS service and a single HTML page.
What to build: `docs/SPEC.md` (approved). How and in which order: `docs/PLAN.md`. The ADS interface: `docs/ADS-API.md` (from Phase 1).
Work one phase at a time. Stop at each checkpoint and wait to be asked for the next phase.

**This file overrides the workspace `CLAUDE.md`** (`Signal Gen Demo Dev\CLAUDE.md`, written for the Signal Generator) wherever they differ. Its tool order, PLC conventions and boundaries still apply; the details below replace its Signal Generator specifics (solution, 250 µs task, TwinCAT HMI).

## Environment
- TwinCAT 3.1.4026, local runtime in a VM. 4 cores, cores 2–3 isolated, runtime on core 2, base time 1 ms. No I/O hardware; all hardware is simulated in the PLC.
- TcXaeShell has `Lab4_SpecToBuild.sln` open: TwinCAT project `Lab4_SpecToBuild`, PLC project **`ElevatorPlc`** (created in Phase 1). **PlcTask: 10 ms on core 2.**
- Work through the open IDE, not by editing project files on disk.
- Node v22 in `app/` (`ads-client`, `ws`). Shell is PowerShell. Git is local only; this folder is its own repo.
- No TwinCAT HMI in this project. Don't use the hmi tools or `Build-HmiPages.ps1`.

## Tools and when to use them
Order of preference for every change to the TwinCAT project: **sysman-mcp** → Automation Interface (`..\..\..\..\scripts\TcAutomation.psm1`) → editing files directly (say which file and why; save in the IDE first).

| Need | Use |
|---|---|
| PLC code, POUs, build, error list, activate, PLC start/stop | `sysman-mcp` |
| Task core and cycle time | `sysman-mcp` `write_treeitem` with `ItemSettings` (PLAN 1.1) |
| Interface methods and properties | `Add-TcPlcMember`, then `plc_write_code` |
| Save the solution, IDE login/logout | `TcAutomation.psm1`: `Save-TcSolution`, `Enter-TcPlcOnline`, `Exit-TcPlcOnline` |
| Scenario tests and verification | Node scripts in `app/tests` (`node tests/run.js T-n`, `npm test`) |
| Quick reads of live values | `ads-mcp` (open a new session after each activation; it can't write enums) or Node |
| Fallback for live reads/writes | TcXaeMgmt module, from a temp script run with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>.tmp.ps1` |
| Beckhoff APIs, attributes, system variables | `infosys-search`: check here before guessing |
| ads-client / ws API | their README in `app/node_modules`: check, don't guess |

- **Always pass the lab path to `Get-TcDte`.** The Signal Generator solution sits under the same parent folder, so the default can pick the wrong IDE:
  `Import-Module '<workspace>\scripts\TcAutomation.psm1'; Save-TcSolution -Dte (Get-TcDte -Path '<this folder>')`
- `plc_write_code` changes code in memory only. Run `Save-TcSolution` before every commit and check that `git status` shows the changed PLC files.
- Before every activation: log the IDE out (`Exit-TcPlcOnline`) if it's logged in, and check `<CycleTime>10000</CycleTime>` in `ElevatorPlc/PlcTask.TcTTO`. A stale value fails activation even though `plc_build` succeeds. If the MCP route can't fix it, editing that file by hand is approved.
- Look up tree item paths with `find_treeitems` / `plc_structure`; don't guess them.

## PLC conventions
- Structured Text, Beckhoff naming: `FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_`; variable prefixes `b n f s st e a itf fb p ref t`.
- GVLs and enums get `{attribute 'qualified_only'}`; enums also get `{attribute 'strict'}` and explicit, stable values (add new values at the end).
- `LREAL` for physics. No magic numbers: constants in `GVL_Const`, tunables in `GVL_Param` (persistent).
- No `__NEW` or dynamic memory. Static instances in `MAIN`, connected through interface references; check every reference `<> 0` before calling it.
- Small interfaces (SOLID, SPEC §13). The dispatcher sees cars only through `I_CarStatus` / `I_CarCommand`.
- Floor 13 logic lives only in `FB_FloorTimingMap` and the evil-arrival event. The door FB has no floor-specific logic.
- All loops run to `GVL_Const.NUM_CARS` / `nFloorsActive`; no code assumes 4 cars.
- One short comment on each interface member and public method; no comments that only restate the code.
- Node touches only `GVL_Api` and `GVL_Param.stParam`. Keep `docs/ADS-API.md` in step with every change to them.

## Node and page conventions
- CommonJS, no framework, no build step, no extra runtime dependencies beyond `ads-client` and `ws`.
- Service listens on `127.0.0.1` only (default port 8080).
- All PLC commands go through the single serialized queue in `app/lib/plc.js` (sequence number + ack). Never write `stCmd` any other way.
- Sounds are generated with the Web Audio API; no copyrighted audio.

## Verification
- Every scenario prints a table `check | measured | expected | PASS/FAIL` and exits non-zero on failure. Report measured numbers, not assumptions.
- Read trip and door measurements from the PLC trip recorder (`stState.aCar[n].stLastTrip`), not from ADS sampling.
- Each test leaves the system clean: calls cleared, changed parameters restored, cars idle.

## Definition of done (every phase)
1. `plc_build`: 0 errors, no warnings in project code.
2. The phase's verification passes on the running target, with measured values.
3. `Save-TcSolution` (with `-Path`), then commit `Phase N: <summary>` and tag `phase-N`.
4. Short summary of what was built and verified, any deviations, ideas for later. Then stop.

## Boundaries
- **Activation, PLC start/stop/reset and every ADS write need the presenter's OK.** Running a scenario script counts as an ADS write. Ask once per phase, list the scripts and what they write, and say why.
- Never change ADS routes and never restart the target. If Node can't connect to the local router, stop and ask.
- Never use `ClearHMI`, `GenerateServerExtension` or `RunPythonCode`.
- If something fails twice the same way, stop and explain rather than trying variations.
- Keep to the current phase. Note ideas for later in the summary instead of building them.
- This is a training simulation with no safety functions (SPEC §1). Don't add or claim any.
