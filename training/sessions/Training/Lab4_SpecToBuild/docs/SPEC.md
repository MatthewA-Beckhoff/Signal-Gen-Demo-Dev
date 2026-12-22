# Elevator Group Control — Specification

Status: **APPROVED** (2026-12-21, assumptions in §15 accepted)
Date: 2026-12-21

## 1. Purpose and scope

A TwinCAT 3 PLC program that controls a group of 4 passenger elevators in a building with a configurable number of floors.
It comes with a Node.js service that connects to the PLC over ADS, and a single HTML page for operating and monitoring the system.

All hardware is simulated in the PLC: car motion, doors, load, the obstruction sensor and the buttons. The design must let a real I/O layer replace the simulation later without changes to the control logic.

> **Safety notice.** This is a demonstration and training system. It implements no certified safety functions (no emergency stop, safety chain, overspeed governor or fire service) and does not comply with EN 81-20 / ASME A17.1. It must not be used to control real lifts.

### In scope
- Group dispatch of 4 cars, hall calls and car calls
- Door control with Door Open / Door Close buttons and an obstruction sensor
- Motion profile with speed, acceleration and jerk limits, and a configurable g-limit
- Call priority from repeated hall-call presses
- Restricted penthouse with express service
- Idle parking (zoned spread)
- Load simulation with overload and full-load bypass
- Hall position indicators and hall lanterns
- Floor 13, the "evil floor": red with flames, and a harmless prank when a car arrives there
- Node.js ADS service and a single HTML page
- ADS scenario tests

### Out of scope (decided in the interview)
- Emergency stop, alarm button, fire recall, out-of-service mode, independent service
- Unit-test framework (TcUnit)
- Real I/O hardware
- Pluggable choice of dispatch algorithm at runtime (see §6 for the design constraint)

## 2. Building and configuration

| ID | Requirement |
|---|---|
| CFG-1 | Floors are numbered `1..nFloors`. Floor 1 is the lobby. There are no basement floors. |
| CFG-2 | `nFloors` is a runtime parameter, 2 ≤ `nFloors` ≤ `MAX_FLOORS`. `MAX_FLOORS` is a compile-time constant (default 64) that sizes all arrays. The default `nFloors` is 15, so that both the penthouse (10) and the evil floor (13) exist. |
| CFG-3 | A change to `nFloors` takes effect only through an explicit **Apply configuration** command, and only while every car is idle with its doors closed. Otherwise the command is rejected with a reason. Applying it clears all calls. |
| CFG-4 | The number of cars is a compile-time constant `NUM_CARS` = 4. All logic loops over `NUM_CARS`; no code assumes 4. |
| CFG-5 | The penthouse floor `nPenthouseFloor` is a parameter, default 10. If `nPenthouseFloor` is 0 or greater than `nFloors`, penthouse restriction and express service are disabled. |
| CFG-6 | All tunable values (§9) are parameters, not literals, and are readable and writable over ADS. Configuration parameters keep their values across a PLC restart (persistent). |

## 3. Calls and buttons

| ID | Requirement |
|---|---|
| CALL-1 | Each floor has a hall **Up** button (every floor except the top) and a hall **Down** button (every floor except floor 1). |
| CALL-2 | Each car has a car-call button for every floor `1..nFloors`, plus **Door Open** and **Door Close**. |
| CALL-3 | A pressed button registers a call and lights its button lamp. The lamp stays lit until the call is served. |
| CALL-4 | A hall call is served when a car stops at that floor, opens its doors and shows a lantern in the call's direction. A car call is served when the car stops at that floor and opens its doors. |
| CALL-5 | A car call for the floor the car is standing at with its doors open (or opening/closing) is not registered. It acts as Door Open instead. |
| CALL-6 | A car moves in one direction while it has calls ahead of it in that direction, and reverses or goes idle when it has none (collective selective operation). |

## 4. Call priority ("press more → faster service")

Repeated presses make a hall call more urgent to the dispatcher. They **never** change car speed, acceleration or the g-limit.

