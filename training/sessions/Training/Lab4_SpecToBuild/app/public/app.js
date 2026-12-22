// Elevator group control page (Phase 9). Vanilla JS, no framework, no build step (WEB-2).
// State arrives over WebSocket ~10x/s; the floor-dependent DOM is rebuilt only on a configuration change.
(function () {
  'use strict';

  const L = window.ElevatorLogic;
  const { CMD, DIR, DOOR, NUM_CARS } = L;
  const ACK_TIMEOUT_MS = 5000;
  const LOAD_DEBOUNCE_MS = 250;
  const LOAD_HOLD_MS = 1500;        // keep the user's slider value this long after the last change
  const STALE_HEARTBEAT_MS = 3000;
  const TOAST_MS = 4000;
  const LOG_MAX = 60;

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const setText = (e, v) => { if (e && e.textContent !== v) e.textContent = v; };
  const setClass = (e, cls, on) => { if (e) e.classList.toggle(cls, !!on); };

  const S = {
    ws: null,
    wsOpen: false,
    wsAttempt: 0,
    plcConnected: null,      // null = not reported yet
    reason: '',
    state: null,
    params: null,
    configKey: '',
    nextId: 1,
    pending: new Map(),      // id -> { desc, onAck, timer }
    chimePrev: null,
    lastHeartbeat: null,
    lastHeartbeatAt: 0,
    doorHeld: new Array(NUM_CARS).fill(false),
    releaseOwed: new Array(NUM_CARS).fill(false),
    loadHoldUntil: new Array(NUM_CARS).fill(0),
    loadTimers: new Array(NUM_CARS).fill(null),
    paramPending: new Map(), // key -> until timestamp
    soundOn: false,
    audioCtx: null,
    dom: null,               // floor-dependent element refs, see build()
  };

  // ---------------------------------------------------------------------------------------------
  // Hook API for page add-ons (Phase 10 evil.js). Events:
  //   'build'      ({ state })      after the floor-dependent DOM was rebuilt
  //   'state'      (state)          after every in-place update
  //   'connection' ({ connected })  when the effective connection changes
  // ---------------------------------------------------------------------------------------------
  const listeners = {};
  function emit(evt, arg) {
    for (const fn of listeners[evt] || []) {
      try { fn(arg); } catch (err) { console.error(`ElevatorPage '${evt}' listener failed`, err); }
    }
  }
  window.ElevatorPage = {
    on(evt, fn) { (listeners[evt] = listeners[evt] || []).push(fn); },
    logic: L,
    get state() { return S.state; },
    isConnected: () => isConnected(),
    soundEnabled: () => S.soundOn,
    audio: () => (S.soundOn ? audioContext() : null),
    dom: {
      band: (f) => S.dom?.bands[f] ?? null,
      hallRow: (f) => S.dom?.hallRows[f]?.row ?? null,
      hallIndicator: (f, car) => S.dom?.hallRows[f]?.ind[car - 1]?.floor ?? null,
      carPanel: (car) => S.dom?.cars[car - 1]?.panel ?? null,
      carIndicator: (car) => S.dom?.cars[car - 1]?.floor ?? null,
      carCallButton: (car, f) => S.dom?.cars[car - 1]?.callBtns[f] ?? null,
      carExtra: (car) => S.dom?.cars[car - 1]?.extra ?? null,
      shaftCar: (car) => S.dom?.shaftCars[car - 1]?.car ?? null,
      headerExtra: () => $('#header-extra'),
    },
  };

  // ---------------------------------------------------------------------------------------------
  // WebSocket
  // ---------------------------------------------------------------------------------------------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try {
      ws = new WebSocket(`${proto}//${location.host}/`);
    } catch (err) {
      scheduleReconnect();
      return;
    }
    S.ws = ws;
    ws.onopen = () => {
      S.wsOpen = true;
      S.wsAttempt = 0;
      S.plcConnected = null;
      S.reason = '';
      resetCounters();
      updateConnection();
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      onMessage(msg);
    };
    ws.onclose = () => {
      const was = S.wsOpen;
      S.wsOpen = false;
      S.ws = null;
      S.plcConnected = null;
      if (was) S.reason = 'WebSocket closed';
      failPending('connection lost');
      updateConnection();
      scheduleReconnect();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  function scheduleReconnect() {
    const delay = L.backoffMs(S.wsAttempt++);
    setText($('#conn'), `reconnecting in ${(delay / 1000).toFixed(1)} s…`);
    setTimeout(connect, delay);
  }

  function isConnected() { return S.wsOpen && S.plcConnected === true; }

  let lastConnected = false;
  function updateConnection() {
    const on = isConnected();
    const conn = $('#conn');
    if (on) setText(conn, 'connected');
    else if (!S.wsOpen) setText(conn, `service offline${S.reason ? ` (${S.reason})` : ''}`);
    else if (S.plcConnected === null) setText(conn, 'waiting for PLC…');
    else setText(conn, `PLC disconnected${S.reason ? ` (${S.reason})` : ''}`);
    setClass(conn, 'ok', on);
    setClass(conn, 'bad', !on);
    setClass(document.body, 'offline', !on);
    applyEnabled();
    if (!on) releaseAllDoorButtons(false);
    if (on !== lastConnected) {
      lastConnected = on;
      resetCounters();
      if (on) {
        S.releaseOwed.forEach((owed, i) => { if (owed) sendCommand(CMD.DoorOpenRelease, { nCar: i + 1 }); });
        S.releaseOwed.fill(false);
      }
      emit('connection', { connected: on });
    }
  }

  /** All controls are disabled while disconnected (WEB-5). Page-local toggles (data-local) stay usable. */
  function applyEnabled() {
    const on = isConnected();
    document.querySelectorAll('button, input, select').forEach((c) => {
      if (c.hasAttribute('data-local')) return;
      c.disabled = !on;
    });
  }

  function resetCounters() {
    S.chimePrev = null;   // adopt the next values without chiming
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'connection':
        S.plcConnected = !!msg.connected;
        S.reason = msg.reason || '';
        updateConnection();
        break;
      case 'state':
        if (S.plcConnected === null) { S.plcConnected = true; updateConnection(); }
        onState(msg.state);
        break;
      case 'params':
        S.params = msg.params;
        renderParams();
        break;
      case 'ack':
        onAck(msg);
        break;
      case 'error':
        if (msg.id !== undefined && S.pending.has(msg.id)) {
          onAck({ id: msg.id, accepted: false, reason: msg.message });
        } else {
          toast(`Error: ${msg.message}`, true);
          log(`error: ${msg.message}`, true);
        }
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Commands and acks
  // ---------------------------------------------------------------------------------------------
  function sendRaw(payload, desc, onAck) {
    if (!S.ws || S.ws.readyState !== WebSocket.OPEN || !isConnected()) {
      toast(`Not connected: ${desc} not sent`, true);
      return null;
    }
    const id = S.nextId++;
    const timer = setTimeout(() => {
      if (!S.pending.has(id)) return;
      S.pending.delete(id);
      log(`${desc}: no ack`, true);
      onAck?.({ accepted: false, reason: 'no ack (timeout)' });
    }, ACK_TIMEOUT_MS);
    S.pending.set(id, { desc, onAck, timer });
    S.ws.send(JSON.stringify({ ...payload, id }));
    return id;
  }

  function sendCommand(eCmd, fields, onAck) {
    const cmd = L.makeCommand(eCmd, fields);
    const desc = L.describeCommand(cmd, S.state?.nPenthouseActive ?? 0);
    return sendRaw({ type: 'command', cmd }, desc, onAck);
  }

  function onAck(msg) {
    const p = S.pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer);
    S.pending.delete(msg.id);
    const reason = msg.reason ? String(msg.reason) : '';
    if (msg.accepted) {
      log(`✓ ${p.desc}${reason ? ` — ${reason}` : ''}`);
    } else {
      log(`✗ ${p.desc} — ${reason || 'rejected'}`, true);
      toast(`${p.desc} rejected: ${reason || 'no reason given'}`, true);
    }
    p.onAck?.(msg);
  }

  function failPending(reason) {
    for (const [id, p] of S.pending) {
      clearTimeout(p.timer);
      p.onAck?.({ id, accepted: false, reason });
    }
    S.pending.clear();
  }

  // ---------------------------------------------------------------------------------------------
  // Log, toasts, sound
  // ---------------------------------------------------------------------------------------------
  function log(text, bad = false) {
    const list = $('#log');
    const li = el('li', bad ? 'bad' : '', `${new Date().toLocaleTimeString()}  ${text}`);
    list.prepend(li);
    while (list.children.length > LOG_MAX) list.lastChild.remove();
  }

  function toast(text, bad = false) {
    const t = el('div', `toast${bad ? ' bad' : ''}`, text);
    $('#toasts').append(t);
    setTimeout(() => t.remove(), TOAST_MS);
  }

  function audioContext() {
    if (!S.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      S.audioCtx = new Ctx();
    }
    if (S.audioCtx.state === 'suspended') S.audioCtx.resume();
    return S.audioCtx;
  }

  /** Two-tone hall lantern chime (IND-2), generated with Web Audio. */
  function playChime() {
    const ctx = S.soundOn ? audioContext() : null;
    if (!ctx) return;
    const t0 = ctx.currentTime;
    [[659.25, 0], [523.25, 0.35]].forEach(([freq, at]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + at);
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.9);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0 + at);
      osc.stop(t0 + at + 1);
    });
  }

  // ---------------------------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------------------------
  function onState(st) {
    if (!st || !Array.isArray(st.aCar)) return;
    S.state = st;
    if (st.nHeartbeat !== S.lastHeartbeat) {
      S.lastHeartbeat = st.nHeartbeat;
      S.lastHeartbeatAt = Date.now();
    }
    const key = L.configKey(st);
    if (key !== S.configKey) {
      S.configKey = key;
      build(st);
      emit('build', { state: st });
    }
    render(st);
    emit('state', st);
  }

  /** Rebuilds the floor-dependent DOM: shaft, hall panels, car panels (WEB-7). */
  function build(st) {
    const n = L.clampFloors(st.nFloorsActive);
    const ph = st.nPenthouseActive;
    const band = L.bandHeight(n);
    const dom = { n, ph, band, bands: [], hallRows: [], cars: [], shaftCars: [] };

    // Shaft
    const shaft = $('#shaft');
    shaft.replaceChildren();
    shaft.style.setProperty('--band', `${band}px`);
    shaft.style.height = `${n * band}px`;
    const bands = el('div', 'bands');
    for (let f = n; f >= 1; f--) {
      const b = el('div', 'band');
      b.dataset.floor = f;
      b.append(el('span', 'band-label', L.floorLabel(f, ph)));
      if (f === ph) b.classList.add('ph');
      bands.append(b);
      dom.bands[f] = b;
    }
    shaft.append(bands);
    const cols = el('div', 'shaft-cols');
    for (let c = 1; c <= NUM_CARS; c++) {
      const col = el('div', 'shaft-col');
      col.dataset.car = c;
      const car = el('div', 'shaft-car');
      car.dataset.car = c;
      const doors = el('div', 'doors');
      const left = el('div', 'leaf left');
      const right = el('div', 'leaf right');
      doors.append(left, right);
      const info = el('div', 'car-info');
      const dir = el('span', 'dir');
      const num = el('span', 'num', String(c));
      info.append(dir, num);
      car.append(doors, info);
      col.append(car);
      cols.append(col);
      dom.shaftCars.push({ car, left, right, dir });
    }
    shaft.append(cols);
    const scroll = $('#shaft-scroll');
    requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });

    // Hall panels: header + one compact row per floor, top floor first
    const head = $('#hall-head');
    head.replaceChildren(
      el('span', 'hall-label', 'Floor'),
      el('span', 'hall-calls', 'Calls (P = priority, → car)'),
      el('span', 'pos-inds', 'Cars 1–4'),
      el('span', 'lanterns', 'Lanterns'),
    );
    const list = $('#hall-list');
    list.replaceChildren();
    list.classList.toggle('compact', n > 20);
    for (let f = n; f >= 1; f--) {
      const row = el('div', 'hall-row');
      row.dataset.floor = f;
      if (f === ph) row.classList.add('ph');
      row.append(el('span', 'hall-label', L.floorLabel(f, ph)));
      const calls = el('span', 'hall-calls');
      const btns = L.hallButtons(f, n);
      const mkCall = (dirValue, show) => {
        const wrap = el('span', 'hall-call');
        if (!show) { wrap.classList.add('none'); calls.append(wrap); return null; }
        const btn = el('button', 'hall-btn ctl', L.dirArrow(dirValue));
        btn.title = `Hall call ${L.floorLabel(f, ph)} ${L.nameOf(DIR, dirValue)} (press again to raise priority)`;
        btn.addEventListener('click', () => sendCommand(CMD.HallCall, { nFloor: f, eDir: dirValue }));
        const prio = el('span', 'prio');
        const assigned = el('span', 'assigned');
        wrap.append(btn, prio, assigned);
        calls.append(wrap);
        return { btn, prio, assigned };
      };
      const up = mkCall(DIR.Up, btns.up);
      const down = mkCall(DIR.Down, btns.down);
      row.append(calls);
      const inds = el('span', 'pos-inds');
      const ind = [];
      for (let c = 1; c <= NUM_CARS; c++) {
        const box = el('span', 'pos-ind');
        box.dataset.car = c;
        box.title = `Car ${c}`;
        const floor = el('span', 'pos-floor');
        const dir = el('span', 'pos-dir');
        box.append(floor, dir);
        inds.append(box);
        ind.push({ box, floor, dir });
      }
      row.append(inds);
      const lans = el('span', 'lanterns');
      const lanterns = [];
      for (let c = 1; c <= NUM_CARS; c++) {
        const lan = el('span', 'lantern');
        lan.dataset.car = c;
        lan.title = `Lantern car ${c}`;
        lans.append(lan);
        lanterns.push(lan);
      }
      row.append(lans);
      let pin = null;
      if (f === ph) pin = buildPinEntry(0, row);
      list.append(row);
      dom.hallRows[f] = { row, up, down, ind, lanterns, pin };
    }

    // Car panels
    const panels = $('#car-panels');
    panels.replaceChildren();
    for (let c = 1; c <= NUM_CARS; c++) dom.cars.push(buildCarPanel(c, n, ph, panels));

    S.dom = dom;
    S.chimePrev = null;
    setText($('#config-info'), `${n} floors · PH ${ph > 0 ? ph : 'off'} · ${Number(st.fFloorHeightActive).toFixed(2)} m · rev ${st.nConfigRevision}`);
    applyEnabled();
    renderParams();
  }

  function buildPinEntry(nCar, parent) {
    const wrap = el('span', 'pin-entry');
    const input = el('input', 'ctl pin');
    input.type = 'password';
    input.maxLength = L.PIN_LEN;
    input.placeholder = 'PIN';
    input.autocomplete = 'off';
    input.size = 5;
    const btn = el('button', 'ctl', 'Enter');
    const auth = el('span', 'auth');
    const result = el('span', 'pin-result');
    const submit = () => {
      const pin = input.value.trim();
      if (!pin) return;
      input.value = '';
      setText(result, '…');
      sendCommand(CMD.EnterPin, { nCar, sText: pin }, (ack) => {
        setText(result, ack.accepted ? '✓' : `✗ ${ack.reason || 'rejected'}`);
        setClass(result, 'bad', !ack.accepted);
      });
    };
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    wrap.append(input, btn, auth, result);
    parent.append(wrap);
    return { input, auth, result };
  }

  function buildCarPanel(c, n, ph, parent) {
    const panel = el('section', 'car-panel');
    panel.dataset.car = c;

    const head = el('header', 'cp-head');
    head.append(el('h3', '', `Car ${c}`));
    const indicator = el('span', 'cp-ind');
    const floor = el('span', 'cp-floor');
    const dir = el('span', 'cp-dir');
    indicator.append(floor, dir);
    head.append(indicator);
    panel.append(head);

    const badges = el('div', 'badges');
    const badge = (cls, text, title) => { const b = el('span', `badge ${cls}`, text); b.title = title; badges.append(b); return b; };
    const b = {
      full: badge('full', 'FULL', 'Full load: hall calls bypassed (LOAD-2)'),
      over: badge('over', 'OVERLOAD', 'Overload: car will not depart (LOAD-3)'),
      express: badge('express', 'EXPRESS', 'Penthouse express service'),
      auth: badge('authb', 'PH AUTH', 'Penthouse authorised on this panel'),
      obst: badge('obstb', 'OBSTRUCTED', 'Obstruction sensor active'),
    };
    panel.append(badges);

    const status = el('dl', 'cp-status');
    const field = (label) => { status.append(el('dt', '', label)); const d = el('dd'); status.append(d); return d; };
    const s = {
      door: field('Door'),
      state: field('State'),
      next: field('Next stop'),
      park: field('Park target'),
      load: field('Load'),
      speed: field('Speed'),
    };
    panel.append(status);

    const extra = el('div', 'cp-extra');   // slot for page add-ons (evil.js)
    panel.append(extra);

    const grid = el('div', 'cp-floors');
    grid.style.setProperty('--cols', n > 32 ? 8 : n > 12 ? 6 : 4);
    const callBtns = [];
    for (let f = 1; f <= n; f++) {
      const btn = el('button', 'call-btn ctl', L.floorLabel(f, ph));
      btn.dataset.floor = f;
      if (f === ph) btn.classList.add('ph');
      btn.addEventListener('click', () => sendCommand(CMD.CarCall, { nCar: c, nFloor: f }));
      grid.append(btn);
      callBtns[f] = btn;
    }
    panel.append(grid);

    const doors = el('div', 'cp-doors');
    const openBtn = el('button', 'ctl door-open', '◀ ▶ Open');
    openBtn.title = 'Door Open (hold to keep the doors open)';
    const closeBtn = el('button', 'ctl door-close', '▶ ◀ Close');
    closeBtn.addEventListener('click', () => sendCommand(CMD.DoorClose, { nCar: c }));
    wireHoldButton(openBtn, c);
    doors.append(openBtn, closeBtn);
    panel.append(doors);

    const pinRow = el('div', 'cp-pin');
    pinRow.append(el('span', 'muted', 'Penthouse'));
    const pin = buildPinEntry(c, pinRow);
    panel.append(pinRow);

    const loadRow = el('div', 'cp-load');
    const slider = el('input', 'ctl');
    slider.type = 'range';
    slider.min = 0;
    slider.max = L.LOAD_MAX_KG;
    slider.step = L.LOAD_STEP_KG;
    slider.value = 0;
    const loadOut = el('output', '', '0 kg');
    slider.addEventListener('input', () => {
      setText(loadOut, `${slider.value} kg`);
      S.loadHoldUntil[c - 1] = Date.now() + LOAD_HOLD_MS;
      clearTimeout(S.loadTimers[c - 1]);
      S.loadTimers[c - 1] = setTimeout(() => {
        sendCommand(CMD.SetLoad, { nCar: c, fValue: Number(slider.value) });
        S.loadHoldUntil[c - 1] = Date.now() + LOAD_HOLD_MS;
      }, LOAD_DEBOUNCE_MS);
    });
    loadRow.append(el('span', 'muted', 'Load'), slider, loadOut);
    panel.append(loadRow);

    const obstBtn = el('button', 'ctl obst-btn', 'Obstruction: off');
    obstBtn.title = 'Simulated obstruction sensor (toggle)';
    obstBtn.addEventListener('click', () => {
      const on = !!S.state?.aCar?.[c - 1]?.bObstructed;
      sendCommand(CMD.SetObstruction, { nCar: c, fValue: on ? 0 : 1 });
    });
    panel.append(obstBtn);

    parent.append(panel);
    return { panel, floor, dir, b, s, extra, callBtns, openBtn, pin, slider, loadOut, obstBtn };
  }

  /** Door Open is press-and-hold: press on pointerdown, release on up/leave/cancel (DOOR-3). */
  function wireHoldButton(btn, c) {
    const press = (e) => {
      if (btn.disabled || S.doorHeld[c - 1]) return;
      if (e && e.pointerId !== undefined && btn.setPointerCapture) {
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      S.doorHeld[c - 1] = true;
      btn.classList.add('held');
      sendCommand(CMD.DoorOpenPress, { nCar: c });
    };
    const release = () => {
      if (!S.doorHeld[c - 1]) return;
      S.doorHeld[c - 1] = false;
      btn.classList.remove('held');
      sendCommand(CMD.DoorOpenRelease, { nCar: c });
    };
    btn.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); press(e); } });
    ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture'].forEach((t) => btn.addEventListener(t, release));
    btn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); press(); } });
    btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') release(); });
    btn.addEventListener('blur', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  function releaseAllDoorButtons(send) {
    for (let c = 1; c <= NUM_CARS; c++) {
      if (!S.doorHeld[c - 1]) continue;
      S.doorHeld[c - 1] = false;
      S.dom?.cars[c - 1]?.openBtn.classList.remove('held');
      if (send) sendCommand(CMD.DoorOpenRelease, { nCar: c });
      else if (S.wsOpen) S.releaseOwed[c - 1] = true;   // PLC dropped: send once it is back (the service releases on socket close)
    }
  }

  /** In-place update of everything from the latest state. */
  function render(st) {
    const dom = S.dom;
    if (!dom) return;
    const { n, ph, band } = dom;
    const fh = st.fFloorHeightActive;
    const cars = st.aCar;

    // Shaft
    for (let c = 0; c < NUM_CARS; c++) {
      const car = cars[c];
      const sc = dom.shaftCars[c];
      if (!car || !sc) continue;
      sc.car.style.transform = `translateY(${-L.carOffsetPx(car.fPosition, fh, band, n).toFixed(1)}px)`;
      const open = Math.min(1, Math.max(0, Number(car.fDoorPosition) || 0));
      const leaf = `${((1 - open) * 50).toFixed(1)}%`;
      if (sc.left.style.width !== leaf) { sc.left.style.width = leaf; sc.right.style.width = leaf; }
      setText(sc.dir, L.dirArrow(car.eDirection));
      setClass(sc.car, 'moving', car.eCarState === L.CAR.Moving || car.eCarState === L.CAR.Stopping);
      setClass(sc.car, 'overload', car.bOverload);
      setClass(sc.car, 'express', car.bExpress);
      sc.car.title = `Car ${c + 1}: ${L.floorLabel(car.nFloor, ph)} ${L.nameOf(DOOR, car.eDoorState)} ${Number(car.fVelocity).toFixed(2)} m/s`;
    }

    // Hall panels
    const chimeNow = [];
    for (let f = 1; f <= n; f++) {
      const h = st.aHall?.[f - 1];
      const row = dom.hallRows[f];
      if (!h || !row) continue;
      renderHallCall(row.up, h.stUp);
      renderHallCall(row.down, h.stDown);
      for (let c = 0; c < NUM_CARS; c++) {
        const car = cars[c];
        const ind = row.ind[c];
        setText(ind.floor, L.floorLabel(car?.nFloor, ph));
        setText(ind.dir, L.dirArrow(car?.eDirection));
        const lan = h.aLantern?.[c] ?? DIR.None;
        setText(row.lanterns[c], L.dirArrow(lan) || '·');
        setClass(row.lanterns[c], 'lit', lan !== DIR.None);
        chimeNow.push(Number(h.aChimeCount?.[c] ?? 0));
      }
      if (row.pin) {
        setText(row.pin.auth, st.stDiag?.bHallAuthorised ? 'authorised' : '');
        setClass(row.pin.auth, 'on', st.stDiag?.bHallAuthorised);
      }
    }
    const chimes = L.counterIncreases(S.chimePrev, chimeNow);
    S.chimePrev = chimeNow;
    if (chimes.length) {
      playChime();
      for (const i of chimes) {
        const f = Math.floor(i / NUM_CARS) + 1;
        const lan = dom.hallRows[f]?.lanterns[i % NUM_CARS];
        if (lan) { lan.classList.remove('chime'); void lan.offsetWidth; lan.classList.add('chime'); }
      }
    }

    // Car panels
    for (let c = 0; c < NUM_CARS; c++) {
      const car = cars[c];
      const p = dom.cars[c];
      if (!car || !p) continue;
      setText(p.floor, L.floorLabel(car.nFloor, ph));
      setText(p.dir, L.dirArrow(car.eDirection));
      setClass(p.b.full, 'on', car.bFullLoad && !car.bOverload);
      setClass(p.b.over, 'on', car.bOverload);
      setClass(p.b.express, 'on', car.bExpress);
      setClass(p.b.auth, 'on', car.bAuthorised);
      setClass(p.b.obst, 'on', car.bObstructed);
      setClass(p.panel, 'overload', car.bOverload);
      setText(p.s.door, `${L.nameOf(DOOR, car.eDoorState)} (${Math.round((Number(car.fDoorPosition) || 0) * 100)} %)`);
      setText(p.s.state, L.nameOf(L.CAR, car.eCarState));
      setText(p.s.next, car.nNextStop > 0 ? L.floorLabel(car.nNextStop, ph) : '—');
      setText(p.s.park, car.nParkTarget > 0 ? L.floorLabel(car.nParkTarget, ph) : '—');
      setText(p.s.load, `${Math.round(Number(car.fLoadKg) || 0)} kg`);
      setText(p.s.speed, `${Number(car.fVelocity || 0).toFixed(2)} m/s`);
      for (let f = 1; f <= n; f++) setClass(p.callBtns[f], 'lit', car.aCarCall?.[f - 1]);
      setText(p.pin.auth, car.bAuthorised ? 'authorised' : '');
      setClass(p.pin.auth, 'on', car.bAuthorised);
      if (Date.now() > S.loadHoldUntil[c]) {
        const kg = String(Math.round(Number(car.fLoadKg) || 0));
        if (p.slider.value !== kg) p.slider.value = kg;
        setText(p.loadOut, `${kg} kg`);
      }
      setText(p.obstBtn, `Obstruction: ${car.bObstructed ? 'ON' : 'off'}`);
      setClass(p.obstBtn, 'on', car.bObstructed);
    }

    renderDiag(st);
    renderApplyHints(st);
    setText($('#heartbeat'), `♥ ${st.nHeartbeat}`);
  }

  function renderHallCall(ui, call) {
    if (!ui || !call) return;
    setClass(ui.btn, 'lit', call.bLamp);
    setText(ui.prio, call.bLamp ? `P${call.nPriority}` : '');
    setClass(ui.prio, 'hot', call.bLamp && call.nPriority > 0);
    setText(ui.assigned, call.bLamp && call.nAssignedCar > 0 ? `→${call.nAssignedCar}` : '');
  }

  // ---------------------------------------------------------------------------------------------
  // Diagnostics
  // ---------------------------------------------------------------------------------------------
  const DIAG = [
    ['nGLimitViolations', 'G-limit violations', (d) => String(d.nGLimitViolations), (d) => d.nGLimitViolations > 0],
    ['bGLimitClamped', 'G-limit clamped', (d) => (d.bGLimitClamped ? 'YES' : 'no'), (d) => d.bGLimitClamped],
    ['fActiveAccelLimit', 'Active accel limit', (d) => `${Number(d.fActiveAccelLimit).toFixed(3)} m/s²`],
    ['nParamClampCount', 'Parameter clamps', (d) => `${d.nParamClampCount}${d.sLastParamClamp ? ` — ${d.sLastParamClamp}` : ''}`, (d) => d.nParamClampCount > 0],
    ['nRejectedCommands', 'Rejected commands', (d) => `${d.nRejectedCommands}${d.sLastRejectReason ? ` — ${d.sLastRejectReason}` : ''}`, (d) => d.nRejectedCommands > 0],
    ['nWrongPinCount', 'Wrong PINs', (d) => String(d.nWrongPinCount), (d) => d.nWrongPinCount > 0],
    ['nAuthTimeouts', 'Auth timeouts', (d) => String(d.nAuthTimeouts)],
    ['nAssignmentChanges', 'Assignment changes', (d) => String(d.nAssignmentChanges)],
    ['nCommandCount', 'Commands processed', (d) => String(d.nCommandCount ?? '')],
    ['heartbeat', 'Heartbeat', (d, st) => `${st.nHeartbeat} (cycle ${(Number(st.fCycleTime) * 1000).toFixed(0)} ms)`],
  ];
  const diagEls = {};
  function buildDiag() {
    const dl = $('#diag');
    for (const [key, label] of DIAG) {
      dl.append(el('dt', '', label));
      diagEls[key] = el('dd');
      dl.append(diagEls[key]);
    }
  }
  function renderDiag(st) {
    const d = st.stDiag || {};
    for (const [key, , fmt, warn] of DIAG) {
      setText(diagEls[key], fmt(d, st));
      setClass(diagEls[key], 'warn', warn ? warn(d) : false);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Parameters
  // ---------------------------------------------------------------------------------------------
  const paramEls = {};
  function buildParams() {
    const box = $('#params');
    for (const def of L.PARAMS) {
      const row = el('label', 'param-row');
      const name = el('span', 'param-name', def.label);
      if (def.applyOnly) name.append(' ', el('span', 'apply-tag', 'Apply'));
      const input = el('input', 'ctl');
      input.type = def.kind === 'string' ? 'text' : 'number';
      if (def.kind === 'string') input.maxLength = def.maxLength ?? L.PIN_LEN;
      if (def.kind === 'int') input.step = 1;
      else if (def.kind === 'time') input.step = 0.1;
      else if (def.step) input.step = def.step;
      if (def.min !== undefined) input.min = def.min;
      if (def.max !== undefined) input.max = def.max;
      input.title = def.key;
      const unit = el('span', 'param-unit', def.kind === 'time' ? 's' : def.unit);
      const note = el('span', 'param-note');
      input.addEventListener('change', () => writeParam(def, input, note));
      input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.blur(); renderParams(true); } });
      row.append(name, input, unit, note);
      box.append(row);
      paramEls[def.key] = { input, note };
    }
  }

  function writeParam(def, input, note) {
    const parsed = L.paramFromInput(def, input.value);
    if (!parsed.ok) {
      input.classList.add('invalid');
      setText(note, parsed.error);
      return;
    }
    input.classList.remove('invalid');
    setText(note, '…');
    S.paramPending.set(def.key, Date.now() + ACK_TIMEOUT_MS);
    const id = sendRaw({ type: 'params', params: { [def.key]: parsed.value } }, `param ${def.key} = ${input.value}`, (ack) => {
      S.paramPending.delete(def.key);
      setText(note, ack.accepted ? '✓' : `✗ ${ack.reason || 'rejected'}`);
      setClass(note, 'bad', !ack.accepted);
      const shown = note.textContent;
      setTimeout(() => { if (note.textContent === shown) setText(note, ''); }, ack.accepted ? 2000 : 8000);
      renderParams();
    });
    if (id === null) S.paramPending.delete(def.key);
  }

  function renderParams(force = false) {
    if (!S.params) return;
    for (const def of L.PARAMS) {
      const p = paramEls[def.key];
      if (!p) continue;
      const busy = (S.paramPending.get(def.key) ?? 0) > Date.now();
      if (!force && (document.activeElement === p.input || busy)) continue;
      p.input.value = L.paramToDisplay(def, S.params[def.key]);
      p.input.classList.remove('invalid');
    }
    if (S.state) renderApplyHints(S.state);
  }

  function renderApplyHints(st) {
    for (const def of L.PARAMS) {
      if (!def.applyOnly) continue;
      const p = paramEls[def.key];
      if (!p || p.note.textContent === '…') continue;
      const pending = L.pendingApply(def, S.params, st);
      const active = def.kind === 'real' ? Number(st[def.active]).toFixed(2) : String(st[def.active]);
      const text = pending ? `active ${active} — pending Apply` : '';
      if (!p.note.textContent.startsWith('✓') && !p.note.textContent.startsWith('✗')) setText(p.note, text);
      setClass(p.input, 'pending', pending);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Static controls and start-up
  // ---------------------------------------------------------------------------------------------
  function init() {
    buildDiag();
    buildParams();
    $('#apply-config').addEventListener('click', () => {
      const out = $('#apply-result');
      setText(out, 'applying…');
      out.className = 'muted';
      sendCommand(CMD.ApplyConfig, {}, (ack) => {
        setText(out, ack.accepted ? `accepted${ack.reason ? `: ${ack.reason}` : ''}` : `rejected: ${ack.reason || 'no reason given'}`);
        out.className = ack.accepted ? 'ok' : 'bad';
      });
    });
    $('#reset-diag').addEventListener('click', () => sendCommand(CMD.ResetDiagnostics));
    const sound = $('#sound-toggle');
    sound.checked = false;
    sound.addEventListener('change', () => {
      S.soundOn = sound.checked;
      if (S.soundOn) audioContext();   // created inside the click: browsers allow audio from here on
    });
    window.addEventListener('blur', () => releaseAllDoorButtons(isConnected()));
    setInterval(() => {
      if (!isConnected() || !S.lastHeartbeatAt) return;
      const stale = Date.now() - S.lastHeartbeatAt > STALE_HEARTBEAT_MS;
      setClass($('#heartbeat'), 'bad', stale);
      $('#heartbeat').title = stale ? 'Heartbeat not changing: PLC stopped?' : '';
    }, 1000);
    applyEnabled();
    connect();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
