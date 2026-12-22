# Elevator Group Control — ADS interface

The only PLC variables Node reads or writes (SPEC ARC-7). Target: local runtime, PLC port **851**.
Node writes **`GVL_Param.stParam`** and **`GVL_Api.stCmd`** only. Everything else is read-only.

| Symbol | Type | Direction | Content |
|---|---|---|---|
| `GVL_Param.stParam` | `ST_Param` | Node writes (persistent) | tunable parameters, sanitized by the PLC every cycle |
| `GVL_Api.stCmd` | `ST_Command` | Node writes | command mailbox |
| `GVL_Api.stAck` | `ST_CommandAck` | PLC writes | acknowledgement of the last processed command |
| `GVL_Api.stState` | `ST_SystemState` | PLC writes | everything the page and the tests show |

The task runs at 10 ms. `stState.nHeartbeat` increases by 1 per PLC cycle.

## Command handshake (WEB-3)

1. Node writes the **whole** `stCmd` struct in one ADS write with `nSeq = stAck.nSeq + 1` (UDINT, wraps).
2. The PLC processes a command only when `stCmd.nSeq <> stAck.nSeq`, at most one per cycle, then sets
   `stAck.eResult`, `stAck.sReason` and finally `stAck.nSeq := stCmd.nSeq`.
3. Node waits for `stAck.nSeq = nSeq` before sending the next command. On timeout it rewrites the **same** `nSeq`;
   a duplicate is ignored, so a press is never lost or applied twice.
4. Node sends commands through one serialized queue (`app/lib/plc.js`, `sendCommand`). Nothing else writes `stCmd`.

A rejected command increments `stState.stDiag.nRejectedCommands` and sets `sLastRejectReason`.

### `ST_Command`

| Field | Type | Meaning |
|---|---|---|
| `nSeq` | UDINT | sequence number |
| `eCmd` | `E_CommandType` | command |
| `nCar` | INT | car 1..NUM_CARS; for `EnterPin` 0 = penthouse hall panel |
| `nFloor` | INT | floor 1..nFloorsActive |
| `eDir` | `E_Direction` | hall call direction |
| `fValue` | LREAL | `SetLoad`: kg; `SetObstruction`: 0 = clear, 1 = active |
| `sText` | STRING(8) | `EnterPin`: the PIN |

### `ST_CommandAck`

| Field | Type | Meaning |
|---|---|---|
| `nSeq` | UDINT | `nSeq` of the last processed command |
| `eResult` | `E_CommandResult` | `Accepted` / `Rejected` |
| `sReason` | STRING(80) | reason for a rejection (or a note on acceptance) |

### `E_CommandType` (stable values; new ones are only added at the end)

| Value | Name | Fields used | Status |
|---|---|---|---|
| 0 | `None` | — | rejected |
| 1 | `HallCall` | `nFloor`, `eDir` | Phase 5 (implemented) |
| 2 | `CarCall` | `nCar`, `nFloor` | Phase 4 |
| 3 | `DoorOpenPress` | `nCar` | Phase 3 |
| 4 | `DoorOpenRelease` | `nCar` | Phase 3 |
| 5 | `DoorClose` | `nCar` | Phase 3 |
| 6 | `SetObstruction` | `nCar`, `fValue` | Phase 3 |
| 7 | `SetLoad` | `nCar`, `fValue` (kg) | Phase 4 |
| 8 | `EnterPin` | `nCar` (0 = PH hall panel), `sText` | Phase 6 (implemented) |
| 9 | `ApplyConfig` | — | Phase 1 (CFG-3 checks from Phase 4) |
| 10 | `ResetDiagnostics` | — | Phase 1 |
| 11 | `SimPlaceCar` | `nCar`, `nFloor` | Phase 4, simulation/test only |
| 12 | `TestMoveCar` | — | removed in Phase 4: reserved, always rejected with `removed` |

Commands not implemented yet are rejected with `not implemented yet`.

### Door commands (Phase 3)

