# Signal Generator — Project Specification

**Status:** Draft v0.1 — under review
**Platform:** TwinCAT 3.1.4026 (XAE Shell), TwinCAT HMI 14.3, local runtime
**Purpose:** An 8-channel software signal generator for testing and demonstrations (TwinCAT Scope, simulated analog outputs). It is built live by an LLM agent (Claude Code) to demonstrate AI-assisted PLC/HMI development.

---

## 1. Goals

1. Generate 8 independent, configurable signals in real time at a 250 µs cycle.
2. Offer the classic waveforms plus test-oriented signals (sweep, step, damped sine), and *fault injection* (noise, spikes, drift, dropouts) to simulate real-world sensor problems.
3. Show clean object-oriented IEC 61131-3 design (interfaces and SOLID principles) that is easy to extend: adding a waveform must not require changing existing waveforms.
4. Provide an HMI to operate every channel and a built-in help page.
5. Be *hardware-ready*: the outputs are simulated today, but swapping in a real EL4xxx terminal changes only the output component.

## 2. Out of scope

- Real I/O mapping, oversampling terminals
- TwinCAT Analytics
- Embedded HMI Scope (TF2300)
- TcUnit or any third-party test framework
- HMI user management/login, recipe files

## 3. Runtime and timing

| Item | Value |
|---|---|
| Target | Local runtime (VMware VM), one isolated real-time core |
| PLC task | `PlcTask`, cycle time **250 µs** |
| Sample time `dt` | Read at runtime from the task info, never hard-coded |
| Max signal frequency | `1 / (10 · dt)` = **400 Hz** at 250 µs (10 samples per period minimum); values above are clamped |
| CPU budget | Generator execution time < 25 % of the cycle (≈ 60 µs) |

**Phase-continuous generation:** each channel keeps a phase accumulator (`phase += f · dt`, wrapped to 0…1). Changing frequency while running never causes a jump in the output.

## 4. Waveforms

All waveforms produce a normalized value (−1…+1, or 0…1 for level types). The channel applies amplitude, offset and modifiers.

| # | Waveform | Shape parameters | Tier |
|---|---|---|---|
| 1 | Sine | — | 1 |
| 2 | Square | Duty cycle % (also gives a pulse train) | 1 |
| 3 | Triangle | Symmetry % (50 = symmetric) | 1 |
| 4 | Sawtooth | Direction (rising / falling) | 1 |
| 5 | Noise | Type (uniform / Gaussian), seed | 1 |
| 6 | DC | — (output = offset + amplitude) | 1 |
| 7 | Step | Delay before step (s) | 2 |
| 8 | Ramp | Ramp duration (s), then hold | 2 |
| 9 | Sweep (chirp) | Start Hz, stop Hz, sweep time, linear/log, repeat | 2 |
| 10 | Damped sine | Decay time constant (s), restart each burst | 2 |
| 11 | Arbitrary (table) | Up to 32 points, linear interpolation | 2 |

- **Tier 1** is built live in the core build phases.
- **Tier 2** is built live if time allows; otherwise it is loaded from the rehearsal checkpoint.
- One extra waveform (e.g. *Trapezoid* or *Exponential*) is deliberately left unbuilt. It is the closing "extend it with one prompt" demo of the open/closed principle.

**Noise and randomness:** use a built-in seedable PRNG (xorshift) with Box–Muller for Gaussian. There's no library dependency, and the same seed gives a repeatable signal.

## 5. Channel parameters (per channel, 1…8)

| Group | Parameter | Range / default |
|---|---|---|
| General | Enable, Name | FALSE, "CH1"… |
| | Waveform | E_Waveform, default Sine |
| Basic | Frequency (Hz) | 0.001 … 400, default 1.0 |
| | Amplitude (peak, EU) | 0 … 10, default 1.0 |
| | Offset (EU) | −10 … 10, default 0 |
| | Phase (deg) | −360 … 360, default 0 |
| Shape | Duty cycle %, symmetry %, sawtooth direction, noise type/seed, sweep, damping, step/ramp, table | see §4 |
| Run mode | Continuous / Burst (N cycles; N = 1 is one-shot) | Continuous |
| | Soft start/stop ramp time (s) | 0 … 10, default 0 |
| Limits | Output min / max (EU), always applied last | −10 / +10 |
| Output scaling | Engineering range ↔ raw INT (EL4xxx style, ±10 V ↔ ±32767) | ±10 V |

**Configuration is `PERSISTENT`**, so it survives a TwinCAT restart.

### 5.1 Modifiers (fault injection), applied in this fixed order

1. **Added noise**: uniform/Gaussian, amplitude (EU)
2. **Spikes**: average rate (1/s), magnitude (EU), width (samples)
3. **Drift**: rate (EU/s), max magnitude, auto-reverse
4. **Dropout**: average rate (1/s), duration (s), hold-last or zero
5. **Quantization**: step size (EU), simulating ADC/DAC resolution
6. **Limit/clamp**: always active, always last

