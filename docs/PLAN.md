# Signal Generator — Implementation Plan

**Implements:** `docs/SPEC.md` (read it first; this plan says *how*, the spec says *what*)
**Executed by:** Claude Code, one phase per prompt, live in front of an audience
**Status:** v0.2 (pre-built HMI; Trapezoid is the live extension)

Each phase ends at a **checkpoint**: build clean → save solution → commit → tag → stop and summarize.
Never start the next phase without being asked.

| Phase | Content | Live slot | Budget | Tag |
|---|---|---|---|---|
| 0 | Environment preparation (presenter, before the demo) | — | — | `demo-start` |
| 1 | PLC scaffold + Tier 1 signal path, builds clean | 0:02 (runs during slides), review 1:04 | ~30 min | `phase-1` |
| 2 | Activate, run, verify over ADS, show in Scope | 1:09 | 8 min | `phase-2` |
| 3 | Modifiers, Tier 2 waveforms, presets, self-test | 1:17 | 12 min | `phase-3` |
| 4 | Connect the pre-built HMI: PLC editor, symbol mapping, verify | 1:29 | 8 min | `phase-4` |
| 5 | User guide + HMI help page | 1:37 | 6 min | `phase-5` |
| 6 | "One prompt" extension: Trapezoid waveform in PLC **and** HMI | 1:43 | 10 min | `phase-6` |

Recap 1:53, takeaways and Q&A 1:57–2:00. Slot times match the presentation's timer marks.

**Fallback:** if a phase overruns or fails, the presenter restores the matching checkpoint
(`./scripts/Restore-Checkpoint.ps1 -Tag checkpoint/phase-N -Activate`) and continues with the next phase.

**Why the HMI is pre-built:** the bound pages (Overview, Channel, Self-test) come from `scripts/Build-HmiPages.ps1`.
The hmi-designer MCP can't set a binding mode, so inputs it creates only display values and never write to the PLC.
The MCP is used where it is reliable: symbol mapping, reads/writes, page inspection and the static Help page.
A generator also makes Phase 6 small: one list entry and three rows for the new waveform.

---

## Phase 0 — Environment preparation (presenter, not live)

1. VM: the core is isolated for real time (Real-Time → Settings, reboot done). Base time 250 µs.
2. TcXaeShell open with solution `SignalGenerator\SignalGenerator.sln` containing:
   - TwinCAT project `SignalGenerator` — **no PLC project yet**
   - HMI project `SignalGeneratorHMI` (TwinCAT HMI 14.3) with NuGet `Beckhoff.TwinCAT.HMI.McpServer` installed, HMI engineering server running.
     The pages from `demo-start` are present (Desktop, Overview, Channel, Self-test, Help placeholder), **no symbols mapped yet**.
3. `./scripts/Update-HmiMcpConfig.ps1` run → `.mcp.json` has `hmi-designer` and `hmi-server`. Run it again after any
   TcXaeShell restart or solution reopen: the HMI MCP ports change every time.
4. ads-mcp registered with write access (user config), the same switches CoAgent uses in
   `%ProgramData%\Beckhoff\TwinCAT\Functions\CoAgentAddons\TcCoAgentAds\mcp.json`:
   `--McpServer:AllowWriteOperations=true --McpServer:RequireExplicitWriteConfirmation=true --McpServer:EnableWriteAuditLog=true
   --McpServer:ValidateWriteValues=true --McpServer:MaxWritesPerMinute=60` (plus `AllowReadOperations`, audit log path).
   Environment variables do not work; the section is `McpServer`, passed as arguments.
5. Target clean: TwinCAT restarted in Config mode, so no earlier program or persistent data is running. Delete `%ProgramData%\Beckhoff\TwinCAT\3.1\Boot\Plc\Port_851.bootdata` as well, otherwise the rehearsal's persistent `aConfig` is loaded into the new program.
6. Claude Code started fresh in the repo root; `/mcp` shows sysman-mcp, ads-mcp, infosys-search, hmi-designer, hmi-server connected.
7. TwinCAT Scope configuration `scope/SignalGenerator.tcscopex` ready (8 channels, see SPEC §9).
8. LiveView open in a browser tab (1920×1080); it shows the empty pages until Phase 4.
9. Working tree clean, `HEAD` tagged `demo-start`. Checkpoint tags `checkpoint/phase-1` … `phase-6` exist.

