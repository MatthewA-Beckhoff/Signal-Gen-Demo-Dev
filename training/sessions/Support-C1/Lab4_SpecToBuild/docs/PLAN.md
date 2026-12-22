# Elevator Control System: Implementation Plan

**Implements:** `docs/SPEC.md`. The spec says *what*, this plan says *how* and in which order. Section numbers written as "SPEC 5" refer to it.
**Executed by:** a separate Claude Code session, all phases in one run, using the kickoff prompt in section 1.

| Phase | Result you can see | Acceptance tests (SPEC 13) | Tag |
|---|---|---|---|
| 0 | Project rules, tools and baseline ready | | `phase-0` |
| 1 | PLC runs; one simulated car moves between floors | 1 | `phase-1` |
| 2 | Doors work, with all timings, buttons and obstruction | 3 and 10 (door parts) | `phase-2` |
| 3 | One car serves car and hall calls | 3 | `phase-3` |
| 4 | Live web page for watching and operating | 11 | `phase-4` |
| 5 | Four cars share hall calls | 4 | `phase-5` |
| 6 | Idle cars spread out | 5 | `phase-6` |
| 7 | Penthouse access, clock, floor 2 hours | 6, 7 | `phase-7` |
| 8 | Overload, fault, out of service, fire recall | 8, 9, 10 | `phase-8` |
| 9 | Traffic, statistics, floor 13 | 12 | `phase-9` |
| 10 | Full acceptance run and handover | 1 to 12 | `phase-10` |

---

## 1. Kickoff prompt

Start Claude Code in the `Lab4_SpecToBuild` folder with the solution open in TcXaeShell, then paste this. By sending it you give the approvals it lists, so edit it first if you want less.

```text
Read docs/SPEC.md and docs/PLAN.md completely, then execute phases 0 to 10 in order without
stopping between phases. Where the parent CLAUDE.md (signal generator) conflicts with PLAN.md
section 2, PLAN.md applies.

I approve the following for this run, on the local target 169.254.2.174.1.1 only:
- activating this project's configuration, including replacing the boot project now on the target
- switching the local TwinCAT system between Config and Run when an activation needs it
- starting, stopping and resetting the PLC on port 851
- ADS writes to port 851 for the tests in the plan
- installing the npm packages named in the plan
- local git commits and tags

Follow the stop conditions in PLAN.md section 2.4. Keep docs/PROGRESS.md current so a new
session can resume. At the end, report measured results for every acceptance test.
```

**To resume** after an interruption, send the same prompt with "execute phases 0 to 10" replaced by "read docs/PROGRESS.md and continue from the first unfinished phase".

---

## 2. Working rules

### 2.1 Which rules apply

This folder inherits a `CLAUDE.md` from the parent folder that was written for a signal generator. Phase 0 creates a `CLAUDE.md` here that records these differences:

| Parent rule | In this project |
|---|---|
| `SignalGenerator.sln`, `SignalGeneratorHMI`, HMI tools and scripts | Not used. The operator page is Node.js and HTML |
| 250 µs task; `<CycleTime>250` in `PlcTask.TcTTO` | **10 ms task; `<CycleTime>10000`** |
| Stop at each checkpoint | Run through all phases (decision D3) |
| Ask before each activation, PLC start/stop or ADS write | Covered by the kickoff prompt, local target only |
| Never restart the target | Switching Config/Run is allowed only as part of an activation |
| `E_Waveform` factory and other waveform rules | Not applicable |

Everything else in the parent file still applies: the tool order, PLC naming conventions, `Save-TcSolution` before commits, and no dynamic memory.

### 2.2 Tools

| Need | Use |
|---|---|
| PLC objects, code, build, errors, activation, task settings | `sysman-mcp` |
| Interface members, properties, saving | `scripts/TcAutomation.psm1` (copied from the parent in phase 0) |
| Quick looks at live values | `ads-mcp` |
| Repeatable tests, including writes and enums | Node tests in `tests/`, using `ads-client` |
| Beckhoff functions and attributes | `infosys-search`, before guessing an API |

Known pitfalls from the parent project:
- `plc_write_code` changes IDE memory only. Run `Save-TcSolution` before every commit.
- New PLC projects have `BootProjectAutostart = false`. Set it to `true` or activation loads no program.
- `PlcTask.TcTTO` must match the task cycle time, or activation fails even though the build passes.
- If the IDE is logged in, run `Exit-TcPlcOnline` before activating.
- Open new ADS sessions after each activation, because old ones cache symbols.

