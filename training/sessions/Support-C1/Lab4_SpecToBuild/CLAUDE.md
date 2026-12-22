# Elevator Control System (TwinCAT 3 + Node.js page)

What to build: `docs/SPEC.md`. How and in which order: `docs/PLAN.md`. Where things stand: `docs/PROGRESS.md`.
The parent folder's `CLAUDE.md` describes a different project (signal generator). Ignore it; this file applies here.

## Environment
- Solution `Lab4_SpecToBuild.sln`, PLC project `ElevatorPlc`, open in TcXaeShell. Local target `169.254.2.174.1.1` only, PLC port 851.
- `PlcTask` 10 ms on isolated core 2 (affinity 4, base time 1 ms). `<CycleTime>` in `ElevatorPlc/PlcTask.TcTTO` must be `10000`.
- No I/O hardware: drive, doors and load are simulated behind interfaces. This is a demonstration, not a safety system.
- The web page is served by Node.js on `127.0.0.1:8080` (port 3000 belongs to another program).

## Tools, in order of preference
1. MCP servers: `sysman-mcp` for PLC code, build, activation and task settings; `ads-mcp` for quick looks at live values; `infosys-search` before guessing an API.
2. `scripts/TcAutomation.psm1` for interface members, properties and saving.
3. Editing project files on disk only when both fail. Save in the IDE first, and say which file and why.

- `plc_write_code` changes IDE memory only: run `Save-TcSolution` before every commit.
- Activating: boot project autostart must be on, `PlcTask.TcTTO` must match, and the IDE must be logged out (`Exit-TcPlcOnline`). Open new ADS sessions afterwards.

## PLC conventions
- Structured Text, Beckhoff names: `FB_ I_ ST_ E_ GVL_ F_`; prefixes `b n f s st e a itf fb p ref`.
- GVLs and enums `{attribute 'qualified_only'}`, enums also `{attribute 'strict'}`. `LREAL` in m, m/s, s, kg.
- No magic numbers: constants in `GVL_Const`, adjustable values in `ST_Parameters`.
- No dynamic memory. Static instances wired in `MAIN`; check each interface reference `<> 0` before use.
- Control classes know only interfaces, never `GVL_Hmi`, the web page or the traffic generator.
- One short comment per interface member and public method; no comments that restate the code.

## Tests
- `npm test` runs `tests/*.test.js` in order against the running PLC. It writes to port 851 and uses the `GVL_Test` hooks.
- Expected values come from the spec, calculated in the test, never copied from PLC output. Never loosen a test to make it pass.

## Boundaries
- Never change routes, reboot, change core isolation, or close programs you didn't start.
- Stop and ask when the same step fails twice the same way, or the spec and plan conflict.
