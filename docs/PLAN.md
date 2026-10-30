# Signal Generator — Implementation Plan

**Implements:** `docs/SPEC.md` (read it first; this plan says *how*, the spec says *what*)
**Executed by:** Claude Code, one phase per prompt, live in front of an audience
**Status:** Draft v0.1

Each phase ends at a **checkpoint**: build clean → save solution → commit → tag → stop and summarize.
Never start the next phase without being asked.

| Phase | Content | Live slot | Budget | Tag |
|---|---|---|---|---|
| 0 | Environment preparation (presenter, before the demo) | — | — | `demo-start` |
| 1 | PLC scaffold + Tier 1 signal path, builds clean | 0:00–0:55 (runs during slides) | ~30 min | `phase-1` |
| 2 | Activate, run, verify over ADS, show in Scope | 0:55 | 8 min | `phase-2` |
| 3 | Modifiers, Tier 2 waveforms, presets, self-test | 1:03 | 12 min | `phase-3` |
| 4 | HMI | 1:15 | 15 min | `phase-4` |
| 5 | User guide + HMI help page | 1:30 | 6 min | `phase-5` |
| 6 | "One prompt" extension: new waveform | 1:36 | 5 min | `phase-6` |

**Fallback:** if a phase overruns or fails, the presenter restores the matching tag from the
rehearsal branch (`rehearsal/phase-N`) and continues with the next phase.

---

## Phase 0 — Environment preparation (presenter, not live)

1. VM: the core is isolated for real time (Real-Time → Settings, reboot done). Base time 250 µs.
2. TcXaeShell open with solution `SignalGenerator\SignalGenerator.sln` containing:
   - TwinCAT project `SignalGenerator` — **no PLC project yet**
   - HMI project `SignalGeneratorHMI` (TwinCAT HMI 14.3) with NuGet `Beckhoff.TwinCAT.HMI.McpServer` installed, HMI engineering server running
3. `./scripts/Update-HmiMcpConfig.ps1` run → `.mcp.json` has `hmi-designer` and `hmi-server`.
4. Claude Code started fresh in the repo root; `/mcp` shows sysman-mcp, ads-mcp, infosys-search, hmi-designer, hmi-server connected.
5. TwinCAT Scope configuration `scope/SignalGenerator.tcscopex` ready (8 channels, see SPEC §9).
6. Working tree clean, `HEAD` tagged `demo-start`.

---

## Phase 1 — PLC scaffold and Tier 1 signal path

**Prompt:** `Read docs/PLAN.md and execute Phase 1.`

### 1.1 Project and task
- Create PLC project **`SignalGenPlc`** (sysman `create_plc_project`).
- Put `PlcTask` on isolated core 2 at **250 µs** with sysman `write_treeitem` (times in 100 ns), in this order:
  1. Real-Time item (`find_treeitems` scope `TIRS`): `ItemSettings.affinity` = `4` (core 2).
  2. Same item: read `path` `RTimeSetDef.CPUs`, then write it back as an `info` block with `BaseTime` = `2500`
     (a single-path write is rejected).
  3. `PlcTask` under `TIRT`: `info` = `{"ItemSettings": {"affinity": 4, "cycletime": 2500}}`. Do this after step 1,
     because changing the core resets the task affinity. The settings channel also updates the PLC's copy of the task
     (`SignalGenPlc/PlcTask.TcTTO`); `TaskDef.CycleTime` and the Automation Interface do not.
  Verify with `read_treeitem`, `Save-TcSolution`, then check `<CycleTime>250</CycleTime>` in `PlcTask.TcTTO`.
- Create folders: `DUTs`, `GVLs`, `Interfaces`, `Waveforms`, `Modifiers`, `Output`, `Core`, `Test`. `MAIN` stays in `POUs`.