### 2.3 Every phase

1. Build the items listed. Keep to the phase; record other ideas in `docs/PROGRESS.md`.
2. `plc_build`: 0 errors and no warnings in project code.
3. `Save-TcSolution`, check `PlcTask.TcTTO`, activate, and confirm Run. Phases that change only the web page skip this.
4. Run the phase's tests **and all earlier tests**. From phase 3 on, the safety monitor counters must be 0.
5. Update `docs/PROGRESS.md` with what was built, measured values, deviations and open points.
6. `Save-TcSolution`, commit `Phase N: <summary>`, tag `phase-N`, and continue.

### 2.4 Stop and ask when

- The same step fails twice the same way.
- The active target is not `169.254.2.174.1.1`, or the open project is not `Lab4_SpecToBuild`.
- The target doesn't reach Run after an activation.
- A safety monitor counter is above 0 and the cause isn't found and fixed within the phase.
- The spec and this plan conflict, or a requirement can't be met. Never loosen a test to make it pass.
- Something needs a route change, a reboot, a change to core isolation, or a program you didn't start to be closed.

---

## 3. Decisions

**Made by the project owner**

| # | Decision |
|---|---|
| D1 | All SPEC 12 assumptions are confirmed as written |
| D2 | A basic web page comes early (phase 4) and grows with later phases |
| D3 | All phases run in one go; stop only for section 2.4 |
| D4 | After a fault reset, a car moves at reduced speed to the nearest floor, opens its doors, clears its car calls and returns to service |

**Made while planning, to fill gaps in the spec.** Each can be changed cheaply before its phase.

| # | Gap | Decision |
|---|---|---|
| P1 | How a faulted car stops | It brakes at the normal deceleration, possibly between floors. Doors that are open stay open; moving doors stop |
| P2 | Nearest floor could be PH | Fault reset and out-of-service trips skip PH for privacy, **unless** the car is already level there. In that case it opens there. This is a small exception to D4 |
| P3 | Fault reset during fire recall | The car goes straight to the recall floor |
| P4 | Reduced speeds | Recovery trip 0.5 m/s; nudging doors at 40% speed |
| P5 | A hall-only stop at floor 13 has slow doors, which eat into the 6.6 s | Every stop keeps its doors fully open for at least 3.0 s, also for hall calls |
| P6 | Start of the wait times | Car-call times count from doors fully open. Hall-call times count from the arrival signal. Closing starts when both have passed |
| P7 | Up and Down both lit at a stop | The car serves one direction. If nothing remains in that direction when the wait ends, it signals again for the other and the wait restarts with the doors open |
| P8 | Settings after a restart | They return to defaults; nothing is persistent |
| P9 | Physical effect of an obstruction | A simulated object stops the doors at 30% open. Nudging retries every 2 s |
| P10 | Fire recall with doors open | Calls clear at once, and doors close as soon as the minimum open time has passed |
| P11 | Alarm floor changes during recall | The recall floor is latched at the start. Reset is refused while the alarm is active |
| P12 | Hall button pressed while the doors are closing at that floor | The doors reopen, if the car is serving that direction |
| P13 | Passenger weight and manual load | Car load = manual load from the Operator tab + simulated passengers |

---

## 4. Environment (checked while planning)

| Item | State |
|---|---|
| Solution | `Lab4_SpecToBuild.sln`, TwinCAT project `Lab4_SpecToBuild`, no PLC project yet |
| Target | Local, 3.1.4026.28, in Run with another boot project on port 851. Our first activation replaces it |
| Real-time | 4 cores, cores 2 and 3 isolated. Core 2 selected (affinity `#x4`), base time 1 ms. No change needed |
| License | TC1200 valid |
| Node.js | 22.23.4, npm 10.9.9 |
| Ports | 3000 is **taken** by another program. Use **8080** |
| npm packages | `ads-client` 2.2.0 and `ws` 8.23.2 available. No other runtime packages |

---

## 5. Architecture

### 5.1 Layers

