'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const policy = require('../lib/fleet-home-policy');
const util = require('../lib/util');

describe('always-use-spaces policy', () => {
  let home;
  let prev;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-home-'));
    prev = {};
    for (const k of ['HOME', 'AGENTFLEET_HOME', 'AFLT_SPACE']) prev[k] = process.env[k];
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_SPACE;
    util.resetSpaceSelection();
    policy.resetAllowNoSpace();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    util.resetSpaceSelection();
    policy.resetAllowNoSpace();
    fs.rmSync(home, { recursive: true, force: true });
  });

  function af(args, extra = {}) {
    const env = { ...process.env, ...extra };
  return spawnSync(process.execPath, [afJs, ...args], { env, encoding: 'utf8', cwd: home });
  }

  it('refuses aflt new on default home without a space', () => {
    const r = af(['new', 'blocked', '--dry-run', '--cwd', home]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /refusing to create fleet state/i);
    assert.match(r.stderr + r.stdout, /--space/);
  });

  it('allows aflt new with --space', () => {
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'lab'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'lab', 'config.json'), '{}\n');
    const r = af(['--space', 'lab', 'new', 'ok', '--dry-run', '--cwd', home]);
    assert.equal(r.status, 0, r.stderr);
  });

  it('allows aflt new with --no-space escape hatch', () => {
    const r = af(['--no-space', 'new', 'legacy', '--dry-run', '--cwd', home]);
    assert.equal(r.status, 0, r.stderr);
  });

  it('allows aflt run when AGENTFLEET_HOME is an explicit temp dir', () => {
    const fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-fleet-'));
    try {
      const r = af(
        ['run', 'hermetic', '--prompt', 'x', '--cwd', home, '--dry-run'],
        { AGENTFLEET_HOME: fleet }
      );
      assert.equal(r.status, 0, r.stderr);
    } finally {
      fs.rmSync(fleet, { recursive: true, force: true });
    }
  });

  it('init creates a space by default; --no-space skips space creation', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-work-'));
    try {
      const created = af(['init', 'spaced', '--dir', path.join(work, 'spaced'), '--yes', '--json']);
      assert.equal(created.status, 0, created.stderr);
      const out = JSON.parse(created.stdout);
      assert.ok(out.space && out.space.name === 'spaced');
      assert.ok(fs.existsSync(path.join(home, '.agentfleet', 'spaces', 'spaced', 'config.json')));

      const plain = af([
        'init',
        'plain',
        '--dir',
        path.join(work, 'plain'),
        '--yes',
        '--json',
        '--no-space',
      ]);
      assert.equal(plain.status, 0, plain.stderr);
      const po = JSON.parse(plain.stdout);
      assert.equal(po.space, null);
      assert.ok(!fs.existsSync(path.join(home, '.agentfleet', 'spaces', 'plain', 'config.json')));
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('project .agentfleet.json space satisfies the default-home gate', () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-proj-'));
    const space = 'proj-space';
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', space), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', space, 'config.json'), '{}\n');
    fs.writeFileSync(
      path.join(proj, '.agentfleet.json'),
      JSON.stringify({ project: 'p', space, loop: '.agentfleet/loop.json' })
    );
    const loopInit = require('../lib/loop-init');
    util.resetSpaceSelection();
    const applied = loopInit.applyProjectSpaceIfNeeded(proj, { env: process.env });
    assert.equal(applied.applied, true);
    assert.equal(util.currentSpaceName(), space);
    const assess = policy.assessFleetSpaceForMutation({ cwd: proj, env: process.env });
    assert.equal(assess.ok, true, assess.message);
    fs.rmSync(proj, { recursive: true, force: true });
  });
});

describe('doctor mixed default fleet', () => {
  it('strict fails and non-strict warns when default home is mixed', () => {
    const doctor = require('../lib/doctor');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-doc-mix-'));
    const fleet = path.join(home, '.agentfleet');
    fs.mkdirSync(path.join(fleet, 'loops', 'a'), { recursive: true });
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          { id: '1', title: 'a', project: 'one', cwd: '/tmp/one' },
          { id: '2', title: 'b', project: 'two', cwd: '/tmp/two' },
        ],
      })
    );
    const prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_SPACE: process.env.AFLT_SPACE,
    };
    try {
      process.env.HOME = home;
      delete process.env.AGENTFLEET_HOME;
      delete process.env.AFLT_SPACE;
      util.resetSpaceSelection();
      const env = { HOME: home };
      const warn = doctor.mixedDefaultFleetCheck(env, { strict: false });
      assert.equal(warn.status, 'warn');
      const fail = doctor.mixedDefaultFleetCheck(env, { strict: true });
      assert.equal(fail.status, 'fail');
    } finally {
      if (prev.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = prev.HOME;
      if (prev.AGENTFLEET_HOME === undefined) delete process.env.AGENTFLEET_HOME;
      else process.env.AGENTFLEET_HOME = prev.AGENTFLEET_HOME;
      if (prev.AFLT_SPACE === undefined) delete process.env.AFLT_SPACE;
      else process.env.AFLT_SPACE = prev.AFLT_SPACE;
      util.resetSpaceSelection();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('mixed default fleet (lib)', () => {
  let fleet;

  beforeEach(() => {
    fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mixed-'));
    fs.mkdirSync(path.join(fleet, 'loops', 'loop-a'), { recursive: true });
    fs.mkdirSync(path.join(fleet, 'loops', 'loop-b'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(fleet, { recursive: true, force: true });
  });

  it('detects multiple families from sessions and loops', () => {
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [
            { id: 'a', title: 'a', cwd: '/tmp/proj-one', project: 'one' },
            { id: 'b', title: 'b', cwd: '/tmp/proj-two', project: 'two' },
          ],
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(fleet, 'loops', 'loop-a', 'state.json'),
      JSON.stringify({ name: 'loop-a', definition: { project: 'one', cwd: '.' } })
    );
    fs.writeFileSync(
      path.join(fleet, 'loops', 'loop-b', 'state.json'),
      JSON.stringify({ name: 'loop-b', definition: { project: 'three', cwd: '.' } })
    );
    const r = policy.analyzeMixedDefaultFleet(fleet);
    assert.equal(r.mixed, true);
    assert.ok(r.families.length >= 2);
  });

  it('single family is not mixed', () => {
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [{ id: 'a', title: 'a', cwd: '/tmp/same', project: 'app' }],
        },
        null,
        2
      )
    );
    const r = policy.analyzeMixedDefaultFleet(fleet);
    assert.equal(r.mixed, false);
  });
});