'use strict';
/* Overview page: one card per tank, generated from tankCount in the snapshot. */
(function () {
  const A = window.TankApp;
  const U = A.ui;
  const cardsHost = () => document.getElementById('cards');
  let cards = []; // one object of element refs per tank

  function buildCard(n) {
    const el = document.createElement('article');
    el.className = 'card';
    el.innerHTML = `
      <header class="card-head">
        <h2>Tank ${n}</h2>
        <a class="detail-link" href="tank.html?id=${n}">Details</a>
      </header>
      <div class="card-body">
        <div class="levelbar-host"></div>
        <div class="card-info">
          <div class="level-text">--</div>
          <div class="state-label">--</div>
          <div class="pills"><span class="pill inlet">Inlet</span><span class="pill outlet">Outlet</span></div>
          <div class="badge badge-ok">No alarm</div>
          <div class="warn invalid" hidden>Level invalid</div>
        </div>
      </div>
      <div class="row">
        <label class="grow">Setpoint <input class="sp" type="number" step="any" min="0" max="100"> %</label>
        <button class="btn applySp">Apply</button>
      </div>
      <div class="row">
        <label class="grow">Drain to <input class="drain" type="number" step="any" min="0" max="100" value="30"> %</label>
        <button class="btn drainBtn">Drain</button>
      </div>
      <div class="row buttons">
        <button class="btn btn-primary bAuto">Auto</button>
        <button class="btn btn-danger bStop">Stop</button>
        <button class="btn bResume">Resume</button>
        <button class="btn bReset">Reset</button>
      </div>
      <div class="reject-line" title="Last reject reason"></div>`;
    const q = (s) => el.querySelector(s);
    const c = {
      n,
      el,
      bar: U.createLevelBar(q('.levelbar-host')),
      level: q('.level-text'),
      state: q('.state-label'),
      inlet: q('.inlet'),
      outlet: q('.outlet'),
      badge: q('.badge'),
      invalid: q('.invalid'),
      sp: q('.sp'),
      applySp: q('.applySp'),
      drain: q('.drain'),
      drainBtn: q('.drainBtn'),
      buttons: [q('.bAuto'), q('.bStop'), q('.bResume'), q('.bReset')],
      reject: q('.reject-line'),
    };

    const applySetpoint = () => {
      const cfg = A.state.cfg[n - 1];
      if (!cfg) return Promise.reject(new Error('no config yet'));
      let sp;
      try {
        sp = U.parseNum(c.sp, 'Setpoint');
      } catch (e) {
        A.toast(e.message, true);
        return Promise.reject(e);
      }
      return A.setCfg(n, { ...cfg, fSetpoint: sp }).then(() => {
        U.released(c.sp);
        A.toast(`Tank ${n}: setpoint ${sp} sent`);
      });
    };
    U.bindField(c.sp, () => applySetpoint().catch(() => {}));
    U.bindField(c.drain, () => c.drainBtn.click());
    A.onClick(c.applySp, applySetpoint);
    A.onClick(c.drainBtn, () => {
      let target;
      try {
        target = U.parseNum(c.drain, 'Drain target');
      } catch (e) {
        A.toast(e.message, true);
        return Promise.reject(e);
      }
      return A.cmd(n, 'bDrain', { drainTarget: target }).then(() => A.toast(`Tank ${n}: drain to ${target} % sent`));
    });
    const oneShot = (btn, name, label) => A.onClick(btn, () => A.cmd(n, name).then(() => A.toast(`Tank ${n}: ${label} sent`)));
    oneShot(c.buttons[0], 'bAuto', 'Auto');
    oneShot(c.buttons[1], 'bStop', 'Stop');
    oneShot(c.buttons[2], 'bResume', 'Resume');
    oneShot(c.buttons[3], 'bReset', 'Reset');
    return c;
  }

  function ensureCards() {
    const n = A.state.tankCount;
    if (cards.length === n) return;
    const host = cardsHost();
    host.innerHTML = '';
    cards = [];
    for (let i = 1; i <= n; i++) {
      const c = buildCard(i);
      cards.push(c);
      host.appendChild(c.el);
    }
  }

  function render() {
    const have = A.state.tankCount > 0 && A.state.status.length === A.state.tankCount;
    document.getElementById('waiting').hidden = have;
    if (!have) {
      // keep the last values on screen but disable everything
      cards.forEach((c) => c.el.querySelectorAll('button,input').forEach((e) => (e.disabled = true)));
      return;
    }
    ensureCards();
    cards.forEach((c, i) => {
      const s = A.state.status[i];
      const cfg = A.state.cfg[i];
      if (!s) return;
      c.level.textContent = `${Number(s.fLevel).toFixed(1)} %`;
      c.state.textContent = U.stateName(s);
      c.state.className = `state-label ${U.stateClass(s)}`;
      U.setPill(c.inlet, s.bInletOpen, 'Inlet open', 'Inlet closed');
      U.setPill(c.outlet, s.bOutletOpen, 'Outlet open', 'Outlet closed');
      U.setAlarmBadge(c.badge, s);
      c.invalid.hidden = s.bLevelValid;
      if (cfg) {
        c.bar.update(s.fLevel, s.bLevelValid, s.fSetpoint, cfg.fHighHighLimit, cfg.fLowLowLimit);
        U.syncField(c.sp, cfg.fSetpoint);
      }
      c.reject.textContent = s.sLastRejectReason ? `Rejected: ${s.sLastRejectReason}` : '';
      c.el.classList.toggle('alarm', s.bAlarmActive || s.alarms.length > 0);
      A.enable(c.sp, true);
      A.enable(c.applySp, !!cfg);
      A.enable(c.drain, true);
      A.enable(c.drainBtn, true);
      c.buttons.forEach((b) => A.enable(b, true));
    });
  }

  A.onChange(render);
})();
