'use strict';

/**
 * Watches the UI thread's heartbeat (see watchdog.js). When the heartbeat
 * stops for stallMs the UI thread is wedged: no render, no Ctrl-C. This thread
 * still runs, so it puts the terminal back and ends the process.
 */

const fs = require('fs');
const { spawnSync } = require('child_process');
const { workerData, isMainThread } = require('worker_threads');

function restoreTerminal() {
  try {
    fs.writeSync(1, '\x1b[?1049l\x1b[?25h');
  } catch (_) {
    /* no terminal */
  }
  try {
    const tty = fs.openSync('/dev/tty', 'r+');
    spawnSync('stty', ['sane'], { stdio: [tty, 'ignore', 'ignore'], timeout: 2000 });
    fs.closeSync(tty);
  } catch (_) {
    /* no controlling terminal */
  }
}

function watch() {
  const beat = new BigInt64Array(workerData.shared);
  const { stallMs, checkMs, message, action } = workerData;
  let last = Date.now();

  function giveUp() {
    if (action !== 'report') restoreTerminal();
    try {
      fs.writeSync(2, message);
    } catch (_) {
      /* ignore */
    }
    process.kill(process.pid, 'SIGKILL');
  }

  setInterval(() => {
    const now = Date.now();
    const gap = now - last;
    last = now;
    // This thread was suspended too (machine sleep): the UI thread needs a moment to beat again.
    if (gap > checkMs * 5) return;
    if (now - Number(Atomics.load(beat, 0)) >= stallMs) giveUp();
  }, checkMs);
}

// Loading this file outside a worker (a test that requires every module) does nothing.
if (!isMainThread) watch();

