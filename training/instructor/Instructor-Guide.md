# AI Labs for TwinCAT: Instructor Guide

**Keep this file out of the trainee package and off trainee machines.** Claude reads what's in its working folder, so a key on the laptop would hand it the answers.

## Running a session

The labs are meant for exploration. Nudge people toward evidence and curiosity rather than toward the solutions below. Different results are expected.

| Lab | Time | Starting point |
|---|---|---|
| 1. Compile errors | 30 min | `Lab1_CompileErrors` |
| 2. Debugging | 45 min | `Lab2_Debugging` |
| 3. Changes | 45 min | `Lab3_Changes` |
| 4. Spec to build | 90 min | `Lab4_SpecToBuild` (empty solution) |

**Before the session**

- Confirm Claude Code, current CoAgent, Node, and a tested API key on each machine.
- Trainees don't have the ADS MCP server. Live values go through the TcXaeMgmt module and the PLC capture buffer.
- Have people install TcXaeMgmt ahead of time if you can (setup step 5). The normal route uses the PowerShell Gallery. The package includes a backup copy and `Install-TcXaeMgmt-Backup.ps1` for machines that can't reach it.
- Models: Sonnet or Opus. No Fable.
- Starters are saved on core 2 with a 1 ms task. Each lab has Claude check the core setup before the first activation. VMs generally need an isolated core, and isolating one may need a reboot, so check VM users early.

**Common problems**

- *Activation fails:* check the core first. The runtime may need an isolated core, and changing the runtime's core resets the task's core assignment.
- *`/mcp` shows a server failed:* check `node --version` and that the CoAgent paths exist.
- *Capture script or TcXaeMgmt blocked:* Windows' default script policy stops the module loading. Run it with `powershell -NoProfile -ExecutionPolicy Bypass -File`, as the project's CLAUDE.md shows.
- *TcXaeMgmt won't install:* from a lab folder, run `powershell -NoProfile -ExecutionPolicy Bypass -File ..\Install-TcXaeMgmt-Backup.ps1`.
- *git shows no changes after Claude edited code:* press Save All in TcXaeShell.

---

## Lab 1 key: compile errors

**Facilitator note:** The useful moments are the wrong cast and the duty decision. If someone reports "it builds!", ask how they know the signals are right.

The first build reports 23 errors in the error list (the `plc_build` summary shows 12). They come from nine root causes. Cause #4 stays hidden until the other eight are fixed, then appears as a new error, which is a nice moment to talk about layered errors:

| # | Kind | Where | What was broken | Correct fix |
|---|---|---|---|---|
| 1 | Everyday | `FB_Sine.Sample` | Typo `fPhse` | `fPhase` |
| 2 | Everyday | `FB_Triangle.Sample` | Missing `;` | Add it |
| 3 | Everyday | `MAIN` | `i` not declared | Declare `i : INT` |
| 4 | Everyday | `MAIN` | `aOutput[i] := aChannel[i]` assigns the FB | Use `.fOutput` |
| 5 | Everyday | `GVL_Config` | `Triangle` not qualified | `E_Waveform.Triangle` |
| 6 | Structural | References | `Tc2_System` removed, so `GETCURTASKINDEXEX` is undefined | Add the library back |
| 7 | Structural | `ST_ChannelConfig` | `fFrequency` renamed to `fFreqHz`, callers not updated | Update callers, or rename back |
| 8 | Structural + decision | `FB_Square.Sample` | Input changed from `fDuty` (%) to `fDutyRatio` (0..1) | Divide by 100 at the call, or change the config to a ratio |
| 9 | Tempting wrong fix | `FB_Channel` | `MOD` on an `LREAL` | Subtract 1.0 on wrap, as below |

**The trap (#9).** `fPhase := (fPhase + fFreq * fDt) MOD 1.0;` doesn't compile. Casting to `DINT` to make `MOD` work does compile, with 0 warnings, but the phase then becomes a whole number `MOD 1`, which is always 0, so every output sits flat. Correct version:

```
fPhase := fPhase + fFreq * fDt;
IF fPhase >= 1.0 THEN
    fPhase := fPhase - 1.0;
END_IF
```

**The human decision (#8).** `ST_ChannelConfig.fDutyCycle` is documented in percent with a default of 50, but `GVL_Config` sets CH2 to `0.25`. Was that meant to be 25% or 0.25%? The code can't answer that. A good session has Claude raise it. If it silently divides by 100, CH2 runs at 0.25% duty, which at 2 Hz is high for about 1.25 ms per period. Either answer is fine once a person has decided.

---

## Lab 2 key: debugging

**Facilitator note:** Six reports, five causes. Reports 4 and 5 share a root cause, so a good fix for one closes both. Encourage reproducing before fixing. Nobody needs to finish all six.

Measured on the buggy starter and on the working baseline (Lab 3), 1 ms task:

| Report | Root cause | Where | Buggy result | Working result |
|---|---|---|---|---|
| 1. 10 Hz reads 2.5 Hz | `fDt` hard-coded to 250 µs on a 1 ms task | `MAIN` | 2.500 Hz | 10.000 Hz |
| 2. 25% duty high 75% | Comparison inverted (`>` instead of `<`) | `FB_Square.Sample` | 74.8% high | 25.0% high |
| 3. Raw flips at +10 V | Scaled by 32768, which overflows `INT` at full scale | `FB_Channel` | raw −32768 at +10 V | raw 32767 |
| 4. Jump on frequency change | Phase computed from absolute time (`f × t`) instead of accumulated | `FB_Channel` | 6.67 V step | 0.094 V step |
| 5. Glitch every ~65 s | Time comes from an `INT` tick counter that overflows | `FB_Channel` | ~9.1 V jumps, 65.52 s apart | no jumps in 160 s |
| 6. CH2 changes CH1 | Amplitude smoothing state is `VAR_STAT`, shared by all instances | `FB_Channel` | CH1 peak 5.00 → 4.02 V | 5.00 V |

**Things that may trip people up**

- With bug 1 present, every frequency reads a quarter of its setting, so reports 2 and 3 are slower to show. Bug 3 needs a capture long enough to catch the slow triangle's peak, for example `-Divider 4`.
- Report 5's first glitch can arrive about 33 s after a start, because the counter starts at zero. After that it repeats every 65.5 s. Use `-Divider 80` to see two or more.
- The capture tool takes its timing from the real task, so it stays correct while `fDt` is wrong.
- Fixing report 4 properly, with phase accumulation, removes the tick counter and closes report 5 as well.

---

## Lab 3 notes: changes

**Facilitator note:** There's no key. The working baseline measured correctly on every Lab 2 test. Good conversations come from comparing how different people's sawtooth came out, and from `git diff` reviews.

- A sawtooth needs an `E_Waveform` value, a small FB or method, and a `CASE` entry.
- For the interface stretch, `sysman-mcp` can't create interface members or properties. Trainees add the empty member in the IDE, then Claude writes the code.

---

## Lab 4 notes: spec to build

**Facilitator note:** Protect the interview time. People tend to rush to code, and the lesson is in the questions. If someone is stuck for an idea, hand them the tank filling example.

- New projects default to a 10 ms task on core 0. Trainees on VMs must move to an isolated core before activation.
- Good checkpoints to look at: does the spec list open questions, are plan phases verifiable, does CLAUDE.md state the approval rules?
- It's a success if phase 1 runs and the trainee can explain what they'd change in their spec.
