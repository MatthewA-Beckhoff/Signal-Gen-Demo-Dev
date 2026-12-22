# Traceability: SPEC requirements to implementation and verification

Basis: `docs/SPEC.md` (approved), PLC sources in `ElevatorPlc/`, Node in `app/`, as of HEAD (Phases 1-10). Supersedes `TRACEABILITY-draft.md` (Phases 1-3 only; its conventions audit is not repeated here).

Scenario ids come from each file's `id` export, run with `node tests/run.js <id>` from `app/`:
`P1` p01-foundation, `MOTION` t00-motion, `COLLECTIVE` c01-collective, `MOT-5` m05-load-motion, `DSP-4` dsp-hysteresis, `DSP-5` dsp-unassigned, `WEB-3` w01-ws-commands, `T-1`..`T-16` t01..t16 (T-13 = t13-reconnect, needs `--with-restart`, which stops and restarts the PLC).
`page-smoke` = `node tests/tools/page-smoke.js` (headless, fake DOM and WebSocket, no PLC). Scenarios `T-13` and `WEB-3` start `app/server.js` themselves.
"Presenter" = manual browser check (PLAN Phase 9/10 checklist); no scripted browser test exists.
PLC paths are relative to `ElevatorPlc/`.

| ID | Requirement (short) | Implemented in | Verified by |
|---|---|---|---|
| CFG-1 | Floors 1..nFloors, lobby = 1 | `GVL_Const.LOBBY_FLOOR`, `POUs/F_FloorPosition`, `F_NearestFloor`, `F_FloorPassed` | MOTION (stop floors), T-12 (20 floors) |
| CFG-2 | 2 <= nFloors <= MAX_FLOORS (64), default 15 | `GVL_Const.MIN_FLOORS/MAX_FLOORS`, `Supervision/F_SanitizeParams` (clamp + flag), `DUTs/ST_Param` | T-12 (20), T-16 (12), page-smoke (2/15/64 floors); clamp and default untested |
| CFG-3 | Apply only when idle, doors closed; clears calls | `Api/FB_CommandHandler.M_ApplyConfig` (`GVL_Param.nFloorsApplied`), `Group/FB_CallRegistry.M_ClearAll` | T-12 (accepted idle, rejected while moving and doors open, calls cleared, cars re-placed), T-16 |
| CFG-4 | NUM_CARS constant, no code assumes 4 | `GVL_Const.NUM_CARS`; loops in MAIN, `FB_Dispatcher`, `FB_ParkingManager`, `FB_StatePublisher` | code review only |
| CFG-5 | Penthouse disabled if floor 0 or > nFloors | `POUs/F_PenthouseFloor`, `FB_CommandHandler` (EnterPin rejects), `FB_CallRegistry`, `FB_ZonedSpreadParking` | T-10 asserts penthouse active only; disabled case untested |
| CFG-6 | Parameters ADS-writable, persistent | `GVLs/GVL_Param` (`VAR_GLOBAL PERSISTENT`), `ST_Param`, `F_SanitizeParams`; `docs/ADS-API.md` | T-7 (write path), page-smoke (param write ms/s); persistence checked once by hand in Phase 1 |
| CALL-1 | Up everywhere except top, Down except floor 1 | `FB_CallRegistry.M_RegisterHallCall` | T-1 (Up at top and Down at 1 rejected), T-16, page-smoke (`hallButtons`) |
| CALL-2 | Car button per floor, Door Open/Close | `FB_CallRegistry.M_RegisterCarCall`, `FB_CarControl.M_DoorOpen/M_DoorClose` | COLLECTIVE, T-2, T-3, T-12 (out of range), page-smoke (60 car-call buttons, door buttons) |
| CALL-3 | Registers call, lamp lit until served | `FB_CallRegistry` (`bLamp`, `aCarCall`), `M_Publish` | T-1, COLLECTIVE (lamps lit, cleared in order), T-2, T-9 |
| CALL-4 | Served on stop + doors open (+ lantern for hall) | `FB_CarControl` (stop/serve), `FB_CallRegistry.M_ServeHall`, `M_ClearCarCall` | T-1, COLLECTIVE, T-9, T-10 |
| CALL-5 | Car call at standing floor with doors open = Door Open | `FB_CallRegistry.M_RegisterCarCall`, `FB_CommandHandler` (CarCall) | DOOR-3 (car call at the standing floor while Door Open is held) |
| CALL-6 | Collective selective operation | `FB_CarControl` (`M_NextStop`, direction logic) | COLLECTIVE (calls 7, 3, 5 served 3, 5, 7); T-12, T-14 |
| PRI-1 | First press 0, +1 per press, cap nPriorityMax | `FB_CallRegistry.M_RegisterHallCall` | T-1 (0 after first press), T-5 (capped at nPriorityMax), WEB-3 (rapid presses cap) |
| PRI-2 | Cost -= fPriorityCostWeight per level | `Group/FB_EtaDispatch.M_Cost` | T-5 (high-priority call served first) |
| PRI-3 | Priority resets when served | `FB_CallRegistry.M_ServeHall` | T-1, T-5 (priorities 0 after service) |
| PRI-4 | Page shows priority | `app/public/app.js` (`.prio` badge) | page-smoke (badge 'P3'), presenter |
| PH-1 | PH car button needs authorised car panel | `Access/FB_PinAccess`, `I_AccessControl`, `FB_CallRegistry.M_RegisterCarCall` | T-10 (no PIN, wrong PIN rejected; correct PIN accepted) |
| PH-2 | PH hall buttons need authorised hall panel | `FB_PinAccess` (panel 0), `FB_CallRegistry.M_RegisterHallCall` | T-10 (hall-panel section) |
| PH-3 | PIN, valid for one call or tAuthTimeout, wrong PIN rejected | `FB_PinAccess.M_Authorise/M_Consume/M_Cyclic`, `ST_Param.sPenthousePin/tAuthTimeout`, `ST_Diagnostics.nWrongPinCount/nAuthTimeouts` | T-10 (wrong PIN count, consumed after one call, timeout measured in PLC cycles) |
| PH-4 | Express up: out of hall assignment, only PH car call | `FB_CarControl` (`bExpress`, `M_HallAllowed`), `FB_CallRegistry.M_IsExpressUp`, `FB_Dispatcher` | T-10 (PH-only stop, other car call rejected, hall calls served by other cars) |
| PH-5 | Express down: empty, non-stop; no hall calls until first car call served | `FB_CallRegistry.M_ExpressDownFor`, `FB_CarControl` (`bAfterPickup`), `FB_Dispatcher` | T-10 (express-down section: no stop or assignment at intermediate floor, car call after pickup); "no hall calls after pickup" not asserted |
| PH-6 | No parking at PH | `Group/FB_ZonedSpreadParking` | T-11 |
| DSP-1 | One car per call, lowest ETA cost | `Group/FB_Dispatcher`, `FB_EtaDispatch`, `I_DispatchStrategy` | T-1 (nearest car assigned) |
| DSP-2 | Cost: travel, stop penalty, reverse, load, minus priority | `FB_EtaDispatch.M_Cost/M_TripTime` | T-1 (distance), T-5 (priority); stop, reverse and load terms untested |
| DSP-3 | Ineligible: express, full load, overloaded | `FB_Dispatcher` (eligibility), `I_CarStatus` / `ST_CarView` | T-9 (full load), DSP-5 (full and overloaded cars), T-10 (express) |
| DSP-4 | Re-evaluate every tDispatchInterval; hysteresis; decel lock | `FB_Dispatcher`, `FB_MotionProfile.M_StoppingPosition`, `ST_Diagnostics.nAssignmentChanges` | DSP-4, T-1 (assignment within one interval) |
| DSP-5 | No eligible car: stays registered, retried | `FB_Dispatcher`, `FB_CallRegistry` (`nAssignedCar` = 0) | DSP-5, T-5 (unassigned while cars full), WEB-3 |
| DOOR-1 | States Closed/Opening/Open/Closing, times | `Car/FB_DoorControl`, `E_DoorState`, `Plant/FB_SimDoorDrive`, `FB_TripRecorder` | T-3, T-4, T-15 (open and close times), T-14; dwell default not asserted directly |
| DOOR-2 | Move only closed; open only level | `FB_DoorControl` (`bAtFloor`, `bClosedAndLocked`), `FB_CarControl` | T-2 (samples: no motion with doors not closed), T-8; "open only when level" untested |
| DOOR-3 | Door Open: reverse, open, hold; ignored while moving | `FB_DoorControl.M_DoorOpen/M_DoorOpenRelease`, `FB_CarControl.M_DoorOpen` | T-2, T-3 (rejected while moving), T-14, page-smoke (press/release once), DOOR-3 (hold past tDwell + 2 s, car call does not end the hold) |
| DOOR-4 | Door Close: end dwell; ignored moving, obstructed, overloaded | `FB_DoorControl.M_DoorClose`, `FB_CarControl.M_DoorClose` | T-3, T-4 (ignored while obstructed), T-8 (ignored while overloaded) |
| DOOR-5 | Obstruction reverses closing doors, beats Door Close | `FB_SimDoorDrive`, `ST_SimInputs`, `FB_CommandHandler` SetObstruction | T-4, T-14 |
| DOOR-6 | Idle car parks with doors closed | `FB_CarControl` (idle state), `FB_ParkingManager` | T-11 (door samples), T-1 (lantern clears after close) |
| PARK-1 | Candidate after tParkDelay without calls | `Group/FB_ParkingManager` (`aReady`) | T-11 (tParkDelay shortened by the test) |
| PARK-2 | Lobby + evenly spread floors, never PH, share if few floors | `Group/FB_ZonedSpreadParking.M_ParkingFloors/M_Targets` | T-11 (nFloors 10: lobby included, one per car, no PH); shared floors (nFloors < cars) untested |
| PARK-3 | Minimal total travel; car on a park floor stays | `FB_ZonedSpreadParking.M_Targets/M_NextPermutation`, `FB_ParkingManager` | T-11 (total travel = optimum, cars on a park floor stay, no further moves) |
| PARK-4 | Park move has no door opening; cancelled on assignment | `FB_CarControl.M_Park/M_CancelPark`, `I_CarCommand` | T-11 (no door openings or evil events while parking; cancel scenario with hall call) |
| MOT-1 | S-curve with rated speed, accel, jerk, floor height | `Car/FB_MotionProfile`, `Plant/FB_SimCarDrive`, `ST_Param` | MOTION (peak v, a, jerk, trip time 22-24 s) |
| MOT-2 | fGLimit caps acceleration (default 0.15 g) | `POUs/MAIN` (`fAccelLimit := MIN(fAccel, fGLimit * G_STANDARD)`), `I_CarDrive` | T-6 (active limit and peak accel at two limits) |
| MOT-3 | fGLimit clamped to (0, 10 g], flagged | `Supervision/F_SanitizeParams`, `GVL_Const.G_LIMIT_CEILING`, `ST_Diagnostics.bGLimitClamped` | T-7 (12 g clamped to 10, flagged, counter, valid 0.05 g not flagged) |
| MOT-4 | Effective accel; per-cycle violation count | `Supervision/FB_GLimitSupervisor`, `ST_Diagnostics.nGLimitViolations` | T-6, MOTION, MOT-5 (violations = 0) |
| MOT-5 | Speed and accel independent of load and priority | `FB_MotionProfile` (no load input) | MOT-5 (empty vs loaded, deltas), T-5 (peak speed), T-9 (peak speed) |
| MOT-6 | Level within fLevelTolerance | `FB_MotionProfile`, `FB_TripRecorder.fLevelError` | MOTION, T-1, T-14, T-15, COLLECTIVE (level error checks) |
| LOAD-1 | Simulated load per car, rated 1000 kg | `Plant/FB_SimLoad`, `ST_SimInputs.fLoadKg`, `ST_Param.fRatedLoad`, SetLoad command | T-8, T-9, MOT-5, DSP-5; page-smoke (no load slider check), presenter |
| LOAD-2 | Full load: car calls only, bypass hall calls | `FB_CarControl` (`bFullLoad`), `FB_Dispatcher` | T-9, DSP-5, T-5, WEB-3 |
| LOAD-3 | Overload: no departure, doors open, Door Close ignored, resume at <= rated | `FB_CarControl` (`bOverload`), `FB_DoorControl` | T-8 (reopen, no departure, Door Close rejected, trip after unload) |
| IND-1 | Hall position indicators for each car | `Api/FB_StatePublisher` (`aCar[].nFloor`, `eDirection`); page `app.js` | presenter only (page-smoke builds the rows, does not assert indicator content) |
| IND-2 | Hall lantern + chime on arrival | `FB_CarControl` (arrival), `FB_CallRegistry.M_ClearLantern`, `ST_HallState.aLantern/aChimeCount`; page chime (Web Audio) | T-1 (lantern, chime count), T-10, page-smoke (lantern lit); audible chime: presenter |
| IND-3 | Car indicator: floor, direction, door, load flags | `FB_CarControl.M_FillState`, `ST_CarState`; page car panel (`full`/`over` badges) | page-smoke (car indicator), T-8/T-9 (flags in state); presenter |
| IND-4 | Penthouse shown as `PH` | page `page-logic.js` `floorLabel` | page-smoke (`floorLabel`, PH row label) |
| IND-5 | Current floor: nearest when stopped, last passed when moving | `POUs/F_NearestFloor`, `F_FloorPassed`, `FB_CarControl` | stopped case via stop-floor checks (MOTION, T-14); moving case not asserted |
| EVIL-1 | Red + flames floor 13, red 13 buttons, glowing car | `app/public/evil.css`, `evil.js` (decorate), `app.js` | page-smoke (evil band/row, 4 red buttons, glow, none at 12 floors); visual look: presenter |
| EVIL-2 | Per-car arrival counter on door opening at 13, not when parking | `FB_CarControl` (`nEvilArrivalCount`, line ~240), `ST_CarState` | T-14 (+1), T-15 (+0 at 12 and 14), T-16 (+0), T-11 (none while parking) |
| EVIL-3 | `666` for 2 s then back to 13, page-only | `app/public/evil.js` (`indicatorAt`) | page-smoke (666 on car and hall indicator, 13 after 2 s, no replay after reconnect); T-14 (PLC floor = 13) |
| EVIL-4 | Laugh sound, off until toggle | `evil.js` (`playLaugh`, `playCreak`), `index.html` `#sound-toggle` | page-smoke (toggle stays local only); audio itself: presenter. Sound is generated with Web Audio, not a bundled file (SPEC assumption 19) |
| EVIL-5 | Message 3 s, then "Just kidding" 2 s | `evil.js` (`messageAt`, `MSG_WELCOME`, `MSG_KIDDING`) | page-smoke (welcome, kidding at 3.1 s, cleared at 5.1 s) |
| EVIL-6 | Doors open at half speed at 13, creak indicator | `Car/FB_EvilDoorTiming`, `FB_FloorTimingMap`, `GVL_Const.EVIL_DOOR_SLOWDOWN`, `ST_CarState.bDoorCreak` | T-14 (open ~4 s, close 3 s, creak only while opening), T-15, T-16; page-smoke (creak indicator) |
| EVIL-7 | No floor-13 logic in the door FB | `I_FloorDoorTiming`, `FB_NormalDoorTiming`, `FB_EvilDoorTiming`, `FB_FloorTimingMap` (only user of `EVIL_FLOOR` besides `GVL_Const` and the arrival event) | code review; T-15 (behaviour through the interface) |
| WEB-1 | ads-client, port 851, subscriptions | `app/lib/plc.js`, `app/server.js` (`subscribe`, `SYM`) | T-13, WEB-3 (service runs against the PLC); P1 (`plc.js` handshake) |
| WEB-2 | One vanilla page served, state over WebSocket | `app/server.js`, `app/public/index.html`, `app.js`, `page-logic.js`, `evil.js`, `style.css`, `evil.css` | page-smoke (WebSocket to `/`), WEB-3, T-13 (WebSocket stays open); `status.html` is a second diagnostic page |
| WEB-3 | Commands acked and consumed, none lost or doubled | `lib/plc.js` `sendCommand` (serialized queue, nSeq), `server.js`, `FB_CommandHandler`, `GVL_Api` | WEB-3 (rapid presses through WebSocket), P1 (duplicate nSeq, unknown command), page-smoke (one press, one release) |
| WEB-4 | Localhost only, port 8080 | `server.js` (`HOST = '127.0.0.1'`, `allowedHosts`, Origin check) | page-smoke (URL only); no test of the listener or the 403 path (code review) |
| WEB-5 | Auto reconnect, page shows status, disables controls | `server.js` (reconnect, resubscribe, stale-state watchdog), `lib/plc.js`, `app.js` (`offline`), `page-logic.js` `backoffMs` | T-13 (needs `--with-restart`), page-smoke (disable, owed Door Open release, socket reconnect) |
| WEB-6 | Page contents: shaft, hall panels, car panels, params, diagnostics | `app/public/app.js`, `index.html` (`#shaft`, `.hall-row`, car panels, parameters, `#diag`) | page-smoke (hall rows, car-call buttons, PIN entries, param write, log); shaft motion, load slider, obstruction toggle, diagnostics panel: presenter |
| WEB-7 | Usable for 2..64 floors, rebuilds on config change | `app.js` (rebuild on `nFloorsActive`/revision), `page-logic.js` `bandHeight` | page-smoke (64, 12, 2 floors); T-12 (PLC side) |
| ARC-1 | One FB per responsibility | `Car/`, `Group/`, `Plant/`, `Supervision/`, `Access/`, `Api/` folders | code review |
| ARC-2 | Controllers depend on interfaces | `I_DispatchStrategy`, `I_ParkingStrategy`, `I_AccessControl`, `I_CarDrive`, `I_DoorDrive`, `I_FloorDoorTiming` | code review |
| ARC-3 | Implementations swappable | sim drives, normal/evil timing, strategies behind interfaces | code review; T-14/T-15 (timing swap behaviour) |
| ARC-4 | Segregated car status and command interfaces | `I_CarStatus`, `I_CarCommand`, `I_CarPanel`, `ST_CarView` | code review |
| ARC-5 | Static instances, `<> 0` checks | whole project (no `__NEW`, pointers) | code review (grep for `__NEW`, `POINTER`) |
| ARC-6 | Naming, attributes, LREAL, no magic numbers | whole project, `GVL_Const`, `GVL_Param` | code review; `plc_build` clean |
| ARC-7 | Small documented ADS surface | `GVLs/GVL_Api`, `GVL_Param.stParam`, `docs/ADS-API.md`; Node uses `SYM` in `server.js` and `plc.js` only | code review |
| T-1 | Hall call 5 Up, idle cars | scenario `app/tests/scenarios/t01-hall-call.js` | T-1 itself |
| T-2 | Car call while closing; Door Open | `t02-door-reverse.js` | T-2 itself |
| T-3 | Door Close during dwell | `t03-door-close.js` | T-3 itself |
| T-4 | Obstruction while closing, then Door Close | `t04-obstruction.js` | T-4 itself |
| T-5 | Two equal hall calls, one pressed 5x | `t05-priority.js` | T-5 itself |
| T-6 | Full trip, then 0.05 g | `t06-glimit.js` | T-6 itself |
| T-7 | fGLimit = 12 g clamped | `t07-glimit-clamp.js` | T-7 itself |
| T-8 | Load 1050 kg | `t08-overload.js` | T-8 itself |
| T-9 | Load 850 kg | `t09-full-load.js` | T-9 itself |
| T-10 | PH call without PIN / wrong / correct | `t10-penthouse.js` | T-10 itself |
| T-11 | Idle parking, nFloors = 10 | `t11-parking.js` | T-11 itself |
| T-12 | Apply nFloors = 20 idle / moving | `t12-apply-config.js` (page update part: page-smoke) | T-12 itself, page-smoke |
| T-13 | ADS disconnect and reconnect | `t13-reconnect.js` (stops and restarts the PLC, needs `--with-restart`) | T-13 itself |
| T-14 | Car call to floor 13 | `t14-evil-floor.js` | T-14 itself |
| T-15 | Car calls to 12 and 14 | `t15-normal-doors.js` | T-15 itself |
| T-16 | nFloors = 12 | `t16-no-evil-floor.js` (page side: page-smoke) | T-16 itself, page-smoke |

