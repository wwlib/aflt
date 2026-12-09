'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function clearMods() {
  for (const m of [
    '../lib/dashboard',
    '../lib/dashboard-view-space',
    '../lib/fleet-snapshot',
    '../lib/loop',
    '../lib/loop-runner-ensure',
    '../lib/registry',
    '../lib/util',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function request(port, method, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) headers['X-Aflt-Action-Token'] = token;
    const req = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : {} });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.end(payload || undefined);
  });
}

function writeLoopState(home, name, extra = {}) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true });
  const state = {
    name,
    status: 'paused',
    active: false,
    phaseId: 'm0',
    phaseIndex: 0,
    attempt: 1,
    step: 'run',
    runsUsed: 0,
    phases: { m0: { id: 'm0', status: 'pending' } },
    definition: { name, engine: 'cursor', phases: [{ id: 'm0', prompt: 'x', eval: { command: ['true'] } }] },
    pauseRequested: false,
    stopRequested: false,
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  return state;
}

describe('dashboard is only a viewer', () => {
  let userHome;
  let spaceHome;
  const spaceName = 'viewer';
  let prev;
  let handle;
  let ensureCalls;

  beforeEach(() => {
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-viewer-'));
    const fleetRoot = path.join(userHome, '.agentfleet');
    spaceHome = path.join(fleetRoot, 'spaces', spaceName);
    fs.mkdirSync(spaceHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(spaceHome, 'sessions.json'), JSON.stringify({ version: 1, sessions: [] }) + '\n');
    process.env.HOME = userHome;
    process.env.AGENTFLEET_HOME = fleetRoot;
    ensureCalls = [];
    handle = null;
  });

  afterEach(async () => {
    if (handle) await handle.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(userHome, { recursive: true, force: true });
    clearMods();
  });

  async function start(extra = {}) {
    clearMods();
    const dashboard = require('../lib/dashboard');
    handle = dashboard.createDashboardServer({
      port: 0,
      captureTurns: false,
      sseIntervalMs: 60_000,
      registryPollMs: 60_000,
      loopSchedulerPollMs: 60_000,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
      ensureLoopRunner: (name, o) => {
        ensureCalls.push({ name, home: o.home, space: o.space, force: Boolean(o.force) });
        return { ok: true, started: true, pid: 4242 };
      },
      ...extra,
    });
    await new Promise((resolve, reject) => {
      handle.server.once('error', reject);
      handle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = handle.server.address().port;
    const q = (p) => `${p}${p.includes('?') ? '&' : '?'}space=${spaceName}`;
    const state = await request(port, 'GET', q('/api/state'));
    return { port, q, token: state.body.actions.actionToken, state: state.body };
  }

  it('does not start or restart loops by default', async () => {
    writeLoopState(spaceHome, 'idle-loop', { status: 'pending', active: true });
    const spawned = [];
    const { port, q } = await start({
      spawnLoopResume: (name) => {
        spawned.push(name);
        return Promise.resolve({ ok: true, code: 0 });
      },
    });
    assert.equal(handle.loopScheduler, null);
    assert.equal(handle.spaceSchedulers.size, 0);
    assert.ok(!fs.existsSync(path.join(spaceHome, 'scheduler.lease')));
    const loops = await request(port, 'GET', q('/api/loops'));
    assert.equal(loops.status, 200);
    assert.ok(loops.body.loops.some((l) => l.name === 'idle-loop'));
    assert.deepEqual(spawned, []);
    assert.deepEqual(ensureCalls, []);
  });

  it('space picker and state carry no loop-starter fields', async () => {
    const { port, q, state } = await start();
    const keys = (o) => Object.keys(o || {}).filter((k) => /scheduler/i.test(k));
    assert.deepEqual(keys(state.dashboard), []);
    const spaces = await request(port, 'GET', '/api/spaces');
    assert.deepEqual(keys(spaces.body), []);
    for (const row of spaces.body.spaces) assert.deepEqual(keys(row), [], row.name);
    const loops = await request(port, 'GET', q('/api/loops'));
    assert.deepEqual(keys(loops.body), []);
  });

  it('approve releases the wait and starts a background runner in the viewed space', async () => {
    writeLoopState(spaceHome, 'gated', {
      status: 'waiting',
      gate: { phaseId: 'm0', waiting: true },
    });
    const { port, q, token } = await start();
    const res = await request(port, 'POST', q('/api/loops/gated/approve'), {}, token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'pending');
    assert.deepEqual(res.body.runner, { ok: true, started: true, pid: 4242 });
    assert.deepEqual(ensureCalls, [{ name: 'gated', home: spaceHome, space: spaceName, force: false }]);
  });

  it('resume and retry start a runner; pause and stop do not', async () => {
    writeLoopState(spaceHome, 'paused-loop');
    writeLoopState(spaceHome, 'failed-loop', {
      status: 'failed',
      phases: { m0: { id: 'm0', status: 'failed' } },
      error: 'eval failed',
    });
    const { port, q, token } = await start();

    const resumed = await request(port, 'POST', q('/api/loops/paused-loop/resume'), { force: true }, token);
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.ok(resumed.body.runner);
    assert.deepEqual(ensureCalls.map((c) => [c.name, c.force]), [['paused-loop', true]]);

    const retried = await request(port, 'POST', q('/api/loops/failed-loop/retry'), {}, token);
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.ok(retried.body.runner);
    assert.deepEqual(ensureCalls.map((c) => c.name), ['paused-loop', 'failed-loop']);

    const paused = await request(port, 'POST', q('/api/loops/paused-loop/pause'), {}, token);
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    const stopped = await request(port, 'POST', q('/api/loops/paused-loop/stop'), {}, token);
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
    assert.equal(ensureCalls.length, 2);
  });

  it('a real runner start launches `aflt loop resume <name>` for the viewed space', async () => {
    writeLoopState(spaceHome, 'real-start');
    const launches = [];
    const { port, q, token } = await start({
      ensureLoopRunner: undefined,
      spawnLoopRunner: (cmd, args, o) => {
        launches.push({ args, home: o.env.AGENTFLEET_HOME });
        return { pid: 31337, unref() {}, on() {} };
      },
    });
    const res = await request(port, 'POST', q('/api/loops/real-start/resume'), { force: true }, token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.runner.started, true);
    assert.equal(launches.length, 1);
    assert.deepEqual(launches[0].args.slice(1, 6), ['--space', 'viewer', 'loop', 'resume', 'real-start']);
    assert.equal(path.resolve(launches[0].home), path.resolve(spaceHome));
  });

  it('model action checks through the loop library and reports a rejected id', async () => {
    writeLoopState(spaceHome, 'model-loop');
    const modelCalls = [];
    const { port, q, token } = await start({
      loopModel: async (name, patch, o) => {
        modelCalls.push({ name, patch, noCheck: o.noCheck, home: o.home });
        if (patch.model === 'nope') return { ok: false, error: 'unknown model nope', suggestion: 'auto', check: { ok: false } };
        return { ok: true, status: 'paused', model: patch.model };
      },
    });
    const missing = await request(port, 'POST', q('/api/loops/model-loop/model'), {}, token);
    assert.equal(missing.status, 400);
    assert.equal(modelCalls.length, 0);

    const ok = await request(port, 'POST', q('/api/loops/model-loop/model'), { model: 'auto', phaseId: 'm0' }, token);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.model, 'auto');
    assert.deepEqual(modelCalls[0], {
      name: 'model-loop',
      patch: { model: 'auto', phaseId: 'm0' },
      noCheck: false,
      home: spaceHome,
    });

    const bad = await request(port, 'POST', q('/api/loops/model-loop/model'), { model: 'nope' }, token);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.suggestion, 'auto');
    assert.deepEqual(ensureCalls, []);
  });
});

