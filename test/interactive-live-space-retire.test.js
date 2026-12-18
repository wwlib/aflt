'use strict';

/**
 * Zip and delete a whole space from the live view (S). Hermetic: a temp HOME
 * (the fleet root and its named spaces), a temp AGENTFLEET_HOME that is not a
 * space, temp Cursor and Copilot homes, a temp folder for zips, and the real
 * lib/space-retire.js with its test seams (no Herdr, no dashboard probe, a fake
 * isAlive). Nothing is ever killed.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const util = require('../lib/util');
const registry = require('../lib/registry');
const spaceLib = require('../lib/space');
const keymap = require('../lib/interactive/live/keymap');
const { createLiveStore } = require('../lib/interactive/live/store');
const { createSpaceAdmin, explainBlockers, formatSize } = require('../lib/interactive/live/space-admin');
const { collectAllSpaces } = require('../lib/interactive/live/spaces-snapshot');

const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-11T00:00:00.000Z' };
const ENV_KEYS = ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_SPACE', 'PATH'];
const BUSY_PID = 4242;

function hasBin(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).status === 0;
}

const ZIP_SKIP = hasBin('unzip') && (hasBin('zip') || hasBin('python3')) ? false : 'zip/unzip (or python3) not on PATH';

/** A `zip` for boxes that have none: `zip -qry OUT .` through python3's zipfile. */
const ZIP_STUB = `#!/usr/bin/env python3
import os, sys, zipfile
target = [a for a in sys.argv[1:] if not a.startswith('-')][0]
with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk('.'):
        for f in files:
            p = os.path.join(root, f)
            if not os.path.islink(p):
                z.write(p, os.path.relpath(p, '.'))
`;

