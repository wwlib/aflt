'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const spaceRehome = require('../lib/space-rehome');
const orchestrate = require('../lib/orchestrate');
const registry = require('../lib/registry');
const { defaultFleetDir, spaceHomeDir } = require('../lib/util');

describe('issue #129 session archive deprecation', () => {
  let home;
  let spaceHome;
  let spaceName;
  let savedHome;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-129-'));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    spaceName = 'lab';
    spaceHome = spaceHomeDir(spaceName);
    fs.mkdirSync(spaceHome, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    delete process.env.AGENTFLEET_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });

  function af(args, extra = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      env: { ...process.env, AGENTFLEET_HC_BIN: '/bin/true', ...extra },
      timeout: 60000,
    });
  }

  it('aflt archive prints deprecation warning', () => {
    const id = 'dep-arch-1';
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id,
          title: 't',
          chatId: 'aaaaaaaa-1111-4111-8111-111111111111',
          cwd: home,
          status: 'done',
        },
      ],
    });
    const r = af(['--space', spaceName, 'archive', id, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const body = JSON.parse(r.stdout);
    assert.equal(body.deprecated.code, 'session_soft_archive_deprecated');
    assert.match(body.deprecated.message, /deprecated/i);
    assert.match(body.deprecated.hint, /space archive/i);
  });

  it('space rehome --archived moves only archived rows', () => {
    const cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id: 'live-1',
          title: 'live',
          chatId: 'aaaaaaaa-1111-4111-8111-111111111111',
          cwd,
          status: 'active',
        },
        {
          id: 'gone-1',
          title: 'gone',
          chatId: 'bbbbbbbb-2222-4222-8222-222222222222',
          cwd,
          status: 'done',
          archived: true,
          archivedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    });
    fs.mkdirSync(path.join(spaceHome, 'runs', 'gone-1'), { recursive: true });
    fs.writeFileSync(path.join(spaceHome, 'runs', 'gone-1', 'out.txt'), 'x');

    const result = spaceRehome.executeRehome({
      from: spaceName,
      archived: true,
      to: 'lab-archived',
      fleetRoot: path.join(home, '.agentfleet'),
      spacesRoot: path.join(home, '.agentfleet', 'spaces'),
    });
    assert.equal(result.plan.group, 'archived');
    assert.deepEqual(result.plan.sessionIds, ['gone-1']);

    const left = registry.loadFromHome(spaceHome).sessions.map((s) => s.id);
    assert.deepEqual(left, ['live-1']);
    const dest = registry.loadFromHome(spaceRehome.resolveToHome('lab-archived', {
      fleetRoot: path.join(home, '.agentfleet'),
      spacesRoot: path.join(home, '.agentfleet', 'spaces'),
    }).home).sessions.map((s) => s.id);
    assert.deepEqual(dest, ['gone-1']);
    assert.ok(fs.existsSync(path.join(home, '.agentfleet', 'spaces', 'lab-archived', 'runs', 'gone-1', 'out.txt')));
  });

  it('purge deletes legacy fleet-root result path from a named space', () => {
    const fleetRoot = defaultFleetDir();
    fs.mkdirSync(path.join(fleetRoot, 'results'), { recursive: true, mode: 0o700 });
    const legacy = path.join(fleetRoot, 'results', 'leg-1.md');
    fs.writeFileSync(legacy, 'handoff\n', 'utf8');
    registry.saveToHome(spaceHome, {
      version: 1,
      sessions: [
        {
          id: 'leg-1',
          title: 'legacy',
          chatId: 'cccccccc-3333-4333-8333-333333333333',
          cwd: home,
          status: 'done',
          result: legacy,
        },
      ],
    });
    fs.mkdirSync(path.join(spaceHome, 'runs', 'leg-1'), { recursive: true });

    const session = registry.loadFromHome(spaceHome).sessions[0];
    const owned = orchestrate.sessionOwnedPaths(session, { home: spaceHome });
    assert.ok(owned.files.includes(legacy));
    assert.equal(owned.skipped.length, 0);

    const purgeLib = require('../lib/purge');
    const pr = purgeLib.purgeSession(session, {
      apply: true,
      home: spaceHome,
      yes: true,
      noEngine: true,
    });
    assert.equal(pr.ok, true, pr.error);
    assert.ok(!fs.existsSync(legacy));
  });
});