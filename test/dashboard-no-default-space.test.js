'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const viewSpace = require('../lib/dashboard-view-space');
const schedulerLease = require('../lib/scheduler-lease');
const loopLib = require('../lib/loop');

function mkHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-no-def-'));
}

function poll(fn, { timeoutMs = 4000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  return (async () => {
    let last;
    while (Date.now() < deadline) {
      last = await fn();
      if (last) return last;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return last;
  })();
}

function seedSpace(userHome, name, title) {
  const home = path.join(userHome, '.agentfleet', 'spaces', name);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, 'config.json'), '{}\n');
  const session = {
    id: `sess-${name}-000001`,
    title: title || name,
    chatId: 'aaaaaaaa-bbbb-cccc-dddd-000000000001',
    cwd: home,
    engine: 'cursor',
    status: 'done',
    created: '2024-06-01T00:00:00.000Z',
    lastUsed: '2024-06-02T00:00:00.000Z',
  };
  fs.writeFileSync(
    path.join(home, 'sessions.json'),
    JSON.stringify({ version: 1, sessions: [session] }, null, 2) + '\n',
    { mode: 0o600 }
  );
  return home;
}

function writeActiveLoop(spaceHome, name, extra = {}) {
  const dir = path.join(spaceHome, 'loops', name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const state = {
    name,
    status: 'pending',
    active: true,
    phaseId: 'm0',
    phaseIndex: 0,
    attempt: 1,
    step: 'run',
    runsUsed: 0,
    phases: { m0: { id: 'm0', status: 'pending' } },
    definition: {
      name,
      cwd: spaceHome,
      phases: [{ id: 'm0', prompt: 'hi', eval: { command: 'true' } }],
    },
    pauseRequested: false,
    stopRequested: false,
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  return state;
}

function clearMods() {
  for (const m of [
    '../lib/dashboard',
    '../lib/dashboard-view-space',
    '../lib/scheduler-lease',
    '../lib/loop',
    '../lib/loop-scheduler',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function httpGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (_) {
          body = Buffer.concat(chunks).toString('utf8');
        }
        resolve({ status: res.statusCode, body, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

describe('dashboard no-default-space', () => {
  let userHome;
  let prevHome;
  let prevAfHome;
  let prevAfltSpace;
  let serverHandle;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    prevAfltSpace = process.env.AFLT_SPACE;
    userHome = mkHome();
    fs.mkdirSync(path.join(userHome, '.agentfleet', 'spaces'), { recursive: true, mode: 0o700 });
    process.env.HOME = userHome;
    process.env.AGENTFLEET_HOME = path.join(userHome, '.agentfleet');
    delete process.env.AFLT_SPACE;
    try {
      require('../lib/util').resetSpaceSelection();
    } catch (_) {
      /* ignore */
    }
  });

  afterEach(async () => {
    if (serverHandle) {
      await serverHandle.close();
      serverHandle = null;
    }
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
    if (prevAfltSpace === undefined) delete process.env.AFLT_SPACE;
    else process.env.AFLT_SPACE = prevAfltSpace;
    try {
      require('../lib/util').resetSpaceSelection();
    } catch (_) {
      /* ignore */
    }
    clearMods();
    try {
      fs.rmSync(userHome, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  it('starts with no space: picker payload, no default fallback', async () => {
    seedSpace(userHome, 'alpha', 'alpha-sess');
    seedSpace(userHome, 'beta', 'beta-sess');
    clearMods();
    const dashboard = require('../lib/dashboard');
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: false,
      captureTurns: false,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = serverHandle.server.address().port;

    const absent = await httpGet(port, '/api/state');
    assert.equal(absent.status, 200);
    assert.equal(absent.body.needsSpace, true);
    assert.equal(absent.body.dashboard.needsSpace, true);
    assert.equal(absent.body.dashboard.viewSpace, null);
    assert.equal(absent.body.dashboard.serveSpace, null);
    assert.ok(absent.body.dashboard.spaces.some((s) => s.name === 'alpha'));
    assert.ok(absent.body.dashboard.spaces.some((s) => s.name === 'beta'));
    assert.equal((absent.body.sessions || []).length, 0);

    const alpha = await httpGet(port, '/api/state?space=alpha');
    assert.equal(alpha.body.needsSpace, false);
    assert.equal(alpha.body.dashboard.viewSpace, 'alpha');
    assert.ok((alpha.body.sessions || []).some((s) => s.title === 'alpha-sess'));

    const beta = await httpGet(port, '/api/state?space=beta');
    assert.equal(beta.body.dashboard.viewSpace, 'beta');
    assert.ok((beta.body.sessions || []).some((s) => s.title === 'beta-sess'));
    assert.ok(!(beta.body.sessions || []).some((s) => s.title === 'alpha-sess'));
  });

  it('preselectedSpace redirects / to ?space=', async () => {
    seedSpace(userHome, 'lab', 'lab-sess');
    clearMods();
    const dashboard = require('../lib/dashboard');
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: false,
      preselectedSpace: 'lab',
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = serverHandle.server.address().port;
    const res = await new Promise((resolve, reject) => {
      const req = http.get(
        { hostname: '127.0.0.1', port, path: '/', timeout: 8000 },
        (r) => {
          r.resume();
          resolve({ status: r.statusCode, location: r.headers.location });
        }
      );
      req.on('error', reject);
    });
    assert.equal(res.status, 302);
    assert.equal(res.location, '/?space=lab');
  });

  it('one process schedules loops in two spaces; lease prevents double scheduling', async () => {
    const homeA = seedSpace(userHome, 'space-a', 'a');
    const homeB = seedSpace(userHome, 'space-b', 'b');
    writeActiveLoop(homeA, 'loop-a');
    writeActiveLoop(homeB, 'loop-b');

    const resumed = [];
    clearMods();
    const dashboard = require('../lib/dashboard');
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: true,
      loopSchedulerPollMs: 50,
      spaceSchedulerScanMs: 50,
      spawnLoopResume: (name, o) => {
        resumed.push({ name, space: o.space, home: o.home });
        return Promise.resolve({ ok: true, code: 0 });
      },
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });

    await poll(() => resumed.some((r) => r.name === 'loop-a') && resumed.some((r) => r.name === 'loop-b'));
    assert.ok(resumed.some((r) => r.name === 'loop-a' && r.space === 'space-a'));
    assert.ok(resumed.some((r) => r.name === 'loop-b' && r.space === 'space-b'));

    const leaseA = schedulerLease.readLease(homeA);
    assert.ok(leaseA && leaseA.ownedByUs);

    // Second process cannot take the lease.
    const other = schedulerLease.tryAcquireSchedulerLease(homeA, { space: 'space-a' });
    // Same pid owns it — ok:true refreshed. Simulate foreign holder:
    fs.writeFileSync(
      schedulerLease.leasePath(homeA),
      schedulerLease.serializeLease({
        pid: process.pid + 99999,
        host: os.hostname(),
        at: new Date().toISOString(),
        meta: { kind: 'loop-scheduler' },
      })
    );
    // Force pid to look alive by using our own pid with a different "owner" check —
    // use a fake alive via writing current pid then release and re-acquire from a
    // second map: instead verify release + foreign held.
    schedulerLease.releaseSchedulerLease(homeA, { force: true });
    const held = schedulerLease.tryAcquireSchedulerLease(homeA, { space: 'space-a' });
    assert.equal(held.ok, true);
    const blocked = (() => {
      // Pretend another pid holds it.
      fs.writeFileSync(
        schedulerLease.leasePath(homeA),
        `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n${JSON.stringify({ kind: 'loop-scheduler' })}\n`
      );
      // Owned by us still. Use a dead foreign pid:
      fs.writeFileSync(
        schedulerLease.leasePath(homeA),
        `1\nother-host\n${new Date().toISOString()}\n${JSON.stringify({ kind: 'loop-scheduler' })}\n`
      );
      return schedulerLease.tryAcquireSchedulerLease(homeA, { space: 'space-a' });
    })();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'held');
  });
});

describe('dead-runner recovery', () => {
  let home;
  let prevHome;
  let prevAf;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAf = process.env.AGENTFLEET_HOME;
    home = mkHome();
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = path.join(home, 'fleet');
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true, mode: 0o700 });
    clearMods();
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAf === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAf;
    clearMods();
    try {
      fs.rmSync(home, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  it('stale lock with dead pid → stalled + event + resume; retry limit honoured', () => {
    const loop = require('../lib/loop');
    const notify = require('../lib/notify');
    const events = [];
    const prevEmit = notify.emit;
    notify.emit = async (payload) => {
      events.push(payload);
      return { ok: true };
    };

    const name = 'dead-run';
    const cwd = path.join(process.env.AGENTFLEET_HOME, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    const dir = path.join(process.env.AGENTFLEET_HOME, 'loops', name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const state = {
      name,
      status: 'running',
      active: true,
      phaseId: 'm0',
      phaseIndex: 0,
      attempt: 1,
      step: 'run',
      runsUsed: 1,
      phases: { m0: { id: 'm0', status: 'running' } },
      definition: {
        name,
        cwd,
        phases: [{ id: 'm0', prompt: 'hi', eval: { command: 'true' } }],
      },
      history: [],
      pauseRequested: false,
      stopRequested: false,
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
    // Dead pid on this host.
    fs.writeFileSync(
      path.join(dir, 'runner.lock'),
      `999999\n${os.hostname()}\n${new Date().toISOString()}\n{"children":[]}\n`
    );

    try {
      const r1 = loop.reconcileDeadRunner(name);
      assert.ok(r1 && r1.recovered);
      const s1 = loop.loadState(name);
      assert.equal(s1.status, 'pending');
      assert.equal(s1.runnerRecovery.reason, 'runner-dead');
      assert.equal(s1.runnerRecovery.count, 1);
      assert.ok(s1.history.some((h) => h.event === 'loop.phase.stalled' && h.reason === 'runner-dead'));
      assert.ok(!fs.existsSync(path.join(dir, 'runner.lock')));

      // First detection resumes immediately (no backoff gate).
      assert.equal(loop.isSchedulerCandidate(s1, null), true);

      // Drive recoveries up to the limit (count 1 already), then one more exhausts.
      while (true) {
        const cur = loop.loadState(name);
        if (cur.runnerRecovery && cur.runnerRecovery.exhausted) break;
        if ((cur.runnerRecovery && cur.runnerRecovery.count) >= loop.RUNNER_DEAD_MAX_RESUMES) {
          cur.status = 'running';
          cur.active = true;
          cur.runnerRecovery.nextRetryAt = new Date(Date.now() - 1000).toISOString();
          loop.saveState(cur);
          fs.writeFileSync(
            path.join(dir, 'runner.lock'),
            `999997\n${os.hostname()}\n${new Date().toISOString()}\n{"children":[]}\n`
          );
          const exhausted = loop.reconcileDeadRunner(name);
          assert.ok(exhausted && exhausted.exhausted);
          break;
        }
        cur.status = 'running';
        cur.active = true;
        cur.runnerRecovery.nextRetryAt = new Date(Date.now() - 1000).toISOString();
        loop.saveState(cur);
        fs.writeFileSync(
          path.join(dir, 'runner.lock'),
          `999998\n${os.hostname()}\n${new Date().toISOString()}\n{"children":[]}\n`
        );
        const mid = loop.reconcileDeadRunner(name);
        assert.ok(mid && mid.recovered);
      }
      const sFinal = loop.loadState(name);
      assert.equal(sFinal.active, false);
      assert.equal(sFinal.status, 'failed');
      assert.ok(String(sFinal.lastError).includes('runner-dead'));
      assert.equal(loop.isSchedulerCandidate(sFinal, null), false);
    } finally {
      notify.emit = prevEmit;
    }
  });
});

describe('ensure-dashboard reuses any live dashboard', () => {
  let root;
  let prevHome;

  beforeEach(() => {
    root = mkHome();
    prevHome = process.env.HOME;
    process.env.HOME = root;
    fs.mkdirSync(path.join(root, '.agentfleet', 'spaces'), { recursive: true });
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reuses fleet-root serve with ?space=', () => {
    const spaceLib = require('../lib/space');
    const ensure = require('../lib/dashboard-ensure');
    spaceLib.createSpace('proj', { env: { HOME: root } });
    const fleetRoot = path.join(root, '.agentfleet');
    spaceLib.recordServedPort(fleetRoot, {
      port: 18777,
      host: '127.0.0.1',
      pid: process.pid,
      multiSpace: true,
    });
    let spawned = 0;
    const r = ensure.ensureSpaceDashboardServe({
      space: 'proj',
      env: { HOME: root },
      spawn: () => {
        spawned += 1;
        throw new Error('should not spawn');
      },
    });
    assert.equal(r.ok, true);
    assert.equal(r.alreadyRunning, true);
    assert.equal(spawned, 0);
    assert.equal(r.port, 18777);
    assert.match(r.url, /space=proj/);
  });
});

describe('legacy dashboard + lease release + dry-run + age gate', () => {
  let userHome;
  let prevHome;
  let prevAf;
  let children;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAf = process.env.AGENTFLEET_HOME;
    userHome = mkHome();
    process.env.HOME = userHome;
    delete process.env.AGENTFLEET_HOME;
    children = [];
    clearMods();
    schedulerLease.clearFleetServeSpaceCache();
  });

  afterEach(async () => {
    for (const child of children) {
      try {
        if (child && child.pid && !child.killed) {
          process.kill(child.pid, 'SIGTERM');
        }
      } catch (_) {
        /* ignore */
      }
      try {
        if (child && typeof child.unref === 'function') child.unref();
      } catch (_) {
        /* ignore */
      }
    }
    children = [];
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAf === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAf;
    clearMods();
    schedulerLease.clearFleetServeSpaceCache();
    try {
      fs.rmSync(userHome, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  function spawnHolder() {
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 60000)'], {
      stdio: 'ignore',
      detached: false,
    });
    children.push(child);
    return child;
  }

  it('live space dashboard-serve.json blocks lease as legacy-dashboard', () => {
    const homeA = seedSpace(userHome, 'legacy-a');
    const holder = spawnHolder();
    fs.writeFileSync(
      path.join(homeA, 'dashboard-serve.json'),
      JSON.stringify({
        port: 19991,
        host: '127.0.0.1',
        pid: holder.pid,
        startedAt: new Date().toISOString(),
      }) + '\n'
    );
    const r = schedulerLease.tryAcquireSchedulerLease(homeA, {
      space: 'legacy-a',
      fleetRoot: path.join(userHome, '.agentfleet'),
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'legacy-dashboard');
    assert.equal(r.holder.pid, holder.pid);
    assert.equal(r.legacy, true);

    const status = schedulerLease.leaseStatusForHome(homeA, {
      space: 'legacy-a',
      fleetRoot: path.join(userHome, '.agentfleet'),
    });
    assert.equal(status.held, true);
    assert.equal(status.heldHere, false);
    assert.equal(status.reason, 'legacy-dashboard');
  });

  it('fleet-root legacy serveSpace cache holds only that space', () => {
    const homeA = seedSpace(userHome, 'bound-space');
    const homeB = seedSpace(userHome, 'other-space');
    const holder = spawnHolder();
    const fleetRoot = path.join(userHome, '.agentfleet');
    fs.writeFileSync(
      path.join(fleetRoot, 'dashboard-serve.json'),
      JSON.stringify({
        port: 19992,
        host: '127.0.0.1',
        pid: holder.pid,
        startedAt: new Date().toISOString(),
      }) + '\n'
    );
    schedulerLease.setFleetServeSpaceCache(holder.pid, {
      space: 'bound-space',
      unknown: false,
    });
    const blocked = schedulerLease.tryAcquireSchedulerLease(homeA, {
      space: 'bound-space',
      fleetRoot,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'legacy-dashboard');

    const ok = schedulerLease.tryAcquireSchedulerLease(homeB, {
      space: 'other-space',
      fleetRoot,
    });
    assert.equal(ok.ok, true);
    schedulerLease.releaseSchedulerLease(homeB);
  });

  it('close releases owned scheduler leases', async () => {
    const homeA = seedSpace(userHome, 'rel-a');
    writeActiveLoop(homeA, 'loop-rel');
    clearMods();
    const dashboard = require('../lib/dashboard');
    const handle = dashboard.createDashboardServer({
      loopScheduler: true,
      loopSchedulerPollMs: 50,
      spaceSchedulerScanMs: 50,
      spawnLoopResume: () => Promise.resolve({ ok: true }),
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    try {
      await poll(() => {
        const lease = schedulerLease.readLease(homeA);
        return lease && lease.ownedByUs;
      });
      assert.ok(schedulerLease.readLease(homeA).ownedByUs);
    } finally {
      await handle.close();
    }
    assert.equal(schedulerLease.readLease(homeA), null);
  });

  it('dead runner older than max age: stall + notify, no auto-resume', () => {
    const loop = require('../lib/loop');
    const notify = require('../lib/notify');
    const events = [];
    const prevEmit = notify.emit;
    notify.emit = async (payload) => {
      events.push(payload);
      return { ok: true };
    };
    process.env.AGENTFLEET_HOME = path.join(userHome, 'fleet-old');
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true, mode: 0o700 });
    const name = 'old-dead';
    const cwd = path.join(process.env.AGENTFLEET_HOME, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    const dir = path.join(process.env.AGENTFLEET_HOME, 'loops', name);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const oldIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify(
        {
          name,
          status: 'running',
          active: true,
          phaseId: 'm0',
          phaseIndex: 0,
          attempt: 1,
          step: 'run',
          runsUsed: 1,
          updatedAt: oldIso,
          phases: { m0: { id: 'm0', status: 'running' } },
          definition: {
            name,
            cwd,
            phases: [{ id: 'm0', prompt: 'hi', eval: { command: 'true' } }],
          },
          history: [],
          pauseRequested: false,
          stopRequested: false,
        },
        null,
        2
      ) + '\n'
    );
    fs.writeFileSync(
      path.join(dir, 'runner.lock'),
      `999991\n${os.hostname()}\n${oldIso}\n{"children":[]}\n`
    );
    try {
      const r = loop.reconcileDeadRunner(name, { runnerDeadMaxAgeMs: 2 * 60 * 60 * 1000 });
      assert.ok(r && r.tooOld);
      assert.equal(r.recovered, false);
      const s = loop.loadState(name);
      assert.equal(s.runnerRecovery.tooOld, true);
      assert.equal(s.runnerRecovery.autoResume, false);
      assert.equal(s.status, 'running');
      assert.equal(loop.isSchedulerCandidate(s, null), false);
      assert.ok(s.history.some((h) => h.event === 'loop.phase.stalled' && h.tooOld));
      assert.ok(!fs.existsSync(path.join(dir, 'runner.lock')));
      // Second call does not re-notify / re-count.
      const eventsBefore = events.length;
      const again = loop.reconcileDeadRunner(name, { runnerDeadMaxAgeMs: 2 * 60 * 60 * 1000 });
      assert.ok(again && again.tooOld);
      assert.equal(loop.loadState(name).runnerRecovery.count || 0, 0);
      assert.equal(events.length, eventsBefore);
    } finally {
      notify.emit = prevEmit;
    }
  });

  it('scheduler dry-run attaches leases, records would-resume, does not call resume', async () => {
    const homeA = seedSpace(userHome, 'dry-a');
    writeActiveLoop(homeA, 'loop-dry');
    clearMods();
    const resumed = [];
    const dashboard = require('../lib/dashboard');
    const handle = dashboard.createDashboardServer({
      loopScheduler: true,
      loopSchedulerPollMs: 40,
      spaceSchedulerScanMs: 40,
      schedulerDryRun: true,
      spawnLoopResume: (name, o) => {
        resumed.push({ name, space: o.space });
        return Promise.resolve({ ok: true });
      },
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = handle.server.address().port;
    try {
      assert.equal(handle.schedulerDryRun, true);
      await poll(() => {
        const lease = schedulerLease.readLease(homeA);
        return lease && lease.ownedByUs;
      });
      const would = await poll(() => {
        const snap = handle.schedulerStatusSnapshot();
        const row = snap.spaces['dry-a'];
        return row && row.wouldResume && row.wouldResume.length ? row : null;
      });
      assert.ok(would);
      assert.ok(would.wouldResume.some((w) => w.name === 'loop-dry'));
      assert.equal(resumed.length, 0);
      assert.equal(JSON.parse(fs.readFileSync(path.join(homeA, 'loops', 'loop-dry', 'state.json'), 'utf8')).status, 'pending');

      const spaces = (await httpGet(port, '/api/spaces')).body;
      assert.equal(spaces.schedulerDryRun, true);
      const dryRow = spaces.spaces.find((s) => s.name === 'dry-a');
      assert.ok(dryRow);
      assert.equal(dryRow.scheduler.status, 'attached');
      assert.equal(dryRow.scheduler.attachedHere, true);
      assert.equal(dryRow.scheduler.dryRun, true);

      // /api/loops?space= must agree with /api/spaces (enabled/attached + dryRun).
      const loops = await httpGet(port, '/api/loops?space=dry-a');
      assert.equal(loops.status, 200);
      assert.equal(loops.body.scheduler.enabled, true);
      assert.equal(loops.body.scheduler.attached, true);
      assert.equal(loops.body.scheduler.status, 'attached');
      assert.equal(loops.body.scheduler.dryRun, true);
      assert.ok(loops.body.scheduler.holder && loops.body.scheduler.holder.pid);
    } finally {
      await handle.close();
    }
  });

  it('clears dashboard-serve.json on close when it still names our pid', async () => {
    seedSpace(userHome, 'serve-clean');
    const fleetRoot = path.join(userHome, '.agentfleet');
    clearMods();
    const spaceLib = require('../lib/space');
    const dashboard = require('../lib/dashboard');
    const handle = dashboard.createDashboardServer({
      loopScheduler: false,
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = handle.server.address().port;
    spaceLib.recordServedPort(fleetRoot, {
      port,
      host: '127.0.0.1',
      pid: process.pid,
      multiSpace: true,
    });
    const spaceHome = path.join(fleetRoot, 'spaces', 'serve-clean');
    spaceLib.recordServedPort(spaceHome, {
      port,
      host: '127.0.0.1',
      pid: process.pid,
      multiSpace: true,
      space: 'serve-clean',
    });
    assert.ok(fs.existsSync(path.join(fleetRoot, 'dashboard-serve.json')));
    assert.ok(fs.existsSync(path.join(spaceHome, 'dashboard-serve.json')));
    await handle.close();
    assert.equal(fs.existsSync(path.join(fleetRoot, 'dashboard-serve.json')), false);
    assert.equal(fs.existsSync(path.join(spaceHome, 'dashboard-serve.json')), false);
  });

  it('does not remove dashboard-serve.json owned by another pid', async () => {
    seedSpace(userHome, 'serve-keep');
    const fleetRoot = path.join(userHome, '.agentfleet');
    clearMods();
    const spaceLib = require('../lib/space');
    const holder = spawnHolder();
    spaceLib.recordServedPort(fleetRoot, {
      port: 18787,
      host: '127.0.0.1',
      pid: holder.pid,
      multiSpace: true,
    });
    const dashboard = require('../lib/dashboard');
    const handle = dashboard.createDashboardServer({
      loopScheduler: false,
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    try {
      await handle.close();
      assert.ok(fs.existsSync(path.join(fleetRoot, 'dashboard-serve.json')));
      const kept = JSON.parse(fs.readFileSync(path.join(fleetRoot, 'dashboard-serve.json'), 'utf8'));
      assert.equal(kept.pid, holder.pid);
    } finally {
      try {
        holder.kill();
      } catch (_) {
        /* ignore */
      }
    }
  });

  it('/api/spaces reports attached / held-other / not-attached', async () => {
    const homeA = seedSpace(userHome, 'stat-a');
    const homeB = seedSpace(userHome, 'stat-b');
    seedSpace(userHome, 'stat-c');
    // Foreign lease on B (use a live holder pid).
    const holder = spawnHolder();
    fs.writeFileSync(
      schedulerLease.leasePath(homeB),
      schedulerLease.serializeLease({
        pid: holder.pid,
        host: os.hostname(),
        at: new Date().toISOString(),
        meta: { kind: 'loop-scheduler', space: 'stat-b' },
      })
    );
    clearMods();
    const dashboard = require('../lib/dashboard');
    const handle = dashboard.createDashboardServer({
      loopScheduler: true,
      loopSchedulerPollMs: 50,
      spaceSchedulerScanMs: 50,
      spawnLoopResume: () => Promise.resolve({ ok: true }),
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = handle.server.address().port;
    try {
      await poll(() => schedulerLease.readLease(homeA) && schedulerLease.readLease(homeA).ownedByUs);
      const body = (await httpGet(port, '/api/spaces')).body;
      const byName = Object.fromEntries(body.spaces.map((s) => [s.name, s]));
      assert.equal(byName['stat-a'].scheduler.status, 'attached');
      assert.equal(byName['stat-a'].scheduler.attachedHere, true);
      assert.equal(byName['stat-b'].scheduler.status, 'held-other');
      assert.equal(byName['stat-b'].scheduler.holder.pid, holder.pid);
      assert.equal(byName['stat-c'].scheduler.status, 'attached');
      assert.ok(body.scheduler && body.scheduler.spaces);
    } finally {
      await handle.close();
    }
  });
});

