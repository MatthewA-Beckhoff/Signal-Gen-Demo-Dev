# Presentation runbook

Two hours: about an hour of slides while Phase 1 builds in the background, then the live phases, a recap and Q&A.
Slides: `presentation/LLM_Development_with_Claude.html` (keys: **P** presenter window with notes and timer, **T** timer,
**M** menu). The plan's phase details are in `docs/PLAN.md`; this page is only the order of events.

## The day before

- [ ] A full dry run has passed and its tags are renamed to `checkpoint/phase-1` … `phase-6`
      (`git tag -l "checkpoint/*"` lists six).
- [ ] `.claude/settings.json` = `setup/claude-settings.proposed.json`. Delete `.claude/settings.local.json`:
      it holds "don't ask again" approvals from rehearsals, so activation would no longer prompt on stage.
- [ ] One restore tested end to end, from the dry-run branch (`dryrun-2`, a throwaway branch):
      `./scripts/Restore-Checkpoint.ps1 -Tag checkpoint/phase-3 -Activate`. The PLC runs and LiveView shows values.
- [ ] Claude Code is logged in to the Max plan (`/status`).
- [ ] Scope configuration `scope/SignalGenerator.tcscopex` is in the repo and opens.

## 60 minutes before

**Reset the target** (in the VM):
1. In TcXaeShell: TwinCAT → **Restart TwinCAT (Config Mode)**.
2. Delete `C:\ProgramData\Beckhoff\TwinCAT\3.1\Boot\Plc\Port_851*`. These hold the rehearsal program and its
   persistent channel settings; a new PLC with the same name would load them.

**Reset the repo and the solution:**
3. TcXaeShell: File → Close Solution.
4. PowerShell in the repo root:
   ```powershell
   git switch -C live demo-start
   git clean -fd -- SignalGenerator SignalGeneratorHMI
   Remove-Item -Recurse -Force SignalGenerator\SignalGenPlc -ErrorAction SilentlyContinue
   git status        # must be clean
   ```
   The PLC folder isn't in `demo-start`, but `git clean` leaves it behind because it only holds ignored files
   (compile cache, library copies, a stray `.claude` folder). Phase 1 creates it again.
5. Open `SignalGenerator\SignalGenerator.sln`. Wait until the HMI project has loaded (its engineering server starts).
6. `./scripts/Update-HmiMcpConfig.ps1` (the HMI MCP ports change on every solution open).

**Start the tools:**
7. Start `claude` in the repo root. `/mcp` must show sysman-mcp, ads-mcp, infosys-search, hmi-designer and hmi-server as connected.
8. Open LiveView in a browser tab (TcXaeShell: HMI project → LiveView, or the engineering URL), full screen at 1920×1080.
   The pages show empty values until Phase 4.
9. Open TwinCAT Scope with `scope/SignalGenerator.tcscopex`; don't record yet.
10. Open the slides, press **P** for the presenter window, and go to slide 1.

**Window order for Alt+Tab** (one screen over Teams): slides, Claude Code terminal, TcXaeShell, LiveView, Scope.
Make the terminal font large (at least 16 pt).

## Timeline

| Clock | Slide | What you do | Approvals to expect |
|---|---|---|---|
| 0:00 | 1 | Welcome | |
| 0:02 | 2 | Terminal: `Read docs/PLAN.md and execute Phase 1.` Let the room watch the PLC tree appear for 2–3 minutes, then back to the slides. | none |
| 0:05–1:02 | 3–32 | Concepts, cost, best practice. Glance at the terminal at the section breaks. | |
| 1:02 | 33–34 | Live build overview | |
| 1:04 | 35 | Review Phase 1: PLC tree, `I_Waveform`, `M_SelectWaveform`, `git log --oneline`, `/usage` | |
| 1:09 | 36 | `Execute Phase 2.` When it asks, approve activation and the writes. After activation it logs the IDE in: switch to TcXaeShell, expand `aStatus[1]` in `GVL_SigGen` and let the room watch the values change as the writes land. When the table appears, open Scope and start recording. | activate, HMI write (preset), ADS writes |
| 1:17 | 37 | `Execute Phase 3.` In Scope, apply *Noisy sensor* when it is done. | activate, ADS writes |
| 1:29 | 38 | `Execute Phase 4.` At the end, show LiveView: change a frequency on the Overview, pick channel 3 on the Channel page. | activate, symbol mapping request, HMI writes |
| 1:37 | 39 | `Execute Phase 5.` Show `docs/USER_GUIDE.md` (Markdown preview) and the Help page in LiveView. | none expected |
| 1:43 | 40 | Copy the Phase 6 prompt from the slide. At the end: `git diff --stat HEAD~1`, LiveView Channel page (channel 7), Scope. | activate, HMI writes |
| 1:53 | 41 | Recap: fill in the numbers (see below) | |
| 1:57 | 42 | Takeaways, Q&A | |

The presenter window's timer shows the planned clock time for each slide; a phase timer starts with the **Start**
button on each phase slide.

## If something goes wrong

| Situation | Action |
|---|---|
| A phase runs more than 5 minutes over budget | Press Esc in Claude Code, then `./scripts/Restore-Checkpoint.ps1 -Tag checkpoint/phase-N -Activate` (N = the phase that overran), then the next phase's prompt. The command is on every phase slide. |
| Phase 1 isn't finished at 1:04 | Let it finish while you do the review. If it isn't done by 1:12: `Restore-Checkpoint.ps1 -Tag checkpoint/phase-1` (no `-Activate`). |
| The HMI MCP tools fail after a restore | The ports changed. The restore script refreshes `.mcp.json`; restart Claude Code with `claude -c`. |
| Activation fails with "build for platform ... failed" | Stale `PlcTask.TcTTO`. Claude knows this from CLAUDE.md; if not, tell it: "check PlcTask.TcTTO". |
| LiveView shows no values | PLC not running, or Phase 4 hasn't mapped the symbols yet. |
| Claude asks for something unexpected | Read it out loud and decide. Saying no is part of the demo. |

## Recap numbers (slide 41)

- Wall-clock time: from the Phase 1 prompt to the end of Phase 6.
- Tokens and API-equivalent cost: `/usage` in Claude Code.
- POUs written: `git diff --stat demo-start HEAD -- SignalGenerator | Select-String TcPOU`.
- Build errors fixed by itself: scroll the terminal, or ask Claude "how many build errors did you fix today?".
- Human approvals: count the prompts you approved.

## Q&A: why is the HMI pre-built?

The rehearsal built the HMI through the hmi-designer MCP. The pages looked right and showed live values, but the inputs
didn't write back: the MCP's control model has no binding mode, so every binding became display-only. That was easy to miss,
because the test wrote the PLC symbols directly instead of going through the controls. The fix was to have Claude write a page
generator from the HMI control schemas and an audit script that checks every binding. The MCP is still used where it works
well: mapping symbols, reading and writing values, inspecting pages, and the static Help page.

## After the session

- `git log --oneline demo-start..live` shows the session's history; keep the branch.
- Before the next demo: repeat "60 minutes before".
