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
    const s = (id, title, tags) => ({ id, title, engine: 'cursor', project: 'demo', status: 'done', cwd: '/tmp/demo', tags });
    const sessions = [
      s('init', 'loop-init-demo', ['loop', 'loop-init-demo', 'loop-phase']),
      s('root', 'loop-demo', ['loop', 'demo', 'loop-root']),
      s('m0', 'loop-demo-m0', ['loop', 'demo', 'loop-phase']),
      s('other', 'loop-init-other', ['loop', 'loop-init-other', 'loop-phase']),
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
    const state = {
      name: 'demo',
      status: 'completed',
      definition: { name: 'demo', project: 'demo', phases: [] },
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

describe('#185 loopPlanUsage with by-out record on the definition', () => {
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

  it('uses the by-out delta instead of title/tag session totals', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-byout-'));
    const home = path.join(tmp, 'space');
    const demoCwd = path.join(tmp, 'demo-proj');
    fs.mkdirSync(demoCwd, { recursive: true });
    const loopInit = require('../lib/loop-init');
    const defPath = path.join(demoCwd, loopInit.DEFAULT_OUT);
    fs.mkdirSync(path.dirname(defPath), { recursive: true });
    fs.writeFileSync(defPath, '{}\n');
    const initTitle = `loop-init-${require('../lib/util').normalizeProjectName('demo')}`;
    const sessions = [
      { id: 'init', title: initTitle, engine: 'cursor', project: 'demo', status: 'done', cwd: demoCwd, tags: ['loop', initTitle, 'loop-phase'] },
      { id: 'root', title: 'loop-demo', engine: 'cursor', project: 'demo', status: 'done', cwd: demoCwd, tags: ['loop', 'demo', 'loop-root'] },
    ];
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions }, null, 2));
    writeTurns(home, 'init', [turn('2026-01-01T10:00:00.000Z', 1000), turn('2026-01-01T10:01:00.000Z', 500)]);
    const env = { ...process.env, HOME: tmp };
    loopInit.recordPlanDraftMapping(
      {
        loopName: 'demo',
        out: defPath,
        cwd: demoCwd,
        sessionId: 'init',
        usage: { totalTokens: 800, turnCount: 1, accuracy: 'reported' },
      },
      { home, env }
    );
    const state = {
      name: 'demo',
      status: 'completed',
      definition: { name: 'demo', project: 'demo', cwd: demoCwd, phases: [] },
      loopRootSessionId: 'root',
    };
    const plan = loopLib.loopPlanUsage(state, { home, env });
    assert.deepEqual(plan, { totalTokens: 800, runs: 1, accuracy: 'reported', sessionIds: ['init'] });
  });

  function writeTurns(home, id, list) {
    fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
  }
});

describe('#185 title/tag fallback disabled once project is touched', () => {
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
      usage: { accuracy: 'reported', source: 'cursor-result', cli: 'cursor', model: 'auto', totalTokens: tokens },
    };
  }

  function session(id, title, cwd, tags) {
    return { id, title, engine: 'cursor', project: 'shared', status: 'done', cwd, tags };
  }

  function opts(home) {
    return { home, env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: home, AFLT_HOME_INTERNAL: '1' } };
  }

  function writeTurns(home, id, list) {
    fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
  }

  it('manual loop named like the project folder stays null when a legacy cwd stamp exists', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-fallback-off-'));
    const home = path.join(tmp, 'space');
    const sharedCwd = path.join(tmp, 'shared-proj');
    fs.mkdirSync(sharedCwd, { recursive: true });
    const loopInit = require('../lib/loop-init');
    const primaryOut = path.join(sharedCwd, '.agentfleet', 'primary.json');
    fs.mkdirSync(path.dirname(primaryOut), { recursive: true });
    fs.writeFileSync(primaryOut, '{}');
    const initTitle = `loop-init-${require('../lib/util').normalizeProjectName('shared-proj')}`;
    const initId = 'init-shared';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [session(initId, initTitle, sharedCwd, ['loop', initTitle, 'loop-phase'])],
      })
    );
    writeTurns(home, initId, [turn('2026-01-01T10:00:00.000Z', 9999)]);
    const stampOpts = opts(home);
    fs.mkdirSync(path.dirname(loopInit.loopInitStampPath(sharedCwd, stampOpts)), { recursive: true });
    fs.writeFileSync(
      loopInit.loopInitStampPath(sharedCwd, stampOpts),
      JSON.stringify({ sessionId: initId, fingerprint: 'x', out: primaryOut }) + '\n'
    );
    const manualState = {
      name: 'shared-proj',
      definitionPath: path.join(sharedCwd, '.agentfleet', 'manual.json'),
      definition: { name: 'shared-proj', project: 'shared-proj', cwd: sharedCwd, phases: [] },
    };
    assert.equal(loopLib.loopPlanUsage(manualState, stampOpts), null);
  });

  it('manual loop named like the project folder stays null when a by-out record exists for the project', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-fallback-byout-'));
    const home = path.join(tmp, 'space');
    const sharedCwd = path.join(tmp, 'shared-proj');
    fs.mkdirSync(sharedCwd, { recursive: true });
    const loopInit = require('../lib/loop-init');
    const out = path.join(sharedCwd, '.agentfleet', 'real-loop.json');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, '{}');
    const initTitle = `loop-init-${require('../lib/util').normalizeProjectName('shared-proj')}`;
    const initId = 'init-byout';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [session(initId, initTitle, sharedCwd, ['loop', initTitle, 'loop-phase'])],
      })
    );
    writeTurns(home, initId, [turn('2026-01-01T10:00:00.000Z', 8888)]);
    const stampOpts = opts(home);
    loopInit.recordPlanDraftMapping(
      { loopName: 'real-loop', out, cwd: sharedCwd, sessionId: initId, usage: { totalTokens: 100, turnCount: 1 } },
      stampOpts
    );
    const manualState = {
      name: 'shared-proj',
      definitionPath: path.join(sharedCwd, '.agentfleet', 'manual.json'),
      definition: { name: 'shared-proj', project: 'shared-proj', cwd: sharedCwd, phases: [] },
    };
    assert.equal(loopLib.loopPlanUsage(manualState, stampOpts), null);
  });
});