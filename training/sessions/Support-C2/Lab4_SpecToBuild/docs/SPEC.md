# Tank Management Application — Specification

Status: **APPROVED 2026-12-15** (open points resolved, see §11)
Scope: TwinCAT 3 PLC application plus a local browser UI that manages 4 independent tanks.

---

## 1. Goals

- Control 4 tanks independently. Each has its own fill setpoint, drain request, mode and alarms.
- Use an object-oriented design (function blocks, interfaces, composition) so that a new tank, a new I/O source or a new alarm type can be added without rewriting existing logic.
- Simulate the process so the application runs with no I/O hardware. The simulation sits behind an interface and can later be replaced by real I/O without changing the control logic.
- Provide a browser UI that runs locally with no logins or security.

## 2. Decisions captured from the requirements review

| Topic | Decision |
|---|---|
| Process I/O | Simulated, behind an interface so real I/O can replace it |
| Equipment per tank | One on/off inlet valve, one on/off outlet valve, one analog level sensor |
| Fill behaviour | Auto-hold with hysteresis: refill when level < setpoint − deadband |
| Drain behaviour | Drain to an operator-entered target level, then stop |
| After a drain | Tank stays drained (state `Drained`) until the operator presses Resume |
| Modes | Auto, Manual, Stopped per tank, plus a global Stop-all and Reset-all |
| Alarms | High-high / low-low level (latched) and fill/drain timeout |
| Units | Percent of capacity, 0–100 % |
| UI technology | Custom web page (HTML/JS) with a local Node.js bridge using `ads-client` |
| Live data | ADS notifications in the bridge, pushed to the browser over WebSocket |
| UI layout | Overview page (all 4 tanks) plus a detail page per tank |
| Editable parameters | All operating parameters editable from the UI, **not persistent** (they reset to defaults on a PLC restart) |
| Simulation features | Per-tank flow rates (different defaults per tank), fault injection, consumer draw while the tank is in `Holding` or `Filling` |
| PLC task | 1 ms cycle time |
| Web port | `http://localhost:3000` (overridable) |
| Stop-all | Software command only. **It is not a safety-rated E-stop.** |

## 3. Environment

- TwinCAT 3.1 (XAE + local runtime), an empty PLC project already open in TcXaeShell.
- No I/O hardware; all I/O is simulated in the PLC.
- The UI runs on the same machine as the runtime and is opened at `http://localhost:<port>`.
- Node.js LTS must be installed for the bridge.

## 4. PLC design

### 4.1 Conventions

- Structured Text, Beckhoff naming: `FB_`, `I_`, `ST_`, `E_`, `GVL_`, `F_` for types; variable prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums use `{attribute 'qualified_only'}`; enums also use `{attribute 'strict'}`.
- `LREAL` for levels, rates and limits. No magic numbers: defaults and constants live in `GVL_Param`.
- No `__NEW` or dynamic memory. Static instances are connected through interface references.
- Every interface reference is checked `<> 0` before it is called.
- One short comment on each interface member and public method.
- Build with 0 errors and no warnings in project code.

### 4.2 Architecture (composition and interfaces)

```
MAIN
 └─ fbTankManager : FB_TankManager
     ├─ afbTank[1..nTankCount]    : FB_Tank            (control logic, state machine)
     │    ├─ itfIo                : I_TankIo           (injected; simulation now, real I/O later)
     │    ├─ fbHighHigh           : FB_LevelAlarm      (implements I_Alarm)
     │    ├─ fbLowLow             : FB_LevelAlarm      (implements I_Alarm)
     │    └─ fbTimeout            : FB_FlowTimeoutAlarm (implements I_Alarm)
     └─ afbTankSim[1..nTankCount] : FB_TankSimulation  (implements I_TankIo)
```

The tank manager owns the tanks and the simulations and connects each tank to its I/O at initialisation. To swap in real I/O later, write a new FB (for example `FB_TankIoEtherCat`) that implements `I_TankIo` and connect it in place of `FB_TankSimulation`. `FB_Tank` does not change.

