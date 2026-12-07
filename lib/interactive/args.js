'use strict';

const { parseArgs } = require('../util');

/**
 * Detect global `aflt --interactive` (not `-i` — clashes with resume/import picker).
 * Strips the flag from argv passed to the normal CLI.
 */
function parseInteractiveArgv(argv) {
  const out = [];
  const interactive = argv.includes('--interactive');
  let view = null;
  let select = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--interactive') continue;
    // --select NAME (the loop to select) only means something to the terminal UI.
    if (interactive && a === '--select' && argv[i + 1]) {
      select = String(argv[++i]);
      continue;
    }
    if (interactive && typeof a === 'string' && a.startsWith('--select=')) {
      select = a.slice('--select='.length);
      continue;
    }
    if (a === '--view' && argv[i + 1]) {
      view = String(argv[++i]).toLowerCase();
      continue;
    }
    if (typeof a === 'string' && a.startsWith('--view=')) {
      view = a.slice('--view='.length).toLowerCase();
      continue;
    }
    if (a === '-i') {
      // Reserved for resume/import picker; do not treat as TUI.
      out.push(a);
      continue;
    }
    out.push(a);
  }
  return { interactive, view, select, argv: out };
}

function parseInteractiveFlags(argv) {
  const { args, flags } = parseArgs(argv);
  return {
    interactive: Boolean(flags.interactive),
    args,
    flags,
  };
}

module.exports = {
  parseInteractiveArgv,
  parseInteractiveFlags,
};