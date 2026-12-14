'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { getRecipe, listRecipes } = require('../lib/interactive/wizard/loader');
const vars = require('../lib/interactive/wizard/vars');
const ex = require('../lib/interactive/wizard/executor');
const flow = require('../lib/interactive/wizard/start-flow');
const { readState, progressFilePath } = require('../lib/interactive/wizard/state');
const { applyConfigPatch, writeConfigAtomic } = require('../lib/interactive/wizard/config-edit');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-wiz-exec-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home, AGENTFLEET_TEST: '1' };
}

function draft(overrides = {}) {
  return {
    name: 'quick-cli',
    cwd: '.',
    engine: 'cursor',
    model: 'auto',
    plannedPhaseGate: 'none',
    allow: { commit: true, merge: false, push: false },
    protected: { paths: ['.agentfleet/**', 'eval/fixtures/**', 'scripts/eval/**'] },
    phases: [
      { id: 'm0', eval: { command: 'npm test' } },
      { id: 'm1', eval: { command: 'npm test' } },
      { id: 'eval', eval: { command: 'node scripts/eval/eval.js --json' } },
      { id: 'plan-next', type: 'plan-next' },
    ],
    ...overrides,
  };
}

/** A fake shell that acts out `aflt init`, git, `aflt loop init` and `aflt loop start`. */
function fakeShell(env, values, opts = {}) {
  const calls = [];
  const state = { dirty: false, failLoopInit: opts.failLoopInit || 0, draft: opts.draft || draft() };
  const runner = {
    async runCommand(shell, o = {}) {
      calls.push({ shell, cwd: o.cwd, env: o.env, envExact: o.envExact });
      if (/\binit \S+ --space/.test(shell) && !/loop init/.test(shell)) {
        fs.mkdirSync(values.projectDir, { recursive: true });
        fs.writeFileSync(path.join(values.projectDir, '.agentfleet.json'), JSON.stringify({ space: values.project }));
        fs.writeFileSync(path.join(values.projectDir, 'SPEC.md'), '# quick\nA CLI with tests that counts line and word totals.\n');
        fs.mkdirSync(path.dirname(values.spaceConfig), { recursive: true });
        fs.writeFileSync(values.spaceConfig, '{}\n');
        state.dirty = true;
      } else if (/git status --porcelain/.test(shell)) {
        return { exitCode: 0, stdout: state.dirty ? ' M SPEC.md\n' : '', stderr: '' };
      } else if (/git commit/.test(shell)) {
        state.dirty = false;
      } else if (/loop init/.test(shell)) {
        if (state.failLoopInit > 0) {
          state.failLoopInit -= 1;
          return { exitCode: 1, stdout: '', stderr: 'WARNING: noise\nloop init failed: the engine stopped\n' };
        }
        const dir = path.join(values.projectDir, '.agentfleet');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'loop.json'), JSON.stringify(state.draft, null, 2));
        state.dirty = true;
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  };
  return { runner, calls, state };
}

function quickValues(env, sets = {}) {
  const recipe = getRecipe('quick-example', { env }).recipe;
  const v = vars.validateAllVariables(recipe, { ...vars.defaultsFromRecipe(recipe), ...sets }, env);
  assert.equal(v.ok, true, (v.errors || []).join('; '));
  return { recipe, values: v.values };
}

/** Answers the start flow would otherwise ask for: keeps the recipe's default folder and name. */
// A git identity is set here; the real check reads the machine's git (see test/prechecks.test.js).
const GIT_OK = () => ({ ok: true, missing: [], name: 'T', email: 't@t.t' });
const QUICK_SETS = { engine: 'cursor', projectsDir: '~/aflt-projects', project: 'quick-cli' };

function recordingUi() {
  const events = [];
  return {
    events,
    ui: {
      stepStart: (p) => {
        events.push(['start', p.running]);
        return { done: (t) => events.push(['done', t]), failed: (t) => events.push(['failed', t]) };
      },
      doneEarlier: (t) => events.push(['earlier', t]),
      note: (level, t) => events.push(['note', level, t]),
      showLog: (t) => events.push(['log', t]),
    },
  };
}

