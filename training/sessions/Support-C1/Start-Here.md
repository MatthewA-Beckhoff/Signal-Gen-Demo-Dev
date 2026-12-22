# AI Labs for TwinCAT: Start Here

These labs are for playing. You'll get a small TwinCAT project, a goal and a few ideas for how to start. There's no single right answer, and your result will probably look different from the person next to you. That's fine, and comparing approaches afterward is half the value.

| Lab | What you do | Workshop time |
|---|---|---|
| 1. Fix compile errors | Get a broken project building, and working | 30 min |
| 2. Debug the signal | Chase down bugs from symptom reports | 45 min |
| 3. Change working code | Add features to a working generator | 45 min |
| 4. Spec to build | Turn your own idea into a spec, a plan and a first build | 90 min |

Each lab stands alone, so you can do them in any order. If you're new to Claude Code, Lab 1 is a good first stop.

## What's in the package

- A PDF and a Markdown copy of each lab.
- A project folder for each lab, each with its own git history. Use git freely: commit, branch, throw things away.
- Labs 1 to 3 share one small project, **MiniSignalGen**: three channels, PLC only, no hardware. Lab 4 starts from an empty solution.
- A backup copy of the TcXaeMgmt PowerShell module, in case a laptop can't reach the PowerShell Gallery. Setup step 5 in each lab shows when to use it.

## A few habits worth trying

- **Ask for the plan first.** "Tell me what you think is going on before you change anything" is often the most useful sentence in a session.
- **Make Claude prove it.** A clean build isn't proof. Ask for measured numbers from the running PLC.
- **Push back.** If an answer seems off, say so, and ask what evidence supports it.
- **Stay in charge of the machine.** Claude should ask before it activates a configuration, starts or stops the PLC, or writes values. Read those requests before you approve them.
- **Use `Esc` freely.** You can interrupt Claude at any time and steer it somewhere else.
- **Start over when it gets muddled.** `/clear` gives you a fresh conversation, and git gets your code back.

## Before you begin

You need TwinCAT with the current CoAgent release, Claude Code, and a working API key. Each lab starts with the same short setup section, so you can begin with whichever one you like.
