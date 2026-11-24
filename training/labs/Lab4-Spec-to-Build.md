# Lab 4: From Idea to Spec to Build

**Workshop time:** about 90 minutes

You start with an empty TwinCAT solution and an idea. Claude interviews you, you turn that into a spec and a plan, and then Claude builds the first phase. You won't finish a whole project in 90 minutes, and you don't need to. The point is to feel how much a good spec changes what you get.

<!-- include:setup -->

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
