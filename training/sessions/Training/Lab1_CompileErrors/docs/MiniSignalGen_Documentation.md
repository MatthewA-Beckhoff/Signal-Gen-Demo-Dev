# MiniSignalGen: Project Documentation and Build-Error Resolution Notes

Status: **all build errors fixed (2026-12-21). `plc_build`: 0 errors, 0 warnings.** Section 6 lists what was decided and changed. Sections 4–5 are kept as the record of the original problems. Sources: the code was read from the open TcXaeShell through `sysman-mcp` (`plc_structure`, `plc_read_code`), the errors came from `sysman-mcp plc_build` (date 2026-12-21), and the API facts come from Beckhoff InfoSys through `infosys-search`.

---

## 1. Overview

MiniSignalGen is a TwinCAT 3 PLC project that generates three analog-style signals (sine, square, triangle) in software. Nothing is connected to real I/O: each channel produces a value in volts (`LREAL`, clamped to ±10 V) and a 16-bit raw value scaled like an analog output terminal (±32767 = ±10 V). A built-in capture tool records all three channels so the signal can be checked offline (`tools/Invoke-Capture.ps1` → `capture.csv`).

| Item | Value (measured from the project) |
|---|---|
| TwinCAT solution | `MiniSignalGen.sln` / `MiniSignalGen.tsproj` |
| PLC project | `MiniSignalGenPlc` |
| Task | `PlcTask`, `CycleTime = 10000 × 100 ns = 1 ms`, calls `MAIN` |
| Target | `<Local>` (169.254.2.174.1.1), state **Config** at the time of reading |
| I/O devices / links | 0 / 0 (outputs are simulated) |
| Libraries referenced | `Tc2_Standard`, `Tc3_Module` (**`Tc2_System` is missing**, see E8) |

### Project tree

```
MiniSignalGenPlc
├── References        Tc2_Standard, Tc3_Module
├── DUTs
│   ├── E_Waveform          enum  (qualified_only, strict)
│   └── ST_ChannelConfig    struct
├── GVLs
│   ├── GVL_Config          channel settings (inputs)
│   └── GVL_Status          channel outputs
├── POUs
│   ├── FB_Channel          one signal channel (phase accumulator + waveform select)
│   ├── FB_Sine    .Sample  waveform shape
│   ├── FB_Square  .Sample  waveform shape
│   ├── FB_Triangle.Sample  waveform shape
│   └── MAIN                cyclic program
├── Tools
│   ├── FB_Capture          sample recorder
│   └── GVL_Capture         capture buffers + control flags
└── PlcTask → MAIN
```

---

## 2. UML diagrams

(Mermaid. They render in VS Code, GitHub, and most Markdown viewers.)

### 2.1 Class diagram

