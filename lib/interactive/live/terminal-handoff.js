'use strict';

/**
 * Hands the terminal from the live view (Ink) to a prompt flow (clack) and
 * back. Ink gives the terminal up cleanly on unmount: raw mode off, its
 * 'readable' listener removed, and stdin unref'd. With the collector worker
 * and its timers also stopped, nothing keeps the event loop alive, so node
 * would exit before the prompts read a key. `holdTerminal` keeps the process
 * alive for as long as the prompts run: stdin referenced and flowing, raw mode
 * off (each prompt turns it on itself), plus one idle timer in case a prompt
 * does not hold stdin.
 *
 * `release()` ends the hold and leaves stdin cooked, unreferenced and flowing.
 * It must not pause stdin (#74): on a TTY `pause()` stops the handle reading
 * (`readStop()`) while the readable state can still say `reading`, so when
 * Ink mounts again and adds its 'readable' listener node skips the initial
 * read and the handle never starts again: the live view redraws but no key
 * arrives. A clack progress spinner pauses stdin the same way (its readline
 * interface's `close()` calls `input.pause()`), so release resumes instead:
 * `resume()` on a socket restarts a handle that is not reading. Ink then
 * references stdin, turns raw mode on and listens again.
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
      if (typeof stdin.resume === 'function') stdin.resume();
      if (typeof stdin.unref === 'function') stdin.unref();
    },
  };
}

module.exports = {
  holdTerminal,
  KEEP_ALIVE_MS,
};
