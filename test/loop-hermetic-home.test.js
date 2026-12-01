'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loop = require('../lib/loop');
const { fleetDir, fleetDirFromEnv } = require('../lib/util');
const { initTestGitRepo } = require('./git-helpers');

function liveGateShaPath() {
  return path.join(os.homedir(), '.agentfleet', 'loops', 'gate-sha', 'state.json');
}

describe('loop fleet home isolation', () => {
  let home;
  let fleet;
  let repo;
  let stubBin;
  let prevHome;
  let prevAfHome;
  let liveGateShaStatBefore;

  beforeEach(() => {
    try {
      liveGateShaStatBefore = fs.existsSync(liveGateShaPath()) ? fs.statSync(liveGateShaPath()).mtimeMs : null;
    } catch (_) {
      liveGateShaStatBefore = null;
    }
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-herm-home-'));
    fleet = path.join(home, 'opts-agentfleet');
    fs.mkdirSync(fleet, { recursive: true });
    stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-herm-repo-'));
    initTestGitRepo(repo);
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = path.join(home, 'process-agentfleet');
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
    if (liveGateShaStatBefore == null) {
      assert.equal(fs.existsSync(liveGateShaPath()), false, 'gate-sha must not appear in live fleet home');
    } else {
      const after = fs.statSync(liveGateShaPath()).mtimeMs;
      assert.equal(after, liveGateShaStatBefore, 'gate-sha in live fleet home must be unchanged');
    }
  });

  it('requestApprove/loadState honor opts.env without touching default fleet home', async () => {
    const def = {
      name: 'gate-sha',
      cwd: repo,
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 3, maxHours: 1 },
      phases: [
        {
          id: 'gated',
          engine: 'cursor',
          prompt: 'noop',
          gate: 'approve',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'none',
        },
      ],
    };
    const file = path.join(home, 'gate-sha.json');
    fs.writeFileSync(file, JSON.stringify(def));
    const pathEnv = {
      env: { ...process.env, HOME: home, AGENTFLEET_HOME: fleet, AGENTFLEET_CURSOR_BIN: stubBin },
    };
    const first = await loop.runFromFile(file, {
      fresh: true,
      ...pathEnv,
      allowExisting: true,
      ensureSession: async () => ({ id: 's2', title: 't', engine: 'cursor', cwd: repo, status: 'active' }),
      runPrompt: async () => {
        throw new Error('should not run before approve');
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: '', stderr: '', cwd: repo }),
    });
    assert.equal(first.status, 'waiting');
    assert.equal(loop.loadState('gate-sha', pathEnv).phases.gated.baseSha, null);
    assert.equal(loop.loadState('gate-sha'), null);
    assert.notEqual(path.resolve(fleetDir()), path.resolve(fleet));
    assert.equal(fleetDirFromEnv(pathEnv.env), fleet);

    const approved = loop.requestApprove('gate-sha', pathEnv);
    assert.equal(approved.ok, true);
    const after = loop.loadState('gate-sha', pathEnv);
    assert.ok(after.phases.gated.baseSha);
    assert.equal(loop.loadState('gate-sha'), null);
  });
});

describe('loop scheduler blocks stale cwd', () => {
  let home;
  let fleet;
  let prevAfHome;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-sched-block-'));
    fleet = path.join(home, '.agentfleet');
    fs.mkdirSync(fleet, { recursive: true });
    prevAfHome = process.env.AGENTFLEET_HOME;
    process.env.AGENTFLEET_HOME = fleet;
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
  });

  it('marks active loops with missing cwd failed (no scheduler candidate)', async () => {
    const loop = require('../lib/loop');
    const { createLoopScheduler } = require('../lib/loop-scheduler');
    const missing = path.join(home, 'deleted-repo');
    const def = {
      name: 'stale-cwd',
      cwd: missing,
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 2, maxHours: 1 },
      phases: [
        {
          id: 'only',
          prompt: 'x',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'none',
        },
      ],
    };
    const state = loop.createInitialState(def);
    state.active = true;
    state.status = 'pending';
    loop.saveState(state);

    assert.equal(loop.isSchedulerCandidate(loop.loadState('stale-cwd')), false);

    const sched = createLoopScheduler({ pollMs: 50 });
    try {
      const tick = await sched.tick();
      assert.deepEqual(tick.started, []);
      const after = loop.loadState('stale-cwd');
      assert.equal(after.status, 'failed');
      assert.equal(after.active, false);
      assert.match(after.lastError, /cwd missing/i);
      assert.ok(after.history.some((h) => h.event === 'loop.scheduler.blocked'));
    } finally {
      await sched.stop();
    }
  });
});