```mermaid
classDiagram
    direction LR

    class E_Waveform {
        <<enumeration>>
        <<qualified_only, strict>>
        Sine = 0
        Square = 1
        Triangle = 2
    }

    class ST_ChannelConfig {
        <<struct>>
        +bEnable : BOOL = FALSE
        +eWaveform : E_Waveform = Sine
        +fFreqHz : LREAL = 1.0
        +fAmplitude : LREAL = 1.0  "peak"
        +fOffset : LREAL = 0.0
        +fDutyCycle : LREAL = 50.0  "%, square only"
    }

    class GVL_Config {
        <<GVL, qualified_only>>
        +aChannel : ARRAY[1..3] OF ST_ChannelConfig
    }

    class GVL_Status {
        <<GVL, qualified_only>>
        +aOutput : ARRAY[1..3] OF LREAL  "volts"
        +aRaw : ARRAY[1..3] OF INT  "±32767 = ±10 V"
    }

    class GVL_Capture {
        <<GVL, qualified_only>>
        +nSIZE : UDINT = 2000  "CONSTANT"
        +bStart : BOOL
        +nDivider : UDINT = 1
        +bBusy : BOOL
        +bDone : BOOL
        +nCount : UDINT
        +fSamplePeriod : LREAL  "s"
        +aCh1..aCh3 : ARRAY[0..nSIZE-1] OF LREAL
        +aRaw1..aRaw3 : ARRAY[0..nSIZE-1] OF INT
    }

    class MAIN {
        <<PROGRAM>>
        -aChannel : ARRAY[1..3] OF FB_Channel
        -fbCapture : FB_Capture
        -fDt : LREAL
    }

    class FB_Channel {
        <<FUNCTION_BLOCK>>
        +fDt : LREAL  "VAR_INPUT"
        +stCfg : ST_ChannelConfig  "VAR_IN_OUT"
        +fOutput : LREAL  "VAR_OUTPUT"
        +nRaw : INT  "VAR_OUTPUT"
        -fbSine : FB_Sine
        -fbSquare : FB_Square
        -fbTriangle : FB_Triangle
        -fPhase : LREAL  "0..1"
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

    MAIN *-- "3" FB_Channel
    MAIN *-- "1" FB_Capture
    FB_Channel *-- FB_Sine
    FB_Channel *-- FB_Square
    FB_Channel *-- FB_Triangle
    GVL_Config o-- "3" ST_ChannelConfig
    ST_ChannelConfig --> E_Waveform
    FB_Channel ..> ST_ChannelConfig : reads (IN_OUT)
    MAIN ..> GVL_Config : passes aChannel[i]
    MAIN ..> GVL_Status : writes
    FB_Capture ..> GVL_Status : reads
    FB_Capture ..> GVL_Capture : reads/writes
```

### 2.2 Component / data-flow diagram

```mermaid
flowchart LR
    subgraph PC["Engineering PC / PowerShell"]
        TcX["TcXaeMgmt\n(Write-TcValue / Read-TcValue)"]
        Cap["tools/Invoke-Capture.ps1\n→ capture.csv + stats"]
    end

    subgraph RT["TwinCAT runtime – PlcTask 1 ms"]
        CFG[(GVL_Config.aChannel)]
        MAIN[MAIN]
        CH["FB_Channel ×3"]
        ST[(GVL_Status\naOutput / aRaw)]
        FBC[FB_Capture]
        GC[(GVL_Capture\nbuffers + flags)]
        SYS[["TwinCAT_SystemInfoVarList\n._TaskInfo[].CycleTime"]]
    end

    TcX -- "ADS write settings" --> CFG
    CFG --> MAIN --> CH --> MAIN --> ST
    SYS -- "fDt" --> MAIN
    SYS -- "fSamplePeriod" --> FBC
    ST --> FBC --> GC
    Cap -- "ADS: bStart, nDivider" --> GC
    GC -- "ADS: read buffers when bDone" --> Cap
```

### 2.3 Sequence diagram: one PLC cycle

```mermaid
sequenceDiagram
    participant T as PlcTask (1 ms)
    participant M as MAIN
    participant SI as _TaskInfo
    participant C as FB_Channel[i]
    participant W as FB_Sine/Square/Triangle
    participant S as GVL_Status
    participant K as FB_Capture

    T->>M: cyclic call
    M->>SI: GETCURTASKINDEXEX() → CycleTime
    SI-->>M: 10000 (×100 ns)
    M->>M: fDt := 10000 × 1e-7 = 0.001 s
    loop i = 1..3
        M->>C: call(fDt, stCfg := GVL_Config.aChannel[i])
        alt stCfg.bEnable = FALSE
            C->>C: fPhase := 0, outputs := 0, RETURN
        else enabled
            C->>C: fFreq := LIMIT(0.001, f, 0.1/fDt)
            C->>C: fPhase := wrap(fPhase + fFreq·fDt)
            C->>W: Sample(fPhase [, duty])
            W-->>C: fWave ∈ [-1, 1]
            C->>C: fOutput := LIMIT(-10, offset + amp·fWave, 10)
            C->>C: nRaw := fOutput / 10 · 32767
        end
        M->>S: aOutput[i] := fOutput, aRaw[i] := nRaw
    end
    M->>K: fbCapture()
    K->>S: read aOutput / aRaw (every nDivider cycles while busy)
```