### 5.2 Channel status (read-only)

Output value (EU), raw INT value, running, burst complete, limit active, completed cycle count, instantaneous frequency (sweep).

## 6. Global functions

- **Start all / Stop all** (respects soft ramps)
- **Sync**: reset all channel phase accumulators in the same cycle, so phase offsets between channels are exact
- **Presets** (built in, one command applies to all 8 channels):
  1. *All off*
  2. *3-phase 50 Hz*: CH1–3 sine, 0°/120°/240°
  3. *Waveform gallery*: one of each Tier 1 waveform at 1 Hz
  4. *Noisy sensor*: sine with Gaussian noise, spikes and drift
  5. *Frequency sweep*: 1 → 100 Hz log sweep (Tier 2)
  6. *Step response*: step plus ramp test signals (Tier 2)
- **Self-test**: on command, checks every waveform against known values (e.g. sine at phase 0.25 = 1.0) and reports pass/fail per test in a status structure. This is the framework-free test strategy.

## 7. PLC architecture (SOLID)

```
MAIN
 └─ FB_SignalGenerator              global commands, presets, sync, self-test
     └─ aChannels[1..8] : FB_SignalChannel
          ├─ itfWaveform  : I_Waveform        ← FB_Sine, FB_Square, ... (one instance each per channel)
          ├─ aModifiers[] : I_SignalModifier  ← FB_NoiseModifier, FB_SpikeModifier, ...
          └─ itfOutput    : I_AnalogOutput    ← FB_SimulatedAnalogOutput (later: FB_EL4xxxOutput)
```

| Principle | Where it shows |
|---|---|
| **S**ingle responsibility | Waveforms only shape, modifiers only distort, the output only scales/writes, the channel only orchestrates |
| **O**pen/closed | A new waveform = one new FB implementing `I_Waveform` plus one enum value and one factory line |
| **L**iskov substitution | Any `I_Waveform` works in any channel; any `I_AnalogOutput` works in any channel |
| **I**nterface segregation | Small, separate interfaces (`I_Waveform`, `I_SignalModifier`, `I_AnalogOutput`) |
| **D**ependency inversion | The channel depends on interfaces, never on concrete FBs; the output is injected |

Rules:
- No dynamic memory (`__NEW`) in the real-time task. Instances are static and selected through interface references.
- Common behaviour is shared through abstract base FBs (`FB_WaveformBase`, `FB_ModifierBase`).
- Every interface reference is checked for validity before use.

## 8. HMI (TwinCAT HMI 14.3, desktop 1920×1080, Base theme, Beckhoff colours)

| Page | Content |
|---|---|
| **Header** (always visible) | Title, navigation, Run (all enabled channels), Sync, preset selector + Apply |
| **Overview** | 8 channel cards: name, running badge, enable, waveform, frequency, amplitude, offset, output value, limit badge, −10…+10 gauge |
| **Channel detail** | Channel buttons 1–8; all parameters from §5 in four cards (channel + run/limits, shape, fault injection, live status); shape parameters are labelled with their waveform |
| **Self-test** | Run button, counters, all-passed badge, results table (check, passed, expected, actual) |
| **Help** | User guide content (from `docs/USER_GUIDE.md`) |

The HMI binds directly to the PLC configuration/status symbols over ADS (no HMI-side logic beyond visibility). The bound pages are generated by `scripts/Build-HmiPages.ps1`; inputs use TwoWay bindings.

## 9. Measurement

A **TwinCAT Scope** configuration is prepared *before* the demo (not built live). It's a YT chart with all 8 channel outputs (EU), at a 250 µs sample time and a 2 s display window.

## 10. Verification and acceptance criteria

1. PLC build: **0 errors, 0 warnings** in project code.
2. Activation and run on the local runtime with no task cycle-time exceedances under normal operation.
3. The LLM checks itself over ADS (ads-mcp sampling) that:
   - a 10 Hz sine has a measured period of 100 ms ±2 %, peak = amplitude ±1 %, mean = offset ±1 %
   - a 50 % square has a duty cycle of 50 % ±1 sample
   - the 3-phase preset has 120° ±1° between channels
   - limits are never exceeded with all modifiers enabled
4. The PLC self-test reports all tests passing.
5. Every HMI page loads in LiveView, every parameter writes to the PLC and live values update.
6. `docs/USER_GUIDE.md` and the HMI help page are complete and match the delivered behaviour.

## 11. Deliverables

- TwinCAT solution: TwinCAT project with PLC + HMI project
- TwinCAT Scope configuration (prepared ahead)
- `docs/SPEC.md` (this document), `docs/PLAN.md`, `docs/USER_GUIDE.md`
- HMI Help page
- Git history with a tag per completed phase
