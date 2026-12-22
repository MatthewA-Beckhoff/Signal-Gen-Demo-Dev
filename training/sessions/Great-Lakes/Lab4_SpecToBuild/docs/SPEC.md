# Tank Filling Control System — Specification

Status: draft for review (2026-12-08). Items marked **[A]** are assumptions to confirm.

## 1. Purpose
A TwinCAT 3 PLC application that controls the level of several simulated tanks, holds each at an operator setpoint, raises alarms on abnormal levels, and offers a browser-based HTML/JS operator interface.

## 2. Scope
In scope:
- PLC control, simulation, alarms (TwinCAT 3.1.4026, Structured Text).
- Node.js gateway between PLC (ADS) and browser.
- Vanilla HTML/CSS/JS web interface.

Out of scope: real I/O hardware, TwinCAT HMI (TE2000), user login, alarm history, persisted trend data, LAN access.

## 3. System overview
```
Browser (HTML/JS) ⇄ WebSocket/HTTP ⇄ Node.js gateway (ads-client) ⇄ ADS (localhost, port 851) ⇄ PLC
```
- PLC: one task, **10 ms** cycle.
- Tank count: `GVL_Param.nTankCount` = **4**. Scaling = change that constant (and rebuild); PLC, gateway and web UI all adapt to the count. The gateway reads the count from the PLC at startup.

## 4. PLC design (OOP)
Built from small function blocks behind interfaces, so tanks, controllers, valves and sensors can be swapped or extended without changing the others.

| Interface | Responsibility | First implementation |
|---|---|---|
| `I_Tank` | One tank: mode, setpoint, cyclic execution, status | `FB_Tank` |
| `I_LevelSensor` | Level reading in % and validity | `FB_SimLevelSensor` |
| `I_Valve` | Commanded vs. actual position 0–100 % | `FB_SimValve` |
| `I_Controller` | Closed-loop output from setpoint and process value; reset, bumpless transfer | `FB_Pid` (own, license-free) |
| `I_TankProcess` | Physical model: level from inflow and outflow | `FB_SimTankModel` |
| `I_Alarm` | One alarm: raise/clear with hysteresis, acknowledge, EventLogger link | `FB_LevelAlarm` (and variants) |

- `FB_TankManager` owns `ARRAY[1..nTankCount] OF FB_Tank` and the component instances, wires interface references at init, and calls each tank once per cycle.
- Static instances only. No dynamic memory. Every interface reference is checked `<> 0` before use.
- All signal math in `LREAL`. No magic numbers: defaults live in `GVL_Param`.

## 5. Simulation
| Item | Behaviour |
|---|---|
| Tank model | Integrator: `dLevel/dt = (inflow − outflow)`, clamped 0–100 %. |
| Max inflow | Valve 100 % open, no outflow: 0 → 100 % in **60 s** (≈1.667 %/s). |
| Outflow (demand) | Operator-set, 0–100 % of max inflow **[A]**. Inhibited while LL is active. |
| Valve travel | Actual position follows command at a limited rate: **5 s** full stroke. |
| Sensor noise | Random noise on the measured level, **±0.2 %** **[A]**. |
| Sensor fault inject | Per-tank switch (web UI, tank detail) forces the sensor invalid. |

## 6. Control
### 6.1 Modes (per tank)
| Mode | Valve command |
|---|---|
| Off | 0 % (closed) |
| Manual | Operator-set 0–100 % |
| Auto | PID output, holding level at setpoint |

- Mode changes are bumpless (PID tracks the valve position when not in Auto).
- Overrides take priority over every mode: HH active → valve 0 %; sensor fault → valve 0 %. Both recover automatically when the condition clears (HH uses the hysteresis).

### 6.2 PID
- Process value = measured level %, output = valve command 0–100 %, with anti-windup.
- Parameters per tank: Kp, Tn (s), Tv (s). Editable from the web UI.
- Initial defaults **[A]**: Kp = 5, Tn = 20 s, Tv = 0 s (to be tuned and recorded during the build).

### 6.3 Startup (after every PLC start)
- Mode = Off, demand = 0 %, manual valve = 0 %, simulated level = 50 %.
- Setpoint, PID tuning and alarm limits come from persistent memory (defaults on first start).

## 7. Alarms
### 7.1 Alarm set (per tank)
| Alarm | Condition | Severity | Action |
|---|---|---|---|
| HH | level ≥ HH | Critical | Inlet valve forced closed (auto-recover) |
| H | level ≥ H | Warning | Indicate only |
| L | level ≤ L | Warning | Indicate only |
| LL | level ≤ LL | Critical | Outflow inhibited (dry-run protection, auto-recover) |
| Deviation | \|level − setpoint\| > band for longer than delay, **in Auto only** | Warning | Indicate only |
| Sensor fault | Level signal invalid | Critical | Inlet valve forced closed (auto-recover) |