### 1.2 Data types (`DUTs`)
| Type | Content |
|---|---|
| `E_Waveform` | Sine, Square, Triangle, Sawtooth, Noise, DC, Step, Ramp, Sweep, DampedSine, Arbitrary |
| `E_RunMode` | Continuous, Burst |
| `E_ChannelState` | Stopped, Starting, Running, Stopping, BurstComplete |
| `E_NoiseType` | Uniform, Gaussian |
| `E_SweepType` | Linear, Logarithmic |
| `E_SawDirection` | Rising, Falling |
| `E_DropoutMode` | HoldLast, Zero |
| `E_Preset` | AllOff, ThreePhase50Hz, WaveformGallery, NoisySensor, FrequencySweep, StepResponse |
| `ST_ShapeParams` | duty %, symmetry %, saw direction, noise type, seed, sweep start/stop Hz, sweep time, sweep type, sweep repeat, decay time, step delay, ramp duration, table points `ARRAY[0..31] OF LREAL`, point count |
| `ST_ModifierConfig` | enable + parameters for noise, spikes, drift, dropout, quantization (SPEC §5.1) |
| `ST_ChannelConfig` | enable, name `STRING(20)`, waveform, frequency, amplitude, offset, phase, run mode, burst cycles, soft ramp time, limit min/max, output full scale, `stShape`, `stModifiers` |
| `ST_ChannelStatus` | value, raw `INT`, state, running, limit active, cycle count, instant frequency |
| `ST_SampleContext` | phase 0…1 (incl. phase offset), dt, elapsed s since start, frequency, completed cycles |
| `ST_GeneratorCommands` | `bRun`, `bSync`, `bApplyPreset`, `ePreset`, `bRunSelfTest` (pulses are reset by the PLC) |

Defaults per SPEC §5 are set as initial values in the declarations.

### 1.3 Interfaces
```
INTERFACE I_Waveform
    METHOD Reset
    METHOD Sample : LREAL                  // normalized output
        VAR_IN_OUT CONSTANT stCtx : ST_SampleContext; stShape : ST_ShapeParams; END_VAR
    PROPERTY Name : STRING(20)             // GET only

INTERFACE I_FrequencySource                // optional, only waveforms that change their own frequency (Sweep)
    PROPERTY InstantFrequency : LREAL      // GET only

INTERFACE I_SignalModifier
    METHOD Reset
    METHOD Apply : LREAL
        VAR_INPUT fValue : LREAL; fDt : LREAL; END_VAR
        VAR_IN_OUT CONSTANT stCfg : ST_ModifierConfig; END_VAR

INTERFACE I_AnalogOutput
    METHOD Write
        VAR_INPUT fValue : LREAL; fFullScale : LREAL; END_VAR
    PROPERTY Value : LREAL                 // GET
    PROPERTY Raw : INT                     // GET
```
`I_FrequencySource` is separate from `I_Waveform` on purpose (interface segregation); the channel asks for it
with `__QUERYINTERFACE`.

### 1.4 Building blocks
- `FB_Random` (`Core`): xorshift32, methods `Seed(nSeed)`, `NextUniform() : LREAL` (0…1),
  `NextBipolar()` (−1…1), `NextGaussian()` (Box–Muller, caches the second value). Seed 0 → use 1.
- `FB_WaveformBase` (`Waveforms`, `ABSTRACT`, implements `I_Waveform`): default `Reset`, abstract `Sample`, `Name`.
- Tier 1 waveforms, each `EXTENDS FB_WaveformBase`:
  `FB_Sine`, `FB_Square` (duty), `FB_Triangle` (symmetry), `FB_Sawtooth` (direction),
  `FB_Noise` (owns an `FB_Random`, reseeds on `Reset`), `FB_DC` (returns 1.0).
- `FB_SimulatedAnalogOutput` (`Output`, implements `I_AnalogOutput`): stores value; raw = value / full scale · 32767, limited to ±32767.

