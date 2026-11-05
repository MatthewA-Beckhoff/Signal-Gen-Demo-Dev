# Signal Generator — User Guide

An 8-channel software signal generator for TwinCAT 3. Every PLC cycle (250 µs) each channel computes one sample of a
configurable test signal: classic waveforms, test signals such as sweep, step and damped sine, and realistic faults
(noise, spikes, drift, dropouts, quantization). The outputs are simulated analog outputs, visible in TwinCAT Scope and
on the HMI, and scaled to a raw word like an EL4xxx terminal.

---

## 1. Quick start

1. **Open the HMI** (LiveView in the engineering system, or the published HMI). It opens on the **Overview** page.
2. **Pick a preset** in the header (for example *Waveform gallery*) and press **Apply preset**. Or switch **Enable** on
   for one channel tile and choose its waveform, frequency, amplitude and offset.
3. Switch **Run** on in the header. Every enabled channel starts and its *Output* value updates live.

Switching **Run** off stops all channels, with the soft-stop ramp if one is configured. The configuration is persistent:
it survives a TwinCAT restart.

---

## 2. HMI pages

### Header (always visible)

| Control | Function |
|---|---|
| **Overview**, **Channel**, **Self-test**, **Help** | Switch the page |
| **Run** (toggle) | Starts and stops all enabled channels (`stCmd.bRun`) |
| **Sync** (button) | Restarts the phase, elapsed time and cycle count of all channels in the same PLC cycle, so the phase offsets between channels are exact |
| Preset list + **Apply preset** | Overwrites the configuration of all 8 channels with a built-in preset (§5) |

### Overview