| Command | Behaviour | Reject reasons |
|---|---|---|
| `DoorOpenPress` | press-and-hold: opens (or reverses a closing door) and holds the doors open until `DoorOpenRelease` | `car moving`, `not level at a floor` |
| `DoorOpenRelease` | releases the hold; the dwell restarts | — |
| `DoorClose` | ends the dwell at once; a press while opening is latched and closes as soon as the doors are fully open | `car moving`, `obstruction active`, `overload` |
| `SetObstruction` | `fValue <> 0` activates the simulated sensor: closing doors reverse and stay open until cleared | `car moving` (activating only; clearing is always accepted) |

Every car command rejects an invalid `nCar` with `car out of range`.

### Car, load and configuration commands (Phase 4)

| Command | Behaviour | Reject reasons |
|---|---|---|
| `CarCall` | registers the car call and lights its lamp (CALL-3); cleared when the doors open at that floor (CALL-4). For the floor the car stands at with doors not closed it acts as Door Open and is not registered (CALL-5; accepted with reason `doors open here: acts as Door Open`). The car serves its calls collective-selectively (CALL-6). | `floor out of range` |
| `SetLoad` | sets the simulated load (kg). Full load at ≥ `fFullLoadPercent` of `fRatedLoad`; overload above `fRatedLoad`: no departure, doors open and stay open, Door Close rejected (LOAD-3). | `load must not be negative` |
| `SimPlaceCar` | simulation/test only: puts an idle car with closed doors at `nFloor` at once (no trip, no door cycle) | `floor out of range`, `car moving`, `doors not closed`, `car busy` |
| `ApplyConfig` | puts `nFloors`, `nPenthouseFloor` and `fFloorHeight` into effect, only while every car is idle with closed doors (CFG-3). Clears all calls, re-places each car at MIN(its floor, new top floor), `nConfigRevision` + 1. | `car N moving`, `car N doors open`, `car N busy` |

`nEvilArrivalCount` of a car + 1 when it arrives at floor 13 (if it exists) on a trip with a stop and its doors start opening (EVIL-2). Door re-openings by Door Open or the obstruction don't count, nor do moves without a door opening.

### Hall calls, dispatch, lanterns (Phase 5)

| Command | Behaviour | Reject reasons |
|---|---|---|
| `HallCall` | first press registers the call with priority 0 and lights `aHall[f].stUp/stDown.bLamp`; each further press of the lit call adds 1 up to `nPriorityMax` (PRI-1) | `floor out of range`, `no Up call at the top floor`, `no Down call at floor 1`, `invalid direction` |

- Every `tDispatchInterval` the dispatcher assigns each lit hall call to the eligible car with the lowest ETA cost
  (`nAssignedCar`, 0 = unassigned). Eligible: not full load, not overloaded, not express. A call moves to another car
  only if that car is cheaper by at least `tReassignHysteresis` and the current car is not braking for it (DSP-4);
  each move adds 1 to `stDiag.nAssignmentChanges`. With no eligible car the call stays unassigned (DSP-5).
- Cost (s) = closed-form S-curve trip time along the car's route + `tStopPenalty` × stops before the call
  + `tReversePenalty` if the car must turn around first + load penalty (0 at empty … `tLoadPenaltyMax` at
  `fFullLoadPercent`) − `nPriority` × `fPriorityCostWeight`.
- When the assigned car opens its doors at the floor in the call's direction, the call is cleared (lamp off,
  priority 0, unassigned), `aLantern[car]` shows the direction and `aChimeCount[car]` + 1. The lantern returns to
  `None` when that car's doors have closed. Full-load cars pass hall calls (LOAD-2).
- An idle car with assigned calls in both directions goes first towards the higher-priority call, else the nearer one.

### Penthouse access and express service (Phase 6)

| Command | Behaviour | Reject reasons |
|---|---|---|
| `EnterPin` | `nCar` = panel (0 = penthouse hall panel, 1..NUM_CARS = car panel), `sText` = PIN. A correct PIN authorises that panel for one penthouse call or until `tAuthTimeout` (`aCar[n].bAuthorised`, `stDiag.bHallAuthorised`; expiry adds 1 to `nAuthTimeouts`). A wrong PIN adds 1 to `nWrongPinCount` and keeps an existing authorisation. | `wrong PIN`, `panel out of range`, `penthouse disabled` |

