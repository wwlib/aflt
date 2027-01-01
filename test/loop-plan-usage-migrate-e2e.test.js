'use strict';

/**
 * QA5: legacy cwd stamp → by-out migration via real initLoop (stubbed engine).
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loopLib = require('../lib/loop');
const loopInit = require('../lib/loop-init');
const registry = require('../lib/registry');

function goodDraft(name) {
  return {
    name,
    project: name,
    cwd: '.',
    engine: 'cursor',
    model: 'auto',
    plannedPhaseGate: 'none',
    allow: { commit: true, merge: false, push: false },
    budget: { maxRuns: 30, maxHours: 4, maxPhases: 9 },
    phases: [
      {
        id: 'm0',
        promptFile: 'prompts/m0.md',
        force: true,
        maxFixAttempts: 3,
        onPass: 'commit',
        eval: { command: 'node --test && node scripts/eval.js --json' },
      },
      {
        id: 'm1',
        promptFile: 'prompts/m1.md',
        gate: 'approve',
        force: true,
        onPass: 'commit',
        eval: { command: 'node --test' },
      },
      {
        id: 'plan-next',
        type: 'plan-next',
        model: 'auto',
        promptFile: 'prompts/plan-next.md',
        maxFixAttempts: 2,
        onPass: 'none',
        force: true,
      },
    ],
  };
}

const PROMPTS = {
  'm0.md':
    'Build the test harness (node:test smoke test) and an eval script scripts/eval.js that prints {"overall": n}.',
  'm1.md': 'Build the first feature. Keep the tests green.',
  'plan-next.md': 'Plan improve rounds from the eval. Stop after 3 improve rounds.',
};

function turn(at, tokens) {
  return {
    at,
    engine: 'cursor',
    source: 'headless-run',
    chatId: 'c',
    usage: {
      accuracy: 'reported',
      source: 'cursor-result',
      cli: 'cursor',
      model: 'auto',
      totalInput: tokens - 10,
      outputTokens: 10,
      totalTokens: tokens,
    },
  };
}

function writeTurns(home, id, list) {
  fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
  fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
}

function writeDraft(cwd, draft, outRel) {
  const defDir = path.dirname(path.join(cwd, outRel));
  fs.mkdirSync(path.join(defDir, 'prompts'), { recursive: true });
  for (const [f, text] of Object.entries(PROMPTS)) fs.writeFileSync(path.join(defDir, 'prompts', f), text);
  fs.mkdirSync(path.join(cwd, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'test'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'scripts', 'eval.js'), 'console.log(JSON.stringify({ overall: 1 }));\n');
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(cwd, 'test', 'smoke.test.js'), "require('node:test'); require('node:assert');\n");
  fs.writeFileSync(path.join(cwd, outRel), JSON.stringify(draft, null, 2) + '\n');
}

/** Main-branch style: one loop-init/<cwd-hash>.json per project folder. */
function writeMainStyleLegacyCwdStamp(home, cwd, { out, sessionId, fingerprint }) {
  const stampFile = loopInit.loopInitStampPath(cwd, { home });
  loopInit.writeLoopInitStamp(stampFile, {
    fingerprint: fingerprint || 'legacy-main-fp',
    out: path.resolve(out),
    sessionId,
  });
}

