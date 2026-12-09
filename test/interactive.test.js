'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const { parseInteractiveArgv, parseInteractiveFlags } = require('../lib/interactive/args');
const {
  detectAlerts,
  acknowledgeAlert,
  clearAllAlerts,
  sessionStateKey,
} = require('../lib/interactive/alerts');
const {
  fleetRows,
  sortSessions,
  statusBarText,
  labelState,
} = require('../lib/interactive/viewmodel');
const { readLogTail, tailForSession } = require('../lib/interactive/logtail');
const { SnapshotCollector } = require('../lib/interactive/collector');
const { loadInk, missingInkMessage } = require('../lib/interactive/ink-load');
const { requireTty } = require('../lib/interactive/index');

describe('interactive args', () => {
  it('parseInteractiveArgv detects --interactive and strips it', () => {
    const r = parseInteractiveArgv(['--interactive', 'ls']);
    assert.equal(r.interactive, true);
    assert.deepEqual(r.argv, ['ls']);
  });
  it('does not treat -i as global TUI', () => {
    const r = parseInteractiveArgv(['resume', '-i']);
    assert.equal(r.interactive, false);
    assert.deepEqual(r.argv, ['resume', '-i']);
  });
  it('parseInteractiveFlags', () => {
    const f = parseInteractiveFlags(['--interactive']);
    assert.equal(f.interactive, true);
  });
});

describe('interactive viewmodel', () => {
  it('maps activity states to labels', () => {
    assert.equal(labelState({ activityState: 'working' }), 'Working');
    assert.equal(labelState({ displayState: 'done' }), 'Completed');
  });
  it('sortSessions by state', () => {
    const rows = [
      { activityState: 'idle', title: 'b' },
      { activityState: 'working', title: 'a' },
    ];
    const sorted = sortSessions(rows);
    assert.equal(sorted[0].activityState, 'working');
  });
  it('fleetRows and statusBarText', () => {
    const snap = {
      generatedAt: '2026-01-01T00:00:00.000Z',
      sessions: [{ id: '1', title: 't', activityState: 'idle', engine: 'cursor' }],
      stats: { workingSessions: 0, waiting: 0, idle: 1, completed: 0, failed: 0 },
    };
    const rows = fleetRows(snap);
    assert.equal(rows.length, 1);
    const bar = statusBarText({ space: 'demo', generatedAt: snap.generatedAt, stats: snap.stats, prefs: {} });
    assert.match(bar, /space:demo/);
  });
});

describe('interactive alerts', () => {
  const base = {
    generatedAt: '2026-01-02T00:00:00.000Z',
    sessions: [],
    loops: { loops: [] },
  };
  it('first snapshot does not alert on already-finished sessions', () => {
    const next = {
      ...base,
      sessions: [{ id: 'a', title: 'A', activityState: 'completed' }],
    };
    const { items } = detectAlerts(null, next);
    assert.equal(items.length, 0);
  });
  it('detects transition into failed', () => {
    const prev = {
      ...base,
      sessions: [{ id: 'a', title: 'A', activityState: 'working' }],
    };
    const next = {
      ...base,
      sessions: [{ id: 'a', title: 'A', activityState: 'failed' }],
    };
    const { items } = detectAlerts(prev, next);
    assert.equal(items.length, 1);
    assert.equal(items[0].state, 'failed');
  });
  it('detects loop needs_human entry', () => {
    const prev = { ...base, loops: { loops: [{ name: 'L', status: 'running' }] } };
    const next = { ...base, loops: { loops: [{ name: 'L', status: 'needs_human' }] } };
    const { items } = detectAlerts(prev, next);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'loop');
  });
  it('acknowledge and clear', () => {
    let ack = acknowledgeAlert(new Set(), 'x');
    assert.ok(ack.has('x'));
    ack = clearAllAlerts(ack, ['a', 'b']);
    assert.ok(ack.has('b'));
  });
  it('sessionStateKey normalizes done', () => {
    assert.equal(sessionStateKey({ displayState: 'done' }), 'completed');
  });
});

describe('interactive logtail', () => {
  it('readLogTail incremental', () => {
    const tmp = path.join(os.tmpdir(), `aflt-logtail-${process.pid}.txt`);
    fs.writeFileSync(tmp, 'line1\nline2\nline3\n', 'utf8');
    const a = readLogTail(tmp, { maxBytes: 20 });
    assert.ok(a.text.includes('line'));
    const b = readLogTail(tmp, { offset: a.offset, maxBytes: 1000 });
    assert.equal(b.text, '');
    fs.unlinkSync(tmp);
  });
});

describe('interactive collector', () => {
  it('requestCollect returns immediately and does not overlap', async () => {
  const workerPath = path.join(__dirname, '../lib/interactive/collector-worker.js');
  const fakeWorker = path.join(os.tmpdir(), `fake-collect-worker-${process.pid}.js`);
  fs.writeFileSync(
    fakeWorker,
    `'use strict';
const { parentPort, workerData } = require('worker_threads');
parentPort.on('message', (msg) => {
  if (msg.type !== 'collect') return;
  const delay = workerData.delayMs || 200;
  setTimeout(() => parentPort.postMessage({ type: 'snapshot', id: msg.id, state: { ok: true, sessions: [] }, herdrFetchedAt: Date.now() }), delay);
});`,
    'utf8'
  );
  class TestCollector extends SnapshotCollector {
    _workerPath() {
      return fakeWorker;
    }
  }
  const c = new TestCollector({ env: process.env, herdrIntervalMs: 10000 });
  try {
    const t0 = Date.now();
    const ok1 = c.requestCollect();
    const ok2 = c.requestCollect();
    assert.equal(ok1, true);
    assert.equal(ok2, false);
    assert.equal(c.inFlight, true);
    assert.equal(c.queued, true);
    // Returns without waiting for the worker (generous bound for slow CI runners).
    assert.ok(Date.now() - t0 < 1000);
    // Poll instead of a fixed sleep: worker startup time varies a lot on CI.
    // Terminate in finally so a failed assertion never leaves a live Worker
    // (a live Worker keeps the test process from exiting and hangs CI).
    const deadline = Date.now() + 15000;
    while ((c.inFlight || c.queued || !c.lastSnapshot) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(c.inFlight, false);
    assert.ok(c.lastSnapshot);
  } finally {
    c.terminate();
    fs.rmSync(fakeWorker, { force: true });
  }
  });
});

describe('interactive ink optional', () => {
  it('missingInkMessage names the packages to install', () => {
    assert.match(missingInkMessage(), /npm i ink react/);
  });
  it('loadInk returns ink and React when installed', async () => {
    const loaded = await loadInk();
    assert.ok(loaded, 'ink and react are installed for tests');
    assert.equal(typeof loaded.ink.render, 'function');
    assert.equal(typeof loaded.React.createElement, 'function');
  });
});

describe('interactive tty guard', () => {
  it('requireTty is false without TTY', () => {
    assert.equal(requireTty(), false);
  });
});