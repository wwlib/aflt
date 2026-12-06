'use strict';

/**
 * Compatibility shim for the deprecated `aflt dashboard --run-loops` loop
 * starter; removed together with it in the next release.
 *
 * The runner launch logic lives in lib/loop-runner-ensure.js. This file keeps
 * the old names and that starter's "launch and wait for exit" contract:
 * `spawnLoopResume` resolves when the child exits.
 */

const ensure = require('./loop-runner-ensure');

const { AF_JS, spaceChildEnv, spaceLoopLogPath } = ensure;

/**
 * @returns {Promise<{ ok: boolean, code: number|null, signal?: string|null, pid?: number, logPath: string, error?: string }>}
 */
function spawnLoopResume(name, opts = {}) {
  return new Promise((resolve) => {
    const launched = ensure.launchRunner(name, { ...opts, source: opts.source || 'dashboard' });
    if (!launched.ok) {
      resolve({ ok: false, code: null, logPath: launched.logPath, error: launched.error });
      return;
    }
    const { child, pid, logPath } = launched;
    child.on('error', (err) =>
      resolve({ ok: false, code: null, pid, logPath, error: err && err.message ? err.message : String(err) })
    );
    child.on('exit', (code, signal) =>
      resolve({ ok: code === 0 || code === 3, waiting: code === 3, code, signal, pid, logPath })
    );
  });
}

module.exports = {
  AF_JS,
  spaceChildEnv,
  spaceLoopLogPath,
  spawnLoopResume,
};
