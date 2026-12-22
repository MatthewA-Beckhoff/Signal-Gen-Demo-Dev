# Elevator Group Control: Specification

**Status:** Draft v0.2, review answers from 2026-12-02 included, awaiting approval
**Platform:** TwinCAT 3.1.4026, local runtime (VM, one isolated real-time core), PLC in `Lab4_SpecToBuild.sln`, plus a local HTML control page served by Node.js
**Purpose:** Control two elevator cars serving 13 floors. Hoist, doors and buttons are simulated in the PLC. The design is SOLID object-oriented Structured Text, so real I/O can later replace the simulation without changing the control logic.

---

## 1. Goals

1. Two cars and 13 floors, with one group dispatcher that assigns every hall call to exactly one car.
2. Every button does something you can see: it registers a call, lights its lamp, and the call gets served. Door Open and Door Close change what the doors do.
3. Safe by construction:
   - A car never moves unless its doors are closed and locked.
   - Doors never open unless the car is stopped and level at a floor.
   - A runtime monitor proves both.
4. SOLID design. The dispatcher, cars, doors, hoists and buttons sit behind small interfaces. Swapping the simulation for real I/O replaces only the simulated FBs.
5. Testable without hardware, using three things:
   - a simulated plant;
   - an in-PLC scenario runner;
   - an HTML page that drives the same simulated inputs.

## 2. Out of scope

- Fire service and emergency recall
- Earthquake mode
- Load weighing and overload
- Destination dispatch
- Independent or attendant service
- Emergency stop (decided against)
- Car call cancellation
- Energy-saving modes
- Real I/O
- TwinCAT HMI
- TcUnit or other test frameworks
- Correction runs after a power loss

## 3. Building and plant model

| Item | Default (in `GVL_Param`) |
|---|---|
| Floors | 13, index 1…13, labelled "1"…"13", lobby = 1. Each floor's label and theme come from a PLC config array (`E_FloorTheme`: Normal, Evil). Floor 13 has the Evil theme |
| Evil floor | Floor 13 looks different in the HTML page: red buttons and flames (§10). It works exactly like any other floor |
| Cars | 2 (Car 1, Car 2), both serve every floor, in separate shafts |
| Scalability | Floor count and car count are constants. The logic must not assume 2 or 13 |
| Floor height | 3.5 m, uniform |
| Rated speed / acceleration | 1.6 m/s / 1.0 m/s² (trapezoidal profile, jerk ignored) |
| Levelling tolerance | ±5 mm |
| Door travel | 2.0 s to open, 2.0 s to close |
| Door dwell | 3.0 s at a hall call stop, 2.0 s at a car-call-only stop |
| Door Close minimum open time | 1.0 s after the doors are fully open |
| Nudging | Starts after doors are held open 20 s beyond the dwell. Doors close at 50 % speed with the buzzer on |
| Hall call reassignment | Starts after doors are held open 10 s beyond the dwell |
| Parking delay | 10 s with no calls before an idle car returns to the lobby |
| Start state | Both cars at floor 1, doors closed, no calls. Calls and positions are not persistent |

**Simulation clock:** all timing comes from one clock: task `dt` × time scale. The time scale runs from 1 to 10 and defaults to 1. Control logic uses no `TON` timers, so tests can run fast-forward. Timing acceptance tests run at a time scale of 1.

**Task:** `PlcTask`, 1 ms, on the isolated core agreed before the first activation.

## 4. Buttons and lamps

| Where | Buttons | Lamp / indicator |
|---|---|---|
| Each floor | Up (floors 1–12) and Down (floors 2–13): 24 hall buttons | Lit from registration until a car arrives and announces that direction |
| Each car | 13 floor buttons, Door Open, Door Close | Floor lamp lit until served. Car status (§9) gives position and direction |
| Each car (simulated sensors and switches) | Light curtain obstruction, Out-of-service key | Out-of-service status, nudging buzzer |

**Simulated buttons:** every simulated button has two inputs, so one write equals one realistic press:

- **Tap:** one write presses the button. The simulation releases it after 200 ms.
- **Hold:** pressed until written FALSE. Door Open uses this to keep the doors open.

