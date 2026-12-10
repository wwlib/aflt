'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const waitfor = require('../lib/loop-waitfor');

function clearMods() {
  for (const m of [
    '../lib/util',
    '../lib/usage',
    '../lib/copilot',
    '../lib/turns',
    '../lib/loop',
    '../lib/loop-diagnose',
    '../lib/registry',
    '../lib/config',
    '../lib/making-of',
    '../lib/making-of-view',
    '../lib/dashboard',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, label, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + label);
    await sleep(15);
  }
}

/** A hermetic fleet home plus helpers to run loops in it, in this process. */
function harness() {
  clearMods();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-waitfor-home-'));
  const prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
  process.env.HOME = home;
  process.env.AGENTFLEET_HOME = home;
  const loop = require('../lib/loop');
  const diagnose = require('../lib/loop-diagnose');
  const prompts = [];
  const dirs = [];
  const cwd = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'af-waitfor-cwd-'));
    dirs.push(d);
    return d;
  };
  const stubs = {
    waitPollMs: 20,
    env: { ...process.env },
    ensureSession: async (phase) => ({ id: 'sess-' + phase.id, title: phase.id, engine: 'cursor', cwd: home, status: 'active' }),
    runPrompt: async (_session, _prompt, phase) => {
      prompts.push(phase.id);
      return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r-' + prompts.length };
    },
  };
  const start = (def) => {
    const dir = cwd();
    const file = path.join(dir, def.name + '.json');
    fs.writeFileSync(file, JSON.stringify({ cwd: dir, engine: 'cursor', allow: { commit: false, merge: false, push: false }, budget: { maxRuns: 10, maxHours: 1 }, ...def }));
    return { dir, done: loop.runFromFile(file, stubs) };
  };
  const finish = () => {
    clearMods();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  };
  return { home, loop, diagnose, prompts, start, finish, cwd };
}

/** Script phase that holds until the file `go` exists. */
function holdUntil(go) {
  return { id: 'publish', type: 'script', eval: { command: ['sh', '-c', 'while [ ! -f "' + go + '" ]; do sleep 0.05; done'], exitCode: 0 } };
}

function consumer(name, waitFor, extra = {}) {
  return {
    name,
    phases: [
      {
        id: 'build',
        prompt: 'build on the published data',
        waitFor,
        eval: { command: ['true'], exitCode: 0 },
        maxFixAttempts: 0,
        ...extra,
      },
    ],
  };
}

