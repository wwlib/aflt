'use strict';

/**
 * Live view (spec sections 3b, 4, 7; PR 7). Ink frames come from
 * ink-testing-library; every action goes to injected fakes (no engines, no
 * real runners, no dashboard). Polling waits for frames, never fixed sleeps.
 */

const { describe, it, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { createLiveStore } = require('../lib/interactive/live/store');
const { createLiveApp } = require('../lib/interactive/live/app');
const { buildRows, selectableRows, needsYouCount } = require('../lib/interactive/live/rows');
const keymap = require('../lib/interactive/live/keymap');
const styles = require('../lib/interactive/live/styles');
const { createLoopActions } = require('../lib/interactive/live/loop-actions');
const { attachLoopDetails } = require('../lib/interactive/live/snapshot');
const services = require('../lib/interactive/live/services');
const fixture = require('../lib/interactive/live/fixture');
const { applyStartResult } = require('../lib/interactive/live');
const { parseInteractiveArgv } = require('../lib/interactive/args');
const { loadInk } = require('../lib/interactive/ink-load');
const { jargonHits } = require('../lib/interactive/wizard/plain');

const FRAME_FILE = path.join(__dirname, 'fixtures', 'aflti-live-frame.txt');
const SIZE = { columns: 100, rows: 24 };

/** Calls record the loop name (or session id); `refs` keeps each full ref with its space and home. */
function refName(ref) {
  if (ref && typeof ref === 'object') return ref.name || ref.id;
  return ref;
}

function fakeLoopActions() {
  const calls = [];
  const refs = [];
  const note = (name, args) => {
    refs.push(args[0]);
    calls.push([name, refName(args[0]), ...args.slice(1)]);
  };
  const rec =
    (name, message) =>
    (...args) => {
      note(name, args);
      return { ok: true, message };
    };
  return {
    calls,
    refs,
    approve: rec('approve', 'Approved. Running m2-json.'),
    pause: rec('pause', 'quick-cli will pause after the current step.'),
    resume: rec('resume', 'running again'),
    start: rec('start', 'Started stale-loop.'),
    stop: rec('stop', 'Stopped.'),
    retry: rec('retry', 'Trying again.'),
    setLimit: rec('setLimit', 'Limit set.'),
    setModel: async (...args) => {
      note('setModel', args);
      return { ok: true, message: 'Model set.' };
    },
    continueLoop: async (...args) => {
      note('continueLoop', args);
      return { ok: true, message: 'Continuing.' };
    },
  };
}

function fakeSessionActions() {
  const calls = [];
  const refs = [];
  const rec = (name) => async (...args) => {
    refs.push(args[0]);
    calls.push([name, refName(args[0]), ...args.slice(1)]);
  };
  return { calls, refs, focusHerdr: rec('focusHerdr'), resume: rec('resume'), stop: rec('stop'), sendMessage: rec('sendMessage') };
}

function makeStore(opts = {}) {
  const loopActions = opts.loopActions || fakeLoopActions();
  const sessionActions = opts.sessionActions || fakeSessionActions();
  const requests = [];
  const store = createLiveStore({
    services: fixture.fixtureServices(opts.services || {}),
    loopActions,
    sessionActions,
    onRequest: (r) => requests.push(r),
    formatTime: (iso) => fixture.utcTime(iso),
    headerTime: (iso) => fixture.utcTime(iso, true),
    ...(opts.store || {}),
  });
  store.setSnapshot(opts.snapshot || fixture.fixtureSnapshot(), null);
  return { store, loopActions, sessionActions, requests };
}

function selectKey(store, key) {
  store.state.selectedKey = key;
}

function viewText(v) {
  const parts = [v.header.left, v.header.right, v.footerText, v.flash || ''];
  if (v.empty) parts.push(v.empty);
  for (const l of v.list) parts.push(l.segs.map((s) => s.text).join(''));
  if (v.full) parts.push(v.full.title, ...v.full.lines.map((l) => l.text));
  else parts.push(v.detail.title, ...v.detail.lines.map((l) => l.text));
  return parts.join('\n');
}

async function until(fn, label) {
  for (let i = 0; i < 3000; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function variantSnapshot(mutate) {
  const snap = fixture.fixtureSnapshot();
  mutate(snap);
  return snap;
}

describe('live view rows', () => {
  it('nests loops, phases, and chats under each space header', () => {
    const rows = buildRows(fixture.fixtureSnapshot());
    const keys = rows.map((r) => r.key);
    assert.deepEqual(keys, [
      'space:quick-cli',
      'loop:quick-cli/quick-cli',
      'phase:quick-cli/quick-cli:m0-init',
      'phase:quick-cli/quick-cli:m1-count',
      'phase:quick-cli/quick-cli:eval',
      'phase:quick-cli/quick-cli:plan-next',
      'loop:quick-cli/quick-cli-2',
      'phase:quick-cli/quick-cli-2:m1-count',
      'phase:quick-cli/quick-cli-2:m2-json',
      'loop:quick-cli/stale-loop',
      'phase:quick-cli/stale-loop:m0',
      'loop:quick-cli/old-loop',
      'session:quick-cli/fix',
      'session:quick-cli/doc',
      'space:retro',
    ]);
    assert.ok(rows[0].type === 'space' && rows[0].rollup.includes('chat'));
  });

  it('loop rows read loop status words; only phase rows can show the running dot', () => {
    const rows = buildRows(fixture.fixtureSnapshot());
    const loop = (n) => rows.find((r) => r.key === `loop:quick-cli/${n}`);
    assert.equal(loop('quick-cli').status.text, 'running');
    assert.equal(loop('quick-cli-2').status.text, 'waiting for you (approval)');
    assert.equal(loop('stale-loop').status.text, 'not running');
    assert.equal(loop('old-loop').status.text, 'finished');
    const running = rows.filter((r) => r.running);
    assert.deepEqual(running.map((r) => r.key), ['phase:quick-cli/quick-cli:m1-count']);
    assert.ok(rows.filter((r) => r.type === 'loop').every((r) => r.running === undefined));
    assert.equal(rows.find((r) => r.key === 'phase:quick-cli/quick-cli:plan-next').word, 'not started');
    assert.equal(rows.find((r) => r.key === 'phase:quick-cli/quick-cli:eval').word, 'not started');
  });

  it('counts rows that need you (waiting, not running, failed, new alerts) and never phases', () => {
    const rows = buildRows(fixture.fixtureSnapshot());
    assert.equal(needsYouCount(rows), 3);
    const flagged = rows.filter((r) => r.needsYou).map((r) => r.key);
    assert.deepEqual(flagged, ['space:quick-cli', 'loop:quick-cli/quick-cli-2', 'loop:quick-cli/stale-loop', 'session:quick-cli/fix']);
  });

  it('a phase marked running under a loop nothing is running reads "not running"', () => {
    const snap = variantSnapshot((s) => {
      s.loops.loops[2].phases[0].status = 'running';
    });
    const row = buildRows(snap).find((r) => r.key === 'phase:quick-cli/stale-loop:m0');
    assert.equal(row.word, 'not running');
    assert.equal(row.running, false);
  });
});

describe('live view frame (ink-testing-library)', () => {
  let loaded;
  let testing;
  before(async () => {
    loaded = await loadInk();
    testing = await import('ink-testing-library');
  });

  it('renders the fixture frame (header, list, detail, footer)', () => {
    const { store } = makeStore();
    const { LiveApp } = createLiveApp(loaded);
    const r = testing.render(loaded.React.createElement(LiveApp, { store, noColor: true, size: SIZE }));
    try {
      const frame = r.lastFrame();
      if (process.env.UPDATE_SNAPSHOTS === '1') fs.writeFileSync(FRAME_FILE, `${frame}\n`);
      assert.equal(frame, fs.readFileSync(FRAME_FILE, 'utf8').replace(/\n$/, ''));
      assert.match(frame, /aflt · all projects/);
      assert.match(frame, /3 needs you · updated 14:12:31/);
      assert.match(frame, /▾ quick-cli\s+loop · running/);
      assert.match(frame, /● m1-count\s+running/);
      assert.match(frame, /↑↓ move {2}enter fold {2}p pause {2}x stop {2}m model/);
    } finally {
      r.unmount();
    }
  });

  it('keys typed into the terminal move the selection and open help', async () => {
    const { store } = makeStore();
    const { LiveApp } = createLiveApp(loaded);
    const r = testing.render(loaded.React.createElement(LiveApp, { store, noColor: true, size: SIZE }));
    try {
      assert.equal(store.selectedRow().key, 'loop:quick-cli/quick-cli');
      r.stdin.write('j');
      await until(() => store.selectedRow().key === 'phase:quick-cli/quick-cli:m0-init', 'j to move down');
      r.stdin.write('\u001B[B');
      await until(() => store.selectedRow().key === 'phase:quick-cli/quick-cli:m1-count', 'down arrow');
      await until(() => /Add a count command with tests/.test(r.lastFrame()), 'phase detail with prompt');
      r.stdin.write('?');
      await until(() => /Status words:/.test(r.lastFrame()), 'help screen');
      assert.match(r.lastFrame(), /b bell on\/off {2}h highlight on\/off {2}esc close/);
    } finally {
      r.unmount();
    }
  });

  it('frames for every row are free of jargon', () => {
    const { store } = makeStore();
    const { LiveApp } = createLiveApp(loaded);
    for (const row of selectableRows(store.rows())) {
      selectKey(store, row.key);
      const r = testing.render(loaded.React.createElement(LiveApp, { store, noColor: true, size: SIZE }));
      try {
        assert.deepEqual(jargonHits(r.lastFrame()), [], `jargon in frame for ${row.key}`);
      } finally {
        r.unmount();
      }
    }
  });
});

describe('live view keys', () => {
  it('a on a loop waiting for approval approves it (one key, plain flash)', async () => {
    const { store, loopActions } = makeStore();
    selectKey(store, 'loop:quick-cli/quick-cli-2');
    const v = store.view(SIZE);
    assert.ok(v.detail.lines.some((l) => l.text === 'WAITING FOR YOU'));
    assert.match(v.footerText, /^↑↓ move {2}enter fold {2}a approve {2}x stop/);
    await store.handleToken('a');
    assert.deepEqual(loopActions.calls, [['approve', 'quick-cli-2']]);
    assert.equal(store.view(SIZE).flash, 'Approved. Running m2-json.');
  });

  it('f does the suggested fix: "start it now" for a loop nothing is running', async () => {
    const { store, loopActions } = makeStore();
    selectKey(store, 'loop:quick-cli/stale-loop');
    const v = store.view(SIZE);
    assert.ok(v.detail.lines.some((l) => l.text === 'NOT RUNNING'));
    assert.match(v.footerText, /f start it now/);
    await store.handleToken('f');
    assert.deepEqual(loopActions.calls, [['start', 'stale-loop']]);
  });

  it('x asks first; n cancels, y stops', async () => {
    const { store, loopActions } = makeStore();
    await store.handleToken('x');
    assert.equal(store.state.overlay.type, 'confirm');
    assert.match(store.view(SIZE).footerText, /y yes {2}n no/);
    await store.handleToken('n');
    assert.equal(store.state.overlay, null);
    assert.deepEqual(loopActions.calls, []);
    await store.handleToken('x');
    await store.handleToken('y');
    assert.deepEqual(loopActions.calls, [['stop', 'quick-cli']]);
  });

  it('p pauses; enter folds and unfolds the phases', async () => {
    const { store, loopActions } = makeStore();
    selectKey(store, 'loop:quick-cli/quick-cli');
    await store.handleToken('p');
    assert.deepEqual(loopActions.calls, [['pause', 'quick-cli']]);
    const before = store.rows().length;
    await store.handleToken('enter');
    assert.equal(store.rows().length, before - 4);
    assert.match(store.view(SIZE).footerText, /enter unfold/);
    await store.handleToken('enter');
    assert.equal(store.rows().length, before);
  });

  it('m opens the model picker; typing filters loosely and enter saves through the library', async () => {
    const { store, loopActions } = makeStore();
    await store.handleToken('m');
    await until(() => Array.isArray(store.state.overlay.models), 'model list');
    for (const ch of 'opus max') await store.handleToken(ch);
    const v = store.view(SIZE);
    assert.equal(v.detail.title, 'Model for quick-cli');
    assert.ok(v.detail.lines.some((l) => /▸ Claude Opus 5.5 Max\s+claude-opus-5-5-max/.test(l.text)));
    assert.match(v.footerText, /type to filter {2}↑↓ move {2}enter use {2}esc cancel/);
    await store.handleToken('enter');
    assert.deepEqual(loopActions.calls, [['setModel', 'quick-cli', 'claude-opus-5-5-max', { engine: 'cursor' }]]);
    assert.equal(store.state.overlay, null);
  });

  it('a rejected model keeps the picker open with the message', async () => {
    const loopActions = fakeLoopActions();
    loopActions.setModel = async () => ({ ok: false, message: 'Cursor does not list claude-opus-5.5. Did you mean claude-opus-5-5-high?' });
    const { store } = makeStore({ loopActions });
    await store.handleToken('m');
    await until(() => Array.isArray(store.state.overlay.models), 'model list');
    for (const ch of 'zzz') await store.handleToken(ch);
    await store.handleToken('enter');
    assert.equal(store.state.overlay.type, 'model');
    assert.match(store.state.overlay.message, /Did you mean/);
  });

  it('L changes a limit; a limit stop offers f to raise it and starts the loop again', async () => {
    const { store, loopActions } = makeStore();
    await store.handleToken('L');
    assert.equal(store.state.overlay.type, 'limits');
    await store.handleToken('enter');
    assert.equal(store.state.overlay.type, 'input');
    await store.handleToken('2');
    await store.handleToken('enter');
    assert.deepEqual(loopActions.calls, [['setLimit', 'quick-cli', 'maxHours', '2', { resume: false }]]);

    const snap = variantSnapshot((s) => {
      const l = s.loops.loops[0];
      l.status = 'failed';
      l.runnerPid = null;
      l.lock = null;
      l.lockAlive = false;
      l.lastError = 'budget maxTokens exceeded (50000/40000)';
      l.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(l, { space: 'quick-cli' });
    });
    const other = makeStore({ snapshot: snap });
    const v = other.store.view(SIZE);
    assert.ok(v.detail.lines.some((l) => l.text === 'LIMIT REACHED'));
    assert.match(v.detail.lines.map((l) => l.text).join(' '), /token\s+limit\s+\(50000\s+of\s+40000\)/);
    await other.store.handleToken('f');
    await other.store.handleToken('y');
    assert.equal(other.store.state.overlay.type, 'input');
    for (const ch of 'none') await other.store.handleToken(ch);
    await other.store.handleToken('enter');
    assert.deepEqual(other.loopActions.calls, [['setLimit', 'quick-cli', 'maxTokens', 'none', { resume: true }]]);
  });

  it('c continues a finished loop after a confirm', async () => {
    const { store, loopActions } = makeStore();
    selectKey(store, 'loop:quick-cli/old-loop');
    assert.match(store.view(SIZE).footerText, /c continue/);
    await store.handleToken('c');
    await store.handleToken('y');
    assert.deepEqual(loopActions.calls, [['continueLoop', 'old-loop']]);
  });

  it('t on a failed phase tries it again', async () => {
    const snap = variantSnapshot((s) => {
      const l = s.loops.loops[0];
      l.status = 'failed';
      l.runnerPid = null;
      l.lock = null;
      l.lockAlive = false;
      l.lastError = 'eval failed';
      l.phases[1].status = 'failed';
      l.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(l, { space: 'quick-cli' });
    });
    const { store, loopActions } = makeStore({ snapshot: snap });
    selectKey(store, 'loop:quick-cli/quick-cli');
    assert.match(store.view(SIZE).footerText, /f try m1-count again/);
    selectKey(store, 'phase:quick-cli/quick-cli:m1-count');
    assert.match(store.view(SIZE).footerText, /t try again/);
    await store.handleToken('t');
    await store.handleToken('y');
    assert.deepEqual(loopActions.calls, [['retry', 'quick-cli', 'm1-count']]);
  });

  it('! jumps to the next row needing you and acknowledges new alerts', async () => {
    const { store } = makeStore();
    const seen = [];
    for (let i = 0; i < 4; i++) {
      await store.handleToken('!');
      seen.push(store.selectedRow().key);
    }
    assert.deepEqual(seen, ['loop:quick-cli/quick-cli-2', 'loop:quick-cli/stale-loop', 'session:quick-cli/fix', 'loop:quick-cli/quick-cli-2']);

    const next = variantSnapshot((s) => {
      s.generatedAt = '2026-12-06T14:13:00.000Z';
      s.sessions.find((x) => x.id === 'doc').activityState = 'failed';
    });
    store.setSnapshot(next, null);
    assert.equal(needsYouCount(store.rows()), 4);
    selectKey(store, 'session:quick-cli/fix');
    await store.handleToken('j');
    assert.equal(store.selectedRow().key, 'session:quick-cli/doc');
    assert.equal(needsYouCount(store.rows()), 3);
  });

  it('rings the bell when more rows need you (and not when the bell is off)', async () => {
    let bells = 0;
    const { store } = makeStore({ services: { bell: () => (bells += 1) } });
    const worse = variantSnapshot((s) => {
      s.generatedAt = '2026-12-06T14:14:00.000Z';
      s.sessions.find((x) => x.id === 'doc').activityState = 'waiting';
    });
    store.setSnapshot(worse, null);
    assert.equal(bells, 1);
    await store.handleToken('?');
    await store.handleToken('b');
    await store.handleToken('escape');
    assert.equal(store.state.prefs.bell, false);
    const worst = variantSnapshot((s) => {
      s.generatedAt = '2026-12-06T14:15:00.000Z';
      s.sessions.find((x) => x.id === 'doc').activityState = 'waiting';
      s.loops.loops[0].status = 'failed';
    });
    store.setSnapshot(worst, null);
    assert.equal(bells, 1);
  });

  it('session keys: o opens in Herdr, s sends a typed message', async () => {
    const { store, sessionActions } = makeStore();
    selectKey(store, 'session:quick-cli/fix');
    assert.match(store.view(SIZE).footerText, /o open in Herdr {2}s send message {2}x stop/);
    await store.handleToken('o');
    await store.handleToken('s');
    for (const ch of 'hi') await store.handleToken(ch);
    await store.handleToken('enter');
    assert.deepEqual(sessionActions.calls, [['focusHerdr', 'fix'], ['sendMessage', 'fix', 'hi']]);
  });

  it('l opens the log; F toggles follow; esc returns', async () => {
    const { store } = makeStore();
    await store.handleToken('l');
    const v = store.view(SIZE);
    assert.match(v.full.title, /^Log · quick-cli · following/);
    assert.ok(v.full.lines.some((l) => /WARNING: raw line only here/.test(l.text)));
    await store.handleToken('F');
    assert.equal(store.state.overlay.follow, false);
    await store.handleToken('escape');
    assert.equal(store.state.overlay, null);
  });

  it('d is always listed; with no dashboard serving it starts one, then opens it', async () => {
    const opened = [];
    const ensured = [];
    const without = makeStore({
      services: {
        findDashboard: () => null,
        ensureDashboard: async (o) => {
          ensured.push(o);
          return { ok: true, url: 'http://127.0.0.1:8787/?space=quick-cli', baseUrl: 'http://127.0.0.1:8787/' };
        },
        openUrl: async (u) => opened.push(u),
      },
    });
    selectKey(without.store, 'session:quick-cli/doc');
    assert.match(without.store.view(SIZE).footerText, /d dashboard/);
    assert.equal(await without.store.handleToken('d'), true);
    assert.deepEqual(ensured, [{ space: 'quick-cli' }]);
    assert.deepEqual(opened, ['http://127.0.0.1:8787/?space=quick-cli']);
    assert.equal(without.store.state.flash, 'Opened the dashboard: http://127.0.0.1:8787/?space=quick-cli');
    assert.equal(without.store.state.dashboardUrl, 'http://127.0.0.1:8787/');

    const failing = makeStore({ services: { findDashboard: () => null, ensureDashboard: async () => ({ ok: false, url: null }), openUrl: async (u) => opened.push(u) } });
    await failing.store.handleToken('d');
    assert.match(failing.store.state.flash, /Start it with: aflt dashboard$/);
    assert.equal(failing.store.state.flashError, true);
    assert.equal(opened.length, 1, 'nothing opened when it could not start');

    opened.length = 0;
    const withDash = makeStore({
      services: { findDashboard: () => 'http://127.0.0.1:8790/?space=quick-cli', openUrl: async (u) => opened.push(u) },
    });
    selectKey(withDash.store, 'session:quick-cli/doc');
    assert.match(withDash.store.view({ columns: 140, rows: 24 }).footerText, /d dashboard/);
    await withDash.store.handleToken('d');
    assert.deepEqual(opened, ['http://127.0.0.1:8790/?space=quick-cli']);
  });

  it('n and q go to the host (start flow, quit); P shows one project or all in place', async () => {
    const { store, requests } = makeStore();
    assert.equal(store.view(SIZE).header.left, 'aflt · all projects');
    await store.handleToken('n');
    await store.handleToken('P');
    assert.equal(store.state.overlay.type, 'projects');
    assert.deepEqual(
      store.state.overlay.items.map((i) => i.label),
      ['All projects', 'quick-cli', 'retro']
    );
    await store.handleToken('down');
    await store.handleToken('down');
    await store.handleToken('enter');
    assert.equal(store.state.filter, 'retro');
    let v = store.view(SIZE);
    assert.equal(v.header.left, 'aflt · project retro');
    assert.equal(v.empty, 'Nothing has run in retro yet. Press n to start a loop, or P to show all projects.');
    await store.handleToken('P');
    await store.handleToken('up');
    await store.handleToken('enter');
    v = store.view(SIZE);
    assert.equal(v.header.left, 'aflt · project quick-cli');
    assert.ok(store.rows().some((r) => r.key === 'loop:quick-cli/quick-cli'));
    await store.handleToken('P');
    await store.handleToken('up');
    await store.handleToken('enter');
    assert.equal(store.state.filter, null);
    await store.handleToken('q');
    assert.deepEqual(requests, [{ type: 'new' }, { type: 'quit' }]);
  });

  it('--select takes a loop name or project/loop', () => {
    assert.equal(makeStore({ store: { select: 'old-loop' } }).store.selectedRow().key, 'loop:quick-cli/old-loop');
    assert.equal(makeStore({ store: { select: 'quick-cli/stale-loop' } }).store.selectedRow().key, 'loop:quick-cli/stale-loop');
  });

  it('a start-flow handoff selects the new loop in this live view (no reopen), showing all projects if needed', () => {
    const { store, requests } = makeStore();
    store.showProject('retro');
    const flash = applyStartResult(store, { handoff: { space: 'quick-cli', loop: 'stale-loop' } });
    assert.equal(flash, '');
    assert.equal(store.state.filter, null, 'a filter that would hide the new loop is cleared');
    store.setSnapshot(fixture.fixtureSnapshot(), null);
    assert.equal(store.selectedRow().key, 'loop:quick-cli/stale-loop');
    assert.deepEqual(requests, [], 'nothing asks the host to reopen');
  });

  it('a one-off task starts in the shown project, else the folder project, else says what to do', () => {
    const { store } = makeStore();
    const started = [];
    const deps = {
      cwd: '/work/app',
      now: () => 36 ** 3,
      projectSpace: () => null,
      startTask: (t) => {
        started.push(t);
        return { ok: true, pid: 1 };
      },
    };
    assert.match(applyStartResult(store, { task: { prompt: 'fix it' } }, deps), /Pick a project with P first/);
    assert.equal(started.length, 0);
    assert.equal(applyStartResult(store, { task: { prompt: 'fix it' } }, { ...deps, projectSpace: () => 'retro' }), 'Started task-1000 in retro.');
    store.showProject('quick-cli');
    applyStartResult(store, { task: { prompt: 'fix it' } }, { ...deps, projectSpace: () => 'retro' });
    assert.deepEqual(started.map((t) => t.space), ['retro', 'quick-cli']);
    assert.deepEqual(started[1], { space: 'quick-cli', title: 'task-1000', prompt: 'fix it', cwd: '/work/app' });
    const { taskArgv } = require('../lib/interactive/actions');
    assert.deepEqual(taskArgv(started[1], '/x/af.js'), [
      '/x/af.js', '--space', 'quick-cli', 'run', 'task-1000', '--prompt', 'fix it', '--cwd', '/work/app', '--force',
    ]);
  });

  it('--view alerts selects the first row needing you; --view loops the first loop', () => {
    assert.equal(makeStore({ store: { selectFirst: 'needs-you' } }).store.selectedRow().key, 'loop:quick-cli/quick-cli-2');
    assert.equal(makeStore({ store: { selectFirst: 'loops' } }).store.selectedRow().key, 'loop:quick-cli/quick-cli');
  });

  it('empty states say what to do and keep n, ? and q in the footer', () => {
    const empty = makeStore({ snapshot: { generatedAt: fixture.AT, sessions: [], loops: { loops: [] } } });
    const v = empty.store.view(SIZE);
    assert.equal(v.empty, 'Nothing has run yet. Press n to start a loop.');
    assert.match(v.footerText, /n new {2}P projects {2}d dashboard {2}\? help {2}q quit/);
    const none = createLiveStore({ noProjects: true, services: fixture.fixtureServices({ listProjects: () => [] }) });
    none.setSnapshot({ generatedAt: fixture.AT, sessions: [], loops: { loops: [] } }, null);
    assert.equal(none.view(SIZE).empty, 'No projects yet. Press n to start a loop from a recipe.');
    const broken = makeStore();
    broken.store.setSnapshot(null, 'EACCES reading state');
    assert.equal(broken.store.view(SIZE).header.right, "Can't read status right now (l for details)");
  });
});

describe('footer keys match the key handler', () => {
  const CANDIDATES = [
    ...'abcdefghijklmnopqrstuvwxyz',
    ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    '!',
    '?',
    'enter',
    'up',
    'down',
    'escape',
  ];

  function variants() {
    const out = [fixture.fixtureSnapshot()];
    const kinds = [
      (l) => Object.assign(l, { status: 'paused', runnerPid: null, lock: null, lockAlive: false }),
      (l) => Object.assign(l, { status: 'stopped', runnerPid: null, lock: null, lockAlive: false }),
      (l) => Object.assign(l, { status: 'needs_human', runnerPid: null, lock: null, lockAlive: false, lastError: 'blocked' }),
      (l) => Object.assign(l, { status: 'failed', runnerPid: null, lock: null, lockAlive: false, lastError: 'budget maxRuns exceeded (5/5)' }),
    ];
    for (const k of kinds) {
      out.push(
        variantSnapshot((s) => {
          const l = k(s.loops.loops[0]);
          l.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(l, { space: 'quick-cli' });
          s.sessions.find((x) => x.id === 'doc').headlessRunning = true;
        })
      );
    }
    return out;
  }

  it('every key the footer shows does something, and no hidden key does anything', async () => {
    for (const snap of variants()) {
      for (const dash of [null, 'http://127.0.0.1:8790/']) {
        const { store } = makeStore({ snapshot: snap, services: { findDashboard: () => dash } });
        for (const row of selectableRows(store.rows())) {
          selectKey(store, row.key);
          const valid = store.keysForSelected();
          const validTokens = new Set(valid.flatMap((k) => k.keys));
          const shown = store.view({ columns: 400, rows: 30 }).footer;
          assert.deepEqual(
            shown.map((k) => k.key),
            valid.map((k) => k.display),
            `footer for ${row.key} lists exactly the valid keys`
          );
          for (const t of CANDIDATES) {
            const ctx = { rowCount: 1, needsYou: needsYouCount(store.rows()), projectCount: 2, dashboardUrl: dash };
            const a = keymap.resolveKey(t, store.selectedRow(), ctx);
            if (validTokens.has(t)) assert.ok(a, `${t} is in the footer for ${row.key} but does nothing`);
            else assert.equal(a, null, `${t} does something on ${row.key} but is not in the footer`);
          }
        }
      }
    }
  });

  it('a key that is not valid for the row changes nothing', async () => {
    const { store, loopActions } = makeStore();
    selectKey(store, 'session:quick-cli/doc');
    const before = JSON.stringify({ sel: store.state.selectedKey, overlay: store.state.overlay, flash: store.state.flash });
    for (const t of ['a', 'p', 'f', 'c', 'm', 'M', 'L', 't']) {
      assert.equal(await store.handleToken(t), false, `${t} on an idle session`);
    }
    assert.equal(JSON.stringify({ sel: store.state.selectedKey, overlay: store.state.overlay, flash: store.state.flash }), before);
    assert.deepEqual(loopActions.calls, []);
  });

  it('a narrow footer drops only the lowest-priority keys; what stays is still valid', () => {
    const { store } = makeStore();
    const narrow = store.view({ columns: 80, rows: 24 });
    const valid = store.keysForSelected().map((k) => k.display);
    for (const k of narrow.footer) assert.ok(valid.includes(k.key));
    assert.ok(narrow.footer.some((k) => k.key === 'q'));
    assert.ok(!narrow.footer.some((k) => k.key === 'M'));
  });

  it('overlay footers match their handlers', () => {
    for (const overlay of [{ type: 'help' }, { type: 'log' }, { type: 'confirm' }, { type: 'projects', items: [] }, { type: 'limits', items: [] }]) {
      for (const k of keymap.overlayKeys(overlay)) {
        for (const t of k.keys) assert.ok(keymap.resolveKey(t, null, { overlay }), `${overlay.type}: ${t}`);
      }
    }
  });

  it('tokenFromInk maps Ink key objects to tokens', () => {
    assert.equal(keymap.tokenFromInk('', { upArrow: true }), 'up');
    assert.equal(keymap.tokenFromInk('', { downArrow: true }), 'down');
    assert.equal(keymap.tokenFromInk('', { return: true }), 'enter');
    assert.equal(keymap.tokenFromInk('', { escape: true }), 'escape');
    assert.equal(keymap.tokenFromInk('', { delete: true }), 'backspace');
    assert.equal(keymap.tokenFromInk('c', { ctrl: true }), 'C-c');
    assert.equal(keymap.tokenFromInk('M', { shift: true }), 'M');
    assert.equal(keymap.tokenFromInk('!', {}), '!');
  });
});

describe('live view colors', () => {
  it('no low-contrast pairs and no background colors; selection is inverse video', () => {
    assert.deepEqual(styles.lowContrastViolations(styles.STYLES), []);
    assert.deepEqual(styles.backgroundViolations({ ...styles.STYLES, ...styles.STATUS_COLORS }), []);
    assert.equal(styles.STYLES.selected.inverse, true);
    assert.equal(styles.isLowContrastPair('white', 'blue'), true, 'the old header (white on blue) is caught');
    assert.equal(styles.lowContrastViolations({ header: { color: 'white', backgroundColor: 'blue' } }).length, 1);
  });

  it('NO_COLOR drops colors but keeps bold, dim and inverse', () => {
    assert.equal(styles.noColor({ NO_COLOR: '1' }), true);
    assert.equal(styles.noColor({}), false);
    assert.deepEqual(styles.textProps('green', { noColor: true }), {});
    assert.deepEqual(styles.textProps('badge', { noColor: true }), { bold: true });
    assert.deepEqual(styles.textProps('selected', { noColor: true }), { inverse: true });
  });

  it('no live view source sets a background color', () => {
    const dir = path.join(__dirname, '..', 'lib', 'interactive', 'live');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && x !== 'styles.js')) {
      assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /backgroundColor|\bbg:/, f);
    }
  });
});

