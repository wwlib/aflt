'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const pp = require('../lib/protected-paths');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const LOOP_ENV_KEYS = ['AFLT_LOOP', 'AFLT_LOOP_AGENT', 'AFLT_LOOP_PHASE', 'AFLT_LOOP_ROOT'];

function git(dir, args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8' }
  );
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function freshLoop() {
  for (const m of [
    '../lib/loop',
    '../lib/notify',
    '../lib/config',
    '../lib/memory',
    '../lib/registry',
    '../lib/util',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
  return require('../lib/loop');
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function phase(id, prompt, extra = {}) {
  return {
    id,
    engine: 'cursor',
    prompt,
    eval: { command: ['true'], exitCode: 0 },
    maxFixAttempts: 1,
    onPass: 'none',
    ...extra,
  };
}

function baseDefinition(repo, extra = {}) {
  return {
    name: 'rl',
    cwd: repo,
    engine: 'cursor',
    allow: { commit: false, merge: false, push: false },
    budget: { maxRuns: 10, maxHours: 1 },
    protected: { paths: ['.agentfleet/**', 'eval/**'] },
    phases: [phase('m0', 'first'), phase('m1', 'second')],
    ...extra,
  };
}

describe('protected paths: approved loop config (#46)', () => {
  let repo;
  let base;
  const rel = '.agentfleet/loop.json';
  const patterns = ['.agentfleet/**'];

  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-pp-')));
    git(repo, ['init', '-q', '-b', 'main']);
    writeJson(path.join(repo, rel), { name: 'x', protected: { paths: ['eval/**'] }, budget: { maxRuns: 1 } });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
    base = git(repo, ['rev-parse', 'HEAD']);
  });

  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  function approve() {
    return { path: rel, hash: pp.hashLoopConfig(fs.readFileSync(path.join(repo, rel), 'utf8')) };
  }

  it('an uncommitted approved edit is not a violation; editing it again is', () => {
    writeJson(path.join(repo, rel), { name: 'x', protected: { paths: ['eval/*.mjs'] }, budget: { maxRuns: 1 } });
    assert.deepEqual(pp.findViolations(repo, base, patterns), [rel]);
    const approvedConfig = approve();
    assert.deepEqual(pp.findViolationsDetailed(repo, base, patterns, { approvedConfig }), []);

    writeJson(path.join(repo, rel), { name: 'x', protected: { paths: ['nothing/**'] }, budget: { maxRuns: 1 } });
    assert.deepEqual(pp.findViolationsDetailed(repo, base, patterns, { approvedConfig }), [
      { path: rel, pattern: '.agentfleet/**' },
    ]);
  });

  it('a committed approved edit is also fine; other protected files stay violations', () => {
    writeJson(path.join(repo, rel), { name: 'x', protected: { paths: ['eval/*.mjs'] }, budget: { maxRuns: 1 } });
    const approvedConfig = approve();
    git(repo, ['commit', '-q', '-am', 'operator edit']);
    fs.writeFileSync(path.join(repo, '.agentfleet', 'other.json'), '{}\n');
    assert.deepEqual(pp.findViolations(repo, base, patterns, { approvedConfig }), ['.agentfleet/other.json']);
  });

  it('aflt-managed budget/model/engine changes after approval keep it approved', () => {
    writeJson(path.join(repo, rel), { name: 'x', protected: { paths: ['eval/*.mjs'] }, budget: { maxRuns: 1 } });
    const approvedConfig = approve();
    writeJson(path.join(repo, rel), {
      engine: 'copilot',
      name: 'x',
      model: 'auto',
      protected: { paths: ['eval/*.mjs'] },
      budget: { maxRuns: 9 },
    });
    assert.deepEqual(pp.findViolations(repo, base, patterns, { approvedConfig }), []);
  });

  it('a hash for one path does not exempt another path with the same content', () => {
    const approvedConfig = { path: 'elsewhere.json', hash: pp.hashLoopConfig('{}') };
    fs.writeFileSync(path.join(repo, rel), '{}');
    assert.deepEqual(pp.findViolations(repo, base, patterns, { approvedConfig }), [rel]);
  });
});

describe('aflt loop reload (reloadLoopConfig)', () => {
  let home;
  let repo;
  let file;
  let prev;
  let env;
  let loop;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-home-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-cwd-')));
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    for (const k of LOOP_ENV_KEYS) prev[k] = process.env[k];
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    for (const k of LOOP_ENV_KEYS) delete process.env[k];
    env = { ...process.env };
    git(repo, ['init', '-q', '-b', 'main']);
    file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
    loop = freshLoop();
    const validated = loop.validateFile(file, { env });
    assert.equal(validated.ok, true, (validated.errors || []).join('; '));
    const state = loop.createInitialState(validated.definition, { definitionPath: file });
    state.status = 'failed';
    state.phaseId = 'm1';
    state.phaseIndex = 1;
    state.phases.m0.status = 'passed';
    state.phases.m1.status = 'failed';
    loop.saveState(state, { env });
    writeJson(loop.definitionSnapshotPath('rl', { env }), state.definition);
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const statePath = () => path.join(home, 'loops', 'rl', 'state.json');
  const requestPath = () => path.join(home, 'loops', 'rl', 'reload-request.json');
  const snapshotPath = () => path.join(home, 'loops', 'rl', 'definition.json');

  function editFile(mutate) {
    const def = readJson(file);
    mutate(def);
    writeJson(file, def);
  }

  function narrowAndExtend(def) {
    def.protected = { paths: ['.agentfleet/**', 'eval/*.mjs'] };
    def.phases[0].prompt = 'first EDITED';
    def.phases[1].prompt = 'second EDITED';
    def.phases.push(phase('m2', 'third'));
  }

  function writeLiveLock() {
    fs.writeFileSync(
      path.join(home, 'loops', 'rl', 'runner.lock'),
      `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n{"children":[]}\n`
    );
  }

  it('refuses completed loops, a name mismatch, a cwd change and an invalid file', () => {
    const before = fs.readFileSync(statePath(), 'utf8');

    const other = path.join(repo, 'other.json');
    writeJson(other, { ...baseDefinition(repo), name: 'other' });
    assert.match(loop.reloadLoopConfig('rl', { file: other, env }).error, /defines loop "other", not "rl"/);

    const elsewhere = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-else-')));
    try {
      const moved = path.join(repo, 'moved.json');
      writeJson(moved, baseDefinition(elsewhere));
      assert.match(loop.reloadLoopConfig('rl', { file: moved, env }).error, /reload cannot change cwd/);
    } finally {
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }

    editFile((d) => {
      d.phases = [{ id: 'm0' }];
    });
    assert.match(loop.reloadLoopConfig('rl', { env }).error, /^invalid loop definition: /);

    assert.equal(fs.readFileSync(statePath(), 'utf8'), before);
    assert.equal(fs.existsSync(requestPath()), false);

    const state = readJson(statePath());
    state.status = 'completed';
    fs.writeFileSync(statePath(), JSON.stringify(state));
    const done = loop.reloadLoopConfig('rl', { env });
    assert.equal(done.ok, false);
    assert.match(done.error, /completed; edit its file and run aflt loop continue rl/);
  });

  it('refuses from inside a loop agent or check process (AFLT_LOOP_AGENT / AFLT_LOOP)', () => {
    editFile(narrowAndExtend);
    const before = fs.readFileSync(statePath(), 'utf8');
    for (const key of ['AFLT_LOOP_AGENT', 'AFLT_LOOP']) {
      const r = loop.reloadLoopConfig('rl', { env: { ...env, [key]: 'rl' } });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'LOOP_AGENT');
      assert.match(r.error, /operator action/);
    }
    assert.equal(fs.readFileSync(statePath(), 'utf8'), before);
    assert.equal(fs.existsSync(requestPath()), false);
  });

  it('--dry-run reports the changes and changes nothing', () => {
    editFile(narrowAndExtend);
    const stateBefore = fs.readFileSync(statePath(), 'utf8');
    const snapBefore = fs.readFileSync(snapshotPath(), 'utf8');
    const r = loop.reloadLoopConfig('rl', { env, dryRun: true });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.dryRun, true);
    assert.equal(r.applied, false);
    assert.equal(r.changes.protectedChanged, true);
    assert.deepEqual(r.changes.protected.loop.before, ['.agentfleet/**', 'eval/**']);
    assert.deepEqual(r.changes.protected.loop.after, ['.agentfleet/**', 'eval/*.mjs']);
    assert.deepEqual(r.changes.addedPhases, ['m2']);
    assert.match(r.summary, /protected paths changed: loop \.agentfleet\/\*\*, eval\/\*\* -> \.agentfleet\/\*\*, eval\/\*\.mjs/);
    assert.equal(fs.readFileSync(statePath(), 'utf8'), stateBefore);
    assert.equal(fs.readFileSync(snapshotPath(), 'utf8'), snapBefore);
    assert.equal(fs.existsSync(requestPath()), false);
  });

  it('with no runner it applies now: passed phases untouched, snapshot updated, history recorded', () => {
    editFile(narrowAndExtend);
    const r = loop.reloadLoopConfig('rl', { env });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.applied, true);
    assert.equal(r.pending, false);
    const state = readJson(statePath());
    const byId = Object.fromEntries(state.definition.phases.map((p) => [p.id, p]));
    assert.equal(byId.m0.prompt, 'first', 'passed phase keeps its stored version');
    assert.equal(byId.m1.prompt, 'second EDITED');
    assert.equal(byId.m2.prompt, 'third');
    assert.equal(state.phases.m2.status, 'pending');
    assert.deepEqual(state.definition.protected.paths, ['.agentfleet/**', 'eval/*.mjs']);
    assert.equal(state.status, 'failed', 'reload does not restart the loop');
    assert.equal(state.approvedConfig.path, '.agentfleet/loop.json');
    assert.equal(state.approvedConfig.hash, pp.hashLoopConfig(fs.readFileSync(file, 'utf8')));
    const ev = state.history.find((h) => h.event === 'loop.config.reloaded');
    assert.ok(ev, 'loop.config.reloaded recorded');
    assert.match(ev.summary, /protected paths changed/);
    assert.deepEqual(readJson(snapshotPath()), state.definition);
    assert.equal(fs.existsSync(requestPath()), false);

    const status = loop.statusReport('rl', { env });
    assert.equal(status.reloadPending, false);
    assert.equal(status.lastReload.summary, r.summary);
  });

  it('with a live runner it only queues reload-request.json until the runner applies it', () => {
    editFile(narrowAndExtend);
    writeLiveLock();
    const before = fs.readFileSync(statePath(), 'utf8');
    const snapBefore = fs.readFileSync(snapshotPath(), 'utf8');
    const r = loop.reloadLoopConfig('rl', { env });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.pending, true);
    assert.equal(r.applied, false);
    assert.equal(fs.readFileSync(statePath(), 'utf8'), before);
    assert.equal(fs.readFileSync(snapshotPath(), 'utf8'), snapBefore);
    const req = readJson(requestPath());
    assert.equal(req.file, file);
    assert.equal(req.approvedConfig.path, '.agentfleet/loop.json');
    assert.equal(loop.statusReport('rl', { env }).reloadPending, true);

    const state = loop.loadState('rl', { env });
    const applied = loop.applyReloadRequestFromDisk(state, 'rl', env);
    assert.ok(applied, 'applied');
    assert.equal(applied.changes.protectedChanged, true);
    assert.equal(state.definition.phases.length, 3);
    assert.equal(fs.existsSync(requestPath()), false);
    assert.equal(loop.applyReloadRequestFromDisk(state, 'rl', env), null, 'nothing queued');
    assert.equal(readJson(statePath()).history.at(-1).event, 'loop.config.reloaded');
  });

  it('skips a queued reload when the file changed after it was requested', () => {
    editFile(narrowAndExtend);
    writeLiveLock();
    assert.equal(loop.reloadLoopConfig('rl', { env }).pending, true);
    editFile((d) => {
      d.protected = { paths: ['nothing/**'] };
    });
    const state = loop.loadState('rl', { env });
    const before = JSON.stringify(state.definition);
    assert.equal(loop.applyReloadRequestFromDisk(state, 'rl', env), null);
    assert.equal(JSON.stringify(state.definition), before);
    assert.equal(state.approvedConfig, undefined);
    const ev = state.history.at(-1);
    assert.equal(ev.event, 'loop.config.reload_skipped');
    assert.match(ev.summary, /the file changed after the reload was requested; run aflt loop reload again/);
    assert.equal(fs.existsSync(requestPath()), false);
  });

  it('re-merges against current phases when a phase passed after the request', () => {
    editFile(narrowAndExtend);
    writeLiveLock();
    assert.equal(loop.reloadLoopConfig('rl', { env }).pending, true);
    const state = loop.loadState('rl', { env });
    state.phases.m1.status = 'passed';
    assert.ok(loop.applyReloadRequestFromDisk(state, 'rl', env));
    const byId = Object.fromEntries(state.definition.phases.map((p) => [p.id, p]));
    assert.equal(byId.m1.prompt, 'second', 'm1 passed in the meantime and keeps its version');
    assert.equal(byId.m2.prompt, 'third');
  });

  it('refuses when kept planned phases plus new ones exceed budget.maxPhases', () => {
    const state = loop.loadState('rl', { env });
    state.definition.phases.push({ ...state.definition.phases[1], id: 'planned-1' });
    loop.saveState(state, { env });
    editFile((d) => {
      d.budget.maxPhases = 3;
      d.phases.push(phase('m2', 'third'));
    });
    assert.match(loop.reloadLoopConfig('rl', { env }).error, /maxPhases exceeded \(4\/3\)/);
  });
});

