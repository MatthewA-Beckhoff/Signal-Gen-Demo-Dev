// ADS side of the gateway: connection and reconnect, status reads, request handshake (PLAN D12), acks.

import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'ads-client';
import * as cfg from './config.js';
import {
  ALARM_KINDS, MODES, REJECT, modeValue, rejectText, validateOperation, validateSettings,
} from '../public/js/rules.js';

const FILETIME_UNIX_OFFSET_MS = 11644473600000n;   // 1601-01-01 -> 1970-01-01
const FILETIME_TICKS_PER_MS = 10000n;              // 100 ns ticks

const ALARM_STATES = ['Inactive', 'ActiveUnacked', 'ActiveAcked', 'ClearedUnacked'];
const SEVERITIES = ['None', 'Warning', 'Critical'];
const FLOW_TRENDS = ['Stable', 'Filling', 'Draining'];
const REJECT_NAMES = Object.keys(REJECT);   // in value order

/** FILETIME (100 ns since 1601, UTC) to ISO string; 0 = never. */
export function filetimeToIso(v) {
  const ticks = BigInt(v ?? 0);
  if (ticks === 0n) return null;
  return new Date(Number(ticks / FILETIME_TICKS_PER_MS - FILETIME_UNIX_OFFSET_MS)).toISOString();
}

/** Enum value as its name; ads-client gives { name, value }, the table covers plain numbers. */
function enumName(e, names) {
  if (e !== null && typeof e === 'object') return e.name;
  return names[e] ?? String(e);
}

export function settingsFromPlc(s) {
  return {
    setpoint: s.fSetpoint,
    tuning: { kp: s.stTuning.fKp, tn: s.stTuning.fTn, tv: s.stTuning.fTv },
    limits: {
      ll: s.stLimits.fLL,
      l: s.stLimits.fL,
      h: s.stLimits.fH,
      hh: s.stLimits.fHH,
      hysteresis: s.stLimits.fHysteresis,
      devBand: s.stLimits.fDevBand,
      devDelay: s.stLimits.fDevDelay,
    },
  };
}

export function settingsToPlc(s) {
  return {
    nSignature: 0,   // set by the PLC
    fSetpoint: s.setpoint,
    stTuning: { fKp: s.tuning.kp, fTn: s.tuning.tn, fTv: s.tuning.tv },
    stLimits: {
      fLL: s.limits.ll,
      fL: s.limits.l,
      fH: s.limits.h,
      fHH: s.limits.hh,
      fHysteresis: s.limits.hysteresis,
      fDevBand: s.limits.devBand,
      fDevDelay: s.limits.devDelay,
    },
  };
}

/** ST_TankStatus to the JSON the browser gets. */
export function convertTank(st) {
  return {
    tank: st.nTank,
    mode: enumName(st.eMode, MODES),
    level: st.fLevel,
    levelTrue: st.fLevelTrue,
    sensorValid: st.bSensorValid,
    setpoint: st.fSetpoint,
    valveCmd: st.fValveCmd,
    valvePos: st.fValvePos,
    valveForced: st.bValveForced,
    demand: st.fDemand,
    outflowInhibited: st.bOutflowInhibited,
    manualValve: st.fManualValve,
    faultInject: st.bFaultInject,
    levelRate: st.fLevelRate,
    flowTrend: enumName(st.eFlowTrend, FLOW_TRENDS),
    pidOutput: st.fPidOutput,
    settings: settingsFromPlc(st.stSettings),
    alarms: st.aAlarms.map((a) => ({
      kind: enumName(a.eKind, ALARM_KINDS),
      state: enumName(a.eState, ALARM_STATES),
      severity: enumName(a.eSeverity, SEVERITIES),
      raised: a.bRaised,
      timeRaised: filetimeToIso(a.nTimeRaised),
    })),
    anyUnacked: st.bAnyUnacked,
    worstSeverity: enumName(st.eWorstSeverity, SEVERITIES),
    reject: { code: enumName(st.eReject, REJECT_NAMES), text: st.sRejectText },
    requestCounter: st.nRequestCounter,
  };
}

const gatewayResult = (code, text) => ({ ok: false, code, text: text ?? rejectText(code), source: 'gateway' });

/**
 * Events: 'status' (every status period), 'hello' (tank count known or changed), 'connection' (connected changed).
 */
export class Plc extends EventEmitter {
  constructor(log) {
    super();
    this.log = log;
    this.client = null;
    this.adsUp = false;
    this.ready = false;           // tank count read and consistent with aStatus
    this.tankCount = 0;
    this.tanks = [];
    this.pendingTanks = new Set();
    this.initRunning = false;
    this.initAgain = false;
    this.pollBusy = false;
    this.lastConnected = false;
    this.reopening = false;
    this.lastReopen = 0;
  }

