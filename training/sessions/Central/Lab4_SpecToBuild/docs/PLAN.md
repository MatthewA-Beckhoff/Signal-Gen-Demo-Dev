# Elevator Group Control: Implementation Plan

**Implements:** `docs/SPEC.md` v0.2. The spec says *what*, this plan says *how* and *in which order*.
**Status:** Draft v0.1 (2026-12-02), awaiting review. The open points at the end need answers before the phases they affect.
**Executed by:** Claude Code, one phase per prompt. Each phase ends at a checkpoint and Claude stops there.

## Environment (checked 2026-12-02, read only)

| Item | Found |
|---|---|
| IDE | TcXaeShell has `Lab4_SpecToBuild` open, the only project. No PLC project yet |
| Target | Local, AMS Net ID `169.254.2.174.1.1`, state **Config** (nothing running) |
| Real-time | 4 CPUs, cores **2 and 3 isolated**. Runtime is currently on core 0, base time 1 ms |
| ADS router loopback | `127.0.0.1:48898` accepts connections, so the bridge needs no registry change |
| Node | Node 22.23.4, npm 10.9.9. `ads-client` 2.2.0 exists on npm |
| Tools | sysman-mcp, ads-mcp, infosys-search. TcXaeMgmt 7.0.208 installed (ADS fallback) |

## Phases

| Phase | Content | Verified on the running PLC by | Tag |
|---|---|---|---|
| 0 | Lab setup: lab `CLAUDE.md`, `scripts/TcAutomation.psm1`, git hygiene | (no PLC) module loads, finds the IDE | `phase-0` |
| 1 | PLC scaffold, 1 ms task, simulated plant (clock, button, hoist, door) | Hoist 1→13 time, peak speed, levelling. Door times. Tap release | `phase-1` |
| 2 | Cars with car calls and a basic door cycle, `I_CarStatus`, safety monitor (1–3), test probe | Car call 1→13, stop order, dwell, 0 violations | `phase-2` |
| 3 | Door controller complete: Door Open, Door Close, obstruction, nudging | Door rows of SPEC §11 | `phase-3` |
| 4 | Group control: hall buttons, registry, ETA dispatcher, directional collective, availability | Dispatch test, reassignment, invariant 4 | `phase-4` |
| 5 | Parking, out of service, traffic statistics, system status struct (§9) | Parking and out-of-service tests | `phase-5` |
| 6 | Scenario runner and full PLC acceptance | SPEC §11.1–11.4 results table | `phase-6` |
| 7 | Node.js bridge (`ui/server.js`) | API smoke test, hold watchdog, reconnect | `phase-7` |
| 8 | HTML control page (`ui/index.html`) incl. the evil floor | SPEC §11.5–11.6 | `phase-8` |
| 9 | Final acceptance and handover | All of SPEC §11 on a fresh activation | `phase-9` |

In the 90-minute lab, expect to reach the end of Phase 1. Every later phase stands on its own and can be picked up from the docs in a fresh session.

---

## Rules for every phase

### Checkpoint (end of every phase)

