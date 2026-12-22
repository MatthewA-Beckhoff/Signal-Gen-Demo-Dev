# Traceability and conventions audit (DRAFT)

Basis: SPEC.md (approved), PLAN.md, ADS-API.md, PLC sources on disk and `app/` as of the working tree (Phase 3 files present but uncommitted; HEAD = tag `phase-2`). Source files were being edited while this was written (MAIN, FB_CommandHandler, FB_CarControl changed during the read); re-check line numbers before acting on them.

Legend: **exists** = file is on disk now (Phase 1-2 committed; Phase 3 uncommitted, marked "exists (P3, uncommitted)"). **planned** = per PLAN.md, not on disk. "(partial)" = file exists but only part of the requirement is implemented.

Existing scenarios in `app/tests/scenarios`: `p01-foundation.js` (heartbeat, handshake), `t00-motion.js` (id MOTION), `t06-glimit.js` (T-6), `t07-glimit-clamp.js` (T-7). Everything else below is planned.

## 1. Traceability matrix

### 1.1 Configuration (CFG)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| CFG-1 floors 1..nFloors, lobby 1 | `GVL_Const.LOBBY_FLOOR`, `F_FloorPosition`, `F_NearestFloor`, `F_FloorPassed` | exists | t00-motion (floor numbering by stop floor); t12-apply-config | no dedicated check |
| CFG-2 nFloors 2..MAX_FLOORS, default 15 | `GVL_Const.MIN_FLOORS/MAX_FLOORS`, `ST_Param.nFloors`, `F_SanitizeParams` | exists | t12-apply-config (20); presenter Apply 2/15/64 (P9 checklist) | **GAP: no test of clamp (write 1, 65) or of default 15** |
| CFG-3 apply only when idle, doors closed; clears calls | `FB_CommandHandler.M_ApplyConfig` (exists, accepts always, no CFG-3 check), enforcement in P4 | exists (partial) / planned | t12-apply-config (T-12) | clear-calls part has no named check |
| CFG-4 NUM_CARS constant, loops use it | `GVL_Const.NUM_CARS`, all loops in MAIN/FB_GLimitSupervisor/FB_StatePublisher | exists | none (code review P11) | review-only (acceptable); suggest a static grep for literal `4` in P11 |
| CFG-5 penthouse disabled if 0 or > nFloors | `FB_StatePublisher` (nPenthouseActive), registry/`FB_PinAccess` | exists (partial) / planned | none | **GAP: no scenario applies nPenthouseFloor = 0 or > nFloors and checks PH call acceptance** |
| CFG-6 params ADS-writable, persistent | `GVL_Param` (PERSISTENT), `ST_Param`, `F_SanitizeParams` | exists | t07 (write path); persistence was a one-off manual check in Phase 1 (PLAN 1.4) | **GAP: persistence not in any re-runnable scenario (needs PLC restart approval)** |

### 1.2 Calls (CALL)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| CALL-1 Up/Down buttons per floor; none at ends | `FB_CallRegistry` (hall part) | planned | none named (PLAN P5 says "rejected") | **GAP: no named test for rejecting Up at top / Down at floor 1** (add to t01) |
| CALL-2 car buttons per floor + Door Open/Close | `FB_CallRegistry`, `FB_CarControl`, `FB_DoorControl` (door buttons exist, P3) | planned / exists (P3, uncommitted) | c01-collective, t02, t03 | car-call out-of-range rejection untested |
| CALL-3 lamp lit until served | `FB_CallRegistry`, `ST_CarState.aCarCall`, `ST_HallCall.bLamp` | planned (DUT fields exist) | t01-hall-call (lamp cleared), c01-collective (aCarCall) | ok |
| CALL-4 serve = stop + doors open (+ lantern for hall) | `FB_CarControl`, `FB_CallRegistry` | planned | t01-hall-call, c01-collective | ok |
| CALL-5 car call at current floor, doors not closed -> Door Open | `FB_CallRegistry` + `FB_CarControl` | planned | none | **GAP: no named test** (add to t02-door-reverse) |
| CALL-6 collective selective | `FB_CarControl` | planned | c01-collective (calls 7,3,5 -> 3,5,7) | reversal/idle part untested |

