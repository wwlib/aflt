'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { modelsForEngine, validateModelId, listEngines } = require('../lib/interactive/wizard/models');
const { getRecipe } = require('../lib/interactive/wizard/loader');
const { defaultsFromRecipe, validateVariableInContext, engineFromContext } = require('../lib/interactive/wizard/vars');
const flow = require('../lib/interactive/wizard/start-flow');
const { listRecipes } = require('../lib/interactive/wizard/loader');
const { cmdWizardChecked } = require('../lib/interactive/wizard/cli');
const engineModels = require('../lib/engine-models');
const os = require('os');
const fs = require('fs');
const path = require('path');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-wiz-model-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home };
}

const CURSOR_LIST = [
  { id: 'auto', name: 'Auto' },
  { id: 'claude-opus-5-5-high', name: 'Opus 5.5 High' },
  { id: 'gpt-5.6-sol-medium', name: 'GPT-5.6 Sol Medium' },
];

describe('wizard model lists', () => {
  it('lists engines from registry', () => {
    assert.ok(listEngines().includes('copilot'));
    assert.ok(listEngines().includes('cursor'));
  });

  it('copilot includes claude-opus-5.5 by default', () => {
    const env = tmpEnv();
    const { models } = modelsForEngine('copilot', null, { env });
    assert.ok(models.includes('claude-opus-5.5'));
    assert.ok(models.includes('auto'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('cursor without a saved list offers only auto (no invented ids)', () => {
    const env = tmpEnv();
    const r = modelsForEngine('cursor', null, { env });
    assert.deepEqual(r.models, ['auto']);
    assert.equal(r.fallback, true);
    assert.equal(r.source, 'builtin');
    assert.ok(!r.models.includes('claude-opus-5.5'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('cursor uses the list cursor-agent printed (cache)', () => {
    const env = tmpEnv();
    engineModels.writeCache('cursor', CURSOR_LIST, env);
    const r = modelsForEngine('cursor', null, { env });
    assert.deepEqual(r.models, ['auto', 'claude-opus-5-5-high', 'gpt-5.6-sol-medium']);
    assert.equal(r.source, 'cache');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a legacy recipe models list is never an allowlist', () => {
    const env = tmpEnv();
    const legacy = { models: { cursor: ['claude-opus-5.5', 'claude-opus-5-5-high'], copilot: ['auto', 'custom-x'] } };
    // Without a cursor list, legacy cursor ids are not offered.
    assert.deepEqual(modelsForEngine('cursor', legacy, { env }).models, ['auto']);
    // With a cursor list, only legacy ids cursor-agent listed are kept.
    engineModels.writeCache('cursor', CURSOR_LIST, env);
    const cur = modelsForEngine('cursor', legacy, { env }).models;
    assert.ok(cur.includes('claude-opus-5-5-high'));
    assert.ok(!cur.includes('claude-opus-5.5'));
    // Copilot: the built-in list stays; legacy ids are suggestions on top.
    const cop = modelsForEngine('copilot', legacy, { env }).models;
    assert.ok(cop.includes('claude-opus-5.5'));
    assert.ok(cop.includes('custom-x'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('built-in recipes carry no models list; they only give a default model', () => {
    for (const name of ['retro-rpg-example', 'quick-example']) {
      const entry = getRecipe(name);
      if (!entry) continue;
      assert.equal(entry.recipe.models, undefined, `${name} still has a models list`);
      const mv = entry.recipe.variables.find((v) => v.type === 'model');
      if (mv) assert.equal(mv.default, 'auto');
    }
  });

  it('the old FALLBACK_MODELS table is gone', () => {
    assert.equal(require('../lib/interactive/wizard/models').FALLBACK_MODELS, undefined);
  });

  it('validateModelId accepts free text ids', () => {
    assert.ok(validateModelId('claude-opus-5.5').ok);
    assert.ok(validateModelId('my/vendor:model+1').ok);
    assert.equal(validateModelId('bad model').ok, false);
    assert.equal(validateModelId('').ok, false);
  });

  it('list changes with engine', () => {
    const env = tmpEnv();
    const a = modelsForEngine('copilot', null, { env }).models;
    const b = modelsForEngine('cursor', null, { env }).models;
    assert.notDeepEqual(a, b);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('engine change drops a cursor-only model id for copilot', () => {
    const env = tmpEnv();
    let st = flow.createStartFlow({
      recipes: listRecipes({ env }),
      recipeId: 'retro-rpg-example',
      sets: { engine: 'cursor', model: 'claude-opus-5-5-medium', projectsDir: '~/aflt-projects', project: 'retro-rpg' },
      env,
    });
    st = flow.withFacts(flow.takeEffects(st).state, { engineInstalled: { cursor: true, copilot: true, opencode: true } });
    assert.equal(st.screen, 'summary');
    st = flow.answer(st, flow.V.CHANGE);
    st = flow.answer(st, 'ai');
    assert.equal(st.screen, 'engine');
    st = flow.answer(st, 'copilot');
    assert.equal(flow.engineOf(st), 'copilot');
    assert.equal(flow.modelOf(st), 'auto');
    assert.equal(st.screen, 'model');
    const models = modelsForEngine('copilot', null, { env }).models;
    assert.equal(models[0], 'auto');
    assert.ok(models.includes('claude-opus-5.5'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard model validation uses the engine from current values', () => {
  it('engineFromContext reads values, then the engine variable default', () => {
    const recipe = getRecipe('retro-rpg-example').recipe;
    assert.equal(engineFromContext({ recipe, values: { engine: 'cursor' } }), 'cursor');
    assert.equal(engineFromContext({ recipe, values: {} }), 'copilot');
    assert.equal(engineFromContext({ recipe, values: { engine: 'nope' } }), 'copilot');
  });

  it('validateVariableInContext and the start flow agree on a model the engine does not list', () => {
    const env = tmpEnv();
    engineModels.writeCache('cursor', CURSOR_LIST, env);
    const recipe = getRecipe('retro-rpg-example').recipe;
    const modelVar = recipe.variables.find((v) => v.type === 'model');

    const cursorBad = { ...defaultsFromRecipe(recipe), engine: 'cursor', model: 'claude-opus-5.5' };
    const r = validateVariableInContext(recipe, modelVar, cursorBad, env);
    assert.equal(r.ok, false);
    assert.match(r.error, /claude-opus-5\.5 isn't a Cursor model/);
    assert.match(r.error, /Did you mean claude-opus-5-5-high/);

    // The same id is a valid Copilot model.
    assert.equal(validateVariableInContext(recipe, modelVar, { ...cursorBad, engine: 'copilot' }, env).ok, true);

    // In the start flow a typed id is checked; a failed check is shown, never swapped.
    let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'retro-rpg-example', sets: { engine: 'cursor' }, env });
    st = flow.withModels(flow.takeEffects(st).state, 'cursor', { source: 'cache', models: CURSOR_LIST });
    st = flow.withFacts(st, {});
    st = flow.answer(st, flow.V.CHANGE);
    st = flow.answer(st, 'ai');
    st = flow.answer(st, 'cursor');
    st = flow.answer(st, `${flow.V.TYPED}claude-opus-5.5`);
    const eff = flow.takeEffects(st);
    assert.deepEqual(eff.effects, [{ type: 'check-model', engine: 'cursor', id: 'claude-opus-5.5' }]);
    st = flow.withModelCheck(eff.state, 'claude-opus-5.5', { ok: false, message: r.error, suggestion: 'claude-opus-5-5-high' });
    assert.equal(st.screen, 'model');
    assert.notEqual(flow.modelOf(st), 'claude-opus-5.5');
    assert.ok(st.notes.some((n) => /Did you mean claude-opus-5-5-high/.test(n.text)));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('a slow Copilot model check warns and continues', () => {
  const SLOW = (id) => ({ ok: true, checked: false, warning: true, message: `Copilot was slow to answer; continuing with ${id} unchecked.` });

  it('start flow: the model is accepted with a warn note, not marked verified, and Start does not ask again', () => {
    const env = tmpEnv();
    let st = flow.createStartFlow({
      recipes: listRecipes({ env }),
      recipeId: 'retro-rpg-example',
      sets: { engine: 'copilot', projectsDir: '~/aflt-projects', project: 'retro-rpg' },
      env,
    });
    st = flow.withFacts(flow.takeEffects(st).state, { engineInstalled: { cursor: true, copilot: true, opencode: true } });
    st = flow.answer(st, flow.V.CHANGE);
    st = flow.answer(st, 'ai');
    st = flow.answer(st, 'copilot');
    st = flow.answer(st, `${flow.V.TYPED}claude-opus-5.5`);
    const eff = flow.takeEffects(st);
    assert.deepEqual(eff.effects, [{ type: 'check-model', engine: 'copilot', id: 'claude-opus-5.5' }]);
    st = flow.withModelCheck(eff.state, 'claude-opus-5.5', SLOW('claude-opus-5.5'));
    assert.equal(flow.modelOf(st), 'claude-opus-5.5');
    assert.ok(st.notes.some((n) => n.level === 'warn' && /slow to answer; continuing with claude-opus-5\.5 unchecked/.test(n.text)));
    assert.equal(st.verified.includes('copilot:claude-opus-5.5'), false);
    assert.ok(st.uncheckedOk.includes('copilot:claude-opus-5.5'));
    st = flow.answer({ ...st, screen: 'summary' }, flow.V.START);
    const types = flow.takeEffects(st).effects.map((e) => e.type);
    assert.ok(!types.includes('check-model'), 'not checked a second time');
    assert.ok(types.includes('execute'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('start flow: a slow check on Start goes on to run the steps', () => {
    const env = tmpEnv();
    let st = flow.createStartFlow({
      recipes: listRecipes({ env }),
      recipeId: 'retro-rpg-example',
      sets: { engine: 'copilot', model: 'claude-opus-5.5', projectsDir: '~/aflt-projects', project: 'retro-rpg' },
      env,
    });
    st = flow.withFacts(flow.takeEffects(st).state, { engineInstalled: { cursor: true, copilot: true, opencode: true } });
    st = flow.answer(st, flow.V.START);
    const eff = flow.takeEffects(st);
    assert.deepEqual(eff.effects, [{ type: 'check-model', engine: 'copilot', id: 'claude-opus-5.5' }]);
    st = flow.withModelCheck(eff.state, 'claude-opus-5.5', SLOW('claude-opus-5.5'));
    const next = flow.takeEffects(st);
    assert.deepEqual(next.effects.map((e) => e.type), ['execute']);
    assert.ok(next.state.notes.some((n) => n.level === 'warn'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('aflt wizard --set model=: continues and returns the warning', async () => {
    const env = tmpEnv();
    const r = await cmdWizardChecked(['retro-rpg-example', '--set', 'model=claude-opus-5.5', '--dry-run', '--print'], {
      env,
      checkModel: async (engine, id) => SLOW(id),
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.warnings.length, 1);
    assert.equal(r.warnings[0].code, 'model-unchecked');
    assert.match(String(r.warnings[0]), /continuing with claude-opus-5\.5 unchecked/);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('aflt wizard --set model= checks with the engine', () => {
  it('a model the engine rejects stops the wizard with the engine message', async () => {
    const env = tmpEnv();
    const calls = [];
    const checkModel = async (engine, id) => {
      calls.push([engine, id]);
      return { ok: false, message: `Copilot says ${id} isn't available on your plan. Pick another.` };
    };
    const r = await cmdWizardChecked(
      ['retro-rpg-example', '--set', 'model=gpt-9', '--dry-run', '--print'],
      { env, checkModel }
    );
    assert.equal(r.ok, false);
    assert.match(r.error, /^model: Copilot says gpt-9 isn't available/);
    assert.deepEqual(calls, [['copilot', 'gpt-9']]);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('uses the engine from --set engine=, and --no-check skips the check', async () => {
    const env = tmpEnv();
    const calls = [];
    const checkModel = async (engine, id) => {
      calls.push([engine, id]);
      return { ok: true, message: 'listed' };
    };
    const ok = await cmdWizardChecked(
      ['retro-rpg-example', '--set', 'engine=cursor', '--set', 'model=claude-opus-5-5-high', '--dry-run', '--print'],
      { env, checkModel }
    );
    assert.equal(ok.ok, true, ok.error);
    assert.deepEqual(calls, [['cursor', 'claude-opus-5-5-high']]);

    const skipped = await cmdWizardChecked(
      ['retro-rpg-example', '--set', 'model=gpt-9', '--no-check', '--dry-run', '--print'],
      { env, checkModel }
    );
    assert.equal(skipped.ok, true, skipped.error);
    assert.equal(calls.length, 1);

    const noModel = await cmdWizardChecked(['retro-rpg-example', '--dry-run', '--print'], { env, checkModel });
    assert.equal(noModel.ok, true, noModel.error);
    assert.equal(calls.length, 1);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});