```
web page  <--WebSocket-->  Node.js bridge  <--ADS-->  GVL_Hmi  -->  FB_BuildingController
                                                                        |
                        dispatcher, parking, access rules  <------------+
                                                                        |
                                         FB_CarController [1..4] --> FB_DoorController
                                                                        |  (interfaces)
                                         simulated drive, door, load sensor [1..4]
traffic generator, clock, statistics, safety monitor: beside the control logic, never called by it
```

- Dependencies point inward. Control classes know only interfaces, never `GVL_Hmi`, the web page or the traffic generator.
- `MAIN` is the only place that creates the objects and wires them together (constructor-style `M_Configure` calls in the first cycle).
- Check each interface reference `<> 0` before use. A missing one sets `bConfigError` and keeps all cars stopped.

### 5.2 PLC project `ElevatorPlc`

| Folder | Contents |
|---|---|
| `DUTs` | `E_Direction`, `E_CarMode`, `E_CarState`, `E_DoorState`, `E_StopReason`, `E_Refusal`, `E_EventCode`, `ST_Parameters`, `ST_CarCommands`, `ST_CarStatus`, `ST_FloorStatus`, `ST_OperatorCommands`, `ST_BuildingStatus`, `ST_CarSnapshot`, `ST_Event` |
| `GVLs` | `GVL_Const` (floors 15, cars 4, ADA limits), `GVL_Hmi` (commands and status), `GVL_Test` (test hooks, section 5.6) |
| `Interfaces` | See 5.3 |
| `Control` | `FB_BuildingController`, `FB_CarController`, `FB_DoorController`, `FB_ParameterStore` |
| `Dispatch` | `FB_EtaEstimator`, `FB_ShortestEtaDispatcher`, `FB_WeightedParkingPlanner`, `F_TravelTime` |
| `Access` | `FB_PenthouseRule`, `FB_FloorHoursRule` |
| `Simulation` | `FB_SimDrive`, `FB_SimDoor`, `FB_SimLoadSensor`, `FB_BuildingClock`, `FB_TrafficGenerator`, `FB_Random`, `FB_FloorTheme` |
| `Monitoring` | `FB_SafetyMonitor`, `FB_Statistics`, `FB_EventLog` |
| `POUs` | `MAIN` |

Enums use `qualified_only` and `strict`. Units are m, m/s, s and kg as `LREAL`. Floors are `INT` 1 to 15, with 0 meaning none. Cars are 1 to 4.

### 5.3 Interfaces

| Interface | Members |
|---|---|
| `I_Drive` | `M_MoveTo(fPosition, fMaxSpeed)`, `M_Stop`, `Position`, `Velocity`, `IsStandstill`, `StoppingDistance` |
| `I_Door` | `M_Open(fSpeedFactor)`, `M_Close(fSpeedFactor)`, `M_Halt`, `IsFullyOpen`, `IsFullyClosed`, `IsObstructed` |
| `I_LoadSensor` | `Load` |
| `I_DispatchStrategy` | `M_Assign`: takes the car snapshots and hall calls, updates the assignments |
| `I_ParkingStrategy` | `M_Plan`: takes the idle cars and floor weights, returns a target floor per car and a done flag |
| `I_AccessRule` | `M_IsAllowed(nCar, nFloor) : E_Refusal` (`None` means allowed) |
| `I_Clock` | `SecondsOfDay` |
| `I_DoorTheme` | `M_SpeedFactor(nFloor) : LREAL` |
| `I_EventSink` | `M_Log(eCode, nCar, nFloor, fValue)` |

### 5.4 Core algorithms

**Motion.** `FB_SimDrive` follows a trapezoidal profile: accelerate, cruise, brake so that the car stops on target. It lands exactly on the target and reports standstill. Stopping distance is v² / 2a. The target may change during a trip only if the new one is at least the stopping distance ahead.

**Travel time** (`F_TravelTime`). For distance *d*, start speed *v0*, top speed *vm* and acceleration *a*:
- Peak speed: `vp = MIN(vm, SQRT(a*d + v0*v0/2))`
- Time: `(vp-v0)/a + vp/a + (d - (2*vp*vp - v0*v0)/(2*a)) / vm`; the last term counts only when `vp = vm`
- Check: 44.8 m from standstill at 2.5 m/s and 1.0 m/s² gives 20.42 s

**Car direction.** Keep the direction while stops remain ahead, counting car calls and assigned hall calls. Then serve the farthest call in the opposite direction, reverse, and go idle when nothing is left. A hall call against the travel direction is served only at the turning point.