### 1.3 Priority (PRI)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| PRI-1 first press 0, +1 per press, cap nPriorityMax | `FB_CallRegistry`, `ST_HallCall.nPriority`, `ST_Param.nPriorityMax` | planned | t05-priority; P8 "100 rapid presses" check (no named script) | cap value check relies on P8 ad-hoc check |
| PRI-2 cost bonus per level | `FB_EtaDispatch`, `ST_Param.fPriorityCostWeight` | planned | t05-priority | ok |
| PRI-3 reset on serve | `FB_CallRegistry` | planned | none explicit | **GAP: add priority==0 after serve to t05/t01** |
| PRI-4 page shows priority | `app/public/*` | planned (P9) | presenter checklist "hall call lamp + priority" | ok |

### 1.4 Penthouse (PH)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| PH-1 car PH button needs authorisation | `FB_PinAccess`, `I_AccessControl`, `FB_CallRegistry` | planned | t10-penthouse | ok |
| PH-2 PH hall buttons need authorisation (panel 0) | same | planned | t10-penthouse (PLAN script text covers car call mainly) | **partial: hall-panel path not spelled out in t10 description** |
| PH-3 PIN, one call or tAuthTimeout, wrong PIN shown | `FB_PinAccess`, `GVL_Param.stParam.sPenthousePin/tAuthTimeout`, `stDiag.nWrongPinCount` | planned | t10-penthouse + "timeout test" (PLAN P6; no file name given) | name the timeout script (suggest t10b-auth-timeout) |
| PH-4 express up | `FB_CarControl`, `FB_Dispatcher` (ineligible) | planned | t10-penthouse | ok |
| PH-5 express down; no hall calls after pickup until first car call served | `FB_CarControl` | planned | t10-penthouse (express-down no intermediate stops) | **GAP: "takes no hall calls after pickup" not tested** |
| PH-6 no parking at PH | `FB_ZonedSpreadParking` | planned | t11-parking | ok |

### 1.5 Dispatching (DSP)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| DSP-1 one car per call, lowest ETA | `FB_Dispatcher`, `FB_EtaDispatch`, `I_DispatchStrategy` | planned | t01-hall-call | ok |
| DSP-2 cost components (travel, stops, reverse, load, priority) | `FB_EtaDispatch`, `ST_Param.tStopPenalty/tReversePenalty/tLoadPenaltyMax` | planned | t01 (nearest), t05 (priority only) | **GAP: stop/reverse/load penalties have no test** |
| DSP-3 ineligible: express, >= full load, overloaded | `FB_Dispatcher`, `I_CarStatus` | planned | t09-full-load, dsp-unassigned, t10 (express) | overloaded-car ineligibility untested (t08 checks departure only) |
| DSP-4 re-evaluation, hysteresis, decel lock | `FB_Dispatcher`, `FB_MotionProfile.bDecelerating/M_StoppingPosition` (exists) | planned / exists | dsp-hysteresis | ok |
| DSP-5 unassigned retried | `FB_Dispatcher` | planned | dsp-unassigned | ok |

### 1.6 Doors (DOOR)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| DOOR-1 states and times | `FB_DoorControl`, `E_DoorState`, `FB_TripRecorder` (door durations) | exists (P3, uncommitted) | t03-door-close, t14-evil-floor, t15-normal-doors (open 2.0 s, close 3.0 s) | dwell 3.0 s default only indirectly (t03 compares shorter) |
| DOOR-2 interlock (move only closed; open only level) | `FB_DoorControl.bClosedAndLocked/bAtFloor`, `FB_CarControl.M_TestMove` | exists (P3, uncommitted) | P3 verify "TestMoveCar refused while doors not closed"; t02 ("no motion until closed") | **GAP: no named script for the P3 interlock check; "open only within fLevelTolerance" untested** |
| DOOR-3 Door Open | `FB_DoorControl.M_DoorOpen/M_DoorOpenRelease`, `FB_CarControl` | exists (P3) | t02-door-reverse, t14 | held-open dwell restart and "ignored while moving" untested |
| DOOR-4 Door Close | `FB_DoorControl.M_DoorClose` | exists (P3) | t03-door-close, t04, t08 | ignored-while-moving untested |
| DOOR-5 obstruction | `FB_SimDoorDrive`, `ST_SimInputs`, `FB_CommandHandler` SetObstruction | exists (P3) | t04-obstruction, t14 | ok |
| DOOR-6 idle with doors closed | `FB_CarControl` (eCarState Idle) | exists (partial) | t11-parking, t01 | ok |

