'use strict';

/**
 * Start or verify a detached `aflt dashboard --serve` for a named space so the
 * in-process loop scheduler can pick up `aflt loop start`. Records pid via the
 * dashboard's own dashboard-serve.json; logs under <space>/logs/dashboard.log.
 *
 * Never uses a game/dev-server port band (8800–8820) unless that port is the
 * space's already-configured dashboard port and something is already serving.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const spaceLib = require('./space');
const {
  validateSpaceName,
  spaceHomeDir,
  spacesRootDir,
  homeDir,
  envNonEmpty,
} = require('./util');

const GAME_PORT_LO = 8800;
const GAME_PORT_HI = 8820;

function packageRoot() {
  return path.resolve(__dirname, '..');
}

function afJsPath(root = packageRoot()) {
  return path.join(root, 'bin', 'af.js');
}

function isGamePortBand(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= GAME_PORT_LO && n <= GAME_PORT_HI;
}

function dashboardUrl(port, spaceName, host = '127.0.0.1') {
  const h = host && host !== '0.0.0.0' ? host : '127.0.0.1';
  const base = `http://${h}:${port}/`;
  if (!spaceName) return base;
  return `${base}?space=${encodeURIComponent(spaceName)}`;
}

function sleepMs(ms) {
  const { spawnSync } = require('child_process');
  spawnSync(process.execPath, ['-e', `setTimeout(()=>{},${Math.max(0, ms)})`], {
    timeout: Math.max(50, ms + 200),
  });
}

/**
 * Resolve a dashboard port for this space that is not the game port band
 * unless the space already has a live serve there.
 */
function resolveServePort(home, opts = {}) {
  const configured = spaceLib.resolveDashboardPort({ home, port: opts.port });
  if (configured && !isGamePortBand(configured)) return configured;
  if (configured && isGamePortBand(configured) && opts.allowConfiguredGamePort) {
    return configured;
  }
  // Prefer a free non-game port (allocateDashboardPort skips 8787/8792).
  return spaceLib.allocateDashboardPort({
    defaultHome: opts.defaultHome,
    spacesRoot: opts.spacesRoot,
    probe: opts.probe,
    isPortBusy: opts.isPortBusy,
  });
}

/**
 * Ensure a dashboard (and therefore the loop scheduler) is running for space.
 *
 * @returns {{
 *   ok: boolean,
 *   alreadyRunning?: boolean,
 *   started?: boolean,
 *   port: number,
 *   pid: number|null,
 *   url: string,
 *   logFile?: string|null,
 *   space: string,
 *   home: string,
 *   error?: string
 * }}
 */
function ensureSpaceDashboardServe(opts = {}) {
  let spaceName;
  try {
    spaceName = validateSpaceName(opts.space || opts.spaceName);
  } catch (err) {
    return {
      ok: false,
      port: 0,
      pid: null,
      url: '',
      space: String(opts.space || ''),
      home: '',
      error: err.message || String(err),
    };
  }
  const env = opts.env || process.env;
  const spacesRoot =
    opts.spacesRoot ||
    (envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || homeDir()
      ? path.join(envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || homeDir(), '.agentfleet', 'spaces')
      : spacesRootDir());
  const home = opts.home || spaceHomeDir(spaceName, { spacesRoot });
  const live = spaceLib.servedInfoFromHome(home, opts);
  if (live && live.port) {
    return {
      ok: true,
      alreadyRunning: true,
      port: live.port,
      pid: live.pid,
      url: dashboardUrl(live.port, spaceName, live.host || '127.0.0.1'),
      logFile: path.join(home, 'logs', 'dashboard.log'),
      space: spaceName,
      home,
    };
  }

  const port = resolveServePort(home, opts);
  const logDir = path.join(home, 'logs');
  try {
    fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  } catch (_) {
    /* ignore */
  }
  const logFile = path.join(logDir, 'dashboard.log');
  const afJs = opts.afJs || afJsPath(opts.packageRoot);
  const host = opts.host || '127.0.0.1';
  const argv = [
    afJs,
    '--space',
    spaceName,
    'dashboard',
    '--serve',
    '--port',
    String(port),
    '--host',
    host,
  ];

  if (opts.dryRun) {
    return {
      ok: true,
      started: false,
      dryRun: true,
      port,
      pid: null,
      url: dashboardUrl(port, spaceName, host),
      logFile,
      space: spaceName,
      home,
      argv: [process.execPath, ...argv],
    };
  }

  let outFd;
  let errFd;
  try {
    outFd = fs.openSync(logFile, 'a');
    errFd = fs.openSync(logFile, 'a');
  } catch (err) {
    return {
      ok: false,
      port,
      pid: null,
      url: dashboardUrl(port, spaceName, host),
      logFile,
      space: spaceName,
      home,
      error: `cannot open dashboard log: ${err.message || err}`,
    };
  }

  const childEnv = {
    ...env,
    AFLT_SPACE: spaceName,
  };
  // Prefer named-space home; clear an explicit AGENTFLEET_HOME so --space wins.
  if (!opts.keepAgentfleetHome) delete childEnv.AGENTFLEET_HOME;

  let child;
  try {
    child = (opts.spawn || spawn)(process.execPath, argv, {
      detached: true,
      stdio: ['ignore', outFd, errFd],
      env: childEnv,
      cwd: opts.cwd || process.cwd(),
    });
  } catch (err) {
    try {
      fs.closeSync(outFd);
    } catch (_) {
      /* ignore */
    }
    try {
      fs.closeSync(errFd);
    } catch (_) {
      /* ignore */
    }
    return {
      ok: false,
      port,
      pid: null,
      url: dashboardUrl(port, spaceName, host),
      logFile,
      space: spaceName,
      home,
      error: err.message || String(err),
    };
  }
  try {
    fs.closeSync(outFd);
  } catch (_) {
    /* ignore */
  }
  try {
    fs.closeSync(errFd);
  } catch (_) {
    /* ignore */
  }
  if (typeof child.unref === 'function') child.unref();

  const waitMs = opts.waitMs != null ? Number(opts.waitMs) : 1500;
  const deadline = Date.now() + (Number.isFinite(waitMs) ? waitMs : 1500);
  let recorded = null;
  while (Date.now() < deadline) {
    recorded = spaceLib.servedInfoFromHome(home, opts);
    if (recorded && recorded.port) break;
    sleepMs(100);
  }
  const finalPort = (recorded && recorded.port) || port;
  const finalPid = (recorded && recorded.pid) || child.pid || null;
  return {
    ok: true,
    started: true,
    port: finalPort,
    pid: finalPid,
    url: dashboardUrl(finalPort, spaceName, host),
    logFile,
    space: spaceName,
    home,
  };
}

module.exports = {
  ensureSpaceDashboardServe,
  resolveServePort,
  dashboardUrl,
  isGamePortBand,
  GAME_PORT_LO,
  GAME_PORT_HI,
  afJsPath,
};
