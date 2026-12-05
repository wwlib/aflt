'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ensure = require('../lib/dashboard-ensure');
const spaceLib = require('../lib/space');

describe('ensureSpaceDashboardServe', () => {
  let root;
  let prevHome;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'af-ens-dash-'));
    prevHome = process.env.HOME;
    process.env.HOME = root;
    fs.mkdirSync(path.join(root, '.agentfleet', 'spaces'), { recursive: true });
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('isGamePortBand rejects 8812-style ports for new serves', () => {
    assert.equal(ensure.isGamePortBand(8812), true);
    assert.equal(ensure.isGamePortBand(8788), false);
  });

  it('dry-run reports argv and URL without spawning', () => {
    spaceLib.createSpace('proj', { env: { HOME: root } });
    const home = path.join(root, '.agentfleet', 'spaces', 'proj');
    const r = ensure.ensureSpaceDashboardServe({
      space: 'proj',
      home,
      env: { HOME: root },
      dryRun: true,
      probe: false,
    });
    assert.equal(r.ok, true);
    assert.equal(r.dryRun, true);
    assert.ok(r.port > 0);
    assert.equal(ensure.isGamePortBand(r.port), false);
    assert.match(r.url, /\?space=proj/);
    assert.ok(Array.isArray(r.argv));
    assert.ok(r.argv.some((a) => String(a).includes('dashboard')));
    // No-space serve: does not pass --space on argv.
    assert.ok(!r.argv.includes('--space'));
  });

  it('reuses live dashboard-serve.json without spawning', () => {
    spaceLib.createSpace('live', { env: { HOME: root } });
    const home = path.join(root, '.agentfleet', 'spaces', 'live');
    spaceLib.recordServedPort(home, { port: 8799, host: '127.0.0.1', pid: process.pid });
    let spawned = 0;
    const r = ensure.ensureSpaceDashboardServe({
      space: 'live',
      home,
      env: { HOME: root },
      spawn: () => {
        spawned += 1;
        throw new Error('should not spawn');
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.alreadyRunning, true);
    assert.equal(r.port, 8799);
    assert.equal(spawned, 0);
    assert.match(r.url, /8799/);
    assert.match(r.url, /space=live/);
  });
});