  /** ADS link up, PLC runtime in Run and tank data available. */
  get connected() {
    const run = this.client?.metaData?.plcRuntimeState?.adsState === cfg.ADS_STATE_RUN;
    return this.adsUp && run && this.ready;
  }

  start() {
    this.client = new Client({
      ...cfg.ADS,
      autoReconnect: true,
      reconnectInterval: cfg.RECONNECT_MS,
      hideConsoleWarnings: true,
    });
    this.client.on('connectionLost', () => this.onLinkDown('connection lost'));
    this.client.on('disconnect', () => this.onLinkDown('disconnected'));
    // After a reconnect the PLC may run new software, but ads-client keeps its cached symbols and data types
    // (its 1-byte symbol version check missed a 4 -> 6 tank download). A fresh connection drops the caches.
    this.client.on('reconnect', () => {
      this.log('ADS reconnected');
      setImmediate(() => this.reopen('reconnected: drop cached symbols and types'));
    });
    this.client.on('plcRuntimeStateChange', (state) => {
      this.log(`PLC runtime state: ${state.adsStateStr ?? state.adsState}`);
      if (state.adsState === cfg.ADS_STATE_RUN) this.init();
      this.checkConnection();
    });
    this.client.on('plcSymbolVersionChange', (version, previousVersion) => {
      if (previousVersion === undefined || version === previousVersion) return;   // report on connect, not a download
      this.log(`PLC symbol version ${previousVersion} -> ${version} (download): re-reading tank count`);
      this.ready = false;
      this.init();
    });
    this.client.on('warning', (msg) => this.log(`ads-client: ${msg}`));

    this.connectLoop();
    this.pollTimer = setInterval(() => this.poll(), cfg.STATUS_PERIOD_MS);
  }

  async stop() {
    clearInterval(this.pollTimer);
    try { await this.client?.disconnect(); } catch { /* closing anyway */ }
  }

  async connectLoop() {
    for (;;) {
      try {
        await this.client.connect();
        this.adsUp = true;
        await this.client.readPlcRuntimeState();
        this.log(`ADS connected to ${cfg.ADS.targetAmsNetId}:${cfg.ADS.targetAdsPort}`);
        await this.init();
        return;   // from here on ads-client reconnects by itself
      } catch (err) {
        this.log(`ADS connect failed (${err.message}); retry in ${cfg.RECONNECT_MS} ms`);
        await sleep(cfg.RECONNECT_MS);
      }
    }
  }

  /** Close and reopen the ADS connection; a new connection starts with empty symbol and type caches. */
  async reopen(why) {
    if (this.reopening) return;
    this.reopening = true;
    this.lastReopen = Date.now();
    this.log(`reopening the ADS connection (${why})`);
    this.adsUp = false;
    this.ready = false;
    try {
      await this.client.disconnect();
    } catch {
      /* connecting again anyway */
    } finally {
      this.reopening = false;
    }
    this.connectLoop();   // connects, then init()
  }

  onLinkDown(why) {
    if (this.adsUp) this.log(`ADS ${why}`);
    this.adsUp = false;
    this.ready = false;
    this.checkConnection();
  }

  /** Read the tank count and cross-check it with the aStatus array (PLAN D3). Retries until consistent. */
  async init() {
    if (this.initRunning) {
      this.initAgain = true;
      return;
    }
    this.initRunning = true;
    try {
      do {
        this.initAgain = false;
        try {
          const count = (await this.client.readValue(cfg.SYM.tankCount)).value;
          const status = (await this.client.readValue(cfg.SYM.status)).value;
          if (!(count > 0) || count !== status.length) {
            const err = new Error(`tank count ${count} does not match aStatus length ${status.length}`);
            err.mismatch = true;
            throw err;
          }
          const changed = count !== this.tankCount;
          this.tankCount = count;
          this.tanks = status.map(convertTank);
          this.ready = true;
          if (changed) {
            this.log(`tank count: ${count}`);
            this.emit('hello');
          }
        } catch (err) {
          this.ready = false;
          if (err.mismatch && Date.now() - this.lastReopen > cfg.REOPEN_MIN_INTERVAL_MS) {
            this.log(`init: ${err.message}`);
            this.initAgain = false;
            this.reopen('array size changed: drop cached data types');   // init() runs again once connected
          } else if (this.adsUp) {
            this.log(`init failed (${err.message}); retry in ${cfg.RECONNECT_MS} ms`);
            await sleep(cfg.RECONNECT_MS);
            this.initAgain = this.adsUp;
          }
        }
      } while (this.initAgain);
    } finally {
      this.initRunning = false;
      this.checkConnection();
    }
  }

  checkConnection() {
    const now = this.connected;
    if (now !== this.lastConnected) {
      this.lastConnected = now;
      this.log(now ? 'PLC connected' : 'PLC disconnected');
      this.emit('connection', now);
    }
  }

