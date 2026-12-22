# Traffic Light Controller — Specification

**Status:** draft for review, 2026-11-30. Built from a 34-question interview; section 14 lists the details I filled in where no question answered them, so each one can be checked.

## 1. Purpose

A traffic signal controller for one four-way intersection, built as a **training demo** on the local simulated TwinCAT runtime. There is no real I/O: detectors and push buttons are HMI buttons or a built-in traffic simulator, and signal heads are drawn on the HMI.

Real-world certification (MUTCD, ADA, hardware conflict monitor) is not required. Some real-world safety mechanisms are modelled in software because they make the demo better (section 7).

## 2. Scope

**In scope:** semi-actuated 8-phase dual-ring control with protected-permissive leading left turns (flashing yellow arrow), concurrent pedestrian crossings with push buttons and countdown, live speed factor, live-editable timing, startup sequence, manual flash, independent software conflict monitor with fault injection, traffic simulator, event log, statistics, built-in self-test, TwinCAT HMI.

**Out of scope** (possible later additions): emergency vehicle and railroad preemption, transit priority, manual/police control, max-wait protection, gap-out/green extension, exclusive pedestrian phase (all-walk), right-turn-on-red control, coordination and time-of-day plans, audible pedestrian signals, real I/O and lamp-current monitoring, animated vehicles on the HMI.

## 3. Intersection

### 3.1 Geometry

- Four-way cross. Traffic drives on the right.
- Each approach (NB, SB, EB, WB) has one through/right lane and one left-turn lane.
- **North–South is the main street.** East–West is the side street.
- A crosswalk across each leg: North, South, East, West. A crosswalk is named after the leg it crosses (the East crosswalk crosses the east leg; pedestrians on it walk north–south).

### 3.2 Signal groups (NEMA numbering)

| Group | Movement | Head |
|---|---|---|
| Φ1 | SB left | 4-section: red arrow, yellow arrow, flashing yellow arrow, green arrow |
| Φ2 | NB through + right | 3-section: red, yellow, green |
| Φ3 | WB left | 4-section |
| Φ4 | EB through + right | 3-section |
| Φ5 | NB left | 4-section |
| Φ6 | SB through + right | 3-section |
| Φ7 | EB left | 4-section |
| Φ8 | WB through + right | 3-section |
| P2 | East crosswalk (walks with Φ2) | 2 ped heads (one each end) with countdown |
| P4 | South crosswalk (walks with Φ4) | 2 ped heads |
| P6 | West crosswalk (walks with Φ6) | 2 ped heads |
| P8 | North crosswalk (walks with Φ8) | 2 ped heads |

Rings and barrier: ring 1 = Φ1, Φ2 ‖ Φ3, Φ4; ring 2 = Φ5, Φ6 ‖ Φ7, Φ8. The barrier separates the N–S side {Φ1, Φ2, Φ5, Φ6, P2, P6} from the E–W side {Φ3, Φ4, Φ7, Φ8, P4, P8}.

Each crosswalk is assigned so that the protected left running alongside its through never crosses it (NB left turns west across the West crosswalk, so the East crosswalk walks with NB).

### 3.3 Signal outputs

