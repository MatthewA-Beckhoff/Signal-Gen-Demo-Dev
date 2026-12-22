# Traffic Light Controller — Implementation Plan

**Implements:** `docs/SPEC.md`. Read it first: the spec says *what*, this plan says *how* and *in which order*.
**Executed by:** Claude Code, one phase per prompt (`Execute Phase N.`), stopping at every checkpoint.
**Status:** v0.1, 2026-11-30.

Every phase ends in something **verified on the running PLC with measured numbers**, then the checkpoint (build clean, save, commit, tag, stop). Never start the next phase without being asked.

| Phase | Delivers | Proven on the running PLC by | Spec | Tag |
|---|---|---|---|---|
| 0 | Environment, project `CLAUDE.md`, scripts | tools connected, solution open | 11 | `plan` |
| 1 | PLC scaffold, lamp outputs, simulated clock, startup → NS rest, trace recorder | startup 10 s flash / 6 s all-red / NS green measured; 1 Hz blink | 3, 5.2, 6.1, 6.2 | `phase-1` |
| 2 | Conflict monitor, fault injection, FAULT and Reset | 3 of 4 injections trip the right check; reset refused/accepted; startup at 5× | 7 | `phase-2` |
| 3 | Calls, side-street service, barrier transitions | ST1, ST2; short-yellow injection | 4.1–4.6 | `phase-3` |
| 4 | Left turns (steps 1 and 3), FYA rule, left call clearing | ST3–ST6, ST9 (vehicles), ST10, ST11; no yellow trap in the trace | 4.2–4.6 | `phase-4` |
| 5 | Pedestrians and countdown | ST7, ST8, ST9 with pedestrians | 4.6, 4.7 | `phase-5` |
| 6 | Manual flash, live timing edits, persistence, live speed factor | ST12, ST17, edits rejected out of range, reset cold keeps timing | 5, 6.3, 6.4, 10 | `phase-6` |
| 7 | Traffic simulator, event log, statistics | arrival rates, log order and wrap, statistics against the trace | 8, 10 | `phase-7` |
| 8 | Built-in self-test | all 17 scenarios pass at 10× | 12.2 | `phase-8` |
| 9 | HMI project, page generator, Intersection page | HMI audit, write paths, LiveView | 9 | `phase-9` |
| 10 | Timing, Simulator, Faults, Log & statistics, Self-test pages | HMI audit, one write path per input type, self-test from HMI | 9 | `phase-10` |

Phase 1 is sized for the lab's 35-minute build slot. The monitor comes second on purpose: from Phase 3 on, every scenario runs with the monitor watching, so a sequencing bug trips it instead of passing unnoticed.

---

## Architecture (applies to all phases)

### Folders and POUs

| Folder | POUs (phase that creates it) |
|---|---|
| `DUTs` | all types (from 1) |
| `GVLs` | `GVL_Param` (1), `GVL_Traffic` (1), `GVL_Test` (1) |
| `Interfaces` | `I_MonitorCheck` (2), `I_CallSource` (3), `I_EventSink` (7) |
| `Core` | `FB_SimClock` (1), `FB_TrafficController` (1, grows in 3–6), `FB_CallManager` (3), `FB_TimingManager` (6) |
| `Signals` | `FB_LampDriver`, `F_ThroughLamps`, `F_LeftLamps`, `F_PedLamps` (1) |
| `Monitor` | `FB_ConflictMonitor`, `FB_CheckConflict`, `FB_CheckIndication`, `FB_CheckClearance`, `FB_CheckWatchdog`, `FB_FaultInjector` (2) |
| `Inputs` | `FB_ManualCalls` (3), `FB_Random`, `FB_TrafficSimulator` (7) |
| `Diagnostics` | `FB_EventLog`, `FB_Statistics` (7) |
| `Test` | `FB_TraceRecorder` (1), `FB_SelfTest`, `FB_SelfTestObserver` (8) |
| `POUs` | `MAIN` |

Interfaces are used only where there is real variation, following the Signal Generator pattern:
- **`I_MonitorCheck`:** 4 checks, the monitor iterates them. Adding a check changes no other check.
- **`I_CallSource`:** manual buttons, simulator and self-test all place calls the same way.
- **`I_EventSink`:** every producer logs through one reference, checked `<> 0`.

### Data flow, once per 10 ms cycle (`MAIN`)

