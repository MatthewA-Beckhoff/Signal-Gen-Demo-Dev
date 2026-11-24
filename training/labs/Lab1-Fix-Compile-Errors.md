# Lab 1: Fix Compile Errors

**Workshop time:** about 30 minutes

Someone left MiniSignalGen in a bad state and went on vacation. It doesn't build. Your job is to get it building and generating sensible signals, with Claude doing the heavy lifting and you making the calls.

Some of these errors are quick. Some have a fix that compiles and is still wrong. At least one needs a decision that Claude can't make for you.

<!-- include:setup -->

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
