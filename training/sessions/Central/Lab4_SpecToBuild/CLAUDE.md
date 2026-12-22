# Lab 4: Elevator Group Control (TwinCAT 3)

**This file takes precedence in this folder.** Claude Code also loads `../../../../CLAUDE.md`, which describes the
Signal Generator demo: its 250 µs task, `SignalGenerator.sln`, TwinCAT HMI, HMI scripts and its approval rules.
None of that applies here. Where the two files differ, follow this one.

Two elevator cars, 13 floors, one group dispatcher. Hoist, doors and buttons are simulated in the PLC; a local HTML
page (Node.js bridge) drives the same simulated inputs. SOLID object-oriented Structured Text.

- What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md` (approved 2026-12-02).
- Work one phase at a time and stop at each checkpoint. Keep to the current phase; note ideas in the summary.
- PLAN open points 1–7 and its listed assumptions are approved as proposed: core 2 (affinity `4`), base time 1 ms,
  PlcTask 1 ms; `HeldOpenTime` from the first dwell expiry until closed and locked; early Door Close remembered;
  parking delay from Idle; in-PLC `FB_TestProbe`; `I_HallCallStatus` for the monitor; 40-passenger random traffic,
  seed 12345, time scale 10.

## Environment

| Item | Value |
|---|---|
| Solution | `Lab4_SpecToBuild.sln` in this folder, open in TcXaeShell. Work through the open IDE, not by editing project files on disk |
| PLC project | `ElevatorPlc`, tree path `TIPC^ElevatorPlc^ElevatorPlc Project^...`; task file `ElevatorPlc/PlcTask.TcTTO` |
| Target | Local runtime, AMS Net ID `169.254.2.174.1.1`, PLC port 851. 4 CPUs, cores 2 and 3 isolated |
| Task | `PlcTask`, 1 ms, core 2, base time 1 ms |
| Bridge | `ui/server.js` (Node 22, `ads-client` 2.2.0 pinned) on `127.0.0.1:8080`, PLC at `127.0.0.1.1.1:851` |
| Shell | PowerShell. Git is local only |

## Tools

| Need | Use |
|---|---|
| POUs, DUTs, GVLs, code, build, error list, activation, PLC start/stop | `sysman-mcp` |
| Interfaces, interface members, properties, FB methods sysman can't create | `scripts/TcAutomation.psm1` (`Add-TcPlcInterface`, `Add-TcPlcMember`), then `plc_write_code` |
| Read/write PLC variables | `ads-mcp`. Fallback: TcXaeMgmt from a temp script run with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>` |
| Beckhoff API questions | `infosys-search` before guessing |
| Tree paths | `find_treeitems` / `plc_structure`, never guessed |
| Real-time core, base time, task cycle time | sysman `write_treeitem` via `ItemSettings` (PLAN 1.1) |
| Saving, IDE login/logout | `Save-TcSolution`, `Enter-TcPlcOnline`, `Exit-TcPlcOnline` |

Order of preference for any change to the TwinCAT project: MCP tools first, then the Automation Interface module,
then editing files on disk (only when both fail; say which file and why, and save in the IDE first).

The HMI tools and scripts (`hmi-designer`, `hmi-server`, `Build-HmiPages.ps1`, ...) belong to the Signal Generator demo.
TwinCAT HMI is out of scope here (SPEC §2).

```powershell
Import-Module ./scripts/TcAutomation.psm1
Add-TcPlcInterface -Parent 'TIPC^ElevatorPlc^ElevatorPlc Project^Interfaces' -Name I_HallCalls -Extends I_HallCallStatus
Add-TcPlcMember -Parent 'TIPC^ElevatorPlc^ElevatorPlc Project^Interfaces^I_Door' -Name Open -Kind Method
Save-TcSolution
```

## PLC conventions (SPEC §8)

- Structured Text, Beckhoff naming: `FB_ I_ ST_ E_ GVL_ F_`; variable prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums get `{attribute 'qualified_only'}`; enums also get `{attribute 'strict'}`.
- `LREAL` for physics and time. No magic numbers: put them in `GVL_Param` (`CONSTANT`) or named constants.
- All timing comes from the simulation clock (task dt × time scale). No `TON` or other timers in control logic.
- No `__NEW` or dynamic memory. Static instances, injected as interface references by `FB_ElevatorSystem`.
- Check every interface reference `<> 0` before calling it.
- The logic must not assume 2 cars or 13 floors: use `GVL_Param.nCARS` / `nFLOORS`.
- Operator and test inputs are BOOL, INT or LREAL only; enums appear only in read-only status. No `PERSISTENT`.
- Interfaces and their members are created through the Automation Interface; code, build and activation through sysman-mcp.
- One short comment on each interface member and public method; no comments that only restate the code.
- Folders in `ElevatorPlc`: `DUTs`, `GVLs`, `Interfaces`, `Plant`, `Car`, `Group`, `Core`, `Test`. `MAIN` stays in `POUs`.

## Approvals

- **ADS writes** to PLC variables need no approval (SPEC §12.5).
- **Activation and PLC start/stop/reset** need the presenter's approval every time. Ask, and say why.
- `npm install` in `ui/` is approved (SPEC §12.3).
- Never restart the target, never change routes, never change the registry. If the ADS loopback is blocked, stop and ask.
- Activating this lab replaces the boot project on port 851, including the Signal Generator demo's.
- If something fails twice the same way, stop and explain rather than trying variations.