describe('waitFor: definition', () => {
  const loop = require('../lib/loop');
  const base = (phase) => ({
    name: 'wf-def',
    cwd: os.tmpdir(),
    engine: 'cursor',
    phases: [{ id: 'p', prompt: 'x', eval: { command: ['true'] }, ...phase }],
  });
  const check = (phase) => loop.validateDefinition(base(phase), { checkCwd: false });

  it('accepts loop, loop+phase, path and a single object, with a timeout', () => {
    const r = check({
      waitFor: [
        { loop: 'Loop A' },
        { loop: 'loop-a', phase: 'publish2', status: 'completed' },
        { path: '../loop-a/dist/READY.json', changedSince: 'phaseStart' },
      ],
      waitTimeoutSec: 36000,
    });
    assert.equal(r.ok, true, (r.errors || []).join('; '));
    const p = r.definition.phases[0];
    assert.deepEqual(p.waitFor, [
      { loop: 'loop-a', phase: null },
      { loop: 'loop-a', phase: 'publish2' },
      { path: '../loop-a/dist/READY.json', changedSince: 'phaseStart' },
    ]);
    assert.equal(p.waitTimeoutSec, 36000);
    const single = check({ waitFor: { loop: 'loop-a' } });
    assert.equal(single.ok, true);
    assert.equal(single.definition.phases[0].waitTimeoutSec, waitfor.DEFAULT_WAIT_TIMEOUT_SEC);
    const again = loop.validateDefinition(
      { ...base({}), phases: [{ ...base({}).phases[0], waitFor: p.waitFor, waitTimeoutSec: 5 }] },
      { checkCwd: false }
    );
    assert.equal(again.ok, true, 'a normalized definition validates again');
  });

  it('leaves phases without waitFor unchanged', () => {
    const r = check({});
    assert.equal(r.ok, true);
    assert.equal('waitFor' in r.definition.phases[0], false);
    assert.equal('waitTimeoutSec' in r.definition.phases[0], false);
  });

  it('rejects mistakes with a message that names the problem', () => {
    const msg = (phase) => (check(phase).errors || []).join('; ');
    assert.match(msg({ waitFor: [{ loop: 'wf-def' }] }), /cannot wait on its own loop/);
    assert.match(msg({ waitFor: [{ loop: 'a', space: 'other' }] }), /inside one space/);
    assert.match(msg({ waitFor: [{ loop: 'a', path: 'x' }] }), /a loop or a path, not both/);
    assert.match(msg({ waitFor: [{}] }), /needs a "loop"/);
    assert.match(msg({ waitFor: [{ path: 'x', changedSince: 'yesterday' }] }), /changedSince must be/);
    assert.match(msg({ waitFor: [{ loop: 'a', color: 'red' }] }), /unknown key "color"/);
    assert.match(msg({ waitFor: [{ loop: 'a', status: 'running' }] }), /status must be "completed"/);
    assert.match(msg({ waitFor: [{ loop: 'a' }], waitTimeoutSec: -1 }), /waitTimeoutSec must be an integer/);
    assert.match(msg({ waitTimeoutSec: 60 }), /waitTimeoutSec needs a waitFor list/);
  });
});

describe('waitFor: evaluating dependencies', () => {
  const state = (status, phases = {}, defPhases = Object.keys(phases)) => ({
    name: 'x',
    status,
    phases: Object.fromEntries(Object.entries(phases).map(([id, st]) => [id, { id, status: st }])),
    definition: { phases: defPhases.map((id) => ({ id })) },
  });
  const run = (deps, loops = {}, fs_ = {}, since = {}) =>
    waitfor.evaluateWaitFor(deps, {
      readLoop: (n) => loops[n] || null,
      statPath: (p) => fs_[p] || null,
      since,
    });

  it('a whole loop is met only when it completed', () => {
    const dep = [{ loop: 'a', phase: null }];
    assert.equal(run(dep, { a: state('completed') }).status, 'met');
    assert.equal(run(dep, { a: state('running') }).status, 'waiting');
    assert.equal(run(dep, { a: state('needs_human') }).deps[0].reason, 'a is needs help');
    const missing = run(dep, {});
    assert.equal(missing.status, 'waiting');
    assert.equal(missing.deps[0].missing, true);
    const failed = run(dep, { a: state('failed') });
    assert.equal(failed.status, 'blocked');
    assert.match(failed.blocked.reason, /a failed/);
  });

  it('a phase is met when it passed, and blocked when it can never pass', () => {
    const dep = [{ loop: 'a', phase: 'publish' }];
    assert.equal(run(dep, { a: state('running', { publish: 'passed', next: 'running' }) }).status, 'met');
    assert.equal(run(dep, { a: state('running', { publish: 'running' }) }).status, 'waiting');
    assert.match(run(dep, { a: state('running', { publish: 'failed' }) }).blocked.reason, /a\/publish failed/);
    assert.match(run(dep, { a: state('failed', { publish: 'pending' }) }).blocked.reason, /a failed before publish passed/);
    assert.match(run(dep, { a: state('completed', { other: 'passed' }) }).blocked.reason, /no phase named publish/);
    assert.match(run(dep, { a: state('completed', { publish: 'skipped' }) }).blocked.reason, /finished without publish passing/);
    // A planned phase that does not exist yet is not an error while the loop still runs.
    assert.equal(run(dep, { a: state('running', { other: 'running' }) }).status, 'waiting');
  });

  it('a path is met when it exists, and when it changed since the phase started', () => {
    const exists = [{ path: 'READY.json', changedSince: null }];
    assert.equal(run(exists, {}, {}).status, 'waiting');
    assert.equal(run(exists, {}, { 'READY.json': { mtimeMs: 5 } }).status, 'met');
    const changed = [{ path: 'READY.json', changedSince: 'phaseStart' }];
    const since = { phaseStart: 100 };
    assert.equal(run(changed, {}, { 'READY.json': { mtimeMs: 50 } }, since).status, 'waiting');
    assert.equal(run(changed, {}, { 'READY.json': { mtimeMs: 150 } }, since).status, 'met');
  });

  it('every dependency must be met; the text names what is left', () => {
    const deps = [
      { loop: 'a', phase: 'publish' },
      { path: 'READY.json', changedSince: null },
      { loop: 'b', phase: null },
    ];
    const r = run(deps, { a: state('running', { publish: 'passed' }), b: state('running') });
    assert.equal(r.status, 'waiting');
    assert.equal(waitfor.waitingOnText(r.deps), 'file READY.json and b');
  });

  it('finds a cycle through loops that are waiting with a live runner', () => {
    const waiting = (...loops) => ({
      status: 'running',
      waitFor: { deps: loops.map((l) => ({ kind: 'loop', loop: l, state: 'waiting', label: l })) },
    });
    const all = { b: waiting('c'), c: waiting('a') };
    const selfViews = [{ kind: 'loop', loop: 'b', state: 'waiting', label: 'b' }];
    const live = () => true;
    assert.deepEqual(waitfor.findWaitCycle('a', selfViews, (n) => all[n] || null, live), ['a', 'b', 'c', 'a']);
    assert.equal(waitfor.findWaitCycle('a', selfViews, (n) => all[n] || null, () => false), null, 'a dead runner is not a deadlock');
    assert.equal(waitfor.findWaitCycle('a', selfViews, (n) => ({ b: { status: 'running' } })[n] || null, live), null, 'b is not waiting');
  });
});

