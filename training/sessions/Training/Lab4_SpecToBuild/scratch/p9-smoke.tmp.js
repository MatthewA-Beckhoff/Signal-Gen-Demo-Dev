const { spawn } = require('child_process'); const path = require('path');
const WebSocket = require(path.resolve('node_modules/ws'));
const PORT = 18093; const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await sleep(1500); const rows = [];
  for (const p of ['/', '/index.html', '/app.js', '/page-logic.js', '/style.css']) {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`); const b = await r.text(); rows.push([`GET ${p}`, `${r.status} ${b.length} B ${r.headers.get('content-type')}`]);
  }
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/`); const got = {}; const t0 = Date.now();
  ws.on('message', (m) => { const x = JSON.parse(m); got[x.type] = got[x.type] || x; got.n = (got.n || 0) + (x.type === 'state' ? 1 : 0); });
  await sleep(2500);
  rows.push(['ws connection', JSON.stringify(got.connection)]);
  rows.push(['ws state msgs in 2.5 s', got.n]);
  rows.push(['state floors/cars', got.state && `${got.state.state.nFloorsActive ?? got.state.state.stConfig?.nFloorsActive} / ${got.state.state.aCar?.length}`]);
  rows.push(['params received', !!got.params]);
  for (const r of rows) console.log(r.join(' | ')); ws.close(); srv.kill(); process.exit(0);
})();