### 1.5 Channel and generator
- `FB_SignalChannel` (`Core`):
  - Inputs: `bRun`, `fDt`, `nIndex`; `VAR_IN_OUT CONSTANT stConfig`; output `stStatus`.
  - Owns one instance of every waveform FB; `M_SelectWaveform(eWaveform) : I_Waveform` is the only `CASE` over the enum (the "factory").
    Waveform change → `Reset` the new waveform.
  - Phase accumulator: `fPhaseAcc := FRAC(fPhaseAcc + f · dt)`; counts wraps for burst mode.
    Frequency is clamped to `0.001 … 0.1 / dt`.
  - State machine (`E_ChannelState`) with a soft-start/stop envelope 0…1 over `fRampTime`.
  - Output: `env · (offset + amplitude · sample)` → modifier chain (only while not Stopped) → limit → `itfOutput.Write`.
  - Method `Sync()` resets the phase accumulator and elapsed time.
  - Property `Output : I_AnalogOutput` (SET) for dependency injection.
  - Every interface reference is checked `<> 0` before it is used.
- `FB_SignalGenerator` (`Core`):
  - Owns `aChannels : ARRAY[1..GVL_Param.nCHANNELS] OF FB_SignalChannel` and `aOutputs : ARRAY[...] OF FB_SimulatedAnalogOutput`.
  - First cycle: injects `aOutputs[i]` into `aChannels[i]`.
  - Reads dt every cycle: `TwinCAT_SystemInfoVarList._TaskInfo[GETCURTASKINDEXEX()].CycleTime` (100 ns units).
  - Handles `ST_GeneratorCommands`: run, sync (all channels in the same cycle), preset, self-test. Resets pulses.
- GVLs:
  - `GVL_Param` (`qualified_only`, `CONSTANT`): `nCHANNELS : INT := 8`, `fMAX_FREQ_FACTOR : LREAL := 0.1`.
  - `GVL_SigGen` (`qualified_only`): `VAR_GLOBAL PERSISTENT aConfig : ARRAY[1..8] OF ST_ChannelConfig`;
    `VAR_GLOBAL aStatus`, `stCmd : ST_GeneratorCommands`.
- `MAIN`: calls `fbGenerator` only.

**Phase 1 done when:** build has 0 errors and 0 warnings in project code; the solution is saved; checkpoint completed.

---

## Phase 2 — Activate, run, verify

**Prompt:** `Execute Phase 2.`

1. Before activating, check `SignalGenerator/SignalGenPlc/PlcTask.TcTTO`: `<CycleTime>` (µs) must be 250. If not, fix it
   in the file (presenter-approved hand edit). A stale value makes activation fail with
   "build for platform 'TwinCAT RT (x64)' failed" while `plc_build` still reports success.
   Then activate the configuration and restart in RUN (sysman `activate`, `restart_in_run: true`) — needs approval. Start the PLC (sysman `plc_online start`) if it is not running.
2. Check the task: no cycle-time exceedances (ads-mcp `read_value` on `_TaskInfo` exceed counter), execution time < 60 µs.
3. Configure test signals over ADS (`write_value` on `GVL_SigGen.aConfig[n]`), then `stCmd.bRun := TRUE`:
   CH1 sine 10 Hz, amplitude 5, offset 1 · CH2 square 10 Hz, 50 % · CH3 triangle 5 Hz · CH4 sawtooth 5 Hz · CH5 noise Gaussian 1.0 · CH6 DC 2.5.
4. Sample CH1 and CH2 for 1 s with ads-mcp `start_ads_sampling` and check SPEC §10.3 criteria (period, peak, mean, duty).
   Report the measured numbers in a small table.
5. Presenter opens `scope/SignalGenerator.tcscopex` and starts recording (this step is done by a person).

**Done when:** every check passes or the deviations are explained. No code changes → commit only if something was fixed.

---

## Phase 3 — Modifiers, Tier 2, presets, self-test

**Prompt:** `Execute Phase 3.`

1. `FB_ModifierBase` (`ABSTRACT`, implements `I_SignalModifier`) and, in this order:
   `FB_NoiseModifier`, `FB_SpikeModifier`, `FB_DriftModifier`, `FB_DropoutModifier`, `FB_QuantizeModifier`, `FB_LimitModifier`.
   Rate-based events use `FB_Random` (probability per sample = rate · dt). The channel holds them as `ARRAY[1..6] OF I_SignalModifier`.
2. Tier 2 waveforms: `FB_Step`, `FB_Ramp`, `FB_Sweep` (implements `I_FrequencySource`, integrates its own phase),
   `FB_DampedSine`, `FB_Arbitrary` (linear interpolation over the table points). Add each one to `M_SelectWaveform`; nothing else in the channel changes.