One tile per channel: channel number, name, a **RUNNING**/**STOPPED** badge, **Enable**, **Waveform**, **Frequency (Hz)**,
**Amplitude**, **Offset**, the live **Output** value, a **LIMIT** badge while the output limit clamps, and a −10…+10 gauge.
Every input writes to the channel immediately, also while it runs.

### Channel

All settings of one channel. Press one of the buttons **1**…**8** under *Select channel*; every field on the page then
edits that channel directly. If the same channel is changed elsewhere (Overview page, preset), the page refreshes.

| Card | Contents |
|---|---|
| Channel | Channel buttons, Enable, Name, Waveform, Frequency, Amplitude, Offset, Phase |
| Run and limits | Run mode, Burst cycles, Soft start/stop, Limit min, Limit max, Full scale |
| Shape | Waveform-specific parameters, each labelled with the waveform that uses it (§4) |
| Fault injection | One switch per fault with its parameters (§6) |
| Live status | Channel number and name, RUNNING/STOPPED and LIMIT badges, Output with gauge, Raw value, State, Actual frequency, Completed periods |

State numbers: 0 stopped · 1 starting · 2 running · 3 stopping · 4 burst complete.

### Self-test

**Run self-test** executes 20 checks of the signal math in one PLC cycle (§7). The card shows *Checks run*, *Passed*,
*Failed* and an **ALL PASSED** badge; the table lists every check with its expected and actual value.

### Help

A short version of this guide.

---

## 3. Channel parameters

All values in engineering units (EU) unless stated. The PLC does not clamp amplitude and offset; the output limits
(*Limit min/max*) are the safety net and are always applied last.

| Parameter | Unit | Default | Notes |
|---|---|---|---|
| Enable | – | off | The channel runs only while **Enable** and **Run** are both on |
| Name | – | CH1 … CH8 | Up to 20 characters; presets set descriptive names |
| Waveform | – | Sine | See §4 |
| Frequency | Hz | 1.0 | Clamped to 0.001 … 400 Hz (1/10 of the sample rate at 250 µs). Changing it while running never jumps the phase. Ignored by *Sweep* |
| Amplitude | EU peak | 1.0 | Output = offset + amplitude × waveform sample |
| Offset | EU | 0 | |
| Phase | degrees | 0 | Shifts the waveform within its period; any value, wrapped to one turn |
| Run mode | – | Continuous | *Burst*: stops after *Burst cycles* completed periods (state 4) |
| Burst cycles | periods | 1 | 1 = one-shot; 0 counts as 1 |
| Soft start/stop | s | 0 | Ramp time of the output envelope at start and stop; 0 = instant |
| Limit min / max | EU | −10 / +10 | The output never leaves this range; **LIMIT** shows while it clamps |
| Full scale | EU | 10 | The value that maps to raw 32767; raw = value / full scale × 32767, limited to ±32767 |

**Burst mode:** the channel ramps down after the last period and reports state 4 (burst complete). To fire the burst
again, switch **Enable** (or **Run**) off and on.

**Sync** restarts every channel's period and elapsed time together. Step, ramp, sweep and damped sine measure their time
from the last start or Sync.

---

## 4. Waveforms

Every waveform produces a normalized sample; the channel applies amplitude and offset, then the faults, then the limits.

| Waveform | Sample range | Shape parameters (Shape card) | Behaviour |
|---|---|---|---|
| Sine | −1…+1 | – | |
| Square | −1…+1 | Duty cycle (%) | +1 for the first *duty* % of the period, then −1. A small duty gives a pulse train |
| Triangle | −1…+1 | Symmetry (%) | Rises for *symmetry* % of the period, then falls; 50 = symmetric |
| Sawtooth | −1…+1 | Direction | Rising or falling over the period |
| Noise | −1…+1 | Type, Seed | *Uniform*: evenly spread. *Gaussian*: σ = 1/3, so ±3σ fit the range. The same seed gives the same sequence; reseeded at start, Sync and on a seed change |
| DC | 1 | – | Output = offset + amplitude |
| Step | 0 / 1 | Delay (s) | 0 until *delay* s after start or Sync, then 1 |
| Ramp | 0…1 | Duration (s) | Rises linearly over *duration* s after start or Sync, then holds 1 |
| Sweep | −1…+1 | Start (Hz), Stop (Hz), Time (s), Type, Repeat | A sine whose frequency moves from start to stop over *time* s, linearly or logarithmically. *Repeat* restarts at the start frequency; otherwise it holds the stop frequency. The channel frequency is not used; *Actual frequency* in the live status shows the current value |
| Damped sine | −1…+1 | Decay (s) | Sine × e^(−t/decay), t since start or Sync |
| Trapezoid | −1…+1 | Rise (%), High (%), Fall (%) | Rises for *rise* % of the period, holds +1 for *high* %, falls for *fall* %, then holds −1. The three times are limited so that their sum stays within 100 %; defaults 20/30/20 |
| Table | as entered | 32 points, point count (ADS only) | Up to 32 points spread over one period with linear interpolation; the last point wraps to the first. The points are set over ADS (`stShape.aPoints`, `stShape.nPointCount`), not on the HMI |

All waveforms are phase-continuous: a frequency change while running does not jump the output.

---

## 5. Presets

Apply a preset with the header's list and **Apply preset**. Every preset starts all 8 channels from the defaults, so
anything not listed is off or at its default. Enabled channels use amplitude 5.

| Preset | Channels |
|---|---|
| All off | All channels disabled, defaults, names CH1 … CH8 |
| 3-phase 50 Hz | L1, L2, L3: sine 50 Hz, phase 0°, 120°, 240° |
| Waveform gallery | Sine, Square, Triangle, Sawtooth, Noise, DC on CH1 … CH6, all at 1 Hz |
| Noisy sensor | CH1 *Noisy*: sine 1 Hz with Gaussian noise 0.2 EU, spikes 2/s of 3 EU (2 samples), drift 0.5 EU/s up to ±2 EU. CH2 *Clean*: the same sine without faults |
| Frequency sweep | CH1 *Sweep*: 1 → 100 Hz logarithmic over 5 s, repeating |
| Step response | CH1 *Step*: step after 1 s. CH2 *Ramp*: ramp over 1 s |

Press **Sync** after a preset if the channels should start their period together.

---

## 6. Fault injection (modifiers)

Faults are added to the channel output in this fixed order, each only while its switch is on. The limits are always last.

| # | Fault | Parameters (default) | Behaviour |
|---|---|---|---|
| 1 | Added noise | Type (Gaussian), Amplitude (0.1 EU) | *Uniform*: ±amplitude. *Gaussian*: amplitude = 1 σ |
| 2 | Spikes | Rate (1/s), Magnitude (2 EU), Width (1 sample) | Random spikes of random sign; probability per sample = rate × cycle time |
| 3 | Drift | Rate (0.1 EU/s), Limit (1 EU) | A slow offset that reverses direction at ±limit |
| 4 | Dropouts | Rate (0.5/s), Duration (0.1 s), Mode (hold last value) | For *duration* the output holds the last good value or reads 0 |
| 5 | Quantization | Step (0.1 EU) | Rounds the value to the nearest multiple of *step* (converter resolution) |

The random faults share a seed (`stModifiers.nSeed`, default 1, set over ADS) and restart their sequences at start and
Sync, so a fault pattern can be repeated exactly.

---

## 7. Self-test

**Run self-test** (Self-test page) or `stCmd.bRunSelfTest` over ADS runs 20 deterministic checks with their own
waveform instances, without touching the channels:

sine at phase 0.25 = 1 · square 30 % high at 0.2 and low at 0.4 · triangle 0 at 0.25 and peak at 0.5 · sawtooth rising
0.5 and falling −0.5 at 0.75 · DC = 1 · step 0 before and 1 after the delay · ramp 0.5 at half the duration · sweep starts
at the start frequency · damped sine e^−1 after one time constant · table interpolates 0.5 between points · trapezoid 0 half-way up the rise · same seed
gives the same random sequence · 100 random draws within 0…1 · raw output clamps at 32767 · 2.5 of 10 = raw 8192 ·
quantize 1.23 at step 0.5 = 1.0.

A check passes when expected and actual agree within 1e−6. **ALL PASSED** means the signal math is correct on this
target.

---

## 8. Using TwinCAT Scope

Open the prepared Scope configuration `scope/SignalGenerator.tcscopex` and start recording. It shows
`GVL_SigGen.aStatus[1..8].fValue` at the PLC cycle time (250 µs) in a 2 s window. Signals are meaningful up to the
frequency clamp (400 Hz, 10 samples per period).

---

## 9. ADS interface (scripts and tests)

PLC port 851, all symbols under `GVL_SigGen` and `GVL_Hmi`.

| Symbol | Purpose |
|---|---|
| `GVL_SigGen.aConfig[1..8]` | Channel configuration (`ST_ChannelConfig`), persistent |
| `GVL_SigGen.aStatus[1..8]` | Channel status (`ST_ChannelStatus`): `fValue`, `nRaw`, `eState`, `bRunning`, `bLimitActive`, `nCycleCount`, `fInstantFrequency` |
| `GVL_SigGen.stCmd` | `bRun` (level), `bSync`, `bApplyPreset` + `ePreset`, `bRunSelfTest` (pulses, reset by the PLC) |
| `GVL_SigGen.stSelfTest` | Self-test results (`ST_SelfTestSummary`) |
| `GVL_Hmi.nSelectedChannel`, `stEdit`, `stEditStatus` | The Channel page's selection, working copy and live status |

Enum values: `E_Waveform` 0 Sine, 1 Square, 2 Triangle, 3 Sawtooth, 4 Noise, 5 DC, 6 Step, 7 Ramp, 8 Sweep,
9 DampedSine, 10 Arbitrary (Table). `E_Preset` 0 AllOff, 1 ThreePhase50Hz, 2 WaveformGallery, 3 NoisySensor,
4 FrequencySweep, 5 StepResponse.

---

## 10. Troubleshooting

| Symptom | Check |
|---|---|
| Output stays 0 | **Run** on *and* the channel **Enabled**? State 4 (burst complete): switch Enable off and on |
| Frequency will not go above 400 Hz | Clamped to 1/10 of the sample rate (0.1 / 250 µs) |
| Output flat at a value, **LIMIT** shown | Raise the limits or lower amplitude, offset or faults |
| Sweep ignores the frequency field | Expected: the sweep uses its start/stop/time settings |
| Channels not in phase | Press **Sync** |
| Channel page shows another channel's values | The selection is clamped to 1 … 8; press a channel button |
| HMI shows no values | PLC not running, or the HMI server lost its ADS connection |
| Table waveform outputs 0 | `nPointCount` is 0; set the points and the count over ADS |

---

## 11. For developers: adding a waveform

The PLC follows the open/closed principle: a new waveform adds code and changes no existing waveform.

1. Append a value to `E_Waveform` (never renumber: the values are stored in the persistent configuration and in the HMI).
2. Create `FB_<Name> EXTENDS FB_WaveformBase` in the `Waveforms` folder. Implement `Sample` (return −1…+1, or 0…1 for a
   level type; the channel applies amplitude and offset; `stCtx` gives phase 0…1, dt, elapsed time and the completed
   periods) and the `Name` property. Override `Reset` only if the waveform keeps state. A waveform that sets its own
   frequency also implements `I_FrequencySource`.
3. Add an instance to `FB_SignalChannel` and one line to the factory `M_SelectWaveform`, the only `CASE` over `E_Waveform`.
4. Add any shape parameters to `ST_ShapeParams` with their defaults.
5. Add one check to `FB_SelfTest`.
6. HMI, in `scripts/Build-HmiPages.ps1`: append the display name to `$Waveforms` (same order as the enum) and add one row
   per new parameter to the Shape table. Map the new `GVL_Hmi.stEdit.stShape` symbols with the hmi-designer MCP
   (`AddSymbol`) and add them to `setup/hmi-symbols.json`. Run the generator with `-CloseDocuments`, then
   `scripts/Test-HmiPages.ps1` (must report *HMI audit passed*), then build the solution.
7. Add a row to §4 of this guide.

Interfaces: `I_Waveform` (Reset, Sample, Name), optional `I_FrequencySource` (InstantFrequency, queried by the channel with
`__QUERYINTERFACE`), `I_SignalModifier` (Reset, Apply), `I_AnalogOutput` (Write, Value, Raw). To drive real hardware,
implement `I_AnalogOutput` for an EL4xxx terminal and inject it in `FB_SignalGenerator` instead of
`FB_SimulatedAnalogOutput`; nothing else changes.
