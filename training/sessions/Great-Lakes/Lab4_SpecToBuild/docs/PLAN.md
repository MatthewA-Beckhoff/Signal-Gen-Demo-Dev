# Tank Filling Control System — Implementation Plan

**Implements:** `docs/SPEC.md`. Read it first: the spec says *what*, this plan says *how* and *in which order*.
**Executed by:** a Claude Code agent, one phase per prompt. Prompt for every phase: `Read docs/PLAN.md and execute Phase N.`
**Status:** v1.0 (2026-12-08)

Each phase ends at a **checkpoint**: build clean → gateway starts (from Phase 6) → verify → save solution → commit
`Phase N: <summary>` → tag `phase-N` → short summary with measured numbers → **stop**. Never start the next phase unprompted.

| Phase | Content | Needs approval for | Tag |
|---|---|---|---|
| 0 | Preconditions (user, before kickoff) | — | `phase-0` |
| 1 | PLC project, task, libraries, types, GVLs, interfaces; builds clean | — | `phase-1` |
| 2 | Simulation, valve, sensor, tank Off/Manual, tank manager, operation requests; AC1, AC2 | activation, ADS writes | `phase-2` |
| 3 | PID controller, Auto mode, bumpless transfer, tuning; AC3 | activation, ADS writes | `phase-3` |
| 4 | Alarms, interlocks, EventLogger, acknowledgement; AC4, AC5 | event class (manual IDE step), activation, ADS writes | `phase-4` |
| 5 | Settings requests, validation, reject reasons, persistence, startup; AC6, AC7 | activation, ADS writes, PLC stop/start/reset | `phase-5` |
| 6 | Node.js gateway: ADS, WebSocket, requests, trend buffer, reconnect | ADS writes (through gateway) | `phase-6` |
| 7 | Web UI: header/logo, Overview, Tank detail, Alarms, Trend | — | `phase-7` |
| 8 | Scaling test, full acceptance run, results and operator notes; AC8, AC9 | activation, PLC stop | `phase-8` |

Measured results from every phase go into `docs/RESULTS.md` (one section per acceptance criterion, with method, numbers and date).

---

## Decisions and spec clarifications

These close gaps in `SPEC.md`. They are binding for the build agent. If the user disagrees, change them here before the phase that uses them.

| # | Topic | Decision |
|---|---|---|
| D1 | **AC1 vs. HH interlock.** HH (90 %) closes the valve, so the level can never reach 100 % with default limits. | For AC1, temporarily set the tank's limits to LL 10 / L 20 / H 95 / HH 100 (valid by the rules), run the test, then restore the defaults. Report two numbers: (a) fill rate measured once the valve is fully open, extrapolated to 0→100 %; (b) wall-clock 0→100 % including the 5 s valve stroke (~62.5 s expected). (a) is the pass criterion. |
| D2 | **Setting the simulated level for tests.** AC1 starts at 0 %, AC3 needs a step. | A simulation-only command `GVL_Sim.aSimCmd[i]` (`bSetLevel`, `fLevel`) sets the model level once and clears `bSetLevel`. Clearly marked as simulation-only; not exposed in the web UI. |
| D3 | **`nTankCount` over ADS.** A `VAR_GLOBAL CONSTANT` has no ADS symbol. | `GVL_Param.nTankCount` stays the only constant (array bounds need it). `GVL_Tank.nTankCount` (non-constant, written every cycle from the constant) is what the gateway reads. The gateway cross-checks it against the `aStatus` array dimension. |
| D4 | **Persistent array after a count change (AC8).** When `nTankCount` changes, the persistent array changes size. | Each `ST_TankSettings` has `nSignature : UDINT`. On every start, an element whose signature differs from `GVL_Param.nSETTINGS_SIGNATURE`, or that fails validation, is replaced with defaults (and the signature set). This also covers the first start. |
| D5 | **Persistence timing.** PERSISTENT data is only written on a clean TwinCAT shutdown. | After every accepted settings change, trigger `WritePersistentData` (Tc2_Utilities, port 851) once the previous write is done (edge-triggered, no cyclic writes). |
| D6 | **"After every PLC start" (startup values).** A PLC Stop→Start does not reinitialize normal variables. | Startup values are applied when `TwinCAT_SystemInfoVarList._TaskInfo[GETCURTASKINDEXEX()].FirstCycle` is TRUE. Phase 2 measures whether FirstCycle fires on Stop→Start (count starts in `GVL_Tank.nStartCount`). If it doesn't, stop and report; don't invent another mechanism. **Result (Phase 2, 2026-12-08):** FirstCycle does not fire on Stop→Start. User decision: startup = `FirstCycle OR` a jump of `_TaskInfo.CycleCount` by more than 1 between two PLC cycles (the system task keeps counting while the PLC is stopped). A breakpoint halt also counts as a restart. |
| D7 | **Interlocks follow the condition, not the ack.** | HH forces the inlet closed while the HH alarm is *raised* (condition true, cleared with hysteresis), regardless of ack. Same for LL (outflow) and sensor fault (inlet). Ack only affects the alarm list. |
| D8 | **"Forced closed" and valve travel.** | The interlock forces the valve *command* to 0 %; the actual position still travels at the 5 s stroke rate. Status shows both and a `bValveForced` flag. |
| D9 | **Sensor fault and level alarms.** | While the sensor is invalid, level alarms hold their state and the deviation delay timer is frozen. The PID tracks the (forced) valve command. |
| D10 | **Deviation alarm outside Auto.** | Leaving Auto makes the deviation condition false; the alarm clears (and still needs ack if it was raised). |
| D11 | **Hysteresis rule.** | `0 < hysteresis < min(L − LL, H − L, HH − H)`. |
| D12 | **Requests.** | All writes from outside the PLC go through request structs with a `bApply` flag in the same struct (one ADS write = atomic). The PLC validates, applies or rejects, clears `bApply` and increments a per-tank `nRequestCounter`. Mode is written as `INT` (`nMode`), because ads-mcp can't write enums. |
| D13 | **EventLogger use.** | `FB_TcAlarm.CreateEx` runs once per alarm at init (first cycle), not cyclically. This is library-internal allocation at init, not `__NEW` in the cyclic path. |
| D14 | **Interface members.** | sysman-mcp can't create methods/properties on interfaces (`plc_create_pou` only accepts an FB or program as parent). Phase 1 adds a small local Automation Interface module `scripts/TcAutomation.psm1` for this and for saving the solution (allowed by the CLAUDE.md tool order). The Signal Generator module in the parent folder is a reference only: copy the needed functions, don't import it. |
| D15 | **Event class.** **Result (Phase 3/4, 2026-12-08):** no MCP tool can create it; the user chose to skip the EventLogger. Alarms are PLC-side only (state machine, ack, timestamps from `F_GetSystemTime`); `I_Alarm.Init` keeps the hook. AC4's EventLogger part is not delivered. | The EventLogger event class lives in SYSTEM → Type System → Event Classes (TMC editor). First try `find_treeitems`/`add_new_item_init` under SYSTEM; if no tool can create it, stop and ask the user to create it in the IDE with the table in Phase 4.1. |
| D16 | **Timestamps.** | Alarm time raised = `FB_TcAlarm.nTimeRaised` (FILETIME, UTC, 100 ns since 1601). The gateway converts to ISO time; the UI shows local time. |

