# Tank Management: Build Plan

Implements `docs/SPEC.md` (approved 2026-12-15). Rules, tools and the definition of done are in `CLAUDE.md`.

Every phase ends with a working PLC (and later a working UI) that is verified on the running target with measured values, then committed and tagged `phase-N`. Stop after each phase.

ADS writes, activation and PLC start/stop need the presenter's OK. Each phase lists the ones it needs, so they can be approved together.

## Design decisions made in the plan

| Topic | Decision | Why |
|---|---|---|
| HMI exchange location (SPEC §7) | `GVL_Hmi` holds `astCmd`, `astCfg`, `astStatus`, `bStopAll`, `bResetAll`. `MAIN` passes them to `fbTankManager` as `VAR_IN_OUT`. | Short, stable symbol paths for the bridge (`GVL_Hmi.astStatus`). `FB_TankManager` doesn't depend on globals. |
| Config write path | `FB_Tank` keeps an active copy `stCfgActive`. Each cycle it compares the HMI `stCfg` (`VAR_IN_OUT`) with that copy. A valid change is accepted and copied. An invalid one writes the active copy back into the HMI struct and sets `sLastRejectReason`. | Rejected values revert visibly in the UI and the old value stays active (SPEC §6). |
| Config write granularity | The bridge writes one tank's whole `ST_TankConfig` at once. | Dependent fields (for example setpoint and HH) can change together without a transient invalid state. |
| Command one-shots | The bridge writes single members (`GVL_Hmi.astCmd[i].bDrain`), never the whole struct. `FB_Tank` clears each BOOL after processing it. | The PLC clearing one command can't race with the UI setting another. |
| Cycle time `dt` | Read from `_TaskInfo[GETCURTASKINDEXEX()].CycleTime` (100 ns units), confirmed with `infosys-search` first. | SPEC §4.4: not hard-coded. |
| Per-tank defaults | `GVL_Param` base value + step: tank *i* = base + (*i*−1)·step. `FB_TankManager` initialises `astCfg` from these on the first cycle. | Different behaviour per tank, and adding a tank still only means changing `nTankCount`. |
| Flow timeout in Manual | It applies whenever a valve is commanded open, Manual included (SPEC §4.4 taken literally). | A stuck valve is a fault in any mode. |
| `sLastRejectReason` | `STRING(80)`. It holds the last reason until the next rejection or a `bReset`. | |

## Phase 1: Project skeleton, task and simulation

Goal: the PLC runs at 1 ms with 4 simulated tanks whose levels respond to commanded valves at the configured rates.

1. Check that `sysman-mcp` and `infosys-search` are connected. If one isn't, stop and tell the presenter.
2. Read the real-time settings: the cores, which are isolated, and the cores the runtime and task currently use. Recommend a core and **wait for the OK**. Change nothing yet.
3. Create the standard PLC project `TankPlc` in `Lab4_SpecToBuild` (MCP, otherwise the Automation Interface, otherwise ask). Set `PlcTask` to 1 ms on the approved core.
4. Create the folders (see `CLAUDE.md`) and add:
   - `GVL_Param` with every constant from SPEC §4.6, including the per-tank steps.
   - `E_TankState`, `E_TankAlarm`, `ST_TankCmd`, `ST_TankConfig`, `ST_TankStatus` (SPEC §4.5), all complete now so later phases don't have to change the types.
   - `I_TankIo` (properties and `M_SetOutputs(bInlet, bOutlet, bConsumerRun)`).
   - `FB_TankSimulation IMPLEMENTS I_TankIo`: the level integration with `dt` from the task, clamped to 0–100 %. Valve feedback follows the command unless a stuck fault is active. Sensor-frozen holds the reported level. The initial level is applied on the first cycle.
   - A temporary test harness in `MAIN`: `afbTankSim[1..nTankCount]`, test BOOL arrays `abTestInlet`, `abTestOutlet`, `abTestConsumer` routed through an `I_TankIo` reference, and the sim parameters set from the `GVL_Param` defaults. Phase 2 replaces the harness.
5. Build clean.

