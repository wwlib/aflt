'use strict';

/**
 * Optional per-phase title (short human label) + display helpers.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loop = require('../lib/loop');
const { formatPhaseDisplayLabel } = require('../lib/loop-phase-label');
const ui = require('../templates/dashboard/dashboard.js');

function basePhase(extra = {}) {
  return {
    id: 'm3',
    prompt: 'Do the work.',
    eval: { command: ['true'], exitCode: 0 },
    maxFixAttempts: 1,
    onPass: 'none',
    ...extra,
  };
}

function baseDef(phaseExtra = {}, defExtra = {}) {
  return {
    name: 'title-loop',
    cwd: process.cwd(),
    engine: 'cursor',
    allow: { commit: false, merge: false, push: false },
    budget: { maxRuns: 5, maxHours: 1, maxPhases: 5 },
    phases: [basePhase(phaseExtra)],
    ...defExtra,
  };
}

describe('formatPhaseDisplayLabel (plain)', () => {
  it('formats id alone, id · title, and empty id fallback', () => {
    assert.equal(formatPhaseDisplayLabel('m3', null), 'm3');
    assert.equal(formatPhaseDisplayLabel('m3', undefined), 'm3');
    assert.equal(formatPhaseDisplayLabel('m3', '  '), 'm3');
    assert.equal(formatPhaseDisplayLabel('m3', 'NPCs and dialog'), 'm3 · NPCs and dialog');
    assert.equal(formatPhaseDisplayLabel('m3', '  NPCs and dialog  '), 'm3 · NPCs and dialog');
    assert.equal(formatPhaseDisplayLabel(null, 'X'), 'phase · X');
    assert.equal(formatPhaseDisplayLabel('', null), 'phase');
  });
});

describe('formatPhaseDisplayLabelHtml', () => {
  it('with title, without title, and HTML escaping', () => {
    assert.equal(ui.formatPhaseDisplayLabelHtml({ id: 'm3' }), 'm3');
    assert.equal(
      ui.formatPhaseDisplayLabelHtml({ id: 'm3', title: 'NPCs and dialog' }),
      'm3 · NPCs and dialog'
    );
    assert.match(
      ui.formatPhaseDisplayLabelHtml({
        id: 'm<script>',
        title: 'A & B <C>',
      }),
      /m&lt;script&gt; · A &amp; B &lt;C&gt;/
    );
    const withAcc = ui.formatPhaseDisplayLabelHtml({
      id: 'm3',
      title: 'NPCs',
      acceptance: 'Talk to all NPCs <ok>',
    });
    assert.match(withAcc, /title="Talk to all NPCs &lt;ok&gt;"/);
    assert.match(withAcc, /m3 · NPCs/);
  });
});

describe('per-phase title normalization', () => {
  it('keeps a non-empty trimmed title; omits when absent', () => {
    const ok = loop.validateDefinition(baseDef({ title: '  NPCs and dialog  ' }), {
      checkCwd: false,
    });
    assert.equal(ok.ok, true, (ok.errors || []).join('; '));
    assert.equal(ok.definition.phases[0].title, 'NPCs and dialog');
    assert.equal(Object.prototype.hasOwnProperty.call(ok.definition.phases[0], 'title'), true);

    const absent = loop.validateDefinition(baseDef({}), { checkCwd: false });
    assert.equal(absent.ok, true, (absent.errors || []).join('; '));
    assert.equal(absent.definition.phases[0].title, undefined);
    assert.equal(
      Object.prototype.hasOwnProperty.call(absent.definition.phases[0], 'title'),
      false
    );
  });

  it('rejects empty, whitespace-only, non-string, and too-long titles', () => {
    const empty = loop.validateDefinition(baseDef({ title: '' }), { checkCwd: false });
    assert.equal(empty.ok, false);
    assert.ok(
      (empty.errors || []).some((e) => /title must be a non-empty string/.test(e)),
      (empty.errors || []).join('; ')
    );

    const ws = loop.validateDefinition(baseDef({ title: '   ' }), { checkCwd: false });
    assert.equal(ws.ok, false);
    assert.ok((ws.errors || []).some((e) => /title must be a non-empty string/.test(e)));

    const nonString = loop.validateDefinition(baseDef({ title: 42 }), { checkCwd: false });
    assert.equal(nonString.ok, false);
    assert.ok((nonString.errors || []).some((e) => /title must be a non-empty string/.test(e)));

    const tooLong = loop.validateDefinition(
      baseDef({ title: 'x'.repeat(loop.PHASE_TITLE_MAX + 1) }),
      { checkCwd: false }
    );
    assert.equal(tooLong.ok, false);
    assert.ok((tooLong.errors || []).some((e) => /exceeds/.test(e)));
  });

  it('status / dry-run / pipeline / dashboard expose title', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-ptitle-'));
    const prevHome = process.env.AGENTFLEET_HOME;
    process.env.AGENTFLEET_HOME = home;
    process.env.AGENTFLEET_TEST_HERMETIC = '1';
    try {
      const validated = loop.validateDefinition(
        baseDef({ title: 'NPCs and dialog', acceptance: 'All NPCs respond.' }),
        { checkCwd: false }
      );
      assert.equal(validated.ok, true, (validated.errors || []).join('; '));

      const plan = loop.planDryRun(validated.definition, null);
      assert.equal(plan.phases[0].title, 'NPCs and dialog');

      const state = loop.createInitialState(validated.definition);
      loop.saveState(state);
      const report = loop.statusReport('title-loop');
      assert.equal(report.ok, true);
      assert.equal(report.phaseTitle, 'NPCs and dialog');
      assert.equal(report.definition.phases[0].title, 'NPCs and dialog');
      assert.equal(report.pipeline[0].title, 'NPCs and dialog');

      const cards = ui.renderLoopPhaseCards(report.pipeline);
      assert.match(cards, /m3 · NPCs and dialog/);
      assert.match(cards, /title="All NPCs respond\."/);

      const tree = ui.renderLoopPhaseTree(report);
      assert.match(tree, /m3 · NPCs and dialog/);

      assert.equal(
        ui.formatLoopPhaseLabel({
          status: 'running',
          phaseId: 'm3',
          phaseTitle: 'NPCs and dialog',
        }),
        'm3 · NPCs and dialog'
      );
      assert.equal(
        ui.formatLoopPhaseLabel({ status: 'running', phaseId: 'm3' }),
        'm3'
      );
      assert.equal(
        ui.formatLoopPhaseLabel({
          status: 'failed',
          lastPhaseId: 'm3',
          phaseTitle: 'NPCs and dialog',
        }),
        'm3 · NPCs and dialog (last)'
      );
    } finally {
      if (prevHome == null) delete process.env.AGENTFLEET_HOME;
      else process.env.AGENTFLEET_HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('planned phases may carry title', () => {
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
          title: 'Polish dialog',
          prompt: 'Improve something small.',
          eval: { command: ['true'], exitCode: 0 },
          maxFixAttempts: 1,
          onPass: 'none',
        },
      ],
      { checkPromptFiles: false }
    );
    assert.equal(inserted.ok, true, inserted.error);
    const improve = state.definition.phases.find((p) => p.id === 'improve-r1');
    assert.equal(improve.title, 'Polish dialog');
  });

  it('plan-next schema documents title', () => {
    const prompt = loop.buildPlanNextPrompt(
      {
        name: 'title-loop',
        definition: { name: 'title-loop', goal: 'Ship', acceptance: 'Done' },
        history: [],
      },
      { id: 'plan-next', type: 'plan-next' },
      '/tmp/plan-next.json'
    );
    assert.match(prompt, /"title": "optional short human label/);
  });
});
