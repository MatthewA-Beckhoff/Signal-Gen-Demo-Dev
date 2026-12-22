'use strict';
/* Tank detail page: tank.html?id=N */
(function () {
  const A = window.TankApp;
  const U = A.ui;
  const $ = (id) => document.getElementById(id);
  const tank = Number(new URLSearchParams(location.search).get('id'));

  const NUM_FIELDS = ['fSetpoint', 'fDeadband', 'fHighHighLimit', 'fLowLowLimit', 'tFlowTimeout', 'fTimeoutMinChange', 'fInflowRate', 'fOutflowRate', 'fConsumerDraw'];
  const BOOL_FIELDS = ['bFaultInletStuck', 'bFaultOutletStuck', 'bFaultSensorFrozen'];
  const LABELS = {
    fSetpoint: 'Setpoint', fDeadband: 'Deadband', fHighHighLimit: 'High-high limit', fLowLowLimit: 'Low-low limit',
    tFlowTimeout: 'Flow timeout', fTimeoutMinChange: 'Timeout min. change', fInflowRate: 'Inflow rate',
    fOutflowRate: 'Outflow rate', fConsumerDraw: 'Consumer draw',
  };
  const field = Object.fromEntries([...NUM_FIELDS, ...BOOL_FIELDS].map((k) => [k, $(k)]));
  let bar = null;

  $('title').textContent = `Tank ${Number.isInteger(tank) ? tank : '?'}`;
  document.title = `Tank ${tank} - detail`;
  bar = U.createLevelBar($('levelbar'));

  // ---------------------------------------------------------------- actions
  const oneShot = (id, name, label) => A.onClick($(id), () => A.cmd(tank, name).then(() => A.toast(`${label} sent`)));
  oneShot('bAuto', 'bAuto', 'Auto');
  oneShot('bManual', 'bManual', 'Manual');
  oneShot('bStop', 'bStop', 'Stop');
  oneShot('bResume', 'bResume', 'Resume');
  oneShot('bReset', 'bReset', 'Reset');

  const drainBtn = $('bDrain');
  U.bindField($('drainTarget'), () => drainBtn.click());
  A.onClick(drainBtn, () => {
    let target;
    try {
      target = U.parseNum($('drainTarget'), 'Drain target');
    } catch (e) {
      A.toast(e.message, true);
      return Promise.reject(e);
    }
    return A.cmd(tank, 'bDrain', { drainTarget: target }).then(() => A.toast(`Drain to ${target} % sent`));
  });

  // The manual valve buttons toggle the commanded value, not the feedback: a stuck fault or an HH/LL
  // interlock can keep a valve closed while it is requested open, and the request must still be revocable.
  // The PLC clears both requests when the tank leaves Manual; null = not known yet (take the feedback).
  const manCmd = { bManualInlet: null, bManualOutlet: null };
  const toggleManual = (name) => {
    const value = !manCmd[name];
    return A.cmd(tank, name, { value }).then(() => (manCmd[name] = value, A.ui.emit('status')));
  };
  A.onClick($('manIn'), () => toggleManual('bManualInlet'));
  A.onClick($('manOut'), () => toggleManual('bManualOutlet'));

  function collectCfg() {
    const base = A.state.cfg[tank - 1];
    if (!base) throw new Error('no config yet');
    const cfg = { ...base };
    for (const k of NUM_FIELDS) {
      const v = U.parseNum(field[k], LABELS[k]);
      cfg[k] = k === 'tFlowTimeout' ? Math.round(v * 1000) : v;
    }
    for (const k of BOOL_FIELDS) cfg[k] = field[k].checked;
    return cfg;
  }

  const allInputs = () => [...NUM_FIELDS, ...BOOL_FIELDS].map((k) => field[k]);
  const apply = () => {
    let cfg;
    try {
      cfg = collectCfg();
    } catch (e) {
      A.toast(e.message, true);
      return Promise.reject(e);
    }
    return A.setCfg(tank, cfg).then(() => {
      U.released(...allInputs());
      A.toast('Configuration sent');
    });
  };
  A.onClick($('apply'), apply);
  A.onClick($('revert'), () => {
    U.released(...allInputs());
  });
  [...NUM_FIELDS].forEach((k) => U.bindField(field[k], () => apply().catch(() => {})));
  BOOL_FIELDS.forEach((k) => field[k].addEventListener('input', () => (field[k].dataset.dirty = '1')));

  // ---------------------------------------------------------------- rendering
  function render() {
    const n = A.state.tankCount;
    const have = n > 0 && A.state.status.length === n;
    $('waiting').hidden = have;
    if (!have) {
      $('detail').hidden = true;
      return;
    }
    if (!Number.isInteger(tank) || tank < 1 || tank > n) {
      $('waiting').hidden = false;
      $('waiting').textContent = `No tank "${new URLSearchParams(location.search).get('id')}". Valid ids are 1 to ${n}.`;
      $('detail').hidden = true;
      return;
    }
    $('detail').hidden = false;
    const s = A.state.status[tank - 1];
    const cfg = A.state.cfg[tank - 1];

    $('levelText').textContent = `${Number(s.fLevel).toFixed(1)} %`;
    $('stateLabel').textContent = U.stateName(s);
    $('stateLabel').className = `state-label ${U.stateClass(s)}`;
    U.setPill($('inlet'), s.bInletOpen, 'Inlet open', 'Inlet closed');
    U.setPill($('outlet'), s.bOutletOpen, 'Outlet open', 'Outlet closed');
    U.setAlarmBadge($('alarmBadge'), s);
    $('invalid').hidden = s.bLevelValid;
    $('actSp').textContent = `${Number(s.fSetpoint).toFixed(1)} %`;
    $('actDrain').textContent = `${Number(s.fDrainTarget).toFixed(1)} %`;
    if (cfg) bar.update(s.fLevel, s.bLevelValid, s.fSetpoint, cfg.fHighHighLimit, cfg.fLowLowLimit);

    // alarms and reject reason
    const list = $('alarmList');
    const items = s.alarms.length ? s.alarms : [];
    const html = items.length ? items.map((a) => `<li class="alarm-item">${a}</li>`).join('') : '<li class="none">No active alarm</li>';
    if (list.innerHTML !== html) list.innerHTML = html;
    $('reject').textContent = s.sLastRejectReason || 'none';
    $('reject').classList.toggle('has-reason', !!s.sLastRejectReason);

    // form fields follow the PLC unless the user is editing them
    if (cfg) {
      for (const k of NUM_FIELDS) U.syncField(field[k], k === 'tFlowTimeout' ? cfg[k] / 1000 : cfg[k]);
      for (const k of BOOL_FIELDS) {
        if (field[k].dataset.dirty !== '1' && field[k].checked !== !!cfg[k]) field[k].checked = !!cfg[k];
      }
    }

    // controls
    for (const id of ['bAuto', 'bManual', 'bStop', 'bResume', 'bReset', 'drainTarget', 'bDrain']) A.enable($(id), true);
    const manual = s.eState === A.ST.Manual;
    if (!manual) {
      manCmd.bManualInlet = false;
      manCmd.bManualOutlet = false;
    } else {
      if (manCmd.bManualInlet === null) manCmd.bManualInlet = s.bInletOpen;
      if (manCmd.bManualOutlet === null) manCmd.bManualOutlet = s.bOutletOpen;
    }
    $('manIn').textContent = manCmd.bManualInlet ? 'Close inlet' : 'Open inlet';
    $('manOut').textContent = manCmd.bManualOutlet ? 'Close outlet' : 'Open outlet';
    A.enable($('manIn'), manual);
    A.enable($('manOut'), manual);
    allInputs().forEach((i) => A.enable(i, true));
    A.enable($('apply'), !!cfg);
    A.enable($('revert'), true);
  }

  A.onChange(render);
})();
