'use strict';

/**
 * aflt starts its own loop runners.
 *
 * A loop runner is a detached `aflt loop resume <name>` process. Every action
 * that should keep a loop moving (start, approve, retry, raise a limit, resume
 * --detach, "start it now") calls `ensureLoopRunner`: if a runner already holds
 * the loop it does nothing, otherwise it launches one that logs to
 * `<home>/logs/loop-<name>.log`.
 *
 * The runner never learns that a dashboard exists, and nothing here calls one.
 * The loop's own runner lock still prevents two runners for one loop; the small
 * `runner-spawn.json` marker below only closes the gap between "spawned" and
 * "took the lock" so two quick calls start one runner.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');

const AF_JS = path.join(__dirname, '..', 'bin', 'af.js');

/** How long a just-spawned runner may take to acquire the loop lock. */
const SPAWN_GRACE_MS = 120 * 1000;
const SPAWN_MARKER = 'runner-spawn.json';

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
  'AFLT_LOOP_AGENT',
  'AFLT_LOOP_PHASE',
  'AFLT_LOOP_ROOT',
];

function loopLib() {
  return require('./loop');
}

function homeInternal() {
  return require('./home-internal');
}

/** Environment for a runner of a loop that lives in `home` (named space or not). */
function spaceChildEnv(home, baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const k of SESSION_ENV_KEYS) delete env[k];
  return homeInternal().markInternalHome(env, home);
}

/** Space a runner is bound to: the one asked for, else the named space `home` belongs to. */
function runnerSpaceName(home, space) {
  if (space) return String(space);
  return require('./space').namedSpaceFromHome(home) || null;
}

function spaceLoopLogPath(home, name) {
  return path.join(path.resolve(String(home)), 'logs', `loop-${name}.log`);
}

function markerPath(home, name) {
  return path.join(path.resolve(String(home)), 'loops', loopLib().safeLoopName(name), SPAWN_MARKER);
}

