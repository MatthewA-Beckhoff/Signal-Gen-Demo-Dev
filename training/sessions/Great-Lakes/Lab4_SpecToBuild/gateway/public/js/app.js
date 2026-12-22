// WebSocket client, state store and hash router. One connection for all views (PLAN 7.1).

import { initLogo, setBadge } from './header.js';
import * as overview from './views/overview.js';
import * as tank from './views/tank.js';
import * as alarms from './views/alarms.js';
import * as trend from './views/trend.js';

const RECONNECT_MS = 2000;
const REQUEST_TIMEOUT_MS = 5000;

const store = {
  wsOpen: false,
  plcConnected: false,
  hello: null,
  tanks: [],
  get tankCount() {
    return this.hello?.tankCount ?? 0;
  },
  get online() {
    return this.wsOpen && this.plcConnected;
  },
  send,
  request,
};

let ws = null;
let reqSeq = 0;
const pending = new Map();
let view = null;
let viewKey = '';

const main = document.getElementById('view');
const banner = document.getElementById('banner');
const badge = document.getElementById('badge');

// ---------- connection ----------

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    store.wsOpen = true;
    connectionChanged();
  };
  ws.onclose = () => {
    const was = store.wsOpen;
    store.wsOpen = false;
    store.plcConnected = false;
    for (const [, p] of pending) p({ ok: false, code: 'Offline', text: 'Connection to the gateway lost' });
    pending.clear();
    if (was) connectionChanged();
    setTimeout(connect, RECONNECT_MS);
  };
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data));
}

function onMessage(m) {
  switch (m.type) {
    case 'hello': {
      const countChanged = m.tankCount !== store.tankCount;
      store.hello = m;
      setPlcConnected(m.connected);
      if (countChanged) route(true);
      break;
    }
    case 'status':
      store.tanks = m.tanks;
      setPlcConnected(m.connected);
      dispatch('status', m);
      break;
    case 'result': {
      const p = pending.get(m.reqId);
      if (p) {
        pending.delete(m.reqId);
        p(m);
      }
      break;
    }
    case 'trend':
    case 'trendPoint':
      dispatch(m.type, m);
      break;
    default:
      break;
  }
}

function setPlcConnected(c) {
  if (c !== store.plcConnected) {
    store.plcConnected = c;
    connectionChanged();
  }
}

function connectionChanged() {
  setBadge(badge, store.wsOpen, store.plcConnected);
  banner.hidden = store.online;
  banner.textContent = store.wsOpen ? 'PLC disconnected — values are not live and inputs are disabled.'
    : 'Gateway offline — reconnecting…';
  applyEnabled();
  dispatch('connection');
}

/** Inputs live in <fieldset class="controls">; they are disabled while offline (PLAN 7.2). */
function applyEnabled() {
  for (const fs of main.querySelectorAll('fieldset.controls')) fs.disabled = !store.online;
}

function send(msg) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

/** Send a message with a reqId and resolve with the gateway's result. */
function request(msg) {
  return new Promise((resolve) => {
    if (!store.online) {
      resolve({ ok: false, code: 'Offline', text: 'Not connected to the PLC' });
      return;
    }
    const reqId = `r${++reqSeq}`;
    const timer = setTimeout(() => {
      pending.delete(reqId);
      resolve({ ok: false, code: 'Timeout', text: 'No answer from the gateway' });
    }, REQUEST_TIMEOUT_MS);
    pending.set(reqId, (m) => {
      clearTimeout(timer);
      resolve(m);
    });
    send({ ...msg, reqId });
  });
}

// ---------- router ----------

function dispatch(type, data) {
  view?.onEvent?.(type, data);
}

function parseHash() {
  const [, name = 'overview', arg] = location.hash.replace(/^#/, '').split('/');
  const n = Number.parseInt(arg, 10);
  return { name, tank: Number.isInteger(n) ? n : 1 };
}

const VIEWS = { overview, tank, alarms, trend };

function route(force = false) {
  const { name, tank: n } = parseHash();
  const mod = VIEWS[name];
  if (!mod) {
    location.hash = '#/overview';
    return;
  }
  if (store.tankCount > 0 && (n < 1 || n > store.tankCount) && (name === 'tank' || name === 'trend')) {
    location.hash = `#/${name}/1`;
    return;
  }
  const key = `${name}/${n}`;
  if (key === viewKey && !force) return;
  view?.unmount?.();
  viewKey = key;
  main.replaceChildren();
  view = mod.mount(main, store, n);
  for (const a of document.querySelectorAll('nav a')) a.classList.toggle('active', a.dataset.view === name);
  applyEnabled();
}

window.addEventListener('hashchange', () => route());
initLogo(document.getElementById('logo'));
setBadge(badge, false, false);
route();
connect();
