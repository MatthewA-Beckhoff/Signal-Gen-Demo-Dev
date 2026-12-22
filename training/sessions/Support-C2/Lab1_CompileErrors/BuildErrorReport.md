# MiniSignalGen — Code Structure, Function and Build Error Report

| | |
|---|---|
| Project | `MiniSignalGen` → PLC `MiniSignalGenPlc` (TwinCAT 3.1.4026) |
| Task | `PlcTask`, 1 ms (`PlcTask.TcTTO` `<CycleTime>1000</CycleTime>`), priority 20, calls `MAIN` |
| Libraries referenced | `Tc2_Standard`, `Tc3_Module` |
| Build result | **Failed: 23 errors, 0 warnings, 0 fatal** (`plc_build`, run through the open IDE) |
| Root causes | **8 defects** cause all 23 errors. **1 more** is hidden behind them and will show up once they are fixed. |
| Code changed | **None.** This report is analysis only. |

---

## 1. PLC code structure

### 1.1 Project tree

```
MiniSignalGenPlc
├── References      Tc2_Standard, Tc3_Module          (Tc2_System is missing, see E8)
├── DUTs
│   ├── E_Waveform        enum  {Sine=0, Square=1, Triangle=2}  qualified_only, strict
│   └── ST_ChannelConfig  struct: one channel's settings
├── GVLs
│   ├── GVL_Config        aChannel[1..3] : ST_ChannelConfig (initial values)
│   └── GVL_Status        aOutput[1..3] : LREAL (V), aRaw[1..3] : INT
├── POUs
│   ├── MAIN              PROGRAM, cyclic entry point
│   ├── FB_Channel        one channel: phase accumulator + waveform select + scaling
│   ├── FB_Sine           METHOD Sample(fPhase) : LREAL
│   ├── FB_Square         METHOD Sample(fPhase, fDutyRatio) : LREAL
│   └── FB_Triangle       METHOD Sample(fPhase) : LREAL
├── Tools
│   ├── FB_Capture        measurement recorder (used by tools/Invoke-Capture.ps1)
│   └── GVL_Capture       capture control flags + 2000-sample buffers
└── PlcTask (1 ms) ──► MAIN
```

### 1.2 Class diagram

```mermaid
classDiagram
    direction LR

    class MAIN {
        <<PROGRAM>>
        -aChannel : ARRAY[1..3] OF FB_Channel
        -fbCapture : FB_Capture
        -fDt : LREAL
        -i : INT ❌ not declared
    }

    class FB_Channel {
        <<FUNCTION_BLOCK>>
        +VAR_INPUT fDt : LREAL
        +VAR_IN_OUT stCfg : ST_ChannelConfig
        +VAR_OUTPUT fOutput : LREAL
        +VAR_OUTPUT nRaw : INT
        -fbSine : FB_Sine
        -fbSquare : FB_Square
        -fbTriangle : FB_Triangle
        -fPhase : LREAL
        -fFreq : LREAL
        -fWave : LREAL
    }

    class FB_Sine {
        <<FUNCTION_BLOCK>>
        +Sample(fPhase : LREAL) LREAL
    }
    class FB_Square {
        <<FUNCTION_BLOCK>>
        +Sample(fPhase : LREAL, fDutyRatio : LREAL) LREAL
    }
    class FB_Triangle {
        <<FUNCTION_BLOCK>>
        +Sample(fPhase : LREAL) LREAL
    }

    class FB_Capture {
        <<FUNCTION_BLOCK>>
        -nTick : UDINT
        -fCycleTime : LREAL
    }

    class ST_ChannelConfig {
        <<STRUCT>>
        +bEnable : BOOL = FALSE
        +eWaveform : E_Waveform = Sine
        +fFreqHz : LREAL = 1.0
        +fAmplitude : LREAL = 1.0  peak
        +fOffset : LREAL = 0.0
        +fDutyCycle : LREAL = 50.0  percent?
    }

    class E_Waveform {
        <<ENUM>>
        Sine = 0
        Square = 1
        Triangle = 2
    }

    class GVL_Config {
        <<GVL>>
        +aChannel : ARRAY[1..3] OF ST_ChannelConfig
    }
    class GVL_Status {
        <<GVL>>
        +aOutput : ARRAY[1..3] OF LREAL
        +aRaw : ARRAY[1..3] OF INT
    }
    class GVL_Capture {
        <<GVL>>
        +nSIZE : UDINT = 2000 CONSTANT
        +bStart, bBusy, bDone : BOOL
        +nDivider, nCount : UDINT
        +fSamplePeriod : LREAL
        +aCh1..aCh3 : ARRAY OF LREAL
        +aRaw1..aRaw3 : ARRAY OF INT
    }

    MAIN *-- "3" FB_Channel
    MAIN *-- FB_Capture
    FB_Channel *-- FB_Sine
    FB_Channel *-- FB_Square
    FB_Channel *-- FB_Triangle
    FB_Channel ..> ST_ChannelConfig : stCfg (in/out)
    ST_ChannelConfig --> E_Waveform
    GVL_Config o-- "3" ST_ChannelConfig
    MAIN ..> GVL_Config : reads
    MAIN ..> GVL_Status : writes
    FB_Capture ..> GVL_Status : reads
    FB_Capture ..> GVL_Capture : reads / writes
```