### 7.2 Defaults (editable per tank, persistent)
- LL 10 %, L 20 %, H 80 %, HH 90 %, setpoint 50 %.
- Hysteresis 2 %: an alarm clears only once the level is back past the limit by the hysteresis.
- Deviation band ±10 %, delay 30 s.
- While a sensor fault is active, level alarms (HH/H/L/LL/Deviation) hold their state and do not evaluate **[A]**. HH and LL actions stay in effect.

### 7.3 Behaviour
- All alarms require acknowledgement. States: active-unacked, active-acked, cleared-unacked. An alarm disappears from the list once it is cleared and acknowledged.
- Each alarm is raised, cleared and confirmed in the **TwinCAT EventLogger** (`Tc3_EventLogger`), and its state is also exposed in PLC variables for the gateway.
- Acknowledge from the web UI: per alarm, plus "Acknowledge all". A web ack confirms the EventLogger event.

## 8. Settings and validation
- The PLC is the authority. Each write goes to a request; the PLC validates it, applies valid values and rejects invalid ones. A rejected value keeps the last valid value and sets a per-tank reject code/text, which the web UI shows.
- Rules (minimum): `0 ≤ LL < L < H < HH ≤ 100`; `LL < setpoint < HH`; hysteresis > 0 and smaller than the gap between adjacent limits **[A]**; Kp ≥ 0, Tn > 0, Tv ≥ 0; manual valve and demand 0–100 %; deviation band > 0, delay ≥ 0.
- The web UI pre-checks the same rules before sending.
- Persistent (`PERSISTENT`): setpoint, PID tuning, alarm limits, hysteresis, deviation band/delay. Not persistent: mode, demand, manual valve, fault inject.

## 9. Gateway (Node.js)
- Node 22, `ads-client`, connects to the local runtime (127.0.0.1, PLC port 851). No route changes.
- Binds **127.0.0.1** only, HTTP port 8080 **[A]**. Serves the static web files.
- Pushes tank status to browsers over WebSocket every 250 ms **[A]**. Writes commands and settings to the PLC on request.
- Trend: samples level, setpoint and valve position per tank every 500 ms into an in-memory ring buffer (10 min = 1200 samples per tank). Lost on gateway restart.
- Reconnects to ADS automatically after PLC restart or activation, and shows "PLC disconnected" in the UI.

## 10. Web interface (vanilla HTML/CSS/JS, no login)
| Page | Content |
|---|---|
| Overview | Per tank: colour-coded level bar with limit markers and setpoint, level %, mode, valve % (marked when forced closed), filling/draining/stable, alarm indicator. Click a tank to open its detail. |
| Tank detail | Selected tank: mode, setpoint, manual valve, demand, PID tuning, alarm limits/hysteresis/deviation settings, sensor-fault inject, reject message, that tank's active alarms with ack. |
| Alarms | Active and unacknowledged alarms across all tanks (tank, alarm, severity, state, time raised), per-alarm ack, Ack all. |
| Trend | Level, setpoint and valve % over the last 10 min for a selected tank. |

Layout:
- Every page shares a header with the Beckhoff logo in the upper-left corner.
- The logo file is supplied by the user at `gateway/public/img/beckhoff-logo.svg` (or `.png`) **[A]**. It is not drawn or downloaded during the build.
- If the file is missing, the header shows the text "BECKHOFF" in its place, so the page never shows a broken image.

Indicators:
- Level bar colour: normal / warning (H, L, deviation) / critical (HH, LL, sensor fault).
- Valve: actual %, commanded %, and a "forced closed" mark when an interlock is active.
- Filling / draining / stable: from the filtered level rate, with a stable band of ±0.05 %/s **[A]**.

## 11. Acceptance criteria
Verified with live ADS checks on the running target (measured numbers reported) and a manual web-UI walkthrough.
1. Valve 100 % in Manual, demand 0: 0 → 100 % in 60 s ± 5 %.
2. Valve travel 0 → 100 % takes 5 s ± 0.2 s.
3. Auto with setpoint 50 %, demand 30 %: level settles within ±1 % of setpoint. Settling time and overshoot are recorded.
4. Each of HH, H, L, LL, Deviation and Sensor fault raises, clears with hysteresis/delay, and needs ack. Each appears in the EventLogger.
5. HH closes the valve and recovers. LL stops outflow and recovers. Sensor fault closes the valve and recovers.
6. Invalid settings are rejected with a reason, and the last valid value is kept.
7. Setpoint, tuning and limits survive a PLC restart. Mode resets to Off and level to 50 %.
8. Changing `nTankCount` (e.g. 4 → 6) needs no code change other than the constant. Gateway and UI show the new count.
9. Web UI: all four pages work. The Beckhoff logo shows in the upper-left corner of every page. Ack per alarm and Ack all work. Trend shows 10 min. Disconnect is shown when the PLC stops.