| ID | Requirement |
|---|---|
| PRI-1 | The first press registers a hall call with priority 0. Each further press of the same registered call adds 1, up to `nPriorityMax` (default 5). |
| PRI-2 | Priority lowers that call's dispatch cost by `fPriorityCostWeight` seconds per level (default 5 s), so a higher-priority call is more likely to get a car sooner. |
| PRI-3 | Priority resets to 0 when the call is served. |
| PRI-4 | The HTML page shows each hall call's current priority. |

## 5. Penthouse (restricted + express)

| ID | Requirement |
|---|---|
| PH-1 | The penthouse car-call button in a car is accepted only after **authorisation** of that car's panel. |
| PH-2 | The hall call buttons on the penthouse floor are accepted only after **authorisation** of that floor's hall panel. |
| PH-3 | Authorisation is a PIN entered on the HTML page (simulating a key switch or card reader), checked in the PLC against `sPenthousePin` (default `"1010"`). It is valid for one call, or until `tAuthTimeout` (default 10 s) runs out. A wrong PIN is rejected and shown. |
| PH-4 | **Express up:** when a car has an authorised penthouse car call, it is no longer considered for hall-call assignments and accepts no new car calls other than the penthouse. It still serves car calls registered before the authorisation, then travels non-stop to the penthouse. |
| PH-5 | **Express down:** a car answering an authorised penthouse hall call travels empty and non-stop to the penthouse. After pickup it takes no hall calls until its first car-call destination has been served. |
| PH-6 | No car parks at the penthouse floor (§8). |

## 6. Dispatching

| ID | Requirement |
|---|---|
| DSP-1 | Each registered hall call is assigned to exactly one car: the one with the lowest **estimated time of arrival (ETA) cost**. |
| DSP-2 | The cost includes at least: travel time by the motion profile, `tStopPenalty` per stop already planned before the call, a penalty if the car must reverse to serve the call, a load penalty as load approaches `fFullLoadPercent`, and minus the priority bonus (PRI-2). |
| DSP-3 | These cars are not eligible: cars in express service (PH-4/5), cars at or above `fFullLoadPercent` load (they bypass hall calls), and overloaded cars. |
| DSP-4 | Assignments are re-evaluated every `tDispatchInterval` (default 500 ms). A call moves to another car only if that car's cost is lower by at least `tReassignHysteresis` (default 10 s) and the current car has not started decelerating for that call. |
| DSP-5 | If no car is eligible, the call stays registered and unassigned, and assignment is retried on every evaluation. |

## 7. Doors

| ID | Requirement |
|---|---|
| DOOR-1 | States: Closed, Opening, Open (dwell), Closing. Times `tDoorOpen` (default 2.0 s), `tDoorClose` (3.0 s) and `tDwell` (3.0 s). |
| DOOR-2 | **Interlock:** a car may move only with its doors fully closed. A door may open only when the car is stopped within `fLevelTolerance` (default 5 mm) of a floor. |
| DOOR-3 | **Door Open** (stopped at a floor only): reverses closing doors, opens closed doors, and while held keeps them open by restarting the dwell. It is ignored while the car is moving. |
| DOOR-4 | **Door Close** (stopped at a floor only): ends the dwell and starts closing at once. It is ignored while the car is moving, while the obstruction sensor is active and while the car is overloaded. |
| DOOR-5 | **Obstruction sensor** (simulated toggle per car): while active, closing doors reverse to fully open and the dwell restarts. It always beats Door Close. |
| DOOR-6 | An idle car parks with its doors closed. |

## 8. Idle parking (zoned spread)

| ID | Requirement |
|---|---|
| PARK-1 | A car with no calls and no assignment for `tParkDelay` (default 30 s) becomes a parking candidate. |
| PARK-2 | Parking floors are the lobby plus floors spread evenly over the rest of the building: one parking floor per car. The penthouse is never a parking floor. With fewer floors than cars, several cars share a floor. |
| PARK-3 | Idle cars are matched to free parking floors so that total travel is minimal. A car already on a parking floor stays there. |
| PARK-4 | A parking move is a normal trip without door opening at the destination. It is cancelled immediately if the car gets an assignment. |

## 9. Motion and g-limit

