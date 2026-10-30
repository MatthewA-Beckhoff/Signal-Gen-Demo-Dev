# Signal Generator — User Guide

An 8-channel software signal generator for TwinCAT 3. Each channel produces a configurable test signal every PLC
cycle (250 µs) for TwinCAT Scope, analog-output simulation, or testing filters and monitoring logic with
realistic faults.

---

## 1. Quick start

1. **Open the HMI** (TwinCAT HMI LiveView or the published HMI). The **Overview** page shows all 8 channels.
2. **Pick a preset** in the header (e.g. *Waveform gallery*) and press **Apply preset**, or switch on **Enable** for a
   channel and choose its waveform, frequency, amplitude and offset.
3. Switch **Run** on. Enabled channels start; the *Output* value of each tile updates live. Open the prepared
   TwinCAT Scope configuration to see the signals.

Switching **Run** off stops all channels (with the soft-stop ramp if one is configured).

---

## 2. HMI pages

### Header (always visible)
| Control | Function |
|---|---|
| Overview / Channel / Self-test / Help | Switch the page |
| **Run** | Starts/stops all enabled channels |
| **Sync** | Restarts the phase of all channels in the same PLC cycle, so phase offsets between channels are exact |
| Preset list + **Apply preset** | Overwrites all 8 channels with a built-in preset and syncs them (see §5) |

### Overview
One tile per channel: name, **Enable**, **Waveform**, **Frequency**, **Amplitude**, **Offset**, and the live **Output**.
Changes take effect immediately, also while running.

### Channel
All settings of one channel. Select the channel with **Channel number (1–8)**; every field edits that channel directly.

| Section | Contents |
|---|---|
| Channel | Enable, name, waveform, frequency, amplitude, offset, phase |
| Shape | Waveform-specific parameters (§4) |
| Fault injection | Noise, spikes, drift, dropouts, quantization (§6) |
| Run and limits | Run mode, burst cycles, soft start/stop, output limits, full scale |
| Live status | Output, raw value, state, actual frequency, completed cycles, limit active |

State numbers: 0 stopped · 1 starting · 2 running · 3 stopping · 4 burst complete.

### Self-test
**Run self-test** checks every waveform and helper against known values (20 checks) and lists each check with
expected and actual value. *All passed: true* means the signal math is correct on this target.

---

## 3. Channel parameters

| Parameter | Unit | Range / default | Notes |
|---|---|---|---|
| Enable | – | off | Channel runs only while Enable and Run are both on |
| Name | – | CH1 … CH8 | Up to 20 characters |
| Waveform | – | Sine | See §4 |
| Frequency | Hz | 0.001 … 400 (at 250 µs), default 1 | Clamped to 1/(10·cycle time): at least 10 samples per period. Changing it while running never makes the output jump |
| Amplitude | EU (peak) | default 1 | Output = offset + amplitude × waveform |
| Offset | EU | default 0 | |
| Phase | deg | default 0 | Shifts the waveform within its period; use **Sync** to align channels |
| Run mode | – | Continuous | **Burst**: stops after *Burst cycles* periods (1 = one-shot); restart by switching Enable or Run off and on |
| Burst cycles | periods | 1 | |
| Soft start/stop | s | 0 (off) | Ramps the output in/out when starting or stopping |
| Limit min / max | EU | −10 / +10 | Always applied last, after all faults. *Limit active* shows when it clips |
| Full scale | EU | 10 | The EU value that maps to raw ±32767 (EL4xxx-style) |

All channel settings are **persistent**: they survive a TwinCAT restart. After a software update that changes the configuration structure, settings may be restored only partly; new fields start at their defaults.

---

## 4. Waveforms

| Waveform | What it does | Shape parameters |
|---|---|---|
| **Sine** | Standard sine, starts at 0 rising | – |
| **Square** | +1 for the first *duty cycle* % of the period, −1 for the rest. Also a pulse train | Duty cycle (%) |
| **Triangle** | Rises for *symmetry* % of the period, falls for the rest; starts at 0 rising. 0 % or 100 % gives a sawtooth | Symmetry (%) |
| **Sawtooth** | Linear ramp over each period, starting at 0 | Direction: rising/falling |
| **Noise** | Random signal. Uniform: evenly spread in ±amplitude. Gaussian: amplitude = 3 standard deviations | Type, seed (same seed → same sequence) |
| **DC** | Constant: output = offset + amplitude | – |
| **Step** | Offset until *delay* has passed after start, then offset + amplitude | Step delay (s) |
| **Ramp** | Rises from offset to offset + amplitude over *duration* after start, then holds | Ramp duration (s) |
| **Sweep** | Sine whose frequency sweeps from *start* to *stop* in *time*, linearly or logarithmically; optionally repeats. Ignores the channel frequency; *Live status → Frequency* shows the current sweep frequency | Start Hz, stop Hz, time (s), type, repeat |
| **Damped sine** | Sine at the channel frequency that decays with time constant *decay* after each start or sync | Decay (s) |
| **Table** | User-defined shape: up to 32 points spread evenly over one period, linearly interpolated. Default table: 0, 1, 0, −1. Points are set over ADS (`GVL_SigGen.aConfig[n].stShape.aPoints`, `nPointCount`) | Table points |
| **Trapezoid** | Rises for *rise* %, stays high for *high* %, falls for *fall* % of the period, low for the rest. Defaults 20/30/20 % | Rise, high, fall (%) |