Remaining **[A]** items from the spec are accepted as written (demand 0–100 % of max inflow, noise ±0.2 %, PID defaults, port 8080, push 250 ms, logo path, stable band ±0.05 %/s).

---

## Phase 0 — Preconditions (user, before kickoff)

1. TcXaeShell open with `Lab4_SpecToBuild.sln`; TwinCAT project `Lab4_SpecToBuild` has **no PLC project yet**.
2. The local target is reachable. It is currently in **Run** with an earlier configuration; the first activation in Phase 2 replaces it.
   Optional, for a clean start: with TwinCAT in Config mode, delete `%ProgramData%\Beckhoff\TwinCAT\3.1\Boot\Plc\Port_851.bootdata` so no earlier persistent data is offered to the new program.
3. Claude Code started in this folder; `/mcp` shows `sysman-mcp`, `ads-mcp` (with write access) and `infosys-search` connected. The HMI MCP servers are not needed.
4. Node 22 and npm on PATH (`node -v` → v22.x). npm registry reachable (for `ads-client` and `ws`).
5. Logo: put `beckhoff-logo.svg` (or `.png`) at `gateway/public/img/` before Phase 7, or accept the text fallback. The agent never creates or downloads it.
6. Review the Decisions table above.
7. Commit `CLAUDE.md`, `docs/SPEC.md`, `docs/PLAN.md` as `Phase 0: spec and plan`, tag `phase-0`. Working tree clean.

---

## Phase 1 — PLC scaffold (builds clean, no activation)

### 1.1 Automation helper
Create `scripts/TcAutomation.psm1` (PowerShell, attaches to the running TcXaeShell via the DTE; reference: `..\..\..\..\scripts\TcAutomation.psm1` in the Signal Generator repo). Functions:
- `Get-TcDte`, `Get-TcSysManager`
- `Save-TcSolution` — saves all, so git sees the changes
- `Add-TcPlcMember -Parent <tree path> -Name <n> -Kind Method|Property [-Type <T>] [-Accessors Get|Set|GetSet]` —
  tree item sub types: interface method 610, interface property 612, its Get 654 / Set 655 (FB: 609, 611, 613, 614)
- `Enter-TcPlcOnline` / `Exit-TcPlcOnline` (only if a login is needed for diagnostics; log out before every activation)

Test it by saving the solution. Commit it with the phase.

### 1.2 PLC project and task
- Ask the user to confirm the PLC project name **`TankPlc`** (the `create_plc_project` tool requires asking), then create it.
- Set `PlcProjectDef.BootProjectAutostart` = `true` on the PLC node (`write_treeitem`); otherwise activation loads no application.
- Find the task with `find_treeitems` (scope `TIRT`). On the `PlcTask` created with the project: `write_treeitem` `info` =
  `{"ItemSettings": {"cycletime": 100000}}` (100 ns units → 10 ms). The settings channel also updates the PLC's copy of the task.
  Don't touch other tasks or real-time core settings; check that the base time divides 10 ms.
