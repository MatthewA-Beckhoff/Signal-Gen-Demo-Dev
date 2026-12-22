# MiniSignalGen — Build Fix Report

Follow-up to `BuildErrorReport.md`. This report records what was changed, how it was checked, and what is still open.

| | Before | After |
|---|---|---|
| `plc_build` result | ❌ **Failed: 23 errors**, 0 warnings, 0 fatal | ✅ **Succeeded: 0 errors, 0 warnings, 0 fatal** |
| Library references | Tc2_Standard, Tc3_Module | Tc2_Standard, Tc3_Module, **Tc2_System 3.10.2.0** |
| POUs changed | — | GVL_Config, FB_Channel, FB_Sine.Sample, FB_Triangle.Sample, MAIN |
| Unchanged | | ST_ChannelConfig, E_Waveform, GVL_Status, FB_Square, FB_Capture, GVL_Capture, PlcTask |
| Duty cycle unit decision | Inconsistent | **Option A: percent** (0–100, as the struct's comment and default already said) |

How the work was done: every change went through `sysman-mcp` in the open TcXaeShell (`plc_add_library`, `plc_write_code`), and the result was built with `plc_build`. No project file was edited on disk.

> ⚠ **The changes are in the IDE's memory only.** Press **Save All** in TcXaeShell before any git commit. Nothing has been committed.
> ⚠ **Not yet checked on the target.** Nothing was activated, the PLC was not started, and no values were written. A clean build doesn't prove the signals are right. See section 4.

---

## 1. Fix summary

```mermaid
flowchart LR
    subgraph Before["Before: 23 errors"]
      E1["E1 fFrequency → fFreqHz (9)"]
      E2["E2 Triangle unqualified (2)"]
      E3["E3 MOD on LREAL (1)"]
      E4["E4 fDuty param name (1)"]
      E5["E5 fPhse typo (3)"]
      E6["E6 missing ';' (1)"]
      E7["E7 i undeclared (4)"]
      E8["E8 Tc2_System missing (2)"]
      E9["E9 FB assigned to LREAL (hidden)"]
    end
    E1 & E2 --> F1[GVL_Config rewritten]
    E1 & E3 & E4 --> F2[FB_Channel patched]
    E5 --> F3[FB_Sine.Sample]
    E6 --> F4[FB_Triangle.Sample]
    E7 & E9 --> F5[MAIN]
    E8 --> F6[Library reference added]
    F1 & F2 & F3 & F4 & F5 & F6 --> OK(["plc_build ✅ 0 errors / 0 warnings"])
```

| # | Error (before) | Fix applied | Where | Status |
|---|---|---|---|---|
| E1 | `fFrequency` not defined / no component of `stCfg` (9×) | References changed to the struct's real member name `fFreqHz` | GVL_Config ×3, FB_Channel ×1 | ✅ Fixed |
| E2 | `Triangle` not defined; cannot convert to `E_WAVEFORM` (2×) | Qualified as `E_Waveform.Triangle` (the enum is `qualified_only`) | GVL_Config | ✅ Fixed |
| E3 | `MOD is not defined for REAL` | Phase wrap rewritten as an add plus a conditional subtract of 1.0 | FB_Channel | ✅ Fixed |
| E4 | `fDuty` not defined | Named parameter changed to `fDutyRatio := stCfg.fDutyCycle / 100.0` | FB_Channel | ✅ Fixed (option A) |
| E4b | Unit mismatch (not a compile error) | Channel 2 initial value changed from `0.25` to `25.0` (%) | GVL_Config | ✅ Fixed (option A) |
| E5 | `fPhse` not defined (3×) | Typo corrected to `fPhase` | FB_Sine.Sample | ✅ Fixed |
| E6 | `';' expected instead of 'ELSE'` | `;` added after `Sample := 2.0 - 4.0 * fPhase` | FB_Triangle.Sample | ✅ Fixed |
| E7 | `i` not defined (4×) | `i : INT;` declared | MAIN declaration | ✅ Fixed |
| E8 | `GETCURTASKINDEXEX` not defined (2×) | Library reference **Tc2_System** (latest, resolved to 3.10.2.0) added | Project references | ✅ Fixed |
| E9 | *(hidden)* FB instance assigned to LREAL | Changed to `aChannel[i].fOutput` | MAIN | ✅ Fixed before it could show up |

---

## 2. Code changes (before → after)

### 2.1 Library references
```diff
  Tc2_Standard  3.4.7.0
  Tc3_Module    3.4.7.0
+ Tc2_System    3.10.2.0
```

### 2.2 GVL_Config
```diff
  aChannel : ARRAY[1..3] OF ST_ChannelConfig := [
-   (bEnable := TRUE, eWaveform := E_Waveform.Sine,   fFrequency := 1.0, fAmplitude := 5.0),
-   (bEnable := TRUE, eWaveform := E_Waveform.Square, fFrequency := 2.0, fAmplitude := 5.0, fDutyCycle := 0.25),
-   (bEnable := TRUE, eWaveform := Triangle,          fFrequency := 1.0, fAmplitude := 5.0)];
+   (bEnable := TRUE, eWaveform := E_Waveform.Sine,     fFreqHz := 1.0, fAmplitude := 5.0),
+   (bEnable := TRUE, eWaveform := E_Waveform.Square,   fFreqHz := 2.0, fAmplitude := 5.0, fDutyCycle := 25.0),
+   (bEnable := TRUE, eWaveform := E_Waveform.Triangle, fFreqHz := 1.0, fAmplitude := 5.0)];
```

### 2.3 FB_Channel (implementation)
```diff
  // at least 10 samples per period
- fFreq := LIMIT(0.001, stCfg.fFrequency, 0.1 / fDt);
+ fFreq := LIMIT(0.001, stCfg.fFreqHz, 0.1 / fDt);

- fPhase := (fPhase + fFreq * fDt) MOD 1.0;
+ // MOD is integer-only; one subtraction suffices because the LIMIT above caps the step at 0.1 per cycle
+ fPhase := fPhase + fFreq * fDt;
+ IF fPhase >= 1.0 THEN
+     fPhase := fPhase - 1.0;
+ END_IF
  ...
  E_Waveform.Square:
-     fWave := fbSquare.Sample(fPhase := fPhase, fDuty := stCfg.fDutyCycle);
+     fWave := fbSquare.Sample(fPhase := fPhase, fDutyRatio := stCfg.fDutyCycle / 100.0);
```

Why a subtraction and not a library modulo: `LIMIT(…, 0.1 / fDt)` guarantees `fFreq·fDt ≤ 0.1`, so the phase never goes past 1.1 and one subtraction always brings it back into 0..1. No extra library is needed, and the cost per cycle is constant.

### 2.4 FB_Sine.Sample
```diff
- Sample := SIN(6.283185307179586 * fPhse);
+ Sample := SIN(6.283185307179586 * fPhase);
```

### 2.5 FB_Triangle.Sample
```diff
  ELSIF fPhase < 0.75 THEN
-     Sample := 2.0 - 4.0 * fPhase
+     Sample := 2.0 - 4.0 * fPhase;
  ELSE
```

### 2.6 MAIN
```diff
  VAR
      aChannel  : ARRAY[1..3] OF FB_Channel;
      fbCapture : FB_Capture;
      fDt       : LREAL;
+     i         : INT;
  END_VAR
  ...
- GVL_Status.aOutput[i] := aChannel[i];
+ GVL_Status.aOutput[i] := aChannel[i].fOutput;
```

All five edited POUs were read back from the IDE after the write to confirm the text matches the above.

---

## 3. Updated structure (as built)

```mermaid
classDiagram
    direction LR
    class MAIN {
        <<PROGRAM>>
        -aChannel : ARRAY[1..3] OF FB_Channel
        -fbCapture : FB_Capture
        -fDt : LREAL
        -i : INT ✚
    }
    class FB_Channel {
        <<FUNCTION_BLOCK>>
        +fDt : LREAL (in)
        +stCfg : ST_ChannelConfig (in/out)
        +fOutput : LREAL (out)
        +nRaw : INT (out)
        -fPhase, fFreq, fWave : LREAL
    }
    class FB_Sine { +Sample(fPhase) LREAL }
    class FB_Square { +Sample(fPhase, fDutyRatio) LREAL }
    class FB_Triangle { +Sample(fPhase) LREAL }
    class FB_Capture { <<FUNCTION_BLOCK>> }
    class ST_ChannelConfig {
        <<STRUCT>>
        +bEnable : BOOL
        +eWaveform : E_Waveform
        +fFreqHz : LREAL  Hz
        +fAmplitude : LREAL  V peak
        +fOffset : LREAL  V
        +fDutyCycle : LREAL  % (0..100)
    }
    class Tc2_System {
        <<LIBRARY ✚>>
        +GETCURTASKINDEXEX() DINT
    }
    MAIN *-- "3" FB_Channel
    MAIN *-- FB_Capture
    FB_Channel *-- FB_Sine
    FB_Channel *-- FB_Square
    FB_Channel *-- FB_Triangle
    FB_Channel ..> ST_ChannelConfig
    MAIN ..> Tc2_System
    FB_Capture ..> Tc2_System
```

Data flow for the duty cycle, now consistent end to end:

```mermaid
flowchart LR
    A["GVL_Config.aChannel[2].fDutyCycle<br/>25.0 (%)"] --> B["FB_Channel<br/>÷ 100.0"] --> C["FB_Square.Sample<br/>fDutyRatio = 0.25"] --> D["+1 for phase &lt; 0.25<br/>−1 otherwise"]
```

---

## 4. Verification

| Check | Result | Evidence |
|---|---|---|
| Compiles | ✅ | `plc_build` on `TIPC^MiniSignalGenPlc`: 0 errors, 0 warnings, 0 fatal |
| Code as intended | ✅ | Each edited POU read back with `plc_read_code` after the write |
| Task cycle time | ✅ unchanged | `PlcTask.TcTTO` `<CycleTime>1000</CycleTime>` (1 ms) |
| Signals correct on the target | ⏳ **not run** | Needs activation, a PLC start and a capture write, which all need your approval |

### Proposed runtime check (needs your OK)

1. Activate the configuration and start the PLC (`sysman-mcp activate`, PLC start).
2. Run `powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\Invoke-Capture.ps1`. This writes `GVL_Capture.nDivider` and `bStart` and changes no signal settings.
3. Compare the measurements with the expected values:

| Ch | Frequency | Peaks | Mean | High time | Largest step |
|---|---|---|---|---|---|
| 1 Sine | 1.00 Hz | ±5.00 V | ≈ 0 V | 50 % | ≈ 0.031 V |
| 2 Square | 2.00 Hz | ±5.00 V | −2.50 V | 25 % | 10 V (edges) |
| 3 Triangle | 1.00 Hz | ±5.00 V | ≈ 0 V | 50 % | ≈ 0.020 V |

---

## 5. Open items

- **Save All** in TcXaeShell, then commit when you ask (nothing has been committed).
- Runtime verification (section 4), pending your approval.
- Optional, not done because they're outside the scope of fixing the build:
  - Rename `i` to `nCh` to follow the `n` prefix convention.
  - Replace the literal constants (`0.001`, `0.1`, `10.0`, `32767.0`, `1.0E-7`) with named constants.
  - Confirm that a disabled channel should output 0 V and ignore `fOffset`.
