'use strict';
/*
 * Shared client for every page: WebSocket connection with backoff, state store,
 * send helpers, connection indicator and small view helpers.
 * Pages subscribe with TankApp.onChange(fn) and render from TankApp.state.
 */
(function () {
  const state = {
    link: 'bridgeOffline', // 'bridgeOffline' | 'plcOffline' | 'connected'
    detail: '',
    tankCount: 0,
    stateNames: ['Stopped', 'Holding', 'Filling', 'Draining', 'Drained', 'Manual', 'Alarm'],
    alarmNames: ['None', 'HighHigh', 'LowLow', 'FillTimeout', 'DrainTimeout'],
    status: [],
    cfg: [],
  };
  const ST = { Stopped: 0, Holding: 1, Filling: 2, Draining: 3, Drained: 4, Manual: 5, Alarm: 6 };

  const listeners = [];
  let ws = null;
  let backoff = 500;
  let nextId = 1;
  const pending = new Map();
  let toastTimer = null;

  const live = () => state.link === 'connected';
  const emit = (what) => listeners.forEach((fn) => fn(what));

  // ---------------------------------------------------------------- connection
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/`);
    ws.onopen = () => {
      backoff = 500;
    };
    ws.onmessage = (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      onMessage(m);
    };
    ws.onclose = () => {
      ws = null;
      for (const [, p] of pending) p.reject(new Error('bridge offline'));
      pending.clear();
      setLink('bridgeOffline', '');
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 5000);
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  function setLink(link, detail) {
    state.link = link;
    state.detail = detail || '';
    renderIndicator();
    emit('conn');
  }

  function onMessage(m) {
    switch (m.type) {
      case 'conn':
        setLink(m.state === 'connected' ? 'connected' : 'plcOffline', m.detail);
        break;
      case 'snapshot':
        state.tankCount = m.tankCount;
        if (m.stateNames) state.stateNames = m.stateNames;
        if (m.alarmNames) state.alarmNames = m.alarmNames;
        state.status = m.status;
        state.cfg = m.cfg;
        emit('snapshot');
        break;
      case 'status':
        state.status = m.status;
        emit('status');
        break;
      case 'config':
        state.cfg = m.cfg;
        emit('config');
        break;
      case 'ack':
      case 'error': {
        const p = pending.get(m.id);
        if (!p) break;
        pending.delete(m.id);
        if (m.type === 'ack') p.resolve(m);
        else p.reject(new Error(m.error || 'rejected'));
        break;
      }
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- sending
  function send(msg) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN || !live()) {
        reject(new Error(state.link === 'plcOffline' ? 'PLC offline' : 'bridge offline'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ ...msg, id }));
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error('no reply from bridge'));
      }, 5000);
    }).catch((err) => {
      toast(err.message, true);
      throw err;
    });
  }

  const cmd = (tank, name, extra) => send({ type: 'cmd', tank, name, ...(extra || {}) });
  const setCfg = (tank, cfg) => send({ type: 'cfg', tank, cfg });
  const globalCmd = (name) => send({ type: 'global', name });

  // ---------------------------------------------------------------- UI helpers
  const INDICATOR_TEXT = { connected: 'Connected', plcOffline: 'PLC offline', bridgeOffline: 'Bridge offline' };

  function renderIndicator() {
    const el = document.getElementById('conn');
    if (el) {
      el.textContent = INDICATOR_TEXT[state.link];
      el.className = `conn conn-${state.link}`;
      el.title = state.detail || '';
    }
    document.body.classList.toggle('offline', !live());
  }

  function toast(text, isError) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = text;
    el.className = `toast show ${isError ? 'toast-error' : 'toast-ok'}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.className = 'toast'), isError ? 6000 : 2500);
  }

  // Enable a control only while the PLC link is up and `cond` holds.
  function enable(el, cond = true) {
    el.disabled = !(live() && cond);
  }

  // Wire a button so a click calls fn(); errors are shown in the toast, not thrown.
  function onClick(el, fn) {
    el.addEventListener('click', () => {
      Promise.resolve(fn()).catch(() => {});
    });
  }

  // Number input the user may be editing. Server values do not overwrite it while it has focus or unsent edits.
  function bindField(input, onEnter) {
    input.addEventListener('input', () => (input.dataset.dirty = '1'));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && onEnter) onEnter();
      if (e.key === 'Escape') {
        delete input.dataset.dirty;
        input.blur();
        emit('config'); // re-render with the PLC value
      }
    });
  }
  const isEditing = (input) => document.activeElement === input || input.dataset.dirty === '1';
  function syncField(input, value, digits) {
    if (isEditing(input) || value === undefined || value === null) return;
    const text = digits === undefined ? String(value) : Number(value).toFixed(digits);
    if (input.value !== text) input.value = text;
  }
  const clearDirty = (...inputs) => inputs.forEach((i) => delete i.dataset.dirty);
  // After an Apply the fields follow the PLC again. The re-sync runs a moment later so that a value
  // the PLC reverted (invalid config) is shown even though no change notification arrives for it.
  function released(...inputs) {
    clearDirty(...inputs);
    inputs.forEach((i) => i.blur());
    setTimeout(() => emit('config'), 600);
  }

  function parseNum(input, label) {
    const t = input.value.trim().replace(',', '.');
    const v = t === '' ? NaN : Number(t);
    if (!Number.isFinite(v)) throw new Error(`${label}: not a number`);
    return v;
  }

  // Level bar: a vertical 0..100 % scale with setpoint, high-high and low-low markers.
  function createLevelBar(host) {
    host.classList.add('levelbar');
    host.innerHTML =
      '<div class="lb-fill"></div>' +
      '<div class="lb-mark lb-hh"><span>HH</span></div>' +
      '<div class="lb-mark lb-sp"><span>SP</span></div>' +
      '<div class="lb-mark lb-ll"><span>LL</span></div>';
    const fill = host.querySelector('.lb-fill');
    const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));
    const place = (sel, v, name) => {
      const el = host.querySelector(sel);
      el.style.bottom = `${clamp(v)}%`;
      el.title = `${name} ${Number(v).toFixed(1)} %`;
    };
    return {
      update(level, valid, sp, hh, ll) {
        fill.style.height = `${clamp(level)}%`;
        host.classList.toggle('lb-invalid', !valid);
        place('.lb-sp', sp, 'Setpoint');
        place('.lb-hh', hh, 'High-high');
        place('.lb-ll', ll, 'Low-low');
      },
    };
  }

  const stateName = (s) => s.stateName || state.stateNames[s.eState] || '?';
  const stateClass = (s) => `st-${String(stateName(s)).toLowerCase()}`;

  function setPill(el, on, onText, offText) {
    el.textContent = on ? onText : offText;
    el.classList.toggle('on', on);
  }

  function setAlarmBadge(el, s) {
    if (s.bAlarmActive || s.alarms.length) {
      el.textContent = s.alarms.length ? `ALARM: ${s.alarms.join(', ')}` : 'ALARM';
      el.className = 'badge badge-alarm';
    } else {
      el.textContent = 'No alarm';
      el.className = 'badge badge-ok';
    }
  }

  window.TankApp = {
    state, ST, live, onChange: (fn) => listeners.push(fn),
    send, cmd, setCfg, globalCmd, toast, enable, onClick,
    ui: { bindField, syncField, clearDirty, released, isEditing, parseNum, createLevelBar, stateName, stateClass, setPill, setAlarmBadge, emit },
  };

  // Navigation (Overview + one link per tank) and the global buttons are the same on every page.
  function renderNav() {
    const nav = document.getElementById('nav');
    if (!nav) return;
    const page = location.pathname.split('/').pop() || 'index.html';
    const id = Number(new URLSearchParams(location.search).get('id'));
    let html = `<a class="${page === 'index.html' ? 'active' : ''}" href="index.html">Overview</a>`;
    for (let i = 1; i <= state.tankCount; i++) {
      html += `<a class="${page === 'tank.html' && id === i ? 'active' : ''}" href="tank.html?id=${i}">Tank ${i}</a>`;
    }
    nav.innerHTML = html;
  }

  document.addEventListener('DOMContentLoaded', () => {
    renderIndicator();
    const stopAll = document.getElementById('stopAll');
    const resetAll = document.getElementById('resetAll');
    const refresh = () => {
      if (stopAll) enable(stopAll, true);
      if (resetAll) enable(resetAll, true);
    };
    if (stopAll) onClick(stopAll, () => globalCmd('StopAll').then(() => toast('Stop all sent')));
    if (resetAll) onClick(resetAll, () => globalCmd('ResetAll').then(() => toast('Reset all sent')));
    listeners.push((what) => {
      if (what === 'snapshot') renderNav();
      if (what === 'conn') refresh();
    });
    refresh();
    connect();
  });
})();
