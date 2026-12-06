'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function clearMods() {
  for (const m of [
    '../lib/loop',
    '../lib/loop-diagnose',
    '../lib/notify',
    '../lib/config',
    '../lib/memory',
    '../lib/dashboard',
    '../lib/dashboard-view-space',
    '../lib/registry',
    '../lib/util',
    '../lib/space',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function httpRequest(port, pathname, opts = {}) {
  const method = opts.method || 'GET';
  const body = opts.body != null ? JSON.stringify(opts.body) : null;
  const headers = Object.assign(
    {
      Host: '127.0.0.1',
      Accept: 'application/json',
    },
    opts.headers || {}
  );
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: pathname,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function seedLoopState(home, name, extra = {}) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const projectCwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(projectCwd, '.agentfleet'), { recursive: true });
  const definition = {
    name,
    cwd: projectCwd,
    budget: { maxRuns: 3, maxTokens: 1000, maxHours: 2 },
    phases: [{ id: 'm0', prompt: 'hi', eval: { command: 'true' } }],
    ...(extra.definition || {}),
  };
  const state = {
    name,
    status: 'failed',
    active: false,
    phaseId: 'm0',
    phaseIndex: 0,
    attempt: 1,
    step: 'run',
    runsUsed: 3,
    lastError: 'budget maxRuns exceeded (3/3)',
    definitionPath: path.join(projectCwd, '.agentfleet', 'loop.json'),
    phases: { m0: { id: 'm0', status: 'failed' } },
    definition,
    history: [],
    pauseRequested: false,
    stopRequested: false,
    ...extra,
  };
  if (extra.definition) state.definition = { ...definition, ...extra.definition };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify(definition, null, 2) + '\n');
  const defsDir = path.join(home, 'loops', 'definitions');
  fs.mkdirSync(defsDir, { recursive: true });
  fs.writeFileSync(path.join(defsDir, `${name}.json`), JSON.stringify(definition, null, 2) + '\n');
  fs.writeFileSync(
    path.join(projectCwd, '.agentfleet', 'loop.json'),
    JSON.stringify(definition, null, 2) + '\n'
  );
  return { state, definition, projectCwd, dir };
}