function isPidAlive(pid) {
  if (pid == null || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readMarker(home, name, now) {
  try {
    const raw = JSON.parse(fs.readFileSync(markerPath(home, name), 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    if (raw.host && raw.host !== os.hostname()) return null;
    const at = Date.parse(raw.startedAt || '');
    if (!Number.isFinite(at) || now - at > SPAWN_GRACE_MS) return null;
    if (!isPidAlive(raw.pid)) return null;
    return raw;
  } catch (_) {
    return null;
  }
}

function writeMarker(home, name, pid) {
  try {
    const p = markerPath(home, name);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      p,
      JSON.stringify({ pid, host: os.hostname(), startedAt: new Date().toISOString() }) + '\n',
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch (_) {
    /* best effort */
  }
}

/**
 * Launch a detached `aflt loop resume <name>` and return at once.
 * @returns {{ ok: boolean, pid?: number, logPath: string, child?: object, error?: string }}
 */
function launchRunner(name, opts = {}) {
  const home = path.resolve(String(opts.home));
  const logPath = spaceLoopLogPath(home, name);
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : nodeSpawn;
  const env = {
    ...(opts.env || spaceChildEnv(home)),
    // This process is the runner; `loop resume` must not start another one.
    AFLT_LOOP_RUNNER_CHILD: '1',
  };
  const sub = opts.subcommand === 'continue' ? 'continue' : 'resume';
  const space = runnerSpaceName(home, opts.space);
  const argv = [opts.afJs || AF_JS, ...(space ? ['--space', space] : []), 'loop', sub, String(name)];
  if (opts.force) argv.push('--force');

  let fd = 'ignore';
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fd = fs.openSync(logPath, 'a');
    fs.writeSync(fd, `\n[${new Date().toISOString()}] ${opts.source || 'aflt'}: aflt${space ? ` --space ${space}` : ''} loop ${sub} ${name}\n`);
  } catch (_) {
    fd = 'ignore';
  }
  const closeFd = () => {
    if (typeof fd !== 'number') return;
    try {
      fs.closeSync(fd);
    } catch (_) {
      /* ignore */
    }
  };

  let child;
  try {
    child = spawnFn(process.execPath, argv, {
      cwd: home,
      env,
      detached: true,
      stdio: ['ignore', fd, fd],
    });
  } catch (err) {
    closeFd();
    return { ok: false, logPath, error: err && err.message ? err.message : String(err) };
  }
  closeFd();
  let asyncError = null;
  if (child && typeof child.on === 'function') {
    // A failed launch (ENOENT) is reported as an event; never crash the caller.
    child.on('error', (err) => {
      asyncError = err;
    });
  }
  if (!child || !child.pid) {
    return {
      ok: false,
      logPath,
      child,
      error: (asyncError && asyncError.message) || 'the runner process did not start',
    };
  }
  if (typeof child.unref === 'function') child.unref();
  return { ok: true, pid: child.pid, logPath, child };
}

/**
 * Make sure a runner exists for a loop.
 *
 * @param {string} name loop name
 * @param {{ home?: string, space?: string|null, spawn?: Function, env?: object,
 *   afJs?: string, force?: boolean, source?: string, now?: number }} [opts]
 * @returns {{ ok: boolean, started: boolean, alreadyRunning?: boolean, starting?: boolean,
 *   skipped?: string, pid?: number, logPath?: string, error?: string }}
 */
function ensureLoopRunner(name, rawOpts = {}) {
  const opts = guardedSpawn(rawOpts);
  const lib = loopLib();
  const safe = lib.safeLoopName(name);
  const home = path.resolve(String(opts.home || require('./util').fleetDir()));
  const logPath = spaceLoopLogPath(home, safe);

  let state = null;
  try {
    state = lib.loadStateFromHome(home, safe);
  } catch (err) {
    return { ok: false, started: false, logPath, error: err.message };
  }
  if (!state) {
    return { ok: false, started: false, logPath, error: `no loop state for "${safe}"` };
  }

  const lock = lib.readLockInfoFromHome(home, safe);
  if (lock && lock.alive) {
    return { ok: true, started: false, alreadyRunning: true, pid: lock.pid, logPath };
  }
  const marker = readMarker(home, safe, opts.now != null ? opts.now : Date.now());
  if (marker) {
    return { ok: true, started: false, alreadyRunning: true, starting: true, pid: marker.pid, logPath };
  }

  if (state.status === 'completed') {
    return { ok: true, started: false, skipped: 'completed', logPath };
  }
  if (state.status === 'waiting' || (state.gate && state.gate.waiting)) {
    return { ok: true, started: false, skipped: 'waiting', logPath };
  }
  if (state.status === 'failed' && !opts.force) {
    return {
      ok: false,
      started: false,
      skipped: 'failed',
      logPath,
      error: 'loop failed; retry the phase or resume with --force',
    };
  }

  const launched = launchRunner(safe, { ...opts, home });
  if (!launched.ok) {
    return { ok: false, started: false, logPath: launched.logPath, error: launched.error };
  }
  writeMarker(home, safe, launched.pid);
  return { ok: true, started: true, pid: launched.pid, logPath: launched.logPath };
}

/**
 * Default spawn guard for the hermetic suite: a test that forgets to inject a
 * fake spawn must fail loudly rather than start a real runner.
 */
function guardedSpawn(opts) {
  if (typeof opts.spawn === 'function') return opts;
  if (process.env.AGENTFLEET_TEST_HERMETIC === '1') {
    return {
      ...opts,
      spawn() {
        throw new Error('runner spawn is disabled in hermetic tests (inject opts.spawn)');
      },
    };
  }
  return opts;
}


/**
 * `aflt loop start`: register the loop, then make sure a runner exists.
 * Idempotent: a loop that is already registered is not registered again
 * (no new history, no repeated warnings) and a live runner is never doubled.
 *
 * @returns the `startFromFile` result plus `runner` (the ensureLoopRunner
 *   result, or null when nothing should run or `opts.run === false`).
 */
function startLoopDetached(filePath, opts = {}) {
  const lib = loopLib();
  const result = lib.startFromFile(filePath, opts);
  if (!result.ok || !result.state) return { ...result, runner: null };
  if (opts.run === false) return { ...result, runner: null };
  const home = opts.home || (opts.env ? require('./util').fleetDirFromEnv(opts.env) : undefined);
  // A loop that needs a person is not restarted by `start`.
  const runner =
    result.state.status === 'needs_human'
      ? { ok: true, started: false, skipped: 'needs-help' }
      : ensureLoopRunner(result.state.name, { ...opts, home });
  return { ...result, runner };
}

/**
 * Continue a finished loop in the background: check that the loop file has
 * new work (a dry run of `continueLoop`), then launch a detached
 * `aflt loop continue <name>`. Nothing starts when there is nothing to do.
 *
 * @returns {{ ok: boolean, started: boolean, pending?: string[], pid?: number,
 *   logPath?: string, error?: string }}
 */
async function continueLoopDetached(nameOrTarget, rawOpts = {}) {
  const opts = guardedSpawn(rawOpts);
  const lib = opts.loop || loopLib();
  const fileLib = loopLib();
  const target = String(nameOrTarget == null ? '' : nameOrTarget).trim();
  if (!target) {
    return { ok: false, started: false, error: 'missing loop name or definition file' };
  }
  const home = path.resolve(String(opts.home || require('./util').fleetDir()));
  const env = opts.loopEnv || homeInternal().internalHomeEnv(process.env, home);
  let lockName = target;
  if (fileLib.looksLikeLoopFileArg(target)) {
    try {
      const validated = fileLib.validateFile(target, { env });
      if (!validated.ok) {
        return {
          ok: false,
          started: false,
          error: (validated.errors || []).join('; ') || 'invalid loop definition',
        };
      }
      lockName = validated.definition.name;
    } catch (err) {
      return { ok: false, started: false, error: err.message };
    }
  }
  const safe = lib.safeLoopName(lockName);
  const lock = lib.readLockInfoFromHome(home, safe);
  if (lock && lock.alive) {
    return { ok: false, started: false, error: `${safe} is already running` };
  }
  let plan;
  try {
    plan = await lib.continueLoop(target, { dryRun: true, quiet: true, env });
  } catch (err) {
    return { ok: false, started: false, error: err.message };
  }
  if (!plan || !plan.ok || plan.nothingToDo) {
    return {
      ok: false,
      started: false,
      error: (plan && (plan.error || plan.message)) || 'nothing to continue',
    };
  }
  const runName = lib.safeLoopName(plan.name || safe);
  const launched = launchRunner(runName, { ...opts, home, subcommand: 'continue' });
  if (!launched.ok) {
    return { ok: false, started: false, logPath: launched.logPath, error: launched.error };
  }
  writeMarker(home, safe, launched.pid);
  return {
    ok: true,
    started: true,
    pending: (plan.plan && plan.plan.pendingPhaseIds) || [],
    pid: launched.pid,
    logPath: launched.logPath,
  };
}

module.exports = {
  AF_JS,
  SPAWN_GRACE_MS,
  spaceChildEnv,
  spaceLoopLogPath,
  runnerSpaceName,
  launchRunner,
  ensureLoopRunner,
  startLoopDetached,
  continueLoopDetached,
};
