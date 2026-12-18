'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const flow = require('../lib/interactive/wizard/start-flow');
const plain = require('../lib/interactive/wizard/plain');
const { listRecipes } = require('../lib/interactive/wizard/loader');
const { runStartFlow, handoffArgv, toClackOptions, openLiveView } = require('../lib/interactive/wizard/start');
const { startFlowRequest } = require('../lib/interactive/wizard/cli');
const { loadClack, missingClackMessage } = require('../lib/interactive/clack-load');
const { countKeypresses } = require('../scripts/aflti-keypress-count');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-start-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home, AGENTFLEET_TEST: '1' };
}

const MODELS = [
  { id: 'auto', name: 'Auto' },
  { id: 'gpt-5', name: 'GPT-5' },
  { id: 'sonnet-4', name: 'Sonnet 4' },
  { id: 'opus-4', name: 'Opus 4' },
  { id: 'grok-4', name: 'Grok 4' },
  { id: 'gemini-3', name: 'Gemini 3' },
];
const INSTALLED = { engineInstalled: { cursor: true, copilot: true, opencode: true } };

function sim(env, opts = {}, handlers = {}) {
  return flow.createSimulator(flow.createStartFlow({ recipes: listRecipes({ env }), env, cwd: env.HOME, ...opts }), {
    models: () => ({ source: 'live', models: MODELS }),
    checkModel: () => ({ ok: true }),
    facts: () => INSTALLED,
    ...handlers,
  });
}

