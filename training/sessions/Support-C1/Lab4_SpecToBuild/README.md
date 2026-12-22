# Elevator Control System (TwinCAT 3 + Node.js page)

This project controls four elevators in a 15-floor building. A TwinCAT 3 PLC makes all the decisions, and a web page on this PC shows and operates the building.

> **This is a demonstration, not a safety system.** The drive, doors and load sensors are simulated. Nothing here is certified, and the interlocks in this code are no substitute for a real elevator safety circuit.

- What was built: `docs/SPEC.md`
- How it was built: `docs/PLAN.md`
- Where things stand: `docs/PROGRESS.md`
- Measured acceptance results: `docs/ACCEPTANCE.md`

## Requirements

- TwinCAT 3.1.4026 with a local target `169.254.2.174.1.1`, real-time core 2 isolated, `PlcTask` 10 ms.
- Node.js 22 or later. Run `npm install` once to install `ads-client` 2.2.0 and `ws` 8.23.2.

## Start

1. Open `Lab4_SpecToBuild.sln` in TcXaeShell.
2. Activate the configuration and start the PLC on port 851.
   The boot project starts by itself after a restart: the cars are stopped with doors closed at their parking floors, and no calls are registered.
3. Run `npm start`, then open <http://127.0.0.1:8080>.
   The bridge accepts connections from this PC only. Port 3000 belongs to another program, so the bridge uses 8080. You can set another port with `PORT`.

`MOCK=1 npm start` runs the page against a fake PLC. Use it only for working on the page.

## Operate

- **Building tab.** The cars and doors move on all 15 floors. Click hall buttons to call a car. Select a car to use its panel: floor buttons, open, close, credential reader and load.
- **Operator tab.** This tab has:
  - fire recall and the alarm floor
  - fault, fault reset, obstruction, manual load and out of service for each car
  - the building clock (set, pause, speed) and the floor 2 hours
  - the settings, with ADA minimums that can't be undercut
  - the floor 13 prank switch
  - the traffic generator
  - statistics

All decisions are made in the PLC. If the bridge or the page stops, the cars keep running. The page shows "Disconnected", and a held open button is released after 2 s.

## Test

| Command | What it does | Time |
|---|---|---|
| `npm test` | All PLC tests in `tests/*.test.js`, in order, on the running PLC. They write to port 851 through the `GVL_Test` hooks | about 80 min |
| `bash scripts/run-tests.sh tests/05-dispatch.test.js` | Selected files, with the measured values printed | |
| `node --test web/test/*.test.js` | Bridge unit tests, no PLC needed | seconds |
| `node tests/soak/heavy-run.mjs 30` | Acceptance 2: heavy traffic with random faults, overloads, obstructions and one fire recall | 30 min and more |

- Leave the page and the PLC alone while the tests run, because they expect to be the only ones pressing buttons.
- The tests calculate expected values from the spec. They never copy them from PLC output.
- The heavy-traffic run reports **INVALID** if the machine was paused while it ran. Repeat it in that case.

## Replacing the simulation with real I/O

The control classes know only interfaces, so the simulated parts can be replaced without changing control logic.
Wiring happens in `MAIN` (`M_Configure` calls).

| Interface | Simulated by | Replace with an FB that |
|---|---|---|
| `I_Drive` (`M_MoveTo`, `M_Stop`, `Position`, `Velocity`, `StoppingDistance`, `IsStandstill`) | `FB_SimDrive` | commands the real drive and reports its position |
| `I_Door` (`M_Open`, `M_Close`, `M_Halt`, `IsFullyOpen`, `IsFullyClosed`, `IsObstructed`, `IsStalled`) | `FB_SimDoor` | drives the door operator and reads its limit switches and light curtain |
| `I_LoadSensor` (`Load`) | `FB_SimLoadSensor` | reads the load cell |

When you replace them, check these places, which exist only because of the simulation:

- **`FB_SimDrive` checks the door contact itself** before it moves (`M_Configure`). A real installation needs this interlock in the hardwired safety circuit, not only in the PLC.
- **`FB_SafetyMonitor` reads the simulated drive and door directly** (`REFERENCE TO FB_SimDrive` / `FB_SimDoor`). It counts violations against the simulated truth. With real I/O it needs independent sensors.
- **`MAIN` places the cars** with `M_Place`: at the parking floors after a restart, after a floor-height change, and through the test hooks. A real car can't be placed. It needs a homing or position-reading routine at start-up.
- **The traffic generator adds simulated passenger mass.** Disable it, along with `GVL_Test`, the floor 13 pranks and the building clock if a real clock is used.
- **The task timing.** `MAIN` measures the real time between cycles because the VM loses ticks. On real hardware this gives the configured 10 ms.

## Known limits

See "Deviations" and "Not verified" in `docs/ACCEPTANCE.md`.
