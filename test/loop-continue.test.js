'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function clearMods() {
  for (const m of [
    '../lib/loop',
    '../lib/notify',
    '../lib/config',
    '../lib/memory',
    '../lib/project',
    '../lib/registry',
    '../lib/util',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function writeLoopFile(dir, name, body) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(body, null, 2) + '\n');
  return file;
}

describe('aflt loop continue', () => {
  let home;
  let cwd;
  let prevHome;
  let prevAfHome;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-cont-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-cont-cwd-'));
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
  });

  afterEach(() => {
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
  });

  function afEnv(extra = {}) {
    return {
      ...process.env,
      HOME: home,
      AGENTFLEET_HOME: home,
      AGENTFLEET_TEST_HERMETIC: '1',
      ...extra,
    };
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      env: afEnv(extraEnv),
      cwd,
      timeout: 60000,
    });
  }

  function scriptPhase(id, cmd) {
    return {
      id,
      type: 'script',
      eval: { command: cmd, exitCode: 0 },
      onPass: 'none',
    };
  }

  function baseDef(overrides = {}) {
    return {
      name: 'cont-demo',
      project: 'demo',
      cwd,
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 10, maxHours: 2, maxPhases: 20 },
      goal: 'Ship m1',
      acceptance: 'm1 done',
      phases: [scriptPhase('m1', ['sh', '-c', 'echo m1 > M1.txt'])],
      ...overrides,
    };
  }

  async function runCompleted(loop, def, file, stubs = {}) {
    const evalCalls = stubs.evalCalls || [];
    const phaseRuns = stubs.phaseRuns || [];
    const result = await loop.runFromFile(file, {
      env: afEnv(),
      ensureSession: async (phase) => ({
        id: `sess-${phase.id}`,
        title: phase.session || phase.id,
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async (_s, _p, phase) => {
        phaseRuns.push(phase.id);
        return {
          code: 0,
          timedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: `run-${phase.id}-${phaseRuns.length}`,
        };
      },
      runEval: async (evalSpec, opts) => {
        evalCalls.push({
          command: evalSpec && evalSpec.command,
          kind: opts && opts.kind,
        });
        if (typeof stubs.runEval === 'function') return stubs.runEval(evalSpec, opts);
        // Default: run the real command for script phases / acceptanceEval.
        return loop.runEval(evalSpec, { ...opts, env: afEnv() });
      },
    });
    return { result, evalCalls, phaseRuns };
  }

  it('continues a completed loop with only new phases; preserves history and usage', async () => {
    const loop = require('../lib/loop');
    const def = baseDef({
      acceptanceEval: {
        command: ['sh', '-c', 'test -f M1.txt'],
        exitCode: 0,
      },
    });
    const file = writeLoopFile(cwd, 'cont-demo.json', def);
    const first = await loop.runFromFile(file, { env: afEnv() });
    assert.equal(first.ok, true, first.error);
    assert.equal(first.status, 'completed');
    const afterFirst = loop.loadState('cont-demo');
    assert.equal(afterFirst.phases.m1.status, 'passed');
    const historyLen = afterFirst.history.length;
    const runsUsed = afterFirst.runsUsed;
    const completedAt = afterFirst.completedAt;
    assert.ok(completedAt);

    // Seed a loop-root id + history marker so continue must keep them.
    afterFirst.loopRootSessionId = 'loop-root-keep-me';
    afterFirst.history.push({
      at: afterFirst.completedAt,
      event: 'test.marker',
      summary: 'preserve-me',
    });
    loop.saveState(afterFirst);
    const historyLenAfterSeed = afterFirst.history.length;

    def.phases.push(scriptPhase('m2', ['sh', '-c', 'echo m2 > M2.txt']));
    def.goal = 'Ship m1+m2';
    def.acceptance = 'm1 and m2 done';
    def.acceptanceEval = {
      command: ['sh', '-c', 'test -f M1.txt && test -f M2.txt'],
      exitCode: 0,
    };
    writeLoopFile(cwd, 'cont-demo.json', def);

    let promptCalls = [];
    const cont = await loop.continueLoop(file, {
      env: afEnv(),
      // Keep the seeded loop-root id (default ensureLoopRoot would mint a chat).
      ensureLoopRootSession: async (_definition, opts) => ({
        id: (opts && opts.existingSessionId) || 'loop-root-keep-me',
        title: 'loop-cont-demo',
        engine: 'cursor',
        role: 'master',
        cwd,
        status: 'active',
      }),
      ensureSession: async (phase) => {
        promptCalls.push(`session:${phase.id}`);
        return {
          id: `sess-${phase.id}`,
          title: phase.id,
          engine: 'cursor',
          cwd,
          status: 'active',
        };
      },
      runPrompt: async (_s, _p, phase) => {
        promptCalls.push(`prompt:${phase.id}`);
        return {
          code: 0,
          timedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: 'x',
        };
      },
    });
    assert.equal(cont.ok, true, cont.error);
    assert.equal(cont.status, 'completed');
    assert.deepEqual(promptCalls, [], 'script phases must not call ensureSession/runPrompt');
    assert.ok(!promptCalls.includes('session:m1') && !promptCalls.includes('prompt:m1'));
    assert.ok(fs.existsSync(path.join(cwd, 'M2.txt')));
    const after = loop.loadState('cont-demo');
    assert.equal(after.phases.m1.status, 'passed');
    assert.equal(after.phases.m2.status, 'passed');
    assert.equal(after.loopRootSessionId, 'loop-root-keep-me');
    assert.ok(after.history.some((h) => h.event === 'test.marker'));
    assert.ok(after.history.length > historyLenAfterSeed);
    assert.ok(after.history.length > historyLen);
    assert.ok(after.history.some((h) => h.event === 'loop.continued'));
    assert.ok(after.history.some((h) => h.event === 'loop.acceptance_eval'));
    assert.equal(after.continuationCount, 1);
    assert.ok(after.continuedAt);
    assert.equal(after.continuations[0].reason, 'new-phases');
    assert.deepEqual(after.continuations[0].addedPhaseIds, ['m2']);
    assert.ok(after.budgetBaseline);
    assert.notEqual(after.completedAt, completedAt);
    // Script phases do not increment runsUsed; still preserved from first run.
    assert.equal(after.runsUsed, runsUsed);

    const status = loop.statusReport('cont-demo');
    assert.equal(status.continuationCount, 1);
    assert.ok(status.continuedAt);
    assert.equal(status.continuations.length, 1);
  });

  it('loop run on completed + new file phases does not mutate state and returns hint', async () => {
    const loop = require('../lib/loop');
    const def = baseDef();
    const file = writeLoopFile(cwd, 'noop-run.json', def);
    const first = await loop.runFromFile(file, { env: afEnv() });
    assert.equal(first.ok, true, first.error);
    const beforeBytes = fs.readFileSync(loop.statePath('cont-demo'));
    const beforeSnap = fs.existsSync(loop.definitionSnapshotPath('cont-demo'))
      ? fs.readFileSync(loop.definitionSnapshotPath('cont-demo'))
      : null;

    def.phases.push(scriptPhase('m2', ['true']));
    writeLoopFile(cwd, 'noop-run.json', def);

    const noop = await loop.runFromFile(file, { env: afEnv() });
    assert.equal(noop.ok, true);
    assert.equal(noop.status, 'completed');
    assert.equal(noop.message, 'loop already completed');
    assert.match(String(noop.hint || ''), /aflt loop continue/);
    assert.match(String(noop.hint || ''), /m2/);

    const afterBytes = fs.readFileSync(loop.statePath('cont-demo'));
    assert.deepEqual(afterBytes, beforeBytes, 'state.json must be unchanged');
    if (beforeSnap) {
      assert.deepEqual(
        fs.readFileSync(loop.definitionSnapshotPath('cont-demo')),
        beforeSnap,
        'definition snapshot must be unchanged'
      );
    }
    const state = loop.loadState('cont-demo');
    assert.equal(state.definition.phases.length, 1);
    assert.equal(state.phases.m2, undefined);
  });

  it('loop start on completed refuses without --fresh; --fresh resets', async () => {
    const loop = require('../lib/loop');
    const def = baseDef({ name: 'start-cont' });
    const file = writeLoopFile(cwd, 'start-cont.json', def);
    const first = await loop.runFromFile(file, { env: afEnv() });
    assert.equal(first.ok, true, first.error);
    const completed = loop.loadState('start-cont');
    assert.equal(completed.status, 'completed');
    assert.equal(completed.phases.m1.status, 'passed');

    const refused = loop.startFromFile(file);
    assert.equal(refused.ok, false);
    assert.match(String(refused.error || ''), /continue/);
    const still = loop.loadState('start-cont');
    assert.equal(still.status, 'completed');
    assert.equal(still.phases.m1.status, 'passed');

    const fresh = loop.startFromFile(file, { fresh: true });
    assert.equal(fresh.ok, true, fresh.error);
    assert.equal(fresh.state.status, 'pending');
    assert.equal(fresh.state.active, true);
    assert.equal(fresh.state.phases.m1.status, 'pending');
    assert.equal(fresh.state.runsUsed, 0);
  });

  it('dry-run continue mutates nothing and prints plan', async () => {
    const loop = require('../lib/loop');
    const def = baseDef();
    const file = writeLoopFile(cwd, 'dry-cont.json', def);
    await loop.runFromFile(file, { env: afEnv() });
    const before = fs.readFileSync(loop.statePath('cont-demo'));

    def.phases.push(scriptPhase('m2', ['true']));
    writeLoopFile(cwd, 'dry-cont.json', def);

    const dry = await loop.continueLoop(file, { env: afEnv(), dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.ok, true, dry.error);
    assert.equal(dry.plan.reason, 'new-phases');
    assert.deepEqual(dry.plan.addedPhaseIds, ['m2']);
    assert.deepEqual(dry.plan.passedPhaseIds, ['m1']);
    assert.deepEqual(dry.plan.pendingPhaseIds, ['m2']);
    assert.deepEqual(fs.readFileSync(loop.statePath('cont-demo')), before);
    assert.equal(loop.loadState('cont-demo').status, 'completed');
  });

  it('nothing-to-do refuses without mutating state', async () => {
    const loop = require('../lib/loop');
    const def = baseDef();
    const file = writeLoopFile(cwd, 'noop-cont.json', def);
    await loop.runFromFile(file, { env: afEnv() });
    const before = fs.readFileSync(loop.statePath('cont-demo'));

    const refused = await loop.continueLoop(file, { env: afEnv() });
    assert.equal(refused.ok, false);
    assert.equal(refused.nothingToDo, true);
    assert.match(String(refused.error || ''), /nothing to continue/);
    assert.deepEqual(fs.readFileSync(loop.statePath('cont-demo')), before);
  });

  it('acceptance-only continuation re-runs acceptanceEval only', async () => {
    const loop = require('../lib/loop');
    let acceptanceRuns = 0;
    const def = baseDef({
      acceptanceEval: {
        command: ['sh', '-c', 'test -f M1.txt'],
        exitCode: 0,
      },
    });
    const file = writeLoopFile(cwd, 'acc-only.json', def);
    const first = await loop.runFromFile(file, {
      env: afEnv(),
      runEval: async (evalSpec, opts) => {
        const isAcceptance =
          evalSpec &&
          Array.isArray(evalSpec.command) &&
          evalSpec.command.join(' ') === 'sh -c test -f M1.txt';
        if (isAcceptance) acceptanceRuns += 1;
        return loop.runEval(evalSpec, { ...opts, env: afEnv() });
      },
    });
    assert.equal(first.ok, true, first.error);
    assert.equal(acceptanceRuns, 1);

    def.acceptance = 'm1 done (stricter)';
    def.goal = 'Ship m1 (revised)';
    writeLoopFile(cwd, 'acc-only.json', def);

    const cont = await loop.continueLoop(file, {
      env: afEnv(),
      runEval: async (evalSpec, opts) => {
        const isAcceptance =
          evalSpec &&
          Array.isArray(evalSpec.command) &&
          evalSpec.command.join(' ') === 'sh -c test -f M1.txt';
        if (isAcceptance) acceptanceRuns += 1;
        return loop.runEval(evalSpec, { ...opts, env: afEnv() });
      },
    });
    assert.equal(cont.ok, true, cont.error);
    assert.equal(cont.status, 'completed');
    assert.equal(acceptanceRuns, 2);
    const after = loop.loadState('cont-demo');
    assert.equal(after.continuations[0].reason, 'acceptance-only');
    assert.equal(after.definition.acceptance, 'm1 done (stricter)');
    assert.ok(after.acceptanceEvalResult && after.acceptanceEvalResult.ok);
    assert.ok(after.history.some((h) => h.event === 'loop.acceptance_eval'));
  });

  it('continue hits approve gate (waiting / exit 3); approve + resume completes', async () => {
    const loop = require('../lib/loop');
    const def = baseDef();
    const file = writeLoopFile(cwd, 'gate-cont.json', def);
    await loop.runFromFile(file, { env: afEnv() });

    def.phases.push({
      id: 'gated',
      type: 'script',
      gate: 'approve',
      eval: { command: ['sh', '-c', 'echo gated > GATED.txt'], exitCode: 0 },
      onPass: 'none',
    });
    writeLoopFile(cwd, 'gate-cont.json', def);

    const cont = await loop.continueLoop(file, { env: afEnv() });
    assert.equal(cont.ok, true, cont.error);
    assert.equal(cont.status, 'waiting');
    assert.ok(cont.state.gate && cont.state.gate.waiting);

    const cli = af(['loop', 'continue', file, '--json']);
    // State is waiting now — continue refuses non-completed.
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);

    // Fresh completed → continue via CLI to assert exit 3.
    const def2 = baseDef({ name: 'gate-cli' });
    const file2 = writeLoopFile(cwd, 'gate-cli.json', def2);
    await loop.runFromFile(file2, { env: afEnv() });
    def2.phases.push({
      id: 'gated',
      type: 'script',
      gate: 'approve',
      eval: { command: ['true'], exitCode: 0 },
      onPass: 'none',
    });
    writeLoopFile(cwd, 'gate-cli.json', def2);
    const cliCont = af(['loop', 'continue', file2, '--json']);
    assert.equal(cliCont.status, 3, cliCont.stdout + cliCont.stderr);
    const cliJson = JSON.parse(cliCont.stdout);
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.status, 'waiting');

    const approved = loop.requestApprove('gate-cli');
    assert.equal(approved.ok, true, approved.error);
    const resumed = await loop.resumeLoop('gate-cli', { env: afEnv() });
    assert.equal(resumed.ok, true, resumed.error);
    assert.equal(resumed.status, 'completed');
  });

  it('budget: per-continuation maxRuns; maxPhases counts total phases', async () => {
    const loop = require('../lib/loop');
    const def = baseDef({
      budget: { maxRuns: 1, maxHours: 2, maxPhases: 2 },
      phases: [
        {
          id: 'p1',
          engine: 'cursor',
          session: 's1',
          prompt: 'p1',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 0,
          onPass: 'none',
          force: true,
        },
      ],
    });
    const file = writeLoopFile(cwd, 'budget-cont.json', def);
    let prompts = 0;
    const first = await loop.runFromFile(file, {
      env: afEnv(),
      ensureSession: async () => ({
        id: 's1',
        title: 's1',
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async () => {
        prompts += 1;
        return {
          code: 0,
          timedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: `r${prompts}`,
        };
      },
      runEval: async () => ({
        code: 0,
        timedOut: false,
        stdout: 'pass',
        stderr: '',
        cwd,
      }),
    });
    assert.equal(first.ok, true, first.error);
    assert.equal(prompts, 1);
    const afterFirst = loop.loadState('cont-demo');
    assert.equal(afterFirst.runsUsed, 1);

    // maxPhases total: adding a 3rd phase should refuse at continue plan time.
    def.phases.push(
      {
        id: 'p2',
        engine: 'cursor',
        session: 's2',
        prompt: 'p2',
        eval: { command: ['true'], exitCode: 0 },
        maxFixAttempts: 0,
        onPass: 'none',
        force: true,
      },
      {
        id: 'p3',
        engine: 'cursor',
        session: 's3',
        prompt: 'p3',
        eval: { command: ['true'], exitCode: 0 },
        maxFixAttempts: 0,
        onPass: 'none',
        force: true,
      }
    );
    writeLoopFile(cwd, 'budget-cont.json', def);
    const overPhases = await loop.continueLoop(file, { env: afEnv() });
    assert.equal(overPhases.ok, false);
    assert.match(String(overPhases.error || ''), /maxPhases/);

    // Fix maxPhases; per-continuation maxRuns=1 allows one more run despite lifetime runsUsed=1.
    def.budget.maxPhases = 5;
    def.phases = def.phases.slice(0, 2); // p1 + p2 only
    writeLoopFile(cwd, 'budget-cont.json', def);
    const cont = await loop.continueLoop(file, {
      env: afEnv(),
      ensureSession: async (phase) => ({
        id: `s-${phase.id}`,
        title: phase.id,
        engine: 'cursor',
        cwd,
        status: 'active',
      }),
      runPrompt: async () => {
        prompts += 1;
        return {
          code: 0,
          timedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: `r${prompts}`,
        };
      },
      runEval: async () => ({
        code: 0,
        timedOut: false,
        stdout: 'pass',
        stderr: '',
        cwd,
      }),
    });
    assert.equal(cont.ok, true, cont.error);
    assert.equal(cont.status, 'completed');
    assert.equal(prompts, 2, 'one new phase run under per-continuation budget');
    const after = loop.loadState('cont-demo');
    assert.equal(after.runsUsed, 2);
    assert.ok(after.budgetBaseline);
    assert.equal(after.budgetBaseline.runsUsed, 1);
    const snap = loop._test.budgetSnapshot(after);
    assert.equal(snap.continuation, true);
    assert.equal(snap.runsUsed, 1); // since continuation
    assert.equal(snap.totalRunsUsed, 2);
  });

  it('refuses non-completed statuses with a clear message', async () => {
    const loop = require('../lib/loop');
    const def = baseDef({ name: 'busy-cont' });
    const file = writeLoopFile(cwd, 'busy.json', def);
    const state = loop.createInitialState(def, { definitionPath: file });
    state.status = 'running';
    state.startedAt = new Date().toISOString();
    loop.saveState(state);

    const refused = await loop.continueLoop('busy-cont', { env: afEnv() });
    assert.equal(refused.ok, false);
    assert.match(String(refused.error || ''), /resume/);

    state.status = 'waiting';
    state.gate = { waiting: true, phaseId: 'm1' };
    loop.saveState(state);
    const waiting = await loop.continueLoop(file, { env: afEnv() });
    assert.equal(waiting.ok, false);
    assert.match(String(waiting.error || ''), /approve/);

    state.status = 'failed';
    state.gate = null;
    loop.saveState(state);
    const failed = await loop.continueLoop('busy-cont', { env: afEnv() });
    assert.equal(failed.ok, false);
    assert.match(String(failed.error || ''), /--force|failed/);
  });

  it('loopCommandExitCode exits 3 for needs_human (used by aflt loop continue)', () => {
    const loop = require('../lib/loop');
    assert.equal(
      loop.loopCommandExitCode({
        ok: false,
        status: 'needs_human',
        state: { status: 'needs_human' },
      }),
      3
    );
  });

  it('CLI loop continue --json exit codes and resume hint on completed', async () => {
    const loop = require('../lib/loop');
    const def = baseDef({ name: 'cli-cont' });
    const file = writeLoopFile(cwd, 'cli-cont.json', def);
    const first = await loop.runFromFile(file, { env: afEnv() });
    assert.equal(first.ok, true, first.error);

    const nothing = af(['loop', 'continue', 'cli-cont', '--json']);
    assert.equal(nothing.status, 1, nothing.stdout + nothing.stderr);
    const nothingJson = JSON.parse(nothing.stdout);
    assert.equal(nothingJson.ok, false);
    assert.equal(nothingJson.nothingToDo, true);

    def.phases.push(scriptPhase('m2', ['sh', '-c', 'echo m2 > M2.txt']));
    writeLoopFile(cwd, 'cli-cont.json', def);

    const dry = af(['loop', 'continue', file, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const dryJson = JSON.parse(dry.stdout);
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.plan.reason, 'new-phases');
    assert.equal(loop.loadState('cli-cont').status, 'completed');

    const cont = af(['loop', 'continue', file, '--json']);
    assert.equal(cont.status, 0, cont.stdout + cont.stderr);
    const contJson = JSON.parse(cont.stdout);
    assert.equal(contJson.ok, true);
    assert.equal(contJson.status, 'completed');
    assert.ok(fs.existsSync(path.join(cwd, 'M2.txt')));

    const resume = af(['loop', 'resume', 'cli-cont', '--json']);
    assert.equal(resume.status, 0, resume.stdout + resume.stderr);
    const resumeJson = JSON.parse(resume.stdout);
    assert.equal(resumeJson.status, 'completed');
    assert.match(String(resumeJson.hint || resume.stderr || ''), /continue/);

    // run with new phase id after completion → hint, no mutate
    def.phases.push(scriptPhase('m3', ['true']));
    writeLoopFile(cwd, 'cli-cont.json', def);
    const before = fs.readFileSync(loop.statePath('cli-cont'));
    const runAgain = af(['loop', 'run', file, '--json']);
    assert.equal(runAgain.status, 0, runAgain.stdout + runAgain.stderr);
    const runJson = JSON.parse(runAgain.stdout);
    assert.equal(runJson.message, 'loop already completed');
    assert.match(String(runJson.hint || ''), /continue/);
    assert.deepEqual(fs.readFileSync(loop.statePath('cli-cont')), before);

    const startRefuse = af(['loop', 'start', file, '--json']);
    assert.equal(startRefuse.status, 1, startRefuse.stdout + startRefuse.stderr);
    const startJson = JSON.parse(startRefuse.stdout);
    assert.equal(startJson.ok, false);
    assert.match(String(startJson.error || ''), /continue/);

    const detachDry = af(['loop', 'continue', 'cli-cont', '--detach', '--dry-run']);
    assert.equal(detachDry.status, 1);
    assert.match(detachDry.stderr + detachDry.stdout, /cannot combine --detach with --dry-run/i);

    const detach = af(['loop', 'continue', 'cli-cont', '--detach', '--json']);
    const detachJson = JSON.parse(detach.stdout);
    assert.equal(detachJson.detach, true);
    assert.equal(detachJson.loopContinue, true);
    assert.equal(detachJson.name, 'cli-cont');
  });

  it('merge keeps planned phases not in the file; updates non-passed file phases', () => {
    const loop = require('../lib/loop');
    const stored = {
      name: 'x',
      goal: 'old',
      acceptance: 'old',
      phases: [
        { id: 'm1', type: 'script', eval: { command: ['true'], exitCode: 0 } },
        { id: 'improve-r1', type: 'script', planned: true, eval: { command: ['true'], exitCode: 0 } },
        { id: 'pending', type: 'script', eval: { command: ['old'], exitCode: 0 } },
      ],
    };
    const file = {
      name: 'x',
      goal: 'new',
      acceptance: 'new',
      budget: { maxPhases: 10 },
      phases: [
        { id: 'm1', type: 'script', eval: { command: ['true'], exitCode: 0 } },
        { id: 'pending', type: 'script', eval: { command: ['new'], exitCode: 0 } },
        { id: 'm2', type: 'script', eval: { command: ['true'], exitCode: 0 } },
      ],
    };
    const phaseStates = {
      m1: { status: 'passed' },
      'improve-r1': { status: 'passed' },
      pending: { status: 'pending' },
    };
    const merge = loop.mergeDefinitionForContinue(stored, file, phaseStates);
    assert.equal(merge.definition.goal, 'new');
    assert.deepEqual(
      merge.definition.phases.map((p) => p.id),
      ['m1', 'improve-r1', 'pending', 'm2']
    );
    assert.deepEqual(merge.addedPhaseIds, ['m2']);
    assert.deepEqual(merge.updatedPhaseIds, ['pending']);
    assert.deepEqual(merge.definition.phases[2].eval.command, ['new']);
    // Passed m1 kept stored version (same id; file version not forced — both true).
    assert.equal(merge.definition.phases[0].id, 'm1');
  });
});