describe('live view words (section 7)', () => {
  it('no jargon in any row, detail, footer, or overlay', async () => {
    const snaps = [fixture.fixtureSnapshot()];
    for (const status of ['paused', 'stopped', 'needs_human', 'failed']) {
      snaps.push(
        variantSnapshot((s) => {
          const l = s.loops.loops[0];
          Object.assign(l, { status, runnerPid: null, lock: null, lockAlive: false });
          if (status === 'failed') l.lastError = 'budget maxHours exceeded (3/2)';
          l.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(l, { space: 'quick-cli' });
        })
      );
    }
    for (const snap of snaps) {
      const { store } = makeStore({ snapshot: snap });
      for (const row of selectableRows(store.rows())) {
        selectKey(store, row.key);
        assert.deepEqual(jargonHits(viewText(store.view(SIZE))), [], row.key);
      }
    }
    const { store } = makeStore();
    for (const open of [['?'], ['m'], ['L'], ['L', 'enter'], ['x'], ['P']]) {
      selectKey(store, 'loop:quick-cli/quick-cli');
      for (const t of open) await store.handleToken(t);
      assert.deepEqual(jargonHits(viewText(store.view(SIZE))), [], open.join(','));
      await store.handleToken('escape');
    }
  });

  it('internal history events are skipped, known ones are plain', () => {
    const row = buildRows(fixture.fixtureSnapshot()).find((r) => r.key === 'loop:quick-cli/quick-cli');
    const detail = require('../lib/interactive/live/detail').detailFor(row, {}, {
      snapshot: fixture.fixtureSnapshot(),
      formatTime: (iso) => fixture.utcTime(iso),
    });
    const text = detail.lines.map((l) => l.text).join('\n');
    assert.match(text, /14:12 m1-count started/);
    assert.doesNotMatch(text, /scheduler|blocked/);
  });
});

