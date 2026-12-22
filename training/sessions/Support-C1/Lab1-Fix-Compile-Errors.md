# Lab 1: Fix Compile Errors

**Workshop time:** about 30 minutes

Someone left MiniSignalGen in a bad state and went on vacation. It doesn't build. Your job is to get it building and generating sensible signals, with Claude doing the heavy lifting and you making the calls.

Some of these errors are quick. Some have a fix that compiles and is still wrong. At least one needs a decision that Claude can't make for you.

## Set up Claude for this lab

These steps connect Claude to TwinCAT for this project only. If you already did the optional global setup at the end of this section, skip step 3.

**1. Check the basics.** Open Windows PowerShell and run:

```powershell
claude --version
node --version
```

Both should print a version number. If either fails, ask your instructor before going further.

**2. Open the project.** In TcXaeShell, open `Lab1_CompileErrors\MiniSignalGen.sln`. Then, in PowerShell, go to the same folder:

```powershell
cd "<where you unpacked the labs>\Lab1_CompileErrors"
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

Here are a few ways in. Pick one, mix them, or do your own thing.

> Build the project and show me the errors, grouped by what you think the root cause is. Don't fix anything yet.

> Fix these one group at a time. Before each fix, tell me what you're changing and why.

> Fix everything you're confident about. Make a list of anything where you had to guess, and ask me about those.

## What to watch for

- **The error count can mislead.** One root cause can produce many errors, and fixing some errors can reveal new ones.
- **Compiling isn't the finish line.** When Claude reaches for a type conversion, ask what happens to the value.
- **Notice when Claude guesses.** Did it stop and ask about anything, or did it quietly pick an answer? If it guessed, ask it what the alternatives were.

## Prove it works

Once it builds, ask Claude to activate it and measure the outputs. Claude should ask for your OK first.

> Activate this, then use the capture tool to measure all three channels. Tell me whether each signal matches what the configuration says it should be.

The project's defaults are a 1 Hz sine on CH1, a 2 Hz square on CH2 and a 1 Hz triangle on CH3, all at 5 V amplitude.

## If you finish early

- Run `git diff` and ask Claude to review its own changes as if they came from a coworker.
- Undo everything with `git checkout .`, then try a totally different prompting style. Did you get the same result?
- Ask Claude what would stop this kind of breakage from happening again.

## Talk about it

- Where did Claude save you the most time?
- Was there a moment when you had to step in?
- What would you want to check before trusting a fix like this on a real machine?
