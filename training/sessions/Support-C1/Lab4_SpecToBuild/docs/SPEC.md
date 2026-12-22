# Elevator Control System: Specification

**Status:** draft for review. Nothing is built until this and `docs/PLAN.md` are approved.

Items marked **[A]** are my assumptions, not your decisions. Please check those first; they are collected in section 12.

## 1. Goal

A TwinCAT 3 PLC project that controls four elevators in a 15-floor building, with an HTML page to watch and operate it. All hardware is simulated for now. This is a demonstration, **not a certified safety system**.

Out of scope: real I/O, TwinSAFE, firefighter (Phase II) operation, destination entry, user accounts, access from other computers.

## 2. Building

| Stop | Label | Notes |
|---|---|---|
| 1 | 1 | Lobby. Up button only |
| 2 | 2 Gym & Pool | Busy floor with opening hours (section 7) |
| 3-12 | 3-12 | Standard floors |
| 13 | 13 | Evil floor (section 8) |
| 14 | 14 | Standard floor |
| 15 | PH | Penthouse, one private residence. Down button only, access controlled (section 6) |

Four identical cars, A to D, each serving every floor. Defaults, all adjustable:

| Parameter | Default |
|---|---|
| Floor height | 3.2 m (44.8 m total travel) |
| Top speed / acceleration | 2.5 m/s, 1.0 m/s² (floor 1 to PH in about 20 s) |
| Rated load | 1150 kg |

## 3. Controls

- **Each floor:** Up and Down call buttons that light when registered, and a position and direction display for each car.
- **Each car:** 15 floor buttons, door open, door close, a credential reader (simulated), a position and direction display, and a load display.
- **Arrival signal:** one chime for up, two for down, plus a direction lantern (ADA 407.2.2.3).

A call stays lit until a car opens its doors at that floor, serving that direction. Pressing a lit button has no further effect.

## 4. Doors

Defaults follow the 2010 ADA Standards, section 407.3. The minimums cannot be set below the ADA values.

| Timing | Default | Basis |
|---|---|---|
| Opening / closing travel | 2.5 s / 3.0 s | **[A]** |
| Minimum fully open, car call | 3.0 s | ADA 407.3.5 |
| Minimum from arrival signal to start of closing, hall call | 6.6 s, never below 5 s | ADA 407.3.4: distance ÷ 0.455 m/s, with 3.0 m assumed **[A]** |
| Normal wait, car call / hall call | 5 s / 9 s | **[A]** Longer than the minimums, so the close button has time to save |
| Obstruction time before nudging | 20 s | ADA 407.3.3.3 minimum |

If a stop answers both a car call and a hall call, the longer times apply.

**Close button.** Ends the remaining wait as soon as the minimum has passed. A press before then is remembered and takes effect at the minimum, so it always does something. The button lights as soon as it is accepted. It is ignored, with a visible indication, during overload, obstruction, an open-button press or fire recall hold.

**Open button.** Reopens closing doors, and holds them open while pressed. It beats the close button and cancels a remembered close. It does nothing once the car is moving.

**Obstruction.** Closing doors reopen when blocked. After 20 s of continuous blockage, the doors nudge: a buzzer sounds and they close at reduced speed. If still physically blocked, they stop and keep trying. They never report closed while blocked.

**Interlocks, always enforced:** a car moves only with its doors fully closed, and doors open only when the car is stopped level at a floor.

## 5. Dispatch and parking

**Within a car.** A car serves all its stops in the current direction before reversing.

**Assigning hall calls.** Each hall call goes to the car with the shortest estimated arrival time, counting travel, planned stops and door times.
- Assignments are re-evaluated as conditions change. A call moves only if another car is clearly faster (5 s by default **[A]**), so cars don't trade calls back and forth.
- A car already slowing for a call keeps it.
- Cars that are faulted, out of service, overloaded or in fire recall get no calls. Calls they held are reassigned immediately.
- A car above 80% load **[A]** passes hall calls but still serves its car calls.

**Idle parking.** A car with no calls for 10 s **[A]** becomes idle.
- Idle cars spread out to minimize the expected arrival time across all floors, with floors 1 and 2 weighted more heavily.
- Positions are recalculated when the number of idle cars changes, or when floor 2 opens or closes.
- Parked cars keep their doors closed. A parking trip gives way to a real call at once.
- Cars never park at PH **[A]**, to respect the resident's privacy.

## 6. Penthouse access

- The PH car button works only after a valid credential in that car. Authorization lasts 10 s **[A]** or until PH is selected, and covers one trip.
- Without it, the button is refused with a visible indication.
- Calling a car from inside the penthouse always works.

## 7. Floor 2 hours

- Open 06:00 to 22:00 by default, adjustable, using a **simulated building clock** that can be set, paused or sped up. The clock affects only opening hours; cars and doors always run in real time.
- When closed: the floor 2 car button is refused and shows "Closed". The floor 2 hall button still works, so nobody is stranded, and parking stops favoring floor 2.
- A trip to floor 2 selected before closing time is still completed.

## 8. Floor 13

- **Look:** flames, a glowing red 13 button, and unlucky symbols such as black cats and broken mirrors.
- **Pranks when a car stops there:** flickering car lights, spooky display messages, and slower, creaky doors (60% speed **[A]**).
- **Limits:** pranks never change minimum door times, reopening, interlocks or dispatch rules. An operator switch turns them off.
- **During fire recall** the whole theme turns off, so decoration is never mistaken for a real alarm.

