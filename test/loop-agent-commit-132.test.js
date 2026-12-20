'use strict';

/**
 * #132 — agent commits during a loop phase (before eval/onPass).
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const gateLib = require('../lib/commit-gate');

function clearLoopMod() {
  for (const m of ['../lib/loop', '../lib/notify', '../lib/config', '../lib/memory', '../lib/registry']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function git(dir, args) {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const NODE_TEST_OUT = [
  'ℹ tests 1',
  'ℹ pass 1',
  'ℹ fail 0',
  'ℹ skipped 0',
].join('\n');

describe('loop agent commit guard (#132)', () => {
  let home;
  let repo;
  let prev;

  beforeEach(() => {
    clearLoopMod();
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-132-home-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-132-repo-')));
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN,
    };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    const stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.AGENTFLEET_CURSOR_BIN = stubBin;
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.name', 'Agent Commit Tester']);
    git(repo, ['config', 'user.email', '132@example.com']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'base\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    clearLoopMod();
  });

  function loopDef(over = {}) {
    return {
      name: 'agent-commit-loop',
      cwd: repo,
      engine: 'cursor',
      allow: { commit: true, merge: false, push: false },
      budget: { maxRuns: 10, maxHours: 2 },
      phases: [
        {
          id: 'build',
          engine: 'cursor',
          prompt: 'make a change',
          eval: { command: 'npm test', exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'commit',
        },
      ],
      ...over,
    };
  }

  function runOpts(runPrompt) {
    return {
      env: { ...process.env, HOME: home, AGENTFLEET_HOME: home },
      allowExisting: true,
      fresh: true,
      ensureSession: async () => ({
        id: 's132',
        title: 't',
        engine: 'cursor',
        cwd: repo,
        status: 'active',
      }),
      runPrompt,
      runEval: async () => ({
        code: 0,
        timedOut: false,
        stdout: NODE_TEST_OUT,
        stderr: '',
        cwd: repo,
      }),
    };
  }

  it('commit-gate helpers: rev-list after base and local-only detection', () => {
    const base = git(repo, ['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'a.txt'), '1\n');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-m', 'one']);
    git(repo, ['commit', '--allow-empty', '-q', '-m', 'two']);
    const shas = gateLib.revListAfter(repo, base, process.env);
    assert.equal(shas.length, 2);
    assert.ok(gateLib.agentCommitsAreLocalOnly(repo, base, process.env));
  });

  it('prompt guardrails and acceptance note describe aflt, not the agent', () => {
    const loop = require('../lib/loop');
    assert.match(loop.PHASE_ACCEPTANCE_DONE_NOTE, /Do not commit, push, or merge yourself/);
    const phase = { id: 'p', prompt: 'Do work', acceptance: 'Tests pass.' };
    const runPrompt = loop.resolvePhasePrompt(phase, { phases: [phase] });
    assert.match(runPrompt, /Do not commit, push, stash, reset/);
    assert.match(runPrompt, /After you finish, aflt runs the eval/);
  });

  it('local agent commit is soft-reset; aflt makes the onPass commit', async () => {
    const loop = require('../lib/loop');
    const file = path.join(home, 'agent-commit-loop.json');
    fs.writeFileSync(file, JSON.stringify(loopDef()));
    const before = git(repo, ['rev-parse', 'HEAD']);
    let agentSha = null;
    const r = await loop.runFromFile(file, {
      ...runOpts(async () => {
        fs.writeFileSync(path.join(repo, 'app.js'), 'v1\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-q', '-m', 'agent-authored commit']);
        agentSha = git(repo, ['rev-parse', 'HEAD']);
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r1' };
      }),
    });
    assert.equal(r.status, 'completed', r.error);
    const state = loop.loadState('agent-commit-loop');
    const ps = state.phases.build;
    assert.ok(ps.agentCommitsUndone);
    assert.equal(ps.agentCommitsUndone.method, 'soft-reset');
    assert.deepEqual(ps.agentCommitsUndone.shas, [agentSha]);
    assert.ok(state.history.some((h) => h.event === 'loop.phase.agent_committed'));
    assert.equal(ps.onPass.ok, true);
    assert.equal(ps.onPass.skipped, false);
    assert.equal(ps.onPass.action, 'commit');
    const msg = git(repo, ['log', '-1', '--format=%s']);
    assert.match(msg, /^aflt loop agent-commit-loop phase build passed$/);
    assert.notEqual(git(repo, ['rev-parse', 'HEAD']), before);
    const report = loop.statusReport('agent-commit-loop', {
      env: { ...process.env, AGENTFLEET_HOME: home },
    });
    assert.equal(report.pipeline[0].agentCommitsUndone.method, 'soft-reset');
  });

  it('commitGate enforce fails when agent committed and commit was pushed', async () => {
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-132-bare-')));
    try {
      git(bare, ['init', '-q', '--bare', '-b', 'main']);
      git(repo, ['remote', 'add', 'origin', bare]);
      const loop = require('../lib/loop');
      const file = path.join(home, 'enforce-pushed.json');
      fs.writeFileSync(
        file,
        JSON.stringify(
          loopDef({
            commitGate: { mode: 'enforce', trailer: 'Verified-by', requireTiers: [] },
          })
        )
      );
      const initSha = git(repo, ['rev-parse', 'HEAD']);
      let agentSha = null;
      const r = await loop.runFromFile(file, {
        ...runOpts(async () => {
          fs.writeFileSync(path.join(repo, 'app.js'), 'v\n');
          git(repo, ['add', '-A']);
          git(repo, ['commit', '-q', '-m', 'agent push']);
          agentSha = git(repo, ['rev-parse', 'HEAD']);
          git(repo, ['push', '-q', 'origin', 'main']);
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r1' };
        }),
      });
      assert.equal(r.status, 'failed', r.error);
      assert.equal(git(repo, ['rev-parse', 'HEAD']), agentSha);
      assert.notEqual(agentSha, initSha);
      const state = loop.loadState('agent-commit-loop');
      assert.match(state.lastError, /agent committed during run/);
      assert.match(state.lastError, /commit gate enforce/);
      assert.equal(state.phases.build.status, 'failed');
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it('records agentCommitted when allow.commit skips onPass', async () => {
    const loop = require('../lib/loop');
    const body = loopDef({ allow: { commit: false, merge: false, push: false } });
    body.phases[0].onPass = 'commit';
    const file = path.join(home, 'allow-off.json');
    fs.writeFileSync(file, JSON.stringify(body));
    const initSha = git(repo, ['rev-parse', 'HEAD']);
    let agentSha = null;
    const r = await loop.runFromFile(file, {
      ...runOpts(async () => {
        fs.writeFileSync(path.join(repo, 'app.js'), 'v\n');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-q', '-m', 'agent only']);
        agentSha = git(repo, ['rev-parse', 'HEAD']);
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r1' };
      }),
    });
    assert.equal(r.status, 'completed', r.error);
    const ps = loop.loadState('agent-commit-loop').phases.build;
    assert.equal(ps.onPass.skipped, true);
    assert.equal(ps.onPass.reason, 'allow.commit is false');
    assert.deepEqual(ps.agentCommitted, [agentSha]);
    assert.equal(git(repo, ['rev-parse', 'HEAD']), agentSha);
    assert.notEqual(agentSha, initSha);
  });

  it('recordAgentCommitsAfterRun is a pure helper', () => {
    const loop = require('../lib/loop');
    const base = git(repo, ['rev-parse', 'HEAD']);
    const ps = { phaseRunStartSha: base, runStartSha: base };
    assert.equal(loop.recordAgentCommitsAfterRun(ps, repo, process.env), null);
    fs.writeFileSync(path.join(repo, 'z.txt'), 'z\n');
    git(repo, ['add', 'z.txt']);
    git(repo, ['commit', '-q', '-m', 'mid']);
    const sha = git(repo, ['rev-parse', 'HEAD']);
    const shas = loop.recordAgentCommitsAfterRun(ps, repo, process.env);
    assert.deepEqual(shas, [sha]);
    assert.deepEqual(ps.agentCommitted, [sha]);
  });

  it('onPassResultWhenNothingToCommit reports nothing-to-commit', () => {
    const loop = require('../lib/loop');
    const r = loop.onPassResultWhenNothingToCommit('commit', {});
    assert.equal(r.ok, true);
    assert.equal(r.skipped, true);
    assert.equal(r.reason, 'nothing-to-commit');
    assert.equal(r.action, 'commit');
  });

  it('keeps agent commits from first attempt after eval failure and fix retry', async () => {
    const loop = require('../lib/loop');
    const file = path.join(home, 'multi-attempt.json');
    fs.writeFileSync(
      file,
      JSON.stringify(
        loopDef({
          phases: [
            {
              id: 'build',
              engine: 'cursor',
              prompt: 'make a change',
              eval: { command: 'npm test', exitCode: 0 },
              maxFixAttempts: 2,
              onPass: 'commit',
            },
          ],
        })
      )
    );
    const before = git(repo, ['rev-parse', 'HEAD']);
    let agentSha = null;
    let runN = 0;
    let evalN = 0;
    const r = await loop.runFromFile(file, {
      ...runOpts(async () => {
        runN += 1;
        if (runN === 1) {
          fs.writeFileSync(path.join(repo, 'app.js'), 'v1\n');
          git(repo, ['add', '-A']);
          git(repo, ['commit', '-q', '-m', 'agent on first attempt']);
          agentSha = git(repo, ['rev-parse', 'HEAD']);
        }
        return {
          code: 0,
          timedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: `r${runN}`,
        };
      }),
      runEval: async () => {
        evalN += 1;
        if (evalN === 1) {
          return {
            code: 1,
            timedOut: false,
            stdout: 'fail first eval\n',
            stderr: '',
            cwd: repo,
          };
        }
        return {
          code: 0,
          timedOut: false,
          stdout: NODE_TEST_OUT,
          stderr: '',
          cwd: repo,
        };
      },
    });
    assert.equal(r.status, 'completed', r.error);
    assert.equal(runN, 2);
    assert.equal(evalN, 2);
    const ps = loop.loadState('agent-commit-loop').phases.build;
    assert.ok(agentSha);
    assert.deepEqual(ps.agentCommitsUndone.shas, [agentSha]);
    assert.equal(ps.onPass.ok, true);
    assert.equal(ps.onPass.skipped, false);
    assert.notEqual(git(repo, ['rev-parse', 'HEAD']), before);
    assert.notEqual(git(repo, ['rev-parse', 'HEAD']), agentSha);
  });
});