### 4.3 Interfaces

**`I_TankIo`**: the tank's view of its physical equipment.

| Member | Kind | Description |
|---|---|---|
| `fLevel : LREAL` | Property (get) | Measured level, % |
| `bLevelValid : BOOL` | Property (get) | Level signal is valid |
| `bInletOpen : BOOL` | Property (get) | Inlet valve feedback |
| `bOutletOpen : BOOL` | Property (get) | Outlet valve feedback |
| `M_SetOutputs(bInlet, bOutlet, bConsumerRun)` | Method | Commands both valves and whether the downstream consumer draws from the tank |

**`I_Alarm`**: a common contract for every alarm type, so the tank can evaluate and reset alarms generically and new alarm types can be added.

| Member | Kind | Description |
|---|---|---|
| `bActive : BOOL` | Property (get) | Alarm is latched |
| `eAlarm : E_TankAlarm` | Property (get) | Alarm identity |
| `M_Reset() : BOOL` | Method | Clears the latch if the condition has gone; returns TRUE if cleared |

### 4.4 Function blocks

**`FB_Tank`**: one tank's control.
- Inputs: `stCmd : ST_TankCmd`, `stCfg : ST_TankConfig`, `bStopAll`, `bResetAll`.
- Outputs: `stStatus : ST_TankStatus`.
- Owns the state machine (§5), the setpoint/drain logic and its alarm instances.
- Calls `itfIo.M_SetOutputs` exactly once per cycle, after the interlocks have been applied (§6). `bConsumerRun` is TRUE only in `Holding` and `Filling`.

**`FB_TankManager`**: fleet coordination.
- Holds `nTankCount` tanks and simulations and connects them at start-up.
- Distributes the global Stop-all and Reset-all.
- Exposes the HMI exchange arrays (§7).

**`FB_TankSimulation` (implements `I_TankIo`)**: the process model.
- Each cycle: `fLevel += (fInflowRate·inletOpen − fOutflowRate·outletOpen − fConsumerDraw·consumerRun) · dt`, clamped to 0–100 %.
- `dt` comes from the task cycle time; it is not hard-coded.
- Per-tank parameters: `fInflowRate`, `fOutflowRate`, `fConsumerDraw` (%/s), and the initial level.
- Fault injection (each a BOOL): `bFaultInletStuck` (the inlet stays closed regardless of command), `bFaultOutletStuck` (the outlet stays closed), `bFaultSensorFrozen` (the reported level stops updating).
- Valve feedback reflects the commanded state unless a stuck fault is active.

**`FB_LevelAlarm` (implements `I_Alarm`)**: a high or low threshold with a latch. It is configured as either high-high or low-low.

**`FB_FlowTimeoutAlarm` (implements `I_Alarm`)**: while the inlet (or outlet) is commanded open, the level must rise (or fall) by at least `fTimeoutMinChange` within `tFlowTimeout`; otherwise the alarm latches.

### 4.5 Data types

- `E_TankState`: `Stopped`, `Holding`, `Filling`, `Draining`, `Drained`, `Manual`, `Alarm`.
- `E_TankAlarm`: `None`, `HighHigh`, `LowLow`, `FillTimeout`, `DrainTimeout`.
- `ST_TankCmd` (written by the UI): `bAuto`, `bManual`, `bStop`, `bDrain`, `bResume`, `bReset`, `bManualInlet`, `bManualOutlet`, `fDrainTarget`.
  - The command BOOLs are one-shots: the UI sets one to TRUE and the PLC resets it to FALSE once processed. `bManualInlet`/`bManualOutlet` are levels (they are held while in Manual).
- `ST_TankConfig` (written by the UI): `fSetpoint`, `fDeadband`, `fHighHighLimit`, `fLowLowLimit`, `tFlowTimeout`, `fTimeoutMinChange`, plus the simulation fields `fInflowRate`, `fOutflowRate`, `fConsumerDraw` and the three fault BOOLs.
- `ST_TankStatus` (read by the UI): `eState`, `fLevel`, `bLevelValid`, `bInletOpen`, `bOutletOpen`, `fSetpoint` (active), `fDrainTarget` (active), `bAlarmActive`, `abAlarm` (one BOOL per `E_TankAlarm`), `sLastRejectReason` (why the last command or config change was rejected, if any).