**Estimated arrival** (`FB_EtaEstimator`). Walk the car's planned stops in serving order up to the candidate call. Add travel time for each leg and, for each stop, opening time + normal wait + closing time. Start with the remaining time of the current door cycle. Doors held by the open button, an obstruction or overload add a 30 s penalty, so calls move elsewhere. The estimator has no side effects, so tests can check it independently.

**Assignment.** Unassigned calls are handled every cycle. Assigned calls are re-checked one per cycle in turn, so all are covered within 0.3 s. A call moves only if another car is faster by the margin and its current car isn't already braking for it. Ties go to the lowest car number. Cars above 80% load get no new hall calls.

**Parking.** For *n* idle cars, choose the *n* floors (never PH) with the lowest weighted sum of travel time from the closest car, over all 15 floors. Default weights: floor 1 = 5, floor 2 = 3, others 1. Floor 2 drops to 1 when closed.
- Four cars give 1001 combinations. Evaluate 20 per cycle, which takes about 0.5 s, so the task never overruns.
- Ties go to the lowest floors. Cars are matched to positions in floor order, which avoids crossing.
- Cars on a parking trip still count as idle, so they don't trigger a new plan themselves.

### 5.5 Data exchange (`GVL_Hmi`)

- **Commands** are `BOOL` pulses or values written by the bridge. The PLC clears each pulse after reading it. Every command gets a visible result: accepted, or refused with an `E_Refusal` reason.
- **Held open button:** one `BOOL` per car plus an alive counter. The PLC releases the button if the counter doesn't change for 2 s.
- **Status** is one structure, `stStatus`, copied once per cycle so the page never sees mixed data. It includes a cycle counter.
- **Settings** are written to `stRequested` with an apply pulse. `FB_ParameterStore` checks every field's range, including the ADA minimums, and accepts all or none. The active values and the name of any rejected field are in the status.

### 5.6 Tests

- Tests use Node's built-in runner (`node --test --test-concurrency=1`) and `ads-client`. Each file covers one behavior and puts the system back to a known state first.
- `FB_EventLog` keeps the last 500 events with PLC time stamps: departures, arrivals, door states, calls, assignments, mode changes. Tests measure time from these, **not** from the PC clock.
- `GVL_Test.bEnable` (default `FALSE`) unlocks hooks that place a stopped, closed car at a floor, turn off parking, and clear all calls. Hooks act on the simulation classes, not on control classes. They are ignored while disabled.
- Expected values are calculated in the test from the spec, never copied from PLC output.
- `FB_SafetyMonitor` reads the simulated drive and doors directly, not controller flags. It counts:
  1. movement with doors not fully closed
  2. doors not closed while the car is moving or not level (more than 5 mm)
  3. closing that starts before the minimum open times
  4. doors reported closed while blocked
  5. a car call accepted for PH without authorization

---

## 6. Phases

### Phase 0: Preparation

1. Confirm the open project, the active target and a clean tree apart from `docs/`. Commit `docs/`.
2. Create `CLAUDE.md` in this folder from section 2 and the PLC conventions in the parent file. Keep it under one page.
3. Copy `scripts/TcAutomation.psm1` from the parent folder. Check that `Get-TcDte` finds this solution. Change the `Enter-TcPlcOnline` default objects to `MAIN` and `GVL_Hmi`.
4. Create `package.json` (private, `"type": "module"`), install `ads-client` and `ws` with exact versions, commit the lock file, and add `node_modules/` to `.gitignore`.
5. Create `docs/PROGRESS.md` with one row per phase.

**Verify:** `Save-TcSolution` works; `node -e "import('ads-client')"` works.

### Phase 1: PLC base and one moving car

1. Create PLC project `ElevatorPlc`. Set `BootProjectAutostart` to `true`. Through `ItemSettings`, set `PlcTask` to affinity 4 (core 2) and cycle time 100000 (10 ms in 100 ns units).
2. Create the folders, constants, the data types needed now, and `ST_Parameters` with the SPEC defaults and allowed ranges.
3. Build `I_Drive`, `FB_SimDrive`, `F_TravelTime`, `FB_EventLog` and `GVL_Test` with a direct "move car to floor" hook.
4. Create `tests/lib/plc.js`: connect, read, write, wait for an event, place a car.