### 1.7 Parking (PARK)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| PARK-1 candidate after tParkDelay | `FB_ParkingManager` | planned | t11-parking (tParkDelay = 5 s) | ok |
| PARK-2 parking floors spread, no PH, share if few floors | `FB_ZonedSpreadParking`, `I_ParkingStrategy` | planned | t11-parking (nFloors = 10) | **GAP: nFloors < NUM_CARS (shared floors) not tested** |
| PARK-3 minimal total travel; car on parking floor stays | `FB_ParkingManager` | planned | t11-parking (reports floors) | minimality not asserted |
| PARK-4 park move cancelled on assignment | `FB_ParkingManager`, `I_CarCommand.M_CancelPark` | planned | P7 verify bullet, no named script | **GAP: name it (suggest t11b-park-cancel)** |

### 1.8 Motion (MOT)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| MOT-1 S-curve, defaults, floor height | `FB_MotionProfile`, `FB_SimCarDrive`, `ST_Param` | exists | `t00-motion.js` (exists) | ok |
| MOT-2 g-limit limits acceleration | `FB_CarControl` (fAccelLimit), `MAIN` (`MIN(fAccel, fGLimit*G)`) | exists | `t06-glimit.js` (exists) | ok |
| MOT-3 clamp to (0, 10 g] and flag | `F_SanitizeParams`, `GVL_Const.G_LIMIT_CEILING` | exists | `t07-glimit-clamp.js` (exists) | ok |
| MOT-4 effective accel and violation counter | `MAIN`, `FB_GLimitSupervisor`, `ST_Diagnostics` | exists | t06, t00 (violations = 0) | ok |
| MOT-5 independent of load/priority | `FB_MotionProfile` (no load input) | exists | m05-load-motion (planned, P4 re-run at 850 kg); t05 (speed with priority) | planned, not yet runnable |
| MOT-6 level within tolerance | `FB_MotionProfile`, `FB_TripRecorder.fLevelError` | exists | t00-motion | ok |

### 1.9 Load (LOAD)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| LOAD-1 simulated load, rated 1000 kg | `FB_SimLoad`, `ST_SimInputs.fLoadKg` (exists, unused), `SetLoad` | planned | t08, t09, m05 | ok |
| LOAD-2 full load bypass | `FB_CarControl`, `FB_Dispatcher` | planned | t09-full-load | ok |
| LOAD-3 overload blocks departure, hold doors, ignore Door Close, resume at <= rated | `FB_CarControl`, `FB_DoorControl` (bOverload input exists) | exists (partial) / planned | t08-overload | "resumes at or below rated" and "doors closing reopen" must be explicit checks |

### 1.10 Indicators (IND)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| IND-1 hall position indicators | `ST_CarState` via `FB_StatePublisher`; page draws | exists (data) / planned (page) | presenter checklist (P9) | no explicit checklist line |
| IND-2 lantern + chime | `FB_CarControl`, `ST_HallState.aLantern/aChimeCount` | planned | t01-hall-call; checklist "lantern on arrival" | ok |
| IND-3 car indicator: floor, dir, door, load flags | `FB_CarControl.M_FillState`, page | exists (partial) / planned | checklist | ok |
| IND-4 `PH` label | page (`app/public`) | planned | none | **GAP: add to P9 checklist (not listed)** |
| IND-5 current floor rule | `F_NearestFloor`, `F_FloorPassed`, `FB_CarControl` | exists | t00 checks stop floor only | **GAP: "last floor passed while moving" never asserted** (sample nFloor mid-trip, or a PLC-side check) |

### 1.11 Evil floor (EVIL)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| EVIL-1 red look, flames | `app/public/*` (P10) | planned | presenter checklist P10 | ok |
| EVIL-2 per-car arrival counter, not on parking | `FB_CarControl` (event; `ST_CarState.nEvilArrivalCount` exists) | planned (P4) | t14-evil-floor (+1), t11-parking (no event during parking) | ok |
| EVIL-3 `666` for 2 s, true floor in PLC | page | planned | checklist P10; t14 (floor = 13) | ok |
| EVIL-4 laugh sound, off by default | page (Web Audio) | planned | checklist P10 | ok |
| EVIL-5 spooky message timings | page | planned | checklist P10 | timings not measured |
| EVIL-6 slow doors 2x open, close unchanged, creak | `FB_EvilDoorTiming`, `FB_FloorTimingMap`, `I_FloorDoorTiming`, `FB_DoorControl`, `GVL_Const.EVIL_DOOR_SLOWDOWN` | exists (P3, uncommitted) | t14-evil-floor (PLAN P3 calls it `t14-evil-doors.js`), t15-normal-doors | page creak indicator not in checklist |
| EVIL-7 no floor-13 logic in door FB | `FB_DoorControl` (clean), `FB_FloorTimingMap`, `I_FloorDoorTiming`, `FB_NormalDoorTiming` | exists (P3, uncommitted) | P11 code review; t15 behaviour | review-only (acceptable) |