  /** One status read per period; the 'status' event fires every period, also while disconnected. */
  async poll() {
    if (this.pollBusy) return;
    this.pollBusy = true;
    try {
      if (this.adsUp && this.ready) {
        const status = (await this.client.readValue(cfg.SYM.status)).value;
        if (status.length === this.tankCount) {
          this.tanks = status.map(convertTank);
        } else {
          this.ready = false;
          this.init();
        }
      }
    } catch (err) {
      if (this.ready) this.log(`status read failed: ${err.message}`);
      this.ready = false;
      if (this.adsUp) this.init();
    } finally {
      this.pollBusy = false;
      this.checkConnection();
      this.emit('status');
    }
  }

  /** Validate, write the whole request with bApply, wait for the PLC's counter (PLAN 6.2). */
  async request(kind, tank, payload) {
    if (!this.connected) return gatewayResult('Disconnected', 'PLC not connected');
    if (!Number.isInteger(tank) || tank < 1 || tank > this.tankCount) return gatewayResult('TankIndex');
    // One pending request per tank: operation and settings share the tank's nRequestCounter.
    if (this.pendingTanks.has(tank)) return gatewayResult('Busy', 'Another request for this tank is still pending');

    let symbol;
    let value;
    if (kind === 'operation') {
      const base = this.tanks[tank - 1];
      const op = {
        mode: modeValue(payload.mode ?? base.mode),
        manualValve: payload.manualValve ?? base.manualValve,
        demand: payload.demand ?? base.demand,
        faultInject: payload.faultInject ?? base.faultInject,
      };
      const code = validateOperation(op);
      if (code !== 'None') return gatewayResult(code);
      if (typeof op.faultInject !== 'boolean') return gatewayResult('FaultInjectInvalid', 'Fault inject must be true or false');
      symbol = cfg.SYM.opReq(tank);
      value = { bApply: true, nMode: op.mode, fManualValve: op.manualValve, fDemand: op.demand, bFaultInject: op.faultInject };
    } else if (kind === 'settings') {
      const code = validateSettings(payload.settings);
      if (code !== 'None') return gatewayResult(code);
      symbol = cfg.SYM.setReq(tank);
      value = { bApply: true, stSettings: settingsToPlc(payload.settings) };
    } else {
      return gatewayResult('UnknownRequest', `Unknown request kind: ${kind}`);
    }

    this.pendingTanks.add(tank);
    try {
      const before = (await this.client.readValue(cfg.SYM.tankStatus(tank))).value.nRequestCounter;
      await this.client.writeValue(symbol, value);
      const deadline = Date.now() + cfg.REQUEST_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await sleep(cfg.REQUEST_POLL_MS);
        const st = (await this.client.readValue(cfg.SYM.tankStatus(tank))).value;
        if (st.nRequestCounter !== before) {
          const code = enumName(st.eReject, REJECT_NAMES);
          const result = { ok: code === 'None', code, text: st.sRejectText, source: 'plc' };
          this.log(`tank ${tank} ${kind}: ${result.ok ? 'applied' : `rejected ${code}`}`);
          return result;
        }
      }
      this.log(`tank ${tank} ${kind}: no answer within ${cfg.REQUEST_TIMEOUT_MS} ms`);
      return gatewayResult('Timeout', `PLC did not answer within ${cfg.REQUEST_TIMEOUT_MS} ms`);
    } catch (err) {
      this.log(`tank ${tank} ${kind}: ADS error ${err.message}`);
      return gatewayResult('AdsError', err.message);
    } finally {
      this.pendingTanks.delete(tank);
    }
  }

  /** Ack one alarm (sets its bit in aAckReq[tank].nAlarmMask; the PLC clears it). */
  async ack(tank, alarm) {
    if (!this.connected) return gatewayResult('Disconnected', 'PLC not connected');
    if (!Number.isInteger(tank) || tank < 1 || tank > this.tankCount) return gatewayResult('TankIndex');
    const bit = ALARM_KINDS.indexOf(alarm);
    if (bit < 0) return gatewayResult('AlarmInvalid', `Unknown alarm: ${alarm}`);
    try {
      const mask = (await this.client.readValue(cfg.SYM.ackMask(tank))).value;
      await this.client.writeValue(cfg.SYM.ackMask(tank), mask | (1 << bit));
      this.log(`tank ${tank} ack ${alarm}`);
      return { ok: true, code: 'None', text: '', source: 'gateway' };
    } catch (err) {
      return gatewayResult('AdsError', err.message);
    }
  }

  async ackAll() {
    if (!this.connected) return gatewayResult('Disconnected', 'PLC not connected');
    try {
      await this.client.writeValue(cfg.SYM.ackAll, true);
      this.log('ack all');
      return { ok: true, code: 'None', text: '', source: 'gateway' };
    } catch (err) {
      return gatewayResult('AdsError', err.message);
    }
  }
}