describe('waitFor: running loops', () => {
  it('waits for another loop\'s phase without agent calls, shows it everywhere, then runs', async () => {
    const h = harness();
    try {
      const go = path.join(h.cwd(), 'go');
      const cons = h.start(consumer('wf-cons', [{ loop: 'wf-pub', phase: 'publish' }]));
      const s1 = await until(() => {
        const s = h.loop.loadState('wf-cons');
        return s && s.step === 'wait' ? s : null;
      }, 'consumer to wait');
      assert.equal(s1.status, 'running');
      assert.equal(s1.waitFor.deps[0].missing, true, 'the other loop has not started yet');
      assert.deepEqual(h.prompts, []);

      const pub = h.start({ name: 'wf-pub', phases: [holdUntil(go)] });
      await until(() => {
        const s = h.loop.loadState('wf-pub');
        return s && s.phases.publish && s.phases.publish.status === 'running';
      }, 'publisher to run');
      await until(() => {
        const s = h.loop.loadState('wf-cons');
        return s.waitFor && !s.waitFor.deps[0].missing;
      }, 'consumer to see the publisher');

      // CLI / live view / dashboard all read this one report.
      const report = h.loop.statusReport('wf-cons');
      assert.equal(report.status, 'running');
      assert.equal(report.waitFor.waitingOn, 'wf-pub/publish');
      assert.match(report.waitFor.deps[0].reason, /publish is running/);
      assert.equal(report.runsUsed, 0, 'no agent run is used while waiting');
      const phase = report.pipeline.find((p) => p.id === 'build');
      assert.equal(phase.status, 'blocked');
      assert.equal(phase.waitingOn, 'wf-pub/publish');
      assert.deepEqual(phase.dependsOn, ['wf-pub/publish']);
      assert.equal(report.steps.find((s) => s.id === 'wait').active, true);
      assert.equal(report.steps.find((s) => s.id === 'develop').active, false);
      const plain = h.diagnose.plainStatus(report, { diagnosis: report.diagnosis });
      assert.equal(plain.kind, 'waiting-on');
      assert.equal(plain.text, 'waiting on wf-pub/publish');
      const cli = execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'af.js'), 'loop', 'status', 'wf-cons'], {
        env: { ...process.env, HOME: h.home, AGENTFLEET_HOME: h.home },
        encoding: 'utf8',
      });
      assert.match(cli, /state: waiting on wf-pub\/publish/);
      assert.match(cli, /now: waiting on wf-pub\/publish \(phase build; no agent calls while it waits\)/);
      assert.match(cli, /build: waiting on wf-pub\/publish/);
      const dash = require('../templates/dashboard/dashboard.js');
      const row = dash.renderLoopsListHtml([report], 'wf-cons');
      assert.match(row, /waiting on wf-pub\/publish/);
      assert.match(dash.renderLoopDetailHtml(report), /waits for wf-pub\/publish/);

      fs.writeFileSync(go, 'x');
      const [pr, cr] = await Promise.all([pub.done, cons.done]);
      assert.equal(pr.ok, true, pr.error);
      assert.equal(cr.ok, true, cr.error);
      assert.deepEqual(h.prompts, ['build'], 'the agent ran once, after the dependency was ready');
      const done = h.loop.loadState('wf-cons');
      assert.equal(done.status, 'completed');
      assert.equal(done.waitFor, null);
      assert.ok(done.phases.build.wait.satisfiedAt);
      const events = done.history.map((e) => e.event);
      assert.ok(events.indexOf('loop.phase.waiting') < events.indexOf('loop.phase.wait_done'));
      assert.ok(events.indexOf('loop.phase.wait_done') < events.indexOf('loop.phase.passed'));
      assert.equal(h.loop.statusReport('wf-cons').waitFor, null);
    } finally {
      h.finish();
    }
  });

  it('does not wait when the dependency is already met', async () => {
    const h = harness();
    try {
      const pub = await h.start({ name: 'wf-ready', phases: [{ id: 'publish', type: 'script', eval: { command: ['true'], exitCode: 0 } }] }).done;
      assert.equal(pub.ok, true);
      const res = await h.start(consumer('wf-after', [{ loop: 'wf-ready', phase: 'publish' }])).done;
      assert.equal(res.ok, true, res.error);
      const state = h.loop.loadState('wf-after');
      assert.equal(state.history.some((e) => e.event === 'loop.phase.waiting'), false);
      assert.deepEqual(h.prompts, ['build']);
    } finally {
      h.finish();
    }
  });

  it('sends the loop to needs_human, without an agent call, when the dependency failed', async () => {
    const h = harness();
    try {
      const pub = await h.start({ name: 'wf-bad', phases: [{ id: 'publish', type: 'script', eval: { command: ['false'], exitCode: 0 } }] }).done;
      assert.equal(pub.ok, false);
      const res = await h.start(consumer('wf-needs-bad', [{ loop: 'wf-bad', phase: 'publish' }])).done;
      assert.equal(res.status, 'needs_human');
      const state = h.loop.loadState('wf-needs-bad');
      assert.equal(state.status, 'needs_human');
      assert.match(state.lastError, /phase build cannot start: wf-bad\/publish failed/);
      assert.equal(state.runsUsed, 0);
      assert.deepEqual(h.prompts, []);
      assert.equal(state.history.some((e) => e.event === 'loop.phase.wait_blocked'), true);
      assert.equal(h.loop.statusReport('wf-needs-bad').waitFor, null);
    } finally {
      h.finish();
    }
  });

  it('gives up after waitTimeoutSec: needs_human with the reason, no attempt used', async () => {
    const h = harness();
    try {
      const res = await h.start(consumer('wf-slow', [{ loop: 'wf-never', phase: 'publish' }], { waitTimeoutSec: 1 })).done;
      assert.equal(res.status, 'needs_human');
      const state = h.loop.loadState('wf-slow');
      assert.match(state.lastError, /timed out after .* waiting on wf-never\/publish \(waitTimeoutSec 1\)/);
      assert.equal(state.runsUsed, 0);
      assert.equal(state.phases.build.attempts || 0, 0);
      assert.deepEqual(h.prompts, []);
    } finally {
      h.finish();
    }
  });

  it('stops two loops that wait on each other instead of waiting forever', async () => {
    const h = harness();
    try {
      const a = h.start({ ...consumer('wf-cyc-a', [{ loop: 'wf-cyc-b', phase: 'build' }]) });
      const b = h.start({ ...consumer('wf-cyc-b', [{ loop: 'wf-cyc-a', phase: 'build' }]) });
      const first = await Promise.race([a.done.then((r) => ['wf-cyc-a', r]), b.done.then((r) => ['wf-cyc-b', r])]);
      assert.equal(first[1].status, 'needs_human');
      const halted = h.loop.loadState(first[0]);
      assert.match(halted.lastError, /loops wait on each other \(wf-cyc-[ab] → wf-cyc-[ab] → wf-cyc-[ab]\)/);
      for (const n of ['wf-cyc-a', 'wf-cyc-b']) h.loop.requestStop(n);
      await Promise.all([a.done, b.done]);
      assert.deepEqual(h.prompts, []);
    } finally {
      h.finish();
    }
  });

  it('waits for a file to change since the phase started', async () => {
    const h = harness();
    try {
      const dir = h.cwd();
      const ready = path.join(dir, 'READY.json');
      fs.writeFileSync(ready, '{"commit":"old"}');
      const past = new Date(Date.now() - 60000);
      fs.utimesSync(ready, past, past);
      const cons = h.start({
        ...consumer('wf-file', [{ path: ready, changedSince: 'phaseStart' }]),
      });
      const waiting = await until(() => {
        const s = h.loop.loadState('wf-file');
        return s && s.step === 'wait' ? s : null;
      }, 'file wait');
      assert.match(waiting.waitFor.deps[0].reason, /has not changed since the phase started/);
      assert.equal(h.loop.statusReport('wf-file').waitFor.waitingOn, 'file ' + ready);
      assert.deepEqual(h.prompts, []);
      fs.writeFileSync(ready, '{"commit":"new"}');
      const res = await cons.done;
      assert.equal(res.ok, true, res.error);
      assert.deepEqual(h.prompts, ['build']);
    } finally {
      h.finish();
    }
  });

  it('stop works while waiting', async () => {
    const h = harness();
    try {
      const cons = h.start(consumer('wf-stop', [{ loop: 'wf-nobody' }]));
      await until(() => {
        const s = h.loop.loadState('wf-stop');
        return s && s.step === 'wait';
      }, 'wait');
      h.loop.requestStop('wf-stop');
      const res = await cons.done;
      assert.equal(res.status, 'stopped');
      assert.deepEqual(h.prompts, []);
    } finally {
      h.finish();
    }
  });

  it('does not count the wait as run time', async () => {
    const h = harness();
    try {
      const go = path.join(h.cwd(), 'go');
      const cons = h.start(consumer('wf-clock', [{ loop: 'wf-clock-pub', phase: 'publish' }]));
      await until(() => {
        const s = h.loop.loadState('wf-clock');
        return s && s.step === 'wait';
      }, 'wait');
      const closed = h.loop.loadState('wf-clock');
      assert.equal(closed.runSegmentStartedAt, null, 'the run clock stops while waiting');
      const pub = h.start({ name: 'wf-clock-pub', phases: [holdUntil(go)] });
      await sleep(300);
      fs.writeFileSync(go, 'x');
      await Promise.all([pub.done, cons.done]);
      assert.equal(h.loop.loadState('wf-clock').status, 'completed');
    } finally {
      h.finish();
    }
  });
});
