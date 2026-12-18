'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const util = require('../lib/util');
const spaceLib = require('../lib/space');
const service = require('../lib/service');
const dashboard = require('../lib/dashboard');

describe('named spaces', () => {
  let home;
  let prevHome;
  let prevAfHome;
  let prevNotify;
  let prevProbe;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    prevNotify = process.env.AFLT_NOTIFY_URL;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-spaces-'));
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_NOTIFY_URL;
    // Exact port numbers below: skip the live listening-port probe (covered in space-ports.test.js).
    prevProbe = process.env.AFLT_NO_PORT_PROBE;
    process.env.AFLT_NO_PORT_PROBE = '1';
    util.resetSpaceSelection();
  });

  afterEach(() => {
    util.resetSpaceSelection();
    if (prevProbe === undefined) delete process.env.AFLT_NO_PORT_PROBE;
    else process.env.AFLT_NO_PORT_PROBE = prevProbe;
    fs.rmSync(home, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
    if (prevNotify === undefined) delete process.env.AFLT_NOTIFY_URL;
    else process.env.AFLT_NOTIFY_URL = prevNotify;
  });

  function af(args, extraEnv = {}) {
    const env = {
      ...process.env,
      HOME: home,
      // Hermetic: no real notify / identity bleed
      AFLT_NOTIFY_URL: '',
      AGENTFLEET_SESSION: '',
      AGENTFLEET_ID: '',
      ...extraEnv,
    };
    // Allow tests to unset AGENTFLEET_HOME by passing null
    if (Object.prototype.hasOwnProperty.call(extraEnv, 'AGENTFLEET_HOME') && extraEnv.AGENTFLEET_HOME == null) {
      delete env.AGENTFLEET_HOME;
    }
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      cwd: home,
      env,
    });
  }

  it('no space equals today\'s fleetDir (default ~/.agentfleet)', () => {
    delete process.env.AGENTFLEET_HOME;
    util.resetSpaceSelection();
    assert.equal(util.fleetDir(), path.join(home, '.agentfleet'));
    const applied = util.applySpaceSelection({ env: process.env });
    assert.equal(applied.space, null);
    assert.equal(util.fleetDir(), path.join(home, '.agentfleet'));
  });

  it('--space resolves to ~/.agentfleet/spaces/NAME when AGENTFLEET_HOME unset', () => {
    delete process.env.AGENTFLEET_HOME;
    const viaFlag = util.applySpaceSelection({
      sawSpace: true,
      spaceFlag: 'lab',
      env: process.env,
    });
    assert.equal(viaFlag.space, 'lab');
    assert.equal(viaFlag.home, path.join(home, '.agentfleet', 'spaces', 'lab'));
    assert.equal(util.fleetDir(), path.join(home, '.agentfleet', 'spaces', 'lab'));
    assert.equal(util.currentSpaceName(), 'lab');

  });

  it('a leftover AFLT_SPACE in the environment is ignored and never written', () => {
    delete process.env.AGENTFLEET_HOME;
    const env = { ...process.env, AFLT_SPACE: 'staging' };
    const none = util.applySpaceSelection({ env });
    assert.equal(none.space, null);
    assert.equal(util.currentSpaceName(), null);
    assert.equal(env.AGENTFLEET_HOME, undefined);
    const flagged = { HOME: home };
    util.applySpaceSelection({ sawSpace: true, spaceFlag: 'from-flag', env: flagged });
    assert.equal(util.currentSpaceName(), 'from-flag');
    assert.equal(flagged.AFLT_SPACE, undefined, 'the selection is not exported to child processes by env');
    assert.match(util.ignoredSpaceEnvNotice({ AFLT_SPACE: 'x' }), /no longer used/);
    assert.equal(util.ignoredSpaceEnvNotice({}), null);

    const r = af(['space', 'current', '--json'], { AGENTFLEET_HOME: null, AFLT_SPACE: 'staging' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).space, null);
    assert.doesNotMatch(r.stderr, /AFLT_SPACE/, 'quiet when not on a terminal and in --json mode');
    const refused = af(['ls'], { AGENTFLEET_HOME: null, AFLT_SPACE: 'staging' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /a space must be specified/);
  });

  it('explicit AGENTFLEET_HOME wins for the directory; space name still tracked', () => {
    const explicit = path.join(home, 'custom-fleet');
    process.env.AGENTFLEET_HOME = explicit;
    const applied = util.applySpaceSelection({ sawSpace: true, spaceFlag: 'tracked', env: process.env });
    assert.equal(applied.space, 'tracked');
    assert.equal(applied.homeExplicit, true);
    assert.equal(util.fleetDir(), explicit);
    assert.equal(util.currentSpaceName(), 'tracked');
  });

  it('warns when AGENTFLEET_HOME and --space conflict', () => {
    const explicit = path.join(home, 'custom-fleet');
    const r = af(['--space', 'tracked', 'ls', '--json'], {
      AGENTFLEET_HOME: explicit,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /--space tracked was given, but AGENTFLEET_HOME is explicitly set/i);
    const out = JSON.parse(r.stdout);
    assert.equal(out.home, explicit);
    assert.equal(out.space, 'tracked');
  });

  it('invalid space names fail clearly', () => {
    const bad = ['', '../x', 'a/b', 'a\\b', '..', '.hidden', '-bad', 'bad name', 'x..y'];
    for (const name of bad) {
      assert.throws(() => util.validateSpaceName(name), /invalid space name/i);
    }
    const r = af(['--space', '../evil', 'space', 'current'], { AGENTFLEET_HOME: null });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /invalid space name/i);
  });

  it('stripSpaceFlag accepts any position and --space=VALUE', () => {
    const a = util.stripSpaceFlag(['ls', '--json', '--space', 'lab']);
    assert.deepEqual(a.argv, ['ls', '--json']);
    assert.equal(a.space, 'lab');
    assert.equal(a.sawSpace, true);

    const b = util.stripSpaceFlag(['--space=lab', 'doctor', '--json']);
    assert.deepEqual(b.argv, ['doctor', '--json']);
    assert.equal(b.space, 'lab');
  });

  it('create / list / current / remove', () => {
    const created = af(['space', 'create', 'lab', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(created.status, 0, created.stderr + created.stdout);
    const j = JSON.parse(created.stdout);
    assert.equal(j.name, 'lab');
    assert.equal(j.path, path.join(home, '.agentfleet', 'spaces', 'lab'));
    assert.equal(j.notifyEnabled, false);
    assert.equal(j.port, null);
    assert.equal(j.serviceLabel, 'dev.aflt.dashboard.lab');
    assert.ok(fs.existsSync(path.join(j.path, 'config.json')));
    assert.ok(fs.existsSync(j.memoryRepo));
    assert.ok(j.memoryRepo.startsWith(j.path));

    const cfg = JSON.parse(fs.readFileSync(path.join(j.path, 'config.json'), 'utf8'));
    assert.equal(cfg.notify.enabled, false);
    assert.equal(cfg.dashboard, undefined);
    assert.equal(cfg.memoryRepo, j.memoryRepo);
    assert.equal(cfg.service.label, 'dev.aflt.dashboard.lab');

    const listed = af(['space', 'list', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(listed.status, 0, listed.stderr);
    const lj = JSON.parse(listed.stdout);
    assert.equal(lj.current, null);
    assert.equal(lj.default, undefined);
    assert.equal(lj.spaces.length, 1);
    assert.equal(lj.spaces[0].name, 'lab');

    // `space ls` is an alias of `space list` (the Herdr aflt sessions picker uses it).
    const ls = af(['space', 'ls', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(ls.status, 0, ls.stderr);
    assert.deepEqual(JSON.parse(ls.stdout), lj);

    // Alphabetical order even when directories are created out of order.
    af(['space', 'create', 'zeta', '--json'], { AGENTFLEET_HOME: null });
    af(['space', 'create', 'alpha', '--json'], { AGENTFLEET_HOME: null });
    const ordered = af(['space', 'ls', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(ordered.status, 0, ordered.stderr);
    assert.deepEqual(
      JSON.parse(ordered.stdout).spaces.map((s) => s.name),
      ['alpha', 'lab', 'zeta']
    );
    assert.equal(spaceLib.firstNamedSpaceName(), 'alpha');

    const curDefault = af(['space', 'current'], { AGENTFLEET_HOME: null });
    assert.equal(curDefault.status, 0);
    assert.match(curDefault.stdout, /\(none\)/);
    assert.doesNotMatch(curDefault.stdout, /\(default\)/);

    const curLab = af(['--space', 'lab', 'space', 'current'], { AGENTFLEET_HOME: null });
    assert.equal(curLab.status, 0, curLab.stderr);
    assert.equal(curLab.stdout.trim(), 'lab');

    const removed = af(['space', 'remove', 'lab', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(removed.status, 0, removed.stderr + removed.stdout);
    assert.equal(fs.existsSync(j.path), false);
  });

  it('remove never deletes the fleet root; rejects non-named targets', () => {
    const fleetRoot = path.join(home, '.agentfleet');
    fs.mkdirSync(fleetRoot, { recursive: true });
    fs.writeFileSync(path.join(fleetRoot, 'config.json'), '{}\n');

    // "default" is not under spaces/ unless created as a named space
    const r = af(['space', 'remove', 'default', '--force'], { AGENTFLEET_HOME: null });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not found|not a named space/i);
    assert.ok(fs.existsSync(path.join(fleetRoot, 'config.json')));
  });

  it('new spaces get isolated memory and no dashboard port', () => {
    const a = spaceLib.createSpace('alpha');
    const b = spaceLib.createSpace('beta');
    assert.equal(a.port, null);
    assert.equal(b.port, null);
    for (const s of [a, b]) {
      const cfg = JSON.parse(fs.readFileSync(path.join(s.path, 'config.json'), 'utf8'));
      assert.equal(cfg.dashboard, undefined);
      assert.equal(cfg.port, undefined);
    }
    assert.notEqual(a.memoryRepo, b.memoryRepo);
    assert.ok(a.memoryRepo.includes(`${path.sep}spaces${path.sep}alpha${path.sep}`));
    assert.ok(b.memoryRepo.includes(`${path.sep}spaces${path.sep}beta${path.sep}`));
  });

  it('service label/plist names differ by space; named space does not overwrite default plist', () => {
    spaceLib.createSpace('lab');
    util.applySpaceSelection({ sawSpace: true, spaceFlag: 'lab', env: process.env });

    const agentsDir = path.join(home, 'Library', 'LaunchAgents');
    const fake = {
      load() {
        return { status: 0, stdout: '', stderr: '' };
      },
      unload() {
        return { status: 0, stdout: '', stderr: '' };
      },
      list() {
        return { status: 0, stdout: '', stderr: '' };
      },
    };

    process.env.AFLT_NOTIFY_URL = 'https://example.invalid/hook';
    const named = service.install({
      platform: 'darwin',
      env: process.env,
      launchctl: fake,
      apply: true,
    });
    assert.equal(named.ok, true);
    assert.equal(named.label, 'dev.aflt.dashboard.lab');
    assert.equal(path.basename(named.path), 'dev.aflt.dashboard.lab.plist');
    const plist = named.plist || fs.readFileSync(named.path, 'utf8');
    assert.match(plist, /<string>--space<\/string>\s*<string>lab<\/string>/);
    assert.doesNotMatch(plist, /AFLT_SPACE/);
    assert.match(fs.readFileSync(named.path, 'utf8'), /dev\.aflt\.dashboard\.lab/);
    // notify off in space config → webhook env not copied
    assert.doesNotMatch(fs.readFileSync(named.path, 'utf8'), /AFLT_NOTIFY_URL/);
    assert.equal(fs.existsSync(path.join(agentsDir, 'dev.aflt.dashboard.plist')), false);

    util.resetSpaceSelection();
    delete process.env.AGENTFLEET_HOME;
    const def = service.install({
      platform: 'darwin',
      print: true,
      env: { ...process.env, AFLT_NOTIFY_URL: 'https://example.invalid/hook' },
      launchctl: fake,
    });
    assert.equal(def.ok, false);
    assert.match(def.error, /named space/i);
  });

  it('CLI and dashboard surface the non-default space name', () => {
    af(['space', 'create', 'lab'], { AGENTFLEET_HOME: null });
    const ls = af(['--space', 'lab', 'ls', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(ls.status, 0, ls.stderr);
    const lj = JSON.parse(ls.stdout);
    assert.equal(lj.space, 'lab');
    assert.equal(lj.home, path.join(home, '.agentfleet', 'spaces', 'lab'));

    const doc = af(['--space', 'lab', 'doctor', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(doc.status, 0, doc.stderr);
    const dj = JSON.parse(doc.stdout);
    const spaceCheck = (dj.checks || []).find((c) => c.name === 'space');
    assert.ok(spaceCheck);
    assert.equal(spaceCheck.detail, 'lab');

    // Dashboard state includes space
    util.applySpaceSelection({ sawSpace: true, spaceFlag: 'lab', env: process.env });
    const state = dashboard.aggregateDashboard({
      sessions: [],
      memoryRecords: [],
      memoryProjects: [],
      now: new Date().toISOString(),
    });
    assert.equal(state.space, 'lab');
    const svg = dashboard.renderSvg(state);
    assert.match(svg, /aflt live · lab/);
  });

  it('CLI --space mid-argv works for space current', () => {
    af(['space', 'create', 'mid'], { AGENTFLEET_HOME: null });
    const r = af(['space', 'current', '--space', 'mid', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.space, 'mid');
  });

  it('dashboard port defaults to 8787 for a new space; legacy config port and --port still win', () => {
    const created = spaceLib.createSpace('ports');
    util.applySpaceSelection({ sawSpace: true, spaceFlag: 'ports', env: process.env });
    assert.equal(spaceLib.resolveDashboardPort({}), spaceLib.DEFAULT_DASHBOARD_PORT);
    const cfgPath = path.join(created.path, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, dashboard: { port: 8811 } }, null, 2) + '\n');
    assert.equal(spaceLib.resolveDashboardPort({}), 8811);
    assert.equal(spaceLib.resolveDashboardPort({ port: '8812' }), 8812);
  });

  it('createSpace records a dashboard port only when one is passed explicitly', () => {
    const created = spaceLib.createSpace('pinned', { port: 8813 });
    assert.equal(created.port, 8813);
    const cfg = JSON.parse(fs.readFileSync(path.join(created.path, 'config.json'), 'utf8'));
    assert.deepEqual(cfg.dashboard, { port: 8813 });
    assert.throws(() => spaceLib.createSpace('bad-port', { port: 70000 }), /invalid dashboard port/);
  });

  it('aflt space create does not write dashboard.port into config.json', () => {
    const r = af(['space', 'create', 'cli-space', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.port, null);
    const cfg = JSON.parse(
      fs.readFileSync(path.join(home, '.agentfleet', 'spaces', 'cli-space', 'config.json'), 'utf8')
    );
    assert.equal(cfg.dashboard, undefined);
    const text = af(['space', 'create', 'cli-space-2'], { AGENTFLEET_HOME: null });
    assert.equal(text.status, 0, text.stderr);
    assert.doesNotMatch(text.stdout, /port:/);
  });

  it('listNamedSpaceDirs includes a symlink to a directory; skips broken links and files', () => {
    const spacesRoot = path.join(home, '.agentfleet', 'spaces');
    fs.mkdirSync(spacesRoot, { recursive: true, mode: 0o700 });
    const real = fs.mkdtempSync(path.join(home, 'real-space-'));
    fs.writeFileSync(path.join(real, 'config.json'), '{}\n');
    const linkPath = path.join(spacesRoot, 'linked');
    fs.symlinkSync(real, linkPath);

    const broken = path.join(spacesRoot, 'broken');
    fs.symlinkSync(path.join(home, 'missing-target-xyz'), broken);
    fs.writeFileSync(path.join(spacesRoot, 'notafile'), 'nope\n');

    assert.equal(spaceLib.isNamedSpaceDirEntry(linkPath), true);
    assert.equal(spaceLib.isNamedSpaceDirEntry(broken), false);
    assert.equal(spaceLib.isNamedSpaceDirEntry(path.join(spacesRoot, 'notafile')), false);

    const listed = spaceLib.listNamedSpaceDirs({ spacesRoot });
    assert.deepEqual(
      listed.map((s) => s.name),
      ['linked']
    );
    assert.equal(listed[0].path, linkPath);

    const cli = af(['space', 'list', '--json'], { AGENTFLEET_HOME: null });
    assert.equal(cli.status, 0, cli.stderr + cli.stdout);
    const payload = JSON.parse(cli.stdout);
    assert.ok(
      (payload.spaces || []).some((s) => s.name === 'linked'),
      JSON.stringify(payload.spaces)
    );
    assert.ok(!(payload.spaces || []).some((s) => s.name === 'broken'));
    assert.ok(!(payload.spaces || []).some((s) => s.name === 'notafile'));
  });

  it('space remove succeeds without --force for a freshly created unused space', () => {
    const spacesRoot = path.join(home, '.agentfleet', 'spaces');
    const created = spaceLib.createSpace('fresh-unused', { spacesRoot });
    assert.ok(fs.existsSync(created.path));
    assert.ok(fs.existsSync(path.join(created.path, 'config.json')));
    const removed = spaceLib.removeSpace('fresh-unused', { spacesRoot });
    assert.equal(removed.ok, true);
    assert.equal(removed.forced, false);
    assert.equal(fs.existsSync(created.path), false);
  });

  it('space remove refuses without --force when the space has sessions or loops', () => {
    const spacesRoot = path.join(home, '.agentfleet', 'spaces');
    const created = spaceLib.createSpace('has-data', { spacesRoot });
    const registry = require('../lib/registry');
    registry.saveToHome(created.path, {
      sessions: [{ id: 'abc123', title: 'one-off', status: 'active' }],
    });
    assert.throws(
      () => spaceLib.removeSpace('has-data', { spacesRoot }),
      (err) =>
        err &&
        err.code === 'SPACE_NOT_EMPTY' &&
        /1 session/.test(err.message) &&
        /space retire has-data/.test(err.message)
    );
    fs.rmSync(created.path, { recursive: true, force: true });
    spaceLib.createSpace('has-loop', { spacesRoot });
    const loopHome = path.join(spacesRoot, 'has-loop');
    const loopDir = path.join(loopHome, 'loops', 'demo');
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(path.join(loopDir, 'state.json'), '{}\n');
    assert.throws(
      () => spaceLib.removeSpace('has-loop', { spacesRoot }),
      (err) =>
        err &&
        err.code === 'SPACE_NOT_EMPTY' &&
        /loops\//.test(err.message) &&
        /--force/.test(err.message)
    );
  });

  it('space remove --force unlinks a spaces/<name> symlink without deleting the target tree', () => {
    const spacesRoot = path.join(home, '.agentfleet', 'spaces');
    fs.mkdirSync(spacesRoot, { recursive: true, mode: 0o700 });
    const real = fs.mkdtempSync(path.join(home, 'real-keep-'));
    const marker = path.join(real, 'KEEP.txt');
    fs.writeFileSync(marker, 'stay\n');
    fs.writeFileSync(path.join(real, 'config.json'), JSON.stringify({ project: 'x' }, null, 2) + '\n');
    const linkPath = path.join(spacesRoot, 'symlab');
    fs.symlinkSync(real, linkPath);

    assert.throws(
      () => spaceLib.removeSpace('symlab', { spacesRoot }),
      (err) => err && err.code === 'SPACE_SYMLINK'
    );

    const removed = spaceLib.removeSpace('symlab', { spacesRoot, force: true });
    assert.equal(removed.ok, true);
    assert.equal(removed.symlink, true);
    assert.equal(fs.existsSync(linkPath), false);
    assert.ok(fs.existsSync(marker), 'target tree must remain');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'stay\n');
  });
});