const runOf = (calls, re) => calls.filter((c) => re.test(c.shell));

describe('wizard executor: headless run of a recipe', () => {
  it('runs every step with no per-step keys and starts the loop with aflt loop start', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env, { model: 'gpt-5' });
    const sh = fakeShell(env, values);
    const rec = recordingUi();
    const asked = [];
    const r = await ex.executeRecipe({ recipe, values, env, baseEnv: { PATH: '/bin' }, runner: sh.runner, afJs: '/X/af.js', ui: rec.ui, decide: async (q) => asked.push(q) && 'stop' });
    assert.equal(r.ok, true);
    assert.equal(asked.length, 0, 'no questions while running');
    assert.equal(r.loopName, 'quick-cli');
    assert.equal(r.space, 'quick-cli');
    // Dry-run previews and the dashboard step are left out; the run choice is `aflt loop start`.
    assert.equal(sh.calls.some((c) => /--dry-run/.test(c.shell)), false);
    assert.equal(sh.calls.some((c) => /dashboard/.test(c.shell)), false);
    assert.equal(runOf(sh.calls, /loop start/).length, 1);
    assert.equal(runOf(sh.calls, /loop run\b/).length, 0);
    assert.match(runOf(sh.calls, /loop init/)[0].shell, /--model gpt-5/);
    // Every aflt child names the project's space with --space; children get
    // the env from before --space (nothing about the space in it).
    const child = sh.calls[0];
    assert.equal(child.envExact, true);
    assert.equal(child.env.PATH, '/bin');
    const afltCalls = sh.calls.filter((c) => c.shell.startsWith('node "/X/af.js"'));
    assert.ok(afltCalls.length >= 3, sh.calls.map((c) => c.shell).join('\n'));
    for (const c of afltCalls) assert.match(c.shell, /\s--space quick-cli(\s|$)/, c.shell);
    assert.equal(sh.calls.filter((c) => /--space/.test(c.shell)).every((c) => c.shell.startsWith('node ')), true);
    // The loop definition gets the one model from the summary.
    const loopJson = JSON.parse(fs.readFileSync(path.join(values.projectDir, '.agentfleet', 'loop.json'), 'utf8'));
    assert.equal(loopJson.model, 'gpt-5');
    assert.equal(loopJson.plannedPhaseGate, 'none');
    assert.deepEqual(loopJson.budget, { maxTokens: 'unlimited', maxPhases: 'unlimited', maxHours: 'unlimited', maxRuns: 'unlimited' });
    // Progress lines in plain words.
    const done = rec.events.filter((e) => e[0] === 'done').map((e) => e[1]);
    assert.ok(done.includes('Created project folder'));
    assert.ok(done.some((t) => /^Checked the plan: 2 build steps, tests, planning step$/.test(t)), done.join(' | '));
    assert.ok(done.includes('Loop is running in the background'));
    // Saved progress keeps step results only.
    const saved = readState(progressFilePath('quick-example', values.projectDir, env));
    assert.equal(saved.finished, true);
    assert.equal(saved.values, undefined);
    assert.ok(Object.values(saved.steps).every((s) => s.status === 'done' && s.inputs));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a rerun after a failure continues from the failed step and repeats nothing', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env);
    const sh = fakeShell(env, values, { failLoopInit: 1 });
    const rec = recordingUi();
    const questions = [];
    const first = await ex.executeRecipe({ recipe, values, env, runner: sh.runner, afJs: '/X/af.js', ui: rec.ui, decide: async (q) => (questions.push(q), 'stop') });
    assert.equal(first.stopped, true);
    assert.equal(first.stepId, 'loop-init');
    assert.equal(questions.length, 1);
    assert.equal(questions[0].title, 'Writing the plan from the brief found a problem');
    assert.deepEqual(questions[0].lines, ['It stopped with an error: loop init failed: the engine stopped']);
    assert.match(questions[0].options('')[0].label, /^Try again \(AI/);
    assert.equal(runOf(sh.calls, /\binit quick-cli/).length, 1);

    // The flow sees the unfinished setup and says where it picks up.
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { ...QUICK_SETS, model: 'auto' }, env });
    st = flow.withFacts(flow.takeEffects(st).state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: GIT_OK }));
    assert.equal(st.screen, 'summary');
    assert.ok(flow.summaryLines(st).some((l) => /Picks up from: Writing the plan from the brief/.test(l)), flow.summaryLines(st).join('\n'));

    const before = sh.calls.length;
    const second = await ex.executeRecipe({ recipe, values, env, runner: sh.runner, afJs: '/X/af.js', ui: rec.ui, decide: async () => 'stop' });
    assert.equal(second.ok, true);
    const rerun = sh.calls.slice(before);
    assert.equal(runOf(rerun, /\binit quick-cli/).length, 0, 'project not created twice');
    assert.equal(runOf(rerun, /Seed project docs/).length, 0, 'seed commit not repeated');
    assert.equal(runOf(rerun, /loop init/).length, 1);
    assert.ok(rec.events.some((e) => e[0] === 'earlier' && e[1] === 'Created project folder'));

    // Everything done: a third run does nothing at all.
    const n = sh.calls.length;
    const third = await ex.executeRecipe({ recipe, values, env, runner: sh.runner, afJs: '/X/af.js', ui: rec.ui, decide: async () => 'stop' });
    assert.equal(third.ok, true);
    assert.equal(sh.calls.length, n);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a changed answer reruns the steps it affects with the new value, never the saved one', async () => {
    const env = tmpEnv();
    const a = quickValues(env, { model: 'gpt-5' });
    const sh = fakeShell(env, a.values, { failLoopInit: 1 });
    await ex.executeRecipe({ recipe: a.recipe, values: a.values, env, runner: sh.runner, afJs: '/X/af.js', ui: recordingUi().ui, decide: async () => 'stop' });

    const b = quickValues(env, { model: 'sonnet-4' });
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { ...QUICK_SETS, model: 'sonnet-4' }, env });
    st = flow.withFacts(flow.takeEffects(st).state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: GIT_OK }));
    assert.ok(flow.summaryLines(st).some((l) => /Runs again with your new settings: Saved your AI settings/.test(l)), flow.summaryLines(st).join('\n'));

    const before = sh.calls.length;
    const r = await ex.executeRecipe({ recipe: b.recipe, values: b.values, env, runner: sh.runner, afJs: '/X/af.js', ui: recordingUi().ui, decide: async () => 'stop' });
    assert.equal(r.ok, true);
    const rerun = sh.calls.slice(before);
    assert.equal(runOf(rerun, /\binit quick-cli/).length, 0);
    const init = runOf(rerun, /loop init/);
    assert.equal(init.length, 1);
    assert.match(init[0].shell, /--model sonnet-4/);
    assert.doesNotMatch(init[0].shell, /gpt-5/);
    const cfg = JSON.parse(fs.readFileSync(b.values.spaceConfig, 'utf8'));
    assert.equal(cfg.defaultModel, 'sonnet-4');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('plan check failures use the retry / skip / stop prompt; safety failures cannot be skipped', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env);
    const three = draft({ phases: [...draft().phases.slice(0, 2), { id: 'm2', eval: { command: 'npm test' } }, ...draft().phases.slice(2)] });
    const sh = fakeShell(env, values, { draft: three });
    const qs = [];
    const r = await ex.executeRecipe({
      recipe,
      values,
      env,
      runner: sh.runner,
      afJs: '/X/af.js',
      ui: recordingUi().ui,
      decide: async (q) => (qs.push(q), 'skip'),
    });
    assert.equal(r.ok, true);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].title, 'Checking the plan found a problem');
    assert.ok(qs[0].lines.some((l) => /The brief asks for 2 build steps; the plan has 3\./.test(l)), qs[0].lines.join(' | '));
    const values0 = qs[0].options('').map((o) => o.value);
    assert.equal(values0[0], 'redo-plan');
    assert.ok(values0.includes('skip'));
    assert.ok(values0.includes('stop'));
    assert.equal(runOf(sh.calls, /loop start/).length, 1);

    const env2 = tmpEnv();
    const q2 = quickValues(env2);
    const pushy = fakeShell(env2, q2.values, { draft: draft({ allow: { commit: true, merge: false, push: true } }) });
    const qs2 = [];
    const r2 = await ex.executeRecipe({ recipe: q2.recipe, values: q2.values, env: env2, runner: pushy.runner, afJs: '/X/af.js', ui: recordingUi().ui, decide: async (q) => (qs2.push(q), 'stop') });
    assert.equal(r2.stopped, true);
    assert.equal(qs2[0].options('').some((o) => o.value === 'skip'), false);
    assert.equal(runOf(pushy.calls, /loop start/).length, 0);
    fs.rmSync(env.HOME, { recursive: true, force: true });
    fs.rmSync(env2.HOME, { recursive: true, force: true });
  });

  it('"Write the plan again" reruns loop init with --force and the steps after it', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env);
    const bad = draft({ phases: draft().phases.slice(1) });
    const sh = fakeShell(env, values, { draft: bad });
    const answers = ['redo-plan'];
    const r = await ex.executeRecipe({
      recipe,
      values,
      env,
      runner: sh.runner,
      afJs: '/X/af.js',
      ui: recordingUi().ui,
      decide: async () => {
        sh.state.draft = draft();
        return answers.shift() || 'stop';
      },
    });
    assert.equal(r.ok, true);
    const inits = runOf(sh.calls, /loop init/);
    assert.equal(inits.length, 2);
    assert.match(inits[1].shell, /--force/);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('git push in a step is refused', async () => {
    const env = tmpEnv();
    const recipe = {
      name: 'pushy',
      _meta: { dir: os.tmpdir(), id: 'pushy' },
      variables: [{ name: 'projectDir', type: 'path', default: path.join(env.HOME, 'p') }],
      steps: [{ id: 'push', title: 'Push', kind: 'command', commands: ['git push origin main'], cwd: env.HOME }],
    };
    const sh = fakeShell(env, { projectDir: path.join(env.HOME, 'p') });
    const qs = [];
    const r = await ex.executeRecipe({ recipe, values: { projectDir: path.join(env.HOME, 'p') }, env, runner: sh.runner, ui: recordingUi().ui, decide: async (q) => (qs.push(q), 'stop') });
    assert.equal(r.stopped, true);
    assert.match(qs[0].lines[0], /does not allow pushing/);
    assert.equal(sh.calls.length, 0);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard executor: facts for the summary', () => {
  it('an existing finished project offers to watch it or start a new one', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env);
    const sh = fakeShell(env, values);
    await ex.executeRecipe({ recipe, values, env, runner: sh.runner, afJs: '/X/af.js', ui: recordingUi().ui });
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { ...QUICK_SETS, model: 'auto' }, env });
    const facts = ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: GIT_OK });
    assert.equal(facts.projectDirExists, true);
    assert.equal(facts.existingLoop.name, 'quick-cli');
    assert.equal(facts.nextFreeName, 'quick-cli-2');
    st = flow.withFacts(flow.takeEffects(st).state, facts);
    assert.equal(st.screen, 'exists');
    const q = flow.currentQuestion(st);
    assert.deepEqual(q.options('').map((o) => o.value), ['watch', 'new', 'change', 'cancel']);
    const watched = flow.answer(st, 'watch');
    assert.deepEqual(flow.takeEffects(watched).effects, [{ type: 'handoff', space: 'quick-cli', loop: 'quick-cli' }]);
    const fresh = flow.answer(st, 'new');
    assert.equal(fresh.answers.project, 'quick-cli-2');
    assert.equal(fresh.screen, 'summary');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('an engine that is not installed is said plainly before anything runs', () => {
    const env = tmpEnv();
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { ...QUICK_SETS, model: 'auto' }, env });
    const facts = ex.gatherFacts(st, { env, engineInstalled: (e) => e !== 'cursor', gitIdentity: GIT_OK });
    st = flow.withFacts(flow.takeEffects(st).state, facts);
    assert.equal(st.screen, 'engine-missing');
    const q = flow.currentQuestion(st);
    assert.match(q.message, /Cursor isn't installed here/);
    assert.ok(q.options('').some((o) => o.value === 'use:copilot'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard executor: suggested project name', () => {
  // Names are looked up in the recipe's projects folder, wherever aflt was started (#119).
  const parentOf = (env) => path.join(env.HOME, 'aflt-projects');
  const startAt = (env) => {
    fs.mkdirSync(parentOf(env), { recursive: true });
    fs.mkdirSync(path.join(env.HOME, 'work'), { recursive: true });
    return flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: path.join(env.HOME, 'work') });
  };

  it('the first free name: base, base-2, base-3; a folder, a named space or a loop in it each make a name taken', () => {
    const env = tmpEnv();
    assert.equal(startAt(env).answers.project, 'quick-cli');
    fs.mkdirSync(path.join(parentOf(env), 'quick-cli'));
    assert.equal(startAt(env).answers.project, 'quick-cli-2');
    // A named space called quick-cli-2 (no folder) also counts.
    fs.mkdirSync(path.join(env.HOME, '.agentfleet', 'spaces', 'quick-cli-2'), { recursive: true });
    assert.equal(startAt(env).answers.project, 'quick-cli-3');
    // A loop called quick-cli-3 in a space counts too.
    fs.mkdirSync(path.join(env.HOME, '.agentfleet', 'spaces', 'quick-cli-3', 'loops', 'quick-cli-3'), { recursive: true });
    assert.equal(startAt(env).answers.project, 'quick-cli-4');
    assert.equal(ex.nextFreeName(path.join(parentOf(env), 'quick-cli'), env), 'quick-cli-4');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a setup that stopped part way keeps its name so the wizard picks it up', async () => {
    const env = tmpEnv();
    const { recipe, values } = quickValues(env);
    const sh = fakeShell(env, values, { failLoopInit: 1 });
    await ex.executeRecipe({ recipe, values, env, runner: sh.runner, afJs: '/X/af.js', ui: recordingUi().ui, decide: async () => 'stop' });
    const st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: path.join(env.HOME, 'aflt-projects') });
    assert.equal(st.answers.project, 'quick-cli');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a name used by a named space, without a folder, goes to the "already exists" question', () => {
    const env = tmpEnv();
    fs.mkdirSync(path.join(env.HOME, '.agentfleet', 'spaces', 'taken-name'), { recursive: true });
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { ...QUICK_SETS, project: 'taken-name', model: 'auto' }, env });
    const facts = ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: GIT_OK });
    assert.equal(facts.projectDirExists, false);
    assert.equal(facts.nameTaken, 'space');
    assert.equal(facts.nextFreeName, 'taken-name-2');
    st = flow.withFacts(flow.takeEffects(st).state, facts);
    assert.equal(st.screen, 'exists');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('config createIfMissing', () => {
  it('creates file with patch keys only', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-create-'));
    const f = path.join(d, 'nested', 'config.json');
    const { after, created } = applyConfigPatch(f, { defaultEngine: 'copilot', allowAll: true }, { createIfMissing: true });
    assert.equal(created, true);
    writeConfigAtomic(f, after);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(data.defaultEngine, 'copilot');
    assert.equal(data.allowAll, true);
    fs.rmSync(d, { recursive: true, force: true });
  });
});
