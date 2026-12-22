# Tank management UI

A local Node.js bridge (`ads-client` + `ws`) and a plain HTML/CSS/JS front end for the four-tank PLC application. The browser never talks ADS; only the bridge does. No logins (by request), so the bridge listens on `127.0.0.1` only.

## Install and run

Needs Node.js LTS (tested with v22) and the TwinCAT runtime on the same machine (AMS router loopback is on by default since TwinCAT 3.1.4024.5).

```powershell
cd ui
npm install
npm start          # node bridge/server.js
```

Open `http://localhost:3100/` (overview) or `http://localhost:3100/tank.html?id=1` (detail). Stop the bridge with Ctrl+C.

The default is 3100 because the TwinCAT HMI server (TcHmiSrv) uses 3000 on the lab machine. To use another port:

```powershell
$env:HTTP_PORT = '3200'; npm start
```

## Configuration

`ui/config.json`, each value overridable by an environment variable (the variable wins):

| config.json key | Environment variable | Default |
|---|---|---|
| `amsNetId` | `AMS_NET_ID` | `127.0.0.1.1.1` |
| `adsPort` | `ADS_PORT` | `851` |
| `httpPort` | `HTTP_PORT` | `3100` |
| `bindAddress` | `BIND_ADDRESS` | `127.0.0.1` |

The `Host` header must name localhost/127.0.0.1/[::1] and a browser `Origin` must match the `Host`, so another web page in the same browser cannot drive the PLC through the open socket.

## PLC symbols used

`GVL_Param.nTankCount` (array size, read once per connection), and in `GVL_Hmi`: `astStatus`, `astCfg` (subscribed on change, 50 ms cycle, whole arrays), `astCmd[i].<member>` (single members written), `astCfg[i]` (whole struct written), `bStopAll`, `bResetAll`.

## Connection handling

The bridge runs a loop with a fresh `ads-client` per attempt: connect, read `nTankCount`, read and subscribe `astStatus` and `astCfg`, then publish `conn: connected` and a `snapshot`. The session ends, and the loop starts over after about 1 s, on:

- `connectionLost` / `disconnect` (TCP loss, TwinCAT system stop or restart, router state change)
- `plcRuntimeStateChange` to anything but Run (PLC stopped, reset)
- `plcSymbolVersionChange` (new download or activation)
- a failing 2 s watchdog read

While no session is up, clients get `conn: plcOffline` and every write is refused with an error. Browsers reconnect to the bridge themselves (0.5 s backoff up to 5 s) and show **Bridge offline** while the bridge is down.

## WebSocket protocol

JSON text frames on `ws://127.0.0.1:<port>/`. Enum values are plain numbers. `TIME` values (`tFlowTimeout`) are integer milliseconds.

### Bridge to browser

| Message | Meaning |
|---|---|
| `{type:'conn', state:'connected'\|'plcOffline', detail}` | Link state. Sent on connect and on every change. |
| `{type:'snapshot', tankCount, stateNames, alarmNames, status:[...], cfg:[...]}` | Full state. Sent right after `conn` when connected, and again after every reconnect to the PLC. Index 0 is tank 1. |
| `{type:'status', status:[...]}` | All tanks' status, sent when any value changed. |
| `{type:'config', cfg:[...]}` | All tanks' config, sent when any value changed. |
| `{type:'ack', ok:true, id?}` | The request passed the checks and the ADS write(s) succeeded. This does not mean the PLC accepted the command. |
| `{type:'error', error, id?}` | Malformed request, PLC offline, or ADS write failed. Nothing was written for a malformed request. `id` is the client's id when it sent one and the request was a JSON object. |

Status entry: `eState` (0 Stopped, 1 Holding, 2 Filling, 3 Draining, 4 Drained, 5 Manual, 6 Alarm), `stateName`, `fLevel`, `bLevelValid`, `bInletOpen`, `bOutletOpen`, `fSetpoint`, `fDrainTarget`, `bAlarmActive`, `abAlarm` (5 booleans, index = `E_TankAlarm`), `alarms` (names of the active alarms, `None` excluded), `sLastRejectReason`.