- With the penthouse active (`nPenthouseActive` ≠ 0): a new penthouse car call needs that car panel's authorisation,
  a new penthouse hall call needs the hall panel's; registering it uses the authorisation up
  (`penthouse needs authorisation` otherwise). Repeat presses of a lit call only raise its priority.
- **Express up (PH-4):** after an authorised penthouse car call the car (`bExpress`) gets no hall calls, rejects other
  car calls (`car in express service`), serves the car calls it already had and goes non-stop to the penthouse.
  It ends when the doors open there.
- **Express down (PH-5):** an authorised penthouse hall call goes only to an eligible car without car calls; the
  assignment is kept until the pickup. The car (`bExpress`) travels non-stop to the penthouse; after the pickup it
  takes no hall calls until its first car-call destination is served (or it goes idle without one).
- `nPenthouseFloor` 0 or above `nFloors` disables all of this (CFG-5); `EnterPin` is then rejected.

### Idle parking (Phase 7)

- A car idle with closed doors at the same floor for `tParkDelay` becomes a parking candidate (PARK-1).
- Parking floors: the lobby plus the middle floors of `NUM_CARS − 1` equal zones over floors 2…`nFloorsActive`
  (10 floors → 1, 3, 6, 9; 15 floors → 1, 4, 9, 13). A floor on the penthouse moves to the nearest free
  non-penthouse floor; with fewer floors than cars, cars share floors (PARK-2, PH-6).
- Candidates are matched to the free parking floors with minimal total travel (all orders of the free floors are
  tried, NUM_CARS! cases). Cars already on a parking floor, parking or parked stay where they are (PARK-3).
- During the move `eCarState` = `Parking` and `nParkTarget` = the floor; no door opening on arrival, so no stop and
  no evil-arrival event. `nParkTarget` returns to 0 on arrival.
- Any stop request for the car (assignment or car call) cancels the move at once (PARK-4); the car stops at the
  next reachable floor unless the request lies ahead, then serves it.

## Enums

| Enum | Values |
|---|---|
| `E_Direction` | 0 None, 1 Up, 2 Down |
| `E_DoorState` | 0 Closed, 1 Opening, 2 Open, 3 Closing |
| `E_CarState` | 0 Idle, 1 Moving, 2 Stopping, 3 AtFloor, 4 Parking |
| `E_CommandResult` | 0 None, 1 Accepted, 2 Rejected |

`ads-client` is used with `objectifyEnumerations: false`, so enums are plain numbers in Node.

## Parameters: `GVL_Param.stParam : ST_Param` (persistent)

TIME fields are read and written in **ms** by `ads-client`.

| Field | Type | Default | Rule |
|---|---|---|---|
| `nFloors` | INT | 15 | clamped to 2..64; takes effect on `ApplyConfig` |
| `nPenthouseFloor` | INT | 10 | < 0 → 0; 0 or > nFloors disables the penthouse; takes effect on `ApplyConfig` |
| `sPenthousePin` | STRING(8) | `'1010'` | empty → default |
| `tAuthTimeout` | TIME | 10 s | 0 → default |
| `nPriorityMax` | INT | 5 | < 0 → default |
| `fPriorityCostWeight` | LREAL | 5.0 s | < 0 → default |
| `tStopPenalty` | TIME | 10 s | |
| `tReversePenalty` | TIME | 15 s | |
| `tLoadPenaltyMax` | TIME | 10 s | |
| `tDispatchInterval` | TIME | 500 ms | < cycle time → default |
| `tReassignHysteresis` | TIME | 10 s | |
| `tDoorOpen` / `tDoorClose` / `tDwell` | TIME | 2 s / 3 s / 3 s | 0 → default |
| `fLevelTolerance` | LREAL | 0.005 m | ≤ 0 → default |
| `tParkDelay` | TIME | 30 s | |
| `fRatedSpeed` | LREAL | 2.5 m/s | ≤ 0 → default |
| `fAccel` | LREAL | 1.0 m/s² | ≤ 0 → default |
| `fJerk` | LREAL | 2.0 m/s³ | ≤ 0 → default |
| `fFloorHeight` | LREAL | 3.5 m | ≤ 0 → default; takes effect on `ApplyConfig` |
| `fGLimit` | LREAL | 0.15 g | ≤ 0 → default, > 10 → 10; both set `stDiag.bGLimitClamped` |
| `fRatedLoad` | LREAL | 1000 kg | ≤ 0 → default |
| `fFullLoadPercent` | LREAL | 80 % | outside 0..100 → default |

