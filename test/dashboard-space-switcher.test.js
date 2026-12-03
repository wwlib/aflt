'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const viewSpace = require('../lib/dashboard-view-space');
const loopLib = require('../lib/loop');

function mkHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-space-sw-'));
}

function seedSessions(home, title, idSuffix) {
  const dir = path.dirname(path.join(home, 'sessions.json'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = idSuffix || title.replace(/\s+/g, '-');
  const session = {
    id: `sess-${id}-000001`,
    title,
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
  return session;
}

function clearDashboardMods() {
  for (const m of [
    '../lib/dashboard',
    '../lib/dashboard-view-space',
    '../lib/loop',
    '../lib/registry',
    '../lib/archive',
    '../lib/purge',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function loadDashboard(fleetHome, userHomeDir) {
  clearDashboardMods();
  process.env.AGENTFLEET_HOME = fleetHome;
  process.env.HOME = userHomeDir || fleetHome;
  delete process.env.AFLT_SPACE;
  return require('../lib/dashboard');
}

function httpGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: pathname, timeout: 8000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

function httpPost(port, pathname, body, token) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Aflt-Action-Token': token,
        },
        timeout: 8000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.end(JSON.stringify(body || {}));
  });
}

describe('dashboard space switcher', () => {
  let userHome;
  let serveHome;
  let otherSpace;
  let otherHome;
  let prevHome;
  let prevAfHome;
  let prevAfltSpace;
  let serverHandle;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    prevAfltSpace = process.env.AFLT_SPACE;
    userHome = mkHome();
    serveHome = path.join(userHome, '.agentfleet');
    fs.mkdirSync(serveHome, { recursive: true, mode: 0o700 });
    otherSpace = 'lab';
    otherHome = path.join(serveHome, 'spaces', otherSpace);
    fs.mkdirSync(otherHome, { recursive: true, mode: 0o700 });
    seedSessions(serveHome, 'serve-only');
    seedSessions(otherHome, 'other-space');
    process.env.HOME = userHome;
    process.env.AGENTFLEET_HOME = serveHome;
    delete process.env.AFLT_SPACE;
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
    clearDashboardMods();
    try {
      fs.rmSync(userHome, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  it('listSpacesForApi lists named spaces only (no (default) / null row)', () => {
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const listed = viewSpace.listSpacesForApi(serveCtx, { host: '127.0.0.1', servePort: 8787 });
    assert.equal(listed.serveSpace, null);
    assert.ok(Array.isArray(listed.spaces));
    assert.equal(listed.spaces.length, 1);
    assert.equal(listed.spaces[0].name, otherSpace);
    assert.equal(listed.spaces[0].serve, false);
    assert.ok(!listed.spaces.some((s) => s.name == null || s.label === '(default)'));
  });

  it('listSpacesForApi / firstNamed / pickViewSpaceName are alphabetical with out-of-order dirs', () => {
    const spaceLib = require('../lib/space');
    const spacesRoot = path.join(userHome, '.agentfleet', 'spaces');
    for (const name of ['zeta', 'mid', 'alpha']) {
      const dir = path.join(spacesRoot, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'config.json'), '{}\n');
    }
    // otherSpace ("lab") already exists from beforeEach.
    const dirs = spaceLib.listNamedSpaceDirs({ spacesRoot });
    assert.deepEqual(
      dirs.map((d) => d.name),
      ['alpha', 'lab', 'mid', 'zeta']
    );
    assert.equal(spaceLib.firstNamedSpaceName({ spacesRoot }), 'alpha');
    assert.equal(viewSpace.firstNamedSpaceName({ spacesRoot }), 'alpha');

    const serveCtx = viewSpace.serveSpaceContext({ name: 'alpha', home: path.join(spacesRoot, 'alpha') });
    const listed = viewSpace.listSpacesForApi(serveCtx, { host: '127.0.0.1', servePort: 18791 });
    assert.deepEqual(
      listed.spaces.map((s) => s.name),
      ['alpha', 'lab', 'mid', 'zeta']
    );
    assert.equal(listed.spaces.find((s) => s.name === 'alpha').serve, true);
    assert.ok(listed.spaces.filter((s) => s.serve).length === 1);

    delete require.cache[require.resolve('../templates/dashboard/dashboard.js')];
    const ui = require('../templates/dashboard/dashboard.js');
    const scrambled = [
      { name: 'zeta', label: 'zeta', serve: false },
      { name: 'mid', label: 'mid', serve: false },
      { name: 'alpha', label: 'alpha', serve: true },
    ];
    assert.equal(ui.pickViewSpaceName(scrambled, null), 'alpha');
    assert.equal(
      ui.pickViewSpaceName(scrambled, { preferServe: true, serveName: 'mid', preferred: null }),
      'mid'
    );
  });

  it('listSpacesForApi includes a symlink-backed named space', () => {
    const spaceLib = require('../lib/space');
    const spacesRoot = path.join(userHome, '.agentfleet', 'spaces');
    const real = fs.mkdtempSync(path.join(userHome, 'symlink-space-'));
    fs.writeFileSync(path.join(real, 'config.json'), JSON.stringify({ dashboard: { port: 8798 } }, null, 2) + '\n');
    const linkName = 'symview';
    fs.symlinkSync(real, path.join(spacesRoot, linkName));
    assert.ok(spaceLib.listNamedSpaceDirs({ spacesRoot }).some((s) => s.name === linkName));

    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const listed = viewSpace.listSpacesForApi(serveCtx, { host: '127.0.0.1', servePort: 8787 });
    assert.ok(listed.spaces.some((s) => s.name === linkName), JSON.stringify(listed.spaces));
    assert.equal(listed.spaces.find((s) => s.name === linkName).serve, false);
    assert.ok(!listed.spaces.some((s) => s.name == null));
  });

  it('listSpacesForApi marks · serving only for a named serve space', () => {
    const serveCtx = viewSpace.serveSpaceContext({ name: otherSpace, home: otherHome });
    const listed = viewSpace.listSpacesForApi(serveCtx, { host: '127.0.0.1', servePort: 8787 });
    assert.equal(listed.serveSpace, otherSpace);
    assert.equal(listed.spaces.length, 1);
    assert.equal(listed.spaces[0].name, otherSpace);
    assert.equal(listed.spaces[0].serve, true);
    assert.ok(!listed.spaces.some((s) => s.name !== otherSpace && s.serve));
  });

  it('ensureViewedSpaceOption keeps ?space= selected when missing from the list', () => {
    delete require.cache[require.resolve('../templates/dashboard/dashboard.js')];
    const ui = require('../templates/dashboard/dashboard.js');
    const rows = [
      { name: null, label: '(default)', serve: true },
      { name: 'lab', label: 'lab', serve: false },
    ];
    const withView = ui.ensureViewedSpaceOption(rows, 'ghost');
    // Legacy (default) row is stripped; ghost is appended.
    assert.equal(withView.length, 2);
    assert.equal(withView[0].name, 'lab');
    assert.equal(withView[1].name, 'ghost');
    assert.equal(withView[1].serve, false);
    assert.equal(ui.ensureViewedSpaceOption(rows, 'lab').length, 1);
    assert.equal(ui.ensureViewedSpaceOption(rows, null).length, 1);
    assert.equal(ui.pickViewSpaceName(rows, '(default)'), 'lab');
    assert.equal(ui.pickViewSpaceName(rows, 'missing'), 'lab');
    assert.equal(ui.pickViewSpaceName([], '(default)'), null);
    // Named serve wins over preferred when preferServe is set (no ?space= path).
    assert.equal(
      ui.pickViewSpaceName(
        [
          { name: 'aaa', label: 'aaa', serve: false },
          { name: 'look', label: 'look', serve: true },
        ],
        { preferServe: true, serveName: 'look', preferred: 'aaa' }
      ),
      'look'
    );
    // No named serve: preferred (localStorage) wins over first-named.
    assert.equal(
      ui.pickViewSpaceName(
        [
          { name: 'aaa', label: 'aaa', serve: false },
          { name: 'look', label: 'look', serve: false },
        ],
        { preferServe: true, serveName: null, preferred: 'look' }
      ),
      'look'
    );
  });

  it('resolveSpaceDashboardLink uses ?space= on same server port', () => {
    fs.writeFileSync(
      path.join(otherHome, 'config.json'),
      JSON.stringify({ dashboard: { port: 8799 } }, null, 2) + '\n'
    );
    const link = viewSpace.resolveSpaceDashboardLink(otherSpace, {
      servePort: 8799,
      bindHost: '127.0.0.1',
      requestHost: 'mini.local',
    });
    assert.equal(link.sameServer, true);
    assert.ok(link.url.includes('?space=lab'));
    assert.ok(link.url.includes('mini.local:8799'));
    assert.ok(!link.url.includes('0.0.0.0'));
  });

  it('resolveSpaceDashboardLink does not advertise a dashboard served on blocked port 8792', () => {
    fs.writeFileSync(
      path.join(otherHome, 'config.json'),
      JSON.stringify({ dashboard: { port: 8792 } }, null, 2) + '\n'
    );
    const blockedServe = viewSpace.resolveSpaceDashboardLink(otherSpace, { servePort: 8792 });
    assert.equal(blockedServe.live, false);
    assert.equal(blockedServe.url, null);
    const recordedOnly = viewSpace.resolveSpaceDashboardLink(otherSpace, {});
    assert.equal(recordedOnly.live, false);
    assert.equal(recordedOnly.url, null);
  });

  it('resolveSpaceDashboardLink uses this process port for ?space= even when recorded port differs', () => {
    fs.writeFileSync(
      path.join(otherHome, 'config.json'),
      JSON.stringify({ dashboard: { port: 8789 } }, null, 2) + '\n'
    );
    const link = viewSpace.resolveSpaceDashboardLink(otherSpace, {
      servePort: 18791,
      bindHost: '127.0.0.1',
      requestHost: '127.0.0.1',
    });
    assert.equal(link.sameServer, true);
    assert.equal(link.live, true);
    assert.equal(link.port, 18791);
    assert.equal(link.url, 'http://127.0.0.1:18791/?space=lab');
  });

  it('collectStateForView reads another space without changing AGENTFLEET_HOME', () => {
    const dashboard = loadDashboard(serveHome, userHome);
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const view = { name: otherSpace, home: otherHome };
    const before = process.env.AGENTFLEET_HOME;
    const state = viewSpace.collectStateForView(view, serveCtx, dashboard.collectState, {
      captureTurns: false,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
      servePort: 8788,
    });
    assert.equal(process.env.AGENTFLEET_HOME, before);
    assert.equal(state.space, otherSpace);
    const titles = (state.sessions || []).map((s) => s.title);
    assert.ok(titles.includes('other-space'));
    assert.ok(!titles.includes('serve-only'));
    assert.equal(state.dashboard.viewOnly, true);
    assert.equal(state.dashboard.schedulerHere, false);
    assert.equal(state.dashboard.serveSpace, null);
    assert.equal(state.dashboard.viewSpace, otherSpace);
  });

  it('?space= returns that space; absent param returns the first named space', async () => {
    const dashboard = loadDashboard(serveHome, userHome);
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

    const other = await httpGet(port, `/api/state?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`);
    assert.equal(other.status, 200);
    assert.equal(other.body.space, otherSpace);
    assert.equal(other.body.dashboard.viewSpace, otherSpace);
    assert.equal(other.body.dashboard.viewOnly, true);
    assert.equal(other.body.dashboard.schedulerHere, false);

    const absent = await httpGet(port, '/api/state');
    assert.equal(absent.status, 200);
    assert.equal(absent.body.space, otherSpace);
    assert.equal(absent.body.dashboard.viewSpace, otherSpace);
    assert.ok((absent.body.sessions || []).some((s) => s.title === 'other-space'));
    assert.ok(!(absent.body.sessions || []).some((s) => s.title === 'serve-only'));
    assert.ok(!absent.body.dashboard.spaces.some((s) => s.name == null || s.label === '(default)'));

    const spacesApi = await httpGet(port, '/api/spaces');
    assert.equal(spacesApi.status, 200);
    assert.ok(!spacesApi.body.spaces.some((s) => s.name == null || s.label === '(default)'));
  });

  it('empty spaces dir does not present the default home as a space', async () => {
    const emptyUser = mkHome();
    const emptyServe = path.join(emptyUser, '.agentfleet');
    fs.mkdirSync(path.join(emptyServe, 'spaces'), { recursive: true, mode: 0o700 });
    seedSessions(emptyServe, 'root-only');
    const prevHome = process.env.HOME;
    const prevAf = process.env.AGENTFLEET_HOME;
    process.env.HOME = emptyUser;
    process.env.AGENTFLEET_HOME = emptyServe;
    delete process.env.AFLT_SPACE;
    try {
      const dashboard = loadDashboard(emptyServe, emptyUser);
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
      const state = await httpGet(port, '/api/state');
      assert.equal(state.status, 200);
      assert.equal(state.body.noSpaces, true);
      assert.equal(state.body.dashboard.noSpaces, true);
      assert.equal(state.body.dashboard.viewSpace, null);
      assert.deepEqual(state.body.dashboard.spaces, []);
      assert.equal((state.body.sessions || []).length, 0);
      assert.ok(!(state.body.sessions || []).some((s) => s.title === 'root-only'));

      const spacesApi = await httpGet(port, '/api/spaces');
      assert.equal(spacesApi.body.spaces.length, 0);
    } finally {
      process.env.HOME = prevHome;
      process.env.AGENTFLEET_HOME = prevAf;
      try {
        fs.rmSync(emptyUser, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    }
  });

  it('viewSpaceFromRequest / resolveViewSpaceName ignore default-like picks', () => {
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const uMissing = new URL('http://127.0.0.1/');
    const resolved = viewSpace.viewSpaceFromRequest(uMissing, serveCtx);
    assert.equal(resolved.name, otherSpace);
    assert.equal(resolved.empty, false);

    const uDefault = new URL('http://127.0.0.1/?space=(default)');
    const fromDefault = viewSpace.viewSpaceFromRequest(uDefault, serveCtx);
    assert.equal(fromDefault.name, otherSpace);

    assert.equal(viewSpace.resolveViewSpaceName('(default)'), otherSpace);
    assert.equal(viewSpace.resolveViewSpaceName(''), otherSpace);
    assert.equal(viewSpace.resolveViewSpaceName(otherSpace), otherSpace);
    assert.equal(viewSpace.isDefaultLikeSpaceName('(default)'), true);
  });

  it('absent ?space= prefers named serve space over first-named', async () => {
    // Create an alphabetically-earlier space so "first named" ≠ serve space.
    const earlyHome = path.join(serveHome, 'spaces', 'aaa');
    fs.mkdirSync(earlyHome, { recursive: true, mode: 0o700 });
    seedSessions(earlyHome, 'early-space');

    const serveCtx = viewSpace.serveSpaceContext({ name: otherSpace, home: otherHome });
    const u = new URL('http://127.0.0.1/');
    const resolved = viewSpace.viewSpaceFromRequest(u, serveCtx);
    assert.equal(resolved.name, otherSpace);
    assert.equal(resolved.empty, false);
    assert.equal(
      viewSpace.resolveViewSpaceName('aaa', { preferServe: true, serveName: otherSpace }),
      otherSpace
    );

    // Simulate `aflt --space lab dashboard --serve` (named serve home).
    process.env.HOME = userHome;
    process.env.AGENTFLEET_HOME = otherHome;
    process.env.AFLT_SPACE = otherSpace;
    clearDashboardMods();
    const util = require('../lib/util');
    util.resetSpaceSelection();
    util.applySpaceSelection({ env: process.env });
    const dash = require('../lib/dashboard');
    serverHandle = dash.createDashboardServer({
      port: 0,
      loopScheduler: true,
      loopSchedulerHandle: {
        tick: () => Promise.resolve(),
        getStatus: () => ({ runners: [], closed: false, pollMs: 1000 }),
        isRunning: () => false,
        stop: () => Promise.resolve(),
      },
      loopSchedulerPollMs: 60000,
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
    assert.equal(absent.body.dashboard.serveSpace, otherSpace);
    assert.equal(absent.body.dashboard.viewSpace, otherSpace);
    assert.equal(absent.body.space, otherSpace);
    assert.equal(absent.body.dashboard.schedulerHere, true);
    assert.ok((absent.body.sessions || []).some((s) => s.title === 'other-space'));
    util.resetSpaceSelection();
    delete process.env.AFLT_SPACE;
  });

  it('writes archive to viewed space without changing process.env', async () => {
    const dashboard = loadDashboard(serveHome, userHome);
    const envBefore = process.env.AGENTFLEET_HOME;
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
    const tokenRes = await httpGet(port, `/api/state?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`);
    const token = tokenRes.body.actions.actionToken;
    assert.ok(token);

    const res = await httpPost(
      port,
      `/api/session/archive?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`,
      { id: 'sess-other-space-000001' },
      token
    );
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.viewWrite.schedulerHere, false);
    assert.equal(process.env.AGENTFLEET_HOME, envBefore);

    const otherRegistry = JSON.parse(fs.readFileSync(path.join(otherHome, 'sessions.json'), 'utf8'));
    assert.ok(otherRegistry.sessions[0].archived);
    const serveRegistry = JSON.parse(fs.readFileSync(path.join(serveHome, 'sessions.json'), 'utf8'));
    assert.ok(!serveRegistry.sessions[0].archived);
  });

  it('cross-space read before a per-space scheduler is attached reports schedulerHere false', async () => {
    const dashboard = loadDashboard(serveHome, userHome);
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: true,
      loopSchedulerHandle: {
        tick: () => Promise.resolve(),
        getStatus: () => ({ runners: [], closed: false, pollMs: 1000 }),
        isRunning: () => false,
        stop: () => Promise.resolve(),
      },
      loopSchedulerPollMs: 60000,
      captureTurns: false,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = serverHandle.server.address().port;
    const other = await httpGet(port, `/api/state?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`);
    assert.equal(other.status, 200);
    assert.equal(other.body.dashboard.schedulerHere, false);
    assert.match(other.body.dashboard.schedulerNotice, /not running for this space/);
  });

  it('loop resume in viewed space does not tick serve scheduler', async () => {
    const loopName = 'viewed-loop';
    fs.mkdirSync(path.join(otherHome, 'loops', loopName), { recursive: true });
    fs.writeFileSync(
      path.join(otherHome, 'loops', loopName, 'state.json'),
      JSON.stringify(
        {
          name: loopName,
          status: 'paused',
          active: false,
          phaseId: 'm0',
          phaseIndex: 0,
          attempt: 1,
          step: 'run',
          runsUsed: 0,
          phases: { m0: { id: 'm0' } },
          definition: { name: loopName, phases: [{ id: 'm0' }] },
          pauseRequested: false,
          stopRequested: false,
        },
        null,
        2
      ) + '\n'
    );

    const tickCalls = [];
    const spawned = [];
    const dashboard = loadDashboard(serveHome, userHome);
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: true,
      loopSchedulerHandle: {
        tick: () => {
          tickCalls.push('tick');
          return Promise.resolve();
        },
        getStatus: () => ({ runners: [], closed: false, pollMs: 1000 }),
        isRunning: () => false,
        stop: () => Promise.resolve(),
      },
      loopSchedulerPollMs: 60000,
      spawnLoopResume: (name, o) => {
        spawned.push({ name, home: o.home, space: o.space, envHome: o.env.AGENTFLEET_HOME });
        return Promise.resolve({ ok: true, code: 0 });
      },
      captureTurns: false,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = serverHandle.server.address().port;
    const tokenRes = await httpGet(port, `/api/state?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`);
    const token = tokenRes.body.actions.actionToken;

    const res = await httpPost(
      port,
      `/api/loops/${loopName}/resume?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`,
      { force: true },
      token
    );
    assert.equal(res.status, 200);
    assert.equal(tickCalls.length, 0);
    assert.equal(res.body.viewWrite.schedulerHere, true);
    const st = loopLib.loadStateFromHome(otherHome, loopName);
    assert.equal(st.active, true);
    assert.equal(st.status, 'pending');
    for (let i = 0; i < 50 && !spawned.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(spawned, [
      { name: loopName, home: path.resolve(otherHome), space: otherSpace, envHome: path.resolve(otherHome) },
    ]);
    assert.ok(!fs.existsSync(path.join(serveHome, 'loops', loopName)));
  });

  it('spaceChildEnv points a child at the viewed space and drops session identity', () => {
    const runner = require('../lib/loop-space-runner');
    const prev = { id: process.env.AGENTFLEET_ID, reg: process.env.AGENTFLEET_REGISTRY };
    process.env.AGENTFLEET_ID = 'parent-session';
    process.env.AGENTFLEET_REGISTRY = path.join(serveHome, 'sessions.json');
    try {
      const env = runner.spaceChildEnv(otherHome, otherSpace);
      assert.equal(env.AGENTFLEET_HOME, path.resolve(otherHome));
      assert.equal(env.AFLT_SPACE, otherSpace);
      assert.equal(env.AGENTFLEET_ID, undefined);
      assert.equal(env.AGENTFLEET_REGISTRY, undefined);
    } finally {
      if (prev.id === undefined) delete process.env.AGENTFLEET_ID;
      else process.env.AGENTFLEET_ID = prev.id;
      if (prev.reg === undefined) delete process.env.AGENTFLEET_REGISTRY;
      else process.env.AGENTFLEET_REGISTRY = prev.reg;
    }
  });

  it('GET /api/spaces lists spaces', async () => {
    const dashboard = loadDashboard(serveHome, userHome);
    serverHandle = dashboard.createDashboardServer({
      port: 0,
      loopScheduler: false,
      captureTurns: false,
    });
    await new Promise((resolve, reject) => {
      serverHandle.server.once('error', reject);
      serverHandle.server.listen(0, '127.0.0.1', resolve);
    });
    const port = serverHandle.server.address().port;
    const res = await httpGet(port, '/api/spaces');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body.spaces), JSON.stringify(res.body));
    assert.ok(res.body.spaces.some((s) => s && s.name === otherSpace), JSON.stringify(res.body.spaces));
  });

  it('Making of and History read runs/ from the viewed space, not the serve home', async () => {
    const sessionId = 'viewed-sess-mo-hist-001';
    const call = {
      v: 1,
      phase: null,
      index: 1,
      timestamp: '2026-12-01T15:00:00.000Z',
      engine: 'cursor',
      model: 'Auto',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      input: [{ type: 'user', text: 'Reply with pong' }],
      output: { text: 'pong', reasoning: '', reasoningEncrypted: false, toolRequests: [] },
      toolCalls: [],
      tokens: { in: 12, out: 4 },
      cost: null,
      costBasis: null,
    };
    const turn = {
      v: 1,
      sessionId,
      engine: 'cursor',
      at: '2026-12-01T15:00:01.000Z',
      prompt: 'Reply with pong',
      reply: 'pong',
      usage: { totalInput: 12, inputTokens: 12, outputTokens: 4, model: 'Auto', accuracy: 'reported' },
    };
    const runDirB = path.join(otherHome, 'runs', sessionId);
    fs.mkdirSync(runDirB, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(runDirB, 'calls.jsonl'), JSON.stringify(call) + '\n', { mode: 0o600 });
    fs.writeFileSync(path.join(runDirB, 'turns.jsonl'), JSON.stringify(turn) + '\n', { mode: 0o600 });
    fs.writeFileSync(
      path.join(runDirB, 'usage-summary.json'),
      JSON.stringify({
        v: 1,
        totalInput: 12,
        outputTokens: 4,
        totalTokens: 16,
        accuracy: 'reported',
        cli: 'cursor',
      }) + '\n',
      { mode: 0o600 }
    );
    fs.writeFileSync(
      path.join(otherHome, 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [
            {
              id: sessionId,
              title: 'viewed-making-of',
              project: 'viewed-proj',
              chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
              cwd: otherHome,
              engine: 'cursor',
              status: 'done',
              created: '2026-12-01T14:00:00.000Z',
              lastUsed: '2026-12-01T15:00:02.000Z',
            },
          ],
        },
        null,
        2
      ) + '\n',
      { mode: 0o600 }
    );

    const dashboard = loadDashboard(serveHome, userHome);
    assert.equal(process.env.AGENTFLEET_HOME, serveHome);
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
    const spaceQ = `${viewSpace.VIEW_SPACE_QUERY}=${encodeURIComponent(otherSpace)}`;

    const withSpace = await new Promise((resolve, reject) => {
      http
        .get(
          {
            hostname: '127.0.0.1',
            port,
            path: `/making-of/session/${sessionId}.json?${spaceQ}`,
            timeout: 8000,
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              resolve({
                status: res.statusCode,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'),
              });
            });
          }
        )
        .on('error', reject);
    });
    assert.equal(withSpace.status, 200, JSON.stringify(withSpace.body));
    assert.ok(withSpace.body.totals && withSpace.body.totals.calls > 0, JSON.stringify(withSpace.body.totals));
    assert.equal(withSpace.body.calls.length, 1);
    assert.match(withSpace.body.calls[0].output.text, /pong/);
    assert.equal(process.env.AGENTFLEET_HOME, serveHome);

    const withoutSpace = await new Promise((resolve, reject) => {
      http
        .get(
          { hostname: '127.0.0.1', port, path: `/making-of/session/${sessionId}.json`, timeout: 8000 },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
              let body = Buffer.concat(chunks).toString('utf8');
              try {
                body = JSON.parse(body || '{}');
              } catch (_) {
                /* plain 404 text */
              }
              resolve({ status: res.statusCode, body });
            });
          }
        )
        .on('error', reject);
    });
    // Absent ?space= resolves to the first named space (lab here), not the serve home.
    assert.equal(withoutSpace.status, 200, JSON.stringify(withoutSpace.body));
    assert.ok(withoutSpace.body.totals && withoutSpace.body.totals.calls > 0, JSON.stringify(withoutSpace.body.totals));

    const histWith = await httpGet(port, `/api/history?${spaceQ}&session=${encodeURIComponent(sessionId)}`);
    assert.equal(histWith.status, 200, JSON.stringify(histWith.body));
    assert.ok(Array.isArray(histWith.body.history) && histWith.body.history.length > 0, JSON.stringify(histWith.body));
    assert.ok(
      histWith.body.history.some((e) => e && (e.prompt === 'Reply with pong' || e.reply === 'pong')),
      JSON.stringify(histWith.body.history)
    );
    assert.ok(histWith.body.leftOff, JSON.stringify(histWith.body));
    assert.ok(histWith.body.leftOff.lastPrompt, JSON.stringify(histWith.body.leftOff));
    assert.match(histWith.body.leftOff.lastPrompt.text || '', /Reply with pong/);
    assert.ok(histWith.body.leftOff.lastResponse, JSON.stringify(histWith.body.leftOff));
    assert.match(histWith.body.leftOff.lastResponse.text || '', /pong/);
    assert.equal(histWith.body.leftOff.lastResponse.pending, false);
    assert.equal(process.env.AGENTFLEET_HOME, serveHome);

    const histWithout = await httpGet(port, `/api/history?session=${encodeURIComponent(sessionId)}`);
    assert.equal(histWithout.status, 200);
    assert.ok((histWithout.body.history || []).length > 0, JSON.stringify(histWithout.body));
    assert.ok(histWithout.body.leftOff && histWithout.body.leftOff.lastPrompt);
  });
});
