# Lab 4: From Idea to Spec to Build

**Workshop time:** about 90 minutes

You start with an empty TwinCAT solution and an idea. Claude interviews you, you turn that into a spec and a plan, and then Claude builds the first phase. You won't finish a whole project in 90 minutes, and you don't need to. The point is to feel how much a good spec changes what you get.

## Set up Claude for this lab

These steps connect Claude to TwinCAT for this project only. If you already did the optional global setup at the end of this section, skip step 3.

**1. Check the basics.** Open Windows PowerShell and run:

```powershell
claude --version
node --version
```

Both should print a version number. If either fails, ask your instructor before going further.

**2. Open the project.** In TcXaeShell, open `Lab4_SpecToBuild\Lab4_SpecToBuild.sln`. Then, in PowerShell, go to the same folder:

```powershell
cd "<where you unpacked the labs>\Lab4_SpecToBuild"
```

**3. Add the MCP servers to this project.** These two commands create a `.mcp.json` file in the lab folder:

```powershell
$addons = "C:\Program Files (x86)\Beckhoff\TwinCAT\3.1\Components\CoAgentAddons"
$workbench = "$addons\TcCoAgentWorkbench\package\mcp-workbench.js"
$search = "$addons\CoAgentSearch\.venv\Scripts\ba-filesearch-mcp.exe"

claude mcp add --scope project sysman-mcp -- node $workbench
claude mcp add --scope project infosys-search -- $search
```

- `sysman-mcp` lets Claude work in the open TwinCAT project: code, builds, errors, activation.
- `infosys-search` lets Claude look things up in the Beckhoff documentation.

**4. Start Claude and check the connection.**

```powershell
claude
```

Claude Code asks whether to trust the folder and use the project's MCP servers. Say yes. Then type `/mcp` and confirm both servers show as connected.

Use Sonnet or Opus for these labs. `/model` shows or changes the current model. Please don't switch to Fable.

**5. Install the PLC read/write module (once per laptop).** This is how Claude reads and writes live PLC values in these labs. Open a second Windows PowerShell window, go to the same lab folder, and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "Install-Module TcXaeMgmt -Scope CurrentUser"
```

Answer yes if it asks about NuGet or the PowerShell Gallery. If it can't reach the Gallery, install the backup copy included with the labs:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ..\Install-TcXaeMgmt-Backup.ps1
```

**6. Check the real-time core before the first activation.** Laptops and VMs differ here, so have Claude look rather than assuming. Paste this into Claude:

> Read the TwinCAT real-time settings with sysman-mcp. Tell me how many cores this machine has, which are isolated, and which core the runtime and PlcTask are set to. Don't change anything yet. Recommend a core and wait for my OK.

Inside a VM, the runtime usually only reaches Run on an isolated core. If no core is isolated, ask your instructor, because changing that can need a reboot.

<details open>
<summary><strong>Optional: add the servers globally</strong></summary>

Global setup makes the servers available in every folder, so you won't need step 3 again. Run these once:

```powershell
$addons = "C:\Program Files (x86)\Beckhoff\TwinCAT\3.1\Components\CoAgentAddons"
$workbench = "$addons\TcCoAgentWorkbench\package\mcp-workbench.js"
$search = "$addons\CoAgentSearch\.venv\Scripts\ba-filesearch-mcp.exe"

claude mcp add --scope user sysman-mcp -- node $workbench
claude mcp add --scope user infosys-search -- $search
```

Project setup is easier to share, because `.mcp.json` travels with the project. Global setup is more convenient on your own machine. To undo it, run `claude mcp remove sysman-mcp -s user` and `claude mcp remove infosys-search -s user`.

</details>

## Pick an idea

Your own idea is best, especially something from real work (leave out anything customer-confidential). If nothing comes to mind, try one of these:

- **Tank filling:** level control with pumps, valves, alarms and high/low limits.
- **Conveyor sorter:** route items to bins based on simulated sensors.
- **Elevator:** floors, call buttons, doors and scheduling.
- **Batch mixer:** recipes, steps, timers and a hold state.
- **Traffic intersection:** signal phases, pedestrian requests and fault handling.

Simulate the hardware in the PLC so you don't need any I/O.

## A rough path

| Step | About | What happens |
|---|---|---|
| Interview | 20 min | Claude asks, you decide |
| Spec | 10 min | You read it and argue with it |
| Plan | 10 min | Break it into phases you can verify |
| Build phase 1 | 35 min | Claude builds, you review and test |
| Wrap up | 15 min | Commit, compare, talk about it |

Skip around if your session wants to go a different way.

## Kick off the interview

Write your own opening, or start from this one:

> I want to build **[your idea]** as a TwinCAT 3 PLC project in the empty solution open in TcXaeShell. Don't write any code yet. Interview me about what it should do. Ask a few questions at a time, push on things I've left vague, and point out decisions I haven't thought about, like failure modes, operator actions and how we'll test it without hardware.

Answer however you like. "I don't know, what would you recommend?" is a perfectly good answer.

## Turn it into a spec and plan

> Write what we agreed into docs/SPEC.md. Keep it short. List anything still undecided as open questions.

Read it properly. This is the cheapest moment in the whole project to change your mind.

> Now write docs/PLAN.md: small phases, each ending in something we can verify on the running PLC. Also write a CLAUDE.md for this project with our conventions, the tools available, how to verify work, and a rule that activation, PLC start/stop and writing PLC values need my OK.

Tell Claude what tools it has: `sysman-mcp`, `infosys-search`, and the TcXaeMgmt PowerShell module for reading and writing live values. There's no ADS MCP server in this setup. Also tell it to run TcXaeMgmt commands from a temporary script with `powershell -NoProfile -ExecutionPolicy Bypass -File <file>`, because the default script policy can block the module.

## Build phase 1

> Build phase 1 only, following the plan. When it's done, prove it works on the running PLC with measured values, then stop and show me.

A couple of practical notes:

- A new PLC project starts with a 10 ms task on core 0. Ask Claude to set the task to 1 ms on the core you agreed in setup step 6 **before** the first activation.
- Ask Claude to commit at each checkpoint, so you always have a good state to go back to. Press Save All in TcXaeShell first, because code changes may only be in the IDE's memory.

## If you have time left

- Start phase 2. Or change a requirement and see how well the spec and plan absorb it.
- Open a fresh session with `/clear` and ask Claude to pick up from the docs alone. Are they good enough?
- Ask Claude to review the code against the spec and list where they disagree.

## Talk about it

- What did the interview make you think about that you'd have missed?
- Where did the build differ from what you pictured? Was the spec the reason?
- What would you put in a CLAUDE.md for your real projects?
