'use strict';

/**
 * Start or verify a detached `aflt dashboard --serve` so the in-process loop
 * scheduler can pick up `aflt loop start`. Prefers any already-running dashboard
 * (fleet-root or per-space) and returns its URL with `?space=NAME`. Starts a
 * single no-space dashboard only when none is live. Does not break already-
 * running per-space dashboards (reuses them when found).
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
  defaultFleetDir,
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
 * Find any live dashboard-serve.json under the fleet root or named spaces.
 * Prefers the requested space's own serve record when live.
 *
 * @returns {{ port: number, pid: number|null, host: string|null, space: string|null, home: string }|null}
 */
function findLiveDashboard(opts = {}) {
  const env = opts.env || process.env;
  const spacesRoot =
    opts.spacesRoot ||
    (envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || homeDir()
      ? path.join(
          envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || homeDir(),
          '.agentfleet',
          'spaces'
        )
      : spacesRootDir());
  const fleetRoot = opts.fleetRoot || path.dirname(spacesRoot) || defaultFleetDir();
  const preferSpace = opts.space || opts.spaceName || null;

  if (preferSpace) {
    try {
      const home = opts.home || spaceHomeDir(preferSpace, { spacesRoot });
      const live = spaceLib.servedInfoFromHome(home, opts);
      if (live && live.port) {
        return {
          port: live.port,
          pid: live.pid,
          host: live.host,
          space: preferSpace,
          home,
        };
      }
    } catch (_) {
      /* ignore */
    }
  }

  // Fleet-root multi-space dashboard.
  const rootLive = spaceLib.servedInfoFromHome(fleetRoot, opts);
  if (rootLive && rootLive.port) {
    return {
      port: rootLive.port,
      pid: rootLive.pid,
      host: rootLive.host,
      space: null,
      home: fleetRoot,
    };
  }

  // Any other named-space dashboard (legacy per-space serves).
  let dirs = [];
  try {
    dirs = spaceLib.listNamedSpaceDirs({ spacesRoot });
  } catch (_) {
    dirs = [];
  }
  for (const row of dirs) {
    if (!row || !row.path) continue;
    if (preferSpace && row.name === preferSpace) continue;
    const live = spaceLib.servedInfoFromHome(row.path, opts);
    if (live && live.port) {
      return {
        port: live.port,
        pid: live.pid,
        host: live.host,
        space: row.name,
        home: row.path,
      };
    }
  }
  return null;
}

/**
 * Ensure a dashboard (and therefore the loop scheduler) is running.
 * Reuses any live dashboard with ?space=NAME; starts one no-space serve only
 * when nothing is listening.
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
  const fleetRoot = opts.fleetRoot || path.dirname(spacesRoot);

  const live = findLiveDashboard({
    ...opts,
    space: spaceName,
    home,
    spacesRoot,
    fleetRoot,
    env,
  });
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
      reusedFrom: live.space || '(fleet-root)',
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
  // Start a no-space dashboard so one process can schedule every space.
  // Pass the project space as a soft preselect via AFLT_SPACE only (serve
  // unbinds it); URL always includes ?space=.
  const argv = [
    afJs,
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
  // Prefer fleet-root home for a multi-space serve; clear an explicit
  // AGENTFLEET_HOME so the dashboard unbinds to defaultFleetDir.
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
    recorded = findLiveDashboard({
      ...opts,
      space: spaceName,
      home,
      spacesRoot,
      fleetRoot,
      env,
    });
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
  findLiveDashboard,
  resolveServePort,
  dashboardUrl,
  isGamePortBand,
  GAME_PORT_LO,
  GAME_PORT_HI,
  afJsPath,
};