describe('loop actions call the library, then make sure a runner exists', () => {
  function fakeLib() {
    const calls = [];
    const lib = {
      calls,
      requestApprove: (n) => (calls.push(['requestApprove', n]), { ok: true, phaseId: 'm2' }),
      requestPause: (n) => (calls.push(['requestPause', n]), { ok: true, status: 'running' }),
      requestResume: (n, o) => (calls.push(['requestResume', n, Boolean(o.force)]), { ok: true, status: 'pending' }),
      requestStop: (n) => (calls.push(['requestStop', n]), { ok: true, status: 'stopped' }),
      retryPhase: (n, o) => (calls.push(['retryPhase', n, o.phaseId]), { ok: true, phaseId: o.phaseId }),
      updateLoopBudget: (n, patch) => (calls.push(['updateLoopBudget', n, patch]), { ok: true }),
      setLoopModel: async (n, patch) => (calls.push(['setLoopModel', n, patch.model]), { ok: true, model: patch.model }),
    };
    const runner = {
      ensureLoopRunner: (n, o) => (calls.push(['ensureLoopRunner', n, Boolean(o.force), o.home]), { ok: true, started: true }),
      continueLoopDetached: async (n) => (calls.push(['continueLoopDetached', n]), { ok: true, started: true, pending: ['m3'] }),
    };
    return { lib, runner, calls };
  }

  it('approve, resume, retry, limits with resume, continue: library then runner', async () => {
    const { lib, runner, calls } = fakeLib();
    const a = createLoopActions({ loop: lib, runner, home: '/tmp/h', space: 's' });
    assert.equal(a.approve('L').message, 'Approved. Running m2.');
    a.resume('L', { force: true });
    a.retry('L', 'm1');
    a.setLimit('L', 'maxTokens', 'none', { resume: true });
    assert.equal((await a.continueLoop('L')).message, 'Continuing L with 1 new step.');
    assert.deepEqual(calls, [
      ['requestApprove', 'L'],
      ['ensureLoopRunner', 'L', false, '/tmp/h'],
      ['requestResume', 'L', true],
      ['ensureLoopRunner', 'L', true, '/tmp/h'],
      ['retryPhase', 'L', 'm1'],
      ['ensureLoopRunner', 'L', false, '/tmp/h'],
      ['updateLoopBudget', 'L', { maxTokens: null }],
      ['requestResume', 'L', true],
      ['ensureLoopRunner', 'L', false, '/tmp/h'],
      ['continueLoopDetached', 'L'],
    ]);
  });

  it('pause and stop never start a runner; bad limits are refused before the library', async () => {
    const { lib, runner, calls } = fakeLib();
    const a = createLoopActions({ loop: lib, runner, home: '/tmp/h', space: null });
    assert.equal(a.pause('L').message, 'L will pause after the current step.');
    assert.equal(a.stop('L').message, 'Stopped L.');
    assert.equal(a.setLimit('L', 'maxRuns', '-3').ok, false);
    assert.equal((await a.setModel('L', 'auto')).message, 'Model set to auto; used from the next step.');
    assert.deepEqual(calls, [['requestPause', 'L'], ['requestStop', 'L'], ['setLoopModel', 'L', 'auto']]);
  });

  it('setModel after a slow check says the model is set but unchecked', async () => {
    const { lib, runner } = fakeLib();
    lib.setLoopModel = async (name, patch) => ({
      ok: true,
      model: patch.model,
      check: { ok: true, checked: false, warning: true, message: `Copilot was slow to answer; continuing with ${patch.model} unchecked.` },
    });
    const a = createLoopActions({ loop: lib, runner, home: '/tmp/h' });
    const r = await a.setModel('L', 'claude-opus-5.5');
    assert.equal(r.ok, true);
    assert.equal(r.warning, true);
    assert.equal(
      r.message,
      'Model set to claude-opus-5.5; used from the next step. Copilot was slow to answer; continuing with claude-opus-5.5 unchecked.'
    );
  });

  it('library refusals come back as one plain line', () => {
    const { lib, runner } = fakeLib();
    lib.requestApprove = () => ({ ok: false, error: 'loop is not waiting for approval (status=running)\nmore' });
    const a = createLoopActions({ loop: lib, runner, home: '/tmp/h' });
    const r = a.approve('L');
    assert.equal(r.ok, false);
    assert.equal(r.message, 'loop is not waiting for approval (status=running)');
  });
});

