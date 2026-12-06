'use strict';

const { spawn } = require('child_process');
const path = require('path');

/**
 * Async command runner with streaming output. Never uses spawnSync.
 */
function createRunner(opts = {}) {
  const spawnFn = opts.spawn || spawn;
  let activeChild = null;

  function runCommand(shellLine, runOpts = {}) {
    return new Promise((resolve) => {
      const cwd = runOpts.cwd || process.cwd();
      const env = runOpts.envExact ? { ...(runOpts.env || {}) } : { ...process.env, ...(runOpts.env || {}) };
      const child = spawnFn('sh', ['-c', shellLine], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      activeChild = child;
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString();
        if (runOpts.onStdout) runOpts.onStdout(d.toString());
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
        if (runOpts.onStderr) runOpts.onStderr(d.toString());
      });
      child.on('error', (err) => {
        activeChild = null;
        resolve({ exitCode: 1, stdout, stderr, error: err.message });
      });
      child.on('close', (code) => {
        activeChild = null;
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  }

  function cancel() {
    if (activeChild && !activeChild.killed) {
      try {
        activeChild.kill('SIGTERM');
      } catch (_) {
        /* ignore */
      }
      activeChild = null;
      return true;
    }
    return false;
  }

  function isRunning() {
    return activeChild != null;
  }

  return { runCommand, cancel, isRunning };
}

function defaultAfJs() {
  return path.join(__dirname, '..', '..', '..', 'bin', 'af.js');
}

module.exports = {
  createRunner,
  defaultAfJs,
};