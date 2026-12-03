'use strict';

/**
 * Run a loop that lives in another fleet home (named space) than the
 * dashboard process. The registry and engine launches resolve the fleet home
 * from process.env, so a cross-space loop cannot run in-process; it runs as a
 * child `aflt loop resume <name>` with that space's environment instead.
 *
 * The child is detached so the loop keeps going if the dashboard restarts.
 * The loop's runner lock still prevents two runners for one loop.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const AF_JS = path.join(__dirname, '..', 'bin', 'af.js');

const SESSION_ENV_KEYS = [
  'AGENTFLEET_REGISTRY',
  'AGENTFLEET_ID',
  'AGENTFLEET_SESSION',
  'AGENTFLEET_MASTER',
  'AGENTFLEET_PARENT',
  'AGENTFLEET_RESULT',
  'AGENTFLEET_PLAN',
  'AGENTFLEET_ROLE',
  'AFLT_MEMORY_REPO',
  'AFLT_PROJECT',
  'AFLT_LOOP',
  'AFLT_LOOP_PHASE',
  'AFLT_LOOP_ROOT',
];

function spaceChildEnv(home, spaceName, baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const k of SESSION_ENV_KEYS) delete env[k];
  env.AGENTFLEET_HOME = path.resolve(String(home));
  if (spaceName) env.AFLT_SPACE = String(spaceName);
  else delete env.AFLT_SPACE;
  return env;
}

function spaceLoopLogPath(home, name) {
  return path.join(path.resolve(String(home)), 'logs', `loop-${name}.log`);
}

/**
 * @returns {Promise<{ ok: boolean, code: number|null, signal?: string|null, pid?: number, logPath: string, error?: string }>}
 */
function spawnLoopResume(name, opts = {}) {
  const home = path.resolve(String(opts.home));
  const env = opts.env || spaceChildEnv(home, opts.space);
  const logPath = spaceLoopLogPath(home, name);
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : spawn;
  return new Promise((resolve) => {
    let fd = 'ignore';
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fd = fs.openSync(logPath, 'a');
      fs.writeSync(fd, `\n[${new Date().toISOString()}] dashboard: aflt loop resume ${name}\n`);
    } catch (_) {
      fd = 'ignore';
    }
    let child;
    try {
      child = spawnFn(process.execPath, [opts.afJs || AF_JS, 'loop', 'resume', String(name)], {
        cwd: home,
        env,
        detached: true,
        stdio: ['ignore', fd, fd],
      });
    } catch (err) {
      if (typeof fd === 'number') fs.closeSync(fd);
      resolve({ ok: false, code: null, logPath, error: err && err.message ? err.message : String(err) });
      return;
    }
    if (typeof fd === 'number') {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* ignore */
      }
    }
    child.on('error', (err) =>
      resolve({ ok: false, code: null, pid: child.pid, logPath, error: err && err.message ? err.message : String(err) })
    );
    child.on('exit', (code, signal) => resolve({ ok: code === 0 || code === 3, waiting: code === 3, code, signal, pid: child.pid, logPath }));
    if (typeof child.unref === 'function') child.unref();
  });
}

module.exports = {
  AF_JS,
  spaceChildEnv,
  spaceLoopLogPath,
  spawnLoopResume,
};