**Verify on the PLC:**
- Task runs at 10 ms on core 2, with no cycle overruns over 60 s
- Floor 1 to PH: 20.4 s ± 1 s, within 5 mm of level (acceptance 1)
- A one-floor trip and a mid-trip target change match `F_TravelTime` within 50 ms
- `M_Stop` at full speed stops in 3.125 m ± 0.05 m

### Phase 2: Doors

1. Build `I_Door`, `FB_SimDoor` (travel time, obstruction at 30% open) and `FB_DoorController`.
2. Door states: Closed, Opening, Open, Closing, Nudging. Implement SPEC 4 with P5, P6 and P9, including the remembered close press, the held open button with its 2 s release, and the refusal indications.
3. The door controller receives a "stopped and level" permission, and gives a "fully closed" permission to the drive. Both sides enforce the interlock.

**Verify on the PLC, for a car call and a hall call each:**
- Normal waits of 5 s and 9 s
- Close pressed immediately: closes at the minimum, not before. Close pressed late: closes within 50 ms
- Open during closing reopens; open beats and cancels a remembered close; a held open releases 2 s after the alive counter stops
- Obstruction reopens the doors; nudging starts after 20 s; doors never report closed while blocked, and close after removal
- A move command with open doors, and an open command while moving, both have no effect

### Phase 3: One car serving calls

1. Build `FB_CarController` (car calls, hall stops, direction, lantern and chime events, state) and the first version of `FB_BuildingController`, which owns the hall calls and gives all of them to car A.
2. Add `GVL_Hmi`, `FB_ParameterStore` and `FB_SafetyMonitor`. Refuse floor 1 Down and PH Up.
3. Implement P7 and P12.

**Verify on the PLC:**
- Calls pressed in mixed order are served in travel direction before reversing
- A call ahead beyond the stopping distance is served on the way; one that is too close is served later
- Hall calls stay lit until doors open in that direction; pressing again has no effect
- One chime event up, two down; stops answering both call types use the longer times
- Settings below an ADA minimum are rejected and the old values stay active
- Safety counters are 0 after a 5-minute scripted call sequence

### Phase 4: Web page

1. `web/server.js`: one ADS connection that reads `stStatus` every 100 ms and pushes it over WebSocket; reconnects by itself after PLC restarts. `web/commands.js`: a fixed list of allowed commands with type and range checks. No generic ADS write.
2. Listen on `127.0.0.1:8080` only, and reject requests whose `Host` or `Origin` isn't this server. This stops other websites open in the browser from sending commands.
3. `web/public/`: plain HTML, CSS and JavaScript modules, no build step. Building tab: 15 floors, shafts, moving cars and doors, hall buttons, selected-car panel. Operator tab: the frame, plus settings.
4. Show "Disconnected" and disable the controls when no new PLC cycle counter arrives for 1 s. This covers a lost bridge, lost ADS and a stopped PLC.
5. While Open is held, the page sends a refresh every 500 ms, and the bridge advances the alive counter only on these. Closing the tab therefore also releases the button.
6. Add `npm start` and `npm test`.

**Verify:**
- At least 5 updates per second at the client, and a PLC response visible in under 0.5 s, both measured
- `netstat` shows 8080 only on 127.0.0.1; a request with a foreign `Origin` is refused
- Stop the bridge during a trip: the car completes it and the page shows "Disconnected"; it recovers after a restart (acceptance 11)
- Look at the page in a browser, if a browser tool is available. Otherwise list it as not visually checked

### Phase 5: Four cars and dispatch

1. Create four sets of car, door and simulation objects. Car count comes from `GVL_Const`.
2. Build `FB_EtaEstimator` and `FB_ShortestEtaDispatcher` (section 5.4) and connect them through `I_DispatchStrategy`. Show assignments and estimates in the status and on the page.

**Verify on the PLC:**
- At least 10 prepared situations (idle, moving toward, moving away, with stops, doors open, above 80% load): the chosen car matches the expected car calculated in the test (acceptance 4)
- Estimated and actual arrival differ by less than 1 s when nothing changes during the trip
- A 4 s advantage doesn't move a call, a 6 s advantage does, and a braking car keeps its call
- Holding one car's doors open moves its hall calls to others
- Task execution time with 28 hall calls stays below 2 ms

