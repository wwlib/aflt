'use strict';

/**
 * Delete a project from the live view (D, v for legacy soft-archived rows).
 * Hermetic: temp HOME (fleet root and named spaces), temp AGENTFLEET_HOME,
 * temp Cursor and Copilot homes, and a temp project folder that must survive
 * a delete.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const util = require('../lib/util');
const registry = require('../lib/registry');
const loop = require('../lib/loop');
const { workspaceHash } = require('../lib/cursor');
const keymap = require('../lib/interactive/live/keymap');
const { buildRows } = require('../lib/interactive/live/rows');
const { createLiveStore } = require('../lib/interactive/live/store');
const { createProjectAdmin } = require('../lib/interactive/live/project-admin');
const { collectAllSpaces } = require('../lib/interactive/live/spaces-snapshot');

const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-09T00:00:00.000Z' };
const UUID_PHASE = '11111111-1111-4111-8111-111111111111';
const UUID_INIT = '22222222-2222-4222-8222-222222222222';
const UUID_OTHER = '33333333-3333-4333-8333-333333333333';
const ENV_KEYS = ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_SPACE'];

describe('live view: delete a project', () => {
  let tmp;
  let spacesRoot;
  let homeA;
  let homeB;
  let saved;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-archive-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
    homeA = path.join(spacesRoot, 'alpha');
    homeB = path.join(spacesRoot, 'beta');
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = path.join(tmp, 'process-home');
    process.env.AGENTFLEET_CURSOR_HOME = path.join(tmp, 'cursor-home');
    process.env.AGENTFLEET_COPILOT_HOME = path.join(tmp, 'copilot-home');
    delete process.env.AFLT_SPACE;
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

  /**
   * A wizard-style project in `home`: loop `name` with its root, one phase
   * session (with a Cursor chat on disk), a worker under the phase, the
   * loop-init session, and an unrelated session in the same folder.
   */
  function seedProject(home, name, opts = {}) {
    const cwd = path.join(tmp, 'projects', `${path.basename(home)}-${name}`);
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# keep me\n');
    const ids = { root: `root-${name}`, phase: `phase-${name}`, worker: `worker-${name}`, init: `init-${name}`, other: `other-${name}` };
    const base = { cwd, project: name, status: 'active', created: '2026-12-09T10:00:00.000Z' };
    const sessions = [
      { ...base, id: ids.root, title: `loop-${name}`, kind: 'loop', loopName: name, role: 'master', engine: 'cursor', chatId: `loop-container-${name}`, tags: ['loop', name, 'loop-root'], parent: null },
      { ...base, id: ids.phase, title: `${name}-m0`, role: 'worker', engine: 'cursor', chatId: UUID_PHASE, tags: ['loop', name, 'loop-phase'], parent: ids.root },
      { ...base, id: ids.worker, title: `${name}-helper`, role: 'worker', engine: 'cursor', chatId: 'not-a-uuid', parent: ids.phase },
      { ...base, id: ids.init, title: `loop-init-${name}`, engine: 'cursor', chatId: UUID_INIT, tags: ['loop', `loop-init-${name}`, 'loop-phase'], parent: null },
      { ...base, id: ids.other, title: `notes-${name}`, engine: 'cursor', chatId: UUID_OTHER, project: 'unrelated', parent: null },
    ];
    registry.saveToHome(home, { version: 1, sessions });
    for (const id of Object.values(ids)) {
      fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
      fs.writeFileSync(path.join(home, 'runs', id, 'output.log'), 'hello\n');
    }
    const chatDir = path.join(process.env.AGENTFLEET_CURSOR_HOME, 'chats', workspaceHash(cwd), UUID_PHASE);
    fs.mkdirSync(chatDir, { recursive: true });
    fs.writeFileSync(path.join(chatDir, 'store.db'), 'x');
    const dir = path.join(home, 'loops', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify({
        name,
        status: opts.status || 'completed',
        definition: { name, cwd, project: name, engine: 'cursor', phases: [{ id: 'm0', prompt: 'build it' }] },
        phases: { m0: { status: opts.status === 'running' ? 'running' : 'passed', sessionId: ids.phase, attempts: 1 } },
        phaseIndex: 0,
        phaseId: 'm0',
        loopRootSessionId: ids.root,
        startedAt: '2026-12-09T10:00:00.000Z',
        updatedAt: new Date().toISOString(),
        history: [],
      })
    );
    if (opts.lockPid) {
      fs.writeFileSync(path.join(dir, 'runner.lock'), `${opts.lockPid}\n${os.hostname()}\n${new Date().toISOString()}\n{}\n`);
    }
    return { cwd, ids, chatDir, dir };
  }

  function snapshot() {
    return collectAllSpaces({ spacesRoot, herdrFetch: NO_HERDR, isAlive: () => false });
  }

  function makeStore() {
    const store = createLiveStore({ projectAdmin: createProjectAdmin({ env: process.env }), services: {} });
    store.setSnapshot(snapshot());
    return store;
  }

  function refresh(store) {
    store.setSnapshot(snapshot());
  }

  async function press(store, ...tokens) {
    for (const t of tokens) await store.handleToken(t);
  }

  async function type(store, text) {
    for (const ch of text) await store.handleToken(ch);
  }

  function byId(home) {
    return new Map(registry.loadFromHome(home).sessions.map((s) => [s.id, s]));
  }

  function keyList(row, ctx = { rowCount: 1 }) {
    return keymap.keysFor(row, ctx).flatMap((k) => k.keys);
  }

  describe('keys', () => {
    it('D on loop, step and session rows; v everywhere; soft archive keys removed', () => {
      const ref = { name: 'demo', space: 'alpha', home: '/h' };
      const loopRow = { type: 'loop', name: 'demo', ref, hasPhases: false, status: { kind: 'finished' }, loop: {} };
      const phaseRow = { type: 'phase', loopName: 'demo', loopRef: ref, loopStatus: { kind: 'finished' }, phase: { id: 'm0', status: 'passed' } };
      const sessionRow = { type: 'session', stateKey: 'idle', ref: { id: 's', title: 's' }, session: { id: 's', title: 's' } };
      for (const row of [loopRow, phaseRow, sessionRow, { ...loopRow, archived: true }]) {
        const keys = keyList(row);
        assert.ok(keys.includes('D'), `${row.type} offers D`);
        assert.ok(!keys.includes('A') && !keys.includes('u'), `${row.type} has no soft-archive keys`);
        assert.ok(keys.includes('v'), 'v is global');
      }
      const action = keymap.resolveKey('D', loopRow, { rowCount: 1 });
      assert.deepEqual({ type: action.type, op: action.op, kind: action.kind, name: action.name }, { type: 'project', op: 'delete', kind: 'loop', name: 'demo' });
      assert.equal(keymap.resolveKey('D', phaseRow, { rowCount: 1 }).name, 'demo', 'a step acts on its loop');
      assert.equal(keymap.resolveKey('A', loopRow, { rowCount: 1 }), null);
    });

    it('the footer labels mention delete and show archived; help lists D and v', () => {
      const labels = keymap.keysFor({ type: 'session', stateKey: 'idle', ref: { id: 's' }, session: { id: 's', title: 's' } }, { rowCount: 1 }).map((k) => k.label);
      assert.ok(labels.includes('delete') && labels.includes('show archived'));
      assert.ok(!labels.includes('archive'));
      const { sections } = keymap.helpSections();
      const items = sections.flatMap((s) => s.items);
      for (const key of ['D', 'v']) assert.ok(items.some((i) => i.key === key), `help lists ${key}`);
      assert.ok(!items.some((i) => i.key === 'A' || i.key === 'u'));
      const text = JSON.stringify(sections);
      assert.doesNotMatch(text, /\b(remove|purge|rm)\b/i);
    });
  });

  describe('rows', () => {
    const snap = (archived) => ({
      generatedAt: '2026-12-09T10:00:00.000Z',
      sessions: [
        { id: 'r1', title: 'loop-demo', kind: 'loop', loopName: 'demo', archived, space: 'alpha', home: '/h' },
        { id: 's1', title: 'notes', archived, space: 'alpha', home: '/h' },
      ],
      loops: { ok: true, loops: [{ name: 'demo', status: 'completed', loopRootSessionId: 'r1', space: 'alpha', home: '/h' }] },
    });

    it('an archived loop root hides the loop row; show archived lists it marked archived', () => {
      assert.ok(buildRows(snap(false), { selectedKey: 'loop:alpha/demo' }).some((r) => r.key === 'loop:alpha/demo'));
      const hidden = buildRows(snap(true));
      assert.ok(!hidden.some((r) => r.type === 'loop' || r.type === 'session'));
      const shown = buildRows(snap(true), { showArchived: true });
      const loopRow = shown.find((r) => r.key === 'loop:alpha/demo');
      assert.equal(loopRow.archived, true);
      assert.equal(shown.find((r) => r.key === 'session:alpha/s1').archived, true);
    });

    it('a loop that never had a root session is never hidden', () => {
      const s = snap(true);
      s.loops.loops[0].loopRootSessionId = null;
      assert.ok(buildRows(s, { selectedKey: 'loop:alpha/demo' }).some((r) => r.key === 'loop:alpha/demo'));
    });

    it('show archived marks the row in the list and the header', async () => {
      const store = createLiveStore({ services: {} });
      store.setSnapshot(snap(true));
      assert.ok(!store.rows().some((r) => r.type === 'loop'));
      await store.handleToken('v');
      assert.match(store.state.flash, /legacy soft-archived/i);
      const v = store.view({ columns: 120, rows: 30 });
      assert.match(v.header.left, /archived shown/);
      const line = v.list.find((l) => l.key === 'loop:alpha/demo');
      assert.ok(line.segs.some((s) => /archived/.test(s.text)));
    });
  });

  describe('delete', () => {
    it('refuses while the loop is running: no question, the message points to x', async () => {
      const a = seedProject(homeA, 'demo', { status: 'running', lockPid: process.pid });
      const store = makeStore();
      store.state.selectedKey = 'loop:alpha/demo';
      assert.equal(store.selectedRow().status.kind, 'running');
      await press(store, 'D');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'demo is running. Press x to stop it first, then delete it.');
      const admin = createProjectAdmin({ env: process.env });
      const r = admin.check({ name: 'demo', space: 'alpha', home: homeA }, 'loop', 'delete');
      assert.equal(r.ok, false);
      assert.match(r.message, /Press x/);
    });
    it('a typed name that does not match deletes nothing; the exact name deletes the project, not the folder', async () => {
      const a = seedProject(homeA, 'demo');
      const b = seedProject(homeB, 'demo');
      const store = makeStore();
      store.state.selectedKey = 'loop:alpha/demo';
      await press(store, 'D');
      const o = store.state.overlay;
      assert.equal(o.type, 'input');
      assert.equal(
        o.prompt,
        `Delete demo for good? This deletes aflt's record of it, its run logs, its results and plans, and its Cursor/Copilot agent chats. Your project folder (${a.cwd}) is kept. This can't be undone. Type demo to delete, or esc to cancel.`
      );
      await type(store, 'dem');
      await press(store, 'enter');
      assert.match(store.state.overlay.message, /doesn't match/);
      assert.equal(byId(homeA).size, 5, 'nothing deleted');
      assert.ok(fs.existsSync(a.dir));

      await press(store, 'o', 'enter');
      assert.equal(store.state.overlay, null);
      assert.match(store.state.flash, /Deleted demo\. Your project folder is kept\./);
      const left = byId(homeA);
      assert.deepEqual([...left.keys()], [a.ids.other], 'root, children and loop-init are gone; the unrelated session stays');
      for (const id of [a.ids.root, a.ids.phase, a.ids.worker, a.ids.init]) {
        assert.ok(!fs.existsSync(path.join(homeA, 'runs', id)), `runs/${id} gone`);
      }
      assert.ok(fs.existsSync(path.join(homeA, 'runs', a.ids.other)));
      assert.ok(!fs.existsSync(a.chatDir), 'the Cursor chat is gone');
      assert.ok(!fs.existsSync(a.dir), 'loops/demo is gone');
      assert.ok(!loop.listLoopNamesInHome(homeA).includes('demo'), 'loop status no longer lists it');
      assert.ok(fs.existsSync(path.join(a.cwd, 'SPEC.md')), 'the project folder is kept');

      assert.equal(byId(homeB).size, 5, 'beta registry untouched');
      assert.ok(fs.existsSync(b.dir), 'beta loops/demo untouched');
      assert.ok(fs.existsSync(b.chatDir), 'beta Cursor chat untouched');
      for (const id of Object.values(b.ids)) assert.ok(fs.existsSync(path.join(homeB, 'runs', id)));

      refresh(store);
      store.state.selectedKey = 'loop:beta/demo';
      const keys = store.rows().map((r) => r.key);
      assert.ok(!keys.includes('loop:alpha/demo'));
      assert.ok(keys.includes('loop:beta/demo'));
    });

    it('esc cancels without deleting', async () => {
      const a = seedProject(homeA, 'demo');
      const store = makeStore();
      store.state.selectedKey = 'loop:alpha/demo';
      await press(store, 'D');
      await type(store, 'demo');
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.equal(byId(homeA).size, 5);
      assert.ok(fs.existsSync(a.dir));
    });

    it('refuses while the loop is running', async () => {
      const a = seedProject(homeA, 'demo', { status: 'running', lockPid: process.pid });
      const store = makeStore();
      store.state.selectedKey = 'loop:alpha/demo';
      await press(store, 'D');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'demo is running. Press x to stop it first, then delete it.');
      const r = createProjectAdmin({ env: process.env }).remove({ name: 'demo', space: 'alpha', home: homeA }, 'loop');
      assert.equal(r.ok, false);
      assert.equal(byId(homeA).size, 5);
      assert.ok(fs.existsSync(a.dir));
    });

    it('the loop state folder is deleted only inside a fleet home, never through a symlink', () => {
      const admin = createProjectAdmin({ env: process.env });
      const outside = path.join(tmp, 'elsewhere');
      fs.mkdirSync(path.join(outside, 'loops', 'demo'), { recursive: true });
      assert.equal(admin.loopStateDir(outside, 'demo'), null, 'not a fleet home');
      fs.mkdirSync(path.join(homeA, 'loops'), { recursive: true });
      fs.symlinkSync(path.join(outside, 'loops', 'demo'), path.join(homeA, 'loops', 'linked'));
      assert.equal(admin.loopStateDir(homeA, 'linked'), null, 'symlink');
      assert.equal(admin.loopStateDir(homeA, '..'), null);
      assert.equal(admin.loopStateDir(homeA, 'a/b'), null);
      fs.mkdirSync(path.join(homeA, 'loops', 'real'));
      assert.equal(admin.loopStateDir(homeA, 'real'), path.join(homeA, 'loops', 'real'));
    });
  });
});
