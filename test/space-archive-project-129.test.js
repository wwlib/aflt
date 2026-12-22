'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const spaceRetire = require('../lib/space-retire');
const spaceRehome = require('../lib/space-rehome');
const archive = require('../lib/archive');
const orchestrate = require('../lib/orchestrate');
const registry = require('../lib/registry');
const { defaultFleetDir, spaceHomeDir } = require('../lib/util');

describe('issue #129 space archive --project and purge safety', () => {
  let home;
  let fleetRoot;
  let spacesRoot;
  let spaceName;
  let spaceHome;
  let saved;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-129-proj-'));
    fleetRoot = path.join(home, '.agentfleet');
    spacesRoot = path.join(fleetRoot, 'spaces');
    spaceName = 'lab';
    spaceHome = spaceHomeDir(spaceName, { spacesRoot });
    fs.mkdirSync(spaceHome, { recursive: true, mode: 0o700 });
    saved = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_HOME_INTERNAL: process.env.AFLT_HOME_INTERNAL,
    };
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_HOME_INTERNAL;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  function fleetOpts(extra = {}) {
    return { fleetRoot, spacesRoot, ...extra };
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      env: { ...process.env, AGENTFLEET_HC_BIN: '/bin/true', ...extraEnv },
      timeout: 60000,
    });
  }

  function seedProjectSessions() {
    const cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id: 'sess-a',
          title: 'a',
          project: 'myapp',
          chatId: 'aaaaaaaa-1111-4111-8111-111111111111',
          cwd,
          status: 'done',
        },
        {
          id: 'sess-b',
          title: 'b',
          project: 'other',
          chatId: 'bbbbbbbb-2222-4222-8222-222222222222',
          cwd,
          status: 'done',
        },
      ],
    });
    for (const id of ['sess-a', 'sess-b']) {
      fs.mkdirSync(path.join(spaceHome, 'runs', id), { recursive: true });
      fs.writeFileSync(path.join(spaceHome, 'runs', id, 'log.txt'), id, 'utf8');
    }
  }

  it('rejects bare --project and --project followed by a flag', () => {
    seedProjectSessions();
    const bare = af(['--space', spaceName, 'space', 'archive', spaceName, '--project']);
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr + bare.stdout, /project name/i);

    const flagAfter = af([
      '--space',
      spaceName,
      'space',
      'archive',
      spaceName,
      '--project',
      '--dry-run',
    ]);
    assert.notEqual(flagAfter.status, 0);
    assert.match(flagAfter.stderr + flagAfter.stdout, /project name/i);
  });

  it('space archive --project --dry-run previews without mutating registries', () => {
    seedProjectSessions();
    const before = registry.loadFromHome(spaceHome).sessions.map((s) => s.id).sort();
    const r = af([
      '--space',
      spaceName,
      'space',
      'archive',
      spaceName,
      '--project',
      'myapp',
      '--dry-run',
      '--json',
    ]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.dryRun, true);
    assert.equal(body.project, 'myapp');
    assert.ok(body.tempSpace);
    assert.ok(body.rehome);
    assert.ok(body.archive.wouldWriteZip);
    const after = registry.loadFromHome(spaceHome).sessions.map((s) => s.id).sort();
    assert.deepEqual(after, before);
    assert.ok(!fs.existsSync(path.join(spacesRoot, body.tempSpace)));
  });

  it('rolls back rehome when zip fails and returns recovery text', () => {
    seedProjectSessions();
    const result = spaceRetire.archiveProjectInSpace(spaceName, 'myapp', {
      ...fleetOpts(),
      noEngine: true,
      archiveSpace: () => ({ ok: false, error: 'zip failed', code: 'TEST_ZIP' }),
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /zip failed/i);
    assert.ok(result.recovery);
    assert.match(result.recovery, /rollback succeeded/i);
    assert.doesNotMatch(result.recovery, /rollback failed/i);
    assert.equal(result.rollback.ok, true, JSON.stringify(result.rollback));
    const left = registry.loadFromHome(spaceHome).sessions.map((s) => s.id).sort();
    assert.deepEqual(left, ['sess-a', 'sess-b']);
  });

  it('rolls back rehome when retire fails after a successful zip', () => {
    seedProjectSessions();
    const zipPath = path.join(home, 'fake.zip');
    fs.writeFileSync(zipPath, 'zip', 'utf8');
    const result = spaceRetire.archiveProjectInSpace(spaceName, 'myapp', {
      ...fleetOpts(),
      noEngine: true,
      archiveSpace: () => ({ ok: true, zip: zipPath, sha256: 'deadbeef' }),
      retireSpace: () => ({ ok: false, error: 'retire blocked', code: 'TEST_RETIRE' }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.zip, zipPath);
    assert.ok(result.recovery);
    assert.match(result.recovery, /rollback succeeded/i);
    assert.doesNotMatch(result.recovery, /rollback failed/i);
    assert.equal(result.rollback.ok, true, JSON.stringify(result.rollback));
    const left = registry.loadFromHome(spaceHome).sessions.map((s) => s.id).sort();
    assert.deepEqual(left, ['sess-a', 'sess-b']);
  });

  it('rejects space archive --dry-run without --project', () => {
    seedProjectSessions();
    const cli = spawnSync(process.execPath, [afJs, '--space', spaceName, 'space', 'archive', spaceName, '--dry-run'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    });
    assert.notEqual(cli.status, 0, cli.stdout + cli.stderr);
    assert.match(cli.stderr + cli.stdout, /--dry-run.*--project|only supported with --project/i);
  });

  it('does not treat symlinked results paths outside the fleet home as owned', () => {
    const escapeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-escape-'));
    const outsideFile = path.join(escapeDir, 'evil.md');
    fs.writeFileSync(outsideFile, 'secret\n', 'utf8');
    const resultsLink = path.join(spaceHome, 'results');
    fs.symlinkSync(escapeDir, resultsLink);
    const session = {
      id: 'sym-1',
      result: path.join(resultsLink, 'evil.md'),
    };
    const owned = orchestrate.sessionOwnedPaths(session, { home: spaceHome });
    assert.ok(!owned.files.includes(outsideFile));
    assert.ok(owned.skipped.some((s) => s.reason.includes('outside')));
    fs.rmSync(escapeDir, { recursive: true, force: true });
  });

  it('does not purge legacy fleet-root handoffs when results/ is a symlink outside the fleet root', () => {
    const purge = require('../lib/purge');
    const legacyRoot = defaultFleetDir();
    const escapeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-fleet-results-link-'));
    const resultsPath = path.join(legacyRoot, 'results');
    fs.rmSync(resultsPath, { recursive: true, force: true });
    fs.symlinkSync(escapeDir, resultsPath);
    const id = 'sym-leg-root';
    const handoff = path.join(legacyRoot, 'results', `${id}.md`);
    fs.writeFileSync(handoff, 'outside\n', 'utf8');
    const outsideReal = fs.realpathSync(handoff);
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id,
          title: id,
          chatId: 'eeeeeeee-5555-4555-8555-555555555555',
          cwd: home,
          status: 'done',
          result: handoff,
        },
      ],
    });
    const session = registry.loadFromHome(spaceHome).sessions[0];
    const owned = orchestrate.sessionOwnedPaths(session, { home: spaceHome });
    assert.equal(owned.files.length, 0);
    const purged = purge.purgeSession(session, {
      home: spaceHome,
      apply: true,
      yes: true,
      noEngine: true,
      force: true,
      sessions: registry.loadFromHome(spaceHome).sessions,
    });
    assert.equal(purged.ok, true, JSON.stringify(purged));
    assert.ok(fs.existsSync(outsideReal), 'handoff outside fleet root must not be deleted');
    try {
      const st = fs.lstatSync(resultsPath);
      if (st.isSymbolicLink()) fs.unlinkSync(resultsPath);
    } catch (_) {
      /* already removed */
    }
    fs.rmSync(escapeDir, { recursive: true, force: true });
    fs.mkdirSync(resultsPath, { recursive: true, mode: 0o700 });
  });

  it('skips legacy ~/.agentfleet handoffs when AGENTFLEET_HOME points elsewhere', () => {
    const customHome = fs.mkdtempSync(path.join(os.tmpdir(), 'af-custom-home-'));
    const legacyRoot = defaultFleetDir();
    fs.mkdirSync(path.join(legacyRoot, 'results'), { recursive: true, mode: 0o700 });
    const legacy = path.join(legacyRoot, 'results', 'leg-2.md');
    fs.writeFileSync(legacy, 'x', 'utf8');
    const session = {
      id: 'leg-2',
      result: legacy,
    };
    process.env.AGENTFLEET_HOME = customHome;
    const owned = orchestrate.sessionOwnedPaths(session, { home: spaceHome, env: process.env });
    assert.ok(!owned.files.includes(legacy));
    assert.ok(owned.skipped.length >= 1);
    fs.rmSync(customHome, { recursive: true, force: true });
    delete process.env.AGENTFLEET_HOME;
  });

  it('aflt rm dry-run lists legacy fleet-root handoffs from a named space', () => {
    const legacyRoot = defaultFleetDir();
    fs.mkdirSync(path.join(legacyRoot, 'results'), { recursive: true, mode: 0o700 });
    const legacy = path.join(legacyRoot, 'results', 'rm-leg.md');
    fs.writeFileSync(legacy, 'handoff\n', 'utf8');
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id: 'rm-leg',
          title: 'rm-leg',
          chatId: 'dddddddd-4444-4444-8444-444444444444',
          cwd: home,
          status: 'done',
          result: legacy,
        },
      ],
    });
    const r = archive.removeSession(registry.loadFromHome(spaceHome).sessions[0], {
      home: spaceHome,
      dryRun: true,
    });
    assert.equal(r.ok, true);
    assert.ok(r.owned.files.includes(legacy));

    const cli = af(['--space', spaceName, 'rm', 'rm-leg', '--dry-run']);
    assert.equal(cli.status, 0, cli.stderr + cli.stdout);
    assert.match(cli.stdout, /rm-leg/);
    assert.match(cli.stdout, /results\/rm-leg\.md|results.rm-leg/);
    assert.ok(fs.existsSync(legacy));
  });
});