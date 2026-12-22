'use strict';
// WEB-3 through the service: starts app/server.js on a free port and drives it over WebSocket only.
// A command is acked to its sender; 100 hall-call presses sent at once are all processed exactly once
// (acks = sent, stAck.nSeq advanced by exactly the number of commands, priority capped at nPriorityMax).
// All cars are full load during the burst, so the call stays registered and nothing moves.
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { WebSocket } = require('ws');
const { DIR, RESULT, sleep } = require('../../lib/plc');
const { DEFAULT_PARAMS: P } = require('../helpers');
const S = require('../lib/scenario');

const SERVER = path.join(__dirname, '..', '..', 'server.js');
const PRESSES = 100;
const FLOOR = 5;
const FULL_KG = 850;
const START_TIMEOUT_MS = 15000;
const ACK_TIMEOUT_MS = 60000;
const POLL_MS = 50;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function openSocket(url, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await new Promise((resolve, reject) => {
        const ws = new WebSocket(url);
        ws.once('open', () => resolve(ws));
        ws.once('error', reject);
      });
    } catch (err) {
      if (Date.now() >= end) throw err;
      await sleep(250);
    }
  }
}

async function until(fn, timeoutMs) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() >= end) return null;
    await sleep(POLL_MS);
  }
}

module.exports = {
  id: 'WEB-3',
  title: 'Commands through the service: ack and 100 rapid presses',
  async run(ctx) {
    const { plc } = ctx;
    const port = await freePort();
    const child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
    const acks = new Map();
    let connected = false;
    let nextId = 1;
    let ws = null;
    const send = (cmd) => {
      const id = nextId++;
      ws.send(JSON.stringify({ type: 'command', id, cmd }));
      return id;
    };
    try {
      await S.prepare(plc);
      ws = await openSocket(`ws://127.0.0.1:${port}/`, START_TIMEOUT_MS);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'connection') connected = msg.connected;
        else if (msg.type === 'ack' || msg.type === 'error') acks.set(msg.id, msg);
      });
      const online = await until(() => connected, START_TIMEOUT_MS);
      if (!ctx.check('service connected to the PLC', online ? 'yes' : 'no', 'yes', !!online)) return;

      // One command, acked to the sender.
      const cars = S.carNumbers(await plc.state());
      const loadIds = cars.map((n) => send({ eCmd: 'SetLoad', nCar: n, fValue: FULL_KG }));
      await until(() => loadIds.every((id) => acks.has(id)), ACK_TIMEOUT_MS);
      const loadAcks = loadIds.map((id) => acks.get(id));
      const a0 = loadAcks[0];
      ctx.check('SetLoad via WebSocket acked', a0 ? `${a0.type} accepted=${a0.accepted} result=${a0.result} seq=${a0.seq}` : 'no ack',
        `ack accepted, result ${RESULT.Accepted}`, !!a0 && a0.type === 'ack' && a0.accepted && a0.result === RESULT.Accepted);
      ctx.check('all cars full load (ineligible)', `${loadAcks.filter((a) => a && a.accepted).length} of ${cars.length} acked`, `${cars.length}`,
        loadAcks.every((a) => a && a.accepted));

      // Burst: all presses sent without waiting.
      const s0 = await plc.state();
      const seq0 = (await plc.read('GVL_Api.stAck')).nSeq;
      const count0 = s0.stDiag.nCommandCount;
      const ids = [];
      for (let i = 0; i < PRESSES; i++) ids.push(send({ eCmd: 'HallCall', nFloor: FLOOR, eDir: DIR.Up }));
      await until(() => ids.every((id) => acks.has(id)), ACK_TIMEOUT_MS);
      const got = ids.map((id) => acks.get(id)).filter(Boolean);
      const accepted = got.filter((a) => a.type === 'ack' && a.accepted).length;
      const seqs = got.filter((a) => a.type === 'ack').map((a) => a.seq);
      const distinct = new Set(seqs).size;
      const s1 = await plc.state();
      const seq1 = (await plc.read('GVL_Api.stAck')).nSeq;
      const call = S.hallCall(s1, FLOOR, DIR.Up);

      ctx.check(`acks for ${PRESSES} presses`, got.length, PRESSES, got.length === PRESSES);
      ctx.check('presses accepted', accepted, PRESSES, accepted === PRESSES);
      ctx.check('distinct sequence numbers in the acks', distinct, PRESSES, distinct === PRESSES);
      ctx.check('stAck.nSeq advanced by', seq1 - seq0, PRESSES, seq1 - seq0 === PRESSES);
      ctx.check('PLC nCommandCount advanced by', s1.stDiag.nCommandCount - count0, PRESSES, s1.stDiag.nCommandCount - count0 === PRESSES);
      ctx.check(`hall call ${FLOOR} Up priority`, call.nPriority, `${P.nPriorityMax} (capped)`, call.bLamp && call.nPriority === P.nPriorityMax);
      ctx.check('call unassigned (all cars full)', call.nAssignedCar, 0, call.nAssignedCar === 0);
    } finally {
      if (ws) ws.close();
      child.kill();
      await S.cleanup(ctx);
    }
  },
};