describe('fleet snapshot and Herdr focus live outside the dashboard', () => {
  it('lib/interactive never loads lib/dashboard.js', () => {
    const script = `
      const fs = require('fs'), path = require('path');
      const skip = new Set(['collector-worker.js', 'session-worker.js']);
      const files = [];
      (function walk(d) {
        for (const f of fs.readdirSync(d)) {
          const p = path.join(d, f);
          if (fs.statSync(p).isDirectory()) walk(p);
          else if (f.endsWith('.js') && !skip.has(f)) files.push(p);
        }
      })(path.join(${JSON.stringify(ROOT)}, 'lib', 'interactive'));
      for (const f of files) require(f);
      const loaded = Object.keys(require.cache).filter((k) => /lib[\\\\/]dashboard(\\.js|-)/.test(k));
      process.stdout.write(JSON.stringify({ count: files.length, loaded }));
    `;
    const out = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      env: { ...process.env, AGENTFLEET_TEST_HERMETIC: '1' },
    });
    assert.equal(out.status, 0, out.stderr);
    const parsed = JSON.parse(out.stdout);
    assert.ok(parsed.count > 10);
    assert.deepEqual(parsed.loaded, []);
    for (const worker of ['collector-worker.js', 'actions.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'lib', 'interactive', worker), 'utf8');
      assert.doesNotMatch(src, /require\([^)]*dashboard/, worker);
    }
  });

  it('collectState comes from fleet-snapshot; the dashboard re-exports it', () => {
    const snapshot = require('../lib/fleet-snapshot');
    const dashboard = require('../lib/dashboard');
    assert.equal(typeof snapshot.collectState, 'function');
    assert.equal(dashboard.collectState, snapshot.collectState);
    assert.equal(dashboard.aggregateDashboard, snapshot.aggregateDashboard);
  });

  it('focusHerdrSession lives in the Herdr module', async () => {
    const herdr = require('../lib/herdr');
    const dashboard = require('../lib/dashboard');
    assert.equal(dashboard.focusHerdrSession, herdr.focusHerdrSession);
    await assert.rejects(
      herdr.focusHerdrSession(
        { id: 's1', title: 't', herdr: { name: 'missing-pane' } },
        { fetchHerdrTerminals: () => ({ ok: true, terminals: [] }), runApp: async () => {}, raiseApp: async () => {} }
      ),
      /No unique live Herdr terminal/
    );
  });

  it('no loop module depends on the dashboard', () => {
    const libDir = path.join(ROOT, 'lib');
    const loopFiles = fs.readdirSync(libDir).filter((f) => /^loop.*\.js$/.test(f));
    assert.ok(loopFiles.includes('loop.js'));
    for (const f of loopFiles) {
      const src = fs.readFileSync(path.join(libDir, f), 'utf8');
      assert.doesNotMatch(src, /require\(['"]\.\/(dashboard|dashboard-[\w-]+|scheduler-lease)['"]\)/, f);
    }
  });
});

describe('loop root shows as a group of its steps', () => {
  const now = '2026-12-06T12:00:00.000Z';
  const base = { cwd: '/tmp', engine: 'cursor', created: now, lastUsed: now, status: 'active', chatId: 'x' };
  const root = { ...base, id: 'root1', title: 'loop-demo', kind: 'loop', loopName: 'demo', role: 'master', chatId: 'loop-1' };

  function aggregate(sessions, rootAct) {
    const snapshot = require('../lib/fleet-snapshot');
    return snapshot.aggregateDashboard({
      now,
      isAlive: (pid) => pid === 999,
      sessions,
      loopRootActivityById: { root1: rootAct },
    });
  }

  it('a working step makes the group working even when the loop record says idle', () => {
    const out = aggregate(
      [root, { ...base, id: 'ph1', title: 'demo-m0', parent: 'root1', role: 'worker', runPid: 999, workerStatus: 'running' }],
      { displayState: 'idle', activityState: 'idle' }
    );
    const view = out.sessions.find((s) => s.id === 'root1');
    assert.equal(view.group, 'loop');
    assert.equal(view.phaseCount, 1);
    assert.equal(view.activityState, 'working');
    assert.match(JSON.stringify(out.historyTree), /"group":"loop"/);
  });

  it('no live steps and no live runner stays idle (never working)', () => {
    const out = aggregate(
      [root, { ...base, id: 'ph1', title: 'demo-m0', parent: 'root1', role: 'worker', workerStatus: 'done', status: 'done' }],
      { displayState: 'idle', activityState: 'idle' }
    );
    const view = out.sessions.find((s) => s.id === 'root1');
    assert.notEqual(view.activityState, 'working');
  });

  it('applyLoopGroupStates: waiting step wins; finished or failed loops keep their state', () => {
    const { applyLoopGroupStates } = require('../lib/fleet-snapshot');
    const views = [
      { id: 'r', loopName: 'a', displayState: 'idle', activityState: 'idle' },
      { id: 'p1', parent: 'r', displayState: 'running', activityState: 'working' },
      { id: 'p2', parent: 'r', displayState: 'idle', activityState: 'waiting', awaitingInput: true },
      { id: 'done', loopName: 'b', displayState: 'completed', activityState: 'completed' },
      { id: 'p3', parent: 'done', displayState: 'running', activityState: 'working' },
      { id: 'bad', loopName: 'c', displayState: 'failed', activityState: 'failed' },
      { id: 'p4', parent: 'bad', displayState: 'running', activityState: 'working' },
    ];
    applyLoopGroupStates(views);
    const by = Object.fromEntries(views.map((v) => [v.id, v]));
    assert.equal(by.r.activityState, 'waiting');
    assert.equal(by.r.phaseCount, 2);
    assert.equal(by.done.activityState, 'completed');
    assert.equal(by.bad.activityState, 'failed');
    assert.equal(by.p1.group, undefined);
  });
});

describe('dashboard text and CLI', () => {
  it('dashboard page has no scheduler words', () => {
    const dir = path.join(ROOT, 'templates', 'dashboard');
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.doesNotMatch(html, /schedul/i);
    const js = fs.readFileSync(path.join(dir, 'dashboard.js'), 'utf8');
    const literals = js.match(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g) || [];
    const bad = literals.filter((s) => /schedul/i.test(s));
    assert.deepEqual(bad, []);
  });

  it('--run-loops conflicts with --snapshot and is documented as going away', () => {
    const bin = path.join(ROOT, 'bin', 'af.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-viewer-cli-'));
    try {
      const env = { ...process.env, HOME: tmp, AGENTFLEET_HOME: path.join(tmp, '.agentfleet'), AGENTFLEET_TEST_HERMETIC: '1' };
      const help = spawnSync(process.execPath, [bin, 'dashboard', '--help'], { encoding: 'utf8', env, timeout: 15000 });
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /--run-loops/);
      assert.match(help.stdout, /deprecated/i);
      const snap = path.join(tmp, 'snap.svg');
      const bad = spawnSync(process.execPath, [bin, 'dashboard', '--snapshot', snap, '--run-loops'], {
        encoding: 'utf8',
        env,
        timeout: 15000,
      });
      assert.equal(bad.signal, null, 'dashboard must exit on its own');
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /--snapshot/);
      assert.equal(fs.existsSync(snap), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