describe('aflt loop reload through the runner', () => {
  let home;
  let repo;
  let file;
  let stubBin;
  let prev;
  let env;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-run-home-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-run-cwd-')));
    stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    for (const k of LOOP_ENV_KEYS) prev[k] = process.env[k];
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    for (const k of LOOP_ENV_KEYS) delete process.env[k];
    env = { ...process.env, AGENTFLEET_CURSOR_BIN: stubBin };
    git(repo, ['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(repo, 'eval'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'eval', 'score.mjs'), 'base\n');
    file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo, { phases: [phase('build', 'x')] }));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function seams(onRun) {
    let runs = 0;
    return {
      env,
      allowExisting: true,
      ensureSession: async () => ({ id: 's1', title: 't', engine: 'cursor', cwd: repo, status: 'active' }),
      runPrompt: async () => {
        runs += 1;
        await onRun(runs);
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: `r${runs}` };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'pass', stderr: '', cwd: repo }),
      runs: () => runs,
    };
  }

  it('a protected-path failure resumes and passes after a reload that narrows the pattern', async () => {
    const loop = freshLoop();
    const first = await loop.runFromFile(file, {
      fresh: true,
      ...seams(() => fs.writeFileSync(path.join(repo, 'eval', 'score.mjs'), 'changed by agent\n')),
    });
    assert.equal(first.status, 'failed');
    assert.match(first.state.lastError, /eval\/score\.mjs \(matched eval\/\*\*\)/);

    const def = readJson(file);
    def.protected = { paths: ['.agentfleet/**', 'eval/fixtures/**'] };
    writeJson(file, def);
    const r = loop.reloadLoopConfig('rl', { env });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.applied, true);

    assert.equal(loop.retryPhase('rl', { env }).ok, true);
    const s = seams(() => {});
    const second = await loop.resumeLoop('rl', s);
    assert.equal(second.status, 'completed', second.error);
    const events = second.state.history.map((h) => h.event);
    assert.ok(events.includes('loop.config.reloaded'));
    assert.equal(events.at(-1), 'loop.completed');
  });

  it('a reload requested during an agent step applies before that step\'s guard', async () => {
    const loop = freshLoop();
    let queued = null;
    const s = seams(() => {
      const def = readJson(file);
      def.goal = 'operator fixed the config mid-phase';
      def.protected = { paths: ['.agentfleet/**', 'eval/*.mjs'] };
      writeJson(file, def);
      queued = loop.reloadLoopConfig('rl', { env });
    });
    const r = await loop.runFromFile(file, { fresh: true, ...s });
    assert.equal(queued.ok, true, queued.error);
    assert.equal(queued.pending, true, 'the running loop holds the runner lock');
    assert.equal(r.status, 'completed', r.error);
    assert.equal(s.runs(), 1, 'the agent step is not re-run after the reload');
    const events = r.state.history.map((h) => h.event);
    assert.ok(!events.includes('loop.phase.protected_violation'));
    assert.ok(events.indexOf('loop.config.reloaded') < events.indexOf('loop.phase.passed'));
    assert.equal(r.state.definition.goal, 'operator fixed the config mid-phase');
  });

  it('without a reload the same mid-phase edit is a protected-path violation', async () => {
    const loop = freshLoop();
    const r = await loop.runFromFile(file, {
      fresh: true,
      ...seams(() => {
        const def = readJson(file);
        def.goal = 'edited';
        writeJson(file, def);
      }),
    });
    assert.equal(r.status, 'failed');
    assert.match(r.state.lastError, /\.agentfleet\/loop\.json \(matched \.agentfleet\/\*\*\)/);
  });

  it('runSessionPrompt marks the engine process with AFLT_LOOP_AGENT', async () => {
    const envLog = path.join(home, 'env.json');
    const stub = path.join(home, 'copilot-stub.js');
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({ agent: process.env.AFLT_LOOP_AGENT || null }));
process.stdout.write('{}\\n');
`,
      { mode: 0o755 }
    );
    const prevBin = process.env.AGENTFLEET_COPILOT_BIN;
    process.env.AGENTFLEET_COPILOT_BIN = stub;
    try {
      const loop = freshLoop();
      const registry = require('../lib/registry');
      const session = registry.add({
        title: 'env-s',
        chatId: '22222222-2222-4222-8222-222222222222',
        cwd: repo,
        engine: 'copilot',
        status: 'active',
        role: 'worker',
      });
      await loop.runSessionPrompt(session, 'do it', { id: 'dev', type: 'run', engine: 'copilot' }, {
        definition: { name: 'rl', cwd: repo },
        env: process.env,
      });
      assert.deepEqual(readJson(envLog), { agent: 'rl' });
    } finally {
      if (prevBin === undefined) delete process.env.AGENTFLEET_COPILOT_BIN;
      else process.env.AGENTFLEET_COPILOT_BIN = prevBin;
    }
  });
});

describe('aflt loop reload (CLI)', () => {
  let home;
  let repo;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-cli-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-reload-cli-cwd-')));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  function af(args) {
    const env = { ...process.env, HOME: home, AGENTFLEET_HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
    for (const k of LOOP_ENV_KEYS) delete env[k];
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env, cwd: home, timeout: 60000 });
  }

  it('--help exits 0 with usage', () => {
    const r = af(['loop', 'reload', '--help']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /usage: aflt loop reload <name> \[<file>\] \[--dry-run\] \[--json\]/);
  });

  it('--json reports a simple reload', () => {
    const file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo));
    const validated = require('../lib/loop').validateFile(file);
    assert.equal(validated.ok, true, (validated.errors || []).join('; '));
    const def = validated.definition;
    const dir = path.join(home, 'loops', 'rl');
    const state = {
      name: 'rl',
      status: 'paused',
      phaseId: 'm0',
      phaseIndex: 0,
      attempt: 0,
      definitionPath: file,
      definition: def,
      phases: { m0: { id: 'm0', status: 'pending' }, m1: { id: 'm1', status: 'pending' } },
      history: [],
    };
    writeJson(path.join(dir, 'state.json'), state);
    writeJson(file, { ...baseDefinition(repo), goal: 'new goal' });

    const r = af(['loop', 'reload', 'rl', '--json']);
    assert.equal(r.status, 0, r.stderr);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.name, 'rl');
    assert.equal(body.applied, true);
    assert.equal(body.pending, false);
    assert.equal(body.dryRun, false);
    assert.deepEqual(body.changes.topLevel, ['goal']);
    assert.equal(body.summary, 'changed: goal');
    assert.equal(body.approvedConfig.path, '.agentfleet/loop.json');
    assert.match(body.nextStep, /aflt loop resume rl --detach$/);
    assert.equal(readJson(path.join(dir, 'state.json')).definition.goal, 'new goal');

    const text = af(['loop', 'status', 'rl']);
    assert.match(text.stdout, /last reload: .* \(changed: goal\)/);
  });
});
