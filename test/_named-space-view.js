'use strict';

/**
 * Dashboard HTTP views are named-space-only. Move fleet-root sessions/runs into
 * $HOME/.agentfleet/spaces/<name> so createDashboardServer (no ?space=) can see them.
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
  return { name, home: spaceHome };
}

module.exports = { promoteFleetRootToNamedSpace };