---

## Phase 1 — PLC scaffold and Tier 1 signal path

**Prompt:** `Read docs/PLAN.md and execute Phase 1.`

### 1.1 Project and task
- Create PLC project **`SignalGenPlc`** (sysman `create_plc_project`). The new project has `BootProjectAutostart = false`; set it with sysman `write_treeitem` on the PLC node (itemtype 56): `path` `PlcProjectDef.BootProjectAutostart`, `value` `true`. Without it the activation loads no application and the IDE login asks for a download.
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
| `E_Waveform` | Sine, Square, Triangle, Sawtooth, Noise, DC, Step, Ramp, Sweep, DampedSine, Arbitrary (0…10, stable values; the HMI lists them in this order and calls Arbitrary "Table") |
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

Defaults per SPEC §5 are set as initial values in the declarations. Field names must match `setup/hmi-symbols.json`,
because the pre-built HMI binds to them:
- config: `bEnable sName eWaveform fFrequency fAmplitude fOffset fPhase eRunMode nBurstCycles fRampTime fLimitMin fLimitMax fFullScale stShape stModifiers`
- shape: `fDutyCycle fSymmetry eSawDirection eNoiseType nSeed fSweepStartHz fSweepStopHz fSweepTime eSweepType bSweepRepeat fDecayTime fStepDelay fRampDuration aPoints nPointCount`
- modifiers: `bNoise eNoiseType fNoiseAmplitude bSpikes fSpikeRate fSpikeMagnitude nSpikeWidth bDrift fDriftRate fDriftLimit bDropout fDropoutRate fDropoutDuration eDropoutMode bQuantize fQuantizeStep nSeed`
- status: `fValue nRaw eState bRunning bLimitActive nCycleCount fInstantFrequency`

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
with `__QUERYINTERFACE`, so `I_Waveform` and `I_FrequencySource` extend `__SYSTEM.IQueryInterface`.
Create interface methods and properties with `Add-TcPlcMember` (sysman can't), then fill them with `plc_write_code`.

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

1. Before activating, check that the PLC node has `PlcProjectDef.BootProjectAutostart = true` (sysman `read_treeitem`) and that `SignalGenerator/SignalGenPlc/PlcTask.TcTTO` has `<CycleTime>` (µs) 250. If not, fix it
   in the file (presenter-approved hand edit). A stale value makes activation fail with
   "build for platform 'TwinCAT RT (x64)' failed" while `plc_build` still reports success.
   Then activate the configuration and restart in RUN (sysman `activate`, `restart_in_run: true`); this needs approval.
   Start the PLC (sysman `plc_online start`) if it is not running.
   Then log the IDE in so the audience can watch the values change while you configure them: `Enter-TcPlcOnline`
   (`TcAutomation.psm1`; sysman has no login). It opens `GVL_SigGen` and `MAIN` in online mode. If the IDE shows a
   dialog, stop and let the presenter answer it. Stay logged in for the rest of the phase.
2. Check the task: no cycle-time exceedances (ads-mcp `read_value` on `_TaskInfo` exceed counter), execution time < 60 µs.
3. Configure test signals. ads-mcp can't write enum values (number and name both fail), so map the two preset symbols
   first with hmi-designer `ExecuteApiRequest` (the `Cmd_Preset` and `Cmd_ApplyPreset` entries from `setup/hmi-symbols.json`)
   and write them with hmi-designer `ReadWrite`: `Cmd_Preset` = 2 (*Waveform gallery*: CH1 sine, CH2 square, …, amplitude 5),
   then `Cmd_ApplyPreset` = true. Then over ADS (`write_value`): CH1 `fFrequency` 10, `fOffset` 1; CH2 `fFrequency` 10;
   `stCmd.bRun` TRUE.
4. Sample CH1 and CH2 with ads-mcp `start_ads_sampling` (1 ms; the tool round-trips make it ≈ 4 s) and check SPEC §10.3
   criteria (period, peak, mean, duty). Call `get_ads_samples` **before** `stop_ads_sampling` (stopping discards the buffer);
   the result is saved to a file, so analyse it with a short PowerShell script. Report the numbers in a small table.
   Rehearsal: period 100.02 ms, max/min 5.9975/−3.9975, mean 1.000; square duty 49.99 %, period 100.03 ms.
5. Presenter opens `scope/SignalGenerator.tcscopex` and starts recording (this step is done by a person).

**Done when:** every check passes or the deviations are explained. No code changes → commit only if something was fixed.

---

## Phase 3 — Modifiers, Tier 2, presets, self-test

**Prompt:** `Execute Phase 3.`

1. `FB_ModifierBase` (`ABSTRACT`, implements `I_SignalModifier`) and, in this order:
   `FB_NoiseModifier`, `FB_SpikeModifier`, `FB_DriftModifier`, `FB_DropoutModifier`, `FB_QuantizeModifier`.
   Rate-based events use `FB_Random` (probability per sample = rate · dt). The channel holds them as `ARRAY[1..5] OF I_SignalModifier`;
   the limit stays in the channel, always last.
2. Tier 2 waveforms: `FB_Step`, `FB_Ramp`, `FB_Sweep` (implements `I_FrequencySource`, integrates its own phase),
   `FB_DampedSine`, `FB_Arbitrary` (linear interpolation over the table points). Add each one to `M_SelectWaveform`; nothing else in the channel changes.
3. `FB_PresetLibrary` (`Core`): `Apply(ePreset, aConfig)` for all 6 presets in SPEC §6.
4. `FB_SelfTest` (`Test`): own instances of every waveform plus `FB_Random`; ≥ 12 checks (e.g. sine(0.25) = 1, square duty, triangle symmetry,
   saw direction, DC = 1, step before/after delay, ramp midpoint, sweep start frequency, same seed → same sequence, limit clamps, quantize step).
   Results in `GVL_SigGen.stSelfTest : ST_SelfTestSummary`: `aResults[1..20]` of `ST_SelfTestResult` (`sName`, `bPassed`,
   `fExpected`, `fActual`), `nTests`, `nPassed`, `nFailed`, `bDone`, `bAllPassed`.
5. Build, activate (approval), run the self-test over ADS, report results. Apply the *Noisy sensor* preset and confirm the limits hold over a 1 s sample.

**Done when:** build clean, self-test all pass, limits hold.

---

## Phase 4 — Connect the pre-built HMI

**Prompt:** `Execute Phase 4.`

The pages already exist (generated by `scripts/Build-HmiPages.ps1`). This phase adds the PLC side they need, maps the
symbols and proves that every kind of input writes to the PLC. Don't change the pages in this phase.

1. PLC addition (in `Core`): `FB_HmiChannelEditor` + `GVL_Hmi` (`qualified_only`) with `nSelectedChannel : INT := 1`,
   `stEdit : ST_ChannelConfig`, `stEditStatus : ST_ChannelStatus`.
   Logic: selection changed (clamp 1…8) → load `stEdit` from `aConfig[n]`; `stEdit` changed (`MEMCMP` vs. last copy) → write back to `aConfig[n]`;
   `aConfig[n]` changed elsewhere → refresh `stEdit`; always copy `aStatus[n]` to `stEditStatus`. Called in `MAIN` before the generator.
   Build, check `PlcTask.TcTTO`, activate (approval). Open a new ADS session afterwards.
2. Map all symbols: send `setup/hmi-symbols.json` with hmi-designer `ExecuteApiRequest` (141 `AddSymbol` commands in one request;
   re-adding a name overwrites it). Then run `./scripts/Test-HmiPages.ps1`. It must report *HMI audit passed*: every bound
   symbol is mapped, inputs are TwoWay, every control fits its page.
3. Build the solution (`Build-TcSolution` from `TcAutomation.psm1`): 0 errors.
4. Verify one write path per input type, each with hmi-designer `ReadWrite` followed by an ads-mcp read:
   `Sel_Channel` = 3 → `GVL_Hmi.stEdit.sName` is CH3's name; `Edit_Frequency` = 7.5 → `aConfig[3].fFrequency`;
   `CH1_Freq` = 2 (Overview) → `aConfig[1].fFrequency`; `Edit_Waveform` = 2 (enum) → `aConfig[3].eWaveform`.
   Report a small table, then ask the presenter to switch to LiveView and change a value by hand.

**Done when:** audit passed, the solution builds, the four write paths are verified.

---

## Phase 5 — Documentation

**Prompt:** `Execute Phase 5.`

1. Write `docs/USER_GUIDE.md`: purpose, quick start (3 steps), HMI walkthrough page by page, every parameter with unit and range,
   waveform and modifier reference, presets, self-test, using TwinCAT Scope, troubleshooting, how to add a waveform (developer section,
   including the HMI generator step). Every statement must match the delivered code; read the code, not just the spec.
2. Fill `Help.content` with the guide's operator sections using hmi-designer (static text only, no bindings):
   `GetLoadedHmiInfo` on `Help.content`, remove `HelpPlaceholder`, then a Grid of 3 columns (98 % wide) with a SectionTitle
   and short TextBlocks (`data-tchmi-text`) per section. Keep everything inside the 1856 × 784 page (about 18 lines per column)
   and keep `CreateControls` batches to about 8 controls. `HtmlHost` content is not saved by the HMI MCP.
3. Save, build the solution, and check the saved `Help.content` (texts present, nothing below 784 px).

**Done when:** the guide is complete and the help page shows it.

---

## Phase 6 — Extension in one prompt (open/closed demo)

**Prompt:** `Add a Trapezoid waveform with adjustable rise, high and fall time in percent of the period. Follow the existing patterns in the PLC and the HMI, build, activate and show it on CH7.`

Expected footprint (show `git diff --stat` at the end):
- **PLC:** `E_Waveform.Trapezoid := 11` (appended), `FB_Trapezoid EXTENDS FB_WaveformBase` in `Waveforms`
  (rise → high → fall → low, −1…+1), one line in `M_SelectWaveform`, `fTrapRise`/`fTrapHigh`/`fTrapFall` in `ST_ShapeParams`
  (defaults 20/30/20 %, sum limited to 100 %), one self-test check. **No existing waveform changes.**
- **HMI:** in `Build-HmiPages.ps1`, append `'Trapezoid'` to `$Waveforms` and add three rows to the Shape table
  (`Shape_TrapRise`, `Shape_TrapHigh`, `Shape_TrapFall`, one decimal). Map the three symbols with `ExecuteApiRequest`
  (`PLC1::GVL_Hmi::stEdit::stShape::fTrapRise` …) and add them to `setup/hmi-symbols.json`.
  Run the generator with `-CloseDocuments`, then `Test-HmiPages.ps1`, then build the solution.
- **Verify:** activate (approval). Set CH7 to Trapezoid at 10 Hz, amplitude 5 (enum via hmi-designer `ReadWrite` on
  `CH7_Waveform` = 11), enable CH7, sample it and report rise/high/fall/low times against 20/30/20/30 % of 100 ms.
  Run the self-test (all pass).
- **Docs:** add a Trapezoid row to `docs/USER_GUIDE.md` §4.
- Ask the presenter to show the Channel page in LiveView (channel 7) and the trace in Scope.

---

## Checkpoint procedure (end of every phase)

1. `plc_build` → 0 errors (and 0 warnings in project code).
2. `Import-Module ./scripts/TcAutomation.psm1; Save-TcSolution`.
3. `git add -A && git commit -m "Phase N: <summary>"` and `git tag phase-N`.
4. Summarize for the audience: what was built, how it was verified, anything open.

The fallback tags `checkpoint/phase-N` are the `phase-N` tags of the last full dry run, renamed.