3. `FB_PresetLibrary` (`Core`): `Apply(ePreset, aConfig)` for all 6 presets in SPEC §6.
4. `FB_SelfTest` (`Test`): own instances of every waveform plus `FB_Random`; ≥ 12 checks (e.g. sine(0.25) = 1, square duty, triangle symmetry,
   saw direction, DC = 1, step before/after delay, ramp midpoint, sweep start frequency, same seed → same sequence, limit clamps, quantize step).
   Results in `GVL_SigGen.stSelfTest` (`aResults[1..20]` of name/passed/expected/actual, `nPassed`, `nFailed`, `bDone`).
5. Build, activate (approval), run the self-test over ADS, report results. Apply the *Noisy sensor* preset and confirm the limits hold over a 1 s sample.

**Done when:** build clean, self-test all pass, limits hold.

---

## Phase 4 — HMI

**Prompt:** `Execute Phase 4.`

Use the hmi-designer MCP. Start with `GetLoadedHmiInfo`, then **one `DraftScreenshot` of the planned layout** (shown to the audience), then build.

1. PLC addition (in `Core`): `FB_HmiChannelEditor` + `GVL_Hmi` with `nSelectedChannel` and `stEdit : ST_ChannelConfig`.
   Logic: selection changed → load `stEdit` from `aConfig[n]`; `stEdit` changed (`MEMCMP` vs. last copy) → write back to `aConfig[n]`;
   `aConfig[n]` changed elsewhere → refresh `stEdit`. This keeps the Channel page bound to one fixed structure. Build, save.
2. Map the variables (`FindVariables` with specific queries: `GVL_SigGen.aConfig`, `aStatus`, `stCmd`, `stSelfTest`, `GVL_Hmi`).
3. `Desktop.view`: header row (title, PLC state, Run toggle, Sync, preset combo box + Apply), navigation (Overview, Channel, Self-test, Help), region for content.
4. `Overview.content`: grid of 8 tiles (2 rows × 4): name, enable toggle, waveform combo, frequency/amplitude/offset inputs, value bar, state text.
5. `Channel.content`: channel selector, then sections Basic, Shape, Run mode, Modifiers, Limits & output, Status — all bound to `GVL_Hmi.stEdit`.
6. `SelfTest.content`: run button, results data grid, passed/failed counters.
7. `Help.content`: placeholder (filled in Phase 5).
8. Verify: `GetLoadedHmiInfo` lists all pages; change frequency of CH1 in the HMI → check over ADS that `aConfig[1]` changed.

Do not use `ClearHMI`, `GenerateServerExtension`, `RunPythonCode` or HMI Scope controls.

**Done when:** all pages exist, bindings verified, HMI project builds.

---

## Phase 5 — Documentation

**Prompt:** `Execute Phase 5.`

1. Write `docs/USER_GUIDE.md`: purpose, quick start (3 steps), HMI walkthrough page by page, every parameter with unit and range,
   waveform and modifier reference, presets, self-test, using TwinCAT Scope, troubleshooting, how to add a waveform (developer section).
   Every statement must match the delivered code; read the code, not just the spec.
2. Fill `Help.content` with an `HtmlHost` showing the guide's operator sections (no developer section).

**Done when:** the guide is complete and the help page shows it.

---

## Phase 6 — Extension in one prompt (open/closed demo)

**Prompt (presenter improvises, e.g.):** `Add a Trapezoid waveform with adjustable rise, hold and fall time. Follow the existing patterns, build, activate and show it on CH7.`

Expected footprint: one new FB, one enum value, one `M_SelectWaveform` line, shape parameters, HMI option, guide entry. No existing waveform changes.

---

## Checkpoint procedure (end of every phase)

1. `plc_build` → 0 errors (and 0 warnings in project code).
2. `Import-Module ./scripts/TcAutomation.psm1; Save-TcSolution`.
3. `git add -A && git commit -m "Phase N: <summary>"` and `git tag phase-N`.
4. Summarize for the audience: what was built, how it was verified, anything open.