All operator and test inputs are BOOL, INT or LREAL, never enums, because ads-mcp can't write enums.

**Coincident calls:** sometimes a car is already at the floor that was called:

- A hall call at a floor where a car is stopped (doors not yet locked) and announcing that direction, or idle there, is served immediately. The doors reopen, or the dwell restarts, and no call is stored.
- A car call for the floor the car is stopped at does the same.

## 5. Car behaviour (directional collective)

1. A car keeps travelling in its current direction while it has stops ahead. Stops are its car calls and the hall calls assigned to it. When none are left, it reverses or goes idle.
2. A car stops at a floor in three cases:
   - it has a car call there;
   - it has an assigned hall call there in its travel direction;
   - it has an assigned opposite-direction hall call there and that floor is its turnaround point.
3. A car commits only to stops it can still decelerate for. A stop it has already passed is served on the way back.
4. On arrival, the car announces its next direction:
   - it continues in its current direction if it has stops ahead, or a hall call at this floor in that direction;
   - otherwise it reverses, or announces no direction if it has no stops left.

   It clears the car call and only the hall call that matches the announced direction.
5. **Parking:** if a car has no calls for the parking delay (10 s), it returns to the lobby.
   - It travels with its doors closed and keeps them closed when it arrives.
   - It stays available to the dispatcher throughout the trip.
   - If a call is assigned during the trip, the car re-plans from its current position and speed.
   - A car that is already at the lobby, or is out of service, does not park.

## 6. Doors

| Input | Behaviour |
|---|---|
| (arrival) | Open, then dwell (3.0 s or 2.0 s), then close |
| Door Open | While closing: reverse and reopen. While open: restart the dwell. While held: stay open. While moving: ignored |
| Door Close | While fully open: start closing once the minimum open time (1.0 s) has passed. Ignored while Door Open is held, the doorway is obstructed, or the car is moving |
| Obstruction | While closing: reverse and reopen. While open: hold open |
| Nudging | Doors held open 20 s beyond the dwell close at 50 % speed with the buzzer on, ignoring Door Open and the light curtain. As in real nudging, the reduced speed is the protection. Nudging ends when the doors are closed and locked |

## 7. Group dispatcher (ETA cost)

- Every hall call (floor + direction) is assigned to exactly one available car as soon as it is registered.
- **Cost** is the estimated time for the car to arrive and open for that call in the right direction. It counts:
  - travel along the car's sweep, including any turnaround, at the profile speed;
  - a full door cycle for every committed stop before the call;
  - the car's remaining door time if it is currently stopped.

  The lowest cost wins. A tie goes to the car with fewer committed stops, then to Car 1.
- **Assignments are fixed once made** so lamps and cars don't flip-flop. There is one exception: when a car becomes unavailable, its hall calls are reassigned in the same cycle. A car is unavailable when it is out of service or its doors have been held open 10 s beyond the dwell.
- If no car is available, the call stays registered, with its lamp lit, until a car becomes available.
- **Out of service** (key switch):
  - The car's hall calls are reassigned and its car calls are cleared.
  - It stops at its next reachable floor, opens its doors and ignores all calls.
  - Turning the key off closes the doors and returns the car to service idle.

## 8. PLC architecture (SOLID)

```
MAIN
 └─ fbSystem : FB_ElevatorSystem            wires the object graph, runs one cycle in a fixed order
     ├─ fbClock      : FB_SimClock                    dt × time scale
     ├─ aHallButtons : FB_SimButton    (I_Button)     24 hall buttons
     ├─ fbHallCalls  : FB_HallCallRegistry (I_HallCalls)  registered calls, lamps, car assignment
     ├─ fbDispatcher : FB_EtaDispatcher (I_Dispatcher)    assigns unassigned hall calls
     ├─ aCars[1..2]  : FB_Car          (I_CarStatus)  motion state machine, orchestration
     │    ├─ fbStopPlan : FB_StopPlan                 car calls + assigned hall calls, next stop, ETA
     │    ├─ fbDoorCtrl : FB_DoorController           dwell, Door Open/Close, obstruction, nudging
     │    ├─ itfDoor    : I_Door   ← FB_SimDoor       (real door operator later: new FB only)
     │    ├─ itfHoist   : I_Hoist  ← FB_SimHoist      (real drive later: new FB only)
     │    └─ aButtons   : FB_SimButton (I_Button)     13 floor buttons + Door Open + Door Close
     ├─ fbMonitor    : FB_SafetyMonitor               reads I_CarStatus only, latches violations
     ├─ fbStats      : FB_TrafficStats                hall call wait times
     └─ fbScenario   : FB_ScenarioRunner              test only, presses simulated buttons
```