describe('#185 legacy stamp migration via initLoop', () => {
  let tmp;
  let home;
  let cwd;
  const prev = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-migrate-e2e-'));
    home = path.join(tmp, 'fleet');
    cwd = path.join(tmp, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# demo\n\nTiny CLI.\n');
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# agents\n');
    fs.writeFileSync(path.join(cwd, '.agentfleet.json'), JSON.stringify({ project: 'shared' }) + '\n');
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions: [] }, null, 2));
    for (const k of ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_TEST_HERMETIC', 'AFLT_HOME_INTERNAL']) prev[k] = process.env[k];
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = home;
    process.env.AGENTFLEET_TEST_HERMETIC = '1';
    process.env.AFLT_HOME_INTERNAL = '1';
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  function opts() {
    return {
      home,
      env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: home, AFLT_HOME_INTERNAL: '1' },
    };
  }

  it('(1) pre-upgrade legacy a, then initLoop a-2: a keeps 2000 and a-2 gets only its delta', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-a-2.json';
    const sess = 'sess-upgrade-1';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    registry.add(
      {
        id: sess,
        title: 'loop-init-shared',
        chatId: 'ch',
        cwd,
        engine: 'cursor',
        status: 'done',
        tags: ['loop', 'loop-init-shared', 'loop-phase'],
      },
      { env: { AGENTFLEET_HOME: home } }
    );
    writeTurns(home, sess, [turn('2026-01-01T09:00:00.000Z', 2000)]);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

    let draftCall = 0;
    const runAgent = async () => {
      draftCall += 1;
      writeDraft(cwd, goodDraft('loop-a-2'), outB);
      writeTurns(home, sess, [
        turn('2026-01-01T09:00:00.000Z', 2000),
        turn('2026-01-01T10:00:00.000Z', 4000),
      ]);
      return { code: 0, stdout: '', sessionId: sess };
    };

    const initB = await loopInit.initLoop({
      cwd,
      home,
      out: outB,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent,
    });
    assert.equal(initB.ok, true, (initB.errors || []).join('; '));

    const o = opts();
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-a', definitionPath: path.join(cwd, outA), definition: { name: 'loop-a', cwd, phases: [] } },
        o
      ),
      { totalTokens: 2000, runs: 1, accuracy: 'reported', sessionIds: [sess] }
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-a-2', definitionPath: path.join(cwd, outB), definition: { name: 'loop-a-2', cwd, phases: [] } },
        o
      ),
      { totalTokens: 4000, runs: 1, accuracy: 'reported', sessionIds: [sess] }
    );
  });

  it('(2) two legacy loops a and b then initLoop c: both keep usage (session reconstruction)', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-b.json';
    const outC = '.agentfleet/loop-c.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    writeDraft(cwd, goodDraft('loop-b'), outB);
    fs.writeFileSync(path.join(cwd, '.agentfleet', 'manual.json'), '{}\n');

    const sessA = 'sess-a';
    const sessB = 'sess-b';
    registry.add(
      {
        id: sessA,
        title: 'loop-init-loop-a',
        chatId: 'ch-a',
        cwd,
        engine: 'cursor',
        status: 'done',
        tags: ['loop', 'loop-init-loop-a', 'loop-phase'],
      },
      { env: { AGENTFLEET_HOME: home } }
    );
    registry.add(
      {
        id: sessB,
        title: 'loop-init-loop-b',
        chatId: 'ch-b',
        cwd,
        engine: 'cursor',
        status: 'done',
        tags: ['loop', 'loop-init-loop-b', 'loop-phase'],
      },
      { env: { AGENTFLEET_HOME: home } }
    );
    writeTurns(home, sessA, [turn('2026-01-01T08:00:00.000Z', 2000)]);
    writeTurns(home, sessB, [turn('2026-01-01T08:30:00.000Z', 3000)]);

    // Main-branch cwd stamp only remembers the last loop file (b).
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outB), sessionId: sessB });

    const runAgent = async () => {
      writeDraft(cwd, goodDraft('loop-c'), outC);
      return { code: 0, stdout: '', sessionId: 'sess-new-c' };
    };

    const initC = await loopInit.initLoop({
      cwd,
      home,
      out: outC,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent: async () => {
        registry.add(
          {
            id: 'sess-new-c',
            title: 'loop-init-shared',
            chatId: 'ch-c',
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', 'loop-init-shared', 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
        writeTurns(home, 'sess-new-c', [turn('2026-01-01T11:00:00.000Z', 500)]);
        return runAgent();
      },
    });
    assert.equal(initC.ok, true);

    const o = opts();
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-a', definitionPath: path.join(cwd, outA), definition: { name: 'loop-a', cwd, phases: [] } },
        o
      ),
      { totalTokens: 2000, runs: 1, accuracy: 'reported', sessionIds: [sessA] }
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-b', definitionPath: path.join(cwd, outB), definition: { name: 'loop-b', cwd, phases: [] } },
        o
      ),
      { totalTokens: 3000, runs: 1, accuracy: 'reported', sessionIds: [sessB] }
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-c', definitionPath: path.join(cwd, outC), definition: { name: 'loop-c', cwd, phases: [] } },
        o
      ),
      { totalTokens: 500, runs: 1, accuracy: 'reported', sessionIds: ['sess-new-c'] }
    );
  });

  it('(3) manual loop stays null after legacy migration and new draft', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outC = '.agentfleet/loop-c.json';
    const outManual = '.agentfleet/manual.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    fs.writeFileSync(path.join(cwd, outManual), '{}\n');

    registry.add(
      {
        id: 'sess-m',
        title: 'loop-init-loop-a',
        chatId: 'ch',
        cwd,
        engine: 'cursor',
        status: 'done',
        tags: ['loop', 'loop-init-loop-a', 'loop-phase'],
      },
      { env: { AGENTFLEET_HOME: home } }
    );
    writeTurns(home, 'sess-m', [turn('2026-01-01T08:00:00.000Z', 111)]);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: 'sess-m' });

    await loopInit.initLoop({
      cwd,
      home,
      out: outC,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent: async () => {
        writeDraft(cwd, goodDraft('loop-c'), outC);
        registry.add(
          {
            id: 'sess-c',
            title: 'loop-init-shared',
            chatId: 'ch2',
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', 'loop-init-shared', 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
        writeTurns(home, 'sess-c', [turn('2026-01-01T09:00:00.000Z', 222)]);
        return { code: 0, stdout: '', sessionId: 'sess-c' };
      },
    });

    const o = opts();
    assert.equal(
      loopLib.loopPlanUsage(
        { name: 'manual', definitionPath: path.join(cwd, outManual), definition: { name: 'manual', cwd, phases: [] } },
        o
      ),
      null
    );
  });
});