describe('loop diagnosis + budget recovery', () => {
  let home;
  let prev;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-diag-'));
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_SPACE: process.env.AFLT_SPACE,
    };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    delete process.env.AFLT_SPACE;
    clearMods();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('updateLoopBudget updates all four copies and emits history', () => {
    const loop = require('../lib/loop');
    seedLoopState(home, 'budgety');
    const result = loop.updateLoopBudget('budgety', { maxRuns: 10, maxTokens: null });
    assert.equal(result.ok, true);
    assert.equal(result.changed.maxRuns.to, 10);
    assert.equal(result.changed.maxTokens.to, null);

    const state = JSON.parse(fs.readFileSync(path.join(home, 'loops', 'budgety', 'state.json'), 'utf8'));
    assert.equal(state.definition.budget.maxRuns, 10);
    assert.equal(state.definition.budget.maxTokens, undefined);
    assert.equal(state.definition.budget.maxHours, 2);
    assert.ok(state.history.some((h) => h.event === 'loop.budget.updated'));

    const snap = JSON.parse(
      fs.readFileSync(path.join(home, 'loops', 'budgety', 'definition.json'), 'utf8')
    );
    assert.equal(snap.budget.maxRuns, 10);
    assert.equal(snap.budget.maxTokens, undefined);

    const defFile = JSON.parse(
      fs.readFileSync(path.join(home, 'loops', 'definitions', 'budgety.json'), 'utf8')
    );
    assert.equal(defFile.budget.maxRuns, 10);
    assert.equal(defFile.budget.maxTokens, undefined);

    const project = JSON.parse(
      fs.readFileSync(path.join(home, 'proj', '.agentfleet', 'loop.json'), 'utf8')
    );
    assert.equal(project.budget.maxRuns, 10);
    assert.equal(project.budget.maxTokens, undefined);
  });

  it('updateLoopBudget tolerates missing copies and unlimited removes caps', () => {
    const loop = require('../lib/loop');
    const { dir } = seedLoopState(home, 'sparse');
    fs.unlinkSync(path.join(home, 'loops', 'definitions', 'sparse.json'));
    fs.unlinkSync(path.join(dir, 'definition.json'));

    const result = loop.updateLoopBudget('sparse', {
      maxRuns: 'unlimited',
      maxHours: 'unlimited',
      maxTokens: 'unlimited',
    });
    assert.equal(result.ok, true);
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(state.definition.budget.maxRuns, undefined);
    assert.equal(state.definition.budget.maxHours, undefined);
    assert.equal(state.definition.budget.maxTokens, undefined);
    assert.ok(result.copies.some((c) => c.kind === 'definitions' && (c.skipped || c.ok)));
  });

  it('updateLoopBudget sets and removes maxPhases across copies', () => {
    const loop = require('../lib/loop');
    const { dir, projectCwd } = seedLoopState(home, 'phasey');
    const set = loop.updateLoopBudget('phasey', { maxPhases: 12 });
    assert.equal(set.ok, true);
    assert.equal(set.changed.maxPhases.from, null);
    assert.equal(set.changed.maxPhases.to, 12);
    const readBudget = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).budget;
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).definition.budget.maxPhases, 12);
    assert.equal(readBudget(path.join(dir, 'definition.json')).maxPhases, 12);
    assert.equal(readBudget(path.join(home, 'loops', 'definitions', 'phasey.json')).maxPhases, 12);
    assert.equal(readBudget(path.join(projectCwd, '.agentfleet', 'loop.json')).maxPhases, 12);

    const bad = loop.updateLoopBudget('phasey', { maxPhases: 'abc' });
    assert.equal(bad.ok, false);

    const cleared = loop.updateLoopBudget('phasey', { maxPhases: 'unlimited' });
    assert.equal(cleared.ok, true);
    assert.equal(readBudget(path.join(projectCwd, '.agentfleet', 'loop.json')).maxPhases, undefined);
  });

  it('CLI loop budget --max-phases updates and unlimited clears it', () => {
    const { projectCwd } = seedLoopState(home, 'cli-phases');
    const env = { ...process.env, AGENTFLEET_HOME: home, HOME: home };
    const upd = spawnSync(
      process.execPath,
      [afJs, 'loop', 'budget', 'cli-phases', '--max-phases', '9', '--json'],
      { encoding: 'utf8', env }
    );
    assert.equal(upd.status, 0, upd.stderr);
    const body = JSON.parse(upd.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.changed.maxPhases.to, 9);
    const file = path.join(projectCwd, '.agentfleet', 'loop.json');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).budget.maxPhases, 9);
    const clr = spawnSync(
      process.execPath,
      [afJs, 'loop', 'budget', 'cli-phases', '--max-phases', 'unlimited', '--json'],
      { encoding: 'utf8', env }
    );
    assert.equal(clr.status, 0, clr.stderr);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).budget.maxPhases, undefined);
  });

  it('CLI loop budget shows and updates caps (hermetic home)', () => {
    seedLoopState(home, 'cli-bud');
    const show = spawnSync(
      process.execPath,
      [afJs, 'loop', 'budget', 'cli-bud', '--json'],
      { encoding: 'utf8', env: { ...process.env, AGENTFLEET_HOME: home, HOME: home } }
    );
    assert.equal(show.status, 0, show.stderr);
    const shown = JSON.parse(show.stdout);
    assert.equal(shown.ok, true);
    assert.equal(shown.budget.maxRuns, 3);

    const upd = spawnSync(
      process.execPath,
      [afJs, 'loop', 'budget', 'cli-bud', '--max-runs', '12', '--max-tokens', 'unlimited', '--json'],
      { encoding: 'utf8', env: { ...process.env, AGENTFLEET_HOME: home, HOME: home } }
    );
    assert.equal(upd.status, 0, upd.stderr);
    const body = JSON.parse(upd.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.changed.maxRuns.to, 12);
    assert.equal(body.changed.maxTokens.to, null);
  });

  it('diagnoseLoop covers budget, runner-dead, gate, and phase-failed', () => {
    const diagnose = require('../lib/loop-diagnose');
    const budget = diagnose.diagnoseLoop(
      {
        name: 'x',
        status: 'failed',
        lastError: 'budget maxTokens exceeded (900/500)',
        budget: { maxTokens: 500, tokensUsed: 900 },
      },
      { space: 'lab' }
    );
    assert.equal(budget.kind, 'budget-exceeded');
    assert.match(budget.reason, /maxTokens/);
    assert.equal(budget.details.used, 900);
    assert.equal(budget.details.limit, 500);
    assert.ok(budget.nextSteps.some((s) => s.action === 'budget-raise'));
    assert.ok(budget.nextSteps.some((s) => /--space lab/.test(s.cli)));

    const dead = diagnose.diagnoseLoop(
      {
        name: 'x',
        status: 'running',
        lock: { pid: 999999, alive: false, sameHost: true },
        runnerRecovery: { reason: 'runner-dead' },
      },
      { space: 'lab' }
    );
    assert.equal(dead.kind, 'runner-dead');
    assert.match(dead.reason, /Runner stopped unexpectedly/);
    assert.ok(dead.nextSteps.some((s) => s.action === 'resume-force' && /--force/.test(s.cli)));

    const gate = diagnose.diagnoseLoop(
      {
        name: 'x',
        status: 'waiting',
        gate: { waiting: true, phaseId: 'm1' },
        phaseId: 'm1',
      },
      { space: 'lab', home }
    );
    assert.equal(gate.kind, 'waiting-approval');
    assert.ok(gate.warnings.length >= 1);
    assert.match(gate.warnings[0], /notify test/);
    assert.ok(gate.nextSteps.some((s) => s.action === 'approve'));

    const failed = diagnose.diagnoseLoop(
      {
        name: 'x',
        status: 'failed',
        phaseId: 'm0',
        lastError: 'eval exit 1',
        currentEval: { text: 'boom\nline2' },
      },
      { space: 'lab' }
    );
    assert.equal(failed.kind, 'phase-failed');
    assert.ok(failed.nextSteps.some((s) => s.action === 'retry-phase'));
    assert.ok(failed.nextSteps.some((s) => s.action === 'resume-force'));
    assert.equal(failed.details.logPath, '/making-of/x?space=lab');
    assert.ok(failed.nextSteps.some((s) => /--space lab/.test(s.cli) && /retry/.test(s.cli)));
  });

  it('resolves --space from home path when opts.space omitted', () => {
    const diagnose = require('../lib/loop-diagnose');
    const spaceHome = path.join(home, '.agentfleet', 'spaces', 'fromhome');
    fs.mkdirSync(spaceHome, { recursive: true });
    const d = diagnose.diagnoseLoop(
      {
        name: 'n',
        status: 'failed',
        phaseId: 'm1',
        lastError: 'phase m1 failed: protected path(s) changed since base abcdef012345: .agentfleet/loop.json.',
      },
      { home: spaceHome }
    );
    assert.equal(d.kind, 'phase-failed');
    assert.equal(d.details.space, 'fromhome');
    assert.equal(d.details.logPath, '/making-of/n?space=fromhome');
    assert.ok(d.nextSteps.every((s) => !s.cli || /--space fromhome/.test(s.cli)));
    assert.equal(d.details.protectedBudgetOnly, true);
  });

  it('dead pid → runner-dead; alive/EPERM → not dead', () => {
    const loop = require('../lib/loop');
    const diagnose = require('../lib/loop-diagnose');
    const host = os.hostname();

    assert.equal(
      loop.lockIsDeadOnThisHost({ pid: 999999991, host }),
      true
    );
    assert.equal(
      loop.lockIsDeadOnThisHost({ pid: process.pid, host }),
      false
    );

    const deadReport = {
      name: 'r',
      status: 'running',
      lock: { pid: 999999991, alive: false, host, sameHost: true },
    };
    assert.equal(diagnose.isRunnerDeadReport(deadReport), true);

    const aliveReport = {
      name: 'r',
      status: 'running',
      lock: { pid: process.pid, alive: true, host, sameHost: true },
    };
    assert.equal(diagnose.isRunnerDeadReport(aliveReport), false);
  });

  it('retryPhase resets failed phase to pending', () => {
    const loop = require('../lib/loop');
    seedLoopState(home, 'retry-me', {
      status: 'failed',
      lastError: 'eval exit 1',
      phases: { m0: { id: 'm0', status: 'failed', lastError: 'eval exit 1' } },
    });
    const result = loop.retryPhase('retry-me', { phaseId: 'm0' });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'pending');
    const state = loop.loadState('retry-me');
    assert.equal(state.phases.m0.status, 'pending');
    assert.equal(state.active, true);
    assert.ok(state.history.some((h) => h.event === 'loop.phase.retry'));
  });

  it('dashboard POST budget + resume with injected stubs (no real loops)', async () => {
    const named = require('./_named-space-view');
    const spacesRoot = path.join(home, '.agentfleet', 'spaces');
    const spaceHome = path.join(spacesRoot, 'diag');
    fs.mkdirSync(spaceHome, { recursive: true });
    fs.writeFileSync(path.join(spaceHome, 'config.json'), '{}\n');
    seedLoopState(spaceHome, 'dash-bud', {
      status: 'failed',
      lastError: 'budget maxRuns exceeded (3/3)',
    });
    process.env.AGENTFLEET_HOME = spaceHome;
    clearMods();

    let budgetCalls = 0;
    let resumeCalls = 0;
    const dash = require('../lib/dashboard');
    const handle = dash.createDashboardServer({
      loopScheduler: false,
      sseIntervalMs: 60_000,
      registryPollMs: 60_000,
      captureTurns: false,
      loopBudget: (name, patch, opts) => {
        budgetCalls += 1;
        assert.equal(name, 'dash-bud');
        assert.equal(patch.maxRuns, 20);
        assert.ok(opts && opts.home);
        return {
          ok: true,
          name,
          status: 'failed',
          changed: { maxRuns: { from: 3, to: 20 } },
          budget: { maxRuns: 20 },
          copies: [],
          state: { name, active: false, status: 'failed' },
        };
      },
      loopResume: (name, opts) => {
        resumeCalls += 1;
        assert.equal(name, 'dash-bud');
        assert.equal(opts.force, true);
        return { ok: true, name, status: 'pending', state: { name, active: true, status: 'pending' } };
      },
      loopRetry: (name, opts) => {
        assert.equal(name, 'dash-bud');
        return {
          ok: true,
          name,
          phaseId: opts.phaseId || 'm0',
          status: 'pending',
          state: { name, active: true, status: 'pending' },
        };
      },
    });
    await new Promise((resolve) => handle.server.listen(0, '127.0.0.1', resolve));
    const port = handle.server.address().port;
    const q = (p) => named.withSpace(p, 'diag');
    try {
      const st = JSON.parse((await httpRequest(port, q('/api/state'))).body);
      const headers = { 'x-aflt-action-token': st.actions.actionToken };

      const bud = await httpRequest(port, q('/api/loops/dash-bud/budget'), {
        method: 'POST',
        headers,
        body: { maxRuns: 20, resume: true },
      });
      assert.equal(bud.status, 200, bud.body);
      const budBody = JSON.parse(bud.body);
      assert.equal(budBody.ok, true);
      assert.equal(budgetCalls, 1);
      assert.equal(resumeCalls, 1);
      assert.ok(budBody.resume && budBody.resume.ok);

      const retry = await httpRequest(port, q('/api/loops/dash-bud/retry'), {
        method: 'POST',
        headers,
        body: { phaseId: 'm0', resume: true },
      });
      assert.equal(retry.status, 200, retry.body);
      assert.equal(resumeCalls, 2);

      const detail = await httpRequest(port, q('/api/loops/dash-bud'));
      assert.equal(detail.status, 200, detail.body);
      const report = JSON.parse(detail.body);
      assert.ok(report.diagnosis);
      assert.ok(
        report.diagnosis.kind === 'budget-exceeded' ||
          report.diagnosis.kind === 'phase-failed' ||
          report.status
      );
    } finally {
      await handle.close();
    }
  });

  it('dashboard UI renders diagnosis banner with CLI-titled actions', () => {
    const ui = require('../templates/dashboard/dashboard.js');
    const html = ui.renderLoopDetailHtml({
      name: 'ui-bud',
      status: 'failed',
      lastError: 'budget maxRuns exceeded (3/3)',
      diagnosis: {
        kind: 'budget-exceeded',
        severity: 'error',
        reason: 'Budget maxRuns exceeded (3/3).',
        details: { field: 'maxRuns', used: 3, limit: 3 },
        nextSteps: [
          {
            label: 'Raise limit',
            cli: 'aflt --space lab loop budget ui-bud --max-runs N --resume',
            action: 'budget-raise',
            confirm: true,
            inputs: [{ name: 'maxRuns', label: 'New limit' }],
          },
          {
            label: 'Remove limit',
            cli: 'aflt --space lab loop budget ui-bud --max-runs unlimited --resume',
            action: 'budget-unlimited',
            confirm: true,
          },
        ],
        warnings: [],
      },
      pipeline: [],
    });
    assert.match(html, /loops-diagnosis-banner/);
    assert.match(html, /Budget maxRuns exceeded/);
    assert.match(html, /data-loop-action="budget-raise"/);
    assert.match(html, /aflt --space lab loop budget/);
    assert.equal(
      ui.loopCanResume({
        status: 'running',
        diagnosis: { kind: 'runner-dead' },
      }),
      true
    );
    assert.equal(ui.loopResumeNeedsForce({ status: 'failed' }), true);

    const failedHtml = ui.renderLoopDetailHtml({
      name: 'ui-fail',
      status: 'failed',
      diagnosis: {
        kind: 'phase-failed',
        severity: 'error',
        reason: 'Phase failed: eval exit 1',
        details: {
          phaseId: 'm0',
          logPath: '/making-of/ui-fail?space=lab',
          makingOfPath: '/making-of/ui-fail?space=lab',
        },
        nextSteps: [
          {
            label: 'Retry phase',
            cli: 'aflt --space lab loop retry ui-fail --phase m0',
            action: 'retry-phase',
            confirm: true,
          },
          { label: 'Open Making of', cli: 'aflt --space lab making-of ui-fail', action: 'making-of' },
        ],
        warnings: [],
      },
      pipeline: [],
    });
    assert.match(failedHtml, /href="\/making-of\/ui-fail\?space=lab"/);
  });
});