```
FB_SimClock ──► call sources (I_CallSource: manual, simulator, self-test) ──► FB_CallManager
           ──► FB_TrafficController ──► indication per group, ped countdown, heartbeat
           ──► FB_LampDriver ──► lamp BOOLs (1 Hz real-time blink)
           ──► FB_FaultInjector ──► FB_ConflictMonitor ──► GVL_Traffic.aHead / aPed (final outputs)
           ──► FB_TraceRecorder, FB_EventLog, FB_Statistics
```

- **Monitor independence (SPEC 7.1).**
  - The monitor reads only the lamp structs after injection, the simulated clock, the heartbeat value and its own permissive table.
  - It never references `FB_TrafficController` or its stage data.
  - Its flash override has its own blink generator.
  - The only link back is a one-way `bTripped` flag that the controller obeys.
- **Freeze injection.** `MAIN` skips the controller call while `stInject.bFreeze` is set. The controller has no code for it.

### Stage model

Stages are **data**, not code: `GVL_Param.aSTAGE_GREEN : ARRAY[E_Stage] OF ARRAY[1..8] OF BOOL` lists the protected or through greens of each stage (SPEC 4.2). The other displays follow from rules, applied in one method each:
- **FYA:** a left shows FYA when its opposing through is green and the left itself isn't protected. The SPEC 4.5 exception applies.
- **WALK allowed:** when the parallel through is green and the crossing protected left isn't.
- **Red:** everything else.

`FB_TrafficController.M_SelectStage` is the **only** `CASE` that turns calls into a stage (SPEC 11). The monitor's permissive table is written separately in `FB_CheckConflict` and never derived from `aSTAGE_GREEN`.

### Timer rule

Every interval latches its duration from `GVL_Traffic.stTiming` when it starts and accumulates simulated time from `FB_SimClock`. It ends on the first cycle where elapsed ≥ duration, so the error is at most one cycle (10 ms real). Editing a value therefore never changes a running interval (SPEC 5.1).

### Key types (stable from Phase 1)

| Type | Content |
|---|---|
| `E_Indication` | `Off, Red, Yellow, Green, FlashYellow, FlashRed`. The head type decides the lamp: `FlashYellow` on a left head is the FYA section, on a through head the flashing yellow ball. |
| `E_PedIndication` | `Off, DontWalk, Walk, FlashDontWalk` |
| `E_ControllerMode` | `Startup, Normal, FlashEntry, Flash, FlashExit, Fault` |
| `E_Stage` | `None, NsRest, Nb, Sb, NsLefts, EwLefts, Eb, Wb, Ew` |
| `ST_HeadLamps` | `bRed, bYellow, bFlashYellowArrow` (left heads only), `bGreen`. On a left head these are the arrows. |
| `ST_PedLamps` | `bDontWalk, bWalk, nCountdown` |
| `ST_TimingParams` | `fMainMinGreen, fSideGreen, fLeftGreen, fYellow, fRedClear, fWalk, fFlashDontWalk` (LREAL s, this order = index 1…7) |

Group indexes: vehicle arrays are `[1..8]` by NEMA phase number. Pedestrian arrays are `[1..4]` = P2, P4, P6, P8 (`GVL_Param.nP2 … nP8`). The two heads of a crosswalk show the same struct.

### PLC interface (`GVL_Traffic`; the HMI and ADS checks use these names)

Everything written from outside is BOOL or numeric, because ads-mcp can't write enums. Pulses are reset by the PLC.

| Symbol | Kind | Phase |
|---|---|---|
| `aHead : ARRAY[1..8] OF ST_HeadLamps`, `aPed : ARRAY[1..4] OF ST_PedLamps` | out | 1 |
| `stStatus` | out: `eMode, eStage, fSimTime, fSpeedFactor, nHeartbeat`, then `aVehCall[1..8], aPedCall[1..4]` (3/5), `aRemaining[1..8], aPedRemaining[1..4]` (3/5) | 1+ |
| `stCmd.fSpeedFactor` | in, 1–10 | 1 |
| `stCmd.bReset`, `stCmd.stInject` (`bConflict, bDouble, bFreeze` toggles, `bShortYellow` pulse), `stMonitor` (out) | in/out | 2 |
| `aVehButton : ARRAY[1..8] OF BOOL` | in, pulse (index = phase; 2 and 6 ignored) | 3 |
| `aPedButton : ARRAY[1..8] OF BOOL` | in, pulse (1–2 = P2, 3–4 = P4, 5–6 = P6, 7–8 = P8) | 5 |
| `stCmd.bFlash` (switch), `stCmd.bRestoreDefaults`, `stTimingEdit`, `stTimingStatus` | in/out | 6 |
| `VAR_GLOBAL PERSISTENT stTiming : ST_TimingParams` | in use, defaults from `GVL_Param` | 1 (edited from 6) |
| `stCmd.bSimulator`, `stCmd.aSimRate[1..3]`, `stCmd.bResetStats`, `aLogView[1..200]`, `nLogCount`, `stStats` | in/out | 7 |
| `stCmd.bRunSelfTest`, `stCmd.bAbortSelfTest`, `stSelfTest` | in/out | 8 |

