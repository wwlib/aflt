'use strict';

/**
 * Session actions and one-off tasks from the live view. Each takes the
 * session's fleet home (or project space) so it acts in the right project no
 * matter which space the live view process itself was started in.
 */

const path = require('path');
const { spawn: nodeSpawn } = require('child_process');

const AF_JS = path.join(__dirname, '..', '..', 'bin', 'af.js');

/**
 * Run one session action (resume | focus | stop | send) in a worker whose
 * AGENTFLEET_HOME is the session's home.
 * @param {{ home?: string|null, force?: boolean, text?: string }} [opts]
 */
function sessionAction(op, sessionId, opts = {}) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const env = { ...process.env };
    if (opts.home) require('../home-internal').markInternalHome(env, opts.home);
    const worker = new Worker(path.join(__dirname, 'session-worker.js'), {
      workerData: {
        op,
        sessionId,
        force: Boolean(opts.force),
        text: opts.text != null ? String(opts.text) : null,
        env,
      },
    });
    worker.on('message', (msg) => {
      worker.terminate().catch(() => {});
      if (msg && msg.ok) resolve(msg);
      else reject(new Error((msg && msg.error) || `${op} failed`));
    });
    worker.on('error', (err) => {
      worker.terminate().catch(() => {});
      reject(err);
    });
  });
}

function resumeSessionAsync(sessionId, opts = {}) {
  return sessionAction('resume', sessionId, opts);
}

function focusHerdrAsync(sessionId, opts = {}) {
  return sessionAction('focus', sessionId, opts);
}

function stopSessionAsync(sessionId, opts = {}) {
  return sessionAction('stop', sessionId, opts);
}

function sendMessageAsync(sessionId, text, opts = {}) {
  return sessionAction('send', sessionId, { ...opts, text });
}

/** Argv of the detached `aflt --space S run` behind a one-off task. */
function taskArgv({ space, title, prompt, cwd }, afJs = AF_JS) {
  return [afJs, '--space', space, 'run', title, '--prompt', prompt, '--cwd', cwd, '--force'];
}

/**
 * Start a one-off headless task in project `space` without waiting for it.
 * @returns {{ ok: boolean, pid?: number, error?: string }}
 */
function startTask(task, opts = {}) {
  if (!task || !task.space) return { ok: false, error: 'no project for the task' };
  const spawn = opts.spawn || nodeSpawn;
  try {
    const child = spawn(process.execPath, taskArgv(task, opts.afJs), {
      detached: true,
      stdio: 'ignore',
      env: opts.env || process.env,
      cwd: task.cwd,
    });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
    return { ok: true, pid: child && child.pid };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

module.exports = {
  sessionAction,
  resumeSessionAsync,
  focusHerdrAsync,
  stopSessionAsync,
  sendMessageAsync,
  taskArgv,
  startTask,
};
