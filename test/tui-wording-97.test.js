'use strict';

/**
 * Issue #97: live view wording and number formatting.
 * - finished / failed / stopped loops say "ran …" and "Cost: …", not "so far"
 * - a pending plan-next step reads "not started"; only a running one reads "planning next steps"
 * - run counts are pluralized ("1 run", "9 runs")
 * - token counts use one shared format (uppercase M for millions) in the live view,
 *   aflt usage and the dashboard
 * - the score after a passed step is labeled as the eval score it is
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const fixture = require('../lib/interactive/live/fixture');
const { buildRows } = require('../lib/interactive/live/rows');
const detail = require('../lib/interactive/live/detail');
const words = require('../lib/loop-status-words');
const usage = require('../lib/usage');
const dashboardUi = require('../templates/dashboard/dashboard.js');

const ctx = { formatTime: (iso) => fixture.utcTime(iso) };

/** Fixture snapshot with one loop changed by mutate(loop). */
function snapshotWith(name, mutate) {
  const snap = fixture.fixtureSnapshot();
  const loop = snap.loops.loops.find((l) => l.name === name);
  mutate(loop);
  delete loop.diagnosis;
  loop.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(loop, { space: loop.space });
  return snap;
}

function loopTexts(snap, name) {
  const row = buildRows(snap).find((r) => r.key === 'loop:quick-cli/' + name);
  return detail.loopDetail(row, ctx).lines.map((l) => l.text);
}

function phaseWord(snap, name, phaseId) {
  return buildRows(snap).find((r) => r.key === 'phase:quick-cli/' + name + ':' + phaseId).word;
}

describe('#97 so far only while the loop is not over', () => {
  it('a running loop keeps "so far"', () => {
    const lines = loopTexts(fixture.fixtureSnapshot(), 'quick-cli');
    assert.ok(lines.includes('Started 14:00 · 12m 0s so far'), lines.join('\n'));
    assert.ok(lines.includes('Cost so far: 41k tokens'), lines.join('\n'));
  });

  it('a finished loop says "ran …" and "Cost: …"', () => {
    const snap = snapshotWith('old-loop', (l) => {
      l.startedAt = '2026-12-05T09:55:00.000Z';
      l.usage = { totalTokens: 35400000 };
    });
    const lines = loopTexts(snap, 'old-loop');
    assert.ok(lines.includes('Started 09:55 · ran 5m 0s'), lines.join('\n'));
    assert.ok(lines.includes('Cost: 35.4M tokens'), lines.join('\n'));
    assert.ok(!lines.some((t) => /so far/.test(t) && !/calls so far/.test(t)), lines.join('\n'));
  });

  it('a finished loop without a start time says "Ran …"', () => {
    const lines = loopTexts(fixture.fixtureSnapshot(), 'old-loop');
    assert.ok(lines.includes('Ran 5m 0s'), lines.join('\n'));
  });

  for (const status of ['failed', 'stopped']) {
    it('a ' + status + ' loop does not say "so far"', () => {
      const snap = snapshotWith('old-loop', (l) => {
        l.status = status;
        l.startedAt = '2026-12-05T09:55:00.000Z';
        l.usage = { totalTokens: 9000 };
      });
      const lines = loopTexts(snap, 'old-loop');
      assert.ok(lines.includes('Started 09:55 · ran 5m 0s'), lines.join('\n'));
      assert.ok(lines.includes('Cost: 9k tokens'), lines.join('\n'));
    });
  }
});

