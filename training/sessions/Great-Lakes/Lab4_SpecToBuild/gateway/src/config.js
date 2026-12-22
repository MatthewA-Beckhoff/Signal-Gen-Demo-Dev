// All gateway settings in one place (PLAN 6.1). Local only: no routes, no external network.

export const HOST = '127.0.0.1';
export const HTTP_PORT = 8080;
export const WS_PATH = '/ws';

export const STATUS_PERIOD_MS = 250;   // SPEC 9: status push
export const TREND_PERIOD_MS = 500;    // SPEC 9: trend sample
export const TREND_SECONDS = 600;      // 10 min
export const TREND_CAPACITY = (TREND_SECONDS * 1000) / TREND_PERIOD_MS;   // 1200 samples per tank

export const REQUEST_TIMEOUT_MS = 1000;   // wait for the PLC to count a request
export const REQUEST_POLL_MS = 50;
export const RECONNECT_MS = 2000;         // retry period while the PLC is unreachable
export const REOPEN_MIN_INTERVAL_MS = 10000;   // at most one connection reopen per 10 s for a size mismatch

export const ADS = Object.freeze({
  targetAmsNetId: 'localhost',   // local router over TCP loopback (default since TwinCAT 4024.5)
  targetAdsPort: 851,
});

// PLC symbols (PLAN D3, D12)
export const SYM = Object.freeze({
  tankCount: 'GVL_Tank.nTankCount',
  status: 'GVL_Tank.aStatus',
  opReq: (n) => `GVL_Tank.aOpReq[${n}]`,
  setReq: (n) => `GVL_Tank.aSetReq[${n}]`,
  ackMask: (n) => `GVL_Tank.aAckReq[${n}].nAlarmMask`,
  tankStatus: (n) => `GVL_Tank.aStatus[${n}]`,
  ackAll: 'GVL_Tank.bAckAll',
});

export const ADS_STATE_RUN = 5;   // ADS_STATE.Run
