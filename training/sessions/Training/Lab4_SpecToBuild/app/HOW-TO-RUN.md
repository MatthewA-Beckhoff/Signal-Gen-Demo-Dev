# How to run the elevator service and page

## Prerequisites
- TwinCAT runtime in **RUN** with the `ElevatorPlc` project activated (ADS port 851 on the local target).
- Node.js 22 or later. Dependencies are installed in `app/node_modules`; if that folder is missing, run `npm install` in `app/` once.

## Start the server
From the `app` folder, in PowerShell:

```powershell
cd "<lab folder>\app"
npm start            # same as: node server.js
```

Expected output:

```
listening on http://127.0.0.1:8080 (pid ...), PLC localhost:851
ADS connected
connection: online
```

Leave the window open while you use the page. Stop the server with **Ctrl+C**.

The server listens on `127.0.0.1` only, so the page can be opened from this machine and nowhere else.

### Options (environment variables)

| Variable | Default | Use |
|---|---|---|
| `PORT` | `8080` | HTTP / WebSocket port |
| `ADS_NET_ID` | `localhost` | AMS Net ID of the target |
| `ADS_PORT` | `851` | PLC ADS port |

Example on another port: `$env:PORT = '8090'; npm start`

## Open the page
- Main page: **http://127.0.0.1:8080/**
- Raw status page (connection and state as JSON): http://127.0.0.1:8080/status.html

The connection badge on the page shows online/offline. While the PLC is stopped or ADS is down, the controls are disabled. The server reconnects by itself when the PLC is back in RUN, so neither the server nor the page needs a restart.

Sound (lantern chime, floor 13 effects) is off by default. Turn it on with the sound toggle on the page.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `EADDRINUSE` on start | Port 8080 is in use, often by another server instance. Stop it, or start with a different `PORT`. |
| Page shows offline, log says `PLC not in RUN` | Start the PLC (activate / Run in TcXaeShell). The server reconnects automatically. |
| Log shows ADS connection errors | The local TwinCAT router isn't running. Don't change ADS routes; ask the presenter. |
| Old layout after Apply configuration | The page rebuilds on `nConfigRevision`; reload the page if it does not. |

## Tests (for reference)
Tests write to the PLC, so they need the presenter's approval.

- `npm test`: all PLC scenarios (about 15 min, leaves the system clean).
- `node tests/run.js T-11`: one scenario. `node tests/run.js --list` lists them all.
- `node tests/run.js T-13 --with-restart`: reconnect test; stops and starts the PLC.
- `node tests/tools/page-smoke.js`: headless page test, needs no PLC.

The WebSocket protocol is documented in `docs/ADS-API.md` (section "WebSocket service").
