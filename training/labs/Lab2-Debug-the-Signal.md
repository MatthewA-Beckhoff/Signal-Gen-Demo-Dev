# Lab 2: Debug the Signal

**Workshop time:** about 45 minutes

This version of MiniSignalGen builds with no errors or warnings, and it's still wrong. The people using it have filed bug reports, which are in `BUG_REPORTS.md` in the lab folder. The reports describe what they saw, not why it happened, and like most bug reports they may not line up neatly with the actual causes.

You probably won't get through all of them, and that's fine. Choose the ones that look interesting.

<!-- include:setup -->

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