Step, Ramp and Damped sine count time from the moment the channel starts (or **Sync**).

---

## 5. Presets

**Apply preset** overwrites all 8 channels and syncs them. Channels a preset doesn't use are reset and disabled.

| Preset | Channels |
|---|---|
| All off | Every channel reset to defaults and disabled |
| 3-phase 50 Hz | L1–L3: 50 Hz sine, amplitude 5, phases 0°/120°/240° |
| Waveform gallery | CH1–CH8: sine, square, triangle, sawtooth, noise, DC (2.5), table, sweep (1→20 Hz); amplitude 5 |
| Noisy sensor | *Sensor*: 0.5 Hz sine with Gaussian noise, spikes and drift · *Sensor lossy*: same plus dropouts and quantization · *Reference*: clean signal |
| Frequency sweep | *Log sweep*: 1→100 Hz in 10 s · *Lin sweep*: 1→50 Hz in 5 s; amplitude 5, repeating |
| Step response | *Step*, *Ramp*, *Ringing* (5 Hz damped sine), *Step train* (0.25 Hz square); amplitude 5 |

---

## 6. Fault injection

Faults are applied to the running signal in this order: noise → spikes → drift → dropout → quantization, then the
limits. Each fault has its own switch; all are off by default.

| Fault | Parameters | Effect |
|---|---|---|
| Added noise | Amplitude (EU), type | Adds uniform or Gaussian noise (Gaussian: amplitude = 3 σ) |
| Spikes | Rate (1/s), magnitude (EU), width (samples) | Random short spikes of random sign, on average *rate* per second |
| Drift | Rate (EU/s), limit (EU) | A slowly growing offset that reverses at ±limit |
| Dropouts | Rate (1/s), duration (s), mode | The signal is lost for *duration*: it holds its last value or drops to 0 |
| Quantization | Step (EU) | Rounds to multiples of *step*, like a coarse ADC/DAC |

Faults use their own random sequence (seed in the configuration), so a run is reproducible.

---

## 7. Using TwinCAT Scope

Open `scope/SignalGenerator.tcscopex` and start recording. It shows `GVL_SigGen.aStatus[1..8].fValue` at the PLC
cycle time. Signals are only meaningful in Scope up to about 1/10 of the sample rate (400 Hz at 250 µs).

## 8. ADS interface (for scripts and tests)

| Symbol | Purpose |
|---|---|
| `GVL_SigGen.aConfig[1..8]` | Channel configuration (`ST_ChannelConfig`), persistent |
| `GVL_SigGen.aStatus[1..8]` | Channel status (`ST_ChannelStatus`): `fValue`, `nRaw`, `eState`, … |
| `GVL_SigGen.stCmd` | `bRun`, `bSync`, `ePreset` + `bApplyPreset`, `bRunSelfTest` (pulses are reset by the PLC) |
| `GVL_SigGen.stSelfTest` | Self-test results |

## 9. Troubleshooting

| Symptom | Check |
|---|---|
| Output stays 0 | Is **Run** on *and* the channel **Enabled**? State 4 = burst complete: switch Enable off and on |
| Frequency doesn't go above a value | Limited to 1/(10 × cycle time), 400 Hz at 250 µs |
| Output flat at a value | *Limit active* = true: raise the limits, or lower amplitude/offset/faults |
| Sweep ignores the frequency field | Expected: the sweep uses its start/stop settings |
| Channels not in phase | Press **Sync** |
| HMI shows no values | PLC not running, or the HMI server lost the ADS connection |

---

## 10. For developers: adding a waveform

The design follows SOLID: a new waveform changes no existing waveform.

1. Add a value to `E_Waveform` (append; values are stored in persistent configurations).
2. Create `FB_<Name> EXTENDS FB_WaveformBase` in `Waveforms` and implement `Sample` (return −1…+1 or 0…1;
   the channel applies amplitude and offset). Override `Reset` only if the waveform keeps state.
3. Add the instance and one line to the factory `FB_SignalChannel.M_SelectWaveform`.
4. If it needs parameters, add them to `ST_ShapeParams`.
5. Add the option to the HMI waveform lists, a check to `FB_SelfTest`, and a row to this guide.

Interfaces: `I_Waveform` (Reset, Sample), optional `I_FrequencySource` (InstantFrequency, queried with
`__QUERYINTERFACE`), `I_SignalModifier` (Reset, Apply), `I_AnalogOutput` (Write, Value, Raw). To drive real
hardware, implement `I_AnalogOutput` for an EL4xxx terminal and inject it in `FB_SignalGenerator`.