| Interface | Responsibility | Implemented by |
|---|---|---|
| `I_Button` | Pressed (edge), held, lamp | `FB_SimButton` |
| `I_Door` | Open / close / nudge; closed and locked, fully open, obstructed, position % | `FB_SimDoor` |
| `I_Hoist` | Move to position / stop; position, velocity, stopping distance, level | `FB_SimHoist` |
| `I_CarStatus` | Read-only car view for the dispatcher, monitor and UI: floor, position, direction, state, available, estimated arrival | `FB_Car` |
| `I_HallCalls` | Register, assign, clear and query hall calls | `FB_HallCallRegistry` |
| `I_Dispatcher` | Assign unassigned hall calls to available cars | `FB_EtaDispatcher` |

| Principle | Where it shows |
|---|---|
| **S**ingle responsibility | The stop plan decides where to stop, the door controller decides when doors move, the hoist and door simulations only simulate, the dispatcher only assigns |
| **O**pen/closed | A new dispatch strategy is one new FB implementing `I_Dispatcher`. Real I/O is new FBs implementing `I_Door` and `I_Hoist`. `FB_Car` doesn't change |
| **L**iskov substitution | Any `I_Door` or `I_Hoist` works in any car. Any `I_Dispatcher` works with the registry |
| **I**nterface segregation | The dispatcher and monitor see only `I_CarStatus`, never car internals or commands |
| **D**ependency inversion | Cars depend on `I_Door`, `I_Hoist` and `I_HallCalls`. Concrete FBs are injected by `FB_ElevatorSystem` |

**Car states** (`E_CarState`): Idle, Moving, Parking (heading to the lobby, no calls), AtFloor (door cycle in progress), OutOfService. The door controller has its own states (`E_DoorState`): Closed, Opening, Open, Closing, Nudging.

**Build constraints:**

- Structured Text with Beckhoff naming (`FB_ I_ ST_ E_ GVL_ F_`; prefixes `b n f s st e a itf fb`).
- `{attribute 'qualified_only'}` on GVLs and enums, `{attribute 'strict'}` on enums.
- `LREAL` for physics.
- No magic numbers.
- No `__NEW`.
- Every interface reference is checked `<> 0` before use.
- Interfaces and their methods and properties are created through the **Automation Interface** (`TcAutomation.psm1`). Code, build and activation go through sysman-mcp.

## 9. Status and diagnostics (read-only)

| Scope | Values |
|---|---|
| Per car | Position (mm), floor (nearest, plus label), velocity, direction arrow, announced direction, car state, door state and %, nudging buzzer, available, car call lamps, assigned hall calls |
| Group | Hall call lamps plus the assigned car for each call, calls served, average and maximum hall call wait time, safety violation count and first violation code |

Wait time runs from hall call registration until the doors start opening for that call.

**Safety monitor invariants** (violations are latched and counted, and only cleared by an explicit reset):

1. Car velocity ≠ 0 ⇒ doors closed and locked.
2. Doors not closed ⇒ car stopped and within levelling tolerance of a floor.
3. Car position within floor 1 … floor 13, and speed ≤ rated speed.
4. Every registered hall call is assigned to at most one car, and to exactly one when any car is available.

## 10. HTML control page

