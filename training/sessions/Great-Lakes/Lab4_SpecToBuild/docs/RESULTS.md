# Tank Filling Control System — Measured Results

Measured on the local TwinCAT 3.1.4026 runtime (VM, PlcTask 10 ms) over ADS (ads-mcp notifications and reads).
Timestamps are ADS notification timestamps. One section per phase; the AC summary table is added in Phase 8.

## Phase 2 — Simulation and manual operation (2026-12-08)

### Startup after activation
- `nStartCount` = 1, all four tanks Off, `fLevelTrue` = 50.000 %.
- Task: `CycleTime` = 100000 (10 ms), `CycleTimeExceeded` = FALSE, `LastExecTime` = 97 (9.7 µs).
- Noise: `fLevel` of tanks 1–4 read 49.900 / 50.058 / 50.025 / 49.982 % at true level 50.000 % (within ±0.2 %).

### D6 — startup after PLC Stop→Start
- With FirstCycle only: Stop→Start left `nStartCount` at 1 → **FirstCycle does not fire on Stop→Start**. Reported; the user chose
  "FirstCycle OR CycleCount jump > 1" (the system task keeps counting while the PLC is stopped; see PLAN D6).
- After the change (re-activation → `nStartCount` 1): tank 1 Manual 30 %, then Stop→Start → `nStartCount` = 2, mode Off,
  manual valve 0, valve command 0, `fLevelTrue` = 50.38 % (set to 50 % at start; the valve was still closing from 30 %,
  1.5 s stroke at 30 % mean 15 % open ≈ +0.38 %).

### AC2 — valve travel 0 → 100 %
- Method: tank 1 Off (valve closed), then Manual 100 %; `fValvePos` sampled at 10 ms (500 samples, none dropped).
- First step 0.2 % at 13:59:49.294, 100 % at 13:59:54.284 → 4.990 s from the first step, **5.00 s for 0 → 100 %**
  (0.2 % per 10 ms cycle). Criterion 5 s ± 0.2 s: **pass**.

### AC1 — fill 0 → 100 % (valve 100 %, demand 0)
- Method (D1, D2): tank 1 Off, valve closed; `aSimCmd[1]` level 0; Manual 100 %. `fLevelTrue` sampled at 100 ms
  (695 samples, none dropped); valve start from a parallel 10 ms sample of `fValvePos` (opening started 14:00:40.584).
- (a) Fill rate with the valve fully open (linear fit, 567 samples): **1.66667 %/s → 60.00 s for 0 → 100 %**.
  Criterion 60 s ± 5 %: **pass**.
- (b) Wall-clock from valve start to 100 %: **62.59 s** (expected ≈ 62.5 s: 5 s stroke contributes 2.5 s of full-flow equivalent).

### Demand check (valve 0, demand 50 %)
- Tank 1 Off (valve closing from 100 %), demand 50 %, `fLevelTrue` sampled at 100 ms.
- Once the valve was closed the level fell by 0.08333 % per 100 ms → **0.8333 %/s** (expected 0.833 %/s).

