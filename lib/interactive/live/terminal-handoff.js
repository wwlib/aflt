'use strict';

/**
 * Hands the terminal from the live view (Ink) to a prompt flow (clack) and
 * back. Ink gives the terminal up cleanly on unmount: raw mode off, its
 * 'readable' listener removed, and stdin unref'd. With the collector worker
 * and its timers also stopped, nothing keeps the event loop alive, so node
 * would exit before the prompts read a key. `holdTerminal` keeps the process
 * alive for as long as the prompts run: stdin referenced and flowing, raw mode
 * off (each prompt turns it on itself), plus one idle timer in case a prompt
 * does not hold stdin. `release()` ends the hold and leaves stdin paused,
 * unreferenced and cooked, the state Ink leaves it in, which is what Ink expects
 * when it mounts again (it references stdin, turns raw mode on and listens again).
 */

const KEEP_ALIVE_MS = 60 * 1000;

function canRaw(stdin) {
  return Boolean(stdin && stdin.isTTY && typeof stdin.setRawMode === 'function');
}

/**
 * @param {{ stdin?: object }} [io] the terminal streams (default: this process)
 * @param {{ setInterval?: Function, clearInterval?: Function }} [timers] test seam
 * @returns {{ release: () => void }}
 */
function holdTerminal(io = process, timers = {}) {
  const stdin = io && io.stdin;
  const setTimer = timers.setInterval || setInterval;
  const clearTimer = timers.clearInterval || clearInterval;
  const keepAlive = setTimer(() => {}, KEEP_ALIVE_MS);
  if (stdin) {
    if (typeof stdin.ref === 'function') stdin.ref();
    if (canRaw(stdin)) stdin.setRawMode(false);
    if (typeof stdin.resume === 'function') stdin.resume();
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      clearTimer(keepAlive);
      if (!stdin) return;
      if (canRaw(stdin)) stdin.setRawMode(false);
      if (typeof stdin.pause === 'function') stdin.pause();
      // Back to what Ink leaves behind; Ink references stdin again when it mounts.
      if (typeof stdin.unref === 'function') stdin.unref();
    },
  };
}

module.exports = {
  holdTerminal,
  KEEP_ALIVE_MS,
};
