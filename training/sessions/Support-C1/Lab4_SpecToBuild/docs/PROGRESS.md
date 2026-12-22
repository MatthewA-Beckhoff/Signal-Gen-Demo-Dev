# Progress

Read this first when resuming. Continue with the first phase not marked done.

| Phase | Status | Tag |
|---|---|---|
| 0 Preparation | done | `phase-0` |
| 1 PLC base and one moving car | done | `phase-1` |
| 2 Doors | done | `phase-2` |
| 3 One car serving calls | done | `phase-3` |
| 4 Web page | done | `phase-4` |
| 5 Four cars and dispatch | done | `phase-5` |
| 6 Parking | done | `phase-6` |
| 7 Access and clock | done | `phase-7` |
| 8 Abnormal conditions | done | `phase-8` |
| 9 Traffic, statistics, floor 13 | done | `phase-9` |
| 10 Acceptance and handover | done | `phase-10` |

## Phase 0
- Verified: project `Lab4_SpecToBuild`, target `169.254.2.174.1.1`, Run. `Save-TcSolution` works, `ads-client` 2.2.0 and `ws` 8.23.2 installed.

## Phase 1
Built: PLC project, task on core 2, simulated drive, travel time function, event log, isolated test bench (`Test/FB_TestBench`).

| Check | Measured |
|---|---|
| Floor 1 to PH | 20.418 s, level error 0 mm |
| One-floor trip | 3.570 s, formula 3.578 s |
| Target changed during the trip | 14.009 s, formula 14.020 s |
| `M_Stop` at 2.5 m/s | 3.125 m |
| Overruns in 60 s | 0, longest execution 0.27 ms |

**Deviation: the VM loses timer ticks.** The task is set to 10 ms on core 2 and never overruns, but the virtual machine delivers only 85 to 93 % of the
real-time ticks, so the average period is 10.7 to 11.5 ms (longest gap seen 24 ms). The 1 ms base time is already TwinCAT's maximum.
To keep cars and doors in real time (SPEC 7), `MAIN` measures the time since the last cycle with `GETCPUCOUNTER` and passes it to every class.
Result: PLC time / PC time = 1.000. On real hardware the measured time is simply 10 ms.

## Phase 2
Built: simulated door, `FB_DoorController`.

| Check | Measured |
|---|---|
| Opening / closing travel | 2.498 s / 3.010 s |
| Normal wait, car / hall | 5.004 s / 9.008 s |
| Close pressed at once, car / hall | 3.007 s / 6.604 s (fully open 4.091 s) |
| Close pressed late | doors start closing 10 ms after the press |
| Held open released | 2.008 s after the last sign of life |
| Nudging starts / retry interval | 19.994 s / 2.016 s |

- Phases 1 and 2 share one commit, because the time fix and the door controller were activated together.
- `I_Door` got one extra member, `IsStalled`, so the controller can tell "pushing against an object" from "object seen".
- The drive and door tests use an isolated bench instead of car A, so they stay valid after the car controller takes over the cars.

## Phase 3
Built: car controller with calls, direction and trips, hall calls, settings check, safety monitor.

