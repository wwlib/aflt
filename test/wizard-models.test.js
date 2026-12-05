'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { modelsForEngine, validateModelId, listEngines } = require('../lib/interactive/wizard/models');
const { getRecipe } = require('../lib/interactive/wizard/loader');
const { createWizardController } = require('../lib/interactive/wizard/controller');
const { defaultsFromRecipe } = require('../lib/interactive/wizard/vars');
const os = require('os');
const fs = require('fs');
const path = require('path');

describe('wizard model lists', () => {
  it('lists engines from registry', () => {
    assert.ok(listEngines().includes('copilot'));
    assert.ok(listEngines().includes('cursor'));
  });

  it('copilot includes claude-opus-5.5 by default', () => {
    const { models } = modelsForEngine('copilot', null);
    assert.ok(models.includes('claude-opus-5.5'));
    assert.ok(models.includes('auto'));
  });

  it('recipe models map overrides fallback', () => {
    const { models, fallback } = modelsForEngine('cursor', {
      models: { cursor: ['custom-model-x'] },
    });
    assert.equal(fallback, false);
    assert.deepEqual(models, ['custom-model-x']);
  });

  it('retro-rpg-example copilot list is auto-only', () => {
    const entry = getRecipe('retro-rpg-example');
    const { models, fallback } = modelsForEngine('copilot', entry.recipe);
    assert.equal(fallback, false);
    assert.deepEqual(models, ['auto']);
  });

  it('validateModelId accepts free text ids', () => {
    assert.ok(validateModelId('claude-opus-5.5').ok);
    assert.ok(validateModelId('my/vendor:model+1').ok);
    assert.equal(validateModelId('bad model').ok, false);
    assert.equal(validateModelId('').ok, false);
  });

  it('list changes with engine', () => {
    const a = modelsForEngine('copilot', null).models;
    const b = modelsForEngine('cursor', null).models;
    assert.notDeepEqual(a, b);
  });

  it('engine change drops cursor-only free-text models for copilot', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-wiz-model-'));
    const env = { HOME: home };
    const entry = getRecipe('retro-rpg-example');
    const ctrl = createWizardController({
      env,
      runner: { runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }), cancel: () => true },
    });
    ctrl.selectRecipe('retro-rpg-example');
    ctrl.state.values = { ...defaultsFromRecipe(entry.recipe), engine: 'cursor', model: 'claude-opus-5-5-medium' };
    ctrl.state.modelFreeText = true;
    ctrl.setVar('engine', 'copilot');
    assert.equal(ctrl.state.values.engine, 'copilot');
    assert.equal(ctrl.state.values.model, 'auto');
    assert.equal(ctrl.state.modelFreeText, false);
    assert.deepEqual(ctrl.modelsForEngine('copilot').models, ['auto']);
    fs.rmSync(home, { recursive: true, force: true });
  });
});