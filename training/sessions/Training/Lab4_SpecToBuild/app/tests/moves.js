'use strict';
// Test setup moves: a car call (the door cycle after the arrival is awaited) or SimPlaceCar.
const { CAR, CMD } = require('../lib/plc');
const { car, testMove } = require('./helpers');

/** Waits until the car is idle with doors closed. */
async function waitIdle(plc, nCar, timeoutMs = 60000) {
  const ok = await plc.waitFor(async () => car(await plc.state(), nCar).eCarState === CAR.Idle, timeoutMs, 50);
  if (!ok) throw new Error(`car ${nCar} not idle after ${timeoutMs} ms`);
}

/** Brings a car to a floor (no-op if it is already there) and waits until it is idle again. */
async function moveCarTo(plc, nCar, nFloor) {
  await waitIdle(plc, nCar);
  const c = car(await plc.state(), nCar);
  if (c.nFloor === nFloor) return;
  const { ack, trip } = await testMove(plc, nCar, nFloor);
  if (!ack.accepted || !trip) throw new Error(`setup move of car ${nCar} to ${nFloor} failed: ${ack.reason || 'timeout'}`);
  await waitIdle(plc, nCar);
}

/** Puts an idle car at a floor at once with SimPlaceCar (no trip, no door cycle). */
async function placeCar(plc, nCar, nFloor) {
  await waitIdle(plc, nCar);
  const ack = await plc.sendCommand({ eCmd: CMD.SimPlaceCar, nCar, nFloor });
  if (!ack.accepted) throw new Error(`SimPlaceCar car ${nCar} -> ${nFloor} rejected: ${ack.reason}`);
  await plc.waitFor(async () => car(await plc.state(), nCar).nFloor === nFloor, 2000, 20);
}

module.exports = { moveCarTo, placeCar, waitIdle };