### 2.4 State diagram: FB_Capture

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Busy : bStart = TRUE (from ADS)\n reset bStart, nDivider := MAX(nDivider,1),\n fSamplePeriod := CycleTime·nDivider,\n nCount := 0, bDone := FALSE, nTick := 0
    Busy --> Busy : nTick = 0 → store sample[nCount], nCount += 1\n nTick := (nTick+1) mod nDivider
    Busy --> Done : nCount >= nSIZE (2000)\n bBusy := FALSE, bDone := TRUE
    Done --> Busy : bStart = TRUE
```

### 2.5 Activity diagram: FB_Channel body

```mermaid
flowchart TD
    A([start]) --> B{stCfg.bEnable?}
    B -- no --> Z["fPhase := 0\nfOutput := 0, nRaw := 0"] --> R([RETURN])
    B -- yes --> C["fFreq := LIMIT(0.001 Hz, freq, 0.1 / fDt)\n(≥ 10 samples per period → max 100 Hz at 1 ms)"]
    C --> D["fPhase := wrap(fPhase + fFreq·fDt) into [0,1)"]
    D --> E{stCfg.eWaveform}
    E -- Sine --> S1["fWave := SIN(2π·fPhase)"]
    E -- Square --> S2["fWave := +1 if fPhase < duty else −1"]
    E -- Triangle --> S3["fWave := piecewise linear\n0→1→−1→0"]
    E -- other --> S4["fWave := 0"]
    S1 & S2 & S3 & S4 --> F["fOutput := LIMIT(−10, fOffset + fAmplitude·fWave, 10)"]
    F --> G["nRaw := LREAL_TO_INT(fOutput / 10 · 32767)"]
    G --> H([end])