| Item | Decision |
|---|---|
| Page | One static `ui/index.html`, vanilla JS and CSS, no CDN or framework, works offline |
| Bridge | `ui/server.js` on Node.js 22. Its only dependency is `ads-client`, pinned to 2.2.0. It uses Node's built-in `http` module and listens on `http://localhost:8080` only. `package.json` and `package-lock.json` are committed; `node_modules/` is git-ignored |
| PLC connection | Local runtime, `targetAmsNetId` `127.0.0.1.1.1`, port 851. This needs the ADS router's TCP loopback, which has been on by default since TwinCAT 4024.5 (the router listens on 48898 here). If loopback turns out to be blocked, enabling it means a registry change and a TwinCAT restart, so Claude stops and asks instead of doing it |
| API | `GET /api/config`: floor labels and themes, read once. `GET /api/status`: one ADS read of a status struct, returned as JSON. `POST /api/input`: writes to whitelisted simulated inputs only |
| Refresh | ~5 Hz polling. The bridge reconnects automatically after an activation or PLC restart, because symbol versions change |
| Content | Building view (13 floors × 2 shafts, moving cars, door opening, floor labels); Up/Down hall buttons with lamps and assigned car; a panel per car (13 floor buttons, Door Open press-and-hold, Door Close, obstruction toggle, out-of-service key); per-car status, including Parking; nudging buzzer; KPIs; safety violations; time-scale control; scenario runner |
| Evil floor | Floors with the Evil theme (floor 13) are drawn from the PLC config, not hard-coded in the page. Their hall buttons and car buttons are red, and animated CSS flames burn along that floor in both shafts. No image files or external assets |
| Stuck holds | The bridge releases any Hold input that the page hasn't refreshed within 1 s, so a closed tab can't keep doors open. Nudging is the backstop |

## 11. Verification and acceptance

1. `plc_build`: 0 errors and 0 warnings in project code.
2. The configuration activates and runs with no cycle-time exceedances.
3. The following are measured on the running PLC over ADS at time scale 1:

   | Test | Pass criterion |
   |---|---|
   | Car 1, floor 1 → 13 | Travel time 27.85 s ±2 %, peak speed 1.6 m/s ±1 %, stops level ±5 mm |
   | Door timing | Open 2.0 s, close 2.0 s, dwell 3.0 s / 2.0 s, all ±2 % |
   | Door Open while closing | Doors reverse within 2 cycles |
   | Door Open held | Doors stay open for the whole hold |
   | Door Close | Doors start closing 1.0 s ±2 % after fully open |
   | Obstruction while closing | Doors reopen |
   | Nudging | Starts 20 s after the dwell, closes in 4.0 s ±2 %, buzzer on |
   | Dispatch | Car 1 idle at floor 1, and Car 2 stopped at floor 10 and still inside its parking delay: Down at 9 → Car 2, Up at 2 → Car 1 |
   | Parking | An idle car leaves for the lobby 10 s ±2 % after its last call and arrives with its doors closed. A call made during the trip is served without the car first going to the lobby |
   | Out of service | The car's hall calls move to the other car in the same cycle. The car stops at its next reachable floor and opens its doors |
   | Random traffic (scenario runner, seeded, 40 calls) | All calls served; no hall call ever assigned to 2 cars; average and maximum wait reported |

4. The safety monitor reports zero violations after all scenarios.
5. Every control on the HTML page writes the intended input, and its lamp or state updates within 0.5 s.
6. Floor 13 shows red buttons and flames, and calls to and from floor 13 are served like any other floor.

## 12. Decisions from review (2026-12-02)

1. **Floor labels** are 1–13. Floor 13 is the evil floor: red buttons and flames, visual only.
2. **Idle cars** return to the lobby after the 10 s parking delay.
3. **The bridge** is Node.js with `ads-client`. The npm download is approved.
4. **The timing defaults** in §3 are accepted.
5. **ADS writes:** Claude may write PLC variables over ADS without asking each time. Activation and PLC start/stop/reset still need approval each time, with the reason stated.

No open questions remain.

## 13. Deliverables

- PLC project in `Lab4_SpecToBuild.sln`
- `ui/index.html`, `ui/server.js`, `ui/package.json`, `ui/package-lock.json`
- `scripts/TcAutomation.psm1`, copied into this repo and extended with interface creation
- `docs/SPEC.md` (this document) and `docs/PLAN.md`
- A lab-specific `CLAUDE.md`
- Git history with a tag per completed phase