describe('start flow: questions', () => {
  it('recipe, then engine, then model, then project folder, then the summary; Start runs with the current answers', () => {
    const env = tmpEnv();
    let executed = null;
    const s = sim(env, {}, { execute: (values) => ((executed = values), null) });
    assert.equal(s.state.screen, 'recipe');
    assert.deepEqual(s.rows.map((r) => r.value).slice(0, 2), ['quick-example', 'retro-rpg-example']);
    assert.ok(s.rows.some((r) => r.value === 'holdout-improve-example'));
    assert.ok(s.rows.some((r) => r.disabled && /Your recipes/.test(r.label)));
    s.press('enter');
    // 1. Engine
    assert.equal(s.state.screen, 'engine');
    assert.equal(s.question.message, 'Which agent should do the work?');
    assert.deepEqual(s.rows.map((r) => r.label), ['Cursor', 'Copilot']);
    assert.equal(s.rows[s.cursor].value, 'cursor', 'Cursor is the default');
    s.press('enter');
    // 2. Model
    assert.equal(s.state.screen, 'model');
    assert.match(s.question.message, /^Which model\? {2}Cursor/);
    const labels = s.rows.map((r) => r.label);
    assert.match(labels[0], /^Auto \(default\)/);
    assert.ok(labels.includes('All 6 Cursor models…'), labels.join(' | '));
    assert.ok(!labels.some((l) => /instead/.test(l)), 'the engine is its own question now');
    s.press('enter');
    // 3. Project folder: a text question prefilled with ~/aflt-projects/<name> (#119)
    assert.equal(s.state.screen, 'setting');
    assert.equal(s.question.kind, 'text');
    assert.equal(s.question.message, 'Project folder');
    assert.equal(s.question.initialValue, path.join(env.HOME, 'aflt-projects', 'quick-cli'));
    s.press('enter');
    assert.equal(s.state.screen, 'summary');
    const ids = flow.summaryRows(s.state).map((r) => r.id);
    assert.deepEqual(ids.slice(0, 7), ['folder', 'ai', 'approvals', 'tools', 'limits', 'git', 'brief']);
    s.press('enter');
    assert.equal(executed.model, 'auto');
    assert.equal(executed.project, 'quick-cli');
    assert.equal(executed.projectDir, path.join(env.HOME, 'aflt-projects', 'quick-cli'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('the folder does not depend on where aflt was started, and matches the summary (#119)', () => {
    const env = tmpEnv();
    const elsewhere = path.join(env.HOME, 'workspace');
    fs.mkdirSync(elsewhere, { recursive: true });
    const st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: elsewhere });
    const q = flow.currentQuestion(st);
    assert.equal(q.initialValue, path.join(env.HOME, 'aflt-projects', 'quick-cli'));
    assert.ok(!q.initialValue.startsWith(elsewhere));
    const row = flow.summaryRows(st).find((r) => r.id === 'folder');
    assert.equal(row.value, '~/aflt-projects/quick-cli (new)');
    // A --set projectsDir still wins.
    const set = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto', projectsDir: elsewhere }, env, cwd: env.HOME });
    assert.equal(flow.summaryRows(set).find((r) => r.id === 'folder').value.startsWith('~/workspace/quick-cli'), true);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('Esc goes back one question: folder -> model -> engine -> recipe', () => {
    const env = tmpEnv();
    const s = sim(env);
    s.press('enter');
    s.press('enter');
    s.press('enter');
    assert.equal(s.state.screen, 'setting');
    s.press('escape');
    assert.equal(s.state.screen, 'model');
    s.press('escape');
    assert.equal(s.state.screen, 'engine');
    s.press('escape');
    assert.equal(s.state.screen, 'recipe');
    // Going forward again keeps working, and a changed engine is kept on the way back.
    s.press('enter');
    s.press('down');
    s.press('enter');
    assert.equal(flow.engineOf(s.state), 'copilot');
    s.press('escape');
    assert.equal(s.state.screen, 'engine');
    assert.equal(s.rows[s.cursor].value, 'copilot');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('the model list is the chosen engine\'s list', () => {
    const env = tmpEnv();
    const lists = { cursor: [{ id: 'auto', name: 'Auto' }, { id: 'cursor-only', name: 'Cursor Only' }], copilot: [{ id: 'auto', name: 'Auto' }, { id: 'claude-opus-5.5', name: 'Claude Opus 5.5' }] };
    const asked = [];
    const s = sim(env, { recipeId: 'quick-example' }, {
      models: (engine) => (asked.push(engine), { source: 'live', models: lists[engine] }),
    });
    s.press('down');
    s.press('enter');
    assert.equal(s.state.screen, 'model');
    assert.match(s.question.message, /^Which model\? {2}Copilot/);
    const values = s.rows.map((r) => r.value);
    assert.ok(values.includes(`${flow.V.MODEL}claude-opus-5.5`), values.join(' | '));
    assert.ok(!values.includes(`${flow.V.MODEL}cursor-only`));
    assert.deepEqual(asked, ['copilot']);
    s.press('escape');
    s.press('up');
    s.press('enter');
    assert.equal(flow.engineOf(s.state), 'cursor');
    assert.ok(s.rows.map((r) => r.value).includes(`${flow.V.MODEL}cursor-only`));
    assert.equal(flow.modelOf(s.state), 'auto', 'a model never carries over to another engine');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('an engine that is not installed is still listed, and says so', () => {
    const env = tmpEnv();
    const s = sim(env, { recipeId: 'quick-example' }, { facts: () => ({ engineInstalled: { cursor: true, copilot: false } }) });
    assert.equal(s.state.screen, 'engine');
    assert.deepEqual(s.rows.map((r) => [r.label, r.hint]), [['Cursor', undefined], ['Copilot', 'not installed here']]);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a recipe on the command line skips the recipe question; Esc on the first question then cancels', () => {
    const env = tmpEnv();
    const s = sim(env, { recipeId: 'quick-example' });
    assert.equal(s.state.screen, 'engine');
    s.press('escape');
    assert.equal(s.state.screen, 'cancelled');
    const t = sim(env);
    t.press('enter');
    t.press('escape');
    assert.equal(t.state.screen, 'recipe');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('an unknown recipe is a visible error and the recipe question is shown', () => {
    const env = tmpEnv();
    const st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'nope', env });
    assert.equal(st.screen, 'recipe');
    assert.match(st.notes[0].text, /There is no recipe called "nope"/);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('typing filters the models loosely and offers a typed id that is not listed', () => {
    const env = tmpEnv();
    const s = sim(env, { recipeId: 'quick-example', sets: { engine: 'cursor' } });
    for (const ch of 'son') s.press(ch);
    assert.ok(s.rows.some((r) => r.value === `${flow.V.MODEL}sonnet-4`));
    assert.ok(!s.rows.some((r) => r.value === `${flow.V.MODEL}gpt-5`));
    for (const ch of 'net 9') s.press(ch);
    assert.equal(s.rows.some((r) => r.value.startsWith(flow.V.MODEL)), false);
    assert.equal(s.rows.some((r) => r.value.startsWith(flow.V.TYPED)), false, 'an id with a space is not offered');
    const t = sim(env, { recipeId: 'quick-example', sets: { engine: 'cursor' } });
    for (const ch of 'my-model') t.press(ch);
    assert.ok(t.rows.some((r) => r.value === `${flow.V.TYPED}my-model` && /Use "my-model"/.test(r.label)));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a typed model is checked; a rejected one shows the engine message and "did you mean", never swapped', () => {
    const env = tmpEnv();
    const s = sim(env, { recipeId: 'quick-example', sets: { engine: 'cursor' } }, {
      checkModel: (engine, id) => ({ ok: false, message: `${id} isn't a Cursor model. Did you mean gpt-5?`, suggestion: 'gpt-5' }),
    });
    for (const ch of 'gpt5x') s.press(ch);
    const typed = s.rows.findIndex((r) => r.value === `${flow.V.TYPED}gpt5x`);
    while (s.cursor !== typed) s.press('down');
    s.press('enter');
    assert.equal(s.state.screen, 'model');
    assert.notEqual(flow.modelOf(s.state), 'gpt5x');
    assert.ok(s.effects.some((e) => e.type === 'check-model' && e.id === 'gpt5x'));
    // The suggestion is focused for one Enter.
    assert.equal(s.rows[s.cursor].value, `${flow.V.MODEL}gpt-5`);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('"Change a setting…" edits a value and returns to the summary', () => {
    const env = tmpEnv();
    const s = sim(env, { recipeId: 'quick-example', sets: { model: 'auto', engine: 'cursor', project: 'quick-cli' } });
    assert.equal(s.state.screen, 'summary');
    s.press('down');
    s.press('enter');
    assert.equal(s.state.screen, 'change');
    const approvals = s.rows.findIndex((r) => r.value === 'approvals');
    while (s.cursor !== approvals) s.press('down');
    s.press('enter');
    s.press('down');
    s.press('enter');
    assert.equal(s.state.screen, 'summary');
    assert.equal(s.state.answers.plannedPhaseGate, 'approve');
    assert.equal(flow.summaryRows(s.state).find((r) => r.id === 'approvals').value, 'Asks before each new planned step');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a setting that does not pass validation is shown and nothing starts', () => {
    const env = tmpEnv();
    let executed = false;
    const s = sim(env, { recipeId: 'quick-example', sets: { model: 'auto', engine: 'cursor', project: '!!!' } }, { execute: () => ((executed = true), null) });
    const st = flow.answer(s.state, flow.V.START);
    assert.equal(st.screen, 'summary');
    assert.ok(st.notes.some((n) => n.level === 'error' && /Project/.test(n.text)), JSON.stringify(st.notes));
    assert.equal(executed, false);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('from the live view: a loop or a one-off task', () => {
    const env = tmpEnv();
    const s = sim(env, { fromLive: true });
    assert.equal(s.state.screen, 'kind');
    s.press('down');
    s.press('enter');
    assert.equal(s.state.screen, 'task');
    s.typeText('Fix the flaky test');
    assert.ok(s.effects.some((e) => e.type === 'task' && e.prompt === 'Fix the flaky test'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('every screen that waits for the user is a visible question (no hidden prompts)', () => {
    const env = tmpEnv();
    const base = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { model: 'auto' }, env, fromLive: true });
    const screens = ['kind', 'task', 'recipe', 'model', 'engine', 'summary', 'change', 'exists', 'engine-missing', 'git-identity'];
    for (const screen of screens) {
      const st = flow.withModels({ ...base, screen, facts: { ...INSTALLED, nextFreeName: 'x-2' } }, 'cursor', { models: MODELS });
      const q = flow.currentQuestion(st);
      assert.ok(q && q.message, screen);
    }
    for (const editing of ['folder', 'approvals', 'tools', 'limits', 'limit:maxHours', 'brief', 'brief-file']) {
      assert.ok(flow.currentQuestion({ ...base, screen: 'setting', editing }).message, editing);
    }
    for (const screen of ['run', 'done', 'stopped', 'cancelled']) assert.equal(flow.currentQuestion({ ...base, screen }), null);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('the failure prompt (spec 4.4): retry, skip, editor, log, stop; safety failures cannot be skipped', () => {
    const progress = { running: 'Checking the plan', done: 'Checked the plan' };
    const q = flow.failureQuestion({ progress, kind: 'review-gate', messages: ['m'], canRedoPlan: true, files: ['/x/loop.json'] });
    assert.equal(q.title, 'Checking the plan found a problem');
    assert.deepEqual(q.options('').map((o) => o.value), ['redo-plan', 'skip', 'edit', 'log', 'stop']);
    assert.match(q.options('')[0].label, /Write the plan again \(AI, 1-4 min\)/);
    const safe = flow.failureQuestion({ progress, kind: 'review-gate', messages: ['m'], safety: true });
    assert.equal(safe.options('').some((o) => o.value === 'skip'), false);
    const cmd = flow.failureQuestion({ progress: { running: 'Creating the project folder' }, kind: 'aflt', messages: [] });
    assert.deepEqual(cmd.options('').map((o) => o.label), ['Try again', 'Skip this step', 'Show the full log', 'Stop here (run aflt wizard again to pick up from this step)']);
  });
});

describe('model question names its list honestly', () => {
  function modelMessage(source, opts = {}) {
    const env = tmpEnv();
    try {
      const s = sim(env, opts.sets ? { sets: opts.sets } : {}, { models: () => ({ models: [{ id: 'auto', name: 'Auto' }], ...source }) });
      s.press('enter');
      if (!opts.sets) s.press('enter');
      assert.equal(s.state.screen, 'model');
      return s.question.message;
    } finally {
      fs.rmSync(env.HOME, { recursive: true, force: true });
    }
  }

  it("aflt's built-in fallback is not called a saved list; it says the engine could not be asked", () => {
    const msg = modelMessage({ source: 'builtin', message: "Couldn't reach cursor-agent; only Auto is known to work." });
    assert.equal(msg, "Which model?  Cursor · built-in list (couldn't ask Cursor for its models)");
    assert.doesNotMatch(msg, /saved list/);
  });

  it('a live list, a saved list, and Copilot (no list command) each read as what they are', () => {
    assert.equal(modelMessage({ source: 'live' }), 'Which model?  Cursor · live list from Cursor');
    assert.equal(modelMessage({ source: 'cache' }), 'Which model?  Cursor · saved Cursor list (refreshed daily)');
    assert.equal(modelMessage({ source: 'builtin' }, { sets: { engine: 'copilot' } }), 'Which model?  Copilot · known Copilot models');
  });
});

describe('model picker loose match (ported from the polish worktree)', () => {
  const COPILOT = [
    { id: 'auto', name: 'Auto' },
    { id: 'claude-opus-5.5', name: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
  ];
  const CURSOR = [
    { id: 'auto', name: 'Auto' },
    { id: 'claude-opus-5-5-high', name: 'Opus 5.5 High' },
    { id: 'claude-opus-5-5-medium', name: 'Opus 5.5 Medium' },
    { id: 'gpt-5.6-sol-medium', name: 'GPT-5.6 Sol Medium' },
  ];

  function picker(env, engine, models) {
    return flow.createSimulator(
      flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine, project: 'picker-proj' }, env, cwd: env.HOME }),
      { models: () => ({ source: 'live', models }), checkModel: () => ({ ok: true }), facts: () => INSTALLED }
    );
  }

  it('"opus 5.5" finds the one model; Enter picks it', () => {
    const env = tmpEnv();
    const s = picker(env, 'copilot', COPILOT);
    for (const ch of 'opus 5.5') s.press(ch);
    const models = s.rows.filter((r) => r.value.startsWith(flow.V.MODEL));
    assert.deepEqual(models.map((r) => r.value), [`${flow.V.MODEL}claude-opus-5.5`]);
    s.press('enter');
    assert.equal(flow.modelOf(s.state), 'claude-opus-5.5');
    assert.equal(s.state.screen, 'summary');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('loose words match Cursor ids with dashes; "opus" alone keeps every Opus', () => {
    const env = tmpEnv();
    const s = picker(env, 'cursor', CURSOR);
    for (const ch of 'opus 5.5 high') s.press(ch);
    assert.deepEqual(s.rows.filter((r) => r.value.startsWith(flow.V.MODEL)).map((r) => r.value), [`${flow.V.MODEL}claude-opus-5-5-high`]);
    const t = picker(env, 'cursor', CURSOR);
    for (const ch of 'opus') t.press(ch);
    assert.equal(t.rows.filter((r) => r.value.startsWith(flow.V.MODEL)).length, 2);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('clearing the filter brings back the short list', () => {
    const env = tmpEnv();
    const s = picker(env, 'cursor', CURSOR);
    const before = s.rows.map((r) => r.value);
    for (const ch of 'gpt') s.press(ch);
    for (let i = 0; i < 3; i++) s.press('backspace');
    assert.deepEqual(s.rows.map((r) => r.value), before);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('start flow: keypress budget', () => {
  it('recipe on CLI, engine, change the model, folder, start: 5 keys (fails above 7)', () => {
    const r = countKeypresses({ recipe: 'quick-example' });
    assert.equal(r.reachedRun, true);
    assert.equal(r.model, 'model-a');
    assert.ok(r.count <= 7, `${r.count} keys: ${r.keys.join(', ')}`);
    assert.equal(r.count, 5);
    assert.deepEqual(r.keys, ['enter (engine)', 'down', 'enter (model)', 'enter (folder)', 'enter (start)']);
    for (const id of listRecipes({ env: tmpEnv() }).filter((x) => x.valid).map((x) => x.id)) {
      const each = countKeypresses({ recipe: id });
      assert.equal(each.reachedRun, true, id);
      assert.ok(each.count <= 7, `${id}: ${each.count} keys`);
    }
  });
});

// ---------------------------------------------------------------------------
// Fake clack: answers from a script, records every string shown.

function fakeClack(script) {
  const CANCEL = Symbol('cancel');
  const shown = [];
  const prompts = [];
  const say = (...xs) => xs.forEach((x) => x != null && shown.push(String(x)));
  const next = async (kind, o) => {
    const opts = typeof o.options === 'function' ? o.options.call({ userInput: '' }) : o.options || [];
    say(o.message, o.placeholder, ...opts.map((x) => x.label), ...opts.map((x) => x.hint));
    prompts.push({ kind, message: o.message, options: opts, raw: o });
    const fn = script.shift();
    if (!fn) throw new Error(`unscripted prompt: ${o.message}`);
    const v = fn({ kind, message: o.message, options: opts, raw: o, CANCEL });
    return v;
  };
  const log = {};
  for (const k of ['info', 'warn', 'error', 'success', 'message', 'step']) log[k] = (t) => say(t);
  return {
    CANCEL,
    shown,
    prompts,
    clack: {
      intro: say,
      outro: say,
      cancel: say,
      note: (msg, title) => say(title, msg),
      log,
      isCancel: (v) => v === CANCEL,
      spinner: () => ({ start: say, stop: say, error: say, clear: () => {}, message: say }),
      select: (o) => next('select', o),
      autocomplete: (o) => next('autocomplete', o),
      text: (o) => next('text', o),
    },
  };
}

// A text prompt: Enter accepts the prefilled text.
const accept = ({ raw }) => raw.initialValue;

const pick = (re) => ({ options }) => {
  const o = options.find((x) => re.test(x.label) && !x.disabled);
  if (!o) throw new Error(`no option ${re} in ${options.map((x) => x.label).join(' | ')}`);
  return o.value;
};

describe('start flow driver (clack injected)', () => {
  it('runs the questions as visible prompts, then the executor, then hands off to the live view', async () => {
    const env = tmpEnv();
    const fc = fakeClack([pick(/^Quick CLI/), pick(/^Cursor$/), pick(/^GPT-5/), accept, pick(/^Start$/)]);
    let executed = null;
    const r = await runStartFlow({
      env,
      cwd: env.HOME,
      clack: fc.clack,
      deps: {
        listModels: async () => ({ source: 'live', models: MODELS }),
        checkModel: async () => ({ ok: true }),
        gatherFacts: () => INSTALLED,
        executeRecipe: async (o) => {
          executed = o;
          const h = o.ui.stepStart({ running: 'Starting the loop', done: 'Loop is running in the background' });
          h.done('Loop is running in the background');
          return { ok: true, loopName: 'quick-cli', space: 'quick-cli' };
        },
      },
    });
    assert.deepEqual(r.handoff, { space: 'quick-cli', loop: 'quick-cli' });
    assert.equal(executed.values.model, 'gpt-5');
    assert.deepEqual(fc.prompts.map((p) => p.kind), ['select', 'select', 'autocomplete', 'text', 'select']);
    assert.deepEqual(fc.prompts.map((p) => p.message).slice(0, 2), ['Which recipe?', 'Which agent should do the work?']);
    assert.equal(fc.prompts[3].raw.initialValue, path.join(env.HOME, 'aflt-projects', 'quick-cli'));
    assert.ok(fc.shown.includes('Loop is running in the background'));
    assert.ok(fc.shown.some((t) => /Opening "quick-cli" in the live view/.test(t)));
    // The model prompt filters with what the user typed (clack calls options() with `this` = the prompt).
    const ac = fc.prompts[2].raw;
    const filtered = ac.options.call({ userInput: 'opus' }).map((o) => o.value);
    assert.ok(filtered.includes('model:opus-4'));
    assert.ok(!filtered.includes('model:gpt-5'));
    assert.equal(ac.filter('anything', {}), true);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  async function startWith(ensureDashboard, run = { ok: true, loopName: 'quick-cli', space: 'quick-cli' }) {
    const env = tmpEnv();
    const fc = fakeClack([pick(/^Quick CLI/), pick(/^Cursor$/), pick(/^GPT-5/), accept, pick(/^Start$/)]);
    const r = await runStartFlow({
      env,
      cwd: env.HOME,
      clack: fc.clack,
      deps: {
        listModels: async () => ({ source: 'live', models: MODELS }),
        checkModel: async () => ({ ok: true }),
        gatherFacts: () => INSTALLED,
        executeRecipe: async () => run,
        ensureDashboard,
      },
    });
    fs.rmSync(env.HOME, { recursive: true, force: true });
    return { r, fc };
  }

  it('after the loop starts, makes sure the dashboard serves and shows its URL in the outro', async () => {
    const asked = [];
    const { r, fc } = await startWith(async (o) => {
      asked.push(o.space);
      if (o.onStarting) o.onStarting();
      return { ok: true, url: 'http://127.0.0.1:8787/?space=quick-cli', line: 'Dashboard: http://127.0.0.1:8787/?space=quick-cli' };
    });
    assert.deepEqual(asked, ['quick-cli']);
    assert.equal(r.ok, true);
    assert.deepEqual(r.dashboard, { ok: true, url: 'http://127.0.0.1:8787/?space=quick-cli', line: 'Dashboard: http://127.0.0.1:8787/?space=quick-cli' });
    assert.ok(fc.shown.includes('Starting the dashboard…'));
    assert.ok(fc.shown.some((t) => t === 'Dashboard: http://127.0.0.1:8787/?space=quick-cli\nOpening "quick-cli" in the live view…'));
  });

  it('a dashboard that cannot start shows the command and the wizard still succeeds', async () => {
    const { r, fc } = await startWith(async () => {
      throw new Error('boom');
    });
    assert.equal(r.ok, true);
    assert.deepEqual(r.handoff, { space: 'quick-cli', loop: 'quick-cli' });
    assert.equal(r.dashboard.ok, false);
    assert.equal(r.dashboard.line, 'Dashboard: not running. Start it with: aflt dashboard');
    assert.ok(fc.shown.some((t) => /^Dashboard: not running\. Start it with: aflt dashboard\nOpening/.test(t)));
  });

  it('a stopped run does not touch the dashboard', async () => {
    let called = 0;
    const { r } = await startWith(async () => {
      called += 1;
      return { ok: true };
    }, { ok: false });
    assert.equal(called, 0);
    assert.equal(r.dashboard, undefined);
  });

  it('the dashboard line reaches the live view: as the flash after n, and via AFLT_LIVE_FLASH for aflt wizard', () => {
    const { applyStartResult } = require('../lib/interactive/live');
    const store = { state: { filter: null } };
    const line = 'Dashboard: http://127.0.0.1:8787/?space=p';
    assert.equal(applyStartResult(store, { handoff: { space: 'p', loop: 'l' }, dashboard: { ok: true, line } }), line);
    assert.equal(store.state.pendingSelect, 'p/l');
    assert.equal(applyStartResult(store, { handoff: { space: 'p', loop: 'l' } }), '');
    const seen = [];
    const spawnSync = (cmd, argv, o) => {
      seen.push(o.env.AFLT_LIVE_FLASH);
      return { status: 0 };
    };
    openLiveView({ space: 'p', loop: 'l' }, { afJs: '/x/af.js', env: { AFLT_LIVE_FLASH: 'old' }, spawnSync, flash: line });
    openLiveView({ space: 'p', loop: 'l' }, { afJs: '/x/af.js', env: { AFLT_LIVE_FLASH: 'old' }, spawnSync });
    assert.deepEqual(seen, [line, undefined]);
    const { createLiveStore } = require('../lib/interactive/live/store');
    assert.equal(createLiveStore({ flash: line }).state.flash, line);
  });

  it('Esc (cancel) goes back one question, and from the first question cancels', async () => {
    const env = tmpEnv();
    const fc = fakeClack([pick(/^Quick CLI/), ({ CANCEL }) => CANCEL, ({ CANCEL }) => CANCEL]);
    const r = await runStartFlow({
      env,
      cwd: env.HOME,
      clack: fc.clack,
      deps: { listModels: async () => ({ source: 'live', models: MODELS }), gatherFacts: () => INSTALLED },
    });
    assert.equal(r.cancelled, true);
    assert.deepEqual(fc.prompts.map((p) => p.message), ['Which recipe?', fc.prompts[1].message, 'Which recipe?']);
    assert.ok(fc.shown.includes('Nothing was started.'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('prints the install hint when @clack/prompts is missing', async () => {
    let err = '';
    const r = await runStartFlow({ clack: null, loadClack: async () => null, errorOutput: { write: (t) => (err += t) } });
    assert.equal(r.missing, true);
    assert.match(err, /npm i @clack\/prompts/);
  });

  it('the hand-off command opens the Loops view with the new loop selected', () => {
    assert.deepEqual(handoffArgv({ space: 'p', loop: 'l' }, '/x/af.js'), ['/x/af.js', '--interactive', '--view', 'loops', '--select', 'p/l']);
    assert.deepEqual(handoffArgv({ space: null, loop: 'l' }, '/x/af.js'), ['/x/af.js', '--interactive', '--view', 'loops', '--select', 'l']);
    assert.deepEqual(toClackOptions([{ value: 'a', label: 'A', disabled: true }]), [{ value: 'a', label: 'A', disabled: true }]);
  });
});

describe('aflt wizard: when the start flow runs', () => {
  it('only on a terminal, and not for --list / --json / --print / --dry-run', () => {
    assert.equal(startFlowRequest(['quick-example'], { tty: false }), null);
    assert.deepEqual(startFlowRequest([], { tty: true }), { recipeId: null, sets: {}, fromLive: false, resultFile: null });
    assert.deepEqual(startFlowRequest(['quick-example', '--set', 'model=gpt-5'], { tty: true }).sets, { model: 'gpt-5' });
    for (const f of ['--list', '--json', '--print', '--dry-run', '--help']) {
      assert.equal(startFlowRequest(['quick-example', f], { tty: true }), null, f);
    }
    const live = startFlowRequest(['--from-live', '--result-file', '/tmp/r.json'], { tty: true });
    assert.equal(live.fromLive, true);
    assert.equal(live.resultFile, '/tmp/r.json');
  });

  it('@clack/prompts loads through the optional loader', async () => {
    const clack = await loadClack();
    if (clack) for (const fn of ['select', 'autocomplete', 'text', 'spinner', 'isCancel']) assert.equal(typeof clack[fn], 'function', fn);
    assert.match(missingClackMessage(), /aflt wizard <recipe> --print/);
  });
});

// ---------------------------------------------------------------------------
// Section 7: no jargon in anything the start flow shows.

function flowStrings(env) {
  const out = [];
  const add = (...xs) => xs.forEach((x) => x != null && x !== '' && out.push(String(x)));
  const addQ = (q) => {
    if (!q) return;
    add(q.message, q.placeholder, q.title, ...(q.lines || []));
    if (q.note) add(q.note.title, ...q.note.lines);
    if (q.options) for (const search of ['', 'son', 'zzz-new']) for (const o of q.options(search)) add(o.label, o.hint);
  };
  const recipes = listRecipes({ env });
  for (const entry of recipes.filter((r) => r.valid)) {
    const facts = { ...INSTALLED, nextFreeName: 'x-2', existingLoop: { name: 'x', statusText: 'running' }, progress: { unfinished: true, resumeLabel: 'Checking the plan', changed: ['Saved your AI settings'] } };
    const base = flow.withModels(flow.createStartFlow({ recipes, recipeId: entry.id, sets: { model: 'auto' }, env, fromLive: true }), 'cursor', { source: 'live', models: MODELS });
    const st = { ...base, facts };
    for (const screen of ['kind', 'task', 'recipe', 'model', 'engine', 'summary', 'change', 'exists', 'engine-missing', 'git-identity']) {
      addQ(flow.currentQuestion({ ...st, screen }));
      addQ(flow.currentQuestion({ ...st, screen, modelExpanded: true }));
    }
    for (const editing of ['folder', 'approvals', 'tools', 'limits', 'limit:maxHours', 'limit:maxRuns', 'brief', 'brief-file']) {
      addQ(flow.currentQuestion({ ...st, screen: 'setting', editing }));
    }
    for (const r of flow.summaryRows(st)) add(r.label, r.value);
    add(...flow.summaryLines(st));
    const bad = flow.answer({ ...st, screen: 'summary', answers: { ...st.answers, project: 'bad name!', maxHours: 'x' } }, flow.V.START);
    add(...bad.notes.map((n) => n.text));
    const rejected = flow.withModelCheck({ ...st, screen: 'model', pendingModel: { id: 'zz' } }, 'zz', { ok: false, message: "zz isn't a Cursor model.", suggestion: 'gpt-5' });
    add(...rejected.notes.map((n) => n.text));
    for (const step of entry.recipe.steps) {
      const p = plain.stepProgress(step);
      add(p.running, p.done, p.hint);
      for (const kind of [step.kind, 'review-gate']) {
        for (const extra of [{}, { safety: true }, { canRedoPlan: true, files: ['x'] }, { isAiStep: true }]) {
          addQ(flow.failureQuestion({ progress: p, kind, messages: [], ...extra }));
        }
      }
    }
  }
  const checkResults = {
    loopJsonPlannedPhaseGate: { level: 'fail', message: 'plannedPhaseGate is approve (expected none)' },
    allowPushFalse: { level: 'fail', message: 'allow.push must be false' },
    protectedPathsInclude: { level: 'fail', message: 'missing protected paths: scripts/eval/**' },
    budgetAtLeast: { level: 'warn', message: 'maxRuns 4 < 16' },
    everyPhaseEvalCommandNonEmpty: { level: 'fail', message: 'empty eval.command on phases: m1' },
    phaseCount: { level: 'fail', message: 'build phases (mN): 3 (expected exactly 2; one per brief milestone)' },
    specMentions: { level: 'warn', message: 'SPEC.md missing keywords: CLI' },
  };
  for (const [name, r] of Object.entries(checkResults)) add(plain.plainCheckMessage(name, r));
  return out;
}

describe('start flow: no jargon (spec section 7)', () => {
  it('JARGON_DENY covers the section 7 words', () => {
    for (const w of ['pin', 'gate', 'scheduler', 'scheduling', 'plannedPhaseGate', 'allowAll']) assert.ok(plain.JARGON_DENY.includes(w), w);
    assert.deepEqual(plain.jargonHits('Start the scheduler'), ['scheduler']);
    assert.deepEqual(plain.jargonHits('Pinned folder; gateway'), []);
  });

  it('every user-facing string of the flow is free of jargon', async () => {
    const env = tmpEnv();
    const strings = flowStrings(env);
    // Plus everything the clack driver prints in a full run with a failure prompt.
    const fc = fakeClack([pick(/^Quick CLI/), pick(/^Cursor$/), pick(/^Auto/), accept, pick(/^Start$/), pick(/^Show the full log/), pick(/^Stop here/)]);
    await runStartFlow({
      env,
      cwd: env.HOME,
      clack: fc.clack,
      deps: {
        listModels: async () => ({ source: 'live', models: MODELS }),
        gatherFacts: () => INSTALLED,
        executeRecipe: async (o) => {
          const p = plain.stepProgress(o.recipe.steps.find((s) => s.kind === 'review-gate'));
          o.ui.stepStart(p).failed(p.running);
          o.ui.doneEarlier('Created project folder');
          const q = flow.failureQuestion({ progress: p, kind: 'review-gate', messages: ['The plan can push to a remote; it must not.'], safety: true });
          let v = await o.decide(q);
          if (v === 'log') {
            o.ui.showLog('log text', path.join(env.HOME, 'x.log'));
            v = await o.decide(q);
          }
          return { ok: false, stopped: v === 'stop' };
        },
      },
    });
    strings.push(...fc.shown);
    const hits = [];
    for (const s of strings) {
      const h = plain.jargonHits(s);
      if (h.length) hits.push(`${JSON.stringify(s)} -> ${h.join(', ')}`);
    }
    assert.deepEqual(hits, []);
    assert.ok(strings.length > 100, `only ${strings.length} strings checked`);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});
