'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

function clearMods() {
  for (const m of ['../lib/making-of', '../lib/dashboard', '../lib/util', '../lib/registry']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

describe('making-of ?space= links and 404 space name', () => {
  let home;
  let prevHome;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mo-space-'));
    prevHome = process.env.AGENTFLEET_HOME;
    process.env.AGENTFLEET_HOME = home;
    fs.mkdirSync(path.join(home, 'runs'), { recursive: true });
    fs.mkdirSync(path.join(home, 'loops'), { recursive: true });
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevHome;
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('withSpaceQuery appends space', () => {
    const mo = require('../lib/making-of');
    assert.equal(mo.withSpaceQuery('/making-of/demo', 'spacey'), '/making-of/demo?space=spacey');
    assert.equal(
      mo.withSpaceQuery('/making-of/demo/file?path=%2Ftmp%2Fa', 'spacey'),
      '/making-of/demo/file?path=%2Ftmp%2Fa&space=spacey'
    );
  });

  it('session and loop links carry ?space=; unknown session names the space', async () => {
    const sessionId = 'loop-init-retro-rpg-e6e2c6';
    const run = path.join(home, 'runs', sessionId);
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(
      path.join(run, 'calls.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        model: 'auto',
        input: { text: 'hi' },
        output: { text: 'yo' },
        toolCalls: [],
        tokens: null,
        cost: null,
      }) + '\n'
    );
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: sessionId,
            title: 'init',
            engine: 'cursor',
            status: 'done',
            cwd: home,
          },
        ],
      }) + '\n'
    );

    const mo = require('../lib/making-of');
    let body404 = '';
    const res404 = {
      writeHead() {},
      setHeader() {},
      end(b) {
        body404 = String(b);
      },
    };
    mo.handleMakingOfRequest(
      { method: 'GET', url: `/making-of/session/missing-zzzz?space=spacey` },
      res404,
      '/making-of/session/missing-zzzz',
      { fleetHome: home, space: 'spacey' }
    );
    assert.match(body404, /Unknown session: missing-zzzz/);
    assert.match(body404, /space "spacey"/);

    let jsonBody = '';
    const resOk = {
      writeHead() {},
      setHeader() {},
      end(b) {
        jsonBody = String(b);
      },
    };
    mo.handleMakingOfRequest(
      { method: 'GET', url: `/making-of/session/${sessionId}.json?space=retro-rpg` },
      resOk,
      `/making-of/session/${sessionId}.json`,
      { fleetHome: home, space: 'retro-rpg' }
    );
    const data = JSON.parse(jsonBody);
    assert.match(data.links.fileBase, /space=retro-rpg/);
    assert.match(data.links.fileBase, /path=$/);
    assert.equal(data.links.diffSuffix, '?space=retro-rpg');
    assert.match(data.links.back, /space=retro-rpg/);

    // Wrong space name in 404 when session missing from that home
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mo-other-'));
    try {
      let wrong = '';
      const resWrong = {
        writeHead() {},
        setHeader() {},
        end(b) {
          wrong = String(b);
        },
      };
      mo.handleMakingOfRequest(
        { method: 'GET', url: `/making-of/session/${sessionId}/file?path=/tmp/x&space=spacey` },
        resWrong,
        `/making-of/session/${sessionId}/file`,
        { fleetHome: other, space: 'spacey' }
      );
      assert.match(wrong, /Unknown session/);
      assert.match(wrong, /space "spacey"/);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('dashboard passes viewed space into making-of handler', async () => {
    const dash = require('../lib/dashboard');
    const viewSpace = require('../lib/dashboard-view-space');
    // Smoke: handler wiring includes space from viewCtx (source assertion).
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'dashboard.js'), 'utf8');
    assert.match(src, /space:\s*viewCtx\.name/);
    assert.equal(typeof viewSpace.appendViewSpaceQuery, 'function');
    assert.equal(typeof dash.createDashboardServer, 'function');
  });
});
