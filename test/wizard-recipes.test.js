'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { getRecipe, listRecipes } = require('../lib/interactive/wizard/loader');
const { validateRecipe } = require('../lib/interactive/wizard/schema');
const { resolveAllSteps } = require('../lib/interactive/wizard/resolve');
const vars = require('../lib/interactive/wizard/vars');
const plain = require('../lib/interactive/wizard/plain');
const flow = require('../lib/interactive/wizard/start-flow');
const ex = require('../lib/interactive/wizard/executor');

const BUILTIN = ['quick-example', 'retro-rpg-example'];
const BUILTIN_MULTI_LOOP = ['holdout-improve-example'];
const BUDGETS = ['maxTokens', 'maxPhases', 'maxHours', 'maxRuns'];

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-wiz-recipes-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home, AGENTFLEET_TEST: '1' };
}

/** Every string a recipe can put in front of the user. */
function visibleRecipeText(recipe) {
  const out = [recipe.title, recipe.hint, recipe.description];
  for (const v of recipe.variables) {
    out.push(v.label);
    for (const label of Object.values(v.choiceLabels || {})) out.push(label);
  }
  for (const s of recipe.steps) {
    out.push(s.title);
    const p = s.progress || {};
    out.push(p.running, p.done, p.hint);
  }
  return out.filter((s) => s != null);
}

describe('built-in recipes use the new fields', () => {
  for (const id of BUILTIN) {
    it(`${id}: plain progress per step, only the model is asked, model is a default only`, () => {
      const entry = getRecipe(id);
      assert.ok(entry.valid, (entry.errors || []).join('; '));
      const { recipe } = entry;
      for (const s of recipe.steps) {
        assert.ok(s.progress && s.progress.running && s.progress.done, `${s.id} has no progress labels`);
      }
      assert.deepEqual(flow.askedVariables(recipe).map((v) => v.name), ['model']);
      assert.deepEqual(recipe.variables.filter((v) => v.ask === true).map((v) => v.name), ['model']);
      const mv = recipe.variables.find((v) => v.type === 'model');
      assert.equal(mv.default, 'auto');
      assert.equal(recipe.models, undefined, 'no model allowlist');
      assert.ok(recipe.hint, 'recipe question hint');
    });

    it(`${id}: no dashboard step, no run choice, no previews; the last step starts the loop in the background`, () => {
      const { recipe } = getRecipe(id);
      assert.equal(recipe.steps.some((s) => s.kind === 'ensure-dashboard' || s.kind === 'choice'), false);
      const cmds = recipe.steps.flatMap((s) => s.commands || []);
      assert.equal(cmds.some((c) => /--dry-run|\bloop run\b|dashboard/.test(c)), false, cmds.join('\n'));
      const last = recipe.steps[recipe.steps.length - 1];
      assert.deepEqual(last.commands, ['aflt loop start .agentfleet/loop.json']);
      assert.ok(flow.hasLoopStart(recipe));
      assert.equal(recipe.steps.some((s) => s.checklist), false, 'checks run by themselves; no checklist');
    });

    it(`${id}: limits default to "unlimited" and are written as the word`, () => {
      const env = tmpEnv();
      const { recipe } = getRecipe(id, { env });
      const v = vars.validateAllVariables(recipe, vars.defaultsFromRecipe(recipe), env);
      assert.ok(v.ok, (v.errors || []).join('; '));
      const apply = resolveAllSteps(recipe, v.values, { env }).find((s) => s.kind === 'config-edit' && ex.isLoopDefinitionPath(s.path));
      for (const b of BUDGETS) assert.equal(apply.patch[`budget.${b}`], 'unlimited', b);
      fs.rmSync(env.HOME, { recursive: true, force: true });
    });

    it(`${id}: no jargon in titles, labels, choice labels or progress`, () => {
      const { recipe } = getRecipe(id);
      const hits = [];
      for (const s of visibleRecipeText(recipe)) {
        const h = plain.jargonHits(s);
        if (h.length) hits.push(`${JSON.stringify(s)} -> ${h.join(', ')}`);
      }
      assert.deepEqual(hits, []);
    });
  }
});

describe('built-in recipe list', () => {
  it('lists quick-example first (default row), then retro-rpg, then holdout-improve-example', () => {
    const ids = listRecipes({ env: tmpEnv() })
      .filter((r) => r.valid && r.recipe && r.recipe._meta && r.recipe._meta.source === 'builtin')
      .map((r) => r.id);
    assert.deepEqual(ids.slice(0, 3), ['quick-example', 'retro-rpg-example', 'holdout-improve-example']);
  });
});

