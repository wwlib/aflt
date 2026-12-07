'use strict';

/**
 * The live view reads every named space and each loop carries its own space
 * and home: status and runner liveness come from that home, and every action
 * on the row targets it, whatever space (if any) the live view process has.
 * Hermetic: temp HOME, fake spawn, fake Herdr result, no workers left behind.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const util = require('../lib/util');
const { collectAllSpaces, homeFingerprint } = require('../lib/interactive/live/spaces-snapshot');
const { buildRows } = require('../lib/interactive/live/rows');
const { createLiveStore } = require('../lib/interactive/live/store');
const { createLoopActions } = require('../lib/interactive/live/loop-actions');
const { createServices } = require('../lib/interactive/live/services');
const { detailFor } = require('../lib/interactive/live/detail');

const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-06T00:00:00.000Z' };

function writeLoop(home, name, state, lockPid = null) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'state.json'),
    JSON.stringify({
      name,
      status: 'running',
      startedAt: '2026-12-06T10:00:00.000Z',
      updatedAt: new Date().toISOString(),
      phases: [{ id: 'm0', status: 'running' }],
      phaseIndex: 0,
      history: [],
      ...state,
    })
  );
  if (lockPid) {
    fs.writeFileSync(path.join(dir, 'runner.lock'), `${lockPid}\n${os.hostname()}\n${new Date().toISOString()}\n{}\n`);
  }
}

function readState(home, name) {
  return JSON.parse(fs.readFileSync(path.join(home, 'loops', name, 'state.json'), 'utf8'));
}

function fakeSpawn() {
  const calls = [];
  const fn = (cmd, argv, options) => {
    calls.push({ cmd, argv, options });
    return { pid: 4000 + calls.length, unref() {}, on() {} };
  };
  fn.calls = calls;
  return fn;
}

describe('live view across spaces', () => {
  let tmp;
  let spacesRoot;
  let homeA;
  let homeB;
  let saved;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-spaces-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
    homeA = path.join(spacesRoot, 'alpha');
    homeB = path.join(spacesRoot, 'beta');
    fs.mkdirSync(homeA, { recursive: true });
    fs.mkdirSync(homeB, { recursive: true });
    fs.mkdirSync(path.join(spacesRoot, 'empty'), { recursive: true });
    saved = { HOME: process.env.HOME, AFLT_SPACE: process.env.AFLT_SPACE };
    process.env.HOME = tmp;
    util.resetSpaceSelection();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    util.resetSpaceSelection();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function snapshot() {
    return collectAllSpaces({ spacesRoot, herdrFetch: NO_HERDR, isAlive: () => false });
  }

  it('a loop whose runner lock is in space B reads running with no --space on the process', () => {
    assert.equal(util.currentSpaceName(), null, 'the process has no space');
    writeLoop(homeB, 'demo', {}, process.pid);
    writeLoop(homeA, 'demo', {}, 999999);
    const snap = snapshot();
    assert.deepEqual(
      snap.spaces.map((s) => [s.name, Boolean(s.empty)]),
      [['alpha', false], ['beta', false], ['empty', true]]
    );
    const rows = buildRows(snap);
    const b = rows.find((r) => r.key === 'loop:beta/demo');
    const a = rows.find((r) => r.key === 'loop:alpha/demo');
    assert.ok(a && b, 'same loop name in two spaces gives two rows');
    assert.deepEqual(b.ref, { name: 'demo', space: 'beta', home: homeB });
    assert.equal(b.status.kind, 'running');
    assert.equal(b.status.text, 'running');
    const detail = detailFor(b, {}, {});
    assert.ok(!detail.lines.some((l) => /stopped unexpectedly/.test(l.text)), 'not reported as a dead runner');
    assert.equal(a.status.kind, 'not-running', 'space A has its own (dead) lock');
    assert.ok(rows.some((r) => r.type === 'header' && r.label === 'Loops · beta'));
  });

  it('a leftover AFLT_SPACE does not narrow the live view', () => {
    process.env.AFLT_SPACE = 'alpha';
    writeLoop(homeB, 'demo', {}, process.pid);
    const rows = buildRows(snapshot());
    assert.ok(rows.some((r) => r.key === 'loop:beta/demo'));
  });

  it('actions on a space B row change space B only and start its runner with --space beta', async () => {
    writeLoop(homeB, 'demo', {}, process.pid);
    writeLoop(homeB, 'idle', { status: 'pending', phases: [{ id: 'm0', status: 'pending' }] });
    writeLoop(homeA, 'demo', {}, process.pid);
    const spawn = fakeSpawn();
    const store = createLiveStore({
      services: { findDashboard: () => null, listProjects: () => ['alpha', 'beta', 'empty'] },
      loopActions: createLoopActions({ env: { ...process.env }, spawn }),
      sessionActions: {},
    });
    store.setSnapshot(snapshot(), null);

    store.state.selectedKey = 'loop:beta/demo';
    await store.handleToken('p');
    const paused = readState(homeB, 'demo');
    assert.ok(paused.pauseRequested || paused.status === 'paused', store.state.flash);
    assert.ok(!readState(homeA, 'demo').pauseRequested, 'the same-named loop in space A is untouched');

    store.state.selectedKey = 'loop:beta/idle';
    const keys = store.keysForSelected().map((k) => `${k.display} ${k.label}`);
    assert.ok(keys.includes('f start it now'), keys.join(', '));
    await store.handleToken('f');
    assert.equal(spawn.calls.length, 1, store.state.flash);
    const call = spawn.calls[0];
    assert.deepEqual(call.argv.slice(1), ['--space', 'beta', 'loop', 'resume', 'idle']);
    assert.equal(call.options.env.AGENTFLEET_HOME, homeB);
  });

  it('logs, session details and the dashboard link use the row project', () => {
    fs.mkdirSync(path.join(homeB, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(homeB, 'logs', 'loop-demo.log'), 'from beta\n');
    const out = path.join(tmp, 'out.log');
    fs.writeFileSync(out, 'session beta output\n');
    fs.writeFileSync(
      path.join(homeB, 'sessions.json'),
      JSON.stringify({ version: 1, sessions: [{ id: 'sb', title: 'beta-task', engine: 'cursor', lastOutput: out }] })
    );
    const svc = createServices({ home: homeA, env: { ...process.env, AGENTFLEET_HOME: homeA } });
    assert.deepEqual(svc.readLog({ target: 'loop', name: 'demo', ref: { name: 'demo', space: 'beta', home: homeB } }).lines, ['from beta']);
    assert.match(svc.readLog({ target: 'loop', name: 'demo' }).error, /Nothing logged/, 'the default home has no such log');
    assert.deepEqual(
      svc.readLog({ target: 'session', id: 'sb', ref: { id: 'sb', space: 'beta', home: homeB } }).lines,
      ['session beta output']
    );
    assert.match(svc.readLog({ target: 'session', id: 'sb' }).error, /gone/);
    assert.match(svc.sessionExtras({ id: 'sb', space: 'beta', home: homeB }).logTail, /^session beta output/);

    const rows = buildRows(snapshot());
    const session = rows.find((r) => r.key === 'session:beta/sb');
    assert.ok(session, 'sessions from every space are listed');
    assert.deepEqual(session.ref, { id: 'sb', title: 'beta-task', space: 'beta', home: homeB });

    const opened = [];
    const store = createLiveStore({
      services: { findDashboard: () => 'http://127.0.0.1:8787/', openUrl: async (u) => opened.push(u) },
      loopActions: {},
      sessionActions: {},
    });
    store.setSnapshot(snapshot(), null);
    store.state.selectedKey = 'session:beta/sb';
    return store.handleToken('d').then(() => {
      assert.deepEqual(opened, ['http://127.0.0.1:8787/?space=beta']);
    });
  });

  it('skips empty spaces and reuses a quiet space until its files change', () => {
    writeLoop(homeA, 'done', { status: 'completed', phases: [{ id: 'm0', status: 'passed' }] });
    const cache = new Map();
    let collected = 0;
    const collectHome = (home, space) => {
      collected += 1;
      return require('../lib/fleet-snapshot').collectStateForHome(home, { space, herdrFetch: NO_HERDR, isAlive: () => false });
    };
    const opts = { spacesRoot, cache, collectHome, now: 1000 };
    collectAllSpaces(opts);
    assert.equal(collected, 1, 'only space alpha has anything to read');
    collectAllSpaces({ ...opts, now: 2000 });
    assert.equal(collected, 1, 'unchanged and nothing live: reused');
    const before = homeFingerprint(homeA).key;
    writeLoop(homeA, 'done', { status: 'completed', phases: [{ id: 'm0', status: 'passed' }], extra: 'changed-size' });
    assert.notEqual(homeFingerprint(homeA).key, before);
    collectAllSpaces({ ...opts, now: 3000 });
    assert.equal(collected, 2, 'a changed state file is read again');
  });
});