### Phase 6: Parking

1. Build `FB_WeightedParkingPlanner` and idle detection (10 s). Closed doors, and real calls take over a parking trip at once.
2. After a PLC start, calculate the positions for four idle cars first, place the simulated cars there, then accept calls.

**Verify on the PLC:**
- Positions for 1, 2, 3 and 4 idle cars match a full search done in the test (acceptance 5)
- Making one car busy repositions the other three; no car parks at PH; nothing moves once positions are reached
- A hall call during a parking trip is taken with no stop at the parking floor
- After a PLC reset, cars are stopped, closed and at their positions with no calls

### Phase 7: Access and building clock

1. Build `FB_PenthouseRule`, `FB_FloorHoursRule` (including opening hours that pass midnight) and `FB_BuildingClock` (set, pause, speed 1 to 3600). Car calls check all rules in a list, so adding a rule changes no other class.
2. Feed floor 2's state to the parking weights.
3. Page: credential reader, refusal messages, "Closed" on button 2, and clock and hours settings.

**Verify on the PLC:**
- PH refused without a credential, accepted with one, refused on the next trip and after 10 s; a credential in car A doesn't unlock car B; the PH hall call always works (acceptance 6)
- Floor 2 car call refused when closed, its hall call still served, an earlier call still completed, and parking recalculated (acceptance 7)
- Clock speed doesn't change a trip time

### Phase 8: Abnormal conditions

1. Build `FB_SimLoadSensor` and the car modes, with priority: fault, fire recall, overload, out of service, normal. Put the priority in one method.
2. Implement SPEC 9 with D4, P1 to P3, P10 and P11.
3. Operator tab: alarm and alarm floor, recall reset, and per car fault, reset, obstruction, load and out of service.

**Verify on the PLC:**
- Fault during a trip: hall calls reassigned within 1 s and served (acceptance 8). Reset: slow trip to the nearest allowed floor, doors open, car calls cleared
- Fire recall with cars idle, moving toward, moving away, with doors open, out of service and overloaded: each behaves as in SPEC 9, going to floor 1, and to floor 3 for an alarm on floor 1. Doors stay open, close button does nothing, new calls are ignored, reset is refused while the alarm is active (acceptance 9)
- Overload blocks departure and recovers by itself; out of service completes its car calls first (acceptance 10)
- Every pair of simultaneous conditions follows the priority

### Phase 9: Traffic, statistics and floor 13

1. `FB_TrafficGenerator`: a fixed pool of 60 passengers at an adjustable rate. They use the same commands as the buttons, board only when doors are fully open and the direction is right, respect PH access and floor 2 hours, and add 75 kg. Passengers for PH present a credential first. A fixed random seed makes tests repeatable.
2. `FB_Statistics`: average and longest hall wait, calls served, trips per car, reset.
3. `FB_FloorTheme` implements `I_DoorTheme`: 60% door speed at floor 13, 100% elsewhere, when pranks are off, and during fire recall. Flicker and messages are status values that the page displays.
4. Page: flames, glowing 13, unlucky symbols, traffic and statistics panels, prank switch. Honor the browser's reduced-motion setting, and keep flicker below 3 flashes per second.

**Verify on the PLC:**
- Doors at floor 13 take 1 / 0.6 of the normal time, and the minimum open times still hold
- The prank switch and fire recall both turn the theme off immediately (acceptance 12)
- Statistics match values calculated from the event log; loads return to 0 after all passengers leave
- A 5-minute run with heavy traffic: safety counters 0 and no stranded passenger

### Phase 10: Acceptance and handover

1. Activate a clean build and run the complete test suite.
2. Run 30 minutes of heavy traffic, in the background, with random obstructions, overloads, faults and one fire recall. Safety counters must stay 0 (acceptance 2), and task execution time must stay below the cycle time.
3. Compare the code with the spec section by section. List every deviation.
4. Write `docs/ACCEPTANCE.md` (all 12 tests with measured values and pass or fail) and `README.md` (how to start, operate, test and replace the simulation with real I/O). State clearly that this is a demonstration, not a safety system.
5. Leave the PLC running with test hooks, traffic and abnormal conditions off. Stop only the bridge and test processes you started.

**Final report:** results for all 12 tests, deviations, anything not verified, and recommended next steps.