### 1.12 Node and page (WEB)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| WEB-1 ads-client, port 851, notifications | `app/lib/plc.js` (exists), `app/server.js` | exists (helper) / planned | P8 verify; t13-reconnect | subscription latency not measured |
| WEB-2 one vanilla page, WebSocket | `app/server.js`, `app/public/*` | planned | P9 verify (`node --check`, HTTP 200, WS smoke) | ok |
| WEB-3 commands acked, never lost/doubled | `plc.js sendCommand` (exists), `FB_CommandHandler`, `GVL_Api` | exists | `p01-foundation.js` (duplicate nSeq, unknown cmd); P8 100-press check (no named script) | **GAP: name the P8 100-press script (suggest w03-rapid-presses)** |
| WEB-4 localhost only | `app/server.js` | planned | none | **GAP: no check that the listener is 127.0.0.1 only** |
| WEB-5 reconnect + page disables controls | `plc.js`, `server.js`, page | planned | t13-reconnect, checklist "disconnect shows and disables controls" | ok |
| WEB-6 page contents (shaft, hall, car panels, params, diagnostics) | `app/public/*` | planned | presenter checklist | **GAP: diagnostics panel and parameter panel edits not in checklist** |
| WEB-7 2..64 floors, rebuild on config | `app/public/*`, `nConfigRevision` | planned | checklist "Apply 2, 15, 64 floors redraws" | ok |

### 1.13 Architecture (ARC)

| ID | POU / file | Status | Test | Gap? |
|---|---|---|---|---|
| ARC-1 SRP, separate FBs | Car/, Group/, Plant/, Supervision/, Api/ folders | partial | P11 review | `FB_CallRegistry`, `FB_Dispatcher`, `FB_ParkingManager`, `FB_PinAccess`, `FB_SimLoad` not yet created |
| ARC-2 interfaces (Dispatch, Parking, Access, CarDrive, DoorDrive) | `I_CarDrive`, `I_DoorDrive` exist; `I_DispatchStrategy`, `I_ParkingStrategy`, `I_AccessControl` planned | partial | P11 review | review-only |
| ARC-3 Liskov | `FB_SimCarDrive`/`FB_SimDoorDrive`, `FB_Normal/EvilDoorTiming` | exists (partial) | t15/t14 swap evidence | review-only |
| ARC-4 segregated car interfaces | `I_CarStatus` (exists, partial), `I_CarPanel` (exists, not in PLAN), `I_CarCommand` planned | partial | P11 review | see audit A-9 |
| ARC-5 static, interface refs checked | whole project | exists | P11 review; audit below (no `__NEW`, no pointers found) | review-only |
| ARC-6 naming, attributes, LREAL, no magic numbers | whole project | exists | audit below | review-only |
| ARC-7 small documented ADS surface | `GVL_Api`, `GVL_Param.stParam`, `docs/ADS-API.md` | exists | P11 review; `plc.js` uses only the four symbols | review-only |

### 1.14 Scenarios T-1 .. T-16

