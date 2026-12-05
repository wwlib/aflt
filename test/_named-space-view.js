'use strict';

/**
 * Dashboard HTTP views require an explicit ?space= (no default fallback).
 * Move fleet-root sessions/runs into $HOME/.agentfleet/spaces/<name> and use
 * spaceQuery() / withSpace() on every dashboard HTTP path in tests.
 */
const fs = require('fs');
const path = require('path');

function promoteFleetRootToNamedSpace(fleetHome, name = 'dash') {
  const spacesRoot = path.join(process.env.HOME || fleetHome, '.agentfleet', 'spaces');
  const spaceHome = path.join(spacesRoot, name);
  fs.mkdirSync(spaceHome, { recursive: true, mode: 0o700 });
  for (const rel of ['sessions.json', 'runs', 'loops', 'doc-checkpoints', 'doc-bot-pending.json']) {
    const src = path.join(fleetHome, rel);
    const dst = path.join(spaceHome, rel);
    if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
    fs.renameSync(src, dst);
  }
  // Ensure an empty named space exists even when the fleet root had no artifacts.
  return { name, home: spaceHome, query: spaceQuery(name) };
}

function spaceQuery(name = 'dash') {
  return `?space=${encodeURIComponent(name)}`;
}

function withSpace(pathname, name = 'dash') {
  const p = String(pathname || '/');
  const join = p.includes('?') ? '&' : '?';
  return `${p}${join}space=${encodeURIComponent(name)}`;
}

module.exports = { promoteFleetRootToNamedSpace, spaceQuery, withSpace };