describe('holdout-improve-example recipe', () => {
  const id = BUILTIN_MULTI_LOOP[0];
  it('is valid and starts two loops (builder then improve)', () => {
    const entry = getRecipe(id);
    assert.ok(entry.valid, (entry.errors || []).join('; '));
    const { recipe } = entry;
    assert.ok(recipe.steps.some((s) => /holdout-builder\.json/.test((s.commands || []).join(' '))));
    assert.ok(recipe.steps.some((s) => /holdout-improve\.json/.test((s.commands || []).join(' '))));
    assert.ok(flow.hasLoopStart(recipe));
    assert.equal(recipe.steps.some((s) => s.kind === 'ensure-dashboard'), false);
  });
});

describe('advanced settings', () => {
  it('stay off the summary screen and are still under "Change a setting…"', () => {
    const env = tmpEnv();
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'retro-rpg-example', sets: { model: 'auto', engine: 'cursor', project: 'tile-quest' }, env });
    st = flow.withFacts(flow.takeEffects(st).state, { engineInstalled: { cursor: true, copilot: true, opencode: true } });
    assert.equal(st.screen, 'summary');
    assert.equal(flow.summaryLines(st).some((l) => /Dev server port/.test(l)), false, flow.summaryLines(st).join('\n'));
    const change = flow.currentQuestion({ ...st, screen: 'change' }).options('');
    const port = change.find((o) => o.value === 'var:port');
    assert.ok(port, 'port is changeable');
    assert.equal(port.hint, '8812');
    assert.equal(change[change.length - 2].value, 'var:port', 'advanced settings are listed last');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a recipe setting that is not advanced is shown on the summary', () => {
    const recipe = JSON.parse(fs.readFileSync(getRecipe('retro-rpg-example').path, 'utf8'));
    delete recipe.variables.find((v) => v.name === 'port').advanced;
    const env = tmpEnv();
    const dir = path.join(env.HOME, '.agentfleet', 'recipes', 'retro-rpg-example');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify(recipe));
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'retro-rpg-example', sets: { model: 'auto' }, env });
    st = flow.withFacts(flow.takeEffects(st).state, {});
    assert.ok(flow.summaryLines(st).some((l) => /^Dev server port\s+8812$/.test(l)), flow.summaryLines(st).join('\n'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('recipe schema', () => {
  const base = (step) => ({ name: 'x', title: 'X', description: '', steps: [{ id: 's', title: 'S', ...step }] });

  it('a review step needs checks or an older checklist', () => {
    assert.equal(validateRecipe(base({ kind: 'review-gate', checks: [{ name: 'allowPushFalse' }] })).ok, true);
    assert.equal(validateRecipe(base({ kind: 'review-gate', checklist: ['looks fine'] })).ok, true);
    const r = validateRecipe(base({ kind: 'review-gate' }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /checks/);
  });

  it('checks the new progress, ask and advanced fields', () => {
    const cmd = { kind: 'command', commands: ['true'] };
    assert.equal(validateRecipe(base({ ...cmd, progress: 'Doing it' })).ok, true);
    assert.equal(validateRecipe(base({ ...cmd, progress: { running: 'Doing it', done: 'Did it', hint: '1 min' } })).ok, true);
    assert.match(validateRecipe(base({ ...cmd, progress: { done: 'Did it' } })).errors.join(' '), /progress\.running/);
    assert.match(validateRecipe(base({ ...cmd, progress: 3 })).errors.join(' '), /progress must be/);
    const withVar = (v) => ({ ...base(cmd), variables: [{ name: 'a', label: 'A', type: 'string', ...v }] });
    assert.equal(validateRecipe(withVar({ ask: true, advanced: false })).ok, true);
    assert.match(validateRecipe(withVar({ ask: 'yes' })).errors.join(' '), /ask must be true or false/);
    assert.match(validateRecipe(withVar({ advanced: 1 })).errors.join(' '), /advanced must be true or false/);
  });
});

// ---------------------------------------------------------------------------
// Older recipes (dashboard step, run choice, checklist, models list, no progress)

function oldRecipe(runOptions) {
  return {
    name: 'old-style',
    title: 'Old style (from before the start flow)',
    description: 'Uses the step kinds recipes had before.',
    variables: [
      { name: 'projectsDir', label: 'Projects folder', type: 'path', default: '~/old-projects' },
      { name: 'project', label: 'Project / space name', type: 'string', default: 'old-proj' },
      { name: 'engine', label: 'Default engine', type: 'engine', default: 'cursor' },
      { name: 'model', label: 'Loop model', type: 'model', default: 'auto' },
    ],
    models: { cursor: ['auto', 'claude-opus-5.5'] },
    derived: [{ name: 'projectDir', template: '{projectsDir}/{project}' }],
    steps: [
      {
        id: 'init-project',
        title: 'Create project and space',
        kind: 'aflt',
        explanation: 'Create the project and its space.',
        cwd: '{projectsDir}',
        commands: ['aflt init {project} --space {project} --yes', 'cd {projectDir} && ls -al'],
      },
      {
        id: 'review-gate',
        title: 'Review before running',
        kind: 'review-gate',
        cwd: '{projectDir}',
        files: ['{projectDir}/.agentfleet/loop.json'],
        checklist: ['loop.json looks right'],
      },
      { id: 'ensure-scheduler', title: 'Start dashboard scheduler', kind: 'ensure-dashboard', space: '{project}', cwd: '{projectDir}' },
      { id: 'run-loop', title: 'Run build phases', kind: 'choice', cwd: '{projectDir}', options: runOptions },
    ],
  };
}

const BOTH = [
  { label: 'Dashboard scheduler: aflt loop start (unattended)', command: 'aflt loop start .agentfleet/loop.json' },
  { label: 'Foreground: aflt loop run', command: 'aflt loop run .agentfleet/loop.json' },
];
const FOREGROUND_ONLY = [
  { label: 'Dry run first', command: 'aflt loop run .agentfleet/loop.json --dry-run' },
  { label: 'Foreground: aflt loop run', command: 'aflt loop run .agentfleet/loop.json' },
];

function installUserRecipe(env, recipe) {
  const dir = path.join(env.HOME, '.agentfleet', 'recipes', recipe.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify(recipe, null, 2));
}

function fakeRunner(values) {
  const calls = [];
  return {
    calls,
    runner: {
      async runCommand(shell, o = {}) {
        calls.push({ shell, cwd: o.cwd });
        if (/ init \S+ --space/.test(shell)) {
          fs.mkdirSync(path.join(values.projectDir, '.agentfleet'), { recursive: true });
          fs.writeFileSync(path.join(values.projectDir, '.agentfleet', 'loop.json'), JSON.stringify({ name: 'old-loop', phases: [] }));
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    },
  };
}

describe('older recipes still load and run', () => {
  for (const [name, options] of [['a run choice with a background option', BOTH], ['a foreground-only run choice', FOREGROUND_ONLY]]) {
    it(`maps the dashboard step and ${name} to aflt loop start`, async () => {
      const env = tmpEnv();
      installUserRecipe(env, oldRecipe(options));
      const entry = listRecipes({ env }).find((r) => r.id === 'old-style');
      assert.ok(entry && entry.valid, entry && (entry.errors || []).join('; '));
      const { recipe } = entry;
      assert.ok(flow.hasLoopStart(recipe), 'summary says it keeps running in the background');
      assert.deepEqual(flow.askedVariables(recipe).map((v) => v.name), ['model']);

      const v = vars.validateAllVariables(recipe, vars.defaultsFromRecipe(recipe), env);
      assert.ok(v.ok, (v.errors || []).join('; '));
      const plan = ex.buildStepPlan(recipe, v.values, { env, afJs: '/X/af.js' });
      const byId = Object.fromEntries(plan.map((p) => [p.id, p]));
      assert.equal(byId['ensure-scheduler'].action, 'skip');
      assert.equal(byId['run-loop'].action, 'start');
      assert.deepEqual(byId['run-loop'].commands.map((c) => c.display), ['aflt loop start .agentfleet/loop.json']);
      assert.match(byId['run-loop'].commands[0].shell, /af\.js" loop start \.agentfleet\/loop\.json$/);
      assert.deepEqual(byId['run-loop'].progress, { running: 'Starting the loop', done: 'Loop is running in the background', hint: null });

      const sh = fakeRunner(v.values);
      const done = [];
      const asked = [];
      const r = await ex.executeRecipe({
        recipe,
        values: v.values,
        env,
        runner: sh.runner,
        afJs: '/X/af.js',
        ui: { stepStart: () => ({ done: (t) => done.push(t), failed: () => {} }) },
        decide: async (q) => (asked.push(q), 'stop'),
      });
      assert.equal(r.ok, true);
      assert.equal(asked.length, 0, 'no questions');
      assert.equal(r.loopName, 'old-loop');
      assert.equal(sh.calls.filter((c) => / loop start /.test(c.shell)).length, 1);
      assert.equal(sh.calls.some((c) => / loop run |dashboard/.test(c.shell)), false, sh.calls.map((c) => c.shell).join('\n'));
      assert.ok(done.includes('Loop is running in the background'), done.join(' | '));
      for (const t of done) assert.deepEqual(plain.jargonHits(t), [], t);
      fs.rmSync(env.HOME, { recursive: true, force: true });
    });
  }

  it('a choice that does not start a loop is still asked as a question', () => {
    const step = { kind: 'choice', options: [{ label: 'A', command: 'echo a' }, { label: 'B', command: 'echo b' }] };
    assert.equal(flow.loopStartOption(step), null);
  });
});