### 4.6 Parameters (`GVL_Param`, defaults, not persistent)

| Name | Default | Notes |
|---|---|---|
| `nTankCount` | 4 | Constant; array bound |
| `fDefaultSetpoint` | 80 % | |
| `fDefaultDeadband` | 5 % | |
| `fDefaultHighHigh` | 95 % | |
| `fDefaultLowLow` | 5 % | |
| `tDefaultFlowTimeout` | T#10S | |
| `fDefaultTimeoutMinChange` | 1 % | |
| `fDefaultInflowRate` / `fInflowRateStep` | 4 %/s / 1 %/s | Tank *i* default = base + (*i*−1)·step → 4, 5, 6, 7 |
| `fDefaultOutflowRate` / `fOutflowRateStep` | 5 %/s / 1 %/s | → 5, 6, 7, 8 |
| `fDefaultConsumerDraw` / `fConsumerDrawStep` | 0.3 %/s / 0.2 %/s | → 0.3, 0.5, 0.7, 0.9 |
| `fDefaultInitialLevel` | 20 % | |

## 5. Tank state machine

| State | Inlet | Outlet | Leaves on |
|---|---|---|---|
| `Stopped` (power-up state) | closed | closed | `bAuto` → `Holding`; `bManual` → `Manual` |
| `Holding` | closed | closed | level < setpoint − deadband → `Filling`; `bDrain` (valid target) → `Draining` |
| `Filling` | open | closed | level ≥ setpoint → `Holding`; `bDrain` → `Draining` |
| `Draining` | closed | open | level ≤ drain target → `Drained` |
| `Drained` | closed | closed | `bResume` → `Holding` (refills to the setpoint) |
| `Manual` | `bManualInlet` | `bManualOutlet` | `bAuto` → `Holding` |
| `Alarm` | closed | closed | `bReset` with every alarm cleared → `Stopped` |

- `bStop` or the global Stop-all moves any state to `Stopped`.
- A latched alarm moves any state except `Stopped` to `Alarm`. Alarms in `Stopped` are still shown and must be reset.
- The consumer draws only in `Holding` and `Filling`, so auto-hold visibly cycles between them. In `Stopped`, `Drained`, `Manual` and `Alarm` the level stays put unless a valve is open.
- A command that isn't valid in the current state is ignored and `sLastRejectReason` is set.

## 6. Interlocks and validation

- High-high active: the inlet is forced closed in every state, including Manual.
- Low-low active: the outlet is forced closed in every state, including Manual.
- Auto states never open the inlet and outlet together. Manual may open both.
- The PLC validates config changes and rejects them (keeping the previous value and setting `sLastRejectReason`) unless:
  `0 ≤ LowLow < Setpoint − Deadband`, `Setpoint < HighHigh ≤ 100`, `Deadband > 0`, `tFlowTimeout > 0`, flow rates ≥ 0.
- Drain request validation: `LowLow < fDrainTarget < current level`.

## 7. HMI ↔ PLC exchange

The UI reads and writes only these symbols (on `FB_TankManager`, or exposed through a `GVL_Hmi`; the plan decides which):

- `astCmd : ARRAY[1..nTankCount] OF ST_TankCmd` (write)
- `astCfg : ARRAY[1..nTankCount] OF ST_TankConfig` (read/write; initialised from `GVL_Param`)
- `astStatus : ARRAY[1..nTankCount] OF ST_TankStatus` (read)
- `bStopAll`, `bResetAll` (write, one-shot)

## 8. Web UI

### 8.1 Bridge (Node.js)

