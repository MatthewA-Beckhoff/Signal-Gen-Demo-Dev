# Acceptance

The 12 acceptance tests in SPEC 13 were run on the PLC on the local target `169.254.2.174.1.1`, port 851.
The values come from the final full run, `npm test`: 85 of 85 tests passed on commit `fef4885`, 2026-12-14.
Acceptance 2 uses `tests/soak/heavy-run.mjs`.
The tests calculate expected values from the spec. They never copy them from PLC output.

**This is a demonstration, not a safety system.** The drive, doors and load sensors are simulated. Nothing here is certified.

| # | Test | Measured | Result |
|---|---|---|---|
| 1 | Floor 1 to PH: 20.4 s ± 1 s, within 5 mm of level | 20.422 s, level error 0 mm (test bench: 20.407 s, 0 mm) | pass |
| 2 | Interlocks never violated in 30 minutes of heavy traffic | 33 minutes (30 with traffic, then until everybody arrived): safety counters 0 0 0 0 0. 496 passengers, 429 arrived, 67 left early because of the fire recall, faults or overload. 409 hall calls, 372 trips. Injected: 35 obstructions, 37 overloads, 44 faults and 1 fire recall (all 4 cars at floor 1 with open doors). 18 nudging cycles. Longest execution 3.24 ms | pass |
| 3 | Close button, early and late, car and hall calls | Car call: early 3.004 s (minimum 3, normal 5), late 3.738 s. Hall call: early 6.606 s (minimum 6.6, normal 9), late 7.336 s. Never below a minimum | pass |
| 4 | Each hall call goes to the car with the shortest estimated arrival | 13 situations all match the independent model. Estimated vs actual arrival differs by 0.025 to 0.074 s. A 3.8 s advantage keeps a call and a 6.4 s advantage moves it | pass |
| 5 | Idle cars park at calculated positions and redistribute | 4 / 3 / 2 / 1 idle cars: floors 1, 2, 7, 12 / 1, 6, 12 / 1, 10 / 5, all as calculated. One car busy: others to 1, 6, 12 | pass |
| 6 | PH refused without a credential, accepted with one, refused on the next trip | Refused without one and with one from car B. Accepted once, refused on the next trip, expired after 10.027 s | pass |
| 7 | Floor 2 refused when closed; hall button still works | Car call at 23:00 refused ("FloorClosed"). Hall call at 23:00 served. A call made at 21:54 was still completed | pass |
| 8 | Faulted car's hall calls reassigned within 1 s and served | Reassigned in the same cycle (< 10 ms), both served. Recovery at 0.5 m/s to the nearest floor | pass |
| 9 | Fire recall: every available car to the right floor, doors open until reset | All at floor 1 after 17.947 s, doors open. A car moving away turned at floor 6 with doors closed. Alarm on floor 1 sends cars to 3. Close button, calls and reset all refused while the alarm was on | pass |
| 10 | Obstruction, nudging, overload as in SPEC 4 and 9 | Reopened 0.541 s after closing started, nudging after 19.998 s, never reported closed while blocked. 1151 kg held for 12 s with buzzer, 1150 kg continued. Out of service: car calls first, one door cycle, then stays | pass |
| 11 | Stopping Node.js doesn't interrupt the cars; page shows "Disconnected" | Bridge stopped during a trip: connection closed after 0.301 s and the car reached floor 12. A new bridge shows it. A held open button is released 0.036 s after the page vanished | pass, see note |
| 12 | Floor 13 pranks never break a door minimum, end during fire recall | Floor 13: opening 4.164 s (2.5 / 0.6), open 3.010 s (minimum 3), signal to closing 7.174 s (minimum 6.6). 4 to 5 flashes in 5 s. Ended at once by the switch and by fire recall | pass |

## Other measurements

- **Task.** 10 ms on core 2. Longest execution: 0.683 ms with 28 calls at once, and 3.24 ms in the 30-minute run. Both are far below the 10 ms cycle.
- **Overruns.** 0 in all the suite's measurements. **6 in the 30-minute run**, although the longest execution there was 3.24 ms and the longest gap between cycles 65.7 ms (see Not verified).
- **Page.** 10 updates per second. The slowest button response was 97 ms. The bridge listens on 127.0.0.1:8080 only.
- **5 minutes of traffic in the suite.** 96 passengers, all arrived. Average hall-call wait 17.6 s, longest 98.2 s.

## Deviations from the spec

1. **Timing on the virtual machine.** The VM delivers only 75 to 93 % of the real-time ticks, so the average period is 11 to 13 ms.
   `MAIN` measures the real time between cycles, so cars, doors and timers still run in real time: PLC time / PC time = 1.000.
   On real hardware this has no effect.
2. **`I_Door` has one extra member, `IsStalled`.** It tells "pushing against an object" apart from "object seen".
3. **A call can be lost in one rare case.** A car at rest answers a call, which clears it. If a fault arrives in the very next cycle (10 ms), the doors don't open, and the cleared hall call isn't reassigned.
   The code review found this and no test reproduces it. It isn't fixed.
4. **The doors close right away after a hold ends.** When an overload or a fire recall hold ends, the open time has already passed, so the doors start closing at once instead of waiting again.
   Minimum times are never broken.
5. **The alarm floor isn't range-checked.** A value outside 1 to 15 is accepted, and the recall goes to floor 1. It can't stop the PLC.
6. **Changing the floor height can raise a safety counter.** After the floor height changes, the cars are re-placed. If a car's doors start to open in the same cycle, safety counter 1 can count once without any real movement.
   This is a measurement error.
7. **All cars above 80 % load.** Hall calls wait until a car has room. This follows SPEC 5 as written, but means such a call can wait for a long time.

## Not verified

- **"Disconnected" on the page.** I only saw it in a headless browser against the fake PLC (`MOCK=1`). Against the real bridge, the test checks that the connection closes, not what the page shows.
- **Screen readers, keyboard use, and a real Ctrl+C on the bridge.** Not tested.
- **The floor 13 look** (flames, black cats). I looked at it on screenshots; no test checks it.
- **The cause of the overruns.** There were 6 in the 30-minute run and 1 each in two earlier measurements. Execution never came near 10 ms, so the likely cause is the VM, which loses ticks and has gaps of up to 66 ms between cycles. That isn't proven, and it hasn't been checked on real hardware.
- **The 30-minute run.** The first attempt was invalid because the VM was paused twice overnight (Windows logged clock jumps: 7:52 PM to 3:28 AM, then to 7:36 AM).
  The script now detects such a pause and reports the run as invalid. Acceptance 2 comes from the repeated run.

## PLC stops found during the build

Both were fixed with regression tests:

1. **2026-12-14 14:22:53.** NaN compared in the settings check. TwinCAT stops the PLC on any floating-point exception.
   Fix: every LREAL that comes in over ADS is tested with `LrealIsFinite` first.
2. **2026-12-14 15:47:49.** `SQRT` of a slightly negative number. A car got a call for the floor it had left 0.28 mm earlier.
   Fix: the drive refuses targets behind a moving car, and the car controller never chooses a floor it has already passed.

After that, a code review found one more such case, in test mode only: the test bench took invalid numbers without a check. It now limits them, and a test covers it.
