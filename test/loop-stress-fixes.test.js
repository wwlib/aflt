'use strict';

/**
 * Stress-test follow-ups (A1–A5): onPass commit failure ≠ passed, loop-root
 * activity from loop state, terminal statusReport cursor fields, fix-prompt
 * pkill rule, optional phase-progress stderr.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function clearMods() {
  for (const m of [
    '../lib/loop',
    '../lib/dashboard',
    '../lib/display-state',
    '../lib/registry',
    '../lib/config',
    '../lib/memory',
    '../lib/usage',
    '../lib/run-history',
    '../lib/timeline',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function git(cwd, args, env) {
  return spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: env || process.env,
  });
}

describe('loop stress-test correctness fixes', () => {
  let home;
  let cwd;
  let prev;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-stress-fix-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-stress-fix-cwd-'));
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL,
    };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = path.join(home, '.agentfleet');
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true });
    // 1.7.0 refuses a live run when the engine CLI is missing even if tests
    // inject runPrompt/ensureSession — point at a no-op stub.
    const stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.AGENTFLEET_CURSOR_BIN = stubBin;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function bareGitEnv() {
    return {
      ...process.env,
      HOME: home,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: '',
      GIT_AUTHOR_EMAIL: '',
      GIT_COMMITTER_NAME: '',
      GIT_COMMITTER_EMAIL: '',
    };
  }

  function initRepoWithIdentity() {
    git(cwd, ['init', '-q', '-b', 'main']);
    git(cwd, ['config', 'user.name', 'Stress Tester']);
    git(cwd, ['config', 'user.email', 'stress@example.com']);
    fs.writeFileSync(path.join(cwd, 'README.md'), '# stress\n');
    git(cwd, ['add', 'README.md']);
    git(cwd, ['commit', '-q', '-m', 'init']);
  }

  function initRepoWithoutIdentity() {
    const env = bareGitEnv();
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd, encoding: 'utf8', env });
    // Seed an initial commit using forced identity, then strip local config so
    // later commits fail with "Author identity unknown".
    spawnSync(
      'git',
      [
        '-c',
        'user.name=Seed',
        '-c',
        'user.email=seed@example.com',
        'commit',
        '--allow-empty',
        '-q',
        '-m',
        'seed',
      ],
      { cwd, encoding: 'utf8', env }
    );
    return env;
  }

  it('A1: failed onPass commit marks phase failed (not passed) and fails the loop', async () => {
    const env = initRepoWithoutIdentity();
    const loop = require('../lib/loop');
    fs.writeFileSync(path.join(cwd, 'app.js'), 'module.exports = 1;\n');

    const def = {
      name: 'onpass-fail',
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: true, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [
        {
          id: 'm0',
          session: 'onpass-m0',
          prompt: 'write app',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'commit',
        },
      ],
    };

    const result = await loop.runLoop(def, {
      env,
      fresh: true,
      allowExisting: true,
      ensureSession: async () => ({
        id: 'sess-onpass',
        title: 'onpass-m0',
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async () => {
        fs.writeFileSync(path.join(cwd, 'app.js'), 'module.exports = 2;\n');
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '' };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
    });

    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.match(String(result.error), /passed its eval but onPass commit failed/);
    assert.match(String(result.error), /Author identity unknown|unknown error|fatal:/i);

    const state = loop.loadState('onpass-fail');
    assert.equal(state.status, 'failed');
    assert.equal(state.phases.m0.status, 'failed');
    assert.equal(state.phases.m0.onPass.ok, false);
    assert.match(String(state.phases.m0.lastError), /onPass commit failed/);
    assert.ok(state.history.some((h) => h.event === 'loop.phase.onpass_failed'));
    assert.ok(state.history.some((h) => h.event === 'loop.phase.failed'));
    assert.ok(!state.history.some((h) => h.event === 'loop.phase.passed'));

    const report = loop.statusReport('onpass-fail');
    assert.equal(report.status, 'failed');
    assert.match(String(report.lastError), /onPass commit failed/);
    const pipe = (report.pipeline || []).find((p) => p.id === 'm0');
    assert.equal(pipe.status, 'failed');
    assert.match(String(pipe.lastError), /onPass|Author identity|failed/i);

    const ui = require('../templates/dashboard/dashboard.js');
    const html = ui.renderLoopDetailHtml(report);
    assert.match(html, /failed/i);
    assert.match(html, /onPass|Author identity|failed/i);
  });

  it('A1: onPass failure with escalation goes to needs_human', async () => {
    const env = initRepoWithoutIdentity();
    const loop = require('../lib/loop');
    const def = {
      name: 'onpass-esc',
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: true, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      escalation: { afterFailedRounds: 3, event: 'loop.needs_human' },
      phases: [
        {
          id: 'm0',
          session: 'esc-m0',
          prompt: 'write',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'commit',
        },
      ],
    };
    const result = await loop.runLoop(def, {
      env,
      fresh: true,
      allowExisting: true,
      ensureSession: async () => ({
        id: 'sess-esc',
        title: 'esc-m0',
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async () => {
        fs.writeFileSync(path.join(cwd, 'x.js'), '1\n');
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '' };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
    });
    assert.equal(result.status, 'needs_human');
    assert.equal(loop.loadState('onpass-esc').status, 'needs_human');
    assert.equal(loop.loadState('onpass-esc').phases.m0.status, 'failed');
  });

  it('A1: nothing to commit still counts as onPass ok / phase passed', async () => {
    initRepoWithIdentity();
    const loop = require('../lib/loop');
    // Clean tree → git commit exits 1 with "nothing to commit".
    const def = {
      name: 'onpass-clean',
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: true, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [
        {
          id: 'm0',
          session: 'clean-m0',
          prompt: 'noop',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'commit',
        },
      ],
    };
    const result = await loop.runLoop(def, {
      env: process.env,
      fresh: true,
      allowExisting: true,
      ensureSession: async () => ({
        id: 'sess-clean',
        title: 'clean-m0',
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '' }),
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.status, 'completed');
    const ps = loop.loadState('onpass-clean').phases.m0;
    assert.equal(ps.status, 'passed');
    assert.equal(ps.onPass.ok, true);
  });

  it('A2: loop-root displayState follows loop status; lastUsed uses lastActivityAt', () => {
    const loop = require('../lib/loop');
    const dash = require('../lib/dashboard');
    const display = require('../lib/display-state');
    const registry = require('../lib/registry');

    assert.deepEqual(display.deriveLoopRootDisplayState('running', { runnerLive: true }), {
      displayState: 'running',
      activityState: 'working',
    });
    assert.deepEqual(display.deriveLoopRootDisplayState('paused'), {
      displayState: 'idle',
      activityState: 'waiting',
    });
    assert.deepEqual(display.deriveLoopRootDisplayState('needs_human'), {
      displayState: 'idle',
      activityState: 'waiting',
    });
    assert.deepEqual(display.deriveLoopRootDisplayState('completed'), {
      displayState: 'done',
      activityState: 'completed',
    });
    assert.deepEqual(display.deriveLoopRootDisplayState('failed'), {
      displayState: 'failed',
      activityState: 'failed',
    });
    assert.deepEqual(display.deriveLoopRootDisplayState('stopped'), {
      displayState: 'idle',
      activityState: 'idle',
    });

    const root = registry.add({
      title: 'loop-root-act',
      chatId: 'chat-root-act',
      cwd: home,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      tags: ['loop', 'demo', 'loop-root'],
      lastUsed: '2026-01-01T00:00:00.000Z',
    });
    const def = {
      name: 'root-act',
      cwd: home,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [{ id: 'm1', session: 'root-act-m1', prompt: 'x', maxFixAttempts: 1 }],
    };
    const state = loop.createInitialState(def);
    state.status = 'running';
    state.loopRootSessionId = root.id;
    state.startedAt = '2026-12-02T04:05:15.353Z';
    state.updatedAt = '2026-12-02T04:10:00.000Z';
    state.lastActivityAt = '2026-12-02T04:10:00.000Z';
    loop.saveState(state);

    const lock = loop.acquireRunnerLock('root-act');
    try {
      const act = loop.collectLoopRootActivity();
      assert.equal(act[root.id].activityState, 'working');
      assert.equal(act[root.id].displayState, 'running');
      assert.ok(act[root.id].lastActivityAt);

      const live = dash.collectState({
        enrichmentById: {},
        isAlive: () => false,
        captureTurns: false,
      });
      const view = live.sessions.find((s) => s.id === root.id);
      assert.ok(view);
      assert.equal(view.activityState, 'working');
      assert.equal(view.displayState, 'running');
      assert.notEqual(view.lastUsed, '2026-01-01T00:00:00.000Z');
    } finally {
      loop.releaseRunnerLock(lock);
    }

    const done = loop.loadState('root-act');
    done.status = 'completed';
    done.completedAt = '2026-12-02T04:22:36.123Z';
    loop.saveState(done);
    const after = dash.collectState({ enrichmentById: {}, isAlive: () => false, captureTurns: false });
    const doneView = after.sessions.find((s) => s.id === root.id);
    assert.equal(doneView.activityState, 'completed');
    assert.equal(doneView.displayState, 'done');
  });

  it('A3: terminal statusReport clears phaseId/step/attempt; model from usage; Resume disabled', () => {
    const loop = require('../lib/loop');
    const ui = require('../templates/dashboard/dashboard.js');
    const def = {
      name: 'term-clear',
      cwd: home,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [
        { id: 'plan-next', type: 'plan-next', session: 'planner', prompt: 'plan', maxFixAttempts: 1 },
      ],
    };
    const state = loop.createInitialState(def);
    state.status = 'completed';
    state.phaseId = 'plan-next';
    state.phaseIndex = 0;
    state.step = 'run';
    state.attempt = 0;
    state.completedAt = '2026-12-02T04:22:36.123Z';
    state.startedAt = '2026-12-02T04:05:15.353Z';
    state.usage = {
      v: 1,
      totalTokens: 100,
      models: ['Auto'],
      turnCount: 1,
    };
    // definition.model intentionally null
    state.definition.model = null;
    loop.saveState(state);

    const report = loop.statusReport('term-clear');
    assert.equal(report.status, 'completed');
    assert.equal(report.phaseId, null);
    assert.equal(report.lastPhaseId, 'plan-next');
    assert.equal(report.step, null);
    assert.equal(report.attempt, null);
    assert.equal(report.model, 'Auto');

    assert.equal(ui.loopCanResume({ status: 'completed' }), false);
    assert.equal(ui.loopCanResume({ status: 'paused' }), true);
    assert.equal(ui.loopCanResume({ status: 'failed' }), true);
    assert.equal(ui.loopCanResume({ status: 'stopped' }), true);
    assert.equal(ui.loopCanResume({ status: 'needs_human' }), true);
    assert.equal(ui.loopCanResume({ status: 'running' }), false);

    const html = ui.renderLoopDetailHtml(report);
    assert.match(html.match(/<button[^>]*data-loop-action="resume"[^>]*>/)[0], /\sdisabled\b/);
    assert.match(html.match(/<button[^>]*data-loop-action="pause"[^>]*>/)[0], /\sdisabled\b/);
    assert.match(html.match(/<button[^>]*data-loop-action="stop"[^>]*>/)[0], /\sdisabled\b/);
    assert.match(html, />Auto</);
    // Completed: Phase card is "—", not lastPhaseId.
    assert.match(html, /<span class="k">Phase<\/span><span class="v">—<\/span>/);
    assert.doesNotMatch(html, /<span class="k">Phase<\/span><span class="v">plan-next/);
  });

  it('A4: fix prompts include the no-kill rule and preamble strip still works', () => {
    const loop = require('../lib/loop');
    const rh = require('../lib/run-history');
    const timeline = require('../lib/timeline');
    const killLine =
      'Never use pkill/killall or pattern-matched kills; only stop PIDs you started.';
    const fix = loop.buildFixPrompt(
      { id: 'm1' },
      { code: 1, timedOut: false, stdout: 'RED', stderr: '' }
    );
    const planFix = loop.buildPlanNextFixPrompt(
      { id: 'plan-next', prompt: '' },
      '/tmp/plan-next.json',
      'invalid json',
      null
    );
    assert.match(fix, new RegExp(killLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(planFix, new RegExp(killLine.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(loop.stripPromptPreamble(fix), /previous evaluation/i);
    assert.doesNotMatch(loop.stripPromptPreamble(fix), /pkill/i);
    assert.match(loop.stripPromptPreamble(planFix), /previous plan-next/i);
    assert.doesNotMatch(loop.stripPromptPreamble(planFix), /pkill/i);
    assert.doesNotMatch(rh.promptExcerpt(fix, 200), /pkill/i);
    assert.doesNotMatch(timeline.promptSummary({ prompt: planFix }, 200), /pkill/i);
  });

  it('A5: phase progress prints to stderr unless --json', async () => {
    initRepoWithIdentity();
    const loop = require('../lib/loop');
    const def = {
      name: 'progress-loop',
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [
        {
          id: 'm1',
          session: 'prog-m1',
          prompt: 'go',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'none',
        },
      ],
    };
    const lines = [];
    const orig = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => {
      lines.push(String(chunk));
      return orig.call(process.stderr, chunk, ...rest);
    };
    try {
      const result = await loop.runLoop(def, {
        env: process.env,
        fresh: true,
        allowExisting: true,
        ensureSession: async () => ({
          id: 'sess-prog',
          title: 'prog-m1',
          engine: 'cursor',
          cwd,
          status: 'active',
        }),
        runPrompt: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '' }),
        runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
      });
      assert.equal(result.ok, true, result.error);
      assert.ok(
        lines.some((l) => /\[loop progress-loop\] m1 passed/.test(l)),
        lines.join('')
      );
    } finally {
      process.stderr.write = orig;
    }

    const quiet = [];
    process.stderr.write = (chunk, ...rest) => {
      quiet.push(String(chunk));
      return orig.call(process.stderr, chunk, ...rest);
    };
    try {
      await loop.runLoop(
        { ...def, name: 'progress-json' },
        {
          env: process.env,
          fresh: true,
          allowExisting: true,
          json: true,
          ensureSession: async () => ({
            id: 'sess-prog2',
            title: 'prog-m1',
            engine: 'cursor',
            cwd,
            status: 'active',
          }),
          runPrompt: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '' }),
          runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
        }
      );
      assert.ok(!quiet.some((l) => /\[loop progress-json\]/.test(l)), quiet.join(''));
    } finally {
      process.stderr.write = orig;
    }
  });
});
