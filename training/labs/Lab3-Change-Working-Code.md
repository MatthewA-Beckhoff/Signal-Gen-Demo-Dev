# Lab 3: Change Working Code

**Workshop time:** about 45 minutes

This time MiniSignalGen works. Your job is to add to it without breaking what's already there. Start with one small shared warm-up, then go wherever your curiosity takes you.

<!-- include:setup -->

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