describe('loop actions against real loop state (fake spawn)', () => {
  let home;
  let cwd;
  let prev;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-cwd-'));
    prev = { home: process.env.AGENTFLEET_HOME, hhome: process.env.HOME };
    process.env.AGENTFLEET_HOME = home;
    process.env.HOME = home;
  });
  afterEach(() => {
    for (const [k, v] of [
      ['AGENTFLEET_HOME', prev.home],
      ['HOME', prev.hhome],
    ]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function fakeSpawn() {
    const calls = [];
    const spawn = (cmd, argv, options) => {
      const child = new EventEmitter();
      child.pid = process.pid;
      child.unref = () => {};
      calls.push({ cmd, argv, options });
      return child;
    };
    spawn.calls = calls;
    return spawn;
  }

  it('approve releases the wait and starts one detached runner', () => {
    const loop = require('../lib/loop');
    const file = path.join(cwd, 'loop.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        name: 'live-loop',
        cwd,
        allow: { commit: false, merge: false, push: false },
        phases: [
          { id: 'm1', type: 'script', eval: { command: ['true'], exitCode: 0 } },
          { id: 'm2', type: 'script', gate: 'approve', eval: { command: ['true'], exitCode: 0 } },
        ],
      })
    );
    loop.startFromFile(file, { quiet: true });
    const s = loop.loadState('live-loop');
    s.status = 'waiting';
    s.gate = { phaseId: 'm2', waiting: true };
    s.phaseId = 'm2';
    s.phaseIndex = 1;
    s.phases = { ...(s.phases || {}), m2: { id: 'm2', status: 'pending' } };
    loop.saveState(s);

    const spawn = fakeSpawn();
    const a = createLoopActions({ env: process.env, home, space: null, spawn });
    const r = a.approve('live-loop');
    assert.equal(r.ok, true, r.message);
    assert.equal(r.message, 'Approved. Running m2.');
    assert.equal(spawn.calls.length, 1);
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['loop', 'resume', 'live-loop']);
    assert.equal(loop.loadState('live-loop').status, 'pending');
    assert.equal(a.approve('live-loop').ok, false, 'a second approve is refused');
  });

  it('continueLoopDetached launches `aflt loop continue` only when there is new work', async () => {
    const runnerEnsure = require('../lib/loop-runner-ensure');
    const loopLib = require('../lib/loop');
    const fakeLoop = (plan) => ({
      safeLoopName: loopLib.safeLoopName,
      readLockInfoFromHome: () => null,
      continueLoop: async () => plan,
    });
    const spawn = fakeSpawn();
    const none = await runnerEnsure.continueLoopDetached('done-loop', {
      home,
      spawn,
      loop: fakeLoop({ ok: false, nothingToDo: true, error: 'nothing new to run in done-loop' }),
    });
    assert.equal(none.ok, false);
    assert.match(none.error, /nothing new/);
    assert.equal(spawn.calls.length, 0);
    const go = await runnerEnsure.continueLoopDetached('done-loop', {
      home,
      spawn,
      loop: fakeLoop({ ok: true, plan: { pendingPhaseIds: ['m3', 'm4'] } }),
    });
    assert.equal(go.ok, true);
    assert.deepEqual(go.pending, ['m3', 'm4']);
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['loop', 'continue', 'done-loop']);
    assert.equal(spawn.calls[0].options.env.AFLT_LOOP_RUNNER_CHILD, '1');
  });
});