describe('#97 plan-next wording', () => {
  it('a pending plan-next step reads "not started" in the list', () => {
    assert.equal(phaseWord(fixture.fixtureSnapshot(), 'quick-cli', 'plan-next'), 'not started');
    assert.equal(words.plainPhaseState('pending', { type: 'plan-next' }), 'not started');
    assert.equal(words.plainPhaseState(undefined, { type: 'plan-next' }), 'not started');
  });

  it('a running plan-next step reads "planning next steps"', () => {
    const snap = snapshotWith('quick-cli', (l) => {
      l.phaseId = 'plan-next';
      l.lastPhaseId = 'plan-next';
      for (const p of l.phases) {
        if (p.id === 'm1-count' || p.id === 'eval') p.status = 'passed';
        if (p.id === 'plan-next') p.status = 'running';
      }
    });
    assert.equal(phaseWord(snap, 'quick-cli', 'plan-next'), 'planning next steps');
    const lines = loopTexts(snap, 'quick-cli');
    assert.ok(lines.some((t) => /^Now: plan-next, planning next steps/.test(t)), lines.join('\n'));
  });
});

describe('#97 run counts are pluralized', () => {
  it('"1 run" and "9 runs" on the Limits line', () => {
    const one = snapshotWith('quick-cli', (l) => {
      l.runsUsed = 1;
      l.budget.runsUsed = 1;
    });
    assert.ok(loopTexts(one, 'quick-cli').includes('Limits: none · 41k tokens · 1 run'), loopTexts(one, 'quick-cli').join('\n'));
    assert.ok(loopTexts(fixture.fixtureSnapshot(), 'old-loop').includes('Limits: none · 9k tokens · 2 runs'));
  });

  it('a limit of one agent run reads "1 agent run"', () => {
    assert.equal(detail.limitsText({ maxRuns: 1 }), '1 agent run');
    assert.equal(detail.limitsText({ maxRuns: 3 }), '3 agent runs');
  });
});

describe('#97 one token format everywhere', () => {
  const cases = [
    [950, '950'],
    [12500, '12.5k'],
    [103000, '103k'],
    [1000000, '1M'],
    [6100000, '6.1M'],
    [35400000, '35.4M'],
  ];

  it('the live view and aflt usage print the same compact token count, with an uppercase M', () => {
    for (const [n, want] of cases) {
      assert.equal(usage.formatTokenCount(n), want, 'usage ' + n);
      assert.equal(detail.shortNumber(n), want, 'live view ' + n);
    }
  });

  it('the dashboard prints millions with an uppercase M too', () => {
    assert.match(dashboardUi.formatLoopUsage({ totalTokens: 6123738, turnCount: 9 }), /^6\.1M tok/);
    assert.match(dashboardUi.formatLoopRowUsage({ totalTokens: 9468307 }), /^9\.5M tok/);
    assert.match(dashboardUi.formatLoopUsage({ totalTokens: 4000000 }), /^4M tok/);
  });

  it('the live view Limits line shows millions like aflt usage', () => {
    const snap = snapshotWith('quick-cli', (l) => {
      l.usage = { totalTokens: 2230000 };
    });
    assert.ok(loopTexts(snap, 'quick-cli').includes('Limits: none · 2.2M tokens · 6 runs'), loopTexts(snap, 'quick-cli').join('\n'));
  });
});

describe('#97 the score shown is labeled as the eval score', () => {
  it('the loop detail says "(eval score N)" for the last passed step', () => {
    const snap = snapshotWith('quick-cli', (l) => {
      l.phases[0].evalScore = 20;
    });
    const lines = loopTexts(snap, 'quick-cli');
    assert.ok(lines.includes('Last: m0-init passed (eval score 20)'), lines.join('\n'));
  });

  it('no score is shown when the step recorded none', () => {
    const lines = loopTexts(fixture.fixtureSnapshot(), 'quick-cli');
    assert.ok(lines.includes('Last: m0-init passed'), lines.join('\n'));
  });

  it('the step detail labels its score "Eval score"', () => {
    const snap = snapshotWith('quick-cli', (l) => {
      l.phases[0].evalScore = 20;
    });
    const row = buildRows(snap).find((r) => r.key === 'phase:quick-cli/quick-cli:m0-init');
    const lines = detail.phaseDetail(row).lines.map((l) => l.text);
    assert.ok(lines.includes('Eval score: 20'), lines.join('\n'));
  });
});