### Verification toolkit (built in Phase 1, used by every phase)

- **`FB_TraceRecorder`** (`Test`): on every change of the final outputs, stores `{fSimTime, fRealTime, nLamps : LWORD}`.
  - `nLamps` packs 8 heads × 4 lamps and 4 peds × 2 lamps.
  - Ring of 2000 entries in `GVL_Test.aTrace`, with `nTraceCount` and a `bTraceClear` pulse.
  - It records from the first PLC cycle, so the startup sequence is captured without any write.
  - It's a test aid, not a spec feature.
- **`scripts/Measure-Trace.ps1`:** takes the trace (read with ads-mcp `read_value`, saved to a file), decodes it into per-group indications, collapses blinking into one FLASH interval, and prints an interval table (group, indication, start, duration). It also runs assertions:
  - no conflict
  - no FYA without opposing green
  - every green is followed by a yellow

  Every phase reports its numbers from this table.
- **Tolerance:** at 1×, ±10 ms (one cycle). At 10×, ±0.1 s simulated.

### Activation procedure (every phase that changes PLC code)

1. `Exit-TcPlcOnline` if the IDE is logged in.
2. Check `<CycleTime>` in `TrafficPlc/PlcTask.TcTTO` is `10000` (µs). A stale value fails activation while `plc_build` still succeeds. If the MCP route can't fix it, the hand edit is approved.
3. sysman `activate` with `restart_in_run: true` (**approval**). Then `plc_online start` if the PLC isn't running.
4. Open a **new** ads-mcp session, because the old one caches symbols.
5. Check the task: no cycle-time exceedances, execution time well under 10 ms (report the value).

### Checkpoint procedure (end of every phase)

1. `plc_build`: 0 errors, 0 warnings in project code.
2. `Import-Module ./scripts/TcAutomation.psm1; Save-TcSolution`.
3. `git add -A`, `git commit -m "Phase N: <summary>"`, `git tag phase-N`.
4. Short summary: what was built, what was measured (table), anything open or noted for later. Then stop.

**If something fails twice the same way:** stop and explain. Roll back to the previous `phase-N` tag only with your OK, after closing the solution in TcXaeShell.

---

## Phase 0 — Environment (before Phase 1)

**Prompt:** `Execute Phase 0.` Steps marked *(you)* are done by a person.

1. *(you)* Review `docs/SPEC.md` and this plan.
2. Copy `TcAutomation.psm1` and `Update-HmiMcpConfig.ps1` from the Signal Generator's `scripts/` into `./scripts/`, plus `Test-HmiPages.ps1` as the starting point for Phase 9's audit. Check that `Get-TcDte` finds this solution: its default path is the script folder's parent.
3. Write this project's `CLAUDE.md`. It adapts the Signal Generator's:
   - environment: 10 ms task, `Lab4_SpecToBuild.sln`
   - tool order and the tool table, without HMI rows until Phase 9
   - PLC conventions (SPEC 11) and definition of done
   - boundaries: activation, PLC start/stop/reset and ADS writes need approval; never `ClearHMI`, `GenerateServerExtension`, `RunPythonCode`, route changes or target restarts
   - pointers to this plan and the spec

   The parent `CLAUDE.md` still loads; the project file says which of its Signal-Generator-specific rules don't apply.
4. *(you)* TcXaeShell has `Lab4_SpecToBuild.sln` open. Activating this project **replaces whatever configuration runs on the local target** (e.g. the Signal Generator). Before the first activation, delete `C:\ProgramData\Beckhoff\TwinCAT\3.1\Boot\Plc\Port_851*` so no earlier persistent data is loaded.
5. The task runs on the isolated real-time **core 2** (affinity mask `4`), the same as the Signal Generator.
6. `/mcp` shows sysman-mcp, ads-mcp and infosys-search connected. hmi-designer and hmi-server aren't needed until Phase 9.
7. Commit `docs/` and `scripts/`, `CLAUDE.md`, then tag `plan`.

