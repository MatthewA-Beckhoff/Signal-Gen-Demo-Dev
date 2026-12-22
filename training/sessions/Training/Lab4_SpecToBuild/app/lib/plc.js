'use strict';
// Shared ADS helper for the service and the scenario tests (PLAN 1.3).
// All PLC commands go through the single serialized queue in sendCommand() (sequence number + ack, WEB-3).

const { EventEmitter } = require('events');
const { Client } = require('ads-client');

const SYM = Object.freeze({
  cmd: 'GVL_Api.stCmd',
  ack: 'GVL_Api.stAck',
  state: 'GVL_Api.stState',
  param: 'GVL_Param.stParam',
});

// Enum values, identical to the PLC (docs/ADS-API.md).
const CMD = Object.freeze({
  None: 0, HallCall: 1, CarCall: 2, DoorOpenPress: 3, DoorOpenRelease: 4, DoorClose: 5,
  SetObstruction: 6, SetLoad: 7, EnterPin: 8, ApplyConfig: 9, ResetDiagnostics: 10,
  SimPlaceCar: 11, TestMoveCar: 12,
});
const DIR = Object.freeze({ None: 0, Up: 1, Down: 2 });
const DOOR = Object.freeze({ Closed: 0, Opening: 1, Open: 2, Closing: 3 });
const CAR = Object.freeze({ Idle: 0, Moving: 1, Stopping: 2, AtFloor: 3, Parking: 4 });
const RESULT = Object.freeze({ None: 0, Accepted: 1, Rejected: 2 });

const nameOf = (table, value) => Object.keys(table).find((k) => table[k] === value) ?? String(value);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const UDINT_RANGE = 2 ** 32;

class Plc extends EventEmitter {
  constructor(options = {}) {
    super();
    this.client = new Client({
      targetAmsNetId: options.netId ?? 'localhost',
      targetAdsPort: options.port ?? 851,
      objectifyEnumerations: false,
      hideConsoleWarnings: true,
      autoReconnect: options.autoReconnect ?? true,
      reconnectInterval: options.reconnectInterval ?? 1000,
    });
    this.seq = null;                 // last nSeq known to be processed by the PLC
    this.queue = Promise.resolve();  // serializes sendCommand()
    this.ackTimeoutMs = options.ackTimeoutMs ?? 1000;
    this.retries = options.retries ?? 5;
    this.client.on('connect', () => this.emit('connect'));
    this.client.on('disconnect', (lost) => { this.seq = null; this.emit('disconnect', lost); });
    this.client.on('connectionLost', () => { this.seq = null; this.emit('disconnect', true); });
    this.client.on('reconnect', () => { this.seq = null; this.emit('reconnect'); });
  }

  get connected() { return this.client.connection?.connected === true; }

  async connect() {
    await this.client.connect();
    this.seq = null;
    return this;
  }

  async disconnect() {
    await this.client.disconnect();
  }

  async read(path) {
    return (await this.client.readValue(path)).value;
  }

  async write(path, value, autoFill = false) {
    return (await this.client.writeValue(path, value, autoFill)).value;
  }

  state() { return this.read(SYM.state); }
  params() { return this.read(SYM.param); }

  /** Writes some fields of GVL_Param.stParam; the PLC sanitizes them in the next cycle. */
  async setParams(partial) {
    return this.write(SYM.param, partial, true);
  }

  /** On-change ADS notification; callback receives the value. */
  async subscribe(path, callback, cycleTimeMs = 100, sendOnChange = true) {
    return this.client.subscribe({
      target: path,
      callback: (data) => callback(data.value),
      cycleTime: cycleTimeMs,
      sendOnChange,
    });
  }

  /**
   * Sends one command through the serialized mailbox queue and resolves with the PLC ack.
   * cmd: { eCmd, nCar, nFloor, eDir, fValue, sText }
   * Resolves { seq, accepted, result, reason }.
   */
  sendCommand(cmd) {
    const run = () => this._send(cmd);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  /**
   * Handshake test only: writes one command twice with the same nSeq (as a retry after a lost ack would),
   * inside the same serialized queue. Resolves the ack.
   */
  sendDuplicateForTest(cmd) {
    const run = async () => {
      const ack = await this._send(cmd);
      await this.client.writeValue(SYM.cmd, { ...this.lastCommand });
      await sleep(100);
      return ack;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  async _send(cmd) {
    if (this.seq === null) this.seq = (await this.read(SYM.ack)).nSeq;
    const nSeq = (this.seq + 1) % UDINT_RANGE;
    const full = {
      nSeq,
      eCmd: cmd.eCmd ?? CMD.None,
      nCar: cmd.nCar ?? 0,
      nFloor: cmd.nFloor ?? 0,
      eDir: cmd.eDir ?? DIR.None,
      fValue: cmd.fValue ?? 0,
      sText: cmd.sText ?? '',
    };
    this.lastCommand = full;
    let lastError = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        // A rewrite of the same nSeq is ignored by the PLC if it was already processed.
        await this.client.writeValue(SYM.cmd, full);
        const ack = await this.waitFor(async () => {
          const a = await this.read(SYM.ack);
          return a.nSeq === nSeq ? a : null;
        }, this.ackTimeoutMs, 10);
        if (ack) {
          this.seq = nSeq;
          return { seq: nSeq, accepted: ack.eResult === RESULT.Accepted, result: ack.eResult, reason: ack.sReason };
        }
        lastError = new Error(`no ack for nSeq ${nSeq}`);
      } catch (err) {
        lastError = err;
        await sleep(this.ackTimeoutMs);
      }
    }
    throw lastError;
  }

  /** Polls fn() until it returns a truthy value; resolves that value, or null on timeout. */
  async waitFor(fn, timeoutMs, pollMs = 50) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() >= end) return null;
      await sleep(pollMs);
    }
  }
}

module.exports = { Plc, SYM, CMD, DIR, DOOR, CAR, RESULT, nameOf, sleep };
