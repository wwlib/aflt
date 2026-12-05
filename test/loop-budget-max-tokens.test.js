'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const loop = require('../lib/loop');

describe('budget.maxTokens', () => {
  it('normalizes optional maxTokens', () => {
    const b = loop._test.normalizeBudget({ maxRuns: 5, maxHours: 1, maxTokens: 1000 });
    assert.equal(b.maxTokens, 1000);
    assert.equal(loop._test.normalizeBudget({ maxTokens: 0 }).maxTokens, null);
    assert.equal(loop._test.normalizeBudget({ maxTokens: 'unlimited' }).maxTokens, null);
    assert.equal(loop._test.normalizeBudget({ maxTokens: 'none' }).maxTokens, null);
    assert.equal(loop._test.normalizeBudget({ maxTokens: '' }).maxTokens, null);
    assert.equal(loop._test.normalizeBudget({}).maxTokens, null);
  });

  it('unlimited / omitted maxTokens never trips the token budget', () => {
    const state = {
      definition: { budget: { maxRuns: 99, maxHours: 99 } },
      runsUsed: 0,
      startedAt: new Date().toISOString(),
      runSegmentStartedAt: new Date().toISOString(),
      usage: { totalTokens: 50_000_000, accuracy: 'reported' },
    };
    assert.equal(loop._test.budgetExceeded(state), null);
    state.definition.budget.maxTokens = 'unlimited';
    // normalizeBudget is applied at load time; raw string on state still —
    // budgetExceeded checks != null, so pin/delete is the wizard path.
    // After normalize, unlimited becomes null:
    const norm = loop._test.normalizeBudget(state.definition.budget);
    state.definition.budget = { ...state.definition.budget, ...norm };
    assert.equal(state.definition.budget.maxTokens, null);
    assert.equal(loop._test.budgetExceeded(state), null);
  });

  it('fails loop when token usage meets cap', () => {
    const state = {
      definition: { budget: { maxTokens: 500 } },
      runsUsed: 0,
      startedAt: new Date().toISOString(),
      runSegmentStartedAt: new Date().toISOString(),
      usage: { totalTokens: 600, accuracy: 'reported' },
    };
    assert.match(loop._test.budgetExceeded(state), /maxTokens exceeded/);
  });

  it('skips maxTokens enforcement when usage unknown', () => {
    const state = {
      definition: { budget: { maxTokens: 500 } },
      runsUsed: 0,
      startedAt: new Date().toISOString(),
      runSegmentStartedAt: new Date().toISOString(),
      usage: null,
    };
    assert.equal(loop._test.budgetExceeded(state), null);
  });

  it('budgetSnapshot exposes maxTokens and tokensUsed', () => {
    const state = {
      definition: { budget: { maxTokens: 9000 } },
      runsUsed: 1,
      startedAt: new Date().toISOString(),
      usage: { totalTokens: 42 },
    };
    const snap = loop._test.budgetSnapshot(state);
    assert.equal(snap.maxTokens, 9000);
    assert.equal(snap.tokensUsed, 42);
  });
});