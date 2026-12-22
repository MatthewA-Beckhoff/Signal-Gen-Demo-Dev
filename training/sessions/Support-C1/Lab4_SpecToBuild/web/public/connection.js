// WebSocket to the bridge, with automatic reconnect and the "is the data live?" decision.
// Live means: the socket is open, the bridge has the PLC, and status.nCycle changed within the
// last second. A lost bridge, lost ADS link and a stopped PLC all end up as "not live".

const LIVE_TIMEOUT_MS = 1000;
const CHECK_MS = 200;
const ACK_TIMEOUT_MS = 3000;
const RETRY_MIN_MS = 300;
const RETRY_MAX_MS = 2000;

export function createConnection() {
  const url = `ws://${location.host}/ws`;
  const statusListeners = [];
  const liveListeners = [];
  const pending = new Map();
  let ws = null;
  let open = false;
  let plcUp = null;           // null = not told yet
  let status = null;
  let lastCycle = null;
  let lastChange = 0;
  let live = false;
  let reason = 'Waiting for the bridge';
  let retry = RETRY_MIN_MS;
  let nextId = 1;

  function evaluate() {
    const fresh = status !== null && performance.now() - lastChange < LIVE_TIMEOUT_MS;
    let r = '';
    if (!open) r = 'The page cannot reach the bridge program (Node.js). Trying again.';
    else if (plcUp === false) r = 'The bridge has lost its connection to the PLC. Trying again.';
    else if (!fresh) r = 'The PLC is not sending new data. It may be stopped.';
    const now = open && plcUp !== false && fresh;
    if (now !== live || r !== reason) {
      live = now; reason = r;
      for (const fn of liveListeners) fn(live, reason);
    }
  }

  function connect() {
    ws = new WebSocket(url);
    ws.addEventListener('open', () => { open = true; retry = RETRY_MIN_MS; evaluate(); });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'status' && msg.status) {
        status = msg.status;
        if (status.nCycle !== lastCycle) {
          lastCycle = status.nCycle;
          lastChange = performance.now();
          evaluate();
          for (const fn of statusListeners) fn(status);
        }
      } else if (msg.type === 'plc') {
        plcUp = !!msg.connected;
        if (!plcUp) { status = null; lastCycle = null; lastChange = 0; }
        evaluate();
      } else if (msg.type === 'ack') {
        const p = pending.get(msg.id);
        if (p) { pending.delete(msg.id); clearTimeout(p.timer); p.resolve({ ok: !!msg.ok, error: msg.error }); }
      }
    });
    ws.addEventListener('close', () => {
      open = false; plcUp = null; status = null; lastCycle = null; lastChange = 0;
      for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ ok: false, error: 'The connection to the bridge was lost' }); pending.delete(id); }
      evaluate();
      setTimeout(connect, retry);
      retry = Math.min(RETRY_MAX_MS, retry * 2);
    });
    ws.addEventListener('error', () => {}); // 'close' follows and handles it
  }

  connect();
  setInterval(evaluate, CHECK_MS);

  return {
    /** Called with each status that has a new nCycle. */
    onStatus: (fn) => statusListeners.push(fn),
    /** Called as fn(live, reason) when either changes. */
    onLive: (fn) => liveListeners.push(fn),
    isLive: () => live,
    isOpen: () => open,
    /** Sends a command; resolves with { ok, error? }. Never rejects. */
    send(cmd, args = {}) {
      if (!open || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'Not connected' });
      const id = nextId++;
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve({ ok: false, error: 'No answer from the bridge' }); }, ACK_TIMEOUT_MS);
        pending.set(id, { resolve, timer });
        ws.send(JSON.stringify({ id, cmd, ...args }));
      });
    },
  };
}