| ID | Scenario file | Exists? | Phase | Requirements covered | Remarks |
|---|---|---|---|---|---|
| T-1 | t01-hall-call.js | planned | 5 | DSP-1, CALL-3/4, IND-2 | add CALL-1 rejections |
| T-2 | t02-door-reverse.js | planned | 4 | DOOR-2/3, CALL-5 (add) | |
| T-3 | t03-door-close.js | planned | 3 | DOOR-4 | |
| T-4 | t04-obstruction.js | planned | 3 | DOOR-5, DOOR-4 | |
| T-5 | t05-priority.js | planned | 5 | PRI-1/2/3, MOT-5 | |
| T-6 | t06-glimit.js | **exists** | 2 | MOT-2/4 | |
| T-7 | t07-glimit-clamp.js | **exists** | 1 | MOT-3, CFG-6 (write path) | |
| T-8 | t08-overload.js | planned | 4 | LOAD-3, DOOR-4 | |
| T-9 | t09-full-load.js | planned | 5 | LOAD-2, DSP-3 | |
| T-10 | t10-penthouse.js | planned | 6 | PH-1..5 | split timeout test |
| T-11 | t11-parking.js | planned | 7 | PARK-1..3, PH-6, DOOR-6 | |
| T-12 | t12-apply-config.js | planned | 4 (PLC), 9 (page) | CFG-2/3, WEB-7 | |
| T-13 | t13-reconnect.js | planned | 8 | WEB-5 | needs PLC restart approval |
| T-14 | t14-evil-floor.js (P3 name `t14-evil-doors.js`) | planned | 3 (doors), 4 (event), 10 (page) | EVIL-2/6/7 | **file name differs between PLAN P3 and the list; pick one** |
| T-15 | t15-normal-doors.js | planned | 3/4 | EVIL-6 (negative) | |
| T-16 | t16-no-evil-floor.js | planned | 4 (PLC), 10 (page) | EVIL-2 (nFloors < 13), CFG-3 | |

Other planned scenarios: `c01-collective` (CALL-6, CALL-2), `m05-load-motion` (MOT-5, LOAD-1), `dsp-unassigned` (DSP-3/5), `dsp-hysteresis` (DSP-4), page presenter checklist (WEB-2/5/6/7, IND-1/3/4, PRI-4, EVIL-1/3/4/5, creak indicator).
Existing non-spec scenarios: `p01-foundation` (WEB-3 PLC side, heartbeat), `t00-motion` (MOT-1/6, MOT-4 count).

### 1.15 Gap list (spec IDs with no planned test, or only an unnamed/partial one)

No test at all: CFG-1 (dedicated), CFG-2 clamp/default, CFG-4 (review only), CFG-5, CALL-1, CALL-5, PRI-3, PH-5 second half (no hall calls after pickup), DSP-2 stop/reverse/load penalties, DSP-3 overloaded car, DOOR-2 "open only when level", IND-4, IND-5 (moving rule), WEB-4, PARK-2 shared floors, PARK-4 (unnamed), WEB-6 diagnostics/parameter panels, ARC-1..7 (review only).
Planned only as a prose bullet with no script name: PH-3 timeout test, PARK-4 cancel, WEB-3 100-press test, DOOR-2 interlock check in P3, CFG-6 persistence (re-runnable only with PLC restart approval).
Naming inconsistency: T-14 is `t14-evil-doors.js` in PLAN P3 and `t14-evil-floor` elsewhere.

## 2. Conventions audit of existing PLC code

Scope: all `*.TcPOU/*.TcDUT/*.TcGVL/*.TcIO` under `ElevatorPlc/` (Phases 1-2 committed, Phase 3 files uncommitted). Severity: **must-fix** / nit. Line numbers are raw file lines (CDATA XML) at the time of reading.

### 2.1 Clean checks (no findings)

- Attributes: all 3 GVLs have `{attribute 'qualified_only'}`; all 7 enums (`E_CarState`, `E_CommandResult`, `E_CommandType`, `E_Direction`, `E_DoorState`, `E_ProfilePhase`) have `qualified_only` and `strict` with explicit values; `E_CommandType` documents "add at the end".
- Naming prefixes: all FBs/functions/interfaces/structs/enums use `FB_ F_ I_ ST_ E_ GVL_`; variables use `b n f s st e a itf fb t` prefixes; methods `M_`. (Loop counters `i`, interface properties `Position`, `Creak` etc. follow Beckhoff property style.)
- No `__NEW`, `__DELETE`, `POINTER TO`, `ADR(` anywhere (grep).
- `EVIL_FLOOR` appears outside `GVL_Const` only in `FB_FloorTimingMap.M_Rebuild` (lines 20-21 of the logic). `EVIL_DOOR_SLOWDOWN` only in `FB_EvilDoorTiming`. `FB_DoorControl` has no floor-13 logic (EVIL-7 holds). The evil-arrival event does not exist yet (Phase 4).
- Interface references checked before use: `itfDrive`, `itfDoorDrive`, `itfTiming` (`FB_DoorControl`: `itfDrive = 0` guard + RETURN, `itfTiming <> 0` twice; `FB_CarControl`: `itfDrive <> 0` twice), `aStatus[i] <> 0` (`FB_StatePublisher`), `aPanel[n] = 0` via `M_ValidCar` and `aStatus[n] <> 0` (`FB_CommandHandler`), `aTiming[n] <> 0` (`FB_FloorTimingMap.M_TimingFor`). `FB_CarControl.M_Init` returns FALSE if a drive ref is 0.
- Loops: every loop runs to `GVL_Const.NUM_CARS`, `GVL_Const.MAX_FLOORS` or `GVL_Const.PROFILE_SOLVER_ITERATIONS`; no literal bounds.
- `LREAL` for all physics; all time-to-seconds conversion through `F_TimeToSeconds`.
- No unexplained literals in logic other than `0`, `1`, `-1` (direction), `/ 2` and `/ 6` kinematic factors (see 2.3). Parameter defaults live in `ST_Param` (the struct behind `GVL_Param.stParam`), which is where the spec wants them.
- Each public method and interface member has one short comment (FB_MotionProfile, FB_CarControl, FB_DoorControl, FB_FloorTimingMap, FB_CommandHandler, FB_SimCarDrive, FB_SimDoorDrive, all five interfaces).

