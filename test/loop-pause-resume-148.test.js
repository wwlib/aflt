'use strict';

/**
 * Issue #148: pause/stop/needs-human during a phase must not discard a
 * completed agent run or eval that already finished.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const NEEDS_HUMAN_REQUEST_FILENAME = 'needs-human-request.json';

function clearMods() {
  for (const m of ['../lib/loop', '../lib/registry', '../lib/config']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function git(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

describe('loop pause/resume preserves completed run and eval (#148)', () => {
  let home;
  let cwd;
  let prev;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-pause-148-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-pause-148-cwd-'));
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN,
    };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = path.join(home, '.agentfleet');
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true });
    const stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    process.env.AGENTFLEET_CURSOR_BIN = stubBin;
    git(cwd, ['init', '-q', '-b', 'main']);
    git(cwd, ['config', 'user.name', 'Pause Test']);
    git(cwd, ['config', 'user.email', 'pause@example.com']);
    fs.writeFileSync(path.join(cwd, 'README.md'), '# pause\n');
    git(cwd, ['add', 'README.md']);
    git(cwd, ['commit', '-q', '-m', 'init']);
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

  function baseDef(name, phaseExtra = {}) {
    return {
      name,
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 10, maxHours: 1 },
      phases: [
        {
          id: 'm0',
          session: 'pause-sess',
          prompt: 'work',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 1,
          onPass: 'none',
          ...phaseExtra,
        },
      ],
    };
  }

  function harness(runPrompt, runEval, extra = {}) {
    return {
      env: process.env,
      fresh: true,
      allowExisting: true,
      ...extra,
      ensureSession: async () => ({
        id: 'sess-pause',
        title: 'pause-sess',
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt:
        runPrompt ||
        (async () => ({
          code: 0,
          timedOut: false,
          stdout: 'agent ok',
          stderr: '',
        })),
      runEval:
        runEval ||
        (async () => ({
          code: 0,
          timedOut: false,
          stdout: 'eval ok',
          stderr: '',
          cwd,
        })),
    };
  }

  it('pause after agent run records lastRun and resumes at eval without re-prompting', async () => {
    const loop = require('../lib/loop');
    let promptCalls = 0;
    let evalCalls = 0;

    const first = await loop.runLoop(
      baseDef('pause-after-run'),
      harness(async () => {
        promptCalls += 1;
        loop.requestPause('pause-after-run', { env: process.env });
        return { code: 0, timedOut: false, stdout: 'done', stderr: '' };
      }, async () => {
        evalCalls += 1;
        return { code: 0, timedOut: false, stdout: 'eval', stderr: '', cwd };
      })
    );

    assert.equal(first.status, 'paused');
    assert.equal(promptCalls, 1);
    assert.equal(evalCalls, 0);

    let state = loop.loadState('pause-after-run');
    assert.equal(state.step, 'eval');
    assert.equal(state.runsUsed, 1);
    assert.equal(state.phases.m0.attempts, 1);
    assert.ok(state.phases.m0.lastRun);
    assert.equal(state.phases.m0.lastRun.stdout, 'done');
    assert.equal(state.phases.m0.status, 'running');

    const second = await loop.runLoop(state.definition, {
      ...harness(
        async () => {
          promptCalls += 1;
          return { code: 0, timedOut: false, stdout: 'should-not-run', stderr: '' };
        },
        async () => {
          evalCalls += 1;
          return { code: 0, timedOut: false, stdout: 'eval2', stderr: '', cwd };
        },
        { fresh: false, resume: true }
      ),
    });

    assert.equal(second.status, 'completed');
    assert.equal(promptCalls, 1, 'resume must not re-run the phase prompt');
    assert.equal(evalCalls, 1);
    state = loop.loadState('pause-after-run');
    assert.equal(state.phases.m0.status, 'passed');
    assert.ok(state.phases.m0.lastEval);
  });

  it('pause after eval scores, applies onPass, and marks the phase passed before pausing', async () => {
    const loop = require('../lib/loop');
    fs.writeFileSync(path.join(cwd, 'out.txt'), 'before\n');

    const def = baseDef('pause-after-eval', {
      onPass: 'commit',
      eval: { command: ['true'], exitCode: 0 },
    });
    def.allow = { commit: true, merge: false, push: false };

    let evalCalls = 0;
    const first = await loop.runLoop(
      def,
      harness(undefined, async () => {
        evalCalls += 1;
        fs.writeFileSync(path.join(cwd, 'out.txt'), 'after\n');
        loop.requestPause('pause-after-eval', { env: process.env });
        return { code: 0, timedOut: false, stdout: '{"overall":90}', stderr: '', cwd };
      })
    );

    assert.equal(first.status, 'paused');
    assert.equal(evalCalls, 1);
    const state = loop.loadState('pause-after-eval');
    assert.equal(state.phases.m0.status, 'passed');
    assert.ok(state.phases.m0.lastEval);
    assert.equal(state.phases.m0.onPass.action, 'commit');
    assert.equal(state.phases.m0.onPass.ok, true);
    assert.equal(fs.readFileSync(path.join(cwd, 'out.txt'), 'utf8'), 'after\n');
  });

  it('stop after agent run preserves recorded run state', async () => {
    const loop = require('../lib/loop');
    const result = await loop.runLoop(
      baseDef('stop-after-run'),
      harness(async () => {
        loop.requestStop('stop-after-run', { env: process.env });
        return { code: 0, timedOut: false, stdout: 'run-out', stderr: '' };
      })
    );

    assert.equal(result.status, 'stopped');
    const state = loop.loadState('stop-after-run');
    assert.equal(state.step, 'eval');
    assert.equal(state.runsUsed, 1);
    assert.ok(state.phases.m0.lastRun);
    assert.equal(state.phases.m0.lastRun.stdout, 'run-out');
  });

  it('needs-human after eval records lastEval before stopping', async () => {
    const loop = require('../lib/loop');
    const loopDir = path.join(process.env.AGENTFLEET_HOME, 'loops', 'nh-after-eval');
    fs.mkdirSync(loopDir, { recursive: true });

  const result = await loop.runLoop(
      baseDef('nh-after-eval'),
      harness(undefined, async () => {
        fs.writeFileSync(
          path.join(loopDir, NEEDS_HUMAN_REQUEST_FILENAME),
          JSON.stringify({
            messageId: 'msg-148',
            reason: 'blocked during eval',
            at: new Date().toISOString(),
          })
        );
        return {
          code: 1,
          timedOut: false,
          stdout: 'bad eval',
          stderr: 'RED',
          cwd,
        };
      })
    );

    assert.equal(result.status, 'needs_human');
    const state = loop.loadState('nh-after-eval');
    assert.ok(state.phases.m0.lastEval);
    assert.match(String(state.phases.m0.lastEval.stderr), /RED/);
    assert.equal(state.phases.m0.status, 'running');
  });

  it('needs-human after run keeps step=eval when resuming from needs_human', async () => {
    const loop = require('../lib/loop');
    const loopDir = path.join(process.env.AGENTFLEET_HOME, 'loops', 'nh-after-run');
    fs.mkdirSync(loopDir, { recursive: true });

    let evalCalls = 0;
    let promptCalls = 0;

    await loop.runLoop(
      baseDef('nh-after-run', { maxFixAttempts: 0 }),
      harness(async () => {
        promptCalls += 1;
        fs.writeFileSync(
          path.join(loopDir, NEEDS_HUMAN_REQUEST_FILENAME),
          JSON.stringify({
            messageId: 'msg-run-148',
            reason: 'blocked after run',
            at: new Date().toISOString(),
          })
        );
        return { code: 0, timedOut: false, stdout: 'ran', stderr: '' };
      })
    );

    let state = loop.loadState('nh-after-run');
    assert.equal(state.status, 'needs_human');
    assert.equal(state.step, 'eval');
    assert.ok(state.phases.m0.lastRun);

    const resumed = await loop.resumeLoop('nh-after-run', {
      ...harness(
        async () => {
          promptCalls += 1;
          return { code: 0, timedOut: false, stdout: 'no', stderr: '' };
        },
        async () => {
          evalCalls += 1;
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd };
        },
        { fresh: false, resume: true, force: true }
      ),
    });

    assert.equal(resumed.status, 'completed');
    assert.equal(promptCalls, 1);
    assert.equal(evalCalls, 1);
    state = loop.loadState('nh-after-run');
    assert.equal(state.phases.m0.status, 'passed');
  });
});