**PLC crash found and fixed (2026-12-14, 14:22:53; TwinCAT's message showed 14:22:32 because its clock lags behind on this VM).** `SSE invalid operation` (0xc0000090) in `PlcTask`. Cause: the settings test writes NaN to
`fDoorOpenTime` on purpose, and `FB_ParameterStore.M_Check` compared it with `>=`. With floating-point exceptions on (TwinCAT's default) comparing NaN stops the
PLC; it does not just return FALSE. Proven by the task dump: `stRequested.fDoorOpenTime = NaN`, and the stack of the faulting call holds
`'fDoorOpenTime', NaN, 1, 10`.
Fix: every LREAL that comes in over ADS is tested with `LrealIsFinite` (library `Tc2_Utilities`) before use: settings in `M_Check`, operator values through `F_Finite`.
The tests now cover NaN and infinity for all of them, and fail within 5 s if the PLC stops answering.

Two test races fixed, limits unchanged: `place()` could return before the PLC took the command (reproduced in 72 of 100 tries; the drive was then placed
at the destination), and the lantern was read in the cycle of the chime although it lights one cycle later.

**Open point: rare task overrun.** 1 overrun in one of seven 60 s measurements, with a longest execution of 0.225 ms in a 10 ms cycle. The code is not the
likely cause; a pause of the virtual machine is (gaps between cycles reach 62 ms), but this isn't proven. Check it again on real hardware.

Measured (35 of 35 tests of phases 1 to 3 pass): floor 1 to PH 20.426 s, 0 mm; normal waits 5.006 s / 9.004 s; close button early 3.007 s / 6.602 s; second signal at
the same floor after 9.003 s; 5-minute run with 71 button presses, every call served, safety counters 0.

- The PLC code of phases 5 to 9 was written while these tests ran and is in the same commit, because `MAIN` is shared. Each phase is tagged only after its own tests pass.

## Phase 4
Built: `web/server.js` (bridge on 127.0.0.1:8080), `web/commands.js` (fixed command list), page with Building and Operator tabs. `web/mock.js` is a fake PLC for page development only (`MOCK=1`).

| Check | Measured |
|---|---|
| Updates at the client | 10 per second |
| Button press to visible PLC response | slowest of 8: 100 ms |
| Listening address | 127.0.0.1:8080 only; foreign Origin and foreign Host get 403 |
| Held open button after the page vanished | released after 0.044 s |
| Bridge stopped during a trip | connection closed after 0.3 s, car completed the trip, new bridge shows it |
| PLC restart | new data 0.6 s after the start |

- 8 of 8 tests against the PLC, 40 of 40 bridge unit tests (`node --test web/test/*.test.js`). Page looked at in headless Edge with live data, no console errors.
- "Disconnected" was checked visually against the fake PLC (bridge stopped, frozen cycle counter). Not checked: screen readers, real Ctrl+C on the bridge.

## Phase 5
Built: `FB_EtaEstimator`, `FB_ShortestEtaDispatcher`, four cars, assignments and estimates on the page.

**Second PLC crash found and fixed (2026-12-14, 15:47:49).** Same exception code (0xc0000090), other cause: `SQRT` of a slightly negative number in `FB_SimDrive.M_MoveTo`.
A car that had just left a floor got a new call there. The 1 mm rounding tolerance let the car controller and the drive accept a target 0.28475 mm *behind* the moving car.
Proven by the stopped PLC's memory (`fDistance = -0.00028475`, `fStartSpeed = 0.0238642`, profile values before the `SQRT` line new, after it old) and by reproducing it:
a new drive test stopped the PLC with the old code and passes with the new one.
Fix: the drive refuses targets behind a moving car, and `M_FirstFloor` never returns a floor the car has already left.

Measured (12 of 12): 13 situations match the independent model; estimated vs actual arrival within 0.074 s; a 3.8 s advantage keeps a call and a 6.4 s advantage moves it;
28 hall calls at once: longest execution 0.683 ms, 0 overruns, every call served.
One test was set up wrong (the other car was more than 5 s faster, so the call was right to move); its start position was corrected, the limit is unchanged.

## Phase 6
Measured (8 of 8): 4 / 3 / 2 / 1 idle cars park at 1, 2, 7, 12 / 1, 6, 12 / 1, 10 / 5, as calculated; one busy car: others to 1, 6, 12;
floor 2 closed: 1, 4, 8, 13 and 6; a hall call takes over a parking trip without a stop; after a restart ready in 0.69 s at the parking floors.
Two test races fixed, limits unchanged: the test placed cars while they were already on a parking trip, and read the parking floors one cycle before the status showed them.

## Phase 7
Measured (6 of 6): PH refused without and with car B's credential, accepted once, expired after 10.027 s; floor 2 car call refused at 23:00, hall call served,
a call from 21:54 completed; clock speed 3600 leaves the trip at 10.189 s (formula 10.18 s).

## Phase 8
Measured (9 of 9): fault: hall calls reassigned in the same cycle and served, recovery at 0.5 m/s; near PH the recovery goes to 14, level at PH it opens there (P2);
fire recall: all at floor 1 after 17.947 s, alarm on floor 1 sends cars to 3; overload 1151 kg held with buzzer; out of service as specified;
nudging 19.998 s after reopening; all 6 pairs of conditions follow the priority.
The recovery test now stops the car between floors so the recovery trip is long enough to measure. The out-of-service test now waits for the DoorClosed event
(it read the doors as closed in the cycle that starts the stop).

## Phase 9
Measured (5 of 5): floor 13 doors 4.164 s opening (2.5 / 0.6), minimums held; 4 to 5 flashes in 5 s, ended at once by the switch and by fire recall;
5 minutes of heavy traffic: 96 passengers, all arrived, statistics match the event log; passengers respect PH and floor 2 hours.

## Phase 10
- Clean build activated, full suite: 85 of 85 (commit `fef4885`).
- Code review: one more way to stop the PLC, in test mode only (the test bench took NaN and huge numbers). Fixed, with a test.
- The first 30-minute run was invalid: the VM was paused twice overnight (Windows clock jumps 7:52 PM to 3:28 AM and 3:28 AM to 7:36 AM), so the script
  ended early and never triggered the fire recall. The script now detects pauses.
- 30-minute run (repeated, valid): safety counters 0 0 0 0 0. 496 passengers, 35 obstructions, 37 overloads, 44 faults, 1 fire recall, longest execution 3.24 ms.
- **Open point: 6 overruns in that run.** Execution stayed at or below 3.24 ms, so the VM is the likely cause. Not proven; check on real hardware.
- Tags: `phase-5` is on the commit where its 12 tests passed. `phase-6` to `phase-9` are on `fef4885`, the first commit where all their tests pass (two test races were fixed there).
- Left the PLC running with test hooks, traffic and abnormal conditions off. Pranks are on, which is the default.
- Results, deviations and what was not verified: `docs/ACCEPTANCE.md`. How to start, test and replace the simulation: `README.md`.
