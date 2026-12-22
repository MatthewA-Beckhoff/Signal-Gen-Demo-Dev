// Floor 13, the evil floor: page-only effects (Phase 10, SPEC §11a). Cosmetic only; the PLC data stays truthful.
// Uses the app.js hook API (window.ElevatorPage.on / .dom / .audio). Pure logic is exported for Node tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.ElevatorEvil = api;
    if (root.ElevatorPage) api.attach(root.ElevatorPage, root.document);
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EVIL_FLOOR = 13;
  const INDICATOR_MS = 2000;          // '666' on the indicators (EVIL-3)
  const MESSAGE_MS = 3000;            // spooky message (EVIL-5)
  const KIDDING_MS = 2000;            // then "Just kidding!"
  const EFFECT_MS = MESSAGE_MS + KIDDING_MS;
  const TICK_MS = 100;
  const STANDING_SPEED = 0.01;        // m/s
  const FLAME_COUNT = 9;
  const MSG_WELCOME = 'Welcome to Floor 13… you may never leave';
  const MSG_KIDDING = 'Just kidding! 😈';
  const CAR_MOVING = 1;
  const CAR_STOPPING = 2;
  const DOOR_OPENING = 1;

  /** The evil floor exists only in buildings with at least 13 floors (T-16). */
  const isActive = (nFloors) => Number(nFloors) >= EVIL_FLOOR;

  /**
   * Per-car evil-arrival detection (EVIL-2). After reset() the first update adopts the counters
   * without firing, so a reload or reconnect never replays an old event. A decrease is adopted too.
   */
  function createArrivalTracker() {
    let prev = null;
    return {
      reset() { prev = null; },
      update(counts, active) {
        const next = counts.map((v) => Number(v) || 0);
        const fired = [];
        if (active && prev && prev.length === next.length) {
          for (let i = 0; i < next.length; i++) if (next[i] > prev[i]) fired.push(i);
        }
        prev = next;
        return fired;
      },
    };
  }

  /** Text shown on the indicators for elapsed ms since the event, or null when back to normal. */
  const indicatorAt = (elapsed) => (elapsed >= 0 && elapsed < INDICATOR_MS ? '666' : null);

  /** Car panel message for elapsed ms since the event (EVIL-5), or null. */
  function messageAt(elapsed) {
    if (elapsed < 0) return null;
    if (elapsed < MESSAGE_MS) return MSG_WELCOME;
    if (elapsed < EFFECT_MS) return MSG_KIDDING;
    return null;
  }

  /** A car standing at floor 13 (shaft and car panel glow, EVIL-1). */
  function isStandingAtEvil(car) {
    if (!car) return false;
    return car.nFloor === EVIL_FLOOR && Math.abs(Number(car.fVelocity) || 0) < STANDING_SPEED
      && car.eCarState !== CAR_MOVING && car.eCarState !== CAR_STOPPING;
  }

  /** Creak indicator while the doors open slowly at the themed floor (EVIL-6). */
  const isCreaking = (car) => !!car && !!car.bDoorCreak && car.eDoorState === DOOR_OPENING;

  // ---------------------------------------------------------------------------------------------
  // Sound (EVIL-4): generated with Web Audio, no audio files.
  // ---------------------------------------------------------------------------------------------
  function playLaugh(ctx) {
    const t0 = ctx.currentTime + 0.05;
    const out = ctx.createGain();
    out.gain.value = 0.35;
    out.connect(ctx.destination);
    const syllables = 7;
    for (let i = 0; i < syllables; i++) {
      const at = t0 + i * 0.19;
      const pitch = 210 - i * 14 + (i % 2) * 8;          // "ha-ha-ha" falling
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(pitch * 1.15, at);
      osc.frequency.exponentialRampToValueAtTime(pitch, at + 0.12);
      const vib = ctx.createOscillator();
      const vibGain = ctx.createGain();
      vib.frequency.value = 28;
      vibGain.gain.value = 9;
      vib.connect(vibGain).connect(osc.frequency);
      const formant = ctx.createBiquadFilter();
      formant.type = 'bandpass';
      formant.frequency.value = 750;                     // open "a" vowel
      formant.Q.value = 3;
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, at);
      env.gain.exponentialRampToValueAtTime(1, at + 0.025);
      env.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(formant).connect(env).connect(out);
      osc.start(at); vib.start(at);
      osc.stop(at + 0.18); vib.stop(at + 0.18);
    }
  }

  function playCreak(ctx) {
    const t0 = ctx.currentTime + 0.05;
    const dur = 1.4;
    const osc = ctx.createOscillator();
    osc.type = 'square';                                 // pulse train = stick-slip creak
    osc.frequency.setValueAtTime(22, t0);
    osc.frequency.linearRampToValueAtTime(55, t0 + dur * 0.4);
    osc.frequency.linearRampToValueAtTime(30, t0 + dur * 0.7);
    osc.frequency.linearRampToValueAtTime(48, t0 + dur);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, t0);
    filter.frequency.linearRampToValueAtTime(1400, t0 + dur);
    filter.Q.value = 6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(0.5, t0 + 0.1);
    env.gain.setValueAtTime(0.5, t0 + dur - 0.2);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(filter).connect(env).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  // ---------------------------------------------------------------------------------------------
  // Browser wiring
  // ---------------------------------------------------------------------------------------------
  function attach(page, doc) {
    const L = page.logic;
    const tracker = createArrivalTracker();
    const started = [];                 // per car: performance.now() of the last event, or null
    let active = false;

    const addFlames = (host) => {
      if (!host || host.querySelector(':scope > .flames')) return;
      const flames = doc.createElement('div');
      flames.className = 'flames';
      flames.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < FLAME_COUNT; i++) {
        const f = doc.createElement('span');
        f.style.setProperty('--i', i);
        flames.append(f);
      }
      host.prepend(flames);
    };

    /** Decorates a freshly built DOM (EVIL-1) and adds the per-car message / creak slots. */
    function decorate(st) {
      active = isActive(st.nFloorsActive);
      doc.body.classList.toggle('evil-on', active);
      started.length = 0;
      if (!active) return;
      const band = page.dom.band(EVIL_FLOOR);
      const row = page.dom.hallRow(EVIL_FLOOR);
      [band, row].forEach((e) => { if (e) { e.classList.add('evil-floor'); addFlames(e); } });
      for (let c = 1; c <= L.NUM_CARS; c++) {
        page.dom.carCallButton(c, EVIL_FLOOR)?.classList.add('evil-btn');
        const extra = page.dom.carExtra(c);
        if (extra && !extra.querySelector('.evil-msg')) {
          const msg = doc.createElement('div');
          msg.className = 'evil-msg';
          const creak = doc.createElement('div');
          creak.className = 'evil-creak';
          creak.textContent = '🚪 creeeak…';
          extra.append(msg, creak);
        }
      }
    }

    function fire(carIndex) {
      started[carIndex] = performance.now();
      const ctx = page.audio();          // null unless the user enabled sound
      if (ctx) { playLaugh(ctx); playCreak(ctx); }
    }

    /** Applies the timed effects; called after every state update and on a timer. */
    function apply() {
      const st = page.state;
      if (!st || !active) return;
      const now = performance.now();
      const ph = st.nPenthouseActive;
      for (let c = 1; c <= L.NUM_CARS; c++) {
        const car = st.aCar?.[c - 1];
        const t = started[c - 1];
        const elapsed = t == null ? -1 : now - t;
        const text = indicatorAt(elapsed);
        for (const ind of [page.dom.carIndicator(c), page.dom.hallIndicator(EVIL_FLOOR, c)]) {
          if (!ind) continue;
          if (text) {
            if (ind.textContent !== text) ind.textContent = text;
            ind.classList.add('evil-666');
          } else if (ind.classList.contains('evil-666')) {
            ind.classList.remove('evil-666');
            ind.textContent = L.floorLabel(car?.nFloor, ph);
          }
        }
        const msg = messageAt(elapsed);
        const extra = page.dom.carExtra(c);
        const msgEl = extra?.querySelector('.evil-msg');
        if (msgEl) {
          const want = msg ?? '';
          if (msgEl.textContent !== want) msgEl.textContent = want;
          msgEl.classList.toggle('on', !!msg);
          msgEl.classList.toggle('kidding', msg === MSG_KIDDING);
        }
        if (t != null && elapsed >= EFFECT_MS) started[c - 1] = null;
        const glow = isStandingAtEvil(car);
        page.dom.shaftCar(c)?.classList.toggle('evil-glow', glow);
        page.dom.carPanel(c)?.classList.toggle('evil-glow', glow);
        extra?.querySelector('.evil-creak')?.classList.toggle('on', isCreaking(car));
      }
    }

    page.on('build', ({ state }) => {
      decorate(state);
      if (!active) tracker.reset();
    });
    page.on('connection', () => tracker.reset());
    page.on('state', (st) => {
      const counts = (st.aCar || []).map((car) => car?.nEvilArrivalCount ?? 0);
      for (const i of tracker.update(counts, active)) fire(i);
      apply();
    });
    setInterval(apply, TICK_MS);
  }

  return {
    EVIL_FLOOR, INDICATOR_MS, MESSAGE_MS, KIDDING_MS, MSG_WELCOME, MSG_KIDDING,
    isActive, createArrivalTracker, indicatorAt, messageAt, isStandingAtEvil, isCreaking, attach,
  };
});
