'use strict';

/**
 * Last resort for a wedged live view. The UI thread beats once a second into
 * shared memory; a second thread watches the beat. If the UI thread stops for
 * 20 s (something is blocking it, so Ink cannot redraw and Ctrl-C is never
 * read), the watcher restores the terminal and ends the process, so the user is
 * not left closing the window. Loops run in their own processes and keep going.
 */

const path = require('path');
const { Worker } = require('worker_threads');

const BEAT_MS = 1000;
const STALL_MS = 20 * 1000;
const MESSAGE =
  '\naflti stopped responding and was closed. Your loops keep running; start aflt --interactive again to see them.\n';

/**
 * @param {{ stallMs?: number, beatMs?: number, checkMs?: number, message?: string, action?: 'kill'|'report' }} [opts]
 * @returns {{ stop: () => void }}
 */
function startWatchdog(opts = {}) {
  const beatMs = opts.beatMs || BEAT_MS;
  const shared = new SharedArrayBuffer(8);
  const beat = new BigInt64Array(shared);
  const tick = () => Atomics.store(beat, 0, BigInt(Date.now()));
  tick();
  const timer = setInterval(tick, beatMs);
  timer.unref();
  const worker = new Worker(path.join(__dirname, 'watchdog-worker.js'), {
    workerData: {
      shared,
      stallMs: opts.stallMs || STALL_MS,
      checkMs: opts.checkMs || 1000,
      message: opts.message || MESSAGE,
      action: opts.action || 'kill',
    },
  });
  worker.unref();
  worker.on('error', () => {});
  return {
    stop() {
      clearInterval(timer);
      worker.terminate().catch(() => {});
    },
  };
}

module.exports = { startWatchdog, BEAT_MS, STALL_MS, MESSAGE };