Each clamp increments `stDiag.nParamClampCount` and sets `stDiag.sLastParamClamp`.
Motion parameters changed during a trip take effect at the next trip.
`GVL_Param.nFloorsApplied`, `nPenthouseApplied` and `fFloorHeightApplied` (persistent) hold the configuration in effect;
Node reads them through `stState`.

## State: `GVL_Api.stState : ST_SystemState`

| Field | Type | Meaning |
|---|---|---|
| `nHeartbeat` | UDINT | + 1 per PLC cycle |
| `nConfigRevision` | UDINT | + 1 per accepted `ApplyConfig`; the page rebuilds when it changes |
| `nFloorsActive` | INT | floors in effect |
| `nPenthouseActive` | INT | penthouse floor in effect, 0 = disabled |
| `fFloorHeightActive` | LREAL | m |
| `fCycleTime` | LREAL | s |
| `aCar` | ARRAY[1..4] OF `ST_CarState` | |
| `aHall` | ARRAY[1..64] OF `ST_HallState` | only `1..nFloorsActive` are meaningful |
| `stDiag` | `ST_Diagnostics` | |

### `ST_CarState`

| Field | Type | Meaning |
|---|---|---|
| `nFloor` | INT | nearest floor when stopped, last floor passed while moving (IND-5) |
| `fPosition` | LREAL | m above floor 1 |
| `fVelocity`, `fAccel` | LREAL | m/s, m/s² (signed, + = up) |
| `eDirection` | `E_Direction` | travel / service direction |
| `eCarState` | `E_CarState` | `Idle` = stopped, doors closed and no direction pending (the same rule ApplyConfig uses); otherwise `AtFloor` while stopped |
| `eDoorState` | `E_DoorState` | |
| `fDoorPosition` | LREAL | 0 closed … 1 open |
| `bDoorCreak` | BOOL | doors opening at a themed floor (floor 13) |
| `fLoadKg` | LREAL | simulated load |
| `bFullLoad`, `bOverload` | BOOL | ≥ fFullLoadPercent, > 100 % of rated load |
| `bObstructed` | BOOL | simulated obstruction sensor |
| `bExpress` | BOOL | express service (PH-4/5) |
| `nParkTarget` | INT | parking floor, 0 = none |
| `nNextStop` | INT | floor the car is heading for, 0 = none |
| `nStopCount` | UDINT | stops with door opening |
| `aCarCall` | ARRAY[1..64] OF BOOL | car-call lamps |
| `bAuthorised` | BOOL | car panel holds a valid penthouse authorisation |
| `nEvilArrivalCount` | UDINT | + 1 each time doors start opening at floor 13 (EVIL-2) |
| `stLastTrip` | `ST_TripRecord` | PLC-side measurements |

### `ST_TripRecord` (measured in the PLC every cycle)

| Field | Type | Meaning |
|---|---|---|
| `nTripCount` | UDINT | finished trips |
| `fPeakVelocity` | LREAL | m/s, max \|v\| of the last trip |
| `fPeakAccel` | LREAL | m/s², max \|Δv/Δt\| of the last trip |
| `fPeakJerk` | LREAL | m/s³, max \|Δa/Δt\| of the last trip |
| `fLevelError` | LREAL | m, final position − floor position (signed) |
| `fTripTime` | LREAL | s |
| `nStartFloor`, `nStopFloor` | INT | |
| `fDoorOpenTime` | LREAL | s, last Opening phase |
| `fDoorCloseTime` | LREAL | s, last Closing phase |
| `fDwellTime` | LREAL | s, last Open phase |
| `nDoorOpenCount`, `nDoorCloseCount`, `nDwellCount` | UDINT | finished phases of each kind |