describe('collector snapshot enrichment', () => {
  it('adds phases, recent history and eval tail per loop', () => {
    const state = { loops: { loops: [{ name: 'a', status: 'running' }, { name: 'b', status: 'pending' }] } };
    const out = attachLoopDetails(state, {
      statusReport: (n) =>
        n === 'a'
          ? { ok: true, pipeline: [{ id: 'm0', status: 'running' }], historyTail: new Array(12).fill({ event: 'x' }), currentEval: { text: 'ok' } }
          : { ok: false },
    });
    assert.deepEqual(out.loops.loops[0].phases, [{ id: 'm0', status: 'running' }]);
    assert.equal(out.loops.loops[0].historyTail.length, 8);
    assert.equal(out.loops.loops[1].phases, undefined);
    assert.equal(state.loops.loops[0].phases, undefined, 'input is not mutated');
  });
});

describe('live view services', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-svc-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('finds a serving dashboard for this project, else none', () => {
    const home = path.join(dir, 'spaces', 'p1');
    fs.mkdirSync(home, { recursive: true });
    assert.equal(services.findDashboardUrl({ home, fleetRoot: dir, space: 'p1', pidAlive: () => true }), null);
    fs.writeFileSync(path.join(dir, 'dashboard-serve.json'), JSON.stringify({ port: 8791, pid: 123, host: '127.0.0.1' }));
    assert.equal(services.findDashboardUrl({ home, fleetRoot: dir, space: 'p1', pidAlive: () => true }), 'http://127.0.0.1:8791/?space=p1');
    assert.equal(services.findDashboardUrl({ home, fleetRoot: dir, space: 'p1', pidAlive: () => false }), null, 'a dead dashboard is not offered');
    assert.equal(services.makingOfUrl('http://127.0.0.1:8791/?space=p1', 'quick cli'), 'http://127.0.0.1:8791/making-of/quick%20cli?space=p1');
  });

  it('reads the runner log for a loop row', () => {
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.writeFileSync(path.join(dir, 'logs', 'loop-q.log'), 'one\nWARNING: two\n');
    const svc = services.createServices({ home: dir, env: { ...process.env, AGENTFLEET_HOME: dir } });
    assert.deepEqual(svc.readLog({ target: 'loop', name: 'q' }).lines, ['one', 'WARNING: two']);
    assert.match(svc.readLog({ target: 'loop', name: 'none' }).error, /Nothing logged/);
  });

  it('opens URLs with a detached opener (injected spawn)', async () => {
    const calls = [];
    const spawn = (cmd, argv, o) => {
      calls.push({ cmd, argv, o });
      const c = new EventEmitter();
      c.unref = () => {};
      return c;
    };
    const svc = services.createServices({ home: dir, spawn, platform: 'darwin' });
    await svc.openUrl('http://x/');
    assert.deepEqual(calls[0].cmd, 'open');
    assert.deepEqual(calls[0].argv, ['http://x/']);
    assert.equal(calls[0].o.detached, true);
  });
});

