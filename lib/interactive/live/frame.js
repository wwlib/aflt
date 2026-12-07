'use strict';

/**
 * Render the live view once into a string (no terminal). Used by
 * scripts/aflti-live-snapshot.js; any width works, unlike a real terminal.
 */

const { EventEmitter } = require('events');

class FrameStdout extends EventEmitter {
  constructor(columns, rows) {
    super();
    this.columns = columns;
    this.rows = rows;
    this.frames = [];
    this.isTTY = false;
  }

  write(chunk) {
    this.frames.push(String(chunk));
    return true;
  }
}

class FrameStdin extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
  }

  setRawMode() {}

  setEncoding() {}

  resume() {}

  pause() {}

  ref() {}

  unref() {}

  read() {
    return null;
  }
}

/**
 * @param {{ ink: object, React: object }} loaded from ink-load.loadInk()
 * @param {object} store live store
 * @param {{ columns?: number, rows?: number, noColor?: boolean }} [opts]
 * @returns {string} the rendered frame
 */
function renderFrame(loaded, store, opts = {}) {
  const { createLiveApp } = require('./app');
  const columns = opts.columns || 110;
  const rows = opts.rows || 30;
  const stdout = new FrameStdout(columns, rows);
  const { LiveApp } = createLiveApp(loaded);
  const instance = loaded.ink.render(
    loaded.React.createElement(LiveApp, { store, noColor: opts.noColor !== false, size: { columns, rows } }),
    { stdout, stdin: new FrameStdin(), stderr: stdout, debug: true, patchConsole: false, exitOnCtrlC: false }
  );
  const frame = stdout.frames.filter((f) => f.trim()).pop() || '';
  instance.unmount();
  return frame.replace(/\n+$/, '');
}

module.exports = {
  renderFrame,
};
