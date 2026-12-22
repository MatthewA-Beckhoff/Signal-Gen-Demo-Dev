# Lab 3: Change Working Code

**Workshop time:** about 45 minutes

This time MiniSignalGen works. Your job is to add to it without breaking what's already there. Start with one small shared warm-up, then go wherever your curiosity takes you.

## Set up Claude for this lab

These steps connect Claude to TwinCAT for this project only. If you already did the optional global setup at the end of this section, skip step 3.

**1. Check the basics.** Open Windows PowerShell and run:

```powershell
claude --version
node --version
```

Both should print a version number. If either fails, ask your instructor before going further.

**2. Open the project.** In TcXaeShell, open `Lab3_Changes\MiniSignalGen.sln`. Then, in PowerShell, go to the same folder:

```powershell
cd "<where you unpacked the labs>\Lab3_Changes"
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

## Warm-up: add a sawtooth

Everyone does this one, so you can compare results afterward. Try asking for a plan before any code:

> I want to add a sawtooth waveform. Look at how the existing waveforms are built, tell me what you'd change, and wait for my OK.

Then have Claude build it, activate it (with your OK) and measure it. Check that the other waveforms still behave.

## Then pick your own

Choose something from this list, or invent something better:

- **Noise:** add a random or pseudo-random signal.
- **Amplitude limit:** a configurable limit that protects the output.
- **Soft start and stop:** ramp a channel up and down when it's enabled or disabled.
- **Burst mode:** output N cycles, then pause, then repeat.
- **Your idea:** phase offset between channels, a frequency sweep, a new waveform, presets, anything.

Leave some of the details open and see what Claude asks you. For example:

> I want soft start and stop on each channel. Ask me whatever you need to know before you design it.

## What to watch for

- **Scope creep.** Did Claude change things you didn't ask it to? `git diff` will tell you.
- **Fitting in.** Does the new code look like it belongs in this project?
- **Edge cases.** What happens at zero, at the limits, or when a setting changes mid-signal? Ask Claude to try to break its own feature.
- **Real measurements.** Have Claude prove the feature with the capture tool, not just a clean build.

## Stretch: interfaces and properties

The project deliberately avoids these so far. If you want a challenge, ask Claude to refactor the waveforms behind an interface, or expose channel settings through properties.

> Refactor the waveforms to use an interface so a new waveform doesn't touch FB_Channel's logic. Plan it first, and prove the signals are unchanged afterward.

Heads up: `sysman-mcp` can't create interface members or properties. If Claude gets stuck on that, add the empty member yourself in TcXaeShell (right-click, **Add**), then have Claude write the code. Seeing where a tool hits its limit is part of the exercise.

## Talk about it

- How did the plan Claude proposed compare with what you would have done?
- What did you have to specify that you assumed was obvious?
- Would you merge this code into a real project? What would you want changed first?