### `ST_HallState`

| Field | Type | Meaning |
|---|---|---|
| `stUp`, `stDown` | `ST_HallCall` | hall call per direction |
| `aLantern` | ARRAY[1..4] OF `E_Direction` | lantern per car, shown while that car serves this floor |
| `aChimeCount` | ARRAY[1..4] OF UDINT | + 1 per lantern/chime event |

`ST_HallCall`: `bLamp` (registered, not served), `nPriority`, `nAssignedCar` (0 = none), `bAuthorised`.
Position indicators (IND-1) are the same on every floor; the page draws them from `aCar[]`.

### `ST_Diagnostics`

| Field | Type | Meaning |
|---|---|---|
| `nGLimitViolations` | UDINT | cycles with \|a\| > active limit (MOT-4), expected 0 |
| `bGLimitClamped` | BOOL | an fGLimit write was clamped; latched until `ResetDiagnostics` |
| `nParamClampCount`, `sLastParamClamp` | UDINT, STRING(80) | parameter clamps |
| `nRejectedCommands`, `sLastRejectReason` | UDINT, STRING(80) | |
| `nWrongPinCount`, `nAuthTimeouts` | UDINT | penthouse access |
| `fActiveAccelLimit` | LREAL | m/s², MIN(fAccel, fGLimit × 9.80665) |
| `nAssignmentChanges` | UDINT | hall calls moved to another car (DSP-4) |
| `nCommandCount` | UDINT | processed commands |
| `bHallAuthorised` | BOOL | penthouse hall panel holds a valid authorisation |

`ResetDiagnostics` clears all counters and flags (not `fActiveAccelLimit` / `bHallAuthorised`, which are live values).

## WebSocket service (Phase 8, `app/server.js`)

`node server.js` serves `app/public` over HTTP and bridges the PLC over a WebSocket on the same port.
It listens on `127.0.0.1` only (default port `8080`, env `PORT`; ADS target env `ADS_NET_ID`, `ADS_PORT`, default local, 851).
Every command goes through the serialized queue in `app/lib/plc.js` (sequence number + ack); the server never writes `stCmd` itself.

Server → client:

| Message | When |
|---|---|
| `{type:'connection', connected, reason?}` | on connect and on every change; `connected` = ADS up **and** PLC in RUN |
| `{type:'state', state}` | `GVL_Api.stState`, ADS on-change notification (100 ms cycle) |
| `{type:'params', params}` | `GVL_Param.stParam`, on connect and after every write |
| `{type:'ack', id, accepted, reason, seq, result}` | reply to a command (`result` = `E_CommandResult`) |
| `{type:'ack', id, accepted:true, reason:''}` | reply to a parameter write |
| `{type:'error', id?, message}` | malformed message, PLC offline, validation failure |

Client → server:

| Message | Effect |
|---|---|
| `{type:'command', id, cmd:{eCmd, nCar?, nFloor?, eDir?, fValue?, sText?}}` | queued command; `eCmd`/`eDir` as number or enum name |
| `{type:'params', id, params:{…}}` | writes the given `ST_Param` fields (validated against the PLC type first) |

Held Door Open (DOOR-3): the server remembers each client's `DoorOpenPress` without a matching `DoorOpenRelease`.
When that client disconnects (or is dropped by the 15 s ping), it sends `DoorOpenRelease` for those cars unless another client still holds them; releases due while the PLC is offline are sent on reconnect.

Origin check: WebSocket upgrades are accepted only when `Host` (and `Origin`, if sent) is the server's own loopback address.

Reconnect (WEB-5): after a PLC stop or ADS loss the server reports `connected:false`, keeps the WebSocket open, and resubscribes when the PLC is back in RUN. Measured (T-13): offline reported 22 ms after the stop, online 26 ms after the start, same server process.