describe('live view: zip and delete a space', () => {
  let tmp;
  let spacesRoot;
  let zipDir;
  let stubDir;
  let saved;
  let alive;
  let kills;
  let origKill;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-space-retire-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
    zipDir = path.join(tmp, 'zips');
    stubDir = path.join(tmp, 'stub-bin');
    fs.mkdirSync(stubDir, { recursive: true });
    if (!hasBin('zip')) {
      fs.writeFileSync(path.join(stubDir, 'zip'), ZIP_STUB, { mode: 0o755 });
    }
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = path.join(tmp, 'process-home');
    process.env.AGENTFLEET_CURSOR_HOME = path.join(tmp, 'cursor-home');
    process.env.AGENTFLEET_COPILOT_HOME = path.join(tmp, 'copilot-home');
    process.env.PATH = `${stubDir}${path.delimiter}${process.env.PATH || ''}`;
    delete process.env.AFLT_SPACE;
    util.resetSpaceSelection();
    alive = new Set();
    kills = [];
    origKill = process.kill;
    process.kill = (...args) => {
      kills.push(args);
      return true;
    };
  });

  afterEach(() => {
    process.kill = origKill;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    util.resetSpaceSelection();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function homeOf(name) {
    return path.join(spacesRoot, name);
  }

  /** A real named space with `sessions` (ids) in its registry and a run folder each. */
  function makeSpace(name, sessionIds = ['s1']) {
    spaceLib.createSpace(name, { spacesRoot });
    const home = homeOf(name);
    const cwd = path.join(tmp, 'projects', name);
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# keep me\n');
    const sessions = sessionIds.map((id) => ({
      id: `${name}-${id}`,
      title: `${name}-${id}`,
      cwd,
      project: name,
      engine: 'cursor',
      chatId: 'not-a-uuid',
      status: 'active',
      created: '2026-12-10T10:00:00.000Z',
    }));
    registry.saveToHome(home, { version: 1, sessions });
    for (const s of sessions) {
      fs.mkdirSync(path.join(home, 'runs', s.id), { recursive: true });
      fs.writeFileSync(path.join(home, 'runs', s.id, 'output.log'), 'hello\n');
    }
    return { home, cwd, sessions };
  }

  function setRunPid(name, pid) {
    const home = homeOf(name);
    const data = registry.loadFromHome(home);
    data.sessions[0].runPid = pid;
    data.sessions[0].runHost = os.hostname();
    registry.saveToHome(home, data);
  }

  /** A loop that retire sees as active (same state file space-retire.test.js writes). */
  function addActiveLoop(name, loopName) {
    const dir = path.join(homeOf(name), 'loops', loopName);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'state.json'),
      JSON.stringify({
        name: loopName,
        status: 'running',
        active: true,
        phaseIndex: 0,
        phaseId: 'm0',
        attempt: 0,
        step: 'run',
        runsUsed: 0,
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        phases: {},
        history: [],
        definition: { name: loopName, phases: [{ id: 'm0' }] },
      })
    );
  }

  function cleanBaseEnv(extra = {}) {
    return { HOME: tmp, PATH: process.env.PATH, ...extra };
  }

  function makeAdmin(opts = {}) {
    const real = createSpaceAdmin({
      env: { ...process.env },
      baseEnv: opts.baseEnv || cleanBaseEnv(),
      out: zipDir,
      retireOpts: {
        spacesRoot,
        herdrFetch: () => NO_HERDR,
        dashboardProbe: () => ({ info: null, warning: null, blocker: null }),
        isAlive: (pid) => alive.has(pid),
        hostname: os.hostname(),
        ...(opts.retireOpts || {}),
      },
    });
    return opts.wrap ? opts.wrap(real) : real;
  }

  function snapshot() {
    return collectAllSpaces({ spacesRoot, herdrFetch: NO_HERDR, isAlive: () => false });
  }

  function makeStore(spaceAdmin) {
    const store = createLiveStore({
      spaceAdmin: spaceAdmin || makeAdmin(),
      services: { requestRefresh: () => store.setSnapshot(snapshot()) },
    });
    store.setSnapshot(snapshot());
    return store;
  }

  async function press(store, ...tokens) {
    for (const t of tokens) await store.handleToken(t);
  }

  async function type(store, text) {
    for (const ch of text) await store.handleToken(ch);
  }

  /** Leave a space header row so `S` opens the fleet space picker, not zip-this-space. */
  async function pickSpacePicker(store) {
    const chat = store.rows().find((r) => r.type === 'session');
    if (chat) store.state.selectedKey = chat.key;
    else {
      const loop = store.rows().find((r) => r.type === 'loop');
      if (loop) store.state.selectedKey = loop.key;
    }
    await press(store, 'S');
  }

  /** S, move to `name`, enter: runs the checks and the zip up to the next question. */
  async function startOn(store, name) {
    await pickSpacePicker(store);
    assert.equal(store.state.overlay.type, 'spaces');
    const i = store.state.overlay.items.findIndex((it) => it.name === name);
    assert.ok(i >= 0, `${name} is listed`);
    for (let n = 0; n < i; n++) await press(store, 'down');
    await press(store, 'enter');
  }

  function zips() {
    return fs.existsSync(zipDir) ? fs.readdirSync(zipDir).filter((f) => f.endsWith('.zip')) : [];
  }

  function spaceNames() {
    return spaceLib.listNamedSpaceDirs({ spacesRoot }).map((d) => d.name);
  }

  describe('keys', () => {
    it('S is listed (as "spaces") when there is a project, in help under its own area, and absent otherwise', () => {
      const withProject = keymap.keysFor(null, { rowCount: 0, projectCount: 1 });
      const s = withProject.find((k) => k.keys.includes('S'));
      assert.ok(s, 'S offered');
      assert.equal(s.label, 'spaces');
      assert.equal(s.priority, 5);
      assert.deepEqual(s.action, { type: 'open-spaces' });
      assert.ok(!keymap.keysFor(null, { rowCount: 0, projectCount: 0 }).some((k) => k.keys.includes('S')));

      const { sections } = keymap.helpSections();
      const area = sections.find((x) => x.id === 'spaces');
      assert.equal(area.title, 'Whole homes (zip, delete, restore)');
      assert.deepEqual(area.items.map((i) => i.key), ['R', 'S']);
      assert.equal(area.items.find((i) => i.key === 'S').text, 'zip a whole space and delete it (asks first; you type its name)');
    });

    it('the spaces picker and the notice have their own keys', () => {
      const picker = keymap.overlayKeys({ type: 'spaces', items: [], index: 0 });
      assert.equal(picker.find((k) => k.keys.includes('enter')).label, 'zip & delete');
      for (const k of ['up', 'down', 'j', 'k', 'escape']) assert.ok(picker.some((e) => e.keys.includes(k)), k);
      const notice = keymap.overlayKeys({ type: 'notice' });
      assert.deepEqual(notice.map((e) => e.action.type), ['close']);
    });

    it('S is in the store footer only while spaces exist', async () => {
      const empty = makeStore();
      assert.ok(!empty.keysForSelected().some((k) => k.keys.includes('S')));
      assert.equal(await empty.handleToken('S'), false);
      makeSpace('alpha');
      const store = makeStore();
      assert.ok(store.keysForSelected().some((k) => k.keys.includes('S')));
    });
  });

  describe('happy path', { skip: ZIP_SKIP }, () => {
    it('S, enter, then typing the name zips the space, deletes it and keeps the zip; other spaces stay', async () => {
      makeSpace('alpha', ['one', 'two']);
      const beta = makeSpace('beta');
      const store = makeStore();

      await pickSpacePicker(store);
      const picker = store.view({ columns: 110, rows: 30 });
      assert.equal(picker.detail.title, 'Zip and delete a space');
      const text = picker.detail.lines.map((l) => l.text).join(' ');
      assert.match(text, /Zips the whole space \(every project in it\) to a file, then deletes it\. Your project folders are kept\./);
      assert.match(text, /alpha {2}· {2}0 loops, 2 sessions/);
      assert.match(text, /beta {2}· {2}0 loops, 1 session\b/);
      await press(store, 'enter');

      assert.equal(zips().length, 1, 'one zip was written');
      const zip = path.join(zipDir, zips()[0]);
      const o = store.state.overlay;
      assert.equal(o.type, 'input');
      assert.equal(o.purpose, 'retire-space');
      assert.ok(o.prompt.startsWith(`Zipped alpha to ${zip} (`), o.prompt);
      assert.match(o.prompt, /\(\d+(\.\d)? (B|KB|MB)\)\. Delete the space alpha now\?/);
      // #123: the question has the structure of the notice shown after the delete.
      const q = o.prompt.split('\n');
      assert.equal(q[0].replace(/\(\d+(\.\d)? (B|KB|MB)\)\./, '(SIZE).'), `Zipped alpha to ${zip} (SIZE). Delete the space alpha now?`, o.prompt);
      assert.deepEqual(q.slice(1), [
        '',
        'Will remove:',
        '  • its sessions, run logs, loops, memory folder and its Cursor/Copilot chats',
        '',
        'Will keep:',
        '  • your project folders',
        '  • the zip, which is the only copy of the space afterwards',
        '',
        'Type alpha to delete, or esc to cancel.',
      ]);
      // It takes the whole screen, like that notice, so every line is shown.
      const qv = store.view({ columns: 110, rows: 30 });
      assert.equal(qv.full && qv.full.title, 'Delete a space for good');
      const qshown = qv.full.lines.map((l) => l.text);
      assert.ok(qshown.includes('Will remove:') && qshown.includes('Will keep:'), qshown.join('\n'));
      assert.ok(qshown.some((l) => l.startsWith('> ')), 'the typed name is shown');
      assert.equal(o.hint, 'type alpha');
      assert.equal(store.view({ columns: 110, rows: 30 }).full.title, 'Delete a space for good');
      assert.ok(fs.existsSync(homeOf('alpha')), 'nothing deleted before the name is typed');

      await type(store, 'alpha');
      await press(store, 'enter');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, `Deleted space alpha (2 sessions). Its zip is kept at ${zip}.`);
      assert.ok(!fs.existsSync(homeOf('alpha')), 'space folder gone');
      assert.ok(fs.existsSync(zip), 'zip kept');
      assert.deepEqual(spaceNames(), ['beta']);
      assert.equal(registry.loadFromHome(beta.home).sessions.length, 1, 'beta untouched');
      assert.ok(fs.existsSync(path.join(beta.home, 'runs', 'beta-s1', 'output.log')));
      assert.ok(fs.existsSync(path.join(tmp, 'projects', 'alpha', 'SPEC.md')), 'project folder kept');
      assert.deepEqual(store.state.projects, ['beta'], 'the list refreshed');
      assert.deepEqual(kills, [], 'nothing was killed');
    });

    it('the zip step shows "Zipping NAME…" before the work starts', async () => {
      makeSpace('alpha');
      const seen = [];
      const admin = makeAdmin({
        wrap: (real) => ({
          ...real,
          zip: (name) => {
            seen.push(store.state.flash);
            return real.zip(name);
          },
        }),
      });
      const store = makeStore(admin);
      await startOn(store, 'alpha');
      assert.deepEqual(seen, ['Zipping alpha…']);
    });
  });

  describe('blocked before anything is written', { skip: ZIP_SKIP }, () => {
    it('a busy session: a notice with a plain sentence, no zip, space intact, nothing killed', async () => {
      makeSpace('alpha');
      setRunPid('alpha', BUSY_PID);
      alive.add(BUSY_PID);
      const store = makeStore();
      await startOn(store, 'alpha');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.equal(o.title, "Can't delete alpha yet");
      assert.match(o.lines[0], /^The session alpha-s1 is still running\. Select it in the list and press x to stop it/);
      assert.equal(o.lines[o.lines.length - 1], 'Nothing was zipped or deleted. Fix this, then press S again.');
      assert.deepEqual(zips(), []);
      assert.ok(!fs.existsSync(zipDir) || fs.readdirSync(zipDir).length === 0);
      assert.ok(fs.existsSync(path.join(homeOf('alpha'), 'sessions.json')));
      const v = store.view({ columns: 100, rows: 30 });
      assert.equal(v.full.title, "Can't delete alpha yet");
      assert.match(v.full.lines.map((l) => l.text).join(' '), /stop it/);
      assert.equal(v.footerText, 'esc close');
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.deepEqual(kills, []);
    });

    it('an active loop: a notice naming the loop, no zip, space intact', async () => {
      makeSpace('alpha');
      addActiveLoop('alpha', 'demo-loop');
      const store = makeStore();
      await startOn(store, 'alpha');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.match(o.lines[0], /^The loop demo-loop is running\. Select it in the list and press x to stop it, then try again\.$/);
      assert.deepEqual(zips(), []);
      assert.ok(fs.existsSync(path.join(homeOf('alpha'), 'loops', 'demo-loop', 'state.json')));
      assert.deepEqual(kills, []);
    });

    it('an AGENTFLEET_HOME that points elsewhere (as aflt was started): a notice, nothing zipped or deleted', async () => {
      makeSpace('alpha');
      const admin = makeAdmin({ baseEnv: cleanBaseEnv({ AGENTFLEET_HOME: path.join(tmp, 'somewhere-else') }) });
      const store = makeStore(admin);
      await startOn(store, 'alpha');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.match(o.lines[0], /AGENTFLEET_HOME/);
      assert.match(o.lines[0], /somewhere-else/);
      assert.match(o.lines[0], /unset AGENTFLEET_HOME/);
      assert.deepEqual(zips(), []);
      assert.ok(fs.existsSync(homeOf('alpha')));
    });

    it('an AGENTFLEET_HOME exported in the shell that points at the space itself: a notice naming it, nothing zipped or deleted', async () => {
      makeSpace('alpha');
      const admin = makeAdmin({ baseEnv: cleanBaseEnv({ AGENTFLEET_HOME: homeOf('alpha') }) });
      const store = makeStore(admin);
      await startOn(store, 'alpha');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.match(o.lines[0], /AGENTFLEET_HOME pointing at this space/);
      assert.match(o.lines[0], /unset AGENTFLEET_HOME/);
      assert.deepEqual(zips(), []);
      assert.ok(fs.existsSync(homeOf('alpha')));
    });

    it('an AGENTFLEET_HOME that aflt set itself (marker present) does not block the pre-check', () => {
      makeSpace('alpha');
      const admin = makeAdmin({ baseEnv: cleanBaseEnv({ AGENTFLEET_HOME: homeOf('alpha'), AFLT_HOME_INTERNAL: '1' }) });
      const pre = admin.precheck('alpha');
      assert.equal(pre.ok, true, JSON.stringify(pre));
    });
  });

  describe('the question', { skip: ZIP_SKIP }, () => {
    it('esc cancels: space intact, zip kept, the message says nothing was deleted', async () => {
      makeSpace('alpha');
      const store = makeStore();
      await startOn(store, 'alpha');
      const zip = path.join(zipDir, zips()[0]);
      await type(store, 'alp');
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, `Cancelled. Nothing was deleted. The zip is at ${zip}.`);
      assert.ok(fs.existsSync(homeOf('alpha')));
      assert.ok(fs.existsSync(zip));
    });

    it('a wrong name keeps the question open and deletes nothing; the right name then deletes', async () => {
      makeSpace('alpha');
      const store = makeStore();
      await startOn(store, 'alpha');
      await type(store, 'beta');
      await press(store, 'enter');
      assert.equal(store.state.overlay.type, 'input');
      assert.equal(store.state.overlay.message, "That doesn't match alpha. Nothing was deleted.");
      assert.ok(fs.existsSync(homeOf('alpha')));
      assert.equal(zips().length, 1);
      for (let i = 0; i < 4; i++) await press(store, 'backspace');
      await type(store, 'alpha');
      await press(store, 'enter');
      assert.match(store.state.flash, /^Deleted space alpha \(1 session\)\. Its zip is kept at /);
      assert.ok(!fs.existsSync(homeOf('alpha')));
    });

    it('q is typed into the name, it does not cancel', async () => {
      makeSpace('qspace');
      const store = makeStore();
      await startOn(store, 'qspace');
      await type(store, 'q');
      assert.equal(store.state.overlay.type, 'input');
      assert.equal(store.state.overlay.text, 'q');
    });
  });

  describe('the middle step', { skip: ZIP_SKIP }, () => {
    it('a session that becomes busy after the first check: the zip is kept, the notice says so, nothing deleted', async () => {
      makeSpace('alpha');
      setRunPid('alpha', BUSY_PID);
      const admin = makeAdmin({
        wrap: (real) => ({
          ...real,
          zip: (name) => {
            const r = real.zip(name);
            alive.add(BUSY_PID);
            return r;
          },
        }),
      });
      const store = makeStore(admin);
      await startOn(store, 'alpha');
      const zip = path.join(zipDir, zips()[0]);
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.match(o.lines[0], /^The session alpha-s1 is still running\./);
      assert.equal(o.lines[o.lines.length - 1], `The zip is kept at ${zip}. Nothing was deleted.`);
      assert.ok(fs.existsSync(zip));
      assert.ok(fs.existsSync(homeOf('alpha')));
      assert.deepEqual(kills, []);
    });

    it('a failed zip is a flashed sentence and nothing else happens', async () => {
      makeSpace('alpha');
      const admin = makeAdmin({
        wrap: (real) => ({ ...real, zip: (name) => ({ ok: false, message: `Could not zip ${name}: disk full. Nothing was deleted.` }) }),
      });
      const store = makeStore(admin);
      await startOn(store, 'alpha');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'Could not zip alpha: disk full. Nothing was deleted.');
      assert.equal(store.state.flashError, true);
      assert.ok(fs.existsSync(homeOf('alpha')));
    });
  });

  describe('no space is special', { skip: ZIP_SKIP }, () => {
    for (const target of ['alpha', 'default', 'beta']) {
      it(`any space can be deleted: ${target} (spaces: alpha, beta, default)`, async () => {
        for (const n of ['alpha', 'beta', 'default']) makeSpace(n);
        const store = makeStore();
        await startOn(store, target);
        assert.equal(store.state.overlay.type, 'input');
        assert.match(store.state.overlay.prompt, new RegExp(`^Zipped ${target} to `));
        await type(store, target);
        await press(store, 'enter');
        assert.match(store.state.flash, new RegExp(`^Deleted space ${target} \\(1 session\\)\\. Its zip is kept at `));
        assert.deepEqual(spaceNames(), ['alpha', 'beta', 'default'].filter((n) => n !== target));
        assert.deepEqual(kills, []);
      });
    }
  });

  describe('space-admin', () => {
    it('formatSize reads in plain units', () => {
      assert.equal(formatSize(512), '512 B');
      assert.equal(formatSize(1.4 * 1024 * 1024), '1.4 MB');
      assert.equal(formatSize(2048), '2.0 KB');
    });

    it('precheck writes nothing: no zip folder is created, even when it passes', () => {
      makeSpace('alpha');
      const admin = makeAdmin();
      assert.deepEqual(admin.precheck('alpha'), { ok: true, blockers: [] });
      assert.ok(!fs.existsSync(zipDir));
      assert.ok(fs.existsSync(homeOf('alpha')));
    });

    it('precheck of a missing space says so; retire without a zip names the zip as missing', () => {
      const admin = makeAdmin();
      const pre = admin.precheck('nope');
      assert.equal(pre.ok, false);
      assert.match(pre.blockers[0], /no space called nope/);
      makeSpace('alpha');
      const r = admin.retire('alpha', path.join(zipDir, 'missing.zip'));
      assert.equal(r.ok, false);
      assert.match(r.message, /^Could not delete alpha: .*\. Its zip is at .*missing\.zip\.$/);
      assert.ok(fs.existsSync(homeOf('alpha')));
    });

    it('an empty space can be zipped and deleted too', { skip: ZIP_SKIP }, () => {
      spaceLib.createSpace('blank', { spacesRoot });
      const admin = makeAdmin();
      const z = admin.zip('blank');
      assert.equal(z.ok, true);
      assert.ok(z.bytes > 0 && /^\d/.test(z.size));
      assert.equal(admin.plan('blank', z.zip).ok, true);
      assert.equal(admin.retire('blank', z.zip).message, `Deleted space blank (0 sessions). Its zip is kept at ${z.zip}.`);
      assert.ok(!fs.existsSync(homeOf('blank')));
    });
  });

  describe('explainBlockers', () => {
    const cases = [
      [{ code: 'env_override', key: 'AGENTFLEET_HOME', value: '/x/elsewhere', message: 'm', hint: 'h' }, /AGENTFLEET_HOME.*\/x\/elsewhere.*unset AGENTFLEET_HOME/],
      [{ code: 'env_override', key: 'COPILOT_HOME', value: '/c', message: 'm', hint: 'h' }, /COPILOT_HOME is set.*unset COPILOT_HOME/],
      [{ code: 'launchagent', message: 'm', hint: 'h' }, /LaunchAgent.*service uninstall/],
      [{ code: 'dashboard_live', port: 8799, message: 'm' }, /dashboard is serving alpha.*8799.*Stop it yourself/],
      [{ code: 'dashboard_stale', message: 'm' }, /leftover dashboard record/],
      [{ code: 'dashboard_other_home', message: 'm' }, /not serving alpha/],
      [{ code: 'dashboard_pid_reuse', message: 'm' }, /not listening any more/],
      [{ code: 'dashboard_serve_invalid', message: 'm' }, /cannot be read/],
      [{ code: 'loop_active', loop: 'my-loop', message: 'm' }, /The loop my-loop is running\. Select it in the list and press x to stop it, then try again\./],
      [{ code: 'session_busy', title: 'worker-1', message: 'session "worker-1" appears busy (running via headless)' }, /session worker-1 is still running.*press x to stop it/],
      [{ code: 'session_busy', title: 'pane-2', message: 'session "pane-2" appears busy (live pane (idle) via herdr)' }, /session pane-2 has a Herdr pane open/],
      [{ code: 'session_busy', id: 'abc', message: 'session "abc" appears busy (waiting via herdr)' }, /session abc is waiting for you/],
      [{ code: 'archive_required', message: 'archive not found: /z.zip' }, /no good zip of alpha.*Press S/],
      [{ code: 'archive_stale', message: 'm' }, /zip no longer matches alpha.*fresh zip/],
      [{ code: 'memory_unpushed', message: 'memory repo has 2 uncommitted change(s): /m' }, /memory folder of alpha.*2 uncommitted/],
      [{ code: 'purge_plan', message: 'one or more purge dry-runs reported ok:false' }, /cannot be removed cleanly/],
      [{ code: 'SPACE_NOT_FOUND', message: 'm' }, /no space called alpha/],
      [{ code: 'SPACE_INVALID', message: 'm' }, /not a valid space name/],
      [{ code: 'something_new', message: 'Strange thing happened', hint: 'Do the thing' }, /^Strange thing happened\. Do the thing$/],
      [{ code: 'something_new', message: 'Only a message' }, /^Only a message$/],
    ];
    const INTENDED_FLAGS = new Set(['launchagent']);

    for (const [blocker, re] of cases) {
      it(`${blocker.code}${blocker.key ? ` (${blocker.key})` : ''}: one plain sentence`, () => {
        const out = explainBlockers({ space: 'alpha', blockers: [blocker] });
        assert.equal(out.length, 1);
        assert.ok(out[0].length > 0);
        assert.match(out[0], re);
        assert.ok(!out[0].includes('\n'));
        if (!INTENDED_FLAGS.has(blocker.code)) assert.doesNotMatch(out[0], /--/);
        assert.doesNotMatch(out[0], /runPid|runner\.lock|registry/);
      });
    }

    it('takes a bare list and a space name too, and returns one sentence per blocker', () => {
      const out = explainBlockers([{ code: 'loop_active', loop: 'a' }, { code: 'loop_active', loop: 'b' }], 'alpha');
      assert.equal(out.length, 2);
      assert.match(out[0], /loop a /);
      assert.match(out[1], /loop b /);
      assert.deepEqual(explainBlockers({ blockers: [] }), []);
      assert.deepEqual(explainBlockers(null), []);
    });
  });

  describe('the live view never stops anything', () => {
    it('does not call process.kill through any of the flows (blocked, cancelled, deleted)', async () => {
      makeSpace('alpha');
      setRunPid('alpha', BUSY_PID);
      alive.add(BUSY_PID);
      const store = makeStore();
      await startOn(store, 'alpha');
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.deepEqual(kills, []);
    });

    it('index.js wires a space admin with the pre-aflt environment', () => {
      const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'interactive', 'live', 'index.js'), 'utf8');
      assert.match(src, /spaceAdmin: deps\.spaceAdmin \|\| createSpaceAdmin\(\{ env: process\.env, baseEnv \}\)/);
    });
  });
});