- Node.js LTS with the `ads-client` npm package, connecting to the local AMS router (PLC port 851).
- Subscribes to `astStatus` and `astCfg` with on-change ADS notifications and pushes them to browsers over WebSocket.
- Takes command and config writes from the browser over WebSocket, checks basic types and ranges, and writes them to the PLC.
- Serves the static front end. Listens on `127.0.0.1` only. No authentication (by request).
- Reconnects automatically when the PLC restarts or is reactivated (re-reads the symbols, re-subscribes) and reports the connection state to the browser.
- Configuration (AMS Net ID, port, HTTP port) comes from a small config file or environment variables, with localhost defaults.

### 8.2 Front end

- Plain HTML, CSS and JavaScript, with no build step.
- A connection indicator on every page (Connected / PLC offline / bridge offline). Controls are disabled while disconnected.

**Overview page** (4 tank cards side by side), each with:
- A level bar graphic showing the current level, the setpoint marker and the HH/LL markers.
- A state label, inlet/outlet valve indicators and an alarm badge.
- A setpoint input with Apply, a drain-target input with a Drain button, and Resume, Auto, Stop and Reset buttons.
- A link to the tank's detail page.
- Global Stop-all and Reset-all buttons.

**Tank detail page** (one per tank, e.g. `/tank.html?id=1`):
- Everything from the card, larger.
- Manual mode controls: inlet and outlet open/close toggles (active only in Manual).
- Operating parameters: setpoint, deadband, HH limit, LL limit, flow timeout, timeout minimum change.
- Simulation: inflow, outflow and consumer draw rates; fault toggles (inlet stuck, outlet stuck, sensor frozen).
- The active alarms list and the last reject reason.

## 9. Acceptance criteria

All checks run on the running target, with measured values recorded.

1. Build: 0 errors and no warnings in project code.
2. Independence: changing tank 1's setpoint, mode or faults has no effect on tanks 2–4.
3. Auto-hold: with setpoint 80 % and deadband 5 %, the level holds between 75 % and 80 % (plus at most one cycle's overshoot) while the consumer draw is active.
4. Drain: a drain to 30 % from Holding ends in `Drained` at ≤ 30 % and does not refill until Resume.
5. HH/LL: setting HH below the current level (or a fault that raises the level) latches the alarm, closes the inlet and goes to `Alarm`. Reset only works once the condition has cleared.
6. Timeout: `bFaultInletStuck` while Filling raises `FillTimeout` within `tFlowTimeout`; `bFaultOutletStuck` while Draining raises `DrainTimeout`.
7. Validation: an invalid setpoint (e.g. ≥ HH) is rejected with a reason and the old value stays active.
8. Stop-all puts all 4 tanks in `Stopped` with all valves closed.
9. UI: every command and parameter above works from the browser. The UI updates within about 0.5 s of a PLC change and recovers on its own after a PLC restart.
10. Extensibility check (design review): adding a fifth tank only needs `nTankCount` changed; adding a real-I/O class only needs a new `I_TankIo` implementation and its connection in `FB_TankManager`.

## 10. Out of scope

- User logins, roles and security of any kind; remote (non-localhost) access.
- Persistence of parameters across a restart.
- Safety functions. Stop-all is not an E-stop.
- Real I/O mapping (the interface is prepared only).
- Alarm history and timestamps (only active alarms are shown).
- Trends and charts, recipes, and analog (modulating) valves.

## 11. Resolved at review (2026-12-15)

1. **PLC task cycle time**: 1 ms.
2. **Web port**: `http://localhost:3000`, overridable in the bridge config. **Changed 2026-12-15:** default is now 3100, because the TwinCAT HMI server (TcHmiSrv) holds 3000 on the lab machine.
3. **Default flow rates**: different per tank, as base + step in `GVL_Param` (§4.6). Adding a tank still only needs `nTankCount` changed.
4. **Consumer draw**: only while the tank is in `Holding` or `Filling` (signalled through `M_SetOutputs`). Without this, every tank would sink to low-low while `Stopped` at power-up.
5. **CLAUDE.md**: the parent folder's `CLAUDE.md` belongs to a different project and is ignored. This project has its own `CLAUDE.md`.