### 2.2 Findings

| # | File / context | Finding | Severity |
|---|---|---|---|
| A-1 | none | No must-fix convention violation found in the committed code or in the Phase 3 working tree. | - |
| A-2 | `POUs/MAIN.TcPOU` ~line 58 | `bOverload := FALSE` hard-wired as an input to `FB_CarControl` (placeholder until `FB_SimLoad`, Phase 4). Not a magic number, but a stub: LOAD-3 path in `FB_DoorControl` is untestable until replaced. | nit (Phase 4 item) |
| A-3 | `Car/FB_CarControl.TcPOU` var `nCar` (decl line 21, assigned in `M_Init` ~line 176) | Written but never read. Remove, or use it once the car needs its index (Phase 4 `SimPlaceCar`/registry). | nit |
| A-4 | `Interfaces/I_CarStatus.TcIO` `M_FillState(VAR_IN_OUT stCar)` | The "read-only status" interface (ARC-4) contains a method that writes into a struct. Fine as a publisher helper, but the dispatcher (Phase 5) will see it on `I_CarStatus`. Consider moving it to a separate `I_CarStatePublisher`-style interface, or document that it only fills a caller-owned copy. | nit |
| A-5 | `Interfaces/I_CarPanel.TcIO`, `FB_CarControl.M_TestMove`, `FB_CommandHandler` `TestMoveCar` | `I_CarPanel` is not in PLAN's interface table, and mixes panel buttons with a test-only method (`M_TestMove`). It is planned to disappear in Phase 4 (`TestMoveCar` removed) but PLAN should mention `I_CarPanel` (or fold the door buttons into `I_CarCommand`). Also note ARC-4: `I_CarCommand` says "no door access", yet the door buttons now live on `I_CarPanel`; keep dispatcher on `I_CarStatus`/`I_CarCommand` only. | nit (doc) |
| A-6 | `Car/FB_FloorTimingMap.TcPOU` `M_Rebuild` `FOR i := 1 TO GVL_Const.MAX_FLOORS` | Loop runs to `MAX_FLOORS`, not `nFloorsActive` (CLAUDE.md: "all loops run to NUM_CARS / nFloorsActive"). Justified here: the whole array must be reset on a rebuild. Leave and add a one-word comment, or loop to `nFloors` and clear the rest. | nit |
| A-7 | `POUs/MAIN.TcPOU` lines 44, 48, 55, 64, 70, 85 (`// 1. Parameters` ... `// 6. State for Node`) | Section numbering comments restate the structure; they do mirror PLAN's call order, so acceptable. | nit (keep) |
| A-8 | `// Door Open button released.` in `I_CarPanel.TcIO` line 27, `FB_CarControl.TcPOU` line 132, `FB_DoorControl.TcPOU` line 146 | Comment only restates the method name `M_DoorOpenRelease`. | nit |
| A-9 | `Plant/FB_SimCarDrive.TcPOU`, `Car/FB_NormalDoorTiming`, `FB_EvilDoorTiming`, `FB_SimDoorDrive` | Property implementations (`Position`, `Velocity`, `Acceleration`, `Creak`, `OpenTimeFactor`, ...) carry no comment of their own; the interface members do. Consistent with "comment on each interface member"; no action. | nit (none needed) |
| A-10 | `Car/FB_MotionProfile.TcPOU` lines 370 and 376 (`fLo := fLo / 2;`, `fMid := (fLo + fHi) / 2;`) | Bisection halving factors in the braking solver. Same judgement call as 2.3, but algorithmic, not physical. | nit (judgement) |
| A-11 | `DUTs/ST_CarView.TcDUT` | `bFullLoad`, `bExpress`, `fLoadRatio`, `nParkTarget` are declared but never set by `FB_CarControl.M_View`. Intentional (later phases); flag so Phase 4-7 fills them and the dispatcher does not read zeros. | nit (WIP) |
| A-12 | `DUTs/ST_CarState.TcDUT` | `fLoadKg`, `bFullLoad`, `bExpress`, `nParkTarget`, `nStopCount`, `aCarCall`, `bAuthorised`, `nEvilArrivalCount` are not yet written by `M_FillState`. Documented as later phases in ADS-API; make sure the Phase 4 build fills `nStopCount`, `fLoadKg`. | nit (WIP) |
| A-13 | PLAN vs disk | `E_HallDir` (PLAN enum list) does not exist yet (Phase 5). `ST_SimInputs`, `ST_CarView`, `E_ProfilePhase` exist on disk but are not in PLAN's type list. | nit (doc) |
| A-14 | `Api/FB_CommandHandler.TcPOU` `M_ApplyConfig` | Accepts unconditionally (PLAN P1 says so); CFG-3 checks arrive in Phase 4. Not a convention issue, but until then spec CFG-3 is unmet; do not tick it in VERIFICATION. | nit (known) |
| A-15 | `Api/FB_CommandHandler.TcPOU` `SetObstruction` | `fValue <> 0` compares an LREAL to 0 (used as a boolean flag). Acceptable; ADS-API says "0 = clear, 1 = active" and nonzero is treated as active, which the doc does not say. | nit (doc) |

