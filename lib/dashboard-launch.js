'use strict';

/**
 * Make sure the one common dashboard is serving, and say where.
 *
 * The dashboard is only a viewer (it never starts loops). When none is
 * serving, this starts a detached `aflt dashboard` (no --space: one dashboard
 * shows every space via ?space=) on the port that command picks itself, and
 * waits a few seconds for its serve record in the fleet root. Used by the
 * start flow after a loop starts and by `d` in the live view. It never loads
 * lib/dashboard.js.
 */

const fs = require('fs');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');

const AF_JS = path.join(__dirname, '..', 'bin', 'af.js');
const WAIT_MS = 6000;
const POLL_MS = 150;
const START_COMMAND = 'aflt dashboard';

function dashboardUrl(info, space) {
  const host = info.host && info.host !== '0.0.0.0' ? info.host : '127.0.0.1';
  const base = `http://${host}:${info.port}/`;
  return space ? `${base}?space=${encodeURIComponent(space)}` : base;
}

/** The plain line people see: `Dashboard: <url>`, or how to start it by hand. */
function dashboardLine(result) {
  if (result && result.ok && result.url) return `Dashboard: ${result.url}`;
  return `Dashboard: not running. Start it with: ${START_COMMAND}`;
}

function failure(error, extra = {}) {
  const r = { ok: false, started: false, url: null, command: START_COMMAND, error: error || 'the dashboard did not start', ...extra };
  r.line = dashboardLine(r);
  return r;
}

function success(info, space, started, extra = {}) {
  const r = { ok: true, started, url: dashboardUrl(info, space), baseUrl: dashboardUrl(info, null), port: info.port, ...extra };
  r.line = dashboardLine(r);
  return r;
}

/**
 * @param {{ space?: string|null, env?: object, fleetRoot?: string, afJs?: string,
 *   spawn?: Function, readServed?: () => object|null, waitMs?: number, pollMs?: number,
 *   sleep?: (ms: number) => Promise<void>, now?: () => number, onStarting?: Function }} [opts]
 *   `readServed` returns the live serve record ({ port, host, pid }) or null.
 * @returns {Promise<{ ok: boolean, started: boolean, url: string|null, line: string,
 *   port?: number, pid?: number, logPath?: string, command?: string, error?: string }>}
 */
async function ensureDashboard(opts = {}) {
  const util = require('./util');
  const space = opts.space || null;
  if (process.env.AGENTFLEET_TEST_HERMETIC === '1' && !opts.readServed && !opts.fleetRoot) {
    return failure('the real dashboard is never looked up in hermetic tests (inject opts.readServed)');
  }
  const fleetRoot = path.resolve(opts.fleetRoot || util.defaultFleetDir());
  const readServed = opts.readServed || (() => require('./space').servedInfoFromHome(fleetRoot));
  const read = () => {
    try {
      const info = readServed();
      return info && info.port ? info : null;
    } catch (_) {
      return null;
    }
  };

  const live = read();
  if (live) return success(live, space, false);

  let spawnFn = opts.spawn;
  if (typeof spawnFn !== 'function') {
    if (process.env.AGENTFLEET_TEST_HERMETIC === '1') {
      return failure('dashboard spawn is disabled in hermetic tests (inject opts.spawn)');
    }
    spawnFn = nodeSpawn;
  }

  if (typeof opts.onStarting === 'function') opts.onStarting();
  const logPath = path.join(fleetRoot, 'logs', 'dashboard.log');
  let fd = 'ignore';
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fd = fs.openSync(logPath, 'a');
    fs.writeSync(fd, `\n[${new Date().toISOString()}] aflt dashboard (started in the background)\n`);
  } catch (_) {
    fd = 'ignore';
  }
  const closeFd = () => {
    if (typeof fd === 'number') {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
  };

  const env = { ...(opts.env || process.env) };
  delete env.AFLT_LIVE_FLASH;
  // The fleet root as cwd: a project folder would preselect its space (and its port).
  const cwd = fs.existsSync(fleetRoot) ? fleetRoot : util.homeDir();
  let child;
  try {
    child = spawnFn(process.execPath, [opts.afJs || AF_JS, 'dashboard'], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', fd, fd],
    });
  } catch (err) {
    closeFd();
    return failure(err && err.message ? err.message : String(err), { logPath });
  }
  closeFd();
  if (!child) return failure('the dashboard process did not start', { logPath });

  let ended = null;
  if (typeof child.on === 'function') {
    child.on('error', (err) => {
      ended = (err && err.message) || 'the dashboard process did not start';
    });
    child.on('exit', (code) => {
      ended = ended || `the dashboard stopped (exit ${code}); see ${logPath}`;
    });
  }
  if (typeof child.unref === 'function') child.unref();

  const now = opts.now || Date.now;
  const sleep = opts.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + (opts.waitMs != null ? opts.waitMs : WAIT_MS);
  for (;;) {
    const info = read();
    if (info) return success(info, space, info.pid == null || info.pid === child.pid, { pid: child.pid, logPath });
    if (ended) return failure(ended, { logPath });
    if (now() >= deadline) return failure(`the dashboard was not ready in time; see ${logPath}`, { logPath });
    await sleep(opts.pollMs != null ? opts.pollMs : POLL_MS);
  }
}

module.exports = {
  AF_JS,
  START_COMMAND,
  ensureDashboard,
  dashboardLine,
  dashboardUrl,
};
