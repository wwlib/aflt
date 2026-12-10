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
    '../lib/loop-init',
    '../lib/engine-models',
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

const CURSOR_CACHE = {
  models: [
    { id: 'auto', name: 'Auto' },
    { id: 'claude-opus-5-5-high', name: 'Opus 5.5 High' },
    { id: 'gpt-5.6-sol-medium', name: 'GPT-5.6 Sol Medium' },
  ],
};

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function seedLoop(home, name, extra = {}) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const projectCwd = path.join(home, 'proj');
  fs.mkdirSync(path.join(projectCwd, '.agentfleet'), { recursive: true });
  const definition = {
    name,
    cwd: projectCwd,
    engine: 'cursor',
    budget: { maxRuns: 5 },
    phases: [
      { id: 'm0', engine: 'cursor', prompt: 'a', eval: { command: 'true' } },
      { id: 'm1', engine: 'cursor', prompt: 'b', eval: { command: 'true' } },
      { id: 'm2', engine: 'cursor', prompt: 'c', eval: { command: 'true' } },
    ],
    ...(extra.definition || {}),
  };
  const state = {
    name,
    status: 'paused',
    active: false,
    phaseId: 'm1',
    phaseIndex: 1,
    attempt: 0,
    definitionPath: path.join(projectCwd, '.agentfleet', 'loop.json'),
    phases: { m0: { id: 'm0', status: 'passed' }, m1: { id: 'm1', status: 'pending' } },
    definition,
    history: [],
    ...(extra.state || {}),
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'definition.json'), JSON.stringify(definition, null, 2) + '\n');
  const defsDir = path.join(home, 'loops', 'definitions');
  fs.mkdirSync(defsDir, { recursive: true });
  fs.writeFileSync(path.join(defsDir, `${name}.json`), JSON.stringify(definition, null, 2) + '\n');
  fs.writeFileSync(state.definitionPath, JSON.stringify(definition, null, 2) + '\n');
  return {
    dir,
    projectCwd,
    files: {
      state: path.join(dir, 'state.json'),
      snapshot: path.join(dir, 'definition.json'),
      defs: path.join(defsDir, `${name}.json`),
      project: state.definitionPath,
    },
  };
}

function writeLiveLock(dir) {
  fs.writeFileSync(
    path.join(dir, 'runner.lock'),
    `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n{"children":[]}\n`
  );
}

