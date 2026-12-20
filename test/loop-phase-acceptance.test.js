'use strict';

/**
 * Per-phase acceptance / acceptanceCriteria (definition of done).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loop = require('../lib/loop');
const ui = require('../templates/dashboard/dashboard.js');

function basePhase(extra = {}) {
  return {
    id: 'm1',
    prompt: 'Do the work.',
    eval: { command: ['true'], exitCode: 0 },
    maxFixAttempts: 1,
    onPass: 'none',
    ...extra,
  };
}

function baseDef(phaseExtra = {}, defExtra = {}) {
  return {
    name: 'acc-loop',
    cwd: process.cwd(),
    engine: 'cursor',
    allow: { commit: false, merge: false, push: false },
    budget: { maxRuns: 5, maxHours: 1, maxPhases: 5 },
    phases: [basePhase(phaseExtra)],
    ...defExtra,
  };
}

describe('per-phase acceptance', () => {
  it('validate: string ok, alias ok, both-same ok', () => {
    const ok = loop.validateDefinition(baseDef({ acceptance: '  Tests green.  ' }), {
      checkCwd: false,
    });
    assert.equal(ok.ok, true, (ok.errors || []).join('; '));
    assert.equal(ok.definition.phases[0].acceptance, 'Tests green.');

    const alias = loop.validateDefinition(
      baseDef({ acceptanceCriteria: 'Alias works.' }),
      { checkCwd: false }
    );
    assert.equal(alias.ok, true, (alias.errors || []).join('; '));
    assert.equal(alias.definition.phases[0].acceptance, 'Alias works.');

    const both = loop.validateDefinition(
      baseDef({ acceptance: 'Same text', acceptanceCriteria: 'Same text' }),
      { checkCwd: false }
    );
    assert.equal(both.ok, true, (both.errors || []).join('; '));
    assert.equal(both.definition.phases[0].acceptance, 'Same text');
  });

  it('validate: both-differ, empty, non-string, too long are errors', () => {
    const differ = loop.validateDefinition(
      baseDef({ acceptance: 'A', acceptanceCriteria: 'B' }),
      { checkCwd: false }
    );
    assert.equal(differ.ok, false);
    assert.ok(
      (differ.errors || []).some((e) => /acceptance and acceptanceCriteria differ/.test(e)),
      (differ.errors || []).join('; ')
    );

    const empty = loop.validateDefinition(baseDef({ acceptance: '   ' }), { checkCwd: false });
    assert.equal(empty.ok, false);
    assert.ok(
      (empty.errors || []).some((e) => /acceptance must be a non-empty string/.test(e)),
      (empty.errors || []).join('; ')
    );

    const nonString = loop.validateDefinition(baseDef({ acceptance: 42 }), { checkCwd: false });
    assert.equal(nonString.ok, false);
    assert.ok(
      (nonString.errors || []).some((e) => /acceptance must be a non-empty string/.test(e)),
      (nonString.errors || []).join('; ')
    );

    const tooLong = loop.validateDefinition(
      baseDef({ acceptance: 'x'.repeat(loop.PHASE_ACCEPTANCE_MAX + 1) }),
      { checkCwd: false }
    );
    assert.equal(tooLong.ok, false);
    assert.ok(
      (tooLong.errors || []).some((e) => /exceeds/.test(e)),
      (tooLong.errors || []).join('; ')
    );
  });

  it('planned phases may carry acceptance', () => {
    const def = baseDef(
      {},
      {
        plannedPhaseGate: 'none',
        phases: [
          basePhase({ id: 'seed' }),
          {
            id: 'plan-next',
            type: 'plan-next',
            maxFixAttempts: 1,
            onPass: 'none',
            acceptance: 'Write done:true or next phases.',
          },
        ],
      }
    );
    const validated = loop.validateDefinition(def, { checkCwd: false });
    assert.equal(validated.ok, true, (validated.errors || []).join('; '));
    const state = loop.createInitialState(validated.definition);
    const inserted = loop.insertPlannedPhases(
      state,
      1,
      [
        {
          id: 'improve-r1',
          prompt: 'Improve something small.',
          acceptance: 'Score improves; onPass commit succeeds.',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 1,
          onPass: 'none',
        },
      ],
      { checkPromptFiles: false }
    );
    assert.equal(inserted.ok, true, inserted.error);
    const improve = state.definition.phases.find((p) => p.id === 'improve-r1');
    assert.equal(improve.acceptance, 'Score improves; onPass commit succeeds.');
  });

  it('run and fix prompts include the acceptance section', () => {
    const phase = {
      id: 'm1',
      prompt: 'Implement the feature.',
      acceptance: 'Suite green and onPass commit succeeds.',
    };
    const runPrompt = loop.resolvePhasePrompt(phase, { phases: [phase] });
    assert.match(runPrompt, /## Acceptance criteria \(definition of done for this phase\)/);
    assert.match(runPrompt, /Suite green and onPass commit succeeds\./);
    assert.match(runPrompt, /Do not commit, push, stash, reset/);
    assert.match(runPrompt, /Do not commit, push, or merge yourself/);

    const fix = loop.buildFixPrompt(phase, {
      code: 1,
      timedOut: false,
      stdout: 'fail',
      stderr: '',
    });
    assert.match(fix, /## Acceptance criteria \(definition of done for this phase\)/);
    assert.match(fix, /Suite green and onPass commit succeeds\./);

    const planFix = loop.buildPlanNextFixPrompt(
      { id: 'plan-next', type: 'plan-next', acceptance: 'Emit valid plan-next.json.' },
      '/tmp/plan-next.json',
      'invalid JSON',
      null
    );
    assert.match(planFix, /## Acceptance criteria \(definition of done for this phase\)/);
    assert.match(planFix, /Emit valid plan-next\.json\./);

    const planPrompt = loop.buildPlanNextPrompt(
      {
        name: 'acc-loop',
        definition: { name: 'acc-loop', goal: 'Ship', acceptance: 'Done' },
        history: [],
      },
      { id: 'plan-next', type: 'plan-next', acceptance: 'Planner writes done or phases.' },
      '/tmp/plan-next.json'
    );
    assert.match(planPrompt, /"acceptance": "optional human-readable definition of done/);
    assert.match(planPrompt, /Planner writes done or phases\./);
  });

  it('status / validate / dry-run / dashboard expose phase acceptance', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-pha-'));
    const prevHome = process.env.AGENTFLEET_HOME;
    process.env.AGENTFLEET_HOME = home;
    process.env.AGENTFLEET_TEST_HERMETIC = '1';
    try {
      const validated = loop.validateDefinition(
        baseDef({ acceptance: 'Phase done when tests pass and commit lands.' }),
        { checkCwd: false }
      );
      assert.equal(validated.ok, true, (validated.errors || []).join('; '));
      assert.equal(
        validated.definition.phases[0].acceptance,
        'Phase done when tests pass and commit lands.'
      );

      const plan = loop.planDryRun(validated.definition, null);
      assert.equal(plan.phases[0].acceptance, 'Phase done when tests pass and commit lands.');

      const state = loop.createInitialState(validated.definition);
      loop.saveState(state);
      const report = loop.statusReport('acc-loop');
      assert.equal(report.ok, true);
      assert.equal(
        report.definition.phases[0].acceptance,
        'Phase done when tests pass and commit lands.'
      );
      assert.equal(
        report.pipeline[0].acceptance,
        'Phase done when tests pass and commit lands.'
      );

      const html = ui.renderLoopPhaseCards(report.pipeline);
      assert.match(html, /loops-phase-acceptance/);
      assert.match(html, /Phase done when tests pass and commit lands\./);
    } finally {
      if (prevHome == null) delete process.env.AGENTFLEET_HOME;
      else process.env.AGENTFLEET_HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('hello-aflt examples validate with per-phase acceptance', () => {
    const seedJson = path.join(
      __dirname,
      '..',
      'examples',
      'loops',
      'hello-aflt',
      'seed',
      '.agentfleet',
      'loop.json'
    );
    const seededJson = path.join(
      __dirname,
      '..',
      'examples',
      'loops',
      'hello-aflt-seeded',
      'hello-aflt.json'
    );
    const seedRaw = JSON.parse(fs.readFileSync(seedJson, 'utf8'));
    for (const id of ['m0', 'm1', 'm2', 'm3', 'm4', 'm5a', 'plan-next']) {
      const p = seedRaw.phases.find((x) => x.id === id);
      assert.ok(p && typeof p.acceptance === 'string' && p.acceptance.trim(), id);
    }
    const seededRaw = JSON.parse(fs.readFileSync(seededJson, 'utf8'));
    for (const id of ['m0', 'm1', 'm2', 'm3', 'm4', 'm5a', 'plan-next']) {
      const p = seededRaw.phases.find((x) => x.id === id);
      assert.ok(p && typeof p.acceptance === 'string' && p.acceptance.trim(), id);
    }
  });
});
