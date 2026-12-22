// The one ADS connection: reads GVL_Hmi.stStatus every 100 ms and writes the allowed commands.
// Any failure throws the whole client away and builds a new one after a pause, because an old
// client keeps its symbol table and would not see a changed layout after a PLC download.
import ads from 'ads-client';

export const STATUS_PATH = 'GVL_Hmi.stStatus';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (promise, ms, what) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

export function createAdsSource({
  amsNetId = '169.254.2.174.1.1', port = 851, pollMs = 100, retryMs = 2000,
  log = () => {}, ClientClass = ads.Client,
} = {}) {
  let running = false;
  let client = null;      // set only while reads work
  let connected = false;
  let wake = null;        // ends a pause early at shutdown
  let lastError = '';
  let handlers = { onStatus() {}, onState() {} };

  const pause = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); wake = () => { clearTimeout(t); resolve(); }; });

  function setConnected(value) {
    if (connected === value) return;
    connected = value;
    log(value ? 'ADS: connected' : 'ADS: connection lost');
    handlers.onState(value);
  }

  async function loop() {
    while (running) {
      let c = null;
      try {
        c = new ClientClass({
          targetAmsNetId: amsNetId, targetAdsPort: port,
          objectifyEnumerations: false, convertDatesToJavascript: false,
          hideConsoleWarnings: true, autoReconnect: false, timeoutDelay: 1500,
        });
        c.on('client-error', () => {}); // surfaced through the failing call instead
        await withTimeout(c.connect(), 5000, 'connect');
        while (running) {
          const started = Date.now();
          const res = await withTimeout(c.readValue(STATUS_PATH), 3000, 'read'); // next read starts only after this one
          client = c;
          lastError = '';
          setConnected(true);
          handlers.onStatus(res.value);
          const rest = pollMs - (Date.now() - started);
          if (rest > 0) await pause(rest);
        }
      } catch (e) {
        if (running && e.message !== lastError) { lastError = e.message; log(`ADS: ${e.message}`); }
      } finally {
        client = null;
        setConnected(false);
        if (c) withTimeout(c.disconnect(), 2000, 'disconnect').catch(() => {}); // do not wait for a dead link
      }
      if (running) await pause(retryMs);
    }
  }

  return {
    start(h) {
      handlers = h;
      running = true;
      loop().catch((e) => log(`ADS loop ended: ${e.message}`)); // loop() catches everything itself; this is a last guard
    },
    stop() { running = false; if (wake) wake(); },
    isConnected: () => connected,
    // Only paths that commands.js produced reach this function.
    async write(path, value) {
      const c = client;
      if (!c) throw new Error('No PLC connection');
      await withTimeout(c.writeValue(path, value), 2500, 'write');
    },
  };
}