describe('aflt loop model (updateLoopModel / setLoopModel)', () => {
  let home;
  let prev;

  beforeEach(() => {
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loop-model-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    clearMods();
  });

  afterEach(() => {
    clearMods();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('writes the model to state, snapshot, definitions copy and project loop.json, with history', () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl');
    const r = loop.updateLoopModel('mdl', { model: 'claude-opus-5-5-high' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.model, 'claude-opus-5-5-high');
    assert.equal(r.engine, 'cursor');
    assert.equal(r.pending, false);
    assert.deepEqual(r.changed.model, { from: null, to: 'claude-opus-5-5-high' });
    for (const f of [files.snapshot, files.defs, files.project]) {
      assert.equal(readJson(f).model, 'claude-opus-5-5-high', f);
    }
    const state = readJson(files.state);
    assert.equal(state.definition.model, 'claude-opus-5-5-high');
    const ev = state.history.find((h) => h.event === 'loop.model.updated');
    assert.ok(ev);
    assert.match(ev.summary, /model claude-opus-5-5-high from the next phase/);
  });

  it('refuses a bad phase id, a finished phase and a script phase without changing anything', () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl', {
      definition: {
        phases: [
          { id: 'm0', engine: 'cursor', prompt: 'a', eval: { command: 'true' } },
          { id: 'seed', type: 'script', eval: { command: 'true' } },
        ],
      },
    });
    const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f, 'utf8')]));
    const bad = loop.updateLoopModel('mdl', { model: 'x1', phaseId: 'nope' });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /no phase "nope"/);
    const done = loop.updateLoopModel('mdl', { model: 'x1', phaseId: 'm0' });
    assert.equal(done.ok, false);
    assert.match(done.error, /already finished/);
    const script = loop.updateLoopModel('mdl', { model: 'x1', phaseId: 'seed' });
    assert.equal(script.ok, false);
    assert.match(script.error, /runs a command, not a model/);
    const badEngine = loop.updateLoopModel('mdl', { model: 'x1', engine: 'nope' });
    assert.equal(badEngine.ok, false);
    const badModel = loop.updateLoopModel('mdl', { model: 'has space' });
    assert.equal(badModel.ok, false);
    for (const [k, f] of Object.entries(files)) assert.equal(fs.readFileSync(f, 'utf8'), before[k], k);
    assert.equal(loop.updateLoopModel('missing-loop', { model: 'x1' }).ok, false);
  });

  it('--phase changes one phase; a loop-level change reports phases that keep their own model', () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl');
    const ph = loop.updateLoopModel('mdl', { model: 'gpt-5.6-sol-medium', phaseId: 'm2' });
    assert.equal(ph.ok, true, ph.error);
    assert.equal(ph.phaseId, 'm2');
    let def = readJson(files.project);
    assert.equal(def.model, undefined);
    assert.equal(def.phases.find((p) => p.id === 'm2').model, 'gpt-5.6-sol-medium');
    assert.equal(readJson(files.state).definition.phases.find((p) => p.id === 'm2').model, 'gpt-5.6-sol-medium');

    const lvl = loop.updateLoopModel('mdl', { model: 'claude-opus-5-5-high' });
    assert.equal(lvl.ok, true, lvl.error);
    assert.deepEqual(lvl.keepOwnModel, [{ id: 'm2', model: 'gpt-5.6-sol-medium' }]);
    def = readJson(files.defs);
    assert.equal(def.model, 'claude-opus-5-5-high');
    assert.equal(def.phases.find((p) => p.id === 'm2').model, 'gpt-5.6-sol-medium');
  });

  it('--engine moves unfinished phases on the old engine; finished and other-engine phases keep theirs', () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl', {
      definition: {
        phases: [
          { id: 'm0', engine: 'cursor', prompt: 'a', eval: { command: 'true' } },
          { id: 'm1', engine: 'cursor', prompt: 'b', eval: { command: 'true' } },
          { id: 'm2', engine: 'opencode', prompt: 'c', eval: { command: 'true' } },
        ],
      },
    });
    const r = loop.updateLoopModel('mdl', { model: 'claude-opus-5.5', engine: 'copilot' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.engine, 'copilot');
    const def = readJson(files.state).definition;
    assert.equal(def.engine, 'copilot');
    assert.equal(def.model, 'claude-opus-5.5');
    assert.deepEqual(
      def.phases.map((p) => [p.id, p.engine]),
      [['m0', 'cursor'], ['m1', 'copilot'], ['m2', 'opencode']]
    );
  });

  it('setLoopModel checks with the loop engine first and saves nothing when the engine says no', async () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl');
    const before = fs.readFileSync(files.project, 'utf8');
    const calls = [];
    const checkModel = async (engine, id) => {
      calls.push([engine, id]);
      return { ok: false, message: `${id} isn't a Cursor model. Did you mean claude-opus-5-5-high?`, suggestion: 'claude-opus-5-5-high' };
    };
    const r = await loop.setLoopModel('mdl', { model: 'claude-opus-5.5' }, { checkModel });
    assert.equal(r.ok, false);
    assert.equal(r.suggestion, 'claude-opus-5-5-high');
    assert.deepEqual(calls, [['cursor', 'claude-opus-5.5']]);
    assert.equal(fs.readFileSync(files.project, 'utf8'), before);

    // --phase checks with that phase's engine; --engine wins over both.
    await loop.setLoopModel('mdl', { model: 'x', phaseId: 'm2' }, { checkModel });
    await loop.setLoopModel('mdl', { model: 'x', engine: 'copilot' }, { checkModel });
    assert.deepEqual(calls.slice(1), [['cursor', 'x'], ['copilot', 'x']]);

    const skipped = await loop.setLoopModel('mdl', { model: 'claude-opus-5.5' }, { checkModel, noCheck: true });
    assert.equal(skipped.ok, true, skipped.error);
    assert.equal(calls.length, 3);
    assert.equal(readJson(files.project).model, 'claude-opus-5.5');
  });

  it('setLoopModel saves the model when the check was slow and returns a warning', async () => {
    const loop = require('../lib/loop');
    const { files } = seedLoop(home, 'mdl');
    const checkModel = async (engine, id) => ({
      ok: true,
      checked: false,
      warning: true,
      message: `Copilot was slow to answer; continuing with ${id} unchecked.`,
    });
    const r = await loop.setLoopModel('mdl', { model: 'claude-opus-5.5', engine: 'copilot' }, { checkModel });
    assert.equal(r.ok, true, r.error);
    assert.equal(readJson(files.project).model, 'claude-opus-5.5');
    assert.equal(r.warnings.length, 1);
    assert.equal(r.warnings[0].code, 'model-unchecked');
    assert.match(r.warnings[0].message, /continuing with claude-opus-5\.5 unchecked/);

    const plain = await loop.setLoopModel('mdl', { model: 'claude-opus-5.5' }, { checkModel: async () => ({ ok: true, checked: true }) });
    assert.deepEqual(plain.warnings, []);
  });

  it('with a live runner, writes model-request.json only; the runner applies it before the next phase', () => {
    const loop = require('../lib/loop');
    const { dir, files } = seedLoop(home, 'mdl');
    writeLiveLock(dir);
    const stateBefore = fs.readFileSync(files.state, 'utf8');
    const r = loop.updateLoopModel('mdl', { model: 'claude-opus-5-5-high' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.pending, true);
    assert.equal(fs.readFileSync(files.state, 'utf8'), stateBefore);
    const reqPath = path.join(dir, loop.MODEL_REQUEST_FILENAME);
    assert.deepEqual(readJson(reqPath).requests.map((q) => q.model), ['claude-opus-5-5-high']);
    // Copies outside the runner's state are still updated.
    assert.equal(readJson(files.project).model, 'claude-opus-5-5-high');

    const state = loop.loadState('mdl');
    const applied = loop.applyModelRequestFromDisk(state, 'mdl', process.env);
    assert.equal(applied.ok, true);
    assert.equal(fs.existsSync(reqPath), false);
    assert.equal(loop.loadState('mdl').definition.model, 'claude-opus-5-5-high');
    assert.equal(readJson(files.snapshot).model, 'claude-opus-5-5-high');
    assert.ok(loop.loadState('mdl').history.some((h) => h.event === 'loop.model.updated'));
    assert.equal(loop.applyModelRequestFromDisk(loop.loadState('mdl'), 'mdl', process.env), null);
  });

  it('a request for a phase that finished meanwhile is skipped and recorded', () => {
    const loop = require('../lib/loop');
    const { dir } = seedLoop(home, 'mdl');
    fs.writeFileSync(path.join(dir, loop.MODEL_REQUEST_FILENAME), JSON.stringify({ model: 'x', phaseId: 'gone' }));
    const state = loop.loadState('mdl');
    const r = loop.applyModelRequestFromDisk(state, 'mdl', process.env);
    assert.equal(r.ok, false);
    const h = loop.loadState('mdl').history.find((e) => e.event === 'loop.model.skipped');
    assert.ok(h);
    assert.match(h.summary, /not applied/);
  });

  it('modelFallbackWarning is a coded warning, never a silent swap', () => {
    const loop = require('../lib/loop');
    const w = loop.modelFallbackWarning('mdl', 'm0', { from: 'claude-opus-5.5', to: 'auto' });
    assert.equal(w.code, 'model-fallback');
    assert.equal(w.message, "m0 used Auto; claude-opus-5.5 isn't available");
    assert.match(w.hint, /aflt loop model mdl <id>/);
  });

  it('protected-path check ignores model and engine edits in loop.json', () => {
    const { stripAfltManagedLoopFields, AFLT_MANAGED_LOOP_JSON_FIELDS } = require('../lib/protected-paths');
    assert.ok(AFLT_MANAGED_LOOP_JSON_FIELDS.includes('model'));
    const base = { name: 'x', phases: [{ id: 'm0', prompt: 'a' }] };
    const edited = {
      name: 'x',
      model: 'claude-opus-5-5-high',
      engine: 'cursor',
      budget: { maxRuns: 3 },
      phases: [{ id: 'm0', prompt: 'a', model: 'gpt-5.6-sol-medium', engine: 'cursor' }],
    };
    assert.deepEqual(stripAfltManagedLoopFields(edited), stripAfltManagedLoopFields(base));
    const promptEdit = { ...base, phases: [{ id: 'm0', prompt: 'changed' }] };
    assert.notDeepEqual(stripAfltManagedLoopFields(promptEdit), stripAfltManagedLoopFields(base));
  });
});