- Save, then check `<CycleTime>10000</CycleTime>` (µs) in `TankPlc/PlcTask.TcTTO`.
- Libraries (`plc_add_library`): `Tc2_Standard`, `Tc2_System`, `Tc2_Utilities`, `Tc3_EventLogger`.
- Folders: `DUTs`, `GVLs`, `Interfaces`, `Simulation`, `Control`, `Alarms`, `Tank`, `Util`. `MAIN` stays in `POUs`.

### 1.3 Data types (`DUTs`)
Enums get `{attribute 'qualified_only'}` and `{attribute 'strict'}`, explicit values.

| Type | Content |
|---|---|
| `E_TankMode` | `Off := 0, Manual := 1, Auto := 2` |
| `E_AlarmKind` | `HH := 0, H := 1, L := 2, LL := 3, Deviation := 4, SensorFault := 5` (index into alarm arrays) |
| `E_AlarmState` | `Inactive := 0, ActiveUnacked := 1, ActiveAcked := 2, ClearedUnacked := 3` |
| `E_AlarmSeverity` | `Warning := 1, Critical := 2` |
| `E_FlowTrend` | `Stable := 0, Filling := 1, Draining := 2` |
| `E_RejectCode` | `None := 0, TankIndex, ModeInvalid, ManualValveRange, DemandRange, LimitOrder, SetpointOutsideLimits, HysteresisNotPositive, HysteresisTooLarge, KpNegative, TnNotPositive, TvNegative, DevBandNotPositive, DevDelayNegative` |
| `ST_PidTuning` | `fKp`, `fTn` (s), `fTv` (s) |
| `ST_AlarmLimits` | `fLL`, `fL`, `fH`, `fHH`, `fHysteresis`, `fDevBand`, `fDevDelay` (s) |
| `ST_TankSettings` | `nSignature : UDINT`, `fSetpoint`, `stTuning : ST_PidTuning`, `stLimits : ST_AlarmLimits` — initial values = `GVL_Param` defaults |
| `ST_OperationRequest` | `bApply`, `nMode : INT`, `fManualValve`, `fDemand`, `bFaultInject` |
| `ST_SettingsRequest` | `bApply`, `stSettings : ST_TankSettings` |
| `ST_AckRequest` | `nAlarmMask : WORD` (bit n = `E_AlarmKind` n; PLC clears handled bits) |
| `ST_AlarmStatus` | `eKind`, `eState`, `eSeverity`, `bRaised`, `nTimeRaised : ULINT` |
| `ST_AlarmInput` | `fLevel`, `bSensorValid`, `fSetpoint`, `eMode`, `fDt`, `stLimits` — what every alarm evaluates |
| `ST_TankStatus` | `nTank`, `eMode`, `fLevel` (measured), `fLevelTrue` (sim), `bSensorValid`, `fSetpoint`, `fValveCmd`, `fValvePos`, `bValveForced`, `fDemand`, `bOutflowInhibited`, `fManualValve`, `bFaultInject`, `fLevelRate` (%/s, filtered), `eFlowTrend`, `fPidOutput`, `stSettings` (active, for the UI), `aAlarms : ARRAY[0..GVL_Param.nALARM_COUNT-1] OF ST_AlarmStatus`, `bAnyUnacked`, `eWorstSeverity`, `eReject`, `sRejectText : STRING(80)`, `nRequestCounter : UDINT` |
| `ST_SimCommand` | `bSetLevel`, `fLevel` (D2) |

### 1.4 GVLs (`GVLs`, all `{attribute 'qualified_only'}`)
- `GVL_Param` (`VAR_GLOBAL CONSTANT`): `nTankCount : INT := 4`; `nALARM_COUNT := 6`;
  `fFILL_TIME_S := 60.0`, `fVALVE_STROKE_S := 5.0`, `fSENSOR_NOISE_PCT := 0.2`, `fSTART_LEVEL := 50.0`, `fPCT_MIN := 0.0`, `fPCT_MAX := 100.0`;
  defaults `fDEF_SETPOINT := 50`, `fDEF_LL := 10`, `fDEF_L := 20`, `fDEF_H := 80`, `fDEF_HH := 90`, `fDEF_HYST := 2`, `fDEF_DEV_BAND := 10`, `fDEF_DEV_DELAY := 30`, `fDEF_KP := 5`, `fDEF_TN := 20`, `fDEF_TV := 0`;
  `fRATE_FILTER_S := 2.0`, `fRATE_STABLE_BAND := 0.05`, `fPID_DFILTER_S` (derivative filter), `nSETTINGS_SIGNATURE : UDINT` (any fixed value, e.g. `16#7A4B0001`), `nNOISE_SEED`.
- `GVL_Persist` (`VAR_GLOBAL PERSISTENT`): `aSettings : ARRAY[1..GVL_Param.nTankCount] OF ST_TankSettings`.
- `GVL_Tank` (`VAR_GLOBAL`): `nTankCount : INT` (D3), `aStatus`, `aOpReq`, `aSetReq`, `aAckReq` (all `ARRAY[1..GVL_Param.nTankCount]`), `bAckAll`, `nStartCount : UDINT`.
- `GVL_Sim` (`VAR_GLOBAL`): `aSimCmd : ARRAY[1..GVL_Param.nTankCount] OF ST_SimCommand`.

### 1.5 Interfaces (`Interfaces`)
Create the interface with `plc_create_pou`, the members with `Add-TcPlcMember`, then the declarations with `plc_write_code`. One short comment per member.