**Verify** (needs: activation, PLC start, ADS writes to the test BOOLs and fault BOOLs):
- The task cycle time reads back as 1 ms (`_TaskInfo` `CycleTime` = 10000).
- All levels start at 20 %.
- For each tank, open the inlet for about 5 s. The measured slope (Δlevel/Δt from timestamped samples) is within ±2 % of its inflow rate (4/5/6/7 %/s). Then the same for the outlet (5/6/7/8 %/s) and the consumer (0.3/0.5/0.7/0.9 %/s).
- Clamping: the level stops at exactly 100.0 and 0.0.
- Faults: inlet-stuck keeps the inlet feedback FALSE and the level flat. Sensor-frozen holds the reported level while the inlet is open.
- Independence: commanding tank 1 doesn't change tanks 2–4.

Done: `Phase 1: project, 1 ms task, types, I_TankIo and simulation`, tag `phase-1`.

## Phase 2: Tank control, manager and HMI exchange (no alarms yet)

Goal: four tanks run the state machine from SPEC §5 (without the `Alarm` state), driven through `GVL_Hmi`.

1. `GVL_Hmi` with the exchange symbols from SPEC §7.
2. `FB_Tank`: the state machine for `Stopped`, `Holding`, `Filling`, `Draining`, `Drained` and `Manual`. One-shot command handling with clearing, command rejection with `sLastRejectReason`, drain-target validation, config validation and revert (SPEC §6), and the auto-state rule that inlet and outlet are never open together. `bConsumerRun` is only TRUE in `Holding`/`Filling`. It calls `itfIo.M_SetOutputs` exactly once per cycle (after an `itfIo <> 0` check) and fills `stStatus`.
3. `FB_TankManager`: owns `afbTank` and `afbTankSim`, connects each tank's `itfIo` on the first cycle, initialises `astCfg` from `GVL_Param`, copies the sim fields of `astCfg` into each simulation, and distributes Stop-all and Reset-all (then clears them).
4. `MAIN`: only calls `fbTankManager`. Remove the phase 1 harness.
5. Build clean.

**Verify** (needs: activation, PLC restart, ADS writes to `GVL_Hmi` commands and config):
- At power-up all tanks are `Stopped`, valves closed, levels at 20 % and stable.
- Auto-hold (criterion 3): put tank 1 in Auto and sample for 60 s. Report the min and max level and the period. Expect 75–80 % plus at most one cycle's overshoot.
- Drain (criterion 4): drain tank 1 to 30 % from `Holding`. It ends `Drained` at ≤ 30 % and the level stays there for 20 s. `bResume` then refills it to the setpoint.
- Manual: the inlet and outlet follow `bManualInlet`/`bManualOutlet`, and both can be open together.
- Rejection: `bDrain` in `Stopped`, and a drain target ≤ LowLow or ≥ the level, are each ignored with a reason.
- Validation (criterion 7): writing setpoint 96 with HH 95 is rejected, `astCfg[1]` reverts to 80 and the reason is set.
- Stop-all (criterion 8): all 4 tanks are `Stopped` with all valves closed, and `bStopAll` reads back FALSE.
- Independence (criterion 2): while tank 1 changes mode, setpoint and faults, tanks 2–4 keep their state and level trend.
- Every command BOOL reads back FALSE after it is processed.

Done: `Phase 2: tank state machine, manager and GVL_Hmi`, tag `phase-2`.

## Phase 3: Alarms and interlocks

Goal: latched HH/LL and flow-timeout alarms, the `Alarm` state, and the alarm interlocks.

1. `I_Alarm` (`bActive`, `eAlarm`, `M_Reset`).
2. `FB_LevelAlarm IMPLEMENTS I_Alarm`, configured as high-high or low-low.
3. `FB_FlowTimeoutAlarm IMPLEMENTS I_Alarm`: one instance supervises both directions and reports `FillTimeout` or `DrainTimeout`.
4. `FB_Tank`: evaluates its alarms through an `ARRAY OF I_Alarm` (so a new alarm type is one more element), handles the `Alarm` state, applies the HH→inlet-closed and LL→outlet-closed interlocks in every state including Manual, resets with `bReset`/Reset-all only when the condition has cleared, and fills `bAlarmActive` and `abAlarm`.
5. Build clean.

**Verify** (needs: activation, PLC restart, ADS writes):
- HH (criterion 5): tank 1 in `Holding` at about 78 %. Set setpoint 50, then HH 60 (both valid). HH latches, the inlet is closed and the state goes to `Alarm`. `bReset` is rejected while the level is above 60. After raising HH back to 95, `bReset` → `Stopped`.
- HH in Manual: with the inlet held open, the level crosses 95 %, the inlet is forced closed and the alarm latches.
- LL: in Manual with the outlet open, the level crosses 5 %, the outlet is forced closed and the alarm latches.
- FillTimeout (criterion 6): set inlet-stuck while `Filling`. The alarm fires within `tFlowTimeout`; report the measured time.
- DrainTimeout: set outlet-stuck while `Draining`. Report the measured time.
- An alarm raised in `Stopped` is shown and stays `Stopped`. It needs a reset.
- Regression: rerun the phase 2 auto-hold and Stop-all checks.