## Before every activation

1. If the IDE is logged in: `Exit-TcPlcOnline`.
2. The PLC node has `PlcProjectDef.BootProjectAutostart = true` (`read_treeitem`).
3. `ElevatorPlc/PlcTask.TcTTO` has `<CycleTime>1000</CycleTime>` (µs). Fixing it by hand is approved if the MCP route can't.
4. Ask the presenter for approval, saying why. Then sysman `activate` with `restart_in_run: true`, and start the PLC if needed.
5. Afterwards open a new ADS session and check the task's exceed counter.

## Definition of done (every phase)

1. `plc_build`, then `plc_errorlist`: 0 errors, 0 warnings in project code.
2. The phase's verification ran on the target. Report measured numbers in a table, not expectations.
3. `Import-Module ./scripts/TcAutomation.psm1; Save-TcSolution`.
4. `git add -A`, `git commit -m "Phase N: <summary>"`, `git tag phase-N`.
5. Short summary: what was built, what was measured, what is open. Then stop.

## Known pitfalls

- `plc_write_code` changes the IDE's memory only. Run `Save-TcSolution` before every commit, or git sees nothing.
- A stale `<CycleTime>` in `PlcTask.TcTTO` fails activation while `plc_build` still reports success.
  Set the cycle time with sysman `write_treeitem` (`ItemSettings.cycletime`); `ConsumeXml` leaves the `.TcTTO` stale.
  Changing the real-time core resets the task affinity, so set the core before the task.
- Without `BootProjectAutostart = true` the PLC doesn't come back after activation.
- ads-mcp can't write enums, which is why every input is BOOL, INT or LREAL.
- After an activation, open a new ADS session: the old one caches symbols.
- sysman has no login: use `Enter-TcPlcOnline` (log in right after an activation) and `Exit-TcPlcOnline`.
- sysman can't create interfaces, interface members or properties: use the module, then `plc_write_code`.
- ±2 % of 2.0 s is ±40 ms and "within 2 cycles" is 2 ms; ADS polling can't resolve that. Timing is measured in the PLC
  by `FB_TestProbe` (sim time and cycle count) and read over ADS.

### Learned during the build (2026-12-03)

Real-time and activation
- Writing `ItemSettings.affinity` on `TIRS` alone is rejected ("Activated CPU exceeds the available cores"). Write
  `ItemSettings.maxCPUs = 4` first, then `affinity = 4` (core 2), then the task cycle time.
- The very first activation after creating the PLC project failed in sysman ("one or more sub project(s) failed").
  `ActivateConfiguration()` through the Automation Interface worked; every later activation worked with sysman
  `activate` + `restart_in_run: true`. Don't call `StartRestartTwinCAT()`: use sysman for the restart.
- `Exit-TcPlcOnline` throws when the IDE isn't logged in. That is harmless.
- The VM produces exceed bursts (max exec 2–5 ms against a normal ~15 µs, a few hundred exceeds per hour) from
  hypervisor preemption, not from the code. Report the counter; don't chase it.

Creating code through the IDE
- The IDE sometimes answers `RPC_E_CALL_REJECTED` while busy: retry after a short wait. After a retry,
  `Add-TcPlcMember` can report a member as missing that does exist. Check the child listing before adding it again.
- `Log` is rejected as a method name (reserved). The probe method is `AddEvent`.
- A property created without accessors needs its `Get` added (`CreateChild('Get', 613)`). `plc_write_code` for an
  accessor or method needs `child_name`, with `parent` = the folder and `name` = the FB.
- `plc_structure` takes the PLC project path (`TIPC^ElevatorPlc`), not a folder.

Structured Text
- A method must not use its FB's `VAR_IN_OUT` (warning C0371). Pass it as a method parameter instead
  (`ReadProbe(stProbeLog := stLog)`).
- `FOR` over a `BOOL` is invalid; loop over an `INT`.
- A method parameter that shadows an FB variable needs `THIS^.` for the member.
- Hoist: a continuous `SQRT` braking curve overshot 0.8 mm (a false arrival). The discrete braking curve
  (`fHalfStep`) lands exactly; keep it.

ADS and scripts
- Enums read over ADS (TcXaeMgmt, ads-client) come back as names, not numbers.
- `powershell -File script.ps1 -Arr 1,2` passes the array as one string; use `-Command` or a scalar parameter.
- Don't name PowerShell helpers with one letter: `R` is `Invoke-History`, and the call silently does something else.

Scenario runner and UI
- `GVL_Test.nScenario` 0 = none; `bStart` runs the selected scenario, `bStartAll` runs 1–11 in order. While idle,
  `stScenario.nScenario` mirrors the selection (the bridge test relies on it).
- `ST_CarStatus.bOutOfService` is the car state (TRUE until the doors have closed after key-off). The page's
  key and obstruction toggles show the switch position that the bridge reads back from `GVL_Sim.aCar`
  (`/api/status` → `inputs`); otherwise the key button lags by the door-close time (SPEC §11.5).
- Tests: `scripts/Test-UiBridge.ps1` (bridge, 45 checks) and `node scripts/Test-UiPage.js` (headless Edge clicks
  every control, 88 checks), both with `node ui/server.js` running. Results of the PLC acceptance run come from
  `GVL_Test.bStartAll` → `GVL_Status.stStatus.stScenario`.
- The bridge reconnects by itself after an activation (~2 s); the page rebuilds when `epoch` changes.