**Done when:** sysman `list_projects` shows `Lab4_SpecToBuild`, the scripts load, and the commit and tag exist.

---

## Phase 1 — Scaffold, outputs, clock, startup

**Prompt:** `Read docs/PLAN.md and execute Phase 1.`

### 1.1 Project and task
- sysman `create_plc_project` **`TrafficPlc`**.
- Set `PlcProjectDef.BootProjectAutostart` = `true` with `write_treeitem` on the PLC node.
- Real-time settings with sysman `write_treeitem` (times in 100 ns), in this order:
  1. Real-Time item (`TIRS`): `ItemSettings.affinity` = `4` (core 2).
  2. Read `RTimeSetDef.CPUs` and write it back as an `info` block with `BaseTime` = `10000` (1 ms).
  3. `PlcTask` (`TIRT`): `info` = `{"ItemSettings": {"affinity": 4, "cycletime": 100000}}` (10 ms). Do this after step 1, because changing the core resets the task affinity.
- Verify with `read_treeitem`, `Save-TcSolution`, and `<CycleTime>10000</CycleTime>` in `PlcTask.TcTTO`.
- Create the folders from the architecture table.

### 1.2 Types and GVLs
- All types in the *Key types* table, plus `ST_TrafficCommands` (Phase 1 fields only), `ST_TrafficStatus`, `ST_TraceEntry`. Add the remaining fields in their phases.
- `GVL_Param` (`qualified_only`, `CONSTANT`):
  - timing defaults, min and max as `ST_TimingParams` constants (SPEC 5.1)
  - `fSTARTUP_FLASH` 10, `fSTARTUP_ALL_RED` 6
  - `fBLINK_PERIOD` 1.0 (real s), `fSPEED_MIN` 1, `fSPEED_MAX` 10
  - group indexes, `aSTAGE_GREEN`, `nTRACE_SIZE` 2000
- `GVL_Traffic` (`qualified_only`): the Phase 1 rows of the interface table, plus `PERSISTENT stTiming` initialised to the defaults.
- `GVL_Test`: the trace buffer.

### 1.3 Building blocks
- **`FB_SimClock`:**
  - real dt from `_TaskInfo[GETCURTASKINDEXEX()].CycleTime`
  - clamps `stCmd.fSpeedFactor` to 1–10
  - outputs `fRealDt`, `fSimDt`, `fSimTime`, `fRealTime`