### 2.3 Magic-number judgement list (kinematic formula factors, listed separately as requested)

All in `Car/FB_MotionProfile.TcPOU`; these are the standard `s = ... a t^2 / 2`, `... j t^3 / 6`, `... j t^2 / 2` and `2 * j` terms of constant-jerk kinematics, not tunable values. Recommendation: leave as is, with the existing header comment (lines 4-8) stating the profile is analytic; naming them (`HALF`, `SIXTH`) would hurt readability.

| Lines | Method | Literal |
|---|---|---|
| 101-106 | `M_AccelState` (setup of segment ends) | `/ 2`, `/ 6` |
| 110-111, 116, 120-121 | `M_AccelState` (state at time) | `/ 2`, `/ 6` |
| 158-164 | `M_BrakeDistance` | `/ 2`, `/ 6`, `2 * fJerk` |
| 194-197, 201-202, 207, 211-212 | `M_BrakeState` | `/ 2`, `/ 6` |
| 229 | `M_MaxDecel` | `fAb * fAb / 2` (in `SQRT(j*v + a^2/2)`) |
| 370, 376 | `M_StartBraking` | `/ 2` (bisection, see A-10) |

No other numeric literal (other than 0, 1, -1) was found in executable code. Named constants used correctly: `ACCEL_EPSILON`, `POSITION_EPSILON`, `DOOR_EPSILON`, `PROFILE_SOLVER_ITERATIONS`, `TICKS_PER_SECOND`, `MS_PER_SECOND`, `G_STANDARD`, `PERCENT_FULL_SCALE`.

### 2.4 ARC-1..6 summary at this point in the build

| ARC | State |
|---|---|
| ARC-1 | Door, motion, g-limit supervision, plant, command handler, publisher already separate FBs. Registry/dispatcher/parking/access not yet built. |
| ARC-2 | `I_CarDrive`, `I_DoorDrive`, `I_FloorDoorTiming` in use; others planned. |
| ARC-3 | Sim drives and the two timing FBs are interchangeable behind their interfaces. |
| ARC-4 | `I_CarStatus` is separate from `I_CarPanel` (door buttons), but see A-4/A-5. |
| ARC-5 | Static instances only, all interface refs checked. Pass. |
| ARC-6 | Pass (see 2.1). |

## 3. ADS-API.md items for Phases 3-7

`ADS-API.md` already lists most fields and statuses (it was written ahead of the phases). What each phase must update or confirm:

**Phase 3 (doors, now in the working tree)**
- `E_CommandType` table: `DoorOpenPress`, `DoorOpenRelease`, `DoorClose`, `SetObstruction` -> implemented. Document the reject reasons actually produced: `car moving`, `not level at a floor`, `obstruction active`, `overload`, `car out of range`, `car not wired`.
- `SetObstruction`: `fValue <> 0` is active; activating while the car is moving is rejected (`car moving`); clearing is always accepted.
- `TestMoveCar`: now also rejected with `doors not closed`; reasons `floor out of range`, `car moving`, `already at floor`; a door cycle follows each arrival.
- `DoorOpenPress` from the API acts as press-and-hold (`bHold := TRUE`); the service must send `DoorOpenRelease`.
- `ST_CarState`: `eDoorState`, `fDoorPosition`, `bDoorCreak` (TRUE only while Opening at a themed floor), `bObstructed`, `bOverload` now populated. Note `bOverload` is hard-wired FALSE until Phase 4.
- `ST_TripRecord`: door fields already documented; add the rule "a reversed phase is not counted" and which transitions define each duration.

**Phase 4 (car control, load, Apply configuration)**
- `CarCall`, `SetLoad`, `SimPlaceCar` become implemented; document `nFloor` range, CALL-5 behaviour (acts as Door Open) and rejection reasons.
- `ApplyConfig`: CFG-3 rejection reasons (e.g. `car 2 moving`), side effects (calls cleared, cars above new top placed at top floor, timing map rebuilt, `nConfigRevision` + 1), plus the `nPenthouseFloor`/`fFloorHeight` apply rule.
- `TestMoveCar`: mark removed, rejected with `removed`; delete "Phases 2-3 only" wording and the test-harness note.
- `ST_CarState`: `fLoadKg`, `bFullLoad`, `bOverload`, `nStopCount`, `nNextStop`, `aCarCall`, `nEvilArrivalCount` semantics (+1 when doors start opening at floor 13, never on parking moves; `bDoorCreak`).
- `E_CarState` meanings in practice (`Stopping`, `AtFloor`, `Parking`) and `eDirection` semantics (service direction vs travel).

**Phase 5 (hall calls, dispatcher)**
- `HallCall`: `eDir` is `E_Direction` (Up/Down only); rejections for Up at the top and Down at floor 1; each repeated press increments `nPriority` up to `nPriorityMax`; reset on serve.
- `ST_HallCall`: `bLamp`, `nPriority`, `nAssignedCar` (0 = unassigned), `bAuthorised`. `ST_HallState`: `aLantern` (when set and cleared) and `aChimeCount` (+1 per lantern/chime).
- `ST_Diagnostics.nAssignmentChanges` meaning (DSP-4); remove the PLAN-only `E_HallDir` from any API description (not exposed).
- Document that full-load cars do not take hall calls and what the page should display.

**Phase 6 (penthouse)**
- `EnterPin`: `nCar` 0 = penthouse hall panel, 1..NUM_CARS = car; `sText` max 8 characters; result and reasons for wrong PIN, disabled penthouse, panel out of range.
- Validity rules: one call or `tAuthTimeout`; fields `ST_CarState.bAuthorised`, `ST_HallCall.bAuthorised`, `ST_Diagnostics.bHallAuthorised`, `nWrongPinCount`, `nAuthTimeouts`, `ST_CarState.bExpress`.
- Note that `sPenthousePin` is readable in plain text through `GVL_Param.stParam` (SPEC assumption 7); decide whether the page should hide it.
- `CarCall`/`HallCall` to the penthouse floor without authorisation: reject reasons.

**Phase 7 (parking)**
- `ST_CarState.nParkTarget`, `E_CarState.Parking`, `tParkDelay` meaning; park moves do not open doors and do not raise the evil event.
- `SimPlaceCar` rules (idle car, doors closed, floor range) as test setup for parking scenarios.

**Cross-cutting (any phase)**
- Keep the enum table in sync with PLAN list (`E_HallDir` internal only).
- Update the "Status" column of the `E_CommandType` table each phase and the "not implemented yet" sentence.
- State payload note for 64 floors (`aHall` x 64) once measured in Phase 8; subscription cycle and on-change guidance.
- Add `I_CarPanel` to nothing: it is PLC-internal, not part of the ADS surface (keep ADS-API restricted to ARC-7 symbols).