1. `plc_build`, then `plc_errorlist`: 0 errors, 0 warnings in project code.
2. The phase's verification ran on the target. Report measured numbers in a table, not expectations.
3. `Import-Module ./scripts/TcAutomation.psm1; Save-TcSolution` (`plc_write_code` only changes the IDE's memory).
4. `git add -A`, `git commit -m "Phase N: <summary>"`, `git tag phase-N`.
5. Short summary: what was built, what was measured, what is open. Ideas for later go here, not into code. Then stop.

### Before every activation

1. If the IDE is logged in: `Exit-TcPlcOnline`.
2. The PLC node has `PlcProjectDef.BootProjectAutostart = true` (`read_treeitem`).
3. `ElevatorPlc/PlcTask.TcTTO` has `<CycleTime>1000</CycleTime>` (µs). A stale value fails activation while `plc_build` still passes. Fixing it by hand is approved if the MCP route can't.
4. Ask the presenter for approval and say why. Then sysman `activate` with `restart_in_run: true`, and start the PLC if needed (also approved).
5. Afterwards open a new ADS session (the old one caches symbols) and check the task's exceed counter.

### Who does what

| Need | Tool |
|---|---|
| POUs, DUTs, GVLs, code, build, error list, activation, PLC start/stop | sysman-mcp |
| Interfaces, interface members, properties, FB methods sysman can't create | `scripts/TcAutomation.psm1` (`Add-TcPlcInterface`, `Add-TcPlcMember`), then `plc_write_code` |
| Read/write PLC variables | ads-mcp. Fallback: TcXaeMgmt from a temp script run with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>` |
| Beckhoff API questions | infosys-search before guessing |
| Tree paths | `find_treeitems` / `plc_structure`, never guessed |

ADS writes don't need approval (SPEC §12.5). Activation and PLC start/stop/reset do, every time.

---

## Design decisions that apply to all phases

### Folders in `ElevatorPlc`

`DUTs`, `GVLs`, `Interfaces`, `Plant` (simulated FBs), `Car`, `Group`, `Core`, `Test`. `MAIN` stays in `POUs`.

### Execution order inside `FB_ElevatorSystem` (one cycle)

1. `fbClock`: `fDtSim := task dt × fTimeScale` (time scale clamped to 1…10). Task dt from `_TaskInfo[GETCURTASKINDEXEX()].CycleTime`.
2. `fbScenario` (test only): writes the same `GVL_Sim` inputs that ADS and the HTML page write.
3. Buttons: every `FB_SimButton` reads its `GVL_Sim` input, makes the press edge, releases a Tap after 200 ms of sim time.
4. Plant: every `FB_SimHoist` and `FB_SimDoor` integrates the commands it got in the previous cycle.
5. Cars: `aCars[i]` read buttons and the out-of-service key, update the stop plan, run the door controller, command door and hoist, clear served calls, update availability.
6. `fbHallCalls`: registers new hall presses and lights their lamps.
7. `fbDispatcher`: takes back calls from unavailable cars, then assigns every unassigned call.
8. `fbMonitor`, `fbStats`, `fbProbe` (test only), then copy into `GVL_Status.stStatus`.

This order gives the SPEC's timing guarantees: a Door Open press in cycle k commands the door in cycle k and the door reverses in cycle k+1 (≤ 2 cycles). A car that turns unavailable in step 5 loses its hall calls in step 7 of the same cycle, before the monitor checks invariant 4.

### Plant model

- Positions are metres from floor 1 level internally (`F_FloorPosition(n) = (n − 1) × fFLOOR_HEIGHT`). The status shows mm.
- `FB_SimHoist` is an online trapezoid profile generator. It decelerates when the distance to go reaches `v² / 2a`. It accepts a new target while moving, and stops first if the new target is behind it. On the last step it lands exactly on the target. At time scale 10 a car moves 16 mm per cycle, more than the ±5 mm tolerance, so it must not rely on catching the target.
- Check: 1→13 is 42 m, so 1.6 s accelerating, 24.65 s cruising and 1.6 s braking = **27.85 s**, which matches SPEC §11.
- `FB_SimDoor`: position 0…100 %, 50 %/s (25 %/s when nudging). Closed and locked = position 0 with no open command. The obstruction input (light curtain) belongs to the door.

### Stop plan and ETA (`FB_StopPlan`)

- It holds car calls only. It never copies hall calls: it asks `I_HallCalls` live which calls are assigned to its car. So a call can't be in two cars' plans, and invariant 4's "at most one car" holds by construction.
- Next stop: the nearest floor in the travel direction that lies beyond `position + stopping distance` and meets one of the three stop rules in SPEC §5.2. The turnaround point is the farthest stop in the current direction.
- `EstimateArrival(nFloor, eDir)` walks the sweep from the car's position: stops ahead, turnaround, stops back, until the car would be at `nFloor` going `eDir`. Each segment takes `d/v + v/a` (or `2·√(d/a)` when the car can't reach rated speed). Each committed stop on the way adds open + dwell + close. A stopped car also adds its remaining door time. A coincident call costs 0. A moving car's first segment uses the rest-to-rest formula, which is slightly pessimistic; the code says so.
- Dispatcher tie: costs within 1 ms count as equal, then fewer committed stops wins, then the lower car index.

### Data types and globals (created in Phase 1, extended later)

| Name | Content |
|---|---|
| `E_Direction` | None, Up, Down |
| `E_CarState` | Idle, Moving, Parking, AtFloor, OutOfService |
| `E_DoorState` | Closed, Opening, Open, Closing, Nudging |
| `E_FloorTheme` | Normal, Evil |
| `E_Violation` | None, MovingDoorsOpen, DoorsOpenNotLevel, OutOfRange, Overspeed, HallCallAssignment |
| `GVL_Param` (`CONSTANT`) | `nFLOORS 13`, `nCARS 2`, `nLOBBY 1`, `fFLOOR_HEIGHT 3.5`, `fRATED_SPEED 1.6`, `fACCEL 1.0`, `fLEVEL_TOL 0.005`, `fDOOR_OPEN_TIME 2.0`, `fDOOR_CLOSE_TIME 2.0`, `fDWELL_HALL 3.0`, `fDWELL_CAR 2.0`, `fMIN_OPEN_TIME 1.0`, `fNUDGE_DELAY 20.0`, `fNUDGE_SPEED_FACTOR 0.5`, `fREASSIGN_DELAY 10.0`, `fPARK_DELAY 10.0`, `fTAP_TIME 0.2`, `fTIME_SCALE_MIN 1.0`, `fTIME_SCALE_MAX 10.0`, `fSPEED_TOL 0.001`, `aFLOOR_LABEL` ("1"…"13"), `aFLOOR_THEME` (floor 13 Evil) |
| `ST_ButtonInput` | `bTap`, `bHold` |
| `ST_CarInputs` | `aFloor : ARRAY[1..nFLOORS] OF ST_ButtonInput`, `stDoorOpen`, `stDoorClose`, `bObstruction`, `bOutOfService` |
| `GVL_Sim` | `fTimeScale : LREAL := 1`, `aHallUp`, `aHallDown : ARRAY[1..nFLOORS] OF ST_ButtonInput` (top Up and bottom Down don't exist and are ignored), `aCar : ARRAY[1..nCARS] OF ST_CarInputs` |
| `GVL_Status` | `stStatus : ST_SystemStatus` (Phase 5; the bridge reads it in one ADS read) |
| `GVL_Test` | Probe results, scenario commands and results, `bResetViolations` |

All inputs are BOOL, INT or LREAL (ads-mcp can't write enums). Enums appear only in read-only status. No `PERSISTENT` variables.

---

## Phase 0: Lab setup (no PLC code)

**Prompt:** `Read docs/PLAN.md and execute Phase 0.`

1. Write a lab-specific `CLAUDE.md` in the lab root. Claude Code also loads the parent folder's `CLAUDE.md`, which describes the Signal Generator demo (250 µs task, TwinCAT HMI, ADS writes need approval, other paths). The lab file must say plainly that it takes precedence in this folder. Contents: purpose, pointers to SPEC and PLAN, the tool table above, PLC conventions (SPEC §8), the approval rules, the activation checklist, definition of done, and the known pitfalls (`PlcTask.TcTTO`, `BootProjectAutostart`, enums over ADS, a new ADS session after activation, `Save-TcSolution` before commits).
2. Copy `scripts/TcAutomation.psm1` from the parent repo. `Get-TcDte` defaults to the folder above `scripts/`, so it finds this solution unchanged. Fix the examples that mention `SignalGenPlc`. Add `Add-TcPlcInterface -Parent <path> -Name <name> [-Extends <itf>]`: `CreateChild` with the interface item type (618). Check the `vInfo` for `EXTENDS` in infosys-search first.
3. `.gitignore`: add `ui/node_modules/`.
4. Verify: `Import-Module ./scripts/TcAutomation.psm1; (Get-TcDte).Solution.FullName` returns `Lab4_SpecToBuild.sln`.
5. Checkpoint (`Phase 0: lab setup`). There is no PLC build yet.

## Phase 1: PLC scaffold and simulated plant

**Prompt:** `Execute Phase 1.`

### 1.1 Project and task
- sysman `create_plc_project` **`ElevatorPlc`**. Set `PlcProjectDef.BootProjectAutostart = true` on the PLC node (`write_treeitem`).
- Real-time, with the core agreed in open point 1 (proposed: core 2, affinity `4`, base time 1 ms), using sysman `write_treeitem` (times in 100 ns):
  1. `TIRS` `ItemSettings.affinity` = `4`.
  2. Read `RTimeSetDef.CPUs`, write it back as an `info` block with `BaseTime` = `10000` for the chosen core.
  3. `PlcTask` under `TIRT`: `info` = `{"ItemSettings": {"affinity": 4, "cycletime": 10000}}`, after step 1 (changing the core resets the task affinity).
  
  Verify with `read_treeitem`, `Save-TcSolution`, then `<CycleTime>1000</CycleTime>` in `ElevatorPlc/PlcTask.TcTTO`.
- Create the folders. Smoke-test `Add-TcPlcInterface` here (Phase 0 had no PLC project).

### 1.2 Types and globals
The enums, `GVL_Param`, `ST_ButtonInput`, `ST_CarInputs`, `GVL_Sim` and `GVL_Test` from the table above. Enums get `qualified_only` + `strict`, GVLs get `qualified_only`.

### 1.3 Interfaces (Automation Interface, then `plc_write_code`)
```
INTERFACE I_Button
    PROPERTY Pressed : BOOL            // GET: rising edge in this cycle
    PROPERTY Held : BOOL               // GET
    PROPERTY Lamp : BOOL               // GET/SET
INTERFACE I_Door
    METHOD Open
    METHOD Close
    METHOD Nudge                       // close at reduced speed
    PROPERTY ClosedLocked, FullyOpen, Obstructed : BOOL    // GET
    PROPERTY Position : LREAL          // GET, 0 = closed … 100 = open
INTERFACE I_Hoist
    METHOD MoveTo   VAR_INPUT fTarget : LREAL; END_VAR    // m from floor 1
    METHOD Stop
    PROPERTY Position, Velocity, StoppingDistance : LREAL // GET, m and m/s (+ = up)
    PROPERTY Level : BOOL              // GET: stopped within fLEVEL_TOL of a floor
```

### 1.4 Plant FBs
`FB_SimClock` (`Core`). `FB_SimButton` (`Plant`, implements `I_Button`, `VAR_IN_OUT stInput : ST_ButtonInput`, clears `bTap` after `fTAP_TIME` of sim time). `FB_SimHoist` and `FB_SimDoor` (`Plant`) as described under *Plant model*. `F_FloorPosition`.

### 1.5 System skeleton and bench
- `FB_ElevatorSystem` (`Core`) with the clock and, per car, one hoist, one door and 15 buttons. `MAIN` calls only `fbSystem`.
- `FB_PlantBench` (`Test`, **temporary, removed in Phase 2**): drives car 1's hoist and door directly from `GVL_Test.stBench` and records travel time, peak |v|, final levelling error, door open/close times and tap length.

### 1.6 Verify (activation needs approval)
At time scale 1: hoist 1→13 = 27.85 s ±2 %, peak 1.6 m/s ±1 %, level ±5 mm. Hoist 13→1 likewise. Door open 2.0 s, close 2.0 s ±2 %. Tap released after 0.2 s. At time scale 10: the same sim times in a tenth of the real time, and still level within ±5 mm. Task: 0 exceeds, execution time reported.

## Phase 2: Cars with car calls

**Prompt:** `Execute Phase 2.`

1. `I_CarStatus` (read-only): `Floor : INT` (nearest), `Position`, `Velocity`, `Direction`, `AnnouncedDirection`, `State`, `DoorState`, `DoorPosition`, `DoorsClosedLocked`, `Level`, `Available`, `CommittedStops`, `Buzzer`, `HeldOpenTime`, and `EstimateArrival(nFloor, eDir) : LREAL`.
2. `FB_StopPlan` (`Car`): car calls, next stop, turnaround, announced direction. Hall-call support comes in Phase 4, but the API is shaped for it now.
3. `FB_DoorController` (`Car`), basic: Closed → Opening → Open (dwell) → Closing → Closed. The dwell depends on the stop type.
4. `FB_Car` (`Car`, implements `I_CarStatus`): states Idle, Moving, AtFloor. It commits only to stops it can still brake for, announces direction on arrival, clears the car call and sets the car-call lamps. A coincident car call reopens the doors or restarts the dwell. Door, hoist and buttons are injected by `FB_ElevatorSystem` and checked `<> 0`. Both cars are built; each serves its own car calls.
5. `FB_SafetyMonitor` (`Group`): invariants 1–3 over `I_CarStatus` only. Latched, counted, first code kept, cleared only by `GVL_Test.bResetViolations`. Position range is floor 1 − tolerance … floor 13 + tolerance, speed ≤ rated + `fSPEED_TOL`.
6. `FB_TestProbe` (`Test`, see open point 5): reads `I_CarStatus` and timestamps events in sim time and cycle count: door state changes, departure, arrival, levelling error, peak speed.
7. Monitor self-check (`Test`): `FB_FakeCarStatus` implements `I_CarStatus` with forced values and feeds a second monitor instance. This proves each invariant can fire without touching control code, which is also the Liskov demo.
8. Remove `FB_PlantBench`.

**Verify:** Car call 13 from floor 1 gives 27.85 s ±2 %, peak 1.6 m/s ±1 %, level ±5 mm. Calls 9, 3, 5 entered at floor 1 are served 3, 5, 9. A call behind the car is served on the way back. Dwell 2.0 s ±2 %. A coincident car call reopens the doors. The monitor self-check trips all three invariants. The real monitor shows 0 violations.

## Phase 3: Door controller complete

**Prompt:** `Execute Phase 3.`

Add Door Open (tap restarts the dwell, hold keeps the doors open, a press while closing reverses), Door Close (after the minimum open time, see open point 3), obstruction (reverse while closing, hold while open), and nudging (see open point 2): `HeldOpenTime` counts beyond the dwell, and at 20 s the doors close at 50 % speed with the buzzer on, ignoring Door Open and the light curtain until closed and locked. Door Open, Door Close and obstruction are ignored while the car moves. After a reopen the stop's dwell starts again.

**Verify (time scale 1, probe timestamps):** Door Open while closing reverses in ≤ 2 cycles. Door Open held for 15 s keeps the doors open all 15 s. Door Close starts closing 1.0 s ±2 % after fully open. Obstruction while closing reopens. Nudging starts 20 s after the dwell, closes in 4.0 s ±2 %, buzzer on. 0 violations.

## Phase 4: Group control

**Prompt:** `Execute Phase 4.`

1. `I_HallCalls` and `FB_HallCallRegistry` (`Group`): register (lamp on, timestamp kept for wait time), assign, unassign by car, clear (lamp off when a car announces that direction at that floor), and queries. The monitor gets a read-only view, see open point 6.
2. Hall buttons: 2 × (`nFLOORS` − 1) `FB_SimButton`s.
3. `FB_StopPlan`: adds assigned hall calls and the full SPEC §5 rules: three stop cases, turnaround, announced direction, clearing only the matching hall call, and `EstimateArrival` as described above.
4. `I_Dispatcher` and `FB_EtaDispatcher` (`Group`): lowest ETA, ties as above, assignments fixed. Calls from an unavailable car are reassigned in the same cycle. With no car available the call stays registered and lit.
5. Availability: unavailable while out of service (Phase 5) or while `HeldOpenTime` ≥ 10 s. It becomes available again when the doors are closed and locked.
6. Coincident hall call (SPEC §4): the dispatcher gives it cost 0. The car serves it in the next cycle, so the call exists for one 1 ms cycle and its wait time is 0.
7. Monitor invariant 4.

**Verify:** The dispatch test from SPEC §11: Down at 9 → Car 2, Up at 2 → Car 1, with both ETAs reported. Hall lamps stay lit until the announcement. Car 2's doors held for 10 s beyond the dwell move its hall calls to Car 1 in the same cycle (probe cycle numbers). Mixed manual calls on both cars give 0 violations.

## Phase 5: Parking, out of service, statistics, status

**Prompt:** `Execute Phase 5.`

1. Parking (SPEC §5.5): timer per open point 4, state Parking, doors stay closed, still available, re-plans when a call is assigned. It doesn't park at the lobby or while out of service.
2. Out of service: the key makes the car unavailable, so its hall calls move in the same cycle and its car calls are cleared. It stops at the next reachable floor, opens and stays open, with no dwell, nudging or parking, and ignores car calls and Door Close. Key off: the doors close normally (Door Open and obstruction still count), then Idle.
3. `FB_TrafficStats` (`Group`): wait from registration until the doors start opening for that call, calls served, average and maximum, reset input.
4. `ST_SystemStatus` in `GVL_Status`: everything in SPEC §9 for each car and for the group, plus sim time, time scale and scenario state. One struct so the bridge reads it in one ADS read.

**Verify:** An idle car leaves for the lobby 10 s ±2 % after the reference point, arrives with doors closed, and a call during the trip is served without visiting the lobby first. Out of service moves hall calls in the same cycle, and the car stops at its next reachable floor and opens. The status struct reads correctly over ADS. 0 violations.

## Phase 6: Scenario runner and PLC acceptance

**Prompt:** `Execute Phase 6.`

1. `FB_ScenarioRunner` (`Test`): `GVL_Test.nScenario`, `bStart`, `bAbort`, `nSeed`. It presses only `GVL_Sim` inputs, the same ones a person would press. Scenarios 1–11 match the rows of SPEC §11.3. Each reads the probe and writes `aResults[n]` (`sName`, measured, expected, tolerance, `bPassed`).
2. `FB_Random` (xorshift32, seed 0 → 1) for random traffic, per open point 7.
3. Run all scenarios at time scale 1 (random traffic per open point 7) and report the table, the violation count (must be 0), task execution time and exceeds.

## Phase 7: Node.js bridge

**Prompt:** `Execute Phase 7.`

1. `ui/package.json` with `ads-client` pinned to `2.2.0`, then `npm install` (approved) to make `package-lock.json`.
2. `ui/server.js`: Node `http` on `127.0.0.1:8080` only. It serves `index.html` and connects ads-client to `127.0.0.1.1.1:851`. Read the ads-client 2.2.0 README in `node_modules` for the reconnect and symbol-version settings before writing.
   - `GET /api/config`: floor count, car count, labels and themes, read once per connection.
   - `GET /api/status`: one read of `GVL_Status.stStatus`, returned as JSON.
   - `POST /api/input` `{ "name": ..., "value": ... }`: allowed only for a fixed whitelist (`GVL_Sim.*`, time scale, scenario commands, `bResetViolations`), with type and range checks. Anything else gets 403.
   - Hold watchdog: every `bHold` written TRUE must be refreshed within 1 s, or the bridge writes FALSE.
3. `scripts/Test-UiBridge.ps1`: checks config, status rate, every whitelisted input (it shows in the status within 0.5 s), rejection of non-whitelisted names, and the hold watchdog.

**Verify:** The test script passes. The reconnect test after an activation or PLC restart needs approval, so ask, or move it to Phase 9.

## Phase 8: HTML control page

**Prompt:** `Execute Phase 8.`

`ui/index.html` per SPEC §10, vanilla JS and CSS, no external assets:
- Building view drawn from `/api/config` (floors × shafts), moving cars, door opening, labels.
- Hall buttons with lamp and assigned car. Per-car panel: 13 floor buttons, Door Open press-and-hold (pointer down/up, refreshed every poll while held), Door Close, obstruction toggle, out-of-service key.
- Status including Parking, buzzer, KPIs, safety violations, time-scale control, scenario runner.
- Evil theme from config: red hall and car buttons, CSS-animated flames along that floor in both shafts.

**Verify:** `Test-UiBridge.ps1` again. The presenter clicks through the checklist of every control (or Claude does, with Claude in Chrome, if the presenter wants). Calls to and from floor 13 are served, and lamp latency is measured.

## Phase 9: Final acceptance and handover

**Prompt:** `Execute Phase 9.`

Fresh activation (approval), the bridge reconnects, scenarios 1–11 at time scale 1, the full SPEC §11 table with measured values, 0 violations, the page checks, and the lab `CLAUDE.md` updated with what was learned.

---

## Spec coverage

| SPEC | Phase |
|---|---|
| §3 plant, timing, sim clock, task | 1 (plant, clock, task), 3 (door timing) |
| §4 buttons, Tap/Hold, coincident calls | 1 (buttons), 2 (car calls), 4 (hall calls) |
| §5 directional collective, parking | 2, 4, 5 |
| §6 doors | 2 (basic), 3 (complete) |
| §7 dispatcher, availability, out of service | 4, 5 |
| §8 architecture, interfaces, build rules | 1–5 |
| §9 status, monitor | 2 (invariants 1–3), 4 (invariant 4), 5 (status, stats) |
| §10 HTML page and bridge | 7, 8 |
| §11 acceptance | per phase, complete in 6 (PLC) and 9 (all) |
| §13 deliverables | 0 (CLAUDE.md, scripts), 7–8 (`ui/`), every phase (tags) |

---

## Open points (answer before the phase in brackets)

1. **Real-time core [Phase 1].** Proposed: core 2 (isolated), base time 1 ms, PlcTask 1 ms. SPEC §3 requires agreement before the first activation.
2. **Nudging and reassignment timer [Phase 3].** Proposed: `HeldOpenTime` starts when the first dwell at a stop expires, keeps running through Door Open taps, reopenings and obstructions, and resets only when the doors are closed and locked. Otherwise repeated Door Open taps would postpone nudging forever.
3. **Door Close pressed early [Phase 3].** Proposed: a press while opening or within the first 1.0 s is remembered, and the doors close at 1.0 s. A Door Open press or an obstruction cancels it. The alternative is to ignore it.
4. **Parking delay reference [Phase 5].** Proposed: the 10 s start when the car becomes Idle (doors closed and locked, no calls). Measuring from "doors start opening" would differ by about 7 s, far outside ±2 %.
5. **How timing is measured [Phase 2].** ±2 % of 2.0 s is ±40 ms, and "within 2 cycles" is 2 ms. ADS polling can't resolve that, and ads-mcp sampling covers only about 4 s. Proposed: `FB_TestProbe` (`Test`, reads `I_CarStatus` only) timestamps events in the PLC, and Claude reads the results over ADS. This adds one test-only FB to the SPEC §8 tree.
6. **Monitor's view of hall calls [Phase 4].** SPEC §8 says the monitor reads only `I_CarStatus`, but invariant 4 needs the registered and assigned hall calls. Proposed: a read-only `I_HallCallStatus` that `I_HallCalls` extends. The monitor gets only that.
7. **Random traffic [Phase 6].** Proposed: 40 passengers. Each one makes a hall call at a random floor and, on boarding, a car call to a random floor in that direction. Arrivals every 2–8 s of sim time, seed 12345, run at time scale 10 (it isn't a timing test). About 30 s real time instead of about 5 min.

**Assumptions** (I'll build these unless you say otherwise):
- After a reopen, the stop's dwell starts again. During nudging a coincident call doesn't reopen the doors; it is dispatched normally, and since the car is unavailable it goes to the other car.
- Hall lamps go out and wait time ends at the same moment: when the doors start opening with that direction announced.
- "Calls served" counts hall calls.
- A Tap's 200 ms is sim time. The bridge's 1 s hold watchdog is real time.
- Activating this lab replaces whatever boot project runs on port 851 of this target, including the Signal Generator demo's. The Signal Generator demo comes back with its own `Restore-Checkpoint.ps1 -Activate`.
- ads-mcp is the ADS tool (it is connected in this session). TcXaeMgmt is the fallback, as in the lab handout.
