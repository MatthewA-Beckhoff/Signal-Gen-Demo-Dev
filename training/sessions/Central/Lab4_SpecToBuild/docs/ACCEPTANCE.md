# Acceptance record (SPEC §11)

Phase 9, 2026-12-03. Local runtime `169.254.2.174.1.1:851`, PlcTask 1 ms on core 2. Fresh activation (symbol
version 89), then `GVL_Test.bStartAll` (scenarios 1–11 in order, time scale 1, seed 12345). All values were measured in
the PLC by `FB_TestProbe` / `FB_ScenarioRunner` and read over ADS. Result: **11 passed, 0 failed**.

## §11.1 Build

`plc_build`: 0 errors, 0 warnings.

## §11.2 Activation and cycle time

| Item | Measured |
|---|---|
| Activation, restart in RUN, boot project autostart | OK; PLC back in RUN without intervention |
| Bridge reconnect after activation (no restart) | 2.0 s (connection lost 15:11:38.639, config re-read 15:11:40.661) |
| Task exec time | 10.9 µs typical (budget 1000 µs) |
| Task max exec / exceeds during the 439 s run | 3957 µs / **276** |

**Open:** SPEC asks for no exceedances. Typical exec time is about 1 % of the cycle; the exceeds come in bursts with
multi-millisecond max exec times on this VM, consistently in every phase, which points to hypervisor preemption of the
isolated core rather than to the PLC code. Confirm on non-virtualized hardware.

## §11.3 Scenarios (time scale 1)

| # | Test | Check | Measured | Criterion | Result |
|---|---|---|---|---|---|
| 1 | Car 1, floor 1 → 13 | travel up / down | 27.849 s / 27.849 s | 27.85 s ±2 % | PASS |
| | | peak speed up / down | 1.6000 / 1.6000 m/s | 1.6 m/s ±1 % | |
| | | level error top / lobby | 0 / 0 mm | ±5 mm | |
| 2 | Door timing | open / close | 2.000 / 2.000 s | 2.0 s ±2 % | PASS |
| | | dwell car call / hall call | 2.000 / 3.000 s | 2.0 / 3.0 s ±2 % | |
| 3 | Door Open while closing | reversal after press | 1 cycle | ≤ 2 cycles | PASS |
| | | reopened to / dwell after reopen | 100 % / 2.000 s | | |
| 4 | Door Open held | hold / min position while held | 15.000 s / 100 % | open for the whole hold | PASS |
| | | closing after release | 1.999 s | | |
| 5 | Door Close | closing after fully open | 1.000 s | 1.0 s ±2 % | PASS |
| | | late press to closing | 0 cycles | | |
| 6 | Obstruction while closing | reversal / reopened / min position | 1 cycle / 100 % / 100 % | doors reopen | PASS |
| | | closing after clear | 1.999 s | | |
| 7 | Nudging | held open at nudging start | 20.000 s | 20 s after dwell | PASS |
| | | nudge closing | 4.000 s | 4.0 s ±2 % | |
| | | buzzer on after nudge start / on when closed | 0 cycles / 0 | buzzer on | |
| | | reversals while nudging | 0 | | |
| 8 | Dispatch | Down 9 / Up 2 assigned to | Car 2 / Car 1 | Car 2 / Car 1 | PASS |
| | | doors open vs ETA (both) | 5.788 s vs 5.7875 s | | |
| 9 | Parking | parking delay | 10.000 s | 10 s ±2 % | PASS |
| | | parked at floor / max door position while parking | 1 / 0 % | lobby, doors closed | |
| | | call during trip served at / lowest floor reached | 4 / 4 | served without going to the lobby | |
| 10 | Out of service | unavailable / calls moved after key | 0 / 0 cycles | same cycle | PASS |
| | | stop floor / min door position | 5 (next reachable) / 100 % | stops, doors open | |
| | | call served by the other car | yes | | |
| 11 | Random traffic (seed 12345, 40 passengers) | passengers delivered | 40 / 40 | all served | PASS |
| | | hall calls served | 27 | info | |
| | | average / max wait | 51.60 s / 139.8 s | reported | |
| | | sim time | 287.47 s | info | |

## §11.4 Safety monitor

0 violations after all scenarios (first violation: None). This covers "no hall call ever assigned to 2 cars"
(invariant 4). Probe events lost by the runner: 0.

## §11.5–11.6 HTML page

`node scripts/Test-UiPage.js` (headless Edge, clicks every control on the page against the bridge and PLC): **88/88**.

| Check | Measured |
|---|---|
| Click → page update latency, 69 controls (hall ×24, car floor ×26, door, toggles, time scale, runner) | median 187 ms, max 326 ms (limit 500 ms) |
| Floor 13 hall and car buttons red; flames in both shafts at floor 13, animated | yes |
| Hall Down 13 → served, then car call 13 → 1 served | yes |
| Hall Up 1 → served, then car call 1 → 13 served | yes |
| Failed writes / safety violations after the page test | 0 / 0 |

Bridge: `scripts/Test-UiBridge.ps1` **45/45** (whitelist 403/400/415, hold watchdog, status at 152 Hz).
