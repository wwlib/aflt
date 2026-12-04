'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { modelsForEngine, validateModelId, listEngines } = require('../lib/interactive/wizard/models');

describe('wizard model lists', () => {
  it('lists engines from registry', () => {
    assert.ok(listEngines().includes('copilot'));
    assert.ok(listEngines().includes('cursor'));
  });

  it('copilot includes claude-opus-5.5 by default', () => {
    const { models } = modelsForEngine('copilot', null);
    assert.ok(models.includes('claude-opus-5.5'));
  });

  it('recipe models map overrides fallback', () => {
    const { models, fallback } = modelsForEngine('cursor', {
      models: { cursor: ['custom-model-x'] },
    });
    assert.equal(fallback, false);
    assert.deepEqual(models, ['custom-model-x']);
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
});