```
INTERFACE I_LevelSensor
    METHOD Execute               VAR_INPUT fDt : LREAL; END_VAR      // update the reading
    PROPERTY Level : LREAL       (GET)                               // measured level, %
    PROPERTY Valid : BOOL        (GET)                               // FALSE on sensor fault

INTERFACE I_Valve
    METHOD Execute               VAR_INPUT fDt : LREAL; END_VAR      // move actual toward command
    PROPERTY Command : LREAL     (GET, SET)                          // commanded opening, 0–100 %
    PROPERTY Position : LREAL    (GET)                               // actual opening, 0–100 %

INTERFACE I_TankProcess
    METHOD Execute               VAR_INPUT fInlet : LREAL; fOutflow : LREAL; fDt : LREAL; END_VAR  // integrate one step; inputs in % of max inflow
    METHOD SetLevel              VAR_INPUT fLevel : LREAL; END_VAR   // set level (startup, simulation command)
    PROPERTY Level : LREAL       (GET)                               // true level, %

INTERFACE I_Controller
    METHOD Execute : LREAL       VAR_INPUT fSetpoint, fActual, fDt : LREAL; bTrack : BOOL; fTrackValue : LREAL; END_VAR  // output 0–100 %; tracks fTrackValue while bTrack
    METHOD Reset                                                     // clear integral and derivative state
    METHOD SetTuning : BOOL      VAR_INPUT stTuning : ST_PidTuning; END_VAR  // FALSE if invalid, old tuning kept

INTERFACE I_Alarm
    METHOD Init : BOOL           VAR_INPUT nTank : INT; END_VAR      // create the EventLogger alarm (once)
    METHOD Evaluate              VAR_IN_OUT CONSTANT stIn : ST_AlarmInput; END_VAR  // raise/clear, EventLogger sync
    METHOD Acknowledge                                               // ack + EventLogger confirm
    PROPERTY Status : ST_AlarmStatus (GET)                           // state for the gateway
    PROPERTY Raised : BOOL       (GET)                               // condition active (drives interlocks)

INTERFACE I_Tank
    METHOD Execute               VAR_INPUT fDt : LREAL; END_VAR      // one control cycle
    METHOD ColdStart                                                 // startup values (SPEC 6.3)
    METHOD RequestOperation : E_RejectCode  VAR_IN_OUT CONSTANT stReq : ST_OperationRequest; END_VAR
    METHOD RequestSettings : E_RejectCode   VAR_IN_OUT CONSTANT stSettings : ST_TankSettings; END_VAR
    METHOD Acknowledge           VAR_INPUT nAlarmMask : WORD; END_VAR  // ack the alarms in the mask
    PROPERTY Status : ST_TankStatus (GET)
```

### 1.6 Checkpoint
`plc_build`: 0 errors, no warnings in project code (FBs come in Phase 2; `MAIN` stays empty). Save, commit `Phase 1: PLC scaffold`, tag `phase-1`.

---

## Phase 2 — Simulation and manual operation

### 2.1 Building blocks
- `FB_Random` (`Util`): xorshift32; `Seed(n)` (0 → 1), `NextBipolar() : LREAL` (−1…1).
- `FB_SimValve` (`Simulation`, `I_Valve`): command clamped 0–100; position moves at `fPCT_MAX / fVALVE_STROKE_S` %/s, never overshoots.
- `FB_SimTankModel` (`Simulation`, `I_TankProcess`): `level += (fInlet − fOutflow) · (fPCT_MAX / fFILL_TIME_S) / 100 · fDt`, clamped 0–100.
- `FB_SimLevelSensor` (`Simulation`, `I_LevelSensor`): extra (non-interface) property `Process : I_TankProcess` (SET), `FaultInject : BOOL` (SET), owns an `FB_Random`.
  Level = true level + `fSENSOR_NOISE_PCT · NextBipolar()`, clamped 0–100. Valid = NOT fault inject AND process reference `<> 0`. When invalid, Level holds the last valid value.
- `F_ValidateOperation(stReq) : E_RejectCode` (`Tank`): mode 0..2, manual valve and demand 0–100. `F_RejectText(eCode) : STRING(80)`: one plain English reason per code (e.g. "Limits must satisfy 0 ≤ LL < L < H < HH ≤ 100").

### 2.2 Tank
`FB_Tank` (`Tank`, `I_Tank`). Components are injected (properties `Sensor`, `Valve`, `Process`, `Controller` (SET), `Alarms` set in Phase 4). Every reference checked `<> 0`; if one is missing the tank stays Off with valve 0.

Cycle order in `Execute` (fixed, documented in one comment):
1. Valve `Execute` → process `Execute(inlet := valve.Position, outflow := demand unless inhibited)` → sensor `Execute`.
2. (Phase 4: alarms evaluate.)
3. Valve command by mode: Off 0, Manual `fManualValve`, (Phase 3: Auto PID). Overrides (Phase 4) last.
4. Level rate: PT1 on measured level (τ = `fRATE_FILTER_S`), derivative of the filtered level, PT1 again; `eFlowTrend` from `fRATE_STABLE_BAND`.
5. Fill `Status`.

`ColdStart`: mode Off, demand 0, manual valve 0, fault inject off, process level `fSTART_LEVEL`, controller `Reset`.