describe('not-running diagnosis and plainStatus words', () => {
  const diagnose = require('../lib/loop-diagnose');
  const words = require('../lib/loop-status-words');
  const live = { runnerPid: 4242, lock: { pid: 4242, alive: true } };
  const none = { runnerPid: null, lock: null };

  it('pending or running with no runner => not-running with a start-it-now step', () => {
    for (const status of ['pending', 'running']) {
      const d = diagnose.diagnoseLoop({ name: 'x', status, ...none }, { space: 'lab' });
      assert.equal(d.kind, 'not-running');
      assert.equal(d.severity, 'warning');
      assert.equal(d.nextSteps[0].label, 'Start it now');
      assert.equal(d.nextSteps[0].cli, 'aflt --space lab loop resume x --detach');
      assert.equal(d.nextSteps[0].action, 'resume');
      assert.doesNotMatch(d.reason, /pending|active|lock|scheduler/i);
    }
  });

  it('a live runner, unknown liveness, or other states give no not-running', () => {
    assert.equal(diagnose.diagnoseLoop({ name: 'x', status: 'running', ...live }), null);
    assert.equal(diagnose.diagnoseLoop({ name: 'x', status: 'pending', ...live }), null);
    // No runner information in the report at all: never claim "not running".
    assert.equal(diagnose.diagnoseLoop({ name: 'x', status: 'running' }), null);
    assert.equal(diagnose.diagnoseLoop({ name: 'x', status: 'paused', ...none }), null);
    assert.equal(diagnose.diagnoseLoop({ name: 'x', status: 'completed', ...none }), null);
  });

  it('a dead recorded runner stays runner-dead (more specific)', () => {
    const d = diagnose.diagnoseLoop({
      name: 'x',
      status: 'running',
      runnerPid: null,
      lock: { pid: 999999, alive: false, sameHost: true },
      runnerRecovery: { reason: 'runner-dead' },
    });
    assert.equal(d.kind, 'runner-dead');
  });

  it('plainStatus: running vs starting vs not running', () => {
    assert.equal(diagnose.plainStatus({ name: 'x', status: 'running', ...live }).word, 'running');
    const starting = diagnose.plainStatus({ name: 'x', status: 'pending', ...live });
    assert.equal(starting.word, 'starting');
    assert.equal(starting.color, 'green');
    const nr = diagnose.plainStatus({ name: 'x', status: 'pending', ...none }, { space: 'lab' });
    assert.equal(nr.kind, 'not-running');
    assert.equal(nr.word, 'not running');
    assert.equal(nr.runnerLive, false);
    assert.equal(nr.color, 'yellow');
    assert.equal(nr.nextStep.label, 'Start it now');
    assert.match(nr.problem, /Nothing is running/);
    assert.equal(diagnose.plainStatus({ name: 'x', status: 'running', ...none }).word, 'not running');
  });

  it('plainStatus: waiting, paused, stopped, finished, failed', () => {
    const gate = diagnose.plainStatus({
      name: 'x',
      status: 'waiting',
      gate: { waiting: true, phaseId: 'm1' },
      ...live,
    });
    assert.equal(gate.text, 'waiting for you (approval)');
    assert.equal(gate.word, 'waiting for you');
    assert.equal(gate.detail, 'approval');
    assert.equal(gate.nextStep.label, 'Approve');
    assert.equal(
      diagnose.plainStatus({ name: 'x', status: 'needs_human', ...none }).text,
      'waiting for you (needs help)'
    );
    assert.equal(diagnose.plainStatus({ name: 'x', status: 'paused', ...none }).word, 'paused');
    assert.equal(diagnose.plainStatus({ name: 'x', status: 'stopped', ...none }).word, 'stopped');
    const done = diagnose.plainStatus({ name: 'x', status: 'completed', ...none });
    assert.equal(done.word, 'finished');
    assert.equal(done.problem, null);
    const failed = diagnose.plainStatus({
      name: 'x',
      status: 'failed',
      phaseId: 'm0',
      lastError: 'eval exit 1',
      ...none,
    });
    assert.equal(failed.word, 'failed');
    assert.equal(failed.color, 'red');
    assert.match(failed.problem, /Phase failed: eval exit 1/);
    assert.equal(failed.nextStep.label, 'Retry phase');
  });

  it('plainStatus: phase label, elapsed, tokens, runs; finished uses last phase', () => {
    const p = diagnose.plainStatus({
      name: 'x',
      status: 'running',
      ...live,
      phaseId: 'm1-count',
      phaseTitle: 'Count things',
      elapsedMs: 125000,
      budget: { tokensUsed: 1200, maxTokens: null, runsUsed: 2, maxRuns: 10 },
    });
    assert.equal(p.phase, 'm1-count · Count things');
    assert.equal(p.elapsed, '2m 5s');
    assert.equal(p.tokens, '1200 / unlimited');
    assert.equal(p.runs, '2 / 10');
    const f = diagnose.plainStatus({
      name: 'x',
      status: 'completed',
      ...none,
      phaseId: null,
      lastPhaseId: 'm7',
    });
    assert.equal(f.phase, 'm7');
    assert.equal(diagnose.plainStatus({ name: 'x', status: 'pending', ...live }).phase, '(none yet)');
  });

  it('plain words never use internal jargon', () => {
    const jargon = /pending|active|\bpin\b|gate|scheduler|scheduling|lease|lock|maxPhases|kickoff/i;
    const reports = [
      ...['pending', 'running', 'waiting', 'needs_human', 'paused', 'stopped', 'completed', 'failed'].flatMap(
        (status) => [
          { name: 'x', status, ...live },
          { name: 'x', status, ...none },
        ]
      ),
      { name: 'x', status: 'waiting', gate: { waiting: true, phaseId: 'm1' } },
    ];
    for (const r of reports) {
      const p = diagnose.plainStatus(r);
      assert.doesNotMatch(p.text, jargon, p.text);
      if (p.nextStep) assert.doesNotMatch(p.nextStep.label, jargon, p.nextStep.label);
    }
    for (const w of Object.values(words.LOOP_WORDS)) assert.doesNotMatch(w, jargon);
  });

  it('shared helpers: session, phase, and loop words; elapsed and budget formatting', () => {
    assert.equal(words.plainSessionState('running'), 'running');
    assert.equal(words.plainSessionState('waiting'), 'waiting for you');
    assert.equal(words.plainSessionState('idle'), 'idle');
    assert.equal(words.plainSessionState('done'), 'finished');
    assert.equal(words.plainSessionState('failed'), 'failed');
    assert.equal(words.plainPhaseState('pending'), 'not started');
    assert.equal(words.plainPhaseState('passed'), 'finished');
    assert.equal(words.plainPhaseState('pending', { type: 'plan-next' }), 'planning next steps');
    assert.equal(words.plainPhaseState('running', { type: 'plan-next' }), 'planning next steps');
    assert.equal(words.plainPhaseState('passed', { type: 'plan-next' }), 'finished');
    assert.equal(words.plainLoopState('needs_human'), 'waiting for you');
    assert.equal(words.plainLoopState('completed'), 'finished');
    assert.equal(words.formatElapsed(null), '—');
    assert.equal(words.formatElapsed(45000), '45s');
    assert.equal(words.formatElapsed(3_900_000), '1h 5m');
    assert.equal(words.formatBudgetUsed(3, 'unlimited'), '3 / unlimited');
    assert.equal(words.formatBudgetUsed(undefined, 5), '0 / 5');
    assert.equal(words.phaseLabel('m0', null), 'm0');
    // loop-diagnose re-exports the same functions (one source).
    assert.equal(diagnose.formatElapsed, words.formatElapsed);
    assert.equal(diagnose.plainLoopState, words.plainLoopState);
  });

  it('dashboard Resume is available for not-running loops', () => {
    const ui = require('../templates/dashboard/dashboard.js');
    const d = { kind: 'not-running' };
    assert.equal(ui.loopCanResume({ status: 'pending', diagnosis: d }), true);
    assert.equal(ui.loopCanResume({ status: 'running', diagnosis: d }), true);
    assert.equal(ui.loopCanResume({ status: 'running', runnerPid: 5, diagnosis: d }), false);
    assert.equal(ui.loopResumeNeedsForce({ status: 'pending', diagnosis: d }), false);
  });
});