---

## 2. PLC functionality

### 2.1 What it does

Three independent signal channels make simulated analog outputs every 1 ms:

| Ch | Waveform | Frequency | Amplitude | Offset | Duty |
|---|---|---|---|---|---|
| 1 | Sine | 1 Hz | 5 V peak | 0 V | — |
| 2 | Square | 2 Hz | 5 V peak | 0 V | `0.25` (unit unclear, see E4) |
| 3 | Triangle | 1 Hz | 5 V peak | 0 V | — |

Each channel produces:
- `GVL_Status.aOutput[n]`: volts, clamped to ±10 V
- `GVL_Status.aRaw[n]`: INT scaled as ±32767 = ±10 V (like a 16-bit analog output terminal)

### 2.2 Cyclic sequence (one 1 ms PLC cycle)

```mermaid
sequenceDiagram
    autonumber
    participant T as PlcTask (1 ms)
    participant M as MAIN
    participant SI as _TaskInfo[]
    participant C as FB_Channel[i]
    participant W as FB_Sine / FB_Square / FB_Triangle
    participant S as GVL_Status
    participant CAP as FB_Capture

    T->>M: cyclic call
    M->>SI: CycleTime of current task (GETCURTASKINDEXEX)
    SI-->>M: 10000 (100 ns units)
    Note over M: fDt = 10000 × 1e-7 = 0.001 s
    loop i = 1..3
        M->>C: aChannel[i](fDt, stCfg := GVL_Config.aChannel[i])
        C->>W: Sample(fPhase [, duty])
        W-->>C: fWave in [-1 .. +1]
        Note over C: fOutput = LIMIT(-10, fOffset + fAmplitude·fWave, 10)<br/>nRaw = fOutput/10 · 32767
        M->>S: aOutput[i] := aChannel[i].fOutput
        M->>S: aRaw[i] := aChannel[i].nRaw
    end
    M->>CAP: fbCapture()
    CAP->>S: sample aOutput / aRaw (when a capture is running)
```

### 2.3 FB_Channel logic

```mermaid
flowchart TD
    A([FB_Channel called]) --> B{stCfg.bEnable?}
    B -- FALSE --> R[fPhase := 0<br/>fOutput := 0<br/>nRaw := 0] --> Z([RETURN])
    B -- TRUE --> F["fFreq := LIMIT(0.001, stCfg.frequency, 0.1 / fDt)<br/><i>max 100 Hz at 1 ms → ≥10 samples per period</i>"]
    F --> P["fPhase := fPhase + fFreq·fDt<br/>wrap into 0..1"]
    P --> S{stCfg.eWaveform}
    S -- Sine --> W1["SIN(2π·fPhase)"]
    S -- Square --> W2["+1 if fPhase &lt; duty, else −1"]
    S -- Triangle --> W3["0→+1→−1→0<br/>piecewise linear on 0 / .25 / .75 / 1"]
    S -- ELSE --> W0["0.0"]
    W1 & W2 & W3 & W0 --> O["fOutput := LIMIT(−10, fOffset + fAmplitude·fWave, +10)"]
    O --> N["nRaw := LREAL_TO_INT(fOutput / 10 · 32767)"] --> E([end])
```

Waveform shapes over one period (phase 0 → 1):

| Phase | 0 | 0.25 | 0.5 | 0.75 | 1 |
|---|---|---|---|---|---|
| Sine | 0 | +1 | 0 | −1 | 0 |
| Triangle | 0 | +1 | 0 | −1 | 0 |
| Square (duty d) | +1 until phase = d, then −1 | | | | |

### 2.4 FB_Capture (measurement tool)

`tools/Invoke-Capture.ps1` sets `GVL_Capture.nDivider`, pulses `bStart`, waits for `bDone`, reads the buffers over ADS and prints frequency, peaks, mean, high time and largest step. FB_Capture reads its sample period from the task's real cycle time, not from the channel code, so it can catch timing errors in the channel code.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Busy : bStart = TRUE<br/>clear bStart, nCount := 0<br/>fSamplePeriod := cycle × nDivider
    Busy --> Busy : every nDivider-th cycle<br/>store aOutput[1..3] + aRaw[1..3] at nCount, nCount += 1
    Busy --> Done : nCount ≥ nSIZE (2000)
    Done --> Busy : bStart = TRUE