| ID | Requirement |
|---|---|
| MOT-1 | Each car follows a jerk-limited (S-curve) profile with `fRatedSpeed` (default 2.5 m/s), `fAccel` (default 1.0 m/s² ≈ 0.10 g) and `fJerk` (default 2.0 m/s³). Floor height `fFloorHeight` is uniform (default 3.5 m). |
| MOT-2 | **G-limit:** `fGLimit` (in g) limits the magnitude of the car's acceleration and deceleration relative to the shaft (gravity not included). Default **0.15 g**. |
| MOT-3 | `fGLimit` is clamped to the range (0, **10 g**]. 10 g is the hard ceiling from the original requirement; normal operation stays far below it. A write above 10 g is clamped and flagged. |
| MOT-4 | The acceleration actually used is `MIN(fAccel, fGLimit × 9.80665)`. The PLC monitors the simulated car acceleration every cycle and counts any cycle in which it exceeds the g-limit (expected count: 0). |
| MOT-5 | Speed and acceleration do not depend on load or call priority. A loaded car below overload moves exactly like an empty one. |
| MOT-6 | A car stops level with the target floor to within `fLevelTolerance`. |

## 10. Load

| ID | Requirement |
|---|---|
| LOAD-1 | Each car has a simulated load in kg, set from the HTML page. Rated load `fRatedLoad` defaults to 1000 kg. |
| LOAD-2 | **Full load:** at or above `fFullLoadPercent` (default 80 %), the car serves only its car calls and bypasses hall calls (DSP-3). |
| LOAD-3 | **Overload:** above 100 % of rated load, the car will not depart. Its doors stay open, Door Close is ignored and an overload indicator is shown. Normal operation resumes once the load is at or below rated. |

## 11. Indicators

| ID | Requirement |
|---|---|
| IND-1 | **Hall position indicators:** every floor shows, for each of the 4 cars, the car's current floor and its travel direction (up / down / none). |
| IND-2 | **Hall lantern:** when a car arrives to serve a hall call, that floor shows a direction lantern for that car and raises a chime event. |
| IND-3 | **Car position indicator:** each car shows its current floor, direction, door state and the overload/full-load status. |
| IND-4 | The penthouse floor is shown as `PH` on indicators and buttons. All other floors show their number. |
| IND-5 | "Current floor" is the nearest floor while the car is stopped, and the last floor passed while it is moving. |

## 11a. Floor 13 — the evil floor

Floor 13 is always the evil floor: it's a named constant `EVIL_FLOOR` = 13, with no parameter and no off switch. If `nFloors` < 13 the floor doesn't exist and nothing in this section applies. Every prank is cosmetic or a bounded slowdown. None of them may override an interlock, the obstruction sensor, overload, the g-limit or dispatching.

