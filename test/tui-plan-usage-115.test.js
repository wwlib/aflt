'use strict';

/**
 * #115: the live view's loop totals count the loop's own steps (what its
 * limits count); `aflt usage` also counts the `aflt loop init` plan-writing
 * runs. The live view now shows plan writing on its own line and the sum,
 * which matches `aflt usage`.
 */

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const fixture = require('../lib/interactive/live/fixture');
const { buildRows } = require('../lib/interactive/live/rows');
const detail = require('../lib/interactive/live/detail');
const loopLib = require('../lib/loop');
const modelUsage = require('../lib/model-usage');

const ctx = { formatTime: (iso) => fixture.utcTime(iso) };

function loopTexts(snap, name) {
  const row = buildRows(snap).find((r) => r.key === 'loop:quick-cli/' + name);
  return detail.loopDetail(row, ctx).lines.map((l) => l.text);
}

function snapshotWith(name, mutate) {
  const snap = fixture.fixtureSnapshot();
  const loop = snap.loops.loops.find((l) => l.name === name);
  mutate(loop);
  delete loop.diagnosis;
  loop.diagnosis = require('../lib/loop-diagnose').diagnoseLoop(loop, { space: loop.space });
  return snap;
}

describe('#115 live view: loop steps and plan writing', () => {
  it('without plan-writing usage the Limits line is unchanged', () => {
    const lines = loopTexts(fixture.fixtureSnapshot(), 'old-loop');
    assert.ok(lines.includes('Limits: none · 9k tokens · 2 runs'), lines.join('\n'));
    assert.ok(!lines.some((t) => t.startsWith('Plan writing:')));
  });

  it('with plan-writing usage: steps are labeled, plan writing has its own line, and the cost is the sum', () => {
    const snap = snapshotWith('old-loop', (l) => {
      l.status = 'completed';
      l.usage = { totalTokens: 360494, accuracy: 'reported' };
      l.budget = { ...l.budget, tokensUsed: 360494, runsUsed: 4 };
      l.runsUsed = 4;
      l.planUsage = { totalTokens: 148685, runs: 2, accuracy: 'reported', sessionIds: ['loop-init-x'] };
    });
    const lines = loopTexts(snap, 'old-loop');
    assert.ok(lines.includes('Limits: none · steps used 360k tokens · 4 runs'), lines.join('\n'));
    assert.ok(lines.includes('Plan writing: 149k tokens · 2 runs (aflt loop init; not counted in limits)'), lines.join('\n'));
    assert.ok(lines.some((t) => /^Cost( so far)?: 509k tokens · 6 runs in all, with plan writing$/.test(t)), lines.join('\n'));
  });
});

describe('#115 loopPlanUsage reads the loop-init session of the loop project', () => {
  let tmp;
  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = null;
  });

  function turn(at, tokens) {
    return {
      at,
      engine: 'cursor',
      source: 'headless-run',
      chatId: 'c',
      usage: { accuracy: 'reported', source: 'cursor-result', cli: 'cursor', model: 'auto', totalInput: tokens - 10, outputTokens: 10, totalTokens: tokens },
    };
  }

  function build() {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-'));
    const home = path.join(tmp, 'space');
    const demoCwd = path.join(tmp, 'demo');
    const otherCwd = path.join(tmp, 'other-proj');
    fs.mkdirSync(demoCwd, { recursive: true });
    fs.mkdirSync(otherCwd, { recursive: true });
    const s = (id, title, tags, cwd = demoCwd) => ({
      id,
      title,
      engine: 'cursor',
      project: 'demo',
      status: 'done',
      cwd,
      tags,
    });
    const sessions = [
      s('init', 'loop-init-demo', ['loop', 'loop-init-demo', 'loop-phase']),
      s('root', 'loop-demo', ['loop', 'demo', 'loop-root']),
      s('m0', 'loop-demo-m0', ['loop', 'demo', 'loop-phase']),
      s('other', 'loop-init-other', ['loop', 'loop-init-other', 'loop-phase'], otherCwd),
    ];
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions }, null, 2));
    const turns = {
      init: [turn('2026-12-13T22:50:00.000Z', 1000), turn('2026-12-13T22:52:00.000Z', 500)],
      m0: [turn('2026-12-13T22:55:00.000Z', 100), turn('2026-12-13T22:56:00.000Z', 200)],
      other: [turn('2026-12-13T22:57:00.000Z', 999)],
    };
    for (const [id, list] of Object.entries(turns)) {
      fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
      fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
    }
    const loopFile = path.join(demoCwd, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopFile), { recursive: true });
    fs.writeFileSync(loopFile, '{}\n');
    const hash = require('crypto').createHash('sha256').update(path.resolve(demoCwd)).digest('hex').slice(0, 16);
    fs.mkdirSync(path.join(home, 'loop-init'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'loop-init', `${hash}.json`),
      JSON.stringify({ sessionId: 'init', fingerprint: 'x', out: loopFile, at: '2026-01-01T00:00:00.000Z' }) + '\n'
    );
    const state = {
      name: 'demo',
      status: 'completed',
      definition: { name: 'demo', project: 'demo', cwd: demoCwd, phases: [] },
      definitionPath: loopFile,
      loopRootSessionId: 'root',
      phases: { m0: { sessionId: 'm0' } },
    };
    return { home, state };
  }

  it('counts only that session, and loop steps plus plan writing equal what aflt usage counts for them', () => {
    const { home, state } = build();
    const env = { ...process.env, HOME: tmp };
    const plan = loopLib.loopPlanUsage(state, { home, env });
    assert.deepEqual({ ...plan }, { totalTokens: 1500, runs: 2, accuracy: 'reported', sessionIds: ['init'] });
    const steps = loopLib.loopUsageTotals(state, { home, env });
    assert.equal(steps.totalTokens, 300);
    const records = modelUsage.collectUsageRecords({ homes: [{ space: 'demo', home }] }).filter((r) => r.sessionId !== 'other');
    assert.equal(records.length, 2 + plan.runs);
    assert.equal(records.reduce((n, r) => n + (r.tokens.total || 0), 0), steps.totalTokens + plan.totalTokens);
  });

  it('no loop-init session: null', () => {
    const { home, state } = build();
    const noInit = { ...state, definition: { name: 'solo', project: 'solo', phases: [] } };
    assert.equal(loopLib.loopPlanUsage(noInit, { home, env: { ...process.env, HOME: tmp } }), null);
  });
});