```

---

## 3. Build error report

### 3.1 Summary

```mermaid
pie showData title 23 build errors by POU
    "GVL_Config" : 8
    "FB_Channel" : 5
    "MAIN" : 5
    "FB_Sine.Sample" : 3
    "FB_Triangle.Sample" : 1
    "FB_Capture" : 1
```

```mermaid
flowchart LR
    subgraph Root causes
      E1[E1 wrong struct member name<br/>fFrequency vs fFreqHz]
      E2[E2 unqualified enum value<br/>Triangle]
      E3[E3 MOD on LREAL]
      E4[E4 wrong method parameter name<br/>fDuty vs fDutyRatio]
      E5[E5 typo fPhse]
      E6[E6 missing semicolon]
      E7[E7 loop variable i not declared]
      E8[E8 Tc2_System library missing]
    end
    E1 -->|9 errors| G1[GVL_Config ×6<br/>FB_Channel ×3]
    E2 -->|2 errors| G2[GVL_Config]
    E3 -->|1 error| G3[FB_Channel]
    E4 -->|1 error| G3
    E5 -->|3 errors| G4[FB_Sine.Sample]
    E6 -->|1 error| G5[FB_Triangle.Sample]
    E7 -->|4 errors| G6[MAIN]
    E8 -->|2 errors| G7[MAIN, FB_Capture]
```

| # | POU / line | Compiler messages | Root cause | Fix | Errors cleared |
|---|---|---|---|---|---|
| **E1** | `GVL_Config` lines 4–6; `FB_Channel` impl line 9 | C0046 *Identifier 'fFrequency' not defined* (×4), C0018 *'fFrequency' is no valid assignment target* (×3), C0004 *'fFrequency' is no component of 'stCfg'*, C0077 *Unknown type: 'stCfg.fFrequency'* | `ST_ChannelConfig` names the member **`fFreqHz`**, but the code uses `fFrequency` | Use `fFreqHz` in the 3 initialisers and in `FB_Channel` (or rename the struct member, see the note under 3.3) | 9 |
| **E2** | `GVL_Config` line 6 | C0046 *Identifier 'Triangle' not defined*, C0032 *Cannot convert type 'Unknown type: Triangle' to E_WAVEFORM* | `E_Waveform` has `{attribute 'qualified_only'}`, so the value must be written with its type name | `eWaveform := E_Waveform.Triangle` | 2 |
| **E3** | `FB_Channel` impl line 11 | C0208 *MOD is not defined for REAL* | IEC `MOD` only accepts integer types ([Infosys: MOD](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2528880779.html)) | Wrap the phase with a subtraction (code below) | 1 |
| **E4** | `FB_Channel` impl line 17 | C0046 *Identifier 'fDuty' not defined* | The parameter of `FB_Square.Sample` is named **`fDutyRatio`** | `fbSquare.Sample(fPhase := fPhase, fDutyRatio := …)`. **Unit question, see 3.3** | 1 |
| **E5** | `FB_Sine.Sample` line 1 | C0046 *Identifier 'fPhse' not defined*, C0077 ×2 *Unknown type…fPhse* | Typo | `SIN(6.283185307179586 * fPhase)` | 3 |
| **E6** | `FB_Triangle.Sample` line 4 (reported on line 5) | C0189 *';' expected instead of 'ELSE'* | Missing `;` after `Sample := 2.0 - 4.0 * fPhase` | Add the `;` | 1 |
| **E7** | `MAIN` impl lines 4–7 | C0046 *Identifier 'i' not defined* (×4) | FOR loop counter not declared | Declare it in `MAIN`'s `VAR` block: `i : INT;` (or rename it `nCh` to follow the `n` prefix convention) | 4 |
| **E8** | `MAIN` impl line 2; `FB_Capture` impl line 5 | C0046 *Identifier 'GETCURTASKINDEXEX' not defined* (×2) | `GETCURTASKINDEXEX` is part of **Tc2_System** ([Infosys](https://infosys.beckhoff.com/content/1033/tcplclib_tc2_system/31018507.html)), and the project does not reference that library | Add a library reference to `Tc2_System` (`sysman-mcp plc_add_library`) | 2 |
| | | | | **Total** | **23** |

### 3.2 Expected next error (hidden right now)

| # | POU / line | Expected message | Cause | Fix |
|---|---|---|---|---|
| **E9** | `MAIN` impl line 5 | Roughly *Cannot convert type 'FB_Channel' to type 'LREAL'* | `GVL_Status.aOutput[i] := aChannel[i];` assigns the whole FB instance, not its output. The compiler can't report this yet because `i` is undefined. | `GVL_Status.aOutput[i] := aChannel[i].fOutput;` |

### 3.3 Proposed code changes

**GVL_Config** (E1, E2; the duty value depends on the decision below)
```iecst
{attribute 'qualified_only'}
VAR_GLOBAL
	aChannel : ARRAY[1..3] OF ST_ChannelConfig := [
		(bEnable := TRUE, eWaveform := E_Waveform.Sine,     fFreqHz := 1.0, fAmplitude := 5.0),
		(bEnable := TRUE, eWaveform := E_Waveform.Square,   fFreqHz := 2.0, fAmplitude := 5.0, fDutyCycle := 25.0),
		(bEnable := TRUE, eWaveform := E_Waveform.Triangle, fFreqHz := 1.0, fAmplitude := 5.0)];