```

---

## 3. How it works

### 3.1 Timing
`MAIN` reads the task's configured cycle time from `TwinCAT_SystemInfoVarList._TaskInfo[GETCURTASKINDEXEX()].CycleTime`. InfoSys documents that value as a multiple of 100 ns ([PlcTaskSystemInfo](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/714821259.html)). With the configured `10000` the result is `fDt = 0.001 s`. Every channel gets the same `fDt`, so changing the task cycle time keeps the frequencies correct.

### 3.2 Phase accumulator (`FB_Channel`)
Each channel keeps a normalized phase `fPhase ∈ [0, 1)`. Each cycle it advances by `fFreq · fDt` and wraps at 1.0. The waveform FBs are pure shape functions of that phase, so frequency handling lives in one place and all three shapes behave the same way.

- **Frequency clamp:** `LIMIT(0.001, f, 0.1 / fDt)` caps the frequency so every period has at least 10 samples. At 1 ms that allows 0.001 Hz to 100 Hz.
- **Disable:** when `bEnable = FALSE` the phase resets to 0 and both outputs go to 0, so a re-enabled channel starts at phase 0.
- **Scaling:** `fOutput = fOffset + fAmplitude · fWave`, clamped to ±10 V. `nRaw = fOutput/10 · 32767`, the usual ±10 V analog-output INT scaling.

### 3.3 Waveforms
| FB | Formula (phase p ∈ [0,1)) | Range |
|---|---|---|
| `FB_Sine.Sample` | `SIN(2π·p)` | −1…1 |
| `FB_Square.Sample` | `+1` if `p < fDutyRatio`, else `−1`. `fDutyRatio` is 0…1 | ±1 |
| `FB_Triangle.Sample` | `4p` (p<0.25); `2−4p` (p<0.75); `4p−4` (otherwise) | −1…1, starts at 0 rising, same phase as the sine |

### 3.4 Configuration defaults (`GVL_Config`, as intended)
| Ch | Waveform | Freq | Amplitude | Duty |
|---|---|---|---|---|
| 1 | Sine | 1 Hz | 5 V peak | – |
| 2 | Square | 2 Hz | 5 V peak | 25 % (written as `0.25`, see J1) |
| 3 | Triangle | 1 Hz | 5 V peak | – |

### 3.5 Capture tool (`FB_Capture` / `GVL_Capture`)
The PowerShell script writes `nDivider` and sets `bStart`. Inside the PLC, `FB_Capture` then stores `GVL_Status` every `nDivider`-th cycle into six 2000-entry ring-less buffers until they are full, and sets `bDone`. It computes `fSamplePeriod` from the task's own cycle time, independent of `MAIN`'s `fDt`, so a timing bug in the signal code shows up in the measurement instead of being hidden by it. At 1 ms: divider 1 = 2 s window, divider 80 = 160 s.

---

## 4. Build errors

`plc_build` on `TIPC^MiniSignalGenPlc`: **23 errors, 0 warnings, 0 fatal.** They come from **9 root causes**:

| # | POU / line | Compiler messages | Root cause |
|---|---|---|---|
| E1 | `GVL_Config` lines 4–6 | 3× C0046 `Identifier 'fFrequency' not defined`, 3× C0018 `'fFrequency' is no valid assignment target` | The struct member is named `fFreqHz`, but the initializer uses `fFrequency`. |
| E2 | `GVL_Config` line 6 | C0046 `Identifier 'Triangle' not defined`, C0032 `Cannot convert type 'Unknown type: 'Triangle'' to type 'E_WAVEFORM'` | `E_Waveform` is `qualified_only`, so the bare `Triangle` must be written `E_Waveform.Triangle`. |
| E3 | `FB_Channel` impl line 9 | C0046, C0004 `'fFrequency' is no component of 'stCfg'`, C0077 | Same name mismatch as E1: `stCfg.fFrequency` vs `fFreqHz`. |
| E4 | `FB_Channel` impl line 11 | C0208 `MOD is not defined for REAL` | `MOD` accepts integer types only (InfoSys: BYTE…ULINT, [MOD](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2528880779.html)). `fPhase` is LREAL. |
| E5 | `FB_Channel` impl line 17 | C0046 `Identifier 'fDuty' not defined` | The call uses `fDuty :=`, but `FB_Square.Sample`'s input is called `fDutyRatio`. |
| E6 | `FB_Sine.Sample` line 1 | C0046 `'fPhse' not defined`, 2× C0077 | Typo: `fPhse` → `fPhase`. |
| E7 | `FB_Triangle.Sample` line 4/5 | C0189 `';' expected instead of 'ELSE'` | Missing `;` after `Sample := 2.0 - 4.0 * fPhase`. |
| E8 | `MAIN` line 2, `FB_Capture` line 5 | 2× C0046 `Identifier 'GETCURTASKINDEXEX' not defined` | `GETCURTASKINDEXEX` is in **Tc2_System** ([InfoSys](https://infosys.beckhoff.com/content/1033/tcplclib_tc2_system/31018507.html)), and the project doesn't reference that library. |
| E9 | `MAIN` lines 4–7 | 4× C0046 `Identifier 'i' not defined` | The loop counter `i` is never declared. |

Check: 6 + 2 + 3 + 1 + 1 + 3 + 1 + 2 + 4 = **23**.

### 4.1 Latent compile error (hidden right now, will show up once E9 is fixed)
| # | POU / line | Problem |
|---|---|---|
| L1 | `MAIN` line 6: `GVL_Status.aOutput[i] := aChannel[i];` | This assigns an `FB_Channel` instance to an `LREAL`. The compiler can't evaluate it yet because `i` is undefined. It should be `aChannel[i].fOutput`. |

### 4.2 Logic issues that compile but would give a wrong signal
| # | Where | Problem |
|---|---|---|
| J1 | `ST_ChannelConfig.fDutyCycle` ↔ `FB_Square.Sample.fDutyRatio` ↔ `GVL_Config` ch 2 | **Unit mismatch.** The struct says `%` with a default of `50.0`. The square FB expects a 0…1 ratio. The channel-2 initializer writes `0.25`. If the value is passed straight through, a default channel (50.0) would sit at +1 permanently, because `fPhase < 50` is always true, and channel 2 would read as 0.25 %. This **compiles cleanly**, so a clean build would not catch it. |

---

## 5. Proposed resolution (awaiting your approval)

All edits would go through `sysman-mcp` (`plc_write_code` for code, `plc_add_library` for E8), then `plc_build`. No project files would be edited on disk, and the Automation Interface isn't needed for any of this.

| # | Proposed fix |
|---|---|
| E1 + E3 | Pick one name for the frequency field. **Proposal:** keep the struct's `fFreqHz`, because the unit is in the name, and change the 3 initializers in `GVL_Config` and the one use in `FB_Channel`. (The alternative is renaming the struct member to `fFrequency`. Either works. **Your call.**) |
| E2 | `eWaveform := E_Waveform.Triangle` in `GVL_Config`. |
| E4 | Replace the `MOD` line with an explicit wrap: <br>`fPhase := fPhase + fFreq * fDt;`<br>`IF fPhase >= 1.0 THEN fPhase := fPhase - 1.0; END_IF`<br>A single subtraction is enough because the clamp keeps the step ≤ 0.1. No extra library needed. |
| E5 | Rename the call argument to `fDutyRatio :=`, with the unit conversion from J1. |
| E6 | `Sample := SIN(6.283185307179586 * fPhase);` |
| E7 | Add the `;` after `2.0 - 4.0 * fPhase`. |
| E8 | Add the **Tc2_System** library reference (`plc_add_library`). I'd keep the existing `_TaskInfo[GETCURTASKINDEXEX()]` form. Optional hardening is the InfoSys pattern of checking `nTaskIdx > 0` before indexing `_TaskInfo`. |
| E9 | Declare `i : INT;` in `MAIN`'s `VAR` block. |
| L1 | `GVL_Status.aOutput[i] := aChannel[i].fOutput;` |
| J1 | **Needs your decision on units.** Proposal: keep `fDutyCycle` in **percent** (it matches the struct comment and the 50.0 default and is friendlier for an operator), set channel 2 to `fDutyCycle := 25.0`, and convert at the call site: `fDutyRatio := stCfg.fDutyCycle / 100.0` (using a named constant rather than a bare 100). The alternative is changing the struct to a 0…1 ratio (default 0.5, comment updated) and leaving channel 2 at 0.25. |

### 5.1 Verification plan after the fixes
1. `plc_build`: target 0 errors, 0 warnings.
2. *(Needs your OK: activation + PLC start)* Activate the configuration and start the PLC so the signals can be measured.
3. Run `tools/Invoke-Capture.ps1` (default divider: 2 s window) and check against expectations:
   - Ch1 sine: 1.00 Hz, peaks ±5.00 V, mean ≈ 0.
   - Ch2 square: 2.00 Hz, ±5.00 V, high time 25 % = 125 ms per period.
   - Ch3 triangle: 1.00 Hz, ±5.00 V, mean ≈ 0, largest step ≈ 4·5 V·1 Hz·1 ms = 0.02 V.
4. Report the measured numbers.

### 5.2 Minor notes (not errors, not proposed unless you want them)
- `6.283185307179586` (2π) appears as a literal in `FB_Sine`. A named constant would be cleaner.
- `0.001`, `0.1`, `10.0`, `32767.0` in `FB_Channel` are limits and scaling factors that could become named constants.

---

## 6. Resolution log (applied 2026-12-21)

### 6.1 Decisions (made by the project owner)
| Question | Decision |
|---|---|
| Duty-cycle unit (J1) | **Percent** in the config. Channel 2 = `25.0`, converted to a ratio when `FB_Square.Sample` is called. |
| Frequency field name (E1/E3) | **Keep `fFreqHz`** and update the uses. |
| Phase wrap (E4) | **Subtract 1.0** when `fPhase >= 1.0`. |
| Task index (E8) | **Library only.** No `> 0` guard added. |
| Percent → ratio factor | **Local constant** `fPERCENT_TO_RATIO : LREAL := 0.01` in `FB_Channel` (`VAR CONSTANT`). |
| Loop counter (E9) | **`i : INT`** in `MAIN`. |
| Tc2_System version | **`*` (always newest)**, which resolved to 3.10.2.0. |

### 6.2 Changes made (all through `sysman-mcp`)
| Fix | Object | Change |
|---|---|---|
| E8 | References | Added `Tc2_System` (`*`, resolved 3.10.2.0) |
| E1, E2, J1 | `GVL_Config` | `fFrequency` → `fFreqHz` (×3); `Triangle` → `E_Waveform.Triangle`; ch 2 `fDutyCycle := 0.25` → `25.0` |
| E3 | `FB_Channel` | `stCfg.fFrequency` → `stCfg.fFreqHz` |
| E4 | `FB_Channel` | `MOD 1.0` replaced by add + `IF fPhase >= 1.0 THEN fPhase := fPhase - 1.0; END_IF` |
| E5, J1 | `FB_Channel` | `fDuty := stCfg.fDutyCycle` → `fDutyRatio := stCfg.fDutyCycle * fPERCENT_TO_RATIO`; new `VAR CONSTANT fPERCENT_TO_RATIO` |
| E6 | `FB_Sine.Sample` | `fPhse` → `fPhase` |
| E7 | `FB_Triangle.Sample` | Added missing `;` |
| E9 | `MAIN` | Declared `i : INT;` |
| L1 | `MAIN` | `aChannel[i]` → `aChannel[i].fOutput` |

### 6.3 Build result
`plc_build TIPC^MiniSignalGenPlc`: **succeeded, 0 errors, 0 warnings, 0 fatal.**

### 6.4 Runtime verification (approved by the project owner)
Activated with `sysman-mcp activate` (restart in RUN). The PLC was already running after activation; the separate `start` command returned ADS 1810 (already in that state). The capture ran with `tools/Invoke-Capture.ps1`, divider 1: 2000 samples, 1 ms apart, 2 s.

| Ch | Freq Hz | Max V | Min V | Mean V | High % | Max step V | Raw max/min | Expected | Result |
|---|---|---|---|---|---|---|---|---|---|
| CH1 sine | 1 | 5 | −5 | 0 | 50.1 | 0.0314 | 16384 / −16384 | 1 Hz, ±5 V, step 2π·5·1·0.001 = 0.0314 V | ✅ |
| CH2 square | 2 | 5 | −5 | −2.5 | 25 | 10 | 16384 / −16384 | 2 Hz, ±5 V, 25 % high, mean 5·(0.25−0.75) = −2.5 V | ✅ |
| CH3 triangle | 1 | 5 | −5 | 0 | 50.1 | 0.02 | 16383 / −16383 | 1 Hz, ±5 V, step 4·5·1·0.001 = 0.02 V | ✅ |

Raw ±16384 for 5 V matches `5/10 · 32767 = 16383.5`, rounded. The triangle's raw peak of 16383 means the sampled phase never lands exactly on 0.25, so its peak is a hair under 5 V. That's expected.

### 6.5 Still open
- The changes may exist only in the IDE's memory until **Save All** is pressed in TcXaeShell.
- The minor notes in 5.2 (named constants for 2π and the scaling limits) were not applied.
