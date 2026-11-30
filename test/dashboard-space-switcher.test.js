'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const viewSpace = require('../lib/dashboard-view-space');

function mkHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-space-sw-'));
}

function seedSessions(home, title) {
  const dir = path.dirname(path.join(home, 'sessions.json'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const session = {
    id: `sess-${title}-000001`,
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
  for (const m of ['../lib/dashboard', '../lib/dashboard-view-space', '../lib/loop', '../lib/registry']) {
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
    clearDashboardMods();
    try {
      fs.rmSync(userHome, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  it('listSpacesForApi includes default and named spaces', () => {
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const listed = viewSpace.listSpacesForApi(serveCtx, { host: '127.0.0.1' });
    assert.equal(listed.serveSpace, null);
    assert.ok(Array.isArray(listed.spaces));
    assert.equal(listed.spaces.length, 2);
    assert.equal(listed.spaces[0].label, '(default)');
    assert.equal(listed.spaces[1].name, otherSpace);
  });

  it('collectStateForView reads another space without changing AGENTFLEET_HOME', () => {
    const dashboard = loadDashboard(serveHome, userHome);
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: serveHome });
    const view = { name: otherSpace, home: otherHome };
    const before = process.env.AGENTFLEET_HOME;
    const state = viewSpace.collectStateForView(view, serveCtx, dashboard.collectState, {
      captureTurns: false,
      herdrFetch: { ok: false, terminals: [], checkedAt: new Date().toISOString() },
    });
    assert.equal(process.env.AGENTFLEET_HOME, before);
    assert.equal(state.space, otherSpace);
    const titles = (state.sessions || []).map((s) => s.title);
    assert.ok(titles.includes('other-space'));
    assert.ok(!titles.includes('serve-only'));
    assert.equal(state.dashboard.viewOnly, true);
    assert.equal(state.dashboard.serveSpace, null);
    assert.equal(state.dashboard.viewSpace, otherSpace);
  });

  it('?space= returns foreign state and absent param returns serve state', async () => {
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
    assert.equal(other.body.dashboard.viewOnly, true);

    const serve = await httpGet(port, '/api/state');
    assert.equal(serve.status, 200);
    assert.equal(serve.body.space, null);
    assert.equal(serve.body.dashboard.viewOnly, false);
    assert.ok((serve.body.sessions || []).some((s) => s.title === 'serve-only'));
  });

  it('rejects write actions while viewing another space', async () => {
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
    const tokenRes = await httpGet(port, '/api/state');
    const token = tokenRes.body.actions.actionToken;
    assert.ok(token);

    const res = await httpPost(
      port,
      `/api/session/archive?${viewSpace.VIEW_SPACE_QUERY}=${otherSpace}`,
      { id: 'sess-other-space-000001' },
      token
    );
    assert.equal(res.status, 403);
    assert.equal(res.body.code, viewSpace.FOREIGN_WRITE_CODE);
    assert.ok(res.body.dashboardUrl);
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
});