Done: `Phase 3: alarms, Alarm state and interlocks`, tag `phase-3`.

## Phase 4: Node.js bridge

Goal: a bridge that mirrors status and config to WebSocket clients and writes commands and config, and that recovers by itself.

1. `ui/package.json` with `ads-client` and `ws`. Check the current `ads-client` API in its README before coding. Add `node_modules/` to `.gitignore`.
2. `ui/config.json` plus environment overrides: AMS Net ID `127.0.0.1.1.1`, port 851, HTTP port 3000, bind `127.0.0.1`.
3. `ui/bridge/server.js`: serves `ui/public/`, opens a WebSocket on the same port, and subscribes on-change to `GVL_Hmi.astStatus` and `GVL_Hmi.astCfg` (cycle ≤ 100 ms). It sends a full snapshot on connect, then changes. It accepts `{type:'cmd', tank, name}` (the name must be one of the one-shot or manual BOOLs in `ST_TankCmd`), `{type:'cfg', tank, cfg}` (type and range checks, whole-struct write) and `{type:'global', name:'StopAll'|'ResetAll'}`. It reports the connection state (`connected` / `plcOffline`) and reconnects by itself: it re-reads the symbols and re-subscribes after a PLC restart or activation.
4. `ui/test/ws-smoke.js`: a scripted WebSocket client for the checks below.

**Verify** (needs: running the bridge against the live PLC = ADS writes; one PLC stop/start for the recovery check):
- The bridge listens only on 127.0.0.1:3000 (`netstat`).
- Latency: from sending a command to seeing the state change in the pushed status, report the median and max over 20 tries. The target is ≤ 0.5 s.
- Every message type works for tank 1 and leaves tanks 2–4 unchanged. A malformed message is rejected by the bridge without an ADS write.
- PLC restart: the client sees `plcOffline` and then `connected`, and updates resume without restarting the bridge. Report the recovery time.

Done: `Phase 4: Node.js ADS/WebSocket bridge`, tag `phase-4`.

## Phase 5: Overview page

Goal: `http://localhost:3000/` shows and controls all 4 tanks (SPEC §8.2 overview).

1. `ui/public/index.html`, `style.css`, `app.js` (a shared WebSocket client module) and `overview.js`.
2. Tank cards: a level bar with setpoint/HH/LL markers, state, valve indicators and alarm badge; setpoint + Apply, drain target + Drain, Resume, Auto, Stop and Reset; a detail link. Global Stop-all and Reset-all. The connection indicator shows Connected / PLC offline / bridge offline, and the controls are disabled while disconnected.

**Verify** (needs: ADS writes through the UI):
- Scripted: `ws-smoke.js` changes appear on the page. The presenter watches the browser while the checks run.
- The presenter clicks through each control on one card. Claude confirms each effect in the PLC values over ADS and reports them.
- Stopping the bridge shows "bridge offline" and disables the controls. Restarting it recovers the page without a reload.

Done: `Phase 5: overview page`, tag `phase-5`.

## Phase 6: Detail page and full acceptance

Goal: `tank.html?id=N` with every parameter, manual control and simulation control, then the full acceptance run.

1. `ui/public/tank.html` and `tank.js`: everything from the card (larger), Manual inlet/outlet toggles (enabled only in `Manual`), the operating parameter and simulation rate forms (one Apply sends the whole config), the fault toggles, the active alarm list and the last reject reason.
2. `ui/README.md`: how to install and run the bridge.

**Verify**: run all of SPEC §9, criteria 1–10, through the UI where it applies, and record the measured values in `docs/ACCEPTANCE.md`. Criterion 10 is a short design review written into that file (what changing `nTankCount` to 5 touches; what a new `I_TankIo` class touches).

Done: `Phase 6: detail page and acceptance`, tag `phase-6`.

## Ideas for later (not in scope)
- Alarm history with timestamps (TwinCAT EventLogger).
- Persistent parameters (`PERSISTENT` variables) if they are ever wanted.
- A real-I/O `I_TankIo` implementation.