## 9. Abnormal conditions (simulated)

| Condition | Behavior | Recovery |
|---|---|---|
| Overload (above 100% load) | Doors stay open, buzzer and message, car won't move | Automatic when weight is removed |
| Car fault | Car stops, its hall calls are reassigned, others keep running | Operator resets the fault |
| Out of service | Car finishes its car calls, parks at the nearest floor, opens its doors, then closes and stays | Operator returns it to service |
| Fire recall | See below | Operator resets after the alarm clears |

If more than one applies, priority is: car fault, fire recall, overload, out of service, normal.

**Fire recall**, modeled on ASME A17.1 Phase I:
- All calls are cancelled and new ones ignored. Cars travel nonstop to floor 1, or to floor 3 **[A]** if the alarm is on floor 1.
- A car moving away stops at the next floor it can, keeps its doors closed, and reverses.
- On arrival, doors open and stay open. The close button does nothing.
- An overloaded car stays where it is with its doors open.
- Recall never ends by itself.

After a PLC restart, cars start stopped and closed at their parking positions, with no calls registered **[A]**.

## 10. Web page

- A small Node.js program on this PC serves the page and exchanges data with the PLC over ADS. It accepts connections **only from this PC**. No login.
- **Building tab:** moving cars and doors for all 15 floors, hall buttons, and a panel for the selected car.
- **Operator tab:** fire recall and alarm floor, per-car fault, obstruction, load and out of service, clock and floor 2 hours, adjustable settings, prank switch, traffic generator, and statistics.
- Screen updates at least 5 times per second. A button shows its PLC response within 0.5 s.
- **All decisions are made in the PLC.** If the page or Node.js program stops, the elevators keep running. The page shows a clear "Disconnected" state instead of old data, and a held door-open button is released after 2 s.

**Traffic generator.** Creates passengers at random floors at an adjustable rate, favoring floors 1 and 2. It respects penthouse access and floor 2 hours. Passengers add and remove load (75 kg each **[A]**).

**Statistics.** Average and longest hall-call wait, calls served, and trips per car, with a reset.

## 11. Software design

Structured Text with Beckhoff naming. Each class has one job and can be tested alone.

| Part | Responsibility |
|---|---|
| Building controller | Owns the cars and shared services, coordinates modes |
| Car controller | One car's calls, direction, mode and state |
| Door controller | Door sequence, timing, buttons, obstruction |
| Dispatcher | Assigns hall calls, behind a strategy interface |
| Parking planner | Chooses idle positions, behind a strategy interface |
| Access rules | Penthouse credential and floor 2 hours, one rule per class behind a common interface |
| Simulated drive, door and load sensor | Stand in for hardware, behind interfaces |
| Traffic generator, clock, statistics | Simulation and measurement only |

- **Hardware sits behind interfaces**, so real I/O can replace the simulation without changing control logic.
- Control logic never depends on the web page or traffic generator.
- Number of floors and cars are constants. Timings and limits are adjustable parameters, checked against allowed ranges.
- No dynamic memory. Objects are static and connected through interfaces.
- Runs on isolated real-time core 2 of this VM, with a 10 ms task **[A]**, which is fast enough for elevator motion and doors.

## 12. Assumptions to confirm

1. Door travel times, the 5 s / 9 s normal waits, and the 3.0 m walking distance
2. Reassignment margin 5 s, full-car bypass at 80%, idle after 10 s
3. Cars never park at the penthouse
4. Penthouse authorization lasts 10 s and covers one trip
5. Alternate fire recall floor is 3
6. Creaky doors run at 60% speed, passengers weigh 75 kg
7. After a restart, calls are cleared and cars start at parking positions
8. 10 ms PLC task

## 13. Acceptance tests

Each is checked on the running PLC with measured values.

1. A single trip from floor 1 to PH takes 20.4 s ± 1 s, excluding doors, and stops within 5 mm of level.
2. The interlocks are never violated during a 30-minute run with heavy traffic.
3. The close button, pressed early and late, shortens the wait and never breaks the minimum open time, for both car and hall calls.
4. With cars at known positions, each hall call goes to the car with the shortest estimated arrival.
5. With all four idle, cars move to the calculated parking positions, and redistribute when one becomes busy.
6. PH is refused without a credential, accepted with one, and refused again on the next trip.
7. Floor 2 is refused when closed, while its hall button still works.
8. When a car faults, its hall calls are reassigned within 1 s and still served.
9. Fire recall brings every available car to the correct floor with doors held open, until reset.
10. Obstruction, nudging and overload behave as in sections 4 and 9.
11. Stopping the Node.js program doesn't interrupt the elevators, and the page shows "Disconnected".
12. Floor 13 pranks never break a door minimum, and disappear during fire recall.

## References

- 2010 ADA Standards, section 407, read from a [secondary copy at Corada](https://www.corada.com/documents/2010ADAStandards/407?highlight=407)
- [U.S. Access Board guide to elevators](https://www.access-board.gov/ada/guides/chapter-4-elevators-and-platform-lifts/)
- ASME A17.1 is a paid standard. Fire recall and nudging are modeled on its general approach and were not checked against its text.
