'use strict';

/**
 * Restore a zipped space from the live view (R). Hermetic: a temp HOME (the fleet
 * root and its named spaces), temp Cursor and Copilot homes, a temp folder for zips
 * (also the picker's folder), the real lib/space-retire.js to make zips and the real
 * lib/space-restore.js with a fake isAlive. Order of the picker is set with utimes,
 * so nothing here reads the clock. Nothing is ever killed.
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
const { createSpaceAdmin } = require('../lib/interactive/live/space-admin');
const { collectAllSpaces } = require('../lib/interactive/live/spaces-snapshot');

const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-11T00:00:00.000Z' };
const ENV_KEYS = ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_SPACE', 'PATH'];

function hasBin(name) {
  return spawnSync('sh', ['-c', 'command -v ' + name], { encoding: 'utf8' }).status === 0;
}

const ZIP_SKIP = hasBin('unzip') && (hasBin('zip') || hasBin('python3')) ? false : 'zip/unzip (or python3) not on PATH';

const ZIP_STUB = [
  '#!/usr/bin/env python3',
  'import os, sys, zipfile',
  "target = [a for a in sys.argv[1:] if not a.startswith('-')][0]",
  "with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as z:",
  "    for root, dirs, files in os.walk('.'):",
  '        for f in files:',
  '            p = os.path.join(root, f)',
  '            if not os.path.islink(p):',
  "                z.write(p, os.path.relpath(p, '.'))",
  '',
].join('\n');

describe('live view: restore a zipped space', () => {
  let tmp;
  let spacesRoot;
  let zipDir;
  let stubDir;
  let saved;
  let kills;
  let origKill;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-live-space-restore-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
    zipDir = path.join(tmp, 'aflt-archives');
    stubDir = path.join(tmp, 'stub-bin');
    fs.mkdirSync(stubDir, { recursive: true });
    if (!hasBin('zip')) fs.writeFileSync(path.join(stubDir, 'zip'), ZIP_STUB, { mode: 0o755 });
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = path.join(tmp, 'process-home');
    process.env.AGENTFLEET_CURSOR_HOME = path.join(tmp, 'cursor-home');
    process.env.AGENTFLEET_COPILOT_HOME = path.join(tmp, 'copilot-home');
    process.env.PATH = stubDir + path.delimiter + (process.env.PATH || '');
    delete process.env.AFLT_SPACE;
    util.resetSpaceSelection();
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

  const homeOf = (name) => path.join(spacesRoot, name);

  function makeSpace(name, sessionIds = ['s1'], marker = 'v1') {
    spaceLib.createSpace(name, { spacesRoot });
    const home = homeOf(name);
    const cwd = path.join(tmp, 'projects', name);
    fs.mkdirSync(cwd, { recursive: true });
    const sessions = sessionIds.map((id) => ({
      id: name + '-' + id,
      title: name + '-' + id,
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
      fs.writeFileSync(path.join(home, 'runs', s.id, 'output.log'), marker + '\n');
    }
    return { home, sessions };
  }

  function makeAdmin(opts = {}) {
    return createSpaceAdmin({
      env: { ...process.env },
      baseEnv: { HOME: tmp, PATH: process.env.PATH },
      out: zipDir,
      which: opts.which,
      retireOpts: { spacesRoot, herdrFetch: () => NO_HERDR, dashboardProbe: () => ({ info: null, warning: null, blocker: null }), isAlive: () => false, hostname: os.hostname() },
      restoreOpts: { spacesRoot, isAlive: () => false, hostname: os.hostname() },
    });
  }

  function snapshot() {
    return collectAllSpaces({ spacesRoot, herdrFetch: NO_HERDR, isAlive: () => false });
  }

  function makeStore(admin) {
    const store = createLiveStore({ spaceAdmin: admin || makeAdmin(), services: { requestRefresh: () => store.setSnapshot(snapshot()) } });
    store.setSnapshot(snapshot());
    return store;
  }

  async function press(store, ...tokens) {
    for (const t of tokens) await store.handleToken(t);
  }

  async function type(store, text) {
    for (const ch of text) await store.handleToken(ch);
  }

  const frame = (store, columns = 110, rows = 30) => store.view({ columns, rows });
  const textOf = (v) => (v.full ? v.full.lines : v.detail.lines).map((l) => l.text).join(' ').replace(/\s+/g, ' ');

  /** A zip of space 'name' made the way S makes it; the space is then deleted unless keep. */
  function zipOf(name, { keep = false, mtime } = {}) {
    const r = makeAdmin().zip(name);
    assert.ok(r.ok, r.message);
    if (mtime) fs.utimesSync(r.zip, mtime, mtime);
    if (!keep) fs.rmSync(homeOf(name), { recursive: true, force: true });
    return r.zip;
  }

  const spaceNames = () => spaceLib.listNamedSpaceDirs({ spacesRoot }).map((d) => d.name);

  describe('the key', () => {
    it('R is always offered, labelled restore, listed in help under its own area, and the S key still works', () => {
      for (const projectCount of [0, 1]) {
        const k = keymap.keysFor(null, { rowCount: 0, projectCount }).find((e) => e.keys.includes('R'));
        assert.ok(k, 'R offered with ' + projectCount + ' projects');
        assert.equal(k.label, 'restore');
        assert.deepEqual(k.action, { type: 'open-restore' });
      }
      const area = keymap.helpSections().sections.find((x) => x.id === 'spaces');
      assert.deepEqual(area.items.map((i) => i.key), ['R', 'S']);
      assert.match(area.items[0].text, /^bring back a zipped space/);
    });

    it('a picker, an exists menu and the preview each have their own keys; a restore is only one enter on the preview', () => {
      for (const type of ['restore-zips', 'restore-exists']) {
        const ks = keymap.overlayKeys({ type, items: [], index: 0 });
        for (const k of ['up', 'down', 'j', 'k', 'enter', 'escape']) assert.ok(ks.some((e) => e.keys.includes(k)), type + ' ' + k);
      }
      const prev = keymap.overlayKeys({ type: 'restore-preview' });
      assert.equal(prev.find((e) => e.keys.includes('enter')).label, 'restore');
      assert.ok(prev.some((e) => e.keys.includes('escape')));
    });
  });

  describe('before the picker', () => {
    it('without unzip the picker never opens: a plain notice says so and nothing is written', async () => {
      const store = makeStore(makeAdmin({ which: (name) => (name === 'zip' ? '/usr/bin/zip' : null) }));
      await press(store, 'R');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.equal(o.title, "Can't restore a space yet");
      assert.match(o.lines[0], /^`unzip` is not installed \(or not on your PATH\), and a space cannot be restored without it\.$/);
      assert.equal(o.lines[o.lines.length - 1], 'Nothing was written. Install them, then press R again.');
      assert.deepEqual(spaceNames(), []);
    });
  });

  describe('the picker', { skip: ZIP_SKIP }, () => {
    it('lists the zips newest first with their size, then a row to type a path; an empty folder says so', async () => {
      makeSpace('alpha');
      makeSpace('beta');
      const a = zipOf('alpha', { mtime: new Date(2026, 0, 1) });
      const b = zipOf('beta', { mtime: new Date(2026, 5, 1) });
      const store = makeStore();
      await press(store, 'R');
      const o = store.state.overlay;
      assert.equal(o.type, 'restore-zips');
      assert.deepEqual(o.items.map((i) => i.path || null), [b, a, null]);
      const text = textOf(frame(store));
      assert.equal(frame(store).detail.title, 'Restore a space');
      assert.match(text, /Zips in ~\/aflt-archives, newest first:/);
      assert.match(text, new RegExp('▸ ' + path.basename(b).replace(/[.]/g, '\\.') + ' · \\d+(\\.\\d)? (B|KB|MB)'));
      assert.match(text, /Type the path to a zip…/);
      await press(store, 'down', 'down', 'up');
      assert.equal(store.state.overlay.index, 1);
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'Cancelled. Nothing was written.');

      fs.rmSync(zipDir, { recursive: true, force: true });
      await press(store, 'R');
      assert.deepEqual(store.state.overlay.items.map((i) => i.type), ['path']);
      assert.match(textOf(frame(store)), /No zips found in ~\/aflt-archives\. Type the path to one\./);
    });
  });

  describe('restoring', { skip: ZIP_SKIP }, () => {
    it('R, enter shows what will happen and writes nothing; enter again restores it and shows the result', async () => {
      makeSpace('alpha', ['one', 'two'], 'keep-me');
      zipOf('alpha');
      assert.deepEqual(spaceNames(), []);
      const store = makeStore();
      await press(store, 'R', 'enter');

      const o = store.state.overlay;
      assert.equal(o.type, 'restore-preview');
      const v = frame(store);
      assert.equal(v.full.title, 'Restore alpha?');
      const text = textOf(v);
      assert.match(text, /This will bring back the space alpha/);
      assert.match(text, /with \d+ files, 2 sessions and 0 loops\./);
      assert.match(text, /Nothing has been written yet\. Press enter to restore, or esc to cancel\.$/);
      assert.equal(v.footerText.includes('enter restore'), true, v.footerText);
      assert.deepEqual(spaceNames(), [], 'the preview wrote nothing');

      await press(store, 'enter');
      assert.equal(store.state.overlay.type, 'notice');
      assert.equal(store.state.overlay.title, 'Restored alpha');
      assert.match(store.state.overlay.lines.join('\n'), /Open it with P \(show projects\), or press S to zip a space again\./);
      assert.deepEqual(spaceNames(), ['alpha']);
      assert.equal(registry.loadFromHome(homeOf('alpha')).sessions.length, 2);
      assert.equal(fs.readFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-one', 'output.log'), 'utf8'), 'keep-me\n');
      assert.equal(store.state.flash, 'Restored space alpha (2 sessions).');
      assert.deepEqual(store.state.projects, ['alpha'], 'the list refreshed');
      await press(store, 'escape');
      assert.equal(store.state.overlay, null);
      assert.deepEqual(kills, []);
    });

    it('esc on the preview cancels and leaves nothing behind', async () => {
      makeSpace('alpha');
      zipOf('alpha');
      const store = makeStore();
      await press(store, 'R', 'enter', 'escape');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'Cancelled. Nothing was written.');
      assert.deepEqual(spaceNames(), []);
    });

    it('a space with that name already exists: the old one stays, and a new name restores the zip next to it', async () => {
      makeSpace('alpha', ['old'], 'old-data');
      zipOf('alpha', { keep: true });
      const store = makeStore();
      await press(store, 'R', 'enter');

      const o = store.state.overlay;
      assert.equal(o.type, 'restore-exists');
      assert.deepEqual(o.items.map((i) => i.type), ['rename', 'replace', 'cancel']);
      const text = textOf(frame(store));
      assert.match(text, /A space called alpha already exists\. What should happen\?/);
      assert.match(text, /Restore it under a new name \(the existing alpha stays as it is\)/);
      assert.match(text, /Replace the existing alpha with the zip \(the current alpha folder is moved to ~\/\.agentfleet\/restore-backups, not deleted\)/);
      assert.equal(o.index, 0, 'the safe choice is first');

      await press(store, 'enter');
      assert.equal(store.state.overlay.purpose, 'restore-name');
      assert.match(store.state.overlay.prompt, /^A space called alpha already exists\. Type a new name to restore the zip under, or esc to cancel\. Nothing is written yet\.$/);
      assert.equal(frame(store).detail.title, 'Restore a space');

      await type(store, 'alpha');
      await press(store, 'enter');
      assert.equal(store.state.overlay.purpose, 'restore-name', 'the same name asks again');
      assert.match(store.state.overlay.message, /A space called alpha exists too\. Try another name\./);

      await press(store, 'backspace', 'backspace', 'backspace', 'backspace', 'backspace');
      await type(store, 'bad name!');
      await press(store, 'enter');
      assert.equal(store.state.overlay.purpose, 'restore-name');
      assert.match(store.state.overlay.message, /"bad name!" is not a usable name\./);

      await press(store, ...Array.from('bad name!').map(() => 'backspace'));
      await type(store, 'alpha-2');
      await press(store, 'enter');
      assert.equal(store.state.overlay.type, 'restore-preview');
      assert.equal(frame(store).full.title, 'Restore alpha-2?');
      assert.deepEqual(spaceNames(), ['alpha'], 'still nothing written');

      await press(store, 'enter');
      assert.deepEqual(spaceNames().sort(), ['alpha', 'alpha-2']);
      assert.equal(fs.readFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-old', 'output.log'), 'utf8'), 'old-data\n', 'the existing space is untouched');
      assert.ok(fs.existsSync(path.join(homeOf('alpha-2'), 'sessions.json')));
    });

    it('replacing is its own choice, says the old folder is moved (not deleted) before anything happens, and keeps a backup', async () => {
      makeSpace('alpha', ['old'], 'old-data');
      zipOf('alpha', { keep: true });
      fs.writeFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-old', 'output.log'), 'changed-after-zip\n');
      const store = makeStore();
      await press(store, 'R', 'enter', 'down', 'enter');

      assert.equal(store.state.overlay.type, 'restore-preview');
      assert.equal(store.state.overlay.overwrite, true);
      const text = textOf(frame(store));
      assert.match(text, /The space alpha that is there now is moved to ~\/\.agentfleet\/restore-backups first \(not deleted\), and replaced by the one in the zip\./);
      assert.equal(fs.readFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-old', 'output.log'), 'utf8'), 'changed-after-zip\n', 'nothing moved yet');
      const backups = path.join(tmp, '.agentfleet', 'restore-backups');
      assert.ok(!fs.existsSync(backups));

      await press(store, 'enter');
      assert.equal(fs.readFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-old', 'output.log'), 'utf8'), 'old-data\n', 'the zip content is back');
      const kept = fs.readdirSync(backups);
      assert.equal(kept.length, 1);
      assert.equal(fs.readFileSync(path.join(backups, kept[0], 'runs', 'alpha-old', 'output.log'), 'utf8'), 'changed-after-zip\n', 'the replaced folder is kept');
      assert.match(store.state.overlay.lines.join('\n'), /restore-backups/);
    });

    it('cancel in the exists menu writes nothing', async () => {
      makeSpace('alpha');
      zipOf('alpha', { keep: true });
      const store = makeStore();
      await press(store, 'R', 'enter', 'down', 'down', 'enter');
      assert.equal(store.state.overlay, null);
      assert.equal(store.state.flash, 'Cancelled. Nothing was written.');
      assert.equal(fs.existsSync(path.join(tmp, '.agentfleet', 'restore-backups')), false);
    });

    it('you can type a path (with ~): a missing file is said plainly, a real zip goes to the preview', async () => {
      makeSpace('alpha');
      const z = zipOf('alpha');
      const elsewhere = path.join(tmp, 'elsewhere');
      fs.mkdirSync(elsewhere);
      const moved = path.join(elsewhere, 'mine.zip');
      fs.renameSync(z, moved);
      const store = makeStore();
      await press(store, 'R', 'enter');
      const o = store.state.overlay;
      assert.equal(o.purpose, 'restore-path');
      assert.match(o.prompt, /^Type the path to the zip you want to restore, or esc to cancel\. Nothing is written yet\.$/);

      await press(store, 'enter');
      assert.match(store.state.overlay.message, /^Type the path to a zip first\.$/);
      await type(store, '/nope/missing.zip');
      await press(store, 'enter');
      assert.equal(store.state.overlay.message, 'There is no file at /nope/missing.zip.');

      await press(store, ...Array.from('/nope/missing.zip').map(() => 'backspace'));
      await type(store, '~/elsewhere/mine.zip');
      await press(store, 'enter');
      assert.equal(store.state.overlay.type, 'restore-preview');
      assert.equal(frame(store).full.title, 'Restore alpha?');
      assert.deepEqual(spaceNames(), []);
    });

    it('something in the way (not a zip): a notice says what, and nothing is written', async () => {
      fs.mkdirSync(zipDir, { recursive: true });
      fs.writeFileSync(path.join(zipDir, 'bad.zip'), 'this is not a zip');
      const store = makeStore();
      await press(store, 'R', 'enter');
      const o = store.state.overlay;
      assert.equal(o.type, 'notice');
      assert.equal(o.title, "Can't restore that zip yet");
      assert.equal(o.lines[o.lines.length - 1], 'Nothing was written.');
      assert.ok(o.lines.length >= 3, o.lines.join('|'));
      assert.deepEqual(spaceNames(), []);
      assert.equal(frame(store).footerText, 'esc close');
    });

    it('the restore step checks again: a space that appears after the preview is not overwritten', async () => {
      makeSpace('alpha', ['old'], 'old-data');
      zipOf('alpha');
      const store = makeStore();
      await press(store, 'R', 'enter');
      assert.equal(store.state.overlay.type, 'restore-preview');
      makeSpace('alpha', ['new'], 'new-data');
      await press(store, 'enter');
      assert.equal(store.state.overlay.type, 'notice');
      assert.equal(store.state.overlay.title, 'Could not restore');
      assert.equal(store.state.overlay.lines[store.state.overlay.lines.length - 1], 'Nothing was changed.');
      assert.equal(fs.readFileSync(path.join(homeOf('alpha'), 'runs', 'alpha-new', 'output.log'), 'utf8'), 'new-data\n');
    });
  });
});
