# Lab 2: Debug the Signal

**Workshop time:** about 45 minutes

This version of MiniSignalGen builds with no errors or warnings, and it's still wrong. The people using it have filed bug reports, which are in `BUG_REPORTS.md` in the lab folder. The reports describe what they saw, not why it happened, and like most bug reports they may not line up neatly with the actual causes.

You probably won't get through all of them, and that's fine. Choose the ones that look interesting.

## Set up Claude for this lab

These steps connect Claude to TwinCAT for this project only. If you already did the optional global setup at the end of this section, skip step 3.

**1. Check the basics.** Open Windows PowerShell and run:

```powershell
claude --version
node --version
```

Both should print a version number. If either fails, ask your instructor before going further.

**2. Open the project.** In TcXaeShell, open `Lab2_Debugging\MiniSignalGen.sln`. Then, in PowerShell, go to the same folder:

```powershell
cd "<where you unpacked the labs>\Lab2_Debugging"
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

## Where to start

Activate the project first (Claude should ask for your OK), then try something like:

> Read BUG_REPORTS.md and the code. Don't change anything yet. Which report do you want to look at first, and what's your theory?

> Reproduce report 1 on the running PLC and show me the measurements. Then tell me the root cause and how sure you are.

> Before you fix this, tell me what measurement would prove your theory wrong.

## A loop that works well

1. **Reproduce** the symptom on the running PLC and get a number.
2. **Explain** the cause, pointing at the actual line of code.
3. **Fix** the smallest thing that addresses that cause.
4. **Measure again** with the same test.
5. **Check nothing else moved.** Then commit, so the next bug starts from a clean point.

## What to watch for

- **Plausible isn't proven.** Claude can often spot a likely bug from reading the code. Ask it to back that up with a measurement.
- **Capture window matters.** Some problems take a long time to show up, and some happen in a moment. Talk through what window and sample rate you need.
- **Reports and causes aren't one-to-one.** Keep an eye out for fixes that change more than you expected.
- **Your measurement tool can only show what it samples.** If a result looks odd, ask whether it's the signal or the measurement.

## If you finish early

- Ask Claude to write a repeatable self-check for the bugs you fixed.
- Look through the code for a bug nobody has reported yet.
- Write your own bug report in vague, frustrated language and see how well Claude copes with it.

## Talk about it

- Which bug would have taken you the longest alone?
- Did Claude ever settle on the wrong theory? What changed its mind?
- How did asking for evidence change the quality of the answers?
