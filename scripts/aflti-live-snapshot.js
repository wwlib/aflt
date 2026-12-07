#!/usr/bin/env node
'use strict';

/**
 * Render the live view headlessly with fixture data and print the frame.
 *
 *   node scripts/aflti-live-snapshot.js [--select loop:quick-cli/quick-cli-2] [--keys "j,j,?"]
 *     [--columns 110] [--rows 30]
 *
 * --select picks a row by key (loop:<project>/<name>, phase:<project>/<loop>:<id>,
 * session:<project>/<id>);
 * --keys sends key tokens (up, down, enter, escape, or single characters)
 * before printing. Needs the optional ink and react packages.
 */

const path = require('path');

function parseArgs(argv) {
  const out = { select: null, keys: [], columns: 110, rows: 30 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--select') out.select = argv[++i];
    else if (a === '--keys') out.keys = String(argv[++i] || '').split(',').filter(Boolean);
    else if (a === '--columns') out.columns = Number(argv[++i]) || out.columns;
    else if (a === '--rows') out.rows = Number(argv[++i]) || out.rows;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lib = path.join(__dirname, '..', 'lib', 'interactive');
  const { loadInk, missingInkMessage } = require(path.join(lib, 'ink-load'));
  const loaded = await loadInk();
  if (!loaded) {
    process.stderr.write(missingInkMessage());
    process.exitCode = 1;
    return;
  }
  const { createLiveStore } = require(path.join(lib, 'live', 'store'));
  const { renderFrame } = require(path.join(lib, 'live', 'frame'));
  const fixture = require(path.join(lib, 'live', 'fixture'));

  const store = createLiveStore({
    services: fixture.fixtureServices(),
    formatTime: (iso) => fixture.utcTime(iso),
    headerTime: (iso) => fixture.utcTime(iso, true),
    loopActions: {},
    sessionActions: {},
  });
  store.setSnapshot(fixture.fixtureSnapshot(), null);
  if (args.select) store.state.selectedKey = args.select;
  for (const k of args.keys) await store.handleToken(k);
  process.stdout.write(`${renderFrame(loaded, store, { columns: args.columns, rows: args.rows })}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exitCode = 1;
});
