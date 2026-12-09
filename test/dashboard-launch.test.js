'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { ensureDashboard, dashboardLine, AF_JS } = require('../lib/dashboard-launch');

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-dash-launch-'));
  const root = path.join(dir, '.agentfleet');
  fs.mkdirSync(root, { recursive: true });
  return { dir, root };
}

function fakeChild(pid = 4242) {
  const c = new EventEmitter();
  c.pid = pid;
  c.unrefCalled = false;
  c.unref = () => {
    c.unrefCalled = true;
  };
  return c;
}

/** Fake clock: sleep advances time, never waits for real. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => void (t += ms) };
}

describe('ensureDashboard', () => {
  it('not serving: spawns a detached `node bin/af.js dashboard` (no --space) and returns the ?space= URL', async () => {
    const { dir, root } = tmpRoot();
    const calls = [];
    let served = null;
    const child = fakeChild();
    const c = clock();
    let reads = 0;
    const r = await ensureDashboard({
      space: 'quick-cli',
      fleetRoot: root,
      env: { HOME: dir, AFLT_LIVE_FLASH: 'x' },
      readServed: () => {
        reads += 1;
        if (reads === 3) served = { port: 8787, host: '127.0.0.1', pid: child.pid };
        return served;
      },
      spawn: (cmd, argv, o) => {
        calls.push({ cmd, argv, o });
        return child;
      },
      ...c,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, process.execPath);
    assert.deepEqual(calls[0].argv, [AF_JS, 'dashboard']);
    assert.ok(!calls[0].argv.includes('--space'));
    assert.equal(calls[0].o.detached, true);
    assert.equal(calls[0].o.cwd, root, 'started from the fleet root, not a project folder');
    assert.equal(calls[0].o.stdio[0], 'ignore');
    assert.equal(calls[0].o.env.AFLT_LIVE_FLASH, undefined);
    assert.equal(child.unrefCalled, true);
    assert.equal(r.ok, true);
    assert.equal(r.started, true);
    assert.equal(r.url, 'http://127.0.0.1:8787/?space=quick-cli');
    assert.equal(r.baseUrl, 'http://127.0.0.1:8787/');
    assert.equal(r.line, 'Dashboard: http://127.0.0.1:8787/?space=quick-cli');
    assert.ok(fs.existsSync(path.join(root, 'logs', 'dashboard.log')));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('already serving: no spawn, returns that URL (no ?space= without a space)', async () => {
    const { dir, root } = tmpRoot();
    let spawned = 0;
    const r = await ensureDashboard({
      fleetRoot: root,
      readServed: () => ({ port: 8790, host: '0.0.0.0', pid: 1 }),
      spawn: () => {
        spawned += 1;
        return fakeChild();
      },
    });
    assert.equal(spawned, 0);
    assert.equal(r.ok, true);
    assert.equal(r.started, false);
    assert.equal(r.url, 'http://127.0.0.1:8790/');
    assert.equal(r.line, 'Dashboard: http://127.0.0.1:8790/');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('spawn throws: failure with the aflt dashboard command', async () => {
    const { dir, root } = tmpRoot();
    const r = await ensureDashboard({
      fleetRoot: root,
      readServed: () => null,
      spawn: () => {
        throw new Error('EAGAIN');
      },
    });
    assert.equal(r.ok, false);
    assert.equal(r.url, null);
    assert.equal(r.command, 'aflt dashboard');
    assert.equal(r.line, 'Dashboard: not running. Start it with: aflt dashboard');
    assert.match(r.error, /EAGAIN/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the child exits (port taken by something else): failure, no long wait', async () => {
    const { dir, root } = tmpRoot();
    const child = fakeChild();
    const c = clock();
    const r = await ensureDashboard({
      fleetRoot: root,
      readServed: () => null,
      spawn: () => {
        setImmediate(() => child.emit('exit', 1));
        return child;
      },
      now: c.now,
      sleep: async (ms) => {
        await new Promise((resolve) => setImmediate(resolve));
        await c.sleep(ms);
      },
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /exit 1/);
    assert.ok(c.now() < 6000, 'stopped waiting when the child exited');
    assert.equal(r.line, 'Dashboard: not running. Start it with: aflt dashboard');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('never ready: gives up after the bounded wait', async () => {
    const { dir, root } = tmpRoot();
    const c = clock();
    let reads = 0;
    const r = await ensureDashboard({
      fleetRoot: root,
      readServed: () => {
        reads += 1;
        return null;
      },
      spawn: () => fakeChild(),
      waitMs: 1000,
      pollMs: 100,
      ...c,
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /not ready in time/);
    assert.ok(reads >= 10 && reads <= 13, `${reads} reads`);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('in hermetic tests nothing real is read or started without injection', async () => {
    let r = await ensureDashboard({ space: 'x' });
    assert.equal(r.ok, false);
    const { dir, root } = tmpRoot();
    r = await ensureDashboard({ fleetRoot: root, readServed: () => null });
    assert.equal(r.ok, false);
    assert.match(r.error, /hermetic/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('dashboardLine wording', () => {
    assert.equal(dashboardLine({ ok: true, url: 'http://127.0.0.1:8787/' }), 'Dashboard: http://127.0.0.1:8787/');
    assert.equal(dashboardLine(null), 'Dashboard: not running. Start it with: aflt dashboard');
  });
});