- **`F_ThroughLamps`, `F_LeftLamps`, `F_PedLamps`:** turn an indication plus a blink state into a lamp struct.
- **`FB_LampDriver`:** 1 Hz blink at 50% duty in **real** time. Turns `aIndication[1..8]`, `aPedIndication[1..4]` and the countdown into `aHead` / `aPed`.
- **`FB_TrafficController` skeleton:**
  - `Startup` mode: flash pattern (SPEC 6.1) for 10 s simulated, then all-red (all heads red, peds DON'T WALK) for 6 s, then `Normal` with `eStage = NsRest`.
  - Displays come from `aSTAGE_GREEN` plus the FYA rule.
  - `nHeartbeat` increments every call. Mode, stage and remaining time go to `stStatus`.
- **`FB_TraceRecorder`** and `MAIN` in the order of the data-flow diagram. The injector and monitor are added in Phase 2.
- **`scripts/Measure-Trace.ps1`.**

### 1.4 Verify (activation and ADS reads; approval for activation)
1. Read the trace from the first cycle and report:
   - flash 10.00 s, with the correct flash pattern and peds dark
   - all-red 6.00 s
   - then Φ2/Φ6 green, Φ1/Φ5 FYA blinking 0.50 s on / 0.50 s off, E–W red and red arrows, peds steady DON'T WALK
2. Report task execution time and exceed counter. Check that `nHeartbeat` advances.

**Done when:** build clean, all values above measured within ±10 ms, checkpoint done.

---

## Phase 2 — Conflict monitor and fault injection

**Prompt:** `Execute Phase 2.`

1. **`I_MonitorCheck`.** Create the members with `Add-TcPlcMember`, then write them with `plc_write_code`:
   - `Check(stIn) : BOOL`, where `stIn : ST_MonitorInputs` holds lamps, heartbeat, simulated time, simulated dt and real dt; TRUE means OK
   - `Reset()`
   - `Name : STRING(20)` (GET)
   - `Detail : STRING(80)` (GET)
2. **The four checks** (SPEC 7.2):
   - `FB_CheckConflict`: its own 16×16 permissive matrix over 8 through/protected signals, 4 FYA signals and 4 ped signals.
   - `FB_CheckIndication`: multiple lamps; dark for more than 0.75 s real time; dark peds allowed only while the vehicle heads show the flash pattern.
   - `FB_CheckClearance`: green or FYA going straight to red; yellow shorter than 3.0 s simulated, minus one cycle.
   - `FB_CheckWatchdog`: heartbeat unchanged for 100 ms real time; stall, meaning a non-rest, non-flash display unchanged for 180 s simulated.
3. **`FB_ConflictMonitor`:**
   - Runs all checks every cycle until a trip.
   - On a trip, it latches the first failure (check, detail, simulated time) and overrides the outputs with the flash pattern from its **own** blink generator.
   - Writes `stMonitor`: `aCheckOk[1..4]`, `bTripped`, `sCheck`, `sDetail`, `fTripTime`, `bResetRefused`.
   - `stCmd.bReset` is accepted only if all checks pass on the **pre-override** outputs. Then it clears the latch and pulses `bResetAccepted`.
4. **`FB_FaultInjector`** (SPEC 7.4):
   - conflict: Φ4 green while Φ2 or Φ6 is green
   - double: Φ2 red lamp added
   - short yellow (one-shot): the next yellow on any head is forced red after 1.0 s simulated
   - freeze: `MAIN` skips the controller
5. **Controller.** On `bTripped` it goes to `Fault`: its own outputs show the flash pattern, so the reset check sees a valid pattern. Calls are kept. On `bResetAccepted` it goes to `Startup`.
6. **Verify** (activation and ADS writes; approval):
   - **No false trips:** 60 s at rest, no trip.
   - **Conflict:** trips within 1 cycle, check *Conflict*, detail names Φ4 against Φ2/Φ6. Reset refused while the toggle is on. Then toggle off, set the speed factor to 5 and reset: the startup measures flash 2.00 s and all-red 1.20 s.
   - **Double:** trips the *Indication* check.
   - **Freeze:** trips *Watchdog* at 100 ms ±10 ms, and the outputs keep flashing while the controller is frozen.
   - **Deferred:** short yellow is verified in Phase 3, because there's no yellow yet. The stall check is verified in Phase 8 with a synthetic input, because no injection causes it (SPEC ST16 covers the hang).

**Done when:** build clean, the three injections and the reset behaviour are measured, no false trip.

---

## Phase 3 — Calls and side-street service

**Prompt:** `Execute Phase 3.`

1. **`I_CallSource`:**
   - `Poll(aVehReq, aPedReq)`: ORs the source's new requests into the arrays (`VAR_IN_OUT`)
   - `Enabled : BOOL` (GET/SET)
2. **`FB_ManualCalls`:** rising edge on `aVehButton[n]`; resets the button.
3. **`FB_CallManager`:**
   - latches calls and records the simulated time each call was placed
   - `M_Serve(n)` and `M_Clear(n, reason)`
   - publishes `stStatus.aVehCall`
   - rules from SPEC 4.6 for through calls: served when green starts; ignored while already green; latched during own yellow/red clearance
   - left calls are latched but not served until Phase 4
4. **Controller:**
   - NsRest with the main minimum green, which restarts on every return
   - the leave-rest condition from SPEC 4.3, without the ped clause until Phase 5
   - step 2 `Ew` with dual entry and side green 15 s
   - transitions T1 and T7 with yellow and red clearance
   - steps 1 and 3 are skipped for now
   - `aRemaining` per group
5. **Verify** (activation and ADS writes; approval):
   - **ST1:** 45 s with no calls, no trip.
   - **ST2:** Φ4 call placed 5 s into rest. Measure: leaves rest at 20.00 s, Φ2/Φ6 yellow 4.00, red clearance 2.00, Φ4 **and** Φ8 green 15.00, yellow 4.00, red clearance 2.00, NsRest, then the next service again after 20.00.
   - **Call timing:**
     - A Φ8 call during E–W green causes no extra service.
     - A Φ4 call during E–W yellow is latched and served after the next minimum green.
   - **Short yellow:** the next yellow lasts 1.0 s, *Clearance* trips, reset works.
   - **At 10×:** the same sequence with every interval ÷10 (±0.1 s simulated).

**Done when:** build clean, ST1/ST2 numbers within tolerance, the trace assertions pass.

---

## Phase 4 — Left turns

**Prompt:** `Execute Phase 4.`

1. **`M_SelectStage`** for steps 1 and 3 (SPEC 4.3): stages `EwLefts/Eb/Wb` and `NsLefts/Nb/Sb`. It's the only `CASE` over calls-to-stage.
2. **Transitions T2–T6:**
   - a through that continues stays green, with no interruption
   - a protected arrow ends ←Y → ←R → FYA when its opposing through turns green
   - FYA continues through the opposing clearance when it's heading for its own arrow
   - the FYA rule goes yellow only together with the opposing through
3. **Single-left stages:**
   - the accompanying through runs only with the arrow when step 2 is skipped
   - it continues into step 2 when step 2 runs
   - from NsRest with only step-3 calls, go straight to step 3 (T2/T3)
4. **Call clearing** (SPEC 4.6):
   - E–W left calls placed during that left's FYA are cleared when that FYA ends, with reason `FyaEnded`
   - N–S left calls are never cleared this way
5. **Verify** (activation and ADS writes; approval): each scenario measured from the trace.
   - **ST3:** Φ7 only. Φ7 ←G 8.00 with Φ4, Φ3 FYA, Φ8 red throughout.
   - **ST4:** Φ3+Φ7+Φ4. EwLefts 8.00, T5, Ew 15.00 with FYAs.
   - **ST5:** Φ1 only from rest. T2 and T3. Φ6 green without a gap, Φ5 FYA throughout.
   - **ST6:** Φ1+Φ5 from rest.
   - **ST9:** Φ1, Φ3, Φ4, Φ5, Φ7, Φ8 together. Order step 1 → 2 → 3 → rest.
   - **ST10:** a Φ7 call placed during Φ7 FYA is cleared at FYA end, with no Φ7 arrow next cycle.
   - **ST11:** a Φ5 call at rest plus Φ4. Φ5 is served in step 3.
   - **Yellow trap:** the trace assertion finds no FYA without opposing green, and no FYA→yellow while the opposing through stays green.

**Done when:** build clean, all scenarios pass with measured arrow 8.00 / yellow 4.00 / red clearance 2.00, no trip.

---

## Phase 5 — Pedestrians

**Prompt:** `Execute Phase 5.`

1. **Ped requests:** `FB_ManualCalls` maps 8 buttons to 4 calls. `FB_CallManager` adds the ped rules: served at WALK start; ignored during own WALK; latched during own flashing DON'T WALK.
2. **Controller (SPEC 4.7):**
   - P2/P6 WALK starts immediately while their through is green and not ending. That includes minimum green, P2 in `Nb` and P6 in `Sb`.
   - The leave-rest condition waits for the N–S ped interval.
   - P4/P8 WALK starts at the start of its through's green, and a P4/P8 call alone runs step 2.
   - Side green is stretched until WALK + flashing DON'T WALK finish.
   - Flashing DON'T WALK ends before the parallel yellow.
   - Countdown = remaining flashing DON'T WALK, simulated seconds rounded up.
3. **Verify** (activation and ADS writes; approval):
   - **ST7:** P2 at rest. WALK within one cycle, WALK 7.00, flashing DON'T WALK 15.00 with countdown 15 → 1. A Φ4 call during WALK is served only after flashing DON'T WALK ends.
   - **ST8:** P4 only. Step 2 runs, WALK at Φ4 green start, E–W green 22.00.
   - **ST9 with all 10 calls:** order and walks correct.
   - **Walk permissions:** P6 walks during `Sb`; P2 doesn't.
   - **Button timing:** a press during own WALK is ignored; a press during flashing DON'T WALK is served next cycle.

**Done when:** build clean, numbers within tolerance, trace assertions pass (WALK never with a crossing protected arrow).

---

## Phase 6 — Manual flash, live timing, persistence

**Prompt:** `Execute Phase 6.`

1. **Controller modes (SPEC 6.3, 6.4, 7.3):**
   - `FlashEntry`: no new step or WALK; ped intervals finish; then yellow, red clearance and flash.
   - `Flash`.
   - `FlashExit`: all-red 6 s → NsRest.
   - Switch OFF during `FlashEntry` skips flash.
   - Reset with the switch ON goes straight to manual flash and skips startup (SPEC 7.3).
   - Calls are kept and accepted throughout; P2/P6 walk at NsRest start.
2. **`FB_TimingManager`:**
   - Detects a change in `stTimingEdit` (`MEMCMP` against the last copy) and checks each changed field against the limits.
   - Accepted: copy to `stTiming` and set `stTimingStatus.aPending[i]` until an interval of that type starts. Then call `WritePersistentData` (look up its use in infosys-search first).
   - Rejected: restore the field from `stTiming` and set `bLastRejected` / `sLastResult`.
   - `bRestoreDefaults` reloads `GVL_Param` defaults.
3. **Speed factor:** a live change keeps elapsed simulated time (check it mid-interval).
4. **Verify** (activation, ADS writes and one PLC reset cold; approval for each):
   - **ST12:** flash ON during a P2 WALK. WALK and flashing DON'T WALK complete, then yellow 4.00, red clearance 2.00, flash pattern; calls placed during flash; flash OFF; all-red 6.00; NsRest; held calls served.
   - **Switch OFF during entry:** no flash.
   - **ST17:** yellow 4 → 5 during a yellow. Measured 4.00, then 5.00. Restore.
   - **Rejected edit:** yellow 2.0 is rejected and the value stays 4.
   - **Live speed change:** 1× → 5× mid-interval; the total simulated duration is still exact.
   - **Persistence:** set side green to 20, then **PLC reset cold**. Side green is still 20, speed factor is 1×, calls are cleared, startup ran. Also confirm the `Port_851` boot data file was updated after the edit (ads-mcp `list_files`). Restore defaults.

**Done when:** build clean, all of the above measured.

---

## Phase 7 — Simulator, event log, statistics

**Prompt:** `Execute Phase 7.`

1. **`FB_Random`:** xorshift32, `NextUniform()`. Seed 0 is replaced by 1.
2. **`FB_TrafficSimulator`** (implements `I_CallSource`):
   - per input, next arrival = now − ln(1 − U) / (rate / 60) in simulated time
   - 3 group rates, range 0–6, defaults 2 / 1 / 1
   - `bSimulator` is not persistent
   - an arrival counter per input as a test aid
3. **`I_EventSink`** (`Log(nCategory, sText)`) and **`FB_EventLog`:**
   - 200-entry ring plus `aLogView` (newest first)
   - wall-clock timestamp (look up the local-time FB in infosys-search) and simulated time
   - wire every producer listed in SPEC 10 through an `I_EventSink` reference checked `<> 0`
4. **`FB_Statistics`:** per call, services, average and maximum wait, and the FYA-cleared count; cycle count; time since reset; `bResetStats`.
5. **Verify** (activation and ADS writes; approval):
   - **Simulator:** at 10×, rate 6/min on E–W through only, 30 simulated minutes. Arrivals per input fall within 180 ± 40, and no arrivals on inputs set to 0.
   - **Log:** entries match the trace (stage changes at the same simulated times). Generate more than 200 events: 200 entries, newest first.
   - **Statistics:** three calls placed at known times. Services and waits equal the trace values ±0.01 s. Reset statistics works.

**Done when:** build clean, numbers reported.

---

## Phase 8 — Built-in self-test

**Prompt:** `Execute Phase 8.`

1. **`FB_SelfTest`** (implements `I_CallSource`):
   - Only starts in `Normal`.
   - While running, the manual and simulator sources are disabled and the flash switch is ignored; the test drives flash, injection, reset and timing edits itself.
   - At the end, it restores the simulator state.
   - `bAbortSelfTest` clears its calls and lets the controller return to NsRest.
2. **`FB_SelfTestObserver`:** decodes the final lamps per group and measures intervals in the PLC, the same logic as `Measure-Trace.ps1`.
3. **Scenarios ST1–ST17** with the pass criteria from SPEC 12.2.
   - Results go to `stSelfTest`: `aResults[1..17]` of `{sName, bPassed, fExpected, fMeasured, sDetail}`, plus `nPassed`, `nFailed`, `bRunning`, `bDone`, `bAllPassed`, `nCurrent`.
   - ST16 also feeds a second `FB_CheckWatchdog` instance a synthetic, unchanging non-rest display to prove the stall check trips at 180 s simulated.
4. **Verify** (activation and ADS writes; approval):
   - At 10×: `bRunSelfTest`. All 17 pass. Report the result table and the run time.
   - Cross-check two scenarios against `Measure-Trace.ps1`.
   - Abort mid-run: back to NsRest, calls cleared, simulator state restored.

**Done when:** build clean, 17/17 pass, abort works.

---

## Phase 9 — HMI foundation and Intersection page

**Prompt:** `Execute Phase 9.`

**Prerequisites (you):**
- Add a TwinCAT HMI project **`TrafficHMI`** to the solution, the same version as the Signal Generator's, with NuGet `Beckhoff.TwinCAT.HMI.McpServer`.
- Wait for the engineering server.
- Run `./scripts/Update-HmiMcpConfig.ps1` and restart Claude Code (`claude -c`). `/mcp` shows hmi-designer and hmi-server connected.

The bound pages are **generated**, not drawn: hmi-designer `CreateControls` can't set a binding mode (see the carried-over `CLAUDE.md`).

1. **Lamp rendering.** Look up in infosys-search how to bind a shape's fill colour to a BOOL. If there's no clean way, add `FB_HmiView` with a colour string per lamp in `GVL_Hmi`. Write the choice into the summary.
2. **`scripts/Build-TrafficHmiPages.ps1`,** modelled on the Signal Generator generator:
   - absolute layout for 1920×1080, explicit TwoWay bindings for inputs, `-CloseDocuments`
   - `Desktop.view` with navigation to 6 pages; the other 5 are placeholders until Phase 10
   - `Intersection.content`:
     - roads, lanes, crosswalks
     - 4 three-lamp and 4 four-lamp heads, 8 ped heads with countdown
     - 14 call buttons with pending lamps
     - mode, stage and remaining times
     - speed factor (1–10), simulator and flash switches
3. **`scripts/Test-TrafficHmiPages.ps1`:** adapted audit (bound symbols mapped, inputs TwoWay, controls inside their page).
4. **Symbols.** Map them with hmi-designer `ExecuteApiRequest` (`AddSymbol`; array indexes are zero-based in `MAPPING`). Record them in `setup/hmi-symbols.json`.
5. **Build.** Run the generator with `-CloseDocuments`, then the audit, then `Build-TcSolution`: 0 errors.
6. **Verify** (approval for HMI writes). hmi-designer `ReadWrite`, then an ads-mcp read for each:
   - EB call button → `stStatus.aVehCall[4]`
   - speed factor 5 → `stStatus.fSpeedFactor`
   - flash switch → `eMode = FlashEntry`

   Then ask the presenter to check LiveView: lamps change, blink, countdown.

**Done when:** audit passed, build clean, the three write paths verified, LiveView checked by a person.

---

## Phase 10 — Remaining HMI pages

**Prompt:** `Execute Phase 10.`

1. **Extend the generator:**

   | Page | Contents |
   |---|---|
   | **Timing** | value in use, edit field TwoWay to `stTimingEdit`, pending flag, limits, Restore defaults |
   | **Simulator** | switch and 3 rates |
   | **Faults** | 4 check lamps, 3 injection toggles and the short-yellow button, trip details, Reset with "refused" indicator |
   | **Log & statistics** | log grid newest first (look up the data grid binding in infosys-search), statistics table, Reset statistics |
   | **Self-test** | Run and Abort, result list with measured values |

2. Map the new symbols and add them to `setup/hmi-symbols.json`. Then generator, audit, build.
3. **Verify** (approval for HMI writes and activation if the PLC changed). One write path per input type through the HMI:
   - a valid timing edit is accepted; an out-of-range one is rejected
   - a simulator rate takes effect
   - the conflict toggle trips the monitor; Reset is refused, then accepted
   - Reset statistics works
   - Run self-test from the HMI: 17/17

   Then the presenter does a LiveView walkthrough of all 6 pages.

**Done when:** audit passed, build clean, all write paths verified, walkthrough done.

---

## Decisions settled during planning (2026-11-30)

1. Reset with the flash switch ON goes straight to manual flash and skips startup (SPEC 7.3, Phase 6).
2. The task runs on isolated core 2, affinity mask `4` (Phase 0 step 5, Phase 1.1).

## Noted for later (not in this plan)

Items out of scope in SPEC 2: preemption, manual/police control, max-wait, gap-out, all-walk, right-turn-on-red, coordination, audible signals, animated vehicles. Also a `docs/USER_GUIDE.md` and an HMI Help page like the Signal Generator's, if wanted.