describe('loop runner and model changes', () => {
  let home;
  let cwd;
  let prev;

  beforeEach(() => {
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN,
      AGENTFLEET_COPILOT_BIN: process.env.AGENTFLEET_COPILOT_BIN,
    };
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loop-model-run-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loop-model-cwd-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    // Presence-only stubs: runLoop refuses a live engine CLI that is not installed,
    // even when ensureSession/runPrompt are injected. Do not require cursor-agent or copilot.
    process.env.AGENTFLEET_CURSOR_BIN = path.join(home, 'stub-cursor-agent');
    process.env.AGENTFLEET_COPILOT_BIN = path.join(home, 'stub-copilot');
    spawnSync('git', ['init'], { cwd, encoding: 'utf8' });
    clearMods();
  });

  afterEach(() => {
    clearMods();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function definition(name) {
    return {
      name,
      cwd,
      project: 'mdl',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 10, maxHours: 1 },
      phases: ['m0', 'm1', 'm2'].map((id) => ({
        id,
        session: `${name}-${id}`,
        prompt: `do ${id}`,
        maxFixAttempts: 0,
        eval: { command: ['node', '-e', 'process.exit(0)'] },
      })),
    };
  }

  function stubs(onRun) {
    return {
      allowExisting: true,
      quiet: true,
      ensureSession: async (phase) => ({
        id: `sess-${phase.id}`,
        title: phase.session || phase.id,
        engine: phase.engine,
        cwd,
        status: 'active',
      }),
      runPrompt: async (session, prompt, phase, runOpts) => {
        const extra = (await onRun(phase, runOpts)) || {};
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: `run-${phase.id}`, ...extra };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
    };
  }

  it('rereads the model between phases: a change during m0 applies from m1', async () => {
    const loop = require('../lib/loop');
    const v = loop.validateDefinition(definition('mdl-run'));
    assert.equal(v.ok, true, (v.errors || []).join('; '));
    const seen = [];
    const result = await loop.runLoop(
      v.definition,
      stubs(async (phase, runOpts) => {
        seen.push([phase.id, loop.resolvePhaseModel(phase, runOpts.definition, process.env) || null]);
        if (phase.id === 'm0') {
          const r = loop.updateLoopModel('mdl-run', { model: 'claude-opus-5-5-high' });
          assert.equal(r.ok, true, r.error);
          assert.equal(r.pending, true, 'the running loop holds the runner lock');
          // A second change while the phase runs is queued, not lost.
          const p = loop.updateLoopModel('mdl-run', { model: 'gpt-5.6-sol-medium', phaseId: 'm2' });
          assert.equal(p.ok, true, p.error);
          assert.equal(p.pending, true);
        }
      })
    );
    assert.equal(result.ok, true, result.error || result.status);
    assert.equal(seen[0][0], 'm0');
    assert.notEqual(seen[0][1], 'claude-opus-5-5-high');
    assert.deepEqual(seen.slice(1), [
      ['m1', 'claude-opus-5-5-high'],
      ['m2', 'gpt-5.6-sol-medium'],
    ]);
    const state = loop.loadState('mdl-run');
    assert.equal(state.definition.model, 'claude-opus-5-5-high');
    assert.equal(state.history.filter((h) => h.event === 'loop.model.updated').length, 2);
    assert.equal(fs.existsSync(path.join(home, 'loops', 'mdl-run', loop.MODEL_REQUEST_FILENAME)), false);
  });

  it('a run-time fallback to Auto becomes a coded warning in state and status', async () => {
    const loop = require('../lib/loop');
    const v = loop.validateDefinition({ ...definition('mdl-fb'), model: 'claude-opus-5.5', engine: 'copilot' });
    assert.equal(v.ok, true, (v.errors || []).join('; '));
    const result = await loop.runLoop(
      v.definition,
      stubs(async (phase) => (phase.id === 'm0' ? { modelFallback: { from: 'claude-opus-5.5', to: 'auto' } } : null))
    );
    assert.equal(result.ok, true, result.error || result.status);
    const state = loop.loadState('mdl-fb');
    assert.equal(state.warnings.length, 1);
    assert.equal(state.warnings[0].code, 'model-fallback');
    assert.equal(state.warnings[0].message, "m0 used Auto; claude-opus-5.5 isn't available");
    const h = state.history.find((e) => e.event === 'loop.model.fallback');
    assert.ok(h);
    assert.equal(h.phaseId, 'm0');
    const report = loop.statusReport('mdl-fb');
    assert.equal(report.warnings[0].code, 'model-fallback');
  });
});