| ID | Requirement |
|---|---|
| EVIL-1 | **Look:** the floor 13 hall panel and its band in the shaft view are red with animated CSS flames. The `13` car-call button in every car is red. A car standing at floor 13 glows red in the shaft view and on its car panel. |
| EVIL-2 | **Arrival event:** when a car stops at floor 13 and its doors start opening, the PLC raises a per-car evil-arrival event (an incrementing counter, so the page can't miss an event or replay it). Parking moves don't raise it, because doors don't open on them. |
| EVIL-3 | **Evil indicator:** on the event, the page shows `666` on that car's position indicator and the floor 13 hall indicator for 2 s, flickers, then returns to `13`. The PLC's reported floor is always the true floor; the `666` exists only in the page. |
| EVIL-4 | **Evil laugh:** on the event, the page plays a short evil-laugh / creaky-door sound (an audio file bundled with the page). Sound is off until the user enables it with a sound toggle on the page, as browsers require. |
| EVIL-5 | **Spooky message:** on the event, the car panel shows "Welcome to Floor 13… you may never leave" for 3 s, then "Just kidding! 😈" for 2 s. |
| EVIL-6 | **Creepy slow doors:** at floor 13, doors open at half speed (`tDoorOpen × EVIL_DOOR_SLOWDOWN`, constant = 2, so 4 s by default). The page shows a creak indicator. Door Open, Door Close, the obstruction sensor, the dwell and all interlocks behave exactly as on every other floor. Door closing speed is unchanged. |
| EVIL-7 | **Design:** the door FB must not contain floor-13 logic. Per-floor door timing comes through an interface (e.g. `I_FloorDoorTiming`) with a normal and an evil implementation, so another themed floor could be added without changing the door FB (open/closed principle). |

## 12. Node.js service and HTML page

| ID | Requirement |
|---|---|
| WEB-1 | A Node.js (LTS) service connects to the PLC with the `ads-client` npm package (local target, PLC port 851). It subscribes to PLC state with ADS notifications. |
| WEB-2 | The service serves **one** HTML page (vanilla HTML/CSS/JS, no build step, no frontend framework) and pushes state to it over WebSocket. |
| WEB-3 | Commands from the page (button presses, PIN entry, load, obstruction, parameters, Apply configuration) go over WebSocket to the service, which writes them to PLC command variables. The PLC acknowledges and consumes each command, so a press can never be lost or applied twice. |
| WEB-4 | The service listens on localhost only (default port 8080). There is no user login. |
| WEB-5 | When the ADS connection drops, the service reconnects automatically. The page shows the connection status and disables its controls while disconnected. |
| WEB-6 | The page shows: a shaft view with all 4 cars moving live; each floor's hall panel (Up/Down buttons with lamps and priority, position indicators, lanterns); each car's panel (car-call buttons, Door Open/Close, PIN entry, load slider, obstruction toggle, status); a parameter panel; and diagnostics (g-limit violation count, rejected commands, wrong PINs). |
| WEB-7 | The page stays usable with `nFloors` from 2 to 64 and rebuilds itself when the configuration changes. |

## 13. Architecture constraints (SOLID, reuse)

| ID | Requirement |
|---|---|
| ARC-1 | **Single responsibility:** separate function blocks for door control, motion profile, car control (direction and stop logic), call registry, dispatcher, parking, penthouse access, g-limit supervision, and the simulated plant. |
| ARC-2 | **Open/closed + dependency inversion:** controllers depend on interfaces, not on concrete FBs. At minimum: `I_DispatchStrategy` (ETA cost is the first implementation), `I_ParkingStrategy` (zoned spread), `I_AccessControl` (PIN), `I_CarDrive` and `I_DoorDrive` (the simulated plant now, real I/O later). Adding a strategy must not change existing ones. |
| ARC-3 | **Liskov:** any implementation of an interface can be swapped in without changing the callers. |
| ARC-4 | **Interface segregation:** small interfaces. A car exposes separate read-only status and command interfaces, so the dispatcher can't command doors, for example. |
| ARC-5 | Static instances only, selected through interface references. No `__NEW` or dynamic memory in the real-time task. Every interface reference is checked `<> 0` before it is called. |
| ARC-6 | Beckhoff naming (`FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_`; variable prefixes `b n f s st e a itf fb p ref`). `{attribute 'qualified_only'}` on GVLs and enums, `{attribute 'strict'}` on enums. `LREAL` for physics. No magic numbers: parameters live in `GVL_Param`, constants are named. |
| ARC-7 | The ADS interface to Node is a small, documented set of structured variables (state, commands, parameters). Node never writes internal variables. |

## 14. Verification (ADS scenario tests)

Scenarios run on the running target over ADS, scripted with Node (`ads-client`) so they are repeatable. Each reports measured values.

| ID | Scenario | Pass criterion |
|---|---|---|
| T-1 | Hall call at floor 5 Up, all cars idle | Nearest eligible car is assigned, arrives, opens its doors and shows the Up lantern. Call lamp clears. |
| T-2 | Car call while doors closing; Door Open pressed | Doors reverse. No motion until closed. |
| T-3 | Door Close during dwell | Doors start closing within one dispatch/door cycle; dwell measured shorter than `tDwell`. |
| T-4 | Obstruction while closing, then Door Close | Doors reopen. Door Close is ignored while obstructed. |
| T-5 | Two equal hall calls, one pressed 5× | The higher-priority call is assigned and served first. Car speed is unchanged (measured peak speed = `fRatedSpeed` ± tolerance). |
| T-6 | Full-length trip, then `fGLimit` set to 0.05 g | Measured peak \|acceleration\| ≤ g-limit in both runs. Violation counter = 0. |
| T-7 | Write `fGLimit` = 12 g | Value clamped to 10 g and flagged. |
| T-8 | Load 1050 kg | Car does not depart. Doors stay open. Door Close is ignored. |
| T-9 | Load 850 kg | Car bypasses hall calls and serves car calls. |
| T-10 | PH car call without PIN / wrong PIN / correct PIN | Rejected / rejected / accepted with a non-stop trip to PH, ignoring intermediate hall calls. |
| T-11 | All cars idle for `tParkDelay` (nFloors = 10) | Cars park at the lobby and spread floors, never at PH. Doors are closed. |
| T-12 | Apply nFloors = 20 while idle; try while moving | Accepted / rejected. Indicators and page update. |
| T-13 | Disconnect and reconnect ADS | Page shows disconnected, then recovers without a restart. |
| T-14 | Car call to floor 13 (nFloors = 15) | Evil-arrival counter increments by exactly 1. Measured door opening time ≈ 2 × `tDoorOpen` and closing time = `tDoorClose`. Door Open and obstruction still reverse closing doors. Reported floor = 13. |
| T-15 | Car call to floor 12 and floor 14 | No evil event. Door opening time = `tDoorOpen`. |
| T-16 | nFloors = 12 | No floor 13 and no evil visuals or events. |

## 15. Assumptions (please review)

1. **Platform:** a new PLC project is added to the open `Lab4_SpecToBuild` TwinCAT solution, which currently contains no PLC project. PlcTask cycle time is **10 ms**.
2. **Conventions:** the PLC conventions in the workspace `CLAUDE.md` (naming, no dynamic memory, interface checks, no magic numbers) also apply here, although that file was written for the Signal Generator demo.
3. **Floors:** floor 1 is the lobby, there are no basements and all floors have the same height (3.5 m).
4. **Motion defaults:** 2.5 m/s, 1.0 m/s², 2.0 m/s³. These are typical mid-rise passenger values.
5. **G-limit:** the g-limit is the car's acceleration relative to the shaft, excluding gravity. The default is 0.15 g and the hard ceiling is 10 g.
6. **Priority:** priority affects dispatch only (your answer). "Faster" means the call is served sooner, not that the car moves faster.
7. **Penthouse PIN:** the PIN is a plain-text PLC parameter. It is a simulation of a key switch and is not real security.
8. **Penthouse express rules:** the details in PH-4/PH-5 are mine. In particular, car calls registered before authorisation are still served.
9. **Load numbers:** rated 1000 kg, full load at 80 %, overload above 100 %.
10. **Car count:** fixed at 4 by a compile-time constant. Changing it needs a rebuild.
11. **Parking:** "zoned spread" means one car at the lobby and the rest at evenly spaced floors. Parking starts after 30 s idle.
12. **Door timings:** 2 s open, 3 s close, 3 s dwell.
13. **Node service:** localhost only, no authentication, port 8080. The ADS target is the local runtime, PLC port 851.
14. **Not chosen:** you chose no special operating modes. There is therefore **no emergency stop or alarm** in the system. That is acceptable only because everything is simulated.
15. **Scenario tests:** the tests are a Node script, not manual ads-mcp calls, so they can be repeated.
16. **Default floor count:** the default `nFloors` is **15**, so both floor 10 (penthouse) and floor 13 (evil floor) exist. This puts the "penthouse" below 5 floors. Keep floor 10 as the penthouse as you specified, or say if you'd rather set nFloors = 10 and make the evil floor only appear in taller buildings.
17. **Prank details:** the `666` (2 s), the message text and timing, and the 2× door slowdown are my choices. The pranks run on every arrival at 13, not just the first.
18. **Visual pranks live in the page:** the `666`, sound and message are page effects triggered by a PLC event. Only the door slowdown changes PLC behaviour, so PLC data stays truthful for anything else that reads it.
19. **Laugh sound:** I'll bundle a short laugh sound with the page. The executing agent must use a royalty-free or self-made sound (e.g. generated with the Web Audio API) rather than a copyrighted clip.

## 16. Open points

- None blocking. Please confirm or correct the assumptions in §15, especially 1, 6, 8, 14 and 16.