END_VAR
```

**FB_Channel** implementation, changed lines only (E1, E3, E4)
```iecst
// at least 10 samples per period
fFreq := LIMIT(0.001, stCfg.fFreqHz, 0.1 / fDt);

// MOD is integer-only. One subtraction is enough because the LIMIT above caps the step per cycle at 0.1
fPhase := fPhase + fFreq * fDt;
IF fPhase >= 1.0 THEN
	fPhase := fPhase - 1.0;
END_IF
...
	E_Waveform.Square:
		fWave := fbSquare.Sample(fPhase := fPhase, fDutyRatio := stCfg.fDutyCycle / 100.0);
```

**FB_Sine.Sample** (E5)
```iecst
Sample := SIN(6.283185307179586 * fPhase);
```

**FB_Triangle.Sample** (E6)
```iecst
ELSIF fPhase < 0.75 THEN
	Sample := 2.0 - 4.0 * fPhase;
```

**MAIN** (E7, E9; E8 is the library reference)
```iecst
PROGRAM MAIN
VAR
	aChannel  : ARRAY[1..3] OF FB_Channel;
	fbCapture : FB_Capture;
	fDt       : LREAL;
	i         : INT;
END_VAR
---
	GVL_Status.aOutput[i] := aChannel[i].fOutput;
```

#### ⚠ Decision needed: duty cycle units (E4)

The code disagrees with itself about the unit:

| Location | Says |
|---|---|
| `ST_ChannelConfig.fDutyCycle` | default `50.0`, comment `// %, square only` → **percent** |
| `GVL_Config` channel 2 | `fDutyCycle := 0.25` → **ratio** (25 %) |
| `FB_Square.Sample` | `fDutyRatio // 0..1` → **ratio** |

Both possible fixes compile, but they produce different signals:

- **Option A: percent (proposed above).** Keep the struct as it is. Change `GVL_Config` to `25.0` and pass `fDutyCycle / 100.0`. This matches the struct's comment and default.
- **Option B: ratio.** Change the struct default to `0.5` and its comment to `0..1`. Keep `0.25` and pass `fDutyCycle` straight through.

If you pick neither and just pass `fDutyCycle` through unchanged, the build is clean but the struct default of 50.0 makes every square wave a constant +5 V. If you divide by 100 but leave `0.25`, channel 2 gets a 0.25 % pulse. **This is your call: please confirm A or B.**

A smaller naming choice for E1: change the 4 references to `fFreqHz` (proposed above, because the type definition is the contract that ADS/HMI clients see), or rename the struct member to `fFrequency` (one edit). Both work.

### 3.4 How I'd carry out the fix

1. Add the `Tc2_System` library (`plc_add_library`), then make the code edits above through `sysman-mcp plc_write_code` in the open IDE.
2. `plc_build`: expect 0 errors and 0 warnings. If E9 or anything else shows up, fix it and rebuild.
3. **With your approval:** activate the configuration and start the PLC, then run `tools/Invoke-Capture.ps1` (this writes `GVL_Capture.bStart` and `nDivider`). Expected measurements at the 1 ms task:

   | Ch | Frequency | Peaks | Mean | High time | Largest step |
   |---|---|---|---|---|---|
   | 1 Sine | 1.00 Hz | ±5.00 V | ≈0 V | 50 % | ≈0.031 V (2π·5·1·0.001) |
   | 2 Square | 2.00 Hz | ±5.00 V | −2.5 V | 25 % | 10 V (the edges) |
   | 3 Triangle | 1.00 Hz | ±5.00 V | ≈0 V | 50 % | 0.020 V (20 V/s · 1 ms) |

4. You press **Save All** in TcXaeShell; I commit only when you ask.

---

## 4. Other observations (not build errors)

- When a channel is disabled, it outputs 0 V and ignores `fOffset`. That looks intentional, but worth confirming.
- `fOutput` is clamped to ±10 V, so `fOffset + fAmplitude` above 10 V is silently clipped and nothing is flagged.
- There are literal constants in the code (`0.001`, `0.1`, `10.0`, `32767.0`, `1.0E-7`). Named constants would make the scaling clearer. This is optional for a training project.
- `FB_Sine/Square/Triangle` hold no state. They exist only as containers for `Sample`, which is fine and keeps them easy to extend.
