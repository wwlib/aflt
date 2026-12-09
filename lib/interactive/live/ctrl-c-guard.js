'use strict';

/**
 * Ctrl-C that always works while the live view is up. Ink reads Ctrl-C as input
 * and the live view then quits cleanly; if that path stalls (a render stuck, a
 * shutdown that never finishes), a second look at the raw bytes ends the
 * process anyway: the first Ctrl-C asks for a clean quit and gives it a moment,
 * the second (or the moment running out) restores the terminal and exits.
 */

const FORCE_AFTER_MS = 2000;
const ETX = 3;

function hasCtrlC(chunk) {
  if (typeof chunk === 'string') return chunk.includes('\x03');
  return Buffer.isBuffer(chunk) && chunk.includes(ETX);
}

/**
 * @param {{ stdin: object, onInterrupt: Function, forceExit: Function,
 *   forceAfterMs?: number, timers?: { setTimeout?: Function, clearTimeout?: Function } }} o
 * @returns {{ disarm: () => void }}
 */
function armCtrlCGuard(o) {
  const setT = (o.timers && o.timers.setTimeout) || setTimeout;
  const clearT = (o.timers && o.timers.clearTimeout) || clearTimeout;
  let presses = 0;
  let timer = null;
  const onData = (chunk) => {
    if (!hasCtrlC(chunk)) return;
    presses += 1;
    if (presses === 1) {
      timer = setT(() => o.forceExit(130), o.forceAfterMs || FORCE_AFTER_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      o.onInterrupt();
    } else {
      o.forceExit(130);
    }
  };
  o.stdin.on('data', onData);
  return {
    disarm() {
      o.stdin.removeListener('data', onData);
      clearT(timer);
    },
  };
}

module.exports = { armCtrlCGuard, FORCE_AFTER_MS };