describe('live view launch', () => {
  it('--view loops --select NAME are kept for the live view', () => {
    const r = parseInteractiveArgv(['--interactive', '--view', 'loops', '--select', 'quick-cli']);
    assert.equal(r.interactive, true);
    assert.equal(r.view, 'loops');
    assert.equal(r.select, 'quick-cli');
    assert.deepEqual(r.argv, []);
  });

  it('--select PROJECT/LOOP is kept for the live view', () => {
    assert.equal(parseInteractiveArgv(['--interactive', '--select', 'retro/m']).select, 'retro/m');
  });

  it('without a TTY it exits 1 with a message and never hangs', () => {
    const afJs = path.join(__dirname, '..', 'bin', 'af.js');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-tty-'));
    try {
      const r = spawnSync(process.execPath, [afJs, '--interactive'], {
        env: { ...process.env, AGENTFLEET_HOME: home, HOME: home },
        input: '',
        encoding: 'utf8',
        timeout: 20000,
      });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /requires a TTY/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('a global --space (even an unknown or invalid one) is ignored, never an error', () => {
    const afJs = path.join(__dirname, '..', 'bin', 'af.js');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-space-'));
    try {
      for (const space of ['no-such-space', 'bad/name']) {
        const r = spawnSync(process.execPath, [afJs, '--space', space, '--interactive'], {
          env: { ...process.env, AGENTFLEET_HOME: '', HOME: home },
          input: '',
          encoding: 'utf8',
          timeout: 20000,
        });
        assert.equal(r.status, 1);
        assert.match(r.stderr, /requires a TTY/, 'only the TTY check stops it');
        assert.doesNotMatch(r.stderr, /space/i);
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('the help does not offer --space for the live view', () => {
    const afJs = path.join(__dirname, '..', 'bin', 'af.js');
    const r = spawnSync(process.execPath, [afJs, 'help'], { encoding: 'utf8', timeout: 20000 });
    const block = r.stdout.slice(r.stdout.indexOf('  --interactive'), r.stdout.indexOf('  aflt wizard [<recipe>]'));
    assert.match(block, /Live view of every project/);
    assert.doesNotMatch(block, /--space/);
  });

  it('scripts/aflti-live-snapshot.js prints a frame from fixture data', () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'aflti-live-snapshot.js'), '--columns', '90', '--rows', '20'], {
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /aflt · all projects/);
    assert.match(r.stdout, /loop · running/);
    assert.match(r.stdout, /chat ·/);
  });
});