### 2.3 Manager and MAIN
- `FB_TankManager` (`Tank`): owns `aTanks`, `aSensors`, `aValves`, `aProcesses` (and in later phases `aPids`, alarms) as `ARRAY[1..GVL_Param.nTankCount]`.
  - First cycle (D6): wire references, `ColdStart` every tank, `GVL_Tank.nStartCount := nStartCount + 1`.
  - Every cycle: dt from `_TaskInfo[GETCURTASKINDEXEX()].CycleTime` (100 ns → s); handle `GVL_Sim.aSimCmd` (D2); handle `GVL_Tank.aOpReq[i]` (D12: call `RequestOperation`, set `eReject`/text, clear `bApply`, increment counter); `Execute` each tank; copy `Status` to `GVL_Tank.aStatus[i]`; `GVL_Tank.nTankCount := GVL_Param.nTankCount`.
- `MAIN`: one `FB_TankManager` instance, one call.

### 2.4 Activate and verify (ask for approval first: activation replaces the running configuration; the writes below drive one tank)
1. Build clean. Check `PlcTask.TcTTO` = 10000 µs. Activate and restart in Run (`activate`). New ADS session.
2. Check: no cycle-time exceedances, `nStartCount` = 1, all tanks Off at 50 %, noise visible on `fLevel` and within ±0.2 % of `fLevelTrue`.
3. **D6 check:** stop and start the PLC (approval), read `nStartCount` and the tank modes. Record whether FirstCycle fired. If not, stop and report.
4. **AC2:** tank 1 Manual (write `aOpReq[1]`: `nMode` 1, `fManualValve` 100, `bApply` TRUE). Sample `fValvePos` at 10 ms or the finest rate ads-mcp allows; report 0→100 % time (5 s ± 0.2 s).
5. **AC1** (D1, D2): this phase has no alarms yet, so no limit change is needed. Sim-set level 0, Manual 100 %, demand 0; sample `fLevelTrue` at ≥ 1 Hz for ≥ 65 s (or timed reads if sampling can't cover it; say which). Report the fill rate after full opening, the extrapolated 0→100 % time and the wall-clock time.
6. Demand check: valve 0, demand 50 % → level falls at ≈ 0.833 %/s.
7. Return tank 1 to Off. Record all numbers in `docs/RESULTS.md`.

Checkpoint: commit `Phase 2: simulation and manual operation`, tag `phase-2`.

---

## Phase 3 — PID and Auto mode

### 3.1 `FB_Pid` (`Control`, `I_Controller`)
- Ideal form, error = setpoint − actual: `P = Kp·e`, `I += Kp/Tn · e · dt`, `D = Kp·Tv · d(−actual)/dt` (derivative on measurement, PT1-filtered with `fPID_DFILTER_S`; skipped when Tv = 0).
- Output clamped 0–100. Anti-windup: clamp the integral so `P + I + D` stays within 0–100 (back-calculation to the limit).
  **Changed in Phase 3:** the clamp pushed I up whenever P was strongly negative (setpoint below level), so the valve
  opened while the level was still far above the setpoint. Replaced by conditional integration: integrate only while
  the output is not saturated in the direction of the error.
- `bTrack`: `I := fTrackValue − P − D` (bumpless) and output = `fTrackValue`.
- `SetTuning` rejects Kp < 0, Tn ≤ 0, Tv < 0 and keeps the old tuning.

### 3.2 Tank integration
- Auto: valve command = PID output. Not in Auto, or while an override forces the valve (Phase 4): `bTrack := TRUE`, `fTrackValue :=` the command actually sent to the valve.
- Manager owns `aPids`, injects them; tuning comes from the active settings (in this phase: `GVL_Persist.aSettings[i]` defaults).
- Operation requests now accept mode 2.

### 3.3 Activate and verify (approval: activation and test writes on tank 1)
1. **Bumpless:** Manual at 40 % → Auto. The valve command must not jump by more than 1 % in the first cycle (sample at 10 ms).
2. **AC3:** sim-set level 40 %, Auto, setpoint 40 % (via the defaults in this phase: write `GVL_Persist.aSettings[1].fSetpoint` directly; Phase 5 replaces this with requests), demand 30 %; wait for steady state. Step the setpoint to 50 %. Sample `fLevelTrue`, `fLevel`, `fValveCmd` at 100 ms for ≥ 180 s.
   Report: overshoot (%), settling time into ±1 %, steady-state error, valve steady value (≈ 30 %).
3. If the defaults (Kp 5, Tn 20, Tv 0) overshoot more than 5 % or don't settle within 120 s, tune (max. 3 iterations, one parameter at a time), then update `GVL_Param` defaults and record every iteration in `docs/RESULTS.md` under "Tuning".
4. Return tank 1 to Off.

Checkpoint: commit `Phase 3: PID and Auto mode`, tag `phase-3`.

---

## Phase 4 — Alarms, interlocks, EventLogger

### 4.1 Event class (D15)
Event class **`TankAlarms`**, display text "Tank alarms". Events (text uses argument `{0}` = tank number):

| Event name | Id | Severity | Text |
|---|---|---|---|
| `LevelHighHigh` | 1 | Critical | Tank {0}: level high-high, inlet closed |
| `LevelHigh` | 2 | Warning | Tank {0}: level high |
| `LevelLow` | 3 | Warning | Tank {0}: level low |
| `LevelLowLow` | 4 | Critical | Tank {0}: level low-low, outflow stopped |
| `Deviation` | 5 | Warning | Tank {0}: level deviates from setpoint |
| `SensorFault` | 6 | Critical | Tank {0}: level sensor fault, inlet closed |

Try the MCP route first; if none exists, stop and ask the user to create it in the IDE (SYSTEM → Type System → Event Classes → New), save, and confirm. Then check that `TC_EVENTS.TankAlarms.LevelHighHigh` resolves (`plc_build`). Look up `I_TcArguments` (argument methods) in infosys before writing the code.

### 4.2 Alarm blocks (`Alarms`)
- `FB_AlarmBase` (`ABSTRACT`, `I_Alarm`): owns one `FB_TcAlarm`; state machine for `E_AlarmState`; abstract `M_Condition(stIn) : BOOL`.
  - `Init`: `CreateEx(<event entry>, bWithConfirmation := TRUE, 0)` once; set argument = tank number.
  - Raise transition: `fbAlarm.Raise(0)`; clear transition: `fbAlarm.Clear(0, FALSE)`; `Acknowledge`: `fbAlarm.Confirm(0)` if not yet confirmed.
  - States: Inactive →(condition) ActiveUnacked →(ack) ActiveAcked →(clear) Inactive; ActiveUnacked →(clear) ClearedUnacked →(ack) Inactive. A re-raise while ClearedUnacked goes to ActiveUnacked.
  - When `stIn.bSensorValid` is FALSE, level alarms keep their state (D9); `FB_SensorFaultAlarm` overrides this.
  - Check every HRESULT; on failure keep the PLC-side state machine working and expose a `bLoggerError` flag in the status (no retry loop).
- `FB_LevelAlarm` (`EXTENDS FB_AlarmBase`): parameters `eKind` and direction (high/low); limit taken from `stIn.stLimits` by kind. High: raise at `level ≥ limit`, clear at `level < limit − hyst`. Low: raise at `level ≤ limit`, clear at `level > limit + hyst`. One FB class, four instances per tank (HH, H, L, LL).
- `FB_DeviationAlarm`: condition `eMode = Auto AND |level − setpoint| > band` held for `fDevDelay` (own timer on dt, frozen while the sensor is invalid); clears when `|level − setpoint| < band − hyst` or not in Auto (D10).
- `FB_SensorFaultAlarm`: condition `NOT bSensorValid`, no hysteresis.
- Adding a new alarm type = a new FB extending `FB_AlarmBase` plus one instance; no other alarm changes.

### 4.3 Tank and manager integration
- Manager owns `ARRAY[1..nTankCount, 0..nALARM_COUNT-1]` of alarm instances (per kind: `FB_LevelAlarm` ×4, `FB_DeviationAlarm`, `FB_SensorFaultAlarm`), passes them to each tank as `ARRAY[0..nALARM_COUNT-1] OF I_Alarm` (`SetAlarm(eKind, itf)` method), calls `Init(nTank)` in the first cycle.
- Tank cycle step 2: evaluate all alarms. Step 3 overrides (D7): `HH.Raised OR SensorFault.Raised` → valve command 0, `bValveForced`; `LL.Raised` → outflow 0, `bOutflowInhibited`.
- Acknowledge: manager handles `aAckReq[i].nAlarmMask` (clears bits it handled) and `bAckAll` (acks every alarm on every tank, then clears the flag).
- Status: `aAlarms`, `bAnyUnacked`, `eWorstSeverity` among active/unacked alarms.

### 4.4 Activate and verify (approval: activation, test writes on tank 1; event class step if manual)
For each alarm, drive the level with sim-set and Manual valve/demand, and report the measured raise and clear levels and the state sequence, including the ack step:
1. **HH:** raise at ≥ 90 %, valve command forced to 0 and position closing; clear only below 88 %; valve returns to the mode command (AC5).
2. **H / L / LL:** raise at 80 / 20 / 10 %, clear at 78 / 22 / 12 %. LL: outflow inhibited while raised, resumes after clear (AC5).
3. **Deviation:** Auto, setpoint 50, demand 0 (so the level stays above the setpoint), sim-set level 65 → raises after 30 s (± 0.1 s); report the measured delay. Leaving Auto clears it (D10).
4. **Sensor fault:** `bFaultInject` via an operation request → alarm raised, valve forced closed, level alarms frozen; remove → clears, valve recovers (AC5).
5. Ack: per alarm (mask bit) and Ack all. States go through ActiveUnacked/ActiveAcked/ClearedUnacked as specified.
6. EventLogger: read `get_tc_events` (ads-mcp) and confirm raise, clear and confirm entries for each of the six alarms with the tank number in the text (AC4).
7. Tank back to Off at 50 %, all alarms acked.

Checkpoint: commit `Phase 4: alarms, interlocks and EventLogger`, tag `phase-4`.

---

## Phase 5 — Settings, validation, persistence

### 5.1 Validation
- `F_ValidateSettings(stSettings) : E_RejectCode` (`Tank`): the SPEC 8 rules plus D11, in a fixed order; returns the first failure.
  `0 ≤ LL < L < H < HH ≤ 100`, `LL < setpoint < HH`, hysteresis (D11), `Kp ≥ 0`, `Tn > 0`, `Tv ≥ 0`, band > 0, delay ≥ 0. Also reject NaN/Inf (`F_IsFinite` helper in `Util`).
  *Learned in the build:* TwinCAT traps FPU invalid operations, so any comparison with a NaN halts the PLC (exception 0xC0000090), and ST `OR`/`AND` evaluate both sides. Rule: test `F_IsFinite` (integer test on the IEEE-754 exponent bits) first and guard every comparison of an external value with `OR_ELSE`/`AND_THEN`.
- `FB_Tank.RequestSettings`: valid → copy to `GVL_Persist.aSettings[n]` (with signature), push tuning to the controller, clear the reject; invalid → keep everything, set `eReject` + `sRejectText`.
- Manager handles `GVL_Tank.aSetReq[i]` exactly like operation requests (D12).

### 5.2 Persistence and startup
- First cycle (before `ColdStart`): for each tank, if signature wrong or `F_ValidateSettings` fails → defaults from `GVL_Param` (D4). Count the replaced elements in `GVL_Tank.nSettingsDefaulted` for verification.
- `FB_PersistWriter` (`Util`): wraps `WritePersistentData` (port 851; look up its inputs and modes in infosys first); `Trigger()` sets a pending flag; starts a write when idle; exposes `bBusy`, `bError`, `nErrId`, `nWriteCount` (D5).
- Non-persistent values (mode, demand, manual valve, fault inject) stay in `FB_Tank` and are reset by `ColdStart`. The simulated valves are closed at once (`FB_SimValve.Close`) so a valve that was open at the stop cannot move the level off 50 % while it strokes closed.

### 5.3 Activate and verify (approval: activation, writes on tank 1–2, PLC stop/start and Reset cold, one TwinCAT restart via activation)
1. **AC6:** send at least one invalid request per reject code (e.g. LL > L, setpoint ≥ HH, hysteresis 15 with L−LL = 10, Tn 0, Kp −1, manual valve 120 via operation request). Each: `eReject` and text as expected, active settings unchanged, counter incremented. Then one valid request: applied, reject cleared.
2. **AC7:** set tank 1 setpoint 60, Kp 3, H 75 (valid); tank 2 in Manual 30 %. Confirm `nWriteCount` increased. Then, in turn: (a) PLC stop/start, (b) Reset cold + start, (c) TwinCAT restart in Run (re-activation). After each: settings kept, mode Off, level 50 %, demand 0. Report which restart types were tested.
3. Restore tank 1 defaults with a valid request.

Checkpoint: commit `Phase 5: settings, validation and persistence`, tag `phase-5`.

---

## Phase 6 — Gateway (Node.js)

### 6.1 Layout (`gateway/`)
```
gateway/
  package.json          type: module, engines node >=22, deps: ads-client ^2.2, ws ^8; scripts: start, test
  .gitignore            node_modules/
  src/config.js         host 127.0.0.1, httpPort 8080, statusPeriodMs 250, trendPeriodMs 500, trendSeconds 600,
                        requestTimeoutMs 1000, ADS: targetAmsNetId 'localhost', targetAdsPort 851 — all named constants
  src/plc.js            ADS connection, reconnect, status reads, request handshake, tank count
  src/trend.js          ring buffer per tank (capacity = trendSeconds·1000/trendPeriodMs = 1200)
  src/server.js         HTTP static server for public/ (no directory listing, path traversal blocked), WebSocket hub
  public/js/rules.js    validation rules as an ES module, shared by browser, gateway and tests
  test/*.test.js        node:test for rules.js and trend.js
```
No express; Node's `http` serves the static files.

### 6.2 Behaviour
- **Connect:** `ads-client` `Client` with the config above (confirm the local-connection options in the ads-client README; if `localhost` fails, use the local AMS NetId from `get_local_system`). Never add routes.
- **Startup / reconnect:** read `GVL_Tank.nTankCount`, cross-check `aStatus` length (D3), size the trend buffers. On connection loss: mark disconnected, broadcast, retry every 2 s. After reconnect (or `plcSymbolVersionChange`), re-read count and types; if the count changed, reset the trend buffers and send a new `hello`.
- **Status:** every 250 ms read `GVL_Tank.aStatus` (one read) and broadcast. Convert FILETIME to ISO strings, enums to names.
- **Trend:** every 500 ms push `{t, level, setpoint, valvePos}` per tank.
- **Requests:** validate with `rules.js`; operation requests fill missing fields from the latest status; write the whole request element with `bApply` TRUE in one write; wait for `nRequestCounter` to change (poll 50 ms, timeout 1 s); reply with `{ok, code, text}` from the PLC. One pending request per tank and kind; reject a second with "busy". *(Built: per tank, because both kinds share the tank's `nRequestCounter`.)*
- **Ack:** set the mask bit in `aAckReq[i]` (read-modify-write) or `bAckAll`.
- Log to the console: connect/disconnect, requests and rejects. No secrets, no external network.

### 6.3 WebSocket messages (JSON)
| Direction | `type` | Payload |
|---|---|---|
| → client | `hello` | `tankCount`, `connected`, `config` (periods, trend length) |
| → client | `status` | `connected`, `time`, `tanks[]` (status per tank incl. alarms) |
| → client | `trend` | `tank`, `samples[]` (full history on request) / `trendPoint` (new sample, all tanks) |
| → client | `result` | `reqId`, `ok`, `code`, `text` |
| → server | `operation` | `reqId`, `tank`, any of `mode`, `manualValve`, `demand`, `faultInject` |
| → server | `settings` | `reqId`, `tank`, full `settings` object |
| → server | `ack` / `ackAll` | `tank`, `alarm` (kind name) / — |
| → server | `trendRequest` | `tank` |

### 6.4 Verify (approval: writes through the gateway on tank 1)
1. `npm install`, `npm test` (all pass), `npm start` → no errors, listening on 127.0.0.1:8080 only (check with `Get-NetTCPConnection`).
2. A small Node script in the scratchpad (not committed) opens a WebSocket: receives `hello` with 4 tanks and `status` about every 250 ms (report the measured mean interval); sends a valid and an invalid settings request and gets the PLC's result; acks an alarm.
3. Stop the PLC (approval) → clients get `connected: false` within 2 s; start → reconnect without restarting the gateway. Report times.

Checkpoint: commit `Phase 6: gateway`, tag `phase-6`.

---

## Phase 7 — Web interface

### 7.1 Structure (`gateway/public/`)
Single page with hash routes, one WebSocket connection, no frameworks, no build step.
```
index.html      header (logo slot, nav: Overview · Alarms · Trend, connection badge), <main> view slot
css/app.css     colours as CSS variables: normal / warning / critical / forced / disconnected
js/app.js       WebSocket client, reconnect, state store, router (#/overview, #/tank/N, #/alarms, #/trend/N)
js/header.js    logo: try img/beckhoff-logo.svg, then .png; on error show the text "BECKHOFF" (no broken image)
js/rules.js     (from Phase 6) pre-checks before sending
js/views/overview.js, tank.js, alarms.js, trend.js
```
The tank count always comes from `hello`; views build their tank lists from it.

### 7.2 Views
- **Overview:** one card per tank: vertical level bar (colour per SPEC 10), markers for LL/L/H/HH and setpoint, level %, mode, valve actual/commanded with a "forced closed" mark, filling/draining/stable, alarm indicator (blinks while unacked). Click → tank detail.
- **Tank detail:** mode buttons; numeric inputs for setpoint, manual valve, demand, Kp/Tn/Tv, LL/L/H/HH, hysteresis, deviation band/delay; Apply buttons per group (operation / settings); sensor-fault inject toggle; reject message from the PLC; inline pre-check errors from `rules.js` (Apply disabled while invalid); this tank's active alarms with Ack.
  Input fields don't get overwritten by status updates while the user edits them.
- **Alarms:** table of active or unacked alarms over all tanks (tank, alarm, severity, state, time raised), sorted critical first, then newest; Ack per row, Ack all.
- **Trend:** tank selector; canvas chart for the last 10 min: level, setpoint, valve %, y-axis 0–100 %, time axis in minutes, legend. Full history on open, then live points.
- **Disconnected:** a banner on every page and inputs disabled while `connected` is false or the WebSocket is down.

### 7.3 Verify
Start the gateway and walk through every page (screenshots if a browser tool is available; otherwise a scripted check of the HTML/JS plus a WebSocket smoke test, and say so). Check the logo fallback by temporarily renaming the logo file if one exists, then restore it. Record the walkthrough in `docs/RESULTS.md` (AC9, partial).

Checkpoint: commit `Phase 7: web interface`, tag `phase-7`.

---

## Phase 8 — Scaling and acceptance

1. **AC8:** change only `GVL_Param.nTankCount` 4 → 6. Build, activate (approval). Without restarting by hand, the gateway reconnects and reports 6; Overview shows 6 tanks; tanks 5–6 have default settings (`nSettingsDefaulted` = 2), tanks 1–4 keep theirs. Report `git diff` (one line). Change back to 4, activate, confirm, and commit with the count at 4.
2. Search the PLC, gateway and UI for hard-coded tank counts (`plc_search`, `Grep` for literal 4/6 near "tank"); report the result.
3. **AC9:** full web walkthrough: all four pages, logo in the upper-left of every page, Ack per alarm and Ack all, trend shows 10 min (leave the gateway running ≥ 10 min, report the sample count = 1200), disconnect shown when the PLC stops (approval).
4. `docs/RESULTS.md`: one table AC1–AC9 with status and measured numbers, linked to the phase sections.
5. `README.md` (root): what it is, how to start (activate, `cd gateway; npm install; npm start`, open http://127.0.0.1:8080), where settings live, how to change the tank count, simulation-only commands (D2).

Checkpoint: commit `Phase 8: scaling and acceptance`, tag `phase-8`. The summary lists any criterion that did not pass, with numbers.

---

## Rules that apply to every phase
- Follow `CLAUDE.md` (tools order, conventions, boundaries). This plan does not relax any of them.
- Ask before every activation, PLC start/stop/reset and ADS write; group the writes of one verification step into one request and say why.
- Before every activation: build clean, `PlcTask.TcTTO` cycle = 10000 µs, logged out of the PLC. Afterwards open a new ADS session.
- Something fails twice the same way → stop and explain.
- Ideas outside the current phase go in the phase summary under "Later", not into code.