Each head is driven at lamp level: one BOOL per lamp (red, yellow, green on a through head; red arrow, steady yellow arrow, flashing yellow arrow, green arrow on a left head, the flashing yellow arrow being its own section that blinks; DON'T WALK hand, WALK person). Ped heads also output a countdown value. The HMI renders the lamps. Lamp-level outputs are what allows the monitor to detect a head showing two colors (section 7.4).

Flashing indications blink at **1 Hz, 50% duty, in real time** (not scaled by the speed factor).

## 4. Normal operation

### 4.1 Control strategy

Semi-actuated. North–South throughs (Φ2 + Φ6) **rest in green** with recall. Everything else (E–W throughs, all four lefts, all four crosswalks) is served only on a call. Every green is a fixed time; there is no extension while vehicles keep arriving.

### 4.2 Stages

A stage is a set of signal groups that are green together. Displays per stage (`←G` green arrow, `FYA` flashing yellow arrow, `←R` red arrow, `(W)` WALK then flashing DON'T WALK if that crosswalk is being served, otherwise DON'T WALK):

| Stage | Φ2 NB-T | Φ6 SB-T | Φ5 NB-L | Φ1 SB-L | Φ4 EB-T | Φ8 WB-T | Φ7 EB-L | Φ3 WB-L | P2 E | P6 W | P4 S | P8 N |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **NS rest** (Φ2+Φ6) | G | G | FYA | FYA | R | R | ←R | ←R | (W) | (W) | DW | DW |
| **NB** (Φ2+Φ5) | G | R | ←G | FYA | R | R | ←R | ←R | (W) | DW | DW | DW |
| **SB** (Φ1+Φ6) | R | G | FYA | ←G | R | R | ←R | ←R | DW | (W) | DW | DW |
| **NS lefts** (Φ1+Φ5) | R | R | ←G | ←G | R | R | ←R | ←R | DW | DW | DW | DW |
| **EW lefts** (Φ3+Φ7) | R | R | ←R | ←R | R | R | ←G | ←G | DW | DW | DW | DW |
| **EB** (Φ4+Φ7) | R | R | ←R | ←R | G | R | ←G | FYA | DW | DW | (W) | DW |
| **WB** (Φ3+Φ8) | R | R | ←R | ←R | R | G | FYA | ←G | DW | DW | DW | (W) |
| **EW** (Φ4+Φ8) | R | R | ←R | ←R | G | G | FYA | FYA | DW | DW | (W) | (W) |

### 4.3 Service order

```
NS rest ─► Step 1: E–W lefts ─► Step 2: E–W throughs ─► Step 3: N–S lefts ─► NS rest
```

Each step is skipped when nothing in it is called.

| Step | Runs when | Stage chosen |
|---|---|---|
| 1. E–W lefts | Φ3 or Φ7 called | both called: **EW lefts**; only Φ7: **EB**; only Φ3: **WB** |
| 2. E–W throughs | Φ4, Φ8, P4 or P8 called | **EW** (both throughs always run together) |
| 3. N–S lefts | Φ1 or Φ5 called | both called: **NS lefts**; only Φ5: **NB**; only Φ1: **SB** |

- The controller **leaves NS rest** when all of these hold: the main minimum green has elapsed since NS rest began, no WALK or flashing DON'T WALK is running on P2 or P6, and at least one call for steps 1–3 is pending.
- If only step 3 has calls, the controller goes from NS rest straight to step 3 (section 4.5, transition T2).
- What a step runs is decided when the previous step's green ends. Calls arriving after that wait for the next pass.
- After step 3, or after step 2 if step 3 is skipped, the controller returns to NS rest and the main minimum green starts again.

### 4.4 Green times

| Stage | Green |
|---|---|
| NS rest | at least the main minimum green, then rests indefinitely |
| Step 1 / step 3 stages | left arrow green. In a single-left stage (EB, WB, NB, SB) the accompanying through gets green for the same time; if the next step keeps that through green, it continues without interruption. |
| Step 2 (EW) | side street green, counted from the start of step 2, **stretched** until any WALK + flashing DON'T WALK in progress on P4 or P8 has finished |

### 4.5 Transitions and clearance

General rule: a movement ending its green shows yellow, then red for the red-clearance time (the "all-red" parameter), before any conflicting movement gets green. Movements that don't conflict with the next stage stay green throughout.

**Flashing yellow arrow rule.** A left shows FYA only while its opposing through is green. When the opposing through goes yellow, the FYA goes to steady yellow arrow, then red arrow. Exception: if the left is about to get its own green arrow, the FYA continues through the opposing clearance and goes straight to green arrow. This rule makes a yellow trap impossible.

**Protected arrow ending.** Green arrow → yellow arrow → red arrow (red clearance), then FYA when its opposing through turns green, or red arrow if the opposing through stays red.

Key transitions:

| # | From → to | Sequence |
|---|---|---|
| T1 | NS rest → E–W (barrier) | Φ2, Φ6: G → Y → R. Φ1, Φ5: FYA → ←Y → ←R. Red clearance, then step 1 or 2. |
| T2 | NS rest → single N–S left (e.g. SB) | Φ2: G → Y → R. Φ6 **stays green**. Φ1: FYA continues through Φ2's clearance, then ←G. Φ5 keeps FYA throughout (its opposing Φ6 stays green). |
| T3 | Single N–S left → NS rest (e.g. SB) | Φ1: ←G → ←Y → ←R (Φ6 stays green), then Φ2 G and Φ1 FYA. Φ5 FYA continues. |
| T4 | NS rest → NS lefts | Φ2, Φ6: G → Y → R. Φ1, Φ5: FYA continues, then ←G. |
| T5 | NS lefts / EW lefts → throughs of the same street | Both arrows ←Y → ←R, red clearance, then both throughs G with both lefts FYA. |
| T6 | Single E–W left → EW (e.g. EB) | Φ7: ←G → ←Y → ←R (Φ4 stays green), then Φ8 G and Φ7 FYA. Φ3 FYA continues. |
| T7 | Any E–W stage → N–S (barrier) | Everything green or FYA goes to yellow / yellow arrow, red clearance, then step 3 or NS rest. |

### 4.6 Calls

Inputs that create calls (10 calls, 14 buttons):

| Call | Source |
|---|---|
| Φ4, Φ8 | EB and WB through/right detectors |
| Φ1, Φ3, Φ5, Φ7 | left-turn lane detectors |
| P2, P4, P6, P8 | push buttons, two per crosswalk (one at each end), either one places the call |

- Φ2 and Φ6 have no detectors (recall).
- A call is **latched** once placed and stays until served. A vehicle call is served when its green (or green arrow) starts. A ped call is served when its WALK starts.
- A call placed while its movement already has green is served immediately and not latched. A call placed during its own yellow or red clearance is latched for the next service.
- **E–W left calls placed during that left's FYA are cleared when that FYA ends** (the driver is assumed to have turned permissively). The clearing is logged and counted separately in the statistics.
- **N–S left calls are never cleared this way.** N–S left FYAs are part of the main-street rest, and a call placed during the rest must survive an E–W service to get its arrow in step 3.
- A ped call during its own WALK is ignored (already being served). During its own flashing DON'T WALK it is latched for the next service.

### 4.7 Pedestrians

- Crossings are concurrent with the parallel through (table in 4.2). Turning vehicles, including left turns on FYA, yield to pedestrians; the controller doesn't hold the FYA during a walk.
- **P2 and P6 (crossing the side street):** WALK starts **immediately** when the button is pressed while the parallel N–S through is green and not ending, including during NS rest and minimum green. The green is then held until WALK + flashing DON'T WALK finish, and any side-street call waits. A press while the through is red is latched and served when it next turns green.
- **P4 and P8 (crossing the main street):** a ped call alone brings up step 2. WALK starts at the start of its through's green. A press after that green has started is latched for the next E–W service.
- WALK, then flashing DON'T WALK, then steady DON'T WALK, all complete **before** the parallel through's yellow starts.
- **Countdown:** both heads of the crosswalk show the remaining flashing DON'T WALK time in seconds (simulated time, rounded up) during flashing DON'T WALK, and nothing otherwise.

## 5. Timing

### 5.1 Timing parameters

Editable live from the HMI. A change takes effect at the **next** interval of that type, never mid-interval. Out-of-range entries are rejected and the old value is kept (logged). The values are persistent (section 9) with a **Restore defaults** button.

| Parameter | Default | Min | Max |
|---|---|---|---|
| Main (N–S) minimum green | 20 s | 5 s | 120 s |
| Side (E–W) through green | 15 s | 5 s | 60 s |
| Protected left arrow green | 8 s | 4 s | 30 s |
| Yellow (through and left arrow) | 4 s | 3 s | 6 s |
| Red clearance (all-red) | 2 s | 1 s | 6 s |
| WALK | 7 s | 4 s | 30 s |
| Flashing DON'T WALK | 15 s | 5 s | 40 s |

Fixed constants in `GVL_Param`, not editable from the HMI: startup flash 10 s, startup all-red 6 s.

### 5.2 Speed factor

- A single multiplier, **1× to 10×**, adjustable live from the HMI. Default 1× and not persistent.
- It defines the simulated clock: simulated time advances at real time × speed factor. A change takes effect immediately on running timers; elapsed simulated time is kept.
- Scaled: all controller timers (including startup), simulator arrival rates, ped countdown, remaining-time displays, statistics, and the monitor's yellow-duration check.
- Not scaled (real time): blink rate, monitor watchdog and no-indication debounce, HMI refresh.

## 6. Controller modes

```
PLC start ─► STARTUP ─► NORMAL ─┬─ flash ON ─► FLASH ENTRY ─► FLASH ─ flash OFF ─► all-red 6 s ─► NORMAL
                                │
  any mode ── monitor trip ───► FAULT (flash, latched) ── Reset ─► STARTUP
```

### 6.1 Flash pattern (startup, manual flash and fault all use it)

| Signal | Flash display |
|---|---|
| N–S through heads (Φ2, Φ6) | flashing yellow |
| E–W through heads (Φ4, Φ8) | flashing red |
| All left heads | flashing red arrow |
| Ped heads | dark |

### 6.2 Startup

PLC start → flash (10 s) → all-red (6 s: every vehicle head steady red, every ped head steady DON'T WALK) → NS rest, with the main minimum green starting. All durations follow the speed factor.

### 6.3 Manual flash

- **Entering (graceful):** when the HMI flash switch goes ON, no new step or WALK starts. Any WALK or flashing DON'T WALK in progress finishes normally. Then every green or FYA goes to yellow, then red clearance, then flash. Minimum greens may be cut short.
- **Leaving:** when the switch goes OFF: all-red 6 s → NS rest.
- If the switch goes OFF during the graceful entry, the entry completes its clearance and continues straight into the all-red 6 s → NS rest, skipping flash.

### 6.4 Calls during flash

Calls pending when flash starts (any kind of flash) stay latched. New presses during flash or startup are recorded too. All are served in the normal order once NS rest has had its minimum green, except P2/P6, which walk as soon as NS rest starts.

## 7. Conflict monitor and fault injection

### 7.1 Independence

The monitor is a separate function block that reads **only the final lamp outputs** (after fault injection), the simulated clock, and its own permissive table. It shares no code or state with the sequencer. When it trips, it overrides the outputs with the flash pattern itself, without relying on the sequencer, and latches.

### 7.2 Monitor checks

All four checks run every PLC cycle.

1. **Conflict.** A group is *active* when it shows green, yellow, green arrow, yellow arrow, FYA, WALK or flashing DON'T WALK. Two active groups trip the monitor unless the pair is permitted:
   - Groups on opposite sides of the barrier always conflict.
   - On the N–S side everything is permitted **except** Φ1 protected (←G/←Y) with Φ2 or with P2, and Φ5 protected with Φ6 or with P6.
   - On the E–W side everything is permitted **except** Φ3 protected with Φ4 or with P4, and Φ7 protected with Φ8 or with P8.
   - FYA is permitted with the opposing through and with crosswalks (drivers yield).
   - A left's steady yellow arrow counts as **permissive** while its opposing through shows its clearance yellow (the FYA clearance of T1), and as protected otherwise. A yellow arrow while the opposing through is still green is therefore a conflict: that is the yellow trap.
   - A yellow counts as active only if it follows a green or FYA. The flashing yellow of the flash pattern is not active.
   - Pedestrian–pedestrian pairs never conflict.
   - Blinking indications (FYA, flashing DON'T WALK) are recognised from the lamps. Every hold ends on evidence, so it never outlasts a clearance at any speed factor:
     - the FYA hold ends as soon as the head lights another lamp;
     - a lit DON'T WALK counts as steady as soon as its parallel through has left green.
2. **Multiple or no indication.** A vehicle head with more than one lamp lit, or a ped head with WALK and DON'T WALK lit together. A head with no lamp lit for more than 0.75 s real time (longer than a blink's off half). Dark ped heads are allowed only while every vehicle head shows the flash pattern.
3. **Short clearance.** Any vehicle group going from green, green arrow or FYA directly to red without yellow. A yellow shorter than 3.0 s simulated time (the lowest allowed yellow setting), with a tolerance of one PLC cycle.
4. **Watchdog.**
   - **Hang:** the sequencer's heartbeat counter hasn't changed for 100 ms real time.
   - **Stall:** a display other than N–S throughs green or the flash pattern hasn't changed for 180 s simulated time. That's longer than any legitimate non-rest interval.

### 7.3 Fault response

- On a trip: immediate flash pattern, mode **FAULT**, latched. The HMI Faults page shows which check tripped, which groups or heads were involved, and when.
- **Reset** (HMI button) is refused while the fault condition is still present: the tripped check still failing, the watchdog failing, or any injection still on. When accepted, it clears the latch and runs the full startup sequence (flash 10 s → all-red 6 s → NS rest).
- If the manual flash switch is ON at reset, the controller goes **straight to manual flash**, skipping the startup sequence.

### 7.4 Fault injection

Fault injection acts in an output layer between the sequencer and the monitor. The sequencer doesn't know about it. There is one HMI button per check:

| Button | Effect | Type |
|---|---|---|
| Conflicting green | forces Φ4 green (only takes effect while N–S throughs are green) | toggle |
| Double indication | forces Φ2's red lamp on alongside its current lamp | toggle |
| Short yellow | cuts the next yellow to 1.0 s simulated time | one-shot |
| Freeze sequencer | stops the sequencer from executing, so its heartbeat stops | toggle |

## 8. Traffic simulator

- An HMI on/off switch. Off at every restart. Manual call buttons keep working while it runs.
- Three rate sliders, each in **calls per minute per input**, simulated time, range 0–6:
  - **E–W through** (Φ4, Φ8). Default 2.
  - **Left turns** (Φ1, Φ3, Φ5, Φ7). Default 1.
  - **Pedestrians** (P2, P4, P6, P8). Default 1.
- Each input gets independent random arrivals at its group's average rate (exponential inter-arrival times). It uses a deterministic pseudo-random generator, with no dynamic memory.
- An arrival places a call exactly like the manual button, so all rules in 4.6 apply. An arrival while that call is already latched has no extra effect.
- Rates aren't persistent; they return to the defaults on restart.

## 9. HMI

TwinCAT HMI (TE2000) in the same solution. Six pages:

| Page | Contents |
|---|---|
| **Intersection** (main) | Top-down drawing with every head live: 4 three-section through heads, 4 four-section left heads, 8 ped heads with countdown. A call button at each detector lane and at each end of each crosswalk, lit while its call is pending. Mode (Startup / Normal / Flash entry / Flash / Fault / Self-test), current stage, and each active interval with remaining simulated time. Speed factor (1–10×), simulator on/off, flash on/off. |
| **Timing** | The section 5.1 table: value in use, editable value, pending change, limits, and Restore defaults. |
| **Simulator** | On/off and the three rate sliders. |
| **Faults** | Status of the 4 monitor checks, the 4 injection buttons with their state, latched fault details, and Reset. |
| **Log & statistics** | Event log (newest first) and statistics, with Reset statistics. |
| **Self-test** | Run and Abort buttons, the scenario list with progress, pass/fail and measured values per scenario. |

## 10. Event log, statistics, persistence

- **Event log:** a fixed-size ring buffer of 200 entries in the PLC (no dynamic memory; not the TwinCAT EventLogger). Each entry has a wall-clock timestamp, simulated time, category and text. It records: mode changes, stage changes, calls placed, served or cleared at FYA end, timing edits (accepted or rejected), speed-factor changes, monitor trips, injections, resets, and self-test start/result.
- **Statistics,** per call input (10):
  - number of services
  - average and maximum wait from call placed to green / WALK, in simulated seconds
  - number of E–W left calls cleared at FYA end

  Plus a **cycle count**: returns to NS rest after serving at least one call, and the time since the last reset. **Reset statistics** button.
- **Persistence:**

  | Item | On restart |
  |---|---|
  | Timing values | kept (PERSISTENT, written right after each accepted edit) |
  | Speed factor | back to 1× |
  | Simulator | off, rates back to defaults |
  | Calls | cleared |
  | Event log, statistics | cleared |

## 11. Platform and conventions

- TwinCAT 3.1.4026, the `Lab4_SpecToBuild` solution in this folder, local simulated runtime. PLC project `TrafficPlc`, HMI project `TrafficHMI`.
- PLC task **10 ms**.
- The conventions from the Signal Generator `CLAUDE.md` carry over:
  - Structured Text with Beckhoff naming prefixes.
  - `qualified_only` on GVLs and enums; `strict` on enums.
  - `LREAL` for time math.
  - No magic numbers: put them in `GVL_Param` or named constants.
  - No `__NEW` or dynamic memory.
  - Static instances selected through interface references, each checked `<> 0`.
  - One short comment on each interface member and public method.
  - The tool order (MCP → Automation Interface → files) and the definition of done (build clean, verify over ADS with measured numbers, save, commit `Phase N: …`, tag `phase-N`).
- Adapted rule replacing the `E_Waveform` one: stage selection (section 4.3) lives in one place in the sequencer. The monitor's permissive table is written separately and never derived from the sequencer's stage table.
- Everything the ADS checks need to write (calls, switches, speed factor, injection, timing values) is BOOL or numeric, not an enum, because ads-mcp can't write enums.

## 12. Verification

### 12.1 ADS scenario checks (during the build)

Drive calls over ADS, sample the lamp outputs, and report measured numbers. Timing is checked at 1× to within ±1 PLC cycle (±10 ms); sequence checks may run at 10×. The monitor must stay un-tripped throughout every scenario except fault injection.

### 12.2 Built-in self-test

- Started from the Self-test page; only allowed in NORMAL.
- While it runs, the simulator is suspended, and manual call buttons and the flash switch are ignored. It runs at the speed factor in use (10× recommended).
- An observer checks the **lamp outputs** against expected sequences and times, not sequencer internals.
- **Abort** stops placing test calls, clears pending calls and lets the controller return to NS rest normally.
- At the end, the previous simulator state is restored and each scenario reports pass/fail and measured values.

| # | Scenario | Pass criteria |
|---|---|---|
| ST1 | No calls | N–S stays green beyond 2× minimum green; N–S lefts FYA; everything else red / DON'T WALK |
| ST2 | Φ4 call | After minimum green: T1 with yellow 4 s and red clearance 2 s, EW green 15 s with both throughs, return to NS rest |
| ST3 | Φ7 only | EB stage: Φ7 ←G 8 s with Φ4, Φ3 FYA, Φ8 red throughout; T7 back |
| ST4 | Φ3 + Φ7 + Φ4 | EW lefts 8 s, T5, EW 15 s with FYAs |
| ST5 | Φ1 only from rest | T2 and T3 exactly; Φ6 green without interruption; Φ5 FYA throughout |
| ST6 | Φ1 + Φ5 from rest | T4, NS lefts 8 s, T5 back to NS rest |
| ST7 | P2 at rest, then Φ4 during WALK | WALK within one cycle; WALK 7 s, flashing DON'T WALK 15 s with countdown; Φ4 service starts only after flashing DON'T WALK ends |
| ST8 | P4 only | Step 2 runs; WALK at start of Φ4 green; EW green stretched to 22 s |
| ST9 | All calls at once | Order: step 1 → step 2 → step 3 → NS rest |
| ST10 | Φ7 call during Φ7 FYA | Call cleared at FYA end; no Φ7 arrow next cycle; logged |
| ST11 | Φ5 + Φ4 at rest | Φ5 call survives the E–W service and gets its arrow in step 3 |
| ST12 | Flash ON during P2 WALK, calls placed during flash, flash OFF | WALK and flashing DON'T WALK complete, yellow, red clearance, correct flash pattern; all-red 6 s; NS rest; held calls served |
| ST13 | Inject conflicting green | Conflict check trips; flash; reset refused while on; accepted after; startup sequence 10 s + 6 s |
| ST14 | Inject double indication | Multiple-indication check trips; same reset behaviour |
| ST15 | Inject short yellow | Short-clearance check trips; same reset behaviour |
| ST16 | Freeze sequencer | Watchdog trips; same reset behaviour |
| ST17 | Change yellow 4 → 5 s during a yellow | Current yellow 4 s, next yellow 5 s; restore |

## 13. Notes for the plan

- Per the carried-over `CLAUDE.md`, HMI pages with input bindings can't be built with hmi-designer `CreateControls`, because it can't set a binding mode. They need a page generator script like the Signal Generator's `Build-HmiPages.ps1`, plus an audit script.
- The bound pages here are Intersection, Timing, Simulator, Faults and Self-test.

## 14. Decisions I filled in (please check)

Details not settled by an interview answer. Each one is stated in the section shown.

1. NEMA numbering and crosswalk assignment, e.g. P2 = East crosswalk (3.2).
2. Both throughs of a street run together in step 2 (dual entry), so an EB call also gives WB green (4.3).
3. If only E–W lefts are called, step 2 is skipped. A single left's own through gets green only alongside the arrow (4.3, 4.4).
4. What a step runs is decided when the previous green ends; later calls wait a pass (4.3).
5. The main minimum green restarts on every return to NS rest, including after a single-left service from rest (4.3).
6. A protected arrow ends ←Y → ←R, then FYA when the opposing through turns green (4.5).
7. E–W ped presses after their green has started wait for the next service; only N–S crossings walk mid-green (4.7).
8. A ped press during its own WALK is ignored; during its own flashing DON'T WALK it's latched (4.6).
9. Flashing DON'T WALK ends before the parallel yellow starts (4.7).
10. Two push buttons per crosswalk, both placing the same call (4.6).
11. Timing limits; speed factor range 1–10× (limits keep the monitor's yellow check accurate at 10 ms); startup times fixed, not HMI-editable (5).
12. Fault reset runs the full startup sequence including 10 s flash, as in the fault-injection answer. Manual flash OFF runs only all-red → NS rest (6, 7.3).
13. Flash switch turned OFF during the graceful entry skips flash (6.3).
14. Fault reset with flash switch ON goes straight to manual flash, skipping startup (7.3). *Confirmed 2026-11-30.*
15. Monitor thresholds: 0.75 s no-indication debounce, 3.0 s minimum yellow, 100 ms heartbeat, 180 s stall (7.2).
16. Fault injection targets (Φ4, Φ2) and toggle vs one-shot (7.4).
17. Simulator rate range, defaults, and rates not persistent (8).
18. Event log as a 200-entry PLC ring buffer, not the TwinCAT EventLogger (10).
19. A sixth HMI page for the log and statistics (9).
20. Cycle count definition; waits in simulated seconds (10).
21. Self-test runs at the current speed factor; abort behaviour (12.2).
22. Project names `TrafficPlc` and `TrafficHMI` (11).

Added during the build (2026-11-30), after a review found that the literal 7.2 rules would trip on T1 and at high speed factors:

23. Monitor classification of yellow arrows, flash-pattern yellow, pedestrian pairs, and evidence-based blink holds (7.2).
24. The reset gate checks only the tripped check, the watchdog and the injections. Right after a trip the controller drops into flash abruptly, which briefly upsets other checks (7.3).
25. A call that arrives during its own green counts as served with zero wait in the statistics (4.6, 10).
26. Pedestrian timing details (4.7), revised after the controller review:
    - E–W crosswalks start WALK only when the E–W through stage (`Ew`, step 2) starts. A P4/P8 call always brings up step 2, so a pedestrian never stretches a protected left arrow in `Eb`/`Wb`.
    - Only a walk whose parallel through would end blocks a transition. For example, P6 keeps walking from NS rest into `Sb`, as the stage table allows.
    - An N–S crosswalk walks at once if its through's green is just starting, if nothing waiting would end that green, or if the stage's own green time isn't over yet. Otherwise, i.e. when another stage is already waiting, the call waits for the next N–S green. That bounds how long pedestrians can hold the side street, and a press during the crosswalk's own flashing DON'T WALK follows the same rule.
27. A call placed while the controller is frozen (fault injection) is latched normally. The E–W left FYA-end clearing applies only in normal operation, so calls survive fault, flash and startup (6.4).
