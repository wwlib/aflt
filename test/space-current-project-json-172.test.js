'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

describe('space current and doctor honor .agentfleet.json space (#172)', () => {
  let home;
  let project;
  const prev = {};

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-sc172-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-sc172-proj-'));
    for (const k of ['HOME', 'AGENTFLEET_HOME']) prev[k] = process.env[k];
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    const space = 'wizardry-ts';
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', space), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', space, 'config.json'), '{}\n');
    fs.writeFileSync(
      path.join(project, '.agentfleet.json'),
      JSON.stringify({ project: 'wizardry', space })
    );
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  });

  function af(args, { cwd = project, extraEnv = {} } = {}) {
    const env = {
      ...process.env,
      HOME: home,
      AFLT_NOTIFY_URL: '',
      ...extraEnv,
    };
    if (Object.prototype.hasOwnProperty.call(extraEnv, 'AGENTFLEET_HOME') && extraEnv.AGENTFLEET_HOME == null) {
      delete env.AGENTFLEET_HOME;
    }
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      cwd,
      env,
    });
  }

  it('space current --json from project dir reports configured space and home', () => {
    const res = af(['space', 'current', '--json']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const j = JSON.parse(res.stdout);
    assert.equal(j.space, 'wizardry-ts');
    assert.equal(j.label, 'wizardry-ts');
    assert.equal(j.home, path.join(home, '.agentfleet', 'spaces', 'wizardry-ts'));
    assert.equal(j.homeExplicit, true);
  });

  it('space current text from project dir prints the space name', () => {
    const res = af(['space', 'current']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.equal(res.stdout.trim(), 'wizardry-ts');
  });

  it('space ls --json marks configured space as current', () => {
    const res = af(['space', 'ls', '--json']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const j = JSON.parse(res.stdout);
    assert.equal(j.current, 'wizardry-ts');
    const row = j.spaces.find((s) => s.name === 'wizardry-ts');
    assert.ok(row);
    assert.equal(row.current, true);
  });

  it('doctor --json reports configured space and fleet_home', () => {
    const res = af(['doctor', '--json']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const j = JSON.parse(res.stdout);
    const spaceCheck = (j.checks || []).find((c) => c.name === 'space');
    const homeCheck = (j.checks || []).find((c) => c.name === 'fleet_home');
    assert.ok(spaceCheck);
    assert.equal(spaceCheck.detail, 'wizardry-ts');
    assert.ok(homeCheck);
    assert.equal(homeCheck.detail, path.join(home, '.agentfleet', 'spaces', 'wizardry-ts'));
  });

  it('without .agentfleet.json, space current stays (none) at fleet root cwd', () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'af-sc172-bare-'));
    try {
      const res = af(['space', 'current', '--json'], { cwd: bare });
      assert.equal(res.status, 0, res.stderr + res.stdout);
      const j = JSON.parse(res.stdout);
      assert.equal(j.space, null);
      assert.equal(j.label, null);
      assert.equal(j.home, path.join(home, '.agentfleet'));
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it('explicit --space wins over .agentfleet.json', () => {
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'cli-flag'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'cli-flag', 'config.json'), '{}\n');
    const res = af(['space', 'current', '--space', 'cli-flag', '--json']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const j = JSON.parse(res.stdout);
    assert.equal(j.space, 'cli-flag');
    assert.equal(j.home, path.join(home, '.agentfleet', 'spaces', 'cli-flag'));
  });

  it('doctor with --space reports the flag space, not project file', () => {
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'doc-flag'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'doc-flag', 'config.json'), '{}\n');
    const res = af(['doctor', '--json', '--space', 'doc-flag']);
    assert.equal(res.status, 0, res.stderr + res.stdout);
    const j = JSON.parse(res.stdout);
    const spaceCheck = (j.checks || []).find((c) => c.name === 'space');
    assert.ok(spaceCheck);
    assert.equal(spaceCheck.detail, 'doc-flag');
  });
});