describe('aflt loop init checks the model first', () => {
  it('a model the engine rejects stops before drafting', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loop-init-model-'));
    fs.writeFileSync(path.join(dir, 'SPEC.md'), '# Spec\n');
    try {
      const { initLoop } = require('../lib/loop-init');
      let ran = false;
      const r = await initLoop({
        cwd: dir,
        engine: 'cursor',
        model: 'claude-opus-5.5',
        quiet: true,
        dashboard: false,
        checkModel: async (engine, id) => ({ ok: false, message: `${id} isn't a Cursor model. Did you mean claude-opus-5-5-high?`, suggestion: 'claude-opus-5-5-high' }),
        runAgent: async () => {
          ran = true;
          return { ok: true };
        },
      });
      assert.equal(r.ok, false);
      assert.match(r.error, /^model claude-opus-5\.5: claude-opus-5\.5 isn't a Cursor model/);
      assert.equal(r.suggestion, 'claude-opus-5-5-high');
      assert.equal(ran, false);
      assert.equal(fs.existsSync(path.join(dir, '.agentfleet', 'loop.json')), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('aflt loop model / aflt models (CLI)', () => {
  let home;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loop-model-cli-'));
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'cache', 'models-cursor.json'),
      JSON.stringify({ fetchedAt: Date.now(), ...CURSOR_CACHE }) + '\n'
    );
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  function af(args) {
    const env = { ...process.env, HOME: home, AGENTFLEET_HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env, cwd: home, timeout: 60000 });
  }

  it('refuses an id cursor-agent did not list, with "Did you mean"', () => {
    const { files } = seedLoop(home, 'cli-mdl');
    const before = fs.readFileSync(files.project, 'utf8');
    const r = af(['loop', 'model', 'cli-mdl', 'claude-opus-5.5']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /claude-opus-5\.5 isn't a Cursor model/);
    assert.match(r.stderr, /Did you mean claude-opus-5-5-high/);
    assert.equal(fs.readFileSync(files.project, 'utf8'), before);

    const j = af(['loop', 'model', 'cli-mdl', 'claude-opus-5.5', '--json']);
    assert.equal(j.status, 1);
    const body = JSON.parse(j.stdout);
    assert.equal(body.ok, false);
    assert.equal(body.suggestion, 'claude-opus-5-5-high');
  });

  it('saves a listed id and prints the plain message; --json and the show mode report it', () => {
    const { files } = seedLoop(home, 'cli-mdl');
    const r = af(['loop', 'model', 'cli-mdl', 'claude-opus-5-5-high']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'Loop "cli-mdl" will use claude-opus-5-5-high from the next phase.');
    assert.equal(readJson(files.project).model, 'claude-opus-5-5-high');

    const ph = af(['loop', 'model', 'cli-mdl', 'gpt-5.6-sol-medium', '--phase', 'm2', '--json']);
    assert.equal(ph.status, 0, ph.stderr);
    const body = JSON.parse(ph.stdout);
    assert.equal(body.ok, true);
    assert.equal(body.phaseId, 'm2');
    assert.equal(body.checked, true);

    const show = af(['loop', 'model', 'cli-mdl', '--json']);
    assert.equal(show.status, 0, show.stderr);
    const shown = JSON.parse(show.stdout);
    assert.equal(shown.ok, true);
    assert.deepEqual(shown.phases, [{ id: 'm2', engine: 'cursor', model: 'gpt-5.6-sol-medium' }]);

    const nc = af(['loop', 'model', 'cli-mdl', 'my-private-model', '--no-check']);
    assert.equal(nc.status, 0, nc.stderr);
    assert.match(nc.stdout, /will use my-private-model from the next phase/);
    assert.match(nc.stdout, /Not checked with cursor/);
  });

  function afSlowCheck(args) {
    const stub = path.join(home, 'slow-check.cjs');
    fs.writeFileSync(
      stub,
      `const em = require(${JSON.stringify(path.join(__dirname, '..', 'lib', 'engine-models'))});\n` +
        "em.checkModel = async (engine, id) => ({ ok: true, checked: false, warning: true, message: `Copilot was slow to answer; continuing with ${id} unchecked.` });\n"
    );
    const env = { ...process.env, HOME: home, AGENTFLEET_HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
    return spawnSync(process.execPath, ['-r', stub, afJs, ...args], { encoding: 'utf8', env, cwd: home, timeout: 60000 });
  }

  it('a slow check: aflt loop model saves and prints a WARNING; --json carries it', () => {
    const { files } = seedLoop(home, 'cli-mdl');
    const r = afSlowCheck(['loop', 'model', 'cli-mdl', 'claude-opus-5.5', '--engine', 'copilot']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^WARNING: Copilot was slow to answer; continuing with claude-opus-5\.5 unchecked\.$/m);
    assert.match(r.stdout, /will use claude-opus-5\.5 from the next phase/);
    assert.equal(readJson(files.project).model, 'claude-opus-5.5');

    const j = afSlowCheck(['loop', 'model', 'cli-mdl', 'gpt-5.2', '--engine', 'copilot', '--json']);
    assert.equal(j.status, 0, j.stderr);
    const body = JSON.parse(j.stdout);
    assert.equal(body.checked, false);
    assert.equal(body.warnings[0].code, 'model-unchecked');
  });

  it('a slow check: aflt wizard --set model= prints a WARNING and still prints the steps', () => {
    const r = afSlowCheck(['wizard', 'retro-rpg-example', '--set', 'model=claude-opus-5.5', '--dry-run', '--print']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /^WARNING: Copilot was slow to answer; continuing with claude-opus-5\.5 unchecked\.$/m);
    assert.match(r.stdout, /^# /m);
  });

  it('a slow check: aflt loop init prints the WARNING even when it then stops', () => {
    const proj = path.join(home, 'init-proj');
    fs.mkdirSync(path.join(proj, '.agentfleet'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'SPEC.md'), '# Spec\n');
    fs.writeFileSync(path.join(proj, '.agentfleet', 'loop.json'), '{}\n');
    const r = afSlowCheck(['loop', 'init', '--engine', 'copilot', '--model', 'claude-opus-5.5', '--cwd', proj]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /^WARNING: Copilot was slow to answer; continuing with claude-opus-5\.5 unchecked\.$/m);
    assert.match(r.stderr, /loop init failed: .*already exists/);
  });

  it('aflt models --json lists the saved cursor list without starting cursor-agent', () => {
    const r = af(['models', '--engine', 'cursor', '--json']);
    assert.equal(r.status, 0, r.stderr);
    const body = JSON.parse(r.stdout);
    assert.deepEqual(
      body.models.map((m) => m.id),
      ['auto', 'claude-opus-5-5-high', 'gpt-5.6-sol-medium']
    );
    const txt = af(['models', '--engine', 'cursor']);
    assert.equal(txt.status, 0, txt.stderr);
    assert.match(txt.stdout, /claude-opus-5-5-high/);
    const help = af(['loop', 'model', '--help']);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /aflt loop model <name>/);
  });
});