Config entry: `fSetpoint`, `fDeadband`, `fHighHighLimit`, `fLowLowLimit`, `tFlowTimeout` (ms), `fTimeoutMinChange`, `fInflowRate`, `fOutflowRate`, `fConsumerDraw`, `bFaultInletStuck`, `bFaultOutletStuck`, `bFaultSensorFrozen`.

### Browser to bridge

Every request may carry an `id` (any JSON value); it is echoed in the `ack`/`error`.

| Message | Written to the PLC |
|---|---|
| `{type:'cmd', tank, name}` with `name` one of `bAuto bManual bStop bResume bReset` | `GVL_Hmi.astCmd[tank].<name> := TRUE` (`value`, if present, must be `true`) |
| `{type:'cmd', tank, name:'bDrain', drainTarget}` (number 0..100) | `fDrainTarget` first, then `bDrain := TRUE` |
| `{type:'cmd', tank, name:'bManualInlet'\|'bManualOutlet', value}` (boolean, required) | the held level `astCmd[tank].<name> := value` |
| `{type:'cfg', tank, cfg:{...all 12 config fields...}}` | the whole `GVL_Hmi.astCfg[tank]` struct |
| `{type:'global', name:'StopAll'\|'ResetAll'}` | `GVL_Hmi.bStopAll` / `bResetAll := TRUE` |

`tank` is an integer 1..`tankCount`. The bridge rejects (error, no write): invalid JSON, non-objects, binary frames, unknown types, names or config fields, missing config fields, non-boolean/non-number values, non-finite numbers, percent fields (setpoint, deadband, HH, LL, timeout min. change) outside 0..100, negative rates, `tFlowTimeout` that is not an integer ms in 1..4294967295. The cross-field rules (`LowLow < Setpoint - Deadband`, `Setpoint < HighHigh <= 100`, drain target against LL and level) are the PLC's job: it reverts an invalid config and sets `sLastRejectReason`, and the page shows both.

Writes are serialised in arrival order.

## Smoke test

`test/ws-smoke.js` is a scripted WebSocket client for the PLAN phase 4 checks.

```
node test/ws-smoke.js <check> [<check> ...] [--url ws://127.0.0.1:3100] [--tries 20] [--limit 500] [--tank 1] [--duration 120]
npm run smoke -- latency --tries 20
```

| Check | What it does | Writes to the PLC |
|---|---|---|
| `latency` | `--tries` times alternates `bAuto` / `bStop` on the test tank and times send to the pushed state change. Reports median, min, max; PASS when every sample is within `--limit` ms. Ends with the tank Stopped. | yes |
| `messages` | Every message type on the test tank (commands, manual valves, drain and resume, valid and PLC-rejected config, StopAll/ResetAll). Asserts that all other tanks' status and config never change. Restores the tank's state and config at the end. | yes |
| `malformed` | 53 malformed requests; each must get an `error` and never an `ack`; afterwards no tank's state or config may have changed. | no |
| `watch` | Logs `conn` transitions, bridge loss and reconnect with timestamps and prints the recovery time (offline to connected to first status update). Stop and start the PLC while it runs. `--duration 0` runs until Ctrl+C. | no |
| `all` | `latency` + `messages` + `malformed` | yes |

Exit code 0 when everything passed, 1 on any failure, 2 on a usage error. The independence assertion is skipped with a warning when the other tanks are not all `Stopped` at the start. `messages` and `latency` assume the test tank may be driven freely.

## Files

```
ui/
  package.json  config.json  README.md
  bridge/server.js        HTTP + WebSocket + ADS bridge
  public/index.html       overview page
  public/tank.html        detail page
  public/app.js           shared client (WebSocket, state, helpers, connection indicator)
  public/overview.js      overview cards
  public/tank.js          detail page
  public/style.css
  test/ws-smoke.js        scripted checks
```