### Request handshake
- Operation requests written field by field (ads-mcp can't write structs), `bApply` last. Each request: `bApply` cleared
  by the PLC, `nRequestCounter` +1, `eReject` None. 6 requests on tank 1, counter = 6.

### End state
- Tank 1 Off, demand 0, manual valve 0. `CycleTimeExceeded` FALSE throughout.
- Note: noise is bounded by construction (`fSENSOR_NOISE_PCT · NextBipolar()`, −1…1); a filtered ADS sampling run
  for out-of-band values returned no counters, so only the spot reads above are reported.

## Phase 3 — PID and Auto mode (2026-12-08)

### Anti-windup fix (before the measurements below)
- First AC3 attempt with the plan's "clamp I so P+I+D stays within 0–100": with setpoint 40 and level ≈ 48 % the valve
  sat at 32.8 % instead of 0 (the clamp raised I to cancel the large negative P). Replaced by conditional integration
  (PLAN 3.1 note). All numbers below are with the fix.

### Bumpless transfer (Manual 40 % → Auto)
- `fValveCmd` sampled at 10 ms. Level 40 %, setpoint 40 %, demand 30 %.
- First-cycle change at the switch: **0.71 %** (40.00 → 39.29). Criterion ≤ 1 %: **pass**.
  (Run before the fix: 0.89 %.) Later cycle-to-cycle steps up to 1.96 % (mean 0.67 %) are sensor noise × Kp
  (±0.2 % × 5), not a transfer bump.

### AC3 — Auto, setpoint step 40 → 50 %, demand 30 %
- Steady state before the step: level 40.00 %, valve 30.2 %. Setpoint written to `GVL_Persist.aSettings[1].fSetpoint`
  (plan, Phase 3 only). Step at 14:18:28.853 (PLC time, OnChange sample of `fSetpoint`).
- `fLevelTrue` and `fLevel` sampled at 100 ms for 210 s (≈ 1970 samples each, none dropped; ≈ 185 s after the step).
  The parallel `fValveCmd` sampler delivered only one sample (ads-mcp notification stalled); the valve value is from reads.

| Quantity | True level | Measured level |
|---|---|---|
| Rise 41 → 49 % | 12.6 s | 12.6 s |
| Peak / overshoot | 52.56 % at 34.8 s / **2.56 %** | 52.75 % at 35.8 s / 2.75 % |
| Settling into ±1 % (last exit) | **60.3 s** | 62.4 s |
| Steady-state error (last 30 s of first 136 s) | −0.09 % | −0.06 % |
| Samples 136–185 s outside ±1 % | 0 | — |

- Valve steady value: `fValveCmd` 30.34 %, `fValvePos` 29.83 % (expected ≈ 30 % = demand).
- Criterion "settles within ±1 %": **pass**.

### Tuning
- Defaults Kp 5, Tn 20 s, Tv 0 s: overshoot 2.56 % (< 5 %), settling 60.3 s (< 120 s). **No tuning needed**; defaults kept.

### End state
- Tank 1 Off, demand 0, setpoint 50 % (persistent value survived the re-activation for the PID fix: 40 % was read back).

## Phase 4 — Alarms and interlocks (2026-12-08)

EventLogger skipped by user decision (PLAN D15): alarm state, ack and time raised are PLC-side only. AC4's
"appears in the EventLogger" part is **not delivered**; everything else below is measured on tank 1.
Method: `eState` / interlock flags sampled OnChange at 10 ms, `fLevel` sampled every 10 ms in the band around each
limit; the level at an edge is the measured level of the same PLC cycle (same notification timestamp).
Defaults: LL 10, L 20, H 80, HH 90, hysteresis 2, deviation band 10, delay 30 s.

### Raise and clear levels (measured level at the edge cycle)
| Alarm | Raised at | Expected | Cleared at | Expected | State after clear |
|---|---|---|---|---|---|
| H  | 80.120 (14:26:46.546) | ≥ 80 | 77.977 (14:27:36.286) | < 78 | ClearedUnacked (not acked) |
| HH | 90.040 (14:26:52.506) | ≥ 90 | 87.952 (14:27:11.836) | < 88 | Inactive (acked while active) |
| L  | 19.958 (14:28:30.656) | ≤ 20 | 22.021 (14:29:27.706) | > 22 | Inactive (acked while active) |
| LL | 9.978 (14:28:42.646)  | ≤ 10 | 12.017 (14:28:57.706) | > 12 | ClearedUnacked → acked → Inactive |
| Deviation | 29.99 s after Auto (14:29:54.116 → 14:30:24.106), level 26.2, setpoint 50 | delay 30 s | level 42.015 (dev 7.985) | dev < 8 | ClearedUnacked |
| Sensor fault | fault inject 14:31:27.436 | next cycle | inject off 14:32:34.236 | next cycle | ClearedUnacked |

Every edge is on the first cycle past the threshold (the sample one cycle earlier is on the other side).

### Ack
- Per-alarm mask: HH (bit 0) while active → ActiveAcked, mask cleared by the PLC in the same read; L (bit 2) and
  LL (bit 3) the same. Unacked alarms stay listed after clearing (ClearedUnacked) until acked.
- Ack all (`bAckAll`): ClearedUnacked H → Inactive; `bAckAll` read back FALSE; `bAnyUnacked` FALSE.
- `eWorstSeverity`: Warning with H only, Critical with HH/LL/sensor fault, None when all inactive.
- `nTimeRaised` (FILETIME) of HH = 134412316125060000 → 19:26:52.506 UTC = the raise edge.

### AC5 interlocks
- **HH**: Manual 100 %; at HH `bValveForced` TRUE and `fValveCmd` 0 in the same cycle (valve closed from 100 % to 0 in
  5 s). Level kept rising while the valve closed (93.85 % read 5 s after the trip; peak not sampled). With demand 100 % the level fell; HH cleared at
  87.95 and forcing released in the same cycle (14:27:11.836); command back to 100 % (manual). **Pass.**
- **LL**: Manual 0, demand 50 %; at LL `bOutflowInhibited` TRUE and `fLevelTrue` held at exactly 10.1417 % for > 7 s
  (outflow 0). With manual 30 %, demand 10 % the level rose; LL cleared at 12.02 and the inhibit released in the same
  cycle (14:28:57.706). **Pass.**
- **Sensor fault**: Auto at level ≈ 52 %; fault inject → `bSensorValid` FALSE, `bValveForced` TRUE, `fValveCmd` 0. On
  release forcing dropped in the same cycle and the PID resumed (command 100 % at level 19 %). **Pass.**
- **Freeze during sensor fault**: for 67 s the true level fell 52.4 → 23.5 % (> 10 % below setpoint for > 40 s) while
  the measured level held its last valid value (52.58); Deviation stayed Inactive and no level alarm changed. **Pass.**

### End state
- Tank 1 Off, demand 0, manual 0, no alarms unacked. Build: 0 errors, 0 warnings.

## Phase 5 — Settings, validation and persistence (2026-12-08)

All measurements on the running target over ADS (tanks 1 and 2). Each request: write the fields, then `bApply`;
the PLC clears `bApply` in the next cycle and increments `aStatus[n].nRequestCounter` (D12).

### AC6 — reject codes (tank 1)
Settings requests, one field changed from the defaults each time:

| Input | `eReject` | Counter | Active / persistent value |
|---|---|---|---|
| LL 25 (> L 20) | LimitOrder (matching text read back) | 1 | unchanged |
| setpoint 95 (≥ HH 90) | SetpointOutsideLimits | 2 | unchanged |
| hysteresis 15 (gaps 10) | HysteresisTooLarge | 3 | unchanged |
| hysteresis 0 | HysteresisNotPositive | 4 | unchanged |
| Kp −1 | KpNegative | 5 | unchanged |
| Tn 0 | TnNotPositive | 6 | unchanged |
| Tv −1 | TvNegative | 7 | unchanged |
| deviation band 0 | DevBandNotPositive | 8 | unchanged |
| deviation delay −1 | DevDelayNegative | 9 | unchanged |
| deviation delay **NaN** | DevDelayNegative, text "Deviation delay must be 0 s or greater" | +1 | 30 s kept; PLC stayed in Run (after the fix below) |

Operation requests:

| Input | `eReject` | Effect |
|---|---|---|
| manual valve 120 % | ManualValveRange | manual valve stays 0 |
| demand 120 % | DemandRange | demand stays 0 |
| nMode 5 | ModeInvalid | mode stays Off |

Valid requests clear the reject: settings 60 / Kp 3 / H 75 → `None`, applied (see AC7); operation Manual 30 % → `None`.
`TankIndex` cannot be produced from outside (the request arrays are indexed 1..nTankCount); it guards `FB_Tank` itself.
Reject text is checked for LimitOrder and DevDelayNegative; the others share the same `F_RejectText` path.

**Finding: a NaN halted the PLC.** The first NaN request (before the fix) stopped PlcTask with exception 0xC0000090
(SSE invalid operation, TcSysSrv event 20000, 14:38:13.825): TwinCAT traps FPU invalid operations, and ST `OR`
evaluates both sides, so `NOT LrealIsFinite(x) OR x < 0` still compared the NaN. Fix: `F_IsFinite` (integer test on
the IEEE-754 exponent, no FPU op) and `OR_ELSE` / `AND_THEN` in `F_ValidateSettings`, `F_ValidateOperation` and
`FB_Pid.SetTuning`. Re-test above: rejected, no exception. (PLAN 5.1 note.)

### AC7 — persistence and startup
Before: tank 1 set to setpoint 60, Kp 3, H 75 (valid) → `GVL_Persist.aSettings[1]` updated, `fbPersist.nWriteCount`
0 → 2 (one earlier no-change valid request + this one), `bError` FALSE, `nErrId` 0. Tank 2 Manual 30 % (+ demand 10 %
in the second run), level moving off 50 %.

| Restart | `nStartCount` | `nSettingsDefaulted` | Tank 1 settings | Mode (1, 2) | Level true (1, 2) | Tank 2 manual / demand / valve |
|---|---|---|---|---|---|---|
| (c) TwinCAT restart in Run (re-activation, new download) | 1 | 0 | 60 / 3 / 75 kept | Off, Off | 50.000, 50.000 | 0 / 0 / 0 |
| (a) PLC Stop → Start | 2 | 0 | kept | Off, Off | 50.000, 50.000 | 0 / 0 / 0 |
| (b) Reset cold → Start | 1 (non-retained counter reset) | 0 | kept | Off, Off | 50.000, 50.000 | 0 / 0 / 0 |

All three restart types tested. **Pass.**

**Finding: valve stroke after a Stop → Start.** The first (a) run read tank 2's true level 50.378 % after the start:
`ColdStart` set the level to 50 %, but the simulated valve was still at 30 % and stroked closed, adding ≈ 0.38 %.
Fix: `FB_SimValve.Close()` (position and command 0 at once), called for every tank in `FB_TankManager.M_Init`.
The (a) result in the table is the re-run after the fix (valve 30 % at the stop → 0 and level exactly 50.000 after).

### D10 — leaving Auto clears Deviation (open item from Phase 4)
Tank 1 sim level 25 %, Auto, setpoint 60, demand 100 %: Deviation raised (ActiveUnacked) after the delay, level
15.8 %. Mode → Off with the level still 17.3 % (deviation 42.7 %): Deviation → ClearedUnacked on the next read. **Pass.**

Observation: `nTimeRaised` decoded to 22:19:23.492 UTC, while the ADS client clock puts the raise between 22:19:25.13
(not yet raised) and 22:19:37.57, ≈ 30 s after the Auto request at 22:18:57.09. So after this restart the PLC clock read
≈ 3.6 s behind Windows (in Phase 4 they agreed to the ms). The delay itself was measured precisely in Phase 4 and the
logic is unchanged. Worth keeping in mind for the UI (Phase 7): show PLC times as the PLC gives them.

### End state
- Tank 1 defaults restored by a valid request (50 / Kp 5 / Tn 20 / Tv 0 / limits 10-20-80-90, hyst 2, band 10,
  delay 30), persisted (`nWriteCount` 1 since the reset, no error); alarms acked. Tanks 1 and 2 Off, demand 0.
- Build: 0 errors, 0 warnings.

## Phase 6 — Gateway (2026-12-08)

`gateway/`: Node 22.23.4, ads-client 2.2.0, ws 8.23.1. No express; `http` serves `public/`.

### Build and start
- `npm install`: 0 vulnerabilities. `npm test`: **14/14 pass** (rules: every reject code incl. boundaries, NaN/Inf,
  first-failure order; trend ring buffer incl. capacity 1200; static path resolution incl. traversal attempts).
- `npm start`: no errors; connected to `localhost:851` (TCP loopback, no route added), tank count 4 cross-checked with
  the `aStatus` length (D3). `Get-NetTCPConnection`: listening on **127.0.0.1:8080 only**.
- Static: `/js/rules.js` 200; `/..%2fpackage.json` 404 (resolves inside `public/`); `/js/` 404 (no listing).

### WebSocket smoke test (scratchpad script, Node's built-in WebSocket)
| Check | Result |
|---|---|
| `hello` | tankCount 4, connected true, config 250 / 500 ms / 600 s / 1200 |
| `status` interval over 10 s | 40 messages, **mean 250.5 ms** (min 248.1, max 253.2), 4 tanks |
| Valid settings (tank 1 setpoint 55) | ok, source plc, **66 ms** round trip; status shows 55; restored to 50 (55 ms) |
| Invalid settings (LL 25) | LimitOrder + PLC text, source gateway (pre-check; not sent) |
| Invalid operation (manual 120) / tank 99 | ManualValveRange / TankIndex, source gateway |
| Two concurrent requests, same tank | first None, second **Busy** |
| Ack | fault inject on → SensorFault ActiveUnacked; off → ClearedUnacked; `ack` → Inactive. Unknown alarm → AlarmInvalid |
| Trend history | 87 samples after ~43 s (500 ms), `{t, level, setpoint, valvePos}` |
| PLC reject through the gateway | invalid request sent over ADS directly (Tn 0) → status `reject` = TnNotPositive, text "Tn must be greater than 0 s", Tn kept 20 |

The gateway's pre-check uses the same rules as the PLC, so an invalid request never reaches the PLC through the
gateway; the last row shows the PLC's own reject reaching the client.

Decision: one pending request **per tank** (not per tank and kind as PLAN 6.2 said), because operation and settings
requests share the tank's `nRequestCounter`; two in flight could not be told apart. PLAN 6.2 updated.

### PLC stop / start (gateway not restarted)
| Event | Gateway log | Client (`connected` change) |
|---|---|---|
| PLC Stop | runtime Stop 22:27:35.267 | `connected=false` 22:27:35.268 (**1 ms**) |
| PLC Start | runtime Run 22:27:50.959 | `connected=true` 22:27:50.959 |

The ADS link stays up during a PLC Stop, so `connected` = ADS link up **and** PLC runtime Run **and** tank data read.
Reconnect after a TwinCAT restart (activation) is tested in Phase 8 (AC8).

## Phase 7 — Web interface (2026-12-08)

`gateway/public/`: `index.html`, `css/app.css` (colours as CSS variables), `js/app.js` (WebSocket, store, hash router),
`js/header.js` (logo + badge), `js/util.js`, `js/views/{overview,tank,alarms,trend}.js`; `js/rules.js` from Phase 6.
No frameworks, no build step. Tank count only from `hello`.

### Walkthrough method
Claude in Chrome was not available in this session, so the walkthrough ran in **headless Microsoft Edge driven over the
DevTools protocol** (scratchpad scripts, not committed): real rendering, real mouse clicks and key input, DOM checks,
screenshots (inspected), console errors collected. Writes through the gateway on tanks 1–2 only.

| Page / check | Result |
|---|---|
| Header, every page | Logo slot upper-left at (16, 8) px; no logo file supplied → text **"BECKHOFF"**, no `<img>`, no broken image. Console shows only the two expected 404s for `img/beckhoff-logo.svg/.png`. Badge "PLC connected". |
| Overview | 4 cards (from `hello`); tank 1: level 50.0 %, bar height 50.01 %, class normal; markers LL 10 / L 20 / H 80 / HH 90 / SP 50 at the right heights; mode, valve actual/cmd, flow trend, "No alarms". Click on card 2 → `#/tank/2`. |
| Tank detail | Live values, mode buttons (active one highlighted), fault-inject toggle, operation and settings forms filled from the status, last PLC result shown ("Rejected: Tn must be greater than 0 s (TnNotPositive)" from the Phase 6 test, then "Accepted"). |
| Pre-check | Typed LL 25: LL/L/H/HH marked invalid, LimitOrder text shown once, settings Apply disabled; the typed value **stayed 25 through ~6 status updates** (dirty group not overwritten). Revert → 10. |
| Apply | Setpoint 52 via the form → "Applied", PLC result "Accepted"; back to 50 → "Applied" (step visible in the trend). |
| Alarms (tank) | Fault inject on → "Sensor fault, Critical, Active, unacked" in the tank's alarm list. |
| Alarms page | Tanks 1 and 2 sensor fault ClearedUnacked, newest first; **Ack** on row 1 → only tank 1 left, "Acknowledged"; **Ack all** → list empty, "No active or unacknowledged alarms." |
| Trend | Tank 1, canvas 1338×380, y 0–100 % with 20 % grid, x −10 min…now, legend level/setpoint/valve; 165 samples (1.4 min) from the gateway history, then live points. |
| Offline | Gateway stopped with the tank page open → banner "Gateway offline — reconnecting…", badge "Gateway offline", all 3 control fieldsets disabled after **70 ms**; gateway restarted → back online after **1.9 s** without reload; the unsaved LL 25 was kept. |

The "PLC disconnected" banner (PLC stopped, gateway up) is part of the AC9 walkthrough in Phase 8.
The logo image path (file present) is not exercised: the SPEC forbids creating the logo file during the build, and none
exists to rename. The fallback is shown above; once the user drops the file in `gateway/public/img/`, it is used.