Extra scenarios outside the spec list: `P1` (foundation: heartbeat rate, command handshake), `MOTION` (profile limits), `COLLECTIVE` (CALL-6), `MOT-5`, `DSP-4`, `DSP-5`, `WEB-3` (see rows above).

## Gaps

88 rows: 72 requirement IDs (CFG 6, CALL 6, PRI 4, PH 6, DSP 5, DOOR 6, PARK 4, MOT 6, LOAD 3, IND 5, EVIL 7, WEB 7, ARC 7) and 16 scenario IDs (T-1..T-16).

Review only, by design (no automated test):
- CFG-4, ARC-1..7: code review (grep `NUM_CARS`, `__NEW`, `POINTER`); `plc_build` clean.
- EVIL-7: code review plus T-15 behaviour.

No automated test, nothing else covers it (open gaps):
- CFG-2 clamp of nFloors (write 1 or 65) and the default of 15.
- CFG-5 penthouse disabled (nPenthouseFloor 0 or > nFloors).
- CFG-6 persistence across a PLC restart (checked once by hand in Phase 1; re-run needs PLC restart approval).
- CALL-5: only the held-door case is tested (DOOR-3); a plain car call at the standing floor reopening closed doors is not.
- PH-5 second half: a car in express down takes no hall calls after pickup until its first car call is served.
- DSP-2 stop penalty, reverse penalty and load penalty terms.
- DOOR-1 default dwell value; DOOR-2 "door opens only when level".
- PARK-2 fewer floors than cars (shared floors).
- IND-5 "last floor passed while moving".
- WEB-4 listener bound to 127.0.0.1 and the Host/Origin 403 path (only the page URL is checked).

Covered by the presenter browser checklist only (no scripted browser test):
- IND-1 hall position indicator content, IND-3 (car panel fields), WEB-6 (shaft motion, load slider, obstruction toggle, diagnostics panel).
- EVIL-1 visual appearance, EVIL-4 audible laugh/creak, IND-2 audible chime; page-smoke checks only the class names, toggles and timeline.
- LOAD-1 page load slider.

Environment-dependent: T-13 and its page half of WEB-5 run only with `--with-restart` (PLC stop and start, needs presenter approval).
