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

  it('budgetSnapshot reports maxTokens overrun and cache breakdown (#177)', () => {
    const usage = {
      totalTokens: 2_078_000,
      inputTokens: 137_000,
      outputTokens: 42_000,
      cacheRead: 1_899_000,
      cacheWrite: 0,
      accuracy: 'reported',
    };
    const state = {
      definition: { budget: { maxTokens: 1_500_000 } },
      runsUsed: 2,
      startedAt: new Date().toISOString(),
      usage,
    };
    const snap = loop._test.budgetSnapshot(state, Date.now(), { usage });
    assert.equal(snap.tokensUsed, 2_078_000);
    assert.equal(snap.maxTokensExceeded, true);
    assert.equal(snap.maxTokensOverBy, 578_000);
    assert.equal(snap.maxTokensCheck, 'between-runs');
    assert.equal(snap.maxTokensUsageKnown, true);
    assert.deepEqual(snap.tokensBreakdown, {
      inputTokens: 137_000,
      outputTokens: 42_000,
      cacheRead: 1_899_000,
      cacheWrite: 0,
      totalTokens: 2_078_000,
    });
  });

  it('budgetSnapshot does not mark exceeded when usage is unknown', () => {
    const state = {
      definition: { budget: { maxTokens: 500 } },
      runsUsed: 0,
      startedAt: new Date().toISOString(),
      usage: null,
    };
    const snap = loop._test.budgetSnapshot(state);
    assert.equal(snap.tokensUsed, null);
    assert.equal(snap.maxTokensExceeded, false);
    assert.equal(snap.maxTokensOverBy, null);
    assert.equal(snap.maxTokensUsageKnown, false);
  });
});
describe('optional maxRuns / maxHours / maxPhases', () => {
  it('normalizes omitted, unlimited, none, and 0 as no cap', () => {
    for (const key of ['maxRuns', 'maxHours', 'maxPhases']) {
      assert.equal(loop._test.normalizeBudget({ [key]: 7 })[key], 7);
      assert.equal(loop._test.normalizeBudget({ [key]: 0 })[key], null);
      assert.equal(loop._test.normalizeBudget({ [key]: 'unlimited' })[key], null);
      assert.equal(loop._test.normalizeBudget({ [key]: 'none' })[key], null);
      assert.equal(loop._test.normalizeBudget({ [key]: '' })[key], null);
      assert.equal(loop._test.normalizeBudget({})[key], null);
    }
  });

  it('missing caps never trip budgetExceeded', () => {
    const state = {
      definition: {
        budget: {},
        phases: Array.from({ length: 20 }, (_, i) => ({ id: `p${i}` })),
      },
      runsUsed: 10_000,
      startedAt: new Date(Date.now() - 10 * 3600 * 1000).toISOString(),
      runSegmentStartedAt: new Date(Date.now() - 10 * 3600 * 1000).toISOString(),
      usage: { totalTokens: 50_000_000, accuracy: 'reported' },
    };
    assert.equal(loop._test.budgetExceeded(state), null);
    const norm = loop._test.normalizeBudget({
      maxRuns: 'unlimited',
      maxHours: 'unlimited',
      maxPhases: 'unlimited',
      maxTokens: 'unlimited',
    });
    state.definition.budget = norm;
    assert.equal(loop._test.budgetExceeded(state), null);
  });

  function planState(budget) {
    return {
      definition: {
        name: 'cap-test',
        engine: 'cursor',
        plannedPhaseGate: 'none',
        budget,
        phases: [
          {
            id: 'm0',
            prompt: 'seed',
            eval: { command: ['true'], exitCode: 0 },
            maxFixAttempts: 0,
            onPass: 'none',
          },
          {
            id: 'plan-next',
            type: 'plan-next',
            maxFixAttempts: 1,
            onPass: 'none',
          },
        ],
      },
    };
  }

  const threeRounds = [
    { id: 'improve-r1', prompt: 'r1', eval: { command: ['true'], exitCode: 0 } },
    { id: 'improve-r2', prompt: 'r2', eval: { command: ['true'], exitCode: 0 } },
    { id: 'improve-r3', prompt: 'r3', eval: { command: ['true'], exitCode: 0 } },
  ];

  it('plan-next can insert phases when maxPhases is omitted', () => {
    const state = planState({});
    const inserted = loop.insertPlannedPhases(state, 1, threeRounds, { checkPromptFiles: false });
    assert.equal(inserted.ok, true, inserted.error);
    assert.equal(state.definition.phases.length, 5);
    assert.equal(state.definition.phases[3].id, 'improve-r3');
  });

  it('plan-next can insert phases when maxPhases is the string unlimited', () => {
    const state = planState({ maxPhases: 'unlimited' });
    state.definition.budget = loop._test.normalizeBudget(state.definition.budget);
    const inserted = loop.insertPlannedPhases(state, 1, threeRounds, { checkPromptFiles: false });
    assert.equal(inserted.ok, true, inserted.error);
    assert.equal(state.definition.phases.length, 5);
  });

  it('numeric maxPhases still blocks plan-next overflow', () => {
    const state = planState({ maxPhases: 3 });
    const inserted = loop.insertPlannedPhases(state, 1, threeRounds, { checkPromptFiles: false });
    assert.equal(inserted.ok, false);
    assert.match(inserted.error, /maxPhases exceeded/);
  });
});
