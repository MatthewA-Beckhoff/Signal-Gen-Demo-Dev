# Elevator Group Control — Implementation Plan

**Implements:** `docs/SPEC.md` (approved 2026-12-21, including all assumptions in §15). The spec says *what*; this plan says *how* and *in which order*.
**Executed by:** a coding agent, one phase per prompt (`Read docs/PLAN.md and execute Phase N.`).
**Repo:** `Lab4_SpecToBuild` (its own local git repo). All paths below are relative to it.

Each phase ends at a **checkpoint**: build clean → verify on the running PLC → save solution → commit → tag → short summary → **stop**.
Never start the next phase without being asked.

| Phase | Content | Verifies | Tag |
|---|---|---|---|
| 0 | Preflight (read-only checks) | tools, target, Node, npm | — |
| 1 | PLC project, task, types, GVLs, parameters, command mailbox, test harness | T-7, heartbeat, persistence | `phase-1` |
| 2 | Simulated car drive, S-curve motion profile, g-limit supervision | T-6, MOT-1…6 | `phase-2` |
| 3 | Doors: door FB, simulated door drive, per-floor timing (evil floor) | T-3, T-4, door half of T-14/T-15 | `phase-3` |
| 4 | Car control: car calls, collective selective, load, indicators, Apply configuration | T-2, T-8, T-12 (PLC), T-14/T-15/T-16 (PLC) | `phase-4` |
| 5 | Hall calls, dispatcher (ETA), priority, lanterns | T-1, T-5, T-9, DSP-4/5 | `phase-5` |
| 6 | Penthouse access and express service | T-10 | `phase-6` |
| 7 | Idle parking (zoned spread) | T-11 | `phase-7` |
| 8 | Node.js ADS service (WebSocket, command queue, reconnect) | T-13, WEB-1…5 | `phase-8` |
| 9 | HTML page (shaft, hall panels, car panels, parameters, diagnostics) | WEB-6/7, presenter check | `phase-9` |
| 10 | Evil floor page effects | EVIL-1…5, T-14/T-16 (page) | `phase-10` |
| 11 | Full scenario run T-1…T-16 and spec traceability review | all | `phase-11` |

PLC phases (1–7) each end with an activation and ADS verification. Node and page phases (8–10) don't change the PLC unless a defect is found.

---

## Ground rules for the executing agent

### Workspace CLAUDE.md applies, with these lab-specific overrides
The workspace `CLAUDE.md` (in `Signal Gen Demo Dev`) was written for the Signal Generator demo. Its tool order, PLC conventions, definition of done and boundaries **all apply**. These items differ here:

| Workspace CLAUDE.md says | For this project |
|---|---|
| Solution `SignalGenerator\SignalGenerator.sln` | `Lab4_SpecToBuild\Lab4_SpecToBuild.sln`, TwinCAT project `Lab4_SpecToBuild`, PLC project **`ElevatorPlc`** |
| PlcTask 250 µs | PlcTask **10 ms** (SPEC §15.1) on isolated core 2; base time stays 1 ms |
| Check `<CycleTime>250</CycleTime>` in `SignalGenerator/SignalGenPlc/PlcTask.TcTTO` | Check `<CycleTime>10000</CycleTime>` in `ElevatorPlc/PlcTask.TcTTO` before every activation |
| HMI, `Build-HmiPages.ps1`, hmi-designer | Not used. There's no TwinCAT HMI; the UI is the Node service + HTML page (SPEC §12) |
| ads-mcp for verification | Use the **Node scenario scripts** (SPEC §14, assumption 15) for test verification. ads-mcp is fine for ad hoc reads (it can't write enums; Node can) |
| `Get-TcDte` picks the solution under the module's parent folder | Both solutions are under that folder. Always pass `-Path` with the lab folder: `Save-TcSolution -Dte (Get-TcDte -Path '<lab folder>')` |

### Approvals (presenter must say yes each time)
Activation, PLC start/stop/reset, and any ADS write, **including running a scenario script** (scripts write commands and parameters). Ask once per phase for the set of scripts you'll run, saying what they write and why.

### Stop rules
- Something fails twice the same way: stop and explain. Don't try variations.
- Never change ADS routes, never restart the target, never use `ClearHMI`, `GenerateServerExtension` or `RunPythonCode`.
- If the local ADS connection from Node fails (Phase 0/1), stop and ask. Don't add routes.

### Definition of done (every phase)
1. `plc_build`: 0 errors, no warnings in project code.
2. Verification for the phase passes on the running target, reported with **measured numbers** (a table: requirement / measured / limit / PASS-FAIL).
3. `Save-TcSolution` (with `-Path`, see above), `git add` (check `git status` shows the PLC files), commit `Phase N: <summary>`, tag `phase-N`.
4. Short summary: built, verified, deviations, ideas for later. Then stop.

---

## Architecture (reference for all phases)

### Repo layout
```
Lab4_SpecToBuild/
  Lab4_SpecToBuild.sln / .tsproj
  ElevatorPlc/                 TwinCAT PLC project (created in Phase 1)
  app/                         Node: service + page + tests (one package.json)
    package.json               deps: ads-client (v2), ws. No other runtime deps, no build step
    server.js                  Phase 8
    lib/plc.js                 shared ADS helper (connect, read, write, subscribe, sendCommand with ack)
    public/index.html, app.js, style.css, (sound generated with Web Audio)   Phases 9–10
    tests/run.js               runner: `node tests/run.js T-1 T-6` or `npm test` for all
    tests/scenarios/tNN-*.js   one file per scenario, added in the phase that makes it testable
  docs/SPEC.md, docs/PLAN.md, docs/ADS-API.md (Phase 1, kept current)
```
Add `node_modules/` to `.gitignore` in Phase 1.

### PLC folders and POUs
| Folder | Content |
|---|---|
| `DUTs` | enums and structs |
| `GVLs` | `GVL_Const` (CONSTANT), `GVL_Param` (PERSISTENT), `GVL_Api` (ADS interface) |
| `Interfaces` | `I_CarDrive`, `I_DoorDrive`, `I_FloorDoorTiming`, `I_CarStatus`, `I_CarCommand`, `I_DispatchStrategy`, `I_ParkingStrategy`, `I_AccessControl` |
| `Plant` | `FB_SimCarDrive`, `FB_SimDoorDrive`, `FB_SimLoad` (simulated hardware; the only things a real I/O layer replaces) |
| `Car` | `FB_MotionProfile`, `FB_DoorControl`, `FB_NormalDoorTiming`, `FB_EvilDoorTiming`, `FB_FloorTimingMap`, `FB_CarControl` |
| `Group` | `FB_CallRegistry`, `FB_Dispatcher`, `FB_EtaDispatch`, `FB_ParkingManager`, `FB_ZonedSpreadParking` |
| `Access` | `FB_PinAccess` |
| `Supervision` | `FB_GLimitSupervisor`, `FB_TripRecorder`, `F_SanitizeParams` |
| `Api` | `FB_CommandHandler`, `FB_StatePublisher` |
| `POUs` | `MAIN` (owns all static instances, wires interface refs once at init, calls everything in a fixed order) |

Call order in `MAIN` each cycle: sanitize params → command handler → access control → call registry housekeeping → dispatcher (on its interval) → parking → car controllers (motion + doors) → plant → supervision/recorder → state publisher.

### Constants (`GVL_Const`, `{attribute 'qualified_only'}`, `VAR_GLOBAL CONSTANT`)
`MAX_FLOORS` 64, `NUM_CARS` 4, `EVIL_FLOOR` 13, `EVIL_DOOR_SLOWDOWN` 2, `G_STANDARD` 9.80665, `G_LIMIT_CEILING` 10.0, `PERCENT_FULL_SCALE` 100.0, `MIN_FLOORS` 2, `PIN_LEN` 8, `REASON_LEN` 80, `NO_CAR` 0, `NO_FLOOR` 0, `TICKS_PER_SECOND` 1E7 (task cycle time unit), `ACCEL_EPSILON` (numeric tolerance for the g-limit comparison, e.g. 1E-6 m/s²). Add others as needed; no literals in logic except 0/1 loop bounds.

Cycle time in seconds comes from `TwinCAT_SystemInfoVarList._TaskInfo[GETCURTASKINDEXEX()].CycleTime / GVL_Const.TICKS_PER_SECOND`, read once per cycle in `MAIN` and passed down as `fDt`. Look it up in infosys-search before coding.

### Parameters (`GVL_Param`, `{attribute 'qualified_only'}`, `VAR_GLOBAL PERSISTENT`)
One struct `stParam : ST_Param` plus `nFloorsApplied : INT` (also persistent). Node writes `stParam` fields directly (they're part of the documented API); the PLC sanitizes them every cycle with `F_SanitizeParams` and sets flags in `stState.stDiag`.

| Field | Type | Default | Rule |
|---|---|---|---|
| `nFloors` | INT | 15 | requested value, clamp `MIN_FLOORS..MAX_FLOORS`, takes effect on **Apply** only |
| `nPenthouseFloor` | INT | 10 | 0 or > nFloors disables; takes effect on **Apply** (see Decisions) |
| `sPenthousePin` | STRING(PIN_LEN) | `'1010'` | |
| `tAuthTimeout` | TIME | T#10S | |
| `nPriorityMax` | INT | 5 | ≥ 0 |
| `fPriorityCostWeight` | LREAL (s) | 5.0 | ≥ 0 |
| `tStopPenalty` | TIME | T#10S | *not in spec; ≈ door cycle + levelling* |
| `tReversePenalty` | TIME | T#15S | *not in spec (DSP-2 "a penalty")* |
| `tLoadPenaltyMax` | TIME | T#10S | *not in spec; load penalty rises linearly from 0 at empty to this at full load* |
| `tDispatchInterval` | TIME | T#500MS | ≥ cycle time |
| `tReassignHysteresis` | TIME | T#10S | |
| `tDoorOpen` / `tDoorClose` / `tDwell` | TIME | 2 s / 3 s / 3 s | > 0 |
| `fLevelTolerance` | LREAL (m) | 0.005 | > 0 |
| `tParkDelay` | TIME | T#30S | |
| `fRatedSpeed` | LREAL (m/s) | 2.5 | > 0 |
| `fAccel` | LREAL (m/s²) | 1.0 | > 0 |
| `fJerk` | LREAL (m/s³) | 2.0 | > 0 |
| `fFloorHeight` | LREAL (m) | 3.5 | > 0; change only on Apply |
| `fGLimit` | LREAL (g) | 0.15 | clamp to (0, `G_LIMIT_CEILING`]; out of range → clamped + `bGLimitClamped` flag + counter |
| `fRatedLoad` | LREAL (kg) | 1000 | > 0 |
| `fFullLoadPercent` | LREAL (%) | 80 | 0…100 |

Invalid values (≤ 0 where > 0 is required) are clamped to the default and flagged (`nParamClampCount`, `sLastParamClamp`). Motion parameters changed during a trip take effect at the next trip.

### ADS interface (`GVL_Api`, `{attribute 'qualified_only'}`) — the only things Node touches (ARC-7)
| Variable | Direction | Content |
|---|---|---|
| `GVL_Param.stParam` | Node writes | parameters above |
| `GVL_Api.stCmd : ST_Command` | Node writes | mailbox: `nSeq UDINT`, `eCmd E_CommandType`, `nCar INT`, `nFloor INT`, `eDir E_Direction`, `fValue LREAL`, `sText STRING(PIN_LEN)` |
| `GVL_Api.stAck : ST_CommandAck` | PLC writes | `nSeq` (last processed), `eResult E_CommandResult` (Accepted/Rejected), `sReason STRING(REASON_LEN)` |
| `GVL_Api.stState : ST_SystemState` | PLC writes | `nHeartbeat`, `nConfigRevision`, `nFloorsActive`, `nPenthouseActive`, `aCar[1..NUM_CARS] OF ST_CarState`, `aHall[1..MAX_FLOORS] OF ST_HallState`, `stDiag : ST_Diagnostics` |

**Command handshake (WEB-3):** Node writes the whole `stCmd` struct in one ADS write with `nSeq = last + 1`. The PLC processes a command only when `stCmd.nSeq <> stAck.nSeq`, then sets `stAck`. Node waits for `stAck.nSeq = nSeq` before sending the next one; on timeout it rewrites the **same** `nSeq` (a duplicate is ignored), so a press is never lost or applied twice. Node serializes commands in one queue.

`E_CommandType` (stable values, add only at the end): `None, HallCall, CarCall, DoorOpenPress, DoorOpenRelease, DoorClose, SetObstruction, SetLoad, EnterPin, ApplyConfig, ResetDiagnostics, SimPlaceCar, TestMoveCar`.
- `EnterPin`: `nCar` 1..NUM_CARS = car panel, `nCar` = 0 → penthouse hall panel.
- `SimPlaceCar`: simulation only, puts an idle car with closed doors at a floor (for repeatable test setup). Rejected otherwise.
- `TestMoveCar`: Phases 2–3 only, moves a car to a floor without call logic. **Removed in Phase 4** (value stays reserved, rejected with a reason).

`ST_CarState`: `nFloor` (IND-5), `fPosition` m, `fVelocity`, `fAccel`, `eDirection`, `eCarState`, `eDoorState`, `fDoorPosition` 0…1, `bDoorCreak`, `fLoadKg`, `bFullLoad`, `bOverload`, `bObstructed`, `bExpress`, `nParkTarget`, `aCarCall[1..MAX_FLOORS] OF BOOL`, `bAuthorised`, `nEvilArrivalCount UDINT`, `stLastTrip : ST_TripRecord`.
`ST_TripRecord` (from `FB_TripRecorder`, this is what tests read so they don't depend on ADS sample rates): `nTripCount`, `fPeakVelocity`, `fPeakAccel` (|a|), `fPeakJerk`, `fLevelError` (m, signed), `fTripTime`, `fDoorOpenTime`, `fDoorCloseTime`, `fDwellTime`, `nStartFloor`, `nStopFloor`.
`ST_HallState`: `stUp`/`stDown : ST_HallCall` (`bLamp`, `nPriority`, `nAssignedCar`, `bAuthorised`), `aLantern[1..NUM_CARS] OF E_Direction`, `aChimeCount[1..NUM_CARS] OF UDINT`. Position indicators (IND-1) are the same for every floor, so the page draws them from `aCar[]`.
`ST_Diagnostics`: `nGLimitViolations`, `bGLimitClamped`, `nParamClampCount`, `sLastParamClamp`, `nRejectedCommands`, `sLastRejectReason`, `nWrongPinCount`, `nAuthTimeouts`, `fActiveAccelLimit`.

Document all of this in `docs/ADS-API.md` (Phase 1) and keep it current every phase.

### Enums (`{attribute 'qualified_only'}`, `{attribute 'strict'}`, explicit values)
`E_Direction` (None, Up, Down), `E_DoorState` (Closed, Opening, Open, Closing), `E_CarState` (Idle, Moving, Stopping, AtFloor, Parking), `E_CommandType`, `E_CommandResult` (None, Accepted, Rejected), `E_HallDir` (Up, Down — used as array index).

### Interfaces (small, one short comment per member)
Create members with `Add-TcPlcMember` (sysman can't), fill bodies with `plc_write_code`.
| Interface | Members (indicative) | Implementations |
|---|---|---|
| `I_CarDrive` | `M_SetSetpoint(fPos, fVel, fAcc)`, props `Position`, `Velocity`, `Acceleration` (GET) | `FB_SimCarDrive` (ideal follower, acceleration by finite difference of velocity) |
| `I_DoorDrive` | `M_Open(fSpeed)`, `M_Close(fSpeed)`, `M_Stop()`, props `Position` 0…1, `FullyOpen`, `FullyClosed`, `Obstructed` | `FB_SimDoorDrive` (obstruction is a sim input) |
| `I_FloorDoorTiming` | props `OpenTimeFactor` (LREAL), `Creak` (BOOL) | `FB_NormalDoorTiming` (1, FALSE), `FB_EvilDoorTiming` (`EVIL_DOOR_SLOWDOWN`, TRUE) |
| `I_CarStatus` | read-only: floor, position, direction, state, door state, load flags, express, `M_PlannedStops(nFromFloor, nToFloor, eDir)`, `M_CommittedStopFloor` (DSP-4), `M_IsEligibleForHall` | `FB_CarControl` |
| `I_CarCommand` | `M_AssignHall(nFloor, eDir)`, `M_UnassignHall(nFloor, eDir)`, `M_Park(nFloor)`, `M_CancelPark()` — no door access | `FB_CarControl` |
| `I_DispatchStrategy` | `M_Cost(itfCar : I_CarStatus, nFloor, eDir, nPriority) : LREAL` (seconds) | `FB_EtaDispatch` |
| `I_ParkingStrategy` | `M_Targets(nFloors, nPenthouse, aCarFloor, aCandidate) → aTarget` | `FB_ZonedSpreadParking` |
| `I_AccessControl` | `M_Authorise(nPanel, sPin) : BOOL`, `M_IsAuthorised(nPanel)`, `M_Consume(nPanel)`, `M_Cyclic(fDt)` | `FB_PinAccess` |

`FB_DoorControl` takes an `I_FloorDoorTiming` input chosen by `FB_FloorTimingMap` for the car's current floor (EVIL-7). The door FB contains **no** floor-13 logic; `EVIL_FLOOR` appears only in `FB_FloorTimingMap` (and the evil-arrival event in `FB_CarControl`).

### Decisions this plan adds (flag them to the presenter if they matter)
1. Three cost parameters not named in the spec: `tStopPenalty` 10 s, `tReversePenalty` 15 s, `tLoadPenaltyMax` 10 s.
2. `nPenthouseFloor` and `fFloorHeight` take effect on **Apply configuration**, like `nFloors`, so the floor layout never changes under a moving car.
3. Two simulation/test commands: `SimPlaceCar` (kept) and `TestMoveCar` (Phases 2–3 only).
4. `FB_TripRecorder` measures peaks and durations in the PLC every cycle; scenario tests read it rather than sampling over ADS.
5. Express down (PH-5): only cars with no registered car calls are eligible for an authorised penthouse hall call.
6. Overload (LOAD-3) blocks departure; if doors are closing when overload is set, they reopen. A car already moving finishes its trip.
7. Door Open held while the page disconnects: the service sends `DoorOpenRelease` for any held button on WebSocket close.

---

## Phase 0 — Preflight (read-only, no approval needed)

**Prompt:** `Read docs/PLAN.md and execute Phase 0.`

1. sysman `list_projects`: `Lab4_SpecToBuild` is open, no PLC project yet.
2. sysman `get_system_status` and `read_treeitem TIRS` (query `CPU`): record the state, the isolated cores and the base time. Expected (checked 2026-12-21): 4 cores, cores 2–3 isolated, runtime on core 2, base time 1 ms, target in Run with only the I/O idle task. **Activating this project in Phase 1 replaces whatever configuration the target is running now**; mention this to the presenter.
3. `node --version` (expected v22), `npm view ads-client version` and `npm view ws version` (registry reachable?). If npm can't reach the registry, stop and ask.
4. `git status` is clean apart from `docs/`.
5. Report, don't change anything, don't commit.

---

## Phase 1 — Foundation: project, task, types, parameters, mailbox, harness

**Prompt:** `Read docs/PLAN.md and execute Phase 1.`

### 1.1 PLC project and task
- sysman `create_plc_project` **`ElevatorPlc`** (standard PLC project). Set `PlcProjectDef.BootProjectAutostart` = `true` with `write_treeitem` on the PLC node (find it with `find_treeitems`).
- PlcTask on core 2 at 10 ms, through the settings channel (times in 100 ns):
  1. Real-Time item `TIRS`: leave the base time (1 ms) and core as they are if Phase 0 confirmed core 2 is isolated and used.
  2. `PlcTask` under `TIRT`: `info` = `{"ItemSettings": {"affinity": 4, "cycletime": 100000}}` (affinity mask 4 = core 2).
  3. `read_treeitem` to confirm, `Save-TcSolution`, then check `<CycleTime>10000</CycleTime>` in `ElevatorPlc/PlcTask.TcTTO`.
- Folders as in the Architecture section. `MAIN` stays in `POUs`.

### 1.2 Types, GVLs, sanitizer, command handler
- All enums and structs from the Architecture section (fields that later phases fill can exist now with defaults).
- `GVL_Const`, `GVL_Param` (persistent, defaults as in the table), `GVL_Api`.
- `F_SanitizeParams` (clamping + flags, MOT-3).
- `FB_CommandHandler`: mailbox handshake; for now implements `ApplyConfig` (always accepted in this phase: copies `nFloors`/`nPenthouseFloor`/`fFloorHeight` to the applied values, increments `nConfigRevision`) and `ResetDiagnostics`. Every other command → Rejected, reason `not implemented yet`, `nRejectedCommands` + 1.
- `FB_StatePublisher`: heartbeat, `nFloorsActive`, diagnostics.
- At startup, `nFloorsActive := GVL_Param.nFloorsApplied` (or the default if it's 0).

### 1.3 Node harness
- `app/package.json` (`"type": "commonjs"`, deps `ads-client`, `ws`), `npm install`, `.gitignore` += `node_modules/`.
- `app/lib/plc.js`: connect to the local router (`targetAmsNetId: 'localhost'`, `targetAdsPort: 851`), `read`, `write`, `subscribe`, `sendCommand(cmd)` → resolves with the ack, `waitFor(fn, timeoutMs)`. Check the ads-client v2 API in its README; don't guess.
- `app/tests/run.js` + `tests/scenarios/t07-glimit-clamp.js`. Output format for every test: a table of `check | measured | expected | PASS/FAIL`, exit code ≠ 0 on any FAIL.
- `docs/ADS-API.md`.

### 1.4 Verify (ask for approval: activation, PLC start, the scripts and what they write)
- `plc_build` clean → check TcTTO → activate (log the IDE out first if it's logged in) → PLC running.
- Heartbeat increases at 100 per second ± 1 % (read twice, 10 s apart).
- **T-7:** write `fGLimit = 12` → reads back 10, `bGLimitClamped` TRUE, clamp counter + 1. Also write `0` and `-1` → clamped, flagged.
- Command handshake: send the same `nSeq` twice → applied once; unknown command → Rejected with reason.
- Persistence (CFG-6): write `fRatedSpeed = 2.4`, stop and start the PLC (approval), read 2.4, restore 2.5.

---

## Phase 2 — Car drive, motion profile, g-limit supervision

**Prompt:** `Read docs/PLAN.md and execute Phase 2.`

- `I_CarDrive`, `FB_SimCarDrive` (follows setpoints exactly; computes acceleration from the velocity change per cycle; that's the value the supervisor checks).
- `FB_MotionProfile`: jerk-limited (S-curve) point-to-point move along the shaft, inputs target position, `fRatedSpeed`, `fAccelLimit = MIN(fAccel, fGLimit × G_STANDARD)`, `fJerk`, `fDt`; outputs setpoint pos/vel/acc, `bDone`, `bDecelerating`, `M_StoppingPosition()` (where the car would stop if it began braking now: needed by car control to decide whether a new stop is still reachable, and by DSP-4).
  - Must handle short trips where full speed or full acceleration is never reached (1 floor = 3.5 m).
  - Must arrive within `fLevelTolerance` with v = 0, a = 0 and **never** exceed the acceleration limit, including the discrete 10 ms steps. Plan the braking point from the jerk-limited stopping distance; finish with a bounded final correction if needed, but never by jumping position more than `fLevelTolerance`.
  - Look up whether a Beckhoff library function fits (infosys-search) before writing your own; NC/Motion libraries are out (they need axes and licences).
- `FB_GLimitSupervisor`: every cycle, |a| > `fActiveAccelLimit + ACCEL_EPSILON` → `nGLimitViolations` + 1.
- `FB_TripRecorder` (per car): peaks, level error, trip time.
- `TestMoveCar` command (car, floor) wired straight to the profile (rejects if moving).
- Scenario scripts: `t06-glimit.js` plus a motion test `t00-motion.js`.

**Verify (approval):** activate, then for car 1:
| Trip | Expect |
|---|---|
| 1 → 15 (49 m) | peak v = 2.5 ± 0.01 m/s, peak |a| ≤ 1.0, peak |jerk| ≤ 2.0 (+ discretization margin, report it), |level error| ≤ 5 mm |
| 15 → 14, 7 → 8 (one floor) | v never reaches 2.5, limits held, level error ≤ 5 mm |
| T-6: `fGLimit = 0.05` then 1 → 15 | peak |a| ≤ 0.49 m/s²; violations = 0 in both runs |
| Same trip with car load 850 kg (MOT-5, once `SetLoad` exists → re-run in Phase 4) | identical peaks |
Report trip times too (sanity: 1 → 15 at defaults ≈ 22–24 s).

---

## Phase 3 — Doors and per-floor timing

**Prompt:** `Read docs/PLAN.md and execute Phase 3.`

- `I_DoorDrive`, `FB_SimDoorDrive` (position 0…1, speed = 1 / time; obstruction input).
- `I_FloorDoorTiming`, `FB_NormalDoorTiming`, `FB_EvilDoorTiming`, `FB_FloorTimingMap` (array of interface refs `[1..MAX_FLOORS]`, rebuilt on Apply; floor `EVIL_FLOOR` gets the evil instance only if it's ≤ `nFloorsActive`).
- `FB_DoorControl`: states DOOR-1; Door Open (press/hold/release), Door Close, obstruction (beats Door Close), overload hold-open input, interlock outputs (`bClosedAndLocked` for motion; opening allowed only when stopped within `fLevelTolerance`). Opening time = `tDoorOpen × itfTiming.OpenTimeFactor`, closing time unchanged.
- In this phase, after a `TestMoveCar` arrival the doors run one open/dwell/close cycle; `TestMoveCar` is refused unless doors are closed.
- Commands: `DoorOpenPress/Release`, `DoorClose`, `SetObstruction` (fValue 0/1). Rejected while moving (DOOR-3/4) with a reason.
- Trip recorder: door open/close/dwell durations.
- Scripts: `t03-door-close.js`, `t04-obstruction.js`, `t14-evil-doors.js` (PLC part), `t15-normal-doors.js`.

**Verify (approval):** T-3 (dwell measured < `tDwell`, closing starts within one cycle of the command), T-4 (doors reopen; Door Close rejected/ignored while obstructed), floor 13 opening ≈ 4.0 s and closing 3.0 s, floor 12 and 14 opening 2.0 s, Door Open during closing reverses at 13 too. Interlock: a `TestMoveCar` while doors aren't closed is refused.

---

## Phase 4 — Car control, car calls, load, indicators, Apply configuration

**Prompt:** `Read docs/PLAN.md and execute Phase 4.`

- `FB_CallRegistry` (car-call part): register/clear, CALL-3, CALL-5 (car call for the current floor with doors not closed → Door Open).
- `I_CarStatus`, `I_CarCommand`, `FB_CarControl`: collective selective (CALL-6), stop decision using `M_StoppingPosition`, door cycle at each stop, call cleared when doors open (CALL-4), idle with doors closed (DOOR-6), IND-5 floor logic, direction output.
- Evil-arrival event (EVIL-2): `nEvilArrivalCount` + 1 when the car stops at `EVIL_FLOOR` and doors **start** opening; never on parking moves.
- Load: `FB_SimLoad`, `SetLoad` command; full-load and overload flags; overload blocks departure, holds doors open, ignores Door Close (LOAD-3).
- `ApplyConfig` now enforces CFG-3: accepted only if every car is Idle with doors closed, else Rejected with the reason (e.g. `car 2 moving`). On accept: clear all calls, clamp car positions to the new top floor (place cars above it at the top floor), rebuild the timing map, `nConfigRevision` + 1.
- `SimPlaceCar` command. Remove `TestMoveCar` (reject with `removed`). Update the Phase 2/3 scripts to use car calls or `SimPlaceCar`.
- Scripts: `t02-door-reverse.js`, `t08-overload.js`, `t12-apply-config.js` (PLC part), `t14…`, `t15…`, `t16-no-evil-floor.js` (PLC part), plus a collective-selective test (car at 1, calls 7, 3, 5 → stops 3, 5, 7 in that order).

**Verify (approval):** the scripts above, MOT-5 re-run with 850 kg (peaks identical to empty), T-14 counter +1 exactly once per arrival and reported floor = 13, T-15 no event, T-16 with nFloors = 12 (Apply) → no event possible, car call 13 rejected, then Apply 15 again.

---

## Phase 5 — Hall calls, dispatcher, priority, lanterns

**Prompt:** `Read docs/PLAN.md and execute Phase 5.`

- `FB_CallRegistry` hall part: CALL-1 (no Up at top, no Down at 1 → rejected), priority (PRI-1, PRI-3).
- `I_DispatchStrategy`, `FB_EtaDispatch`: cost = travel time (from the motion parameters, using a closed-form trip-time estimate) + `tStopPenalty` × planned stops before the call + reverse penalty + load penalty − `nPriority × fPriorityCostWeight` (DSP-2).
- `FB_Dispatcher`: eligibility (DSP-3), assignment every `tDispatchInterval`, hysteresis and deceleration lock (DSP-4), unassigned retry (DSP-5). The dispatcher only uses `I_CarStatus` and `I_CarCommand` (ARC-4).
- `FB_CarControl` serves assigned hall calls; on arrival shows the lantern in the call's direction for that car, increments the chime counter, clears the call (CALL-4, IND-2). Full-load cars pass hall calls.
- Scripts: `t01-hall-call.js`, `t05-priority.js`, `t09-full-load.js`, plus `dsp-unassigned.js` (all cars ≥ 80 % → call stays unassigned, then assigned once one car is unloaded) and `dsp-hysteresis.js`.

**Verify (approval):** T-1 (nearest car by `SimPlaceCar` setup, lantern Up, lamp cleared), T-5 (two equal calls, the one pressed 5× served first; peak speed = 2.5 ± 0.01), T-9, DSP-4/5 measured (report assignment changes and when).

---

## Phase 6 — Penthouse access and express service

**Prompt:** `Read docs/PLAN.md and execute Phase 6.`

- `I_AccessControl`, `FB_PinAccess`: `EnterPin` command; panel ids 1…NUM_CARS (car) and 0 (penthouse hall); valid for one call or `tAuthTimeout`; wrong PIN → Rejected + `nWrongPinCount`.
- Registry: penthouse car call and penthouse hall calls accepted only with a valid authorisation, which they consume (PH-1/2). Disabled when the penthouse is 0 or > nFloors (CFG-5).
- `FB_CarControl` express up (PH-4) and express down (PH-5); dispatcher treats express cars as ineligible. No floor-specific logic outside the penthouse number.
- Script: `t10-penthouse.js` (no PIN / wrong PIN / correct PIN; with intermediate hall calls registered on the way, verify none are served by that car and its stops = only PH), plus timeout test.

**Verify (approval):** T-10, auth expires after 10 s ± one cycle, express-down car makes no intermediate stops.

---

## Phase 7 — Idle parking

**Prompt:** `Read docs/PLAN.md and execute Phase 7.`

- `I_ParkingStrategy`, `FB_ZonedSpreadParking`: parking floors = lobby + floors spread evenly over 2…nFloors, skipping the penthouse (move to the nearest non-PH floor), sharing floors when nFloors < NUM_CARS (PARK-2).
- `FB_ParkingManager`: candidates after `tParkDelay` (PARK-1), minimal total travel assignment by enumerating permutations of candidates over free floors (iterative, no recursion; NUM_CARS! is fine for 4, document the limit), cars already on a parking floor stay (PARK-3), park move without doors, cancelled on assignment (PARK-4).
- Script: `t11-parking.js` (Apply nFloors = 10, cars placed with `SimPlaceCar`, set `tParkDelay` = 5 s for the test and restore 30 s afterwards).

**Verify (approval):** T-11 (report each car's floor; lobby included, PH never, doors closed, no evil event during parking), PARK-4 (hall call during a park move → move cancelled, car serves the call).

---

## Phase 8 — Node.js ADS service

**Prompt:** `Read docs/PLAN.md and execute Phase 8.`

- `app/server.js`: HTTP static server for `public/` + WebSocket (`ws`) on `127.0.0.1:8080` (WEB-4; port from env `PORT`).
- ADS: subscribe to `GVL_Api.stState` and `GVL_Param.stParam` (on-change notifications, ~50–100 ms), push to all clients as JSON (`{type:'state', …}`, `{type:'params', …}`, `{type:'connection', connected}`).
- Commands from clients go into the single serialized queue in `lib/plc.js` (handshake above); the ack goes back to the sender (`{type:'ack', id, result, reason}`). Parameter writes validated for type, then written; the PLC still sanitizes.
- Reconnect (WEB-5): on connection loss, notify clients, retry with backoff, re-subscribe; read `nConfigRevision` and resend full state after reconnect. Release held Door Open buttons on WebSocket close.
- A minimal placeholder `public/index.html` that prints the connection status and raw state, so the service can be checked before Phase 9.
- Script `t13-reconnect.js`: a WebSocket client that watches status while the presenter stops and restarts the PLC (or the agent does, with approval); expect `connected:false` then `true` and fresh state without restarting the service.

**Verify (approval):** T-13; a command sent through WebSocket is acked; 100 rapid hall-call presses through WebSocket → priority ends at `nPriorityMax`, no lost or doubled commands (compare sent vs `nSeq`).

---

## Phase 9 — HTML page

**Prompt:** `Read docs/PLAN.md and execute Phase 9.`

Vanilla HTML/CSS/JS, no framework, no build step (WEB-2). One page, built from the state:
- **Shaft view:** one column per car, floor bands, car moving from `fPosition`, door state, direction; PH label (IND-4).
- **Hall panels:** per floor Up/Down buttons with lamps and priority badge (PRI-4), position indicators for all cars (IND-1), lanterns; PIN entry on the PH hall panel.
- **Car panels:** floor buttons, Door Open (press-and-hold → press/release commands), Door Close, PIN entry, load slider, obstruction toggle, status (floor, direction, door state, full/overload, express, creak).
- **Parameter panel:** all `stParam` fields with units, Apply configuration button showing the ack reason.
- **Diagnostics:** g-limit violations, clamp flags, rejected commands with last reason, wrong PINs.
- Controls disabled while disconnected (WEB-5). Rebuilds on `nConfigRevision` change; layout works for 2 and 64 floors (scrollable shaft, compact hall panel list) (WEB-7).

**Verify:** `node --check` on all JS, server serves the page (HTTP 200), WebSocket smoke test. Then the **presenter** checks in a browser with this checklist (the agent writes it into the summary): car moves on a car call; hall call lamp + priority; lantern on arrival; Door Open hold; obstruction toggle; overload indicator; wrong PIN shown; Apply 2, 15, 64 floors redraws; disconnect shows and disables controls.

---

## Phase 10 — Evil floor page effects

**Prompt:** `Read docs/PLAN.md and execute Phase 10.`

Page only; the PLC already provides the floor, `nEvilArrivalCount` and `bDoorCreak`.
- EVIL-1: floor 13 hall panel and shaft band red with animated CSS flames; `13` car buttons red; car glows red while at floor 13.
- EVIL-2/3: detect a counter increase per car (remember the last seen value; on (re)connect adopt the current value without firing, so nothing replays). Show `666` on that car's indicator and the floor 13 hall indicator for 2 s with flicker, then `13`.
- EVIL-4: sound toggle (off by default); laugh/creak **generated with the Web Audio API** (no copyrighted clip, SPEC §15.19).
- EVIL-5: "Welcome to Floor 13… you may never leave" 3 s, then "Just kidding! 😈" 2 s on the car panel.
- EVIL-6: creak indicator while `bDoorCreak` and opening.
- None of it exists when `nFloorsActive` < 13 (T-16).

**Verify:** run `t14` and `t16` again (PLC side), then presenter checklist: flames, red buttons, 666 + message on arrival, sound only after the toggle, no effects with 12 floors, no replay after page reload.

---

## Phase 11 — Full scenario run and traceability

**Prompt:** `Read docs/PLAN.md and execute Phase 11.`

- `npm test` runs T-1…T-16 (T-13 needs the PLC restart approval; skip it with a flag if not approved, and say so). Each test leaves the system in a known state (calls cleared, default params restored, cars idle).
- Write `docs/VERIFICATION.md`: the result table of the run (measured values), date, PLC build.
- Traceability: every spec ID (CFG, CALL, PRI, PH, DSP, DOOR, PARK, MOT, LOAD, IND, EVIL, WEB, ARC, T) → POU/file and test, with gaps listed. Code review against ARC-1…6 and the PLC conventions (no `__NEW`, every interface ref checked `<> 0`, no magic numbers, `EVIL_FLOOR` used only in `FB_FloorTimingMap` and the evil-arrival event).
- Fix only defects found by the run; anything larger goes into the summary as a follow-up.

---

## Risks to watch
| Risk | Mitigation |
|---|---|
| S-curve levelling within 5 mm at 10 ms cycle | Phase 2 is dedicated to it; the trip recorder reports the level error of every trip. If it fails twice the same way, stop and discuss (e.g. a shorter task cycle). |
| Node can't reach the local ADS router | Checked in Phase 1; stop and ask rather than touching routes. |
| `plc_write_code` edits only in memory | `Save-TcSolution -Dte (Get-TcDte -Path <lab>)` before every commit; check `git status` shows the changed `.TcPOU` files. |
| Stale `PlcTask.TcTTO` cycle time fails activation | Check `<CycleTime>10000</CycleTime>` before every activation. |
| Old persistent data after type changes | Persistent struct layout changes can reset or mismatch values. After changing `ST_Param`, read the parameters back after activation and restore defaults if needed (report it). |
| Large `stState` notification (64 floors) | One struct subscription, on-change, ≥ 50 ms; measure the payload size in Phase 8. |
