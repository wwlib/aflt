'use strict';

/**
 * End-to-end #185 plan-draft mapping via real initLoop (engine stubbed).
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

describe('#185 initLoop writes per-out plan draft mappings', () => {
  let tmp;
  let home;
  let cwd;
  const prev = {};

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-init-e2e-'));
    home = path.join(tmp, 'fleet');
    cwd = path.join(tmp, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# demo\n\nTiny CLI.\n');
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# agents\n');
    fs.writeFileSync(path.join(cwd, '.agentfleet.json'), JSON.stringify({ project: 'shared' }) + '\n');
    for (const k of ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_TEST_HERMETIC', 'AFLT_HOME_INTERNAL']) prev[k] = process.env[k];
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = home;
    process.env.AGENTFLEET_TEST_HERMETIC = '1';
    process.env.AFLT_HOME_INTERNAL = '1';
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions: [] }, null, 2));
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  function opts(extra = {}) {
    return {
      home,
      env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: home, AFLT_HOME_INTERNAL: '1' },
      ...extra,
    };
  }

  function projectInitSessionTitle() {
    const cfg = loopInit.readProjectConfig(cwd);
    const projectName = cfg.project || cfg.name || path.basename(cwd);
    return `loop-init-${loopInit.slugName(projectName)}`;
  }

  function makeRunAgent(sessionId, tokens, loopName, outRel) {
    let registryDone = false;
    const initTitle = projectInitSessionTitle();
    return async () => {
      writeDraft(cwd, goodDraft(loopName), outRel);
      if (!registryDone) {
        registryDone = true;
        registry.add(
          {
            id: sessionId,
            title: initTitle,
            chatId: `chat-${sessionId}`,
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', initTitle, 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
        writeTurns(home, sessionId, [turn('2026-01-01T10:00:00.000Z', tokens)]);
      }
      return { code: 0, stdout: '', sessionId };
    };
  }

  it('drafts loop-a then loop-a-2 in the same folder: each loop status sees only its plan usage', async () => {
    const sharedId = 'sess-shared-ab';
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-a-2.json';
    const initTitle = projectInitSessionTitle();
    let turnList = [];
    let draftCall = 0;
    const runAgent = async () => {
      draftCall += 1;
      const isA = draftCall === 1;
      const loopName = isA ? 'loop-a' : 'loop-a-2';
      const outRel = isA ? outA : outB;
      writeDraft(cwd, goodDraft(loopName), outRel);
      const tokens = 2000;
      turnList.push(turn(isA ? '2026-01-01T10:00:00.000Z' : '2026-01-01T11:00:00.000Z', tokens));
      if (turnList.length === 1) {
        registry.add(
          {
            id: sharedId,
            title: initTitle,
            chatId: 'chat-shared',
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', initTitle, 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
      }
      writeTurns(home, sharedId, turnList);
      return { code: 0, stdout: '', sessionId: sharedId };
    };

    const initA = await loopInit.initLoop({
      cwd,
      home,
      out: outA,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent,
    });
    assert.equal(initA.ok, true, (initA.errors || []).join('; '));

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
    const stateA = {
      name: 'loop-a',
      definitionPath: path.join(cwd, outA),
      definition: { name: 'loop-a', cwd, phases: [] },
    };
    const stateB = {
      name: 'loop-a-2',
      definitionPath: path.join(cwd, outB),
      definition: { name: 'loop-a-2', cwd, phases: [] },
    };
    assert.deepEqual(loopLib.loopPlanUsage(stateA, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sharedId],
    });
    assert.deepEqual(loopLib.loopPlanUsage(stateB, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sharedId],
    });
  });

  it('reused init session credits each loop only its usage delta', async () => {
    const sharedId = 'sess-shared';
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-a-2.json';
    let draftCall = 0;
    let registryDone = false;
    const runAgent = async () => {
      draftCall += 1;
      const loopName = draftCall === 1 ? 'loop-a' : 'loop-a-2';
      const outRel = draftCall === 1 ? outA : outB;
      writeDraft(cwd, goodDraft(loopName), outRel);
      if (!registryDone) {
        registryDone = true;
        registry.add(
          {
            id: sharedId,
            title: 'loop-init-shared',
            chatId: `chat-${sharedId}`,
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', 'loop-init-shared', 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
      }
      if (draftCall === 1) {
        writeTurns(home, sharedId, [turn('2026-01-01T10:00:00.000Z', 2000)]);
      } else {
        writeTurns(home, sharedId, [
          turn('2026-01-01T10:00:00.000Z', 2000),
          turn('2026-01-01T10:05:00.000Z', 4000),
        ]);
      }
      return { code: 0, stdout: '', sessionId: sharedId };
    };

    const initA = await loopInit.initLoop({
      cwd,
      home,
      out: outA,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent,
    });
    assert.equal(initA.ok, true, (initA.errors || []).join('; '));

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
    assert.deepEqual(loopLib.loopPlanUsage(
      { name: 'loop-a', definitionPath: path.join(cwd, outA), definition: { name: 'loop-a', cwd, phases: [] } },
      o
    ), { totalTokens: 2000, runs: 1, accuracy: 'reported', sessionIds: [sharedId] });
    assert.deepEqual(loopLib.loopPlanUsage(
      { name: 'loop-a-2', definitionPath: path.join(cwd, outB), definition: { name: 'loop-a-2', cwd, phases: [] } },
      o
    ), { totalTokens: 4000, runs: 1, accuracy: 'reported', sessionIds: [sharedId] });
  });

  it('failed and aborted drafts do not inflate the next successful draft usage', async () => {
    const sharedId = 'sess-shared-fail';
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-a-2.json';
    let draftCall = 0;
    let registryDone = false;
    const runAgent = async () => {
      draftCall += 1;
      if (draftCall === 1) {
        writeDraft(cwd, goodDraft('loop-a'), outA);
        if (!registryDone) {
          registryDone = true;
          registry.add(
            {
              id: sharedId,
              title: 'loop-init-shared',
              chatId: `chat-${sharedId}`,
              cwd,
              engine: 'cursor',
              status: 'done',
              tags: ['loop', 'loop-init-shared', 'loop-phase'],
            },
            { env: { AGENTFLEET_HOME: home } }
          );
        }
        writeTurns(home, sharedId, [turn('2026-01-01T10:00:00.000Z', 2000)]);
        return { code: 0, stdout: '', sessionId: sharedId };
      }
      if (draftCall === 2) {
        writeTurns(home, sharedId, [
          turn('2026-01-01T10:00:00.000Z', 2000),
          turn('2026-01-01T10:02:00.000Z', 700),
        ]);
        return { code: 1, stdout: '', sessionId: sharedId };
      }
      if (draftCall === 3) {
        writeTurns(home, sharedId, [
          turn('2026-01-01T10:00:00.000Z', 2000),
          turn('2026-01-01T10:02:00.000Z', 700),
          turn('2026-01-01T10:03:00.000Z', 900),
        ]);
        throw new Error('aborted draft');
      }
      writeDraft(cwd, goodDraft('loop-a-2'), outB);
      writeTurns(home, sharedId, [
        turn('2026-01-01T10:00:00.000Z', 2000),
        turn('2026-01-01T10:02:00.000Z', 700),
        turn('2026-01-01T10:03:00.000Z', 900),
        turn('2026-01-01T10:05:00.000Z', 4000),
      ]);
      return { code: 0, stdout: '', sessionId: sharedId };
    };

    assert.equal(
      (await loopInit.initLoop({ cwd, home, out: outA, engine: 'cursor', model: 'auto', noCheck: true, dashboard: false, runAgent })).ok,
      true
    );
    assert.equal(
      (await loopInit.initLoop({ cwd, home, out: '.agentfleet/bad.json', engine: 'cursor', model: 'auto', noCheck: true, force: true, dashboard: false, runAgent })).ok,
      false
    );
    await assert.rejects(
      loopInit.initLoop({
        cwd,
        home,
        out: '.agentfleet/bad2.json',
        engine: 'cursor',
        model: 'auto',
        noCheck: true,
        force: true,
        dashboard: false,
        runAgent,
      })
    );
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
      { totalTokens: 2000, runs: 1, accuracy: 'reported', sessionIds: [sharedId] }
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-a-2', definitionPath: path.join(cwd, outB), definition: { name: 'loop-a-2', cwd, phases: [] } },
        o
      ),
      { totalTokens: 4000, runs: 1, accuracy: 'reported', sessionIds: [sharedId] }
    );
  });

  it('redrafting the same out under a new loop name does not credit the old loop', async () => {
    const outRel = '.agentfleet/loop.json';
    const outAbs = path.join(cwd, outRel);
    const sharedId = 'sess-redraft';
    const initTitle = projectInitSessionTitle();
    let draftCall = 0;
    const runAgent = async () => {
      draftCall += 1;
      const loopName = draftCall === 1 ? 'loop-a' : 'loop-renamed';
      writeDraft(cwd, goodDraft(loopName), outRel);
      if (draftCall === 1) {
        registry.add(
          {
            id: sharedId,
            title: initTitle,
            chatId: 'chat-redraft',
            cwd,
            engine: 'cursor',
            status: 'done',
            tags: ['loop', initTitle, 'loop-phase'],
          },
          { env: { AGENTFLEET_HOME: home } }
        );
        writeTurns(home, sharedId, [turn('2026-01-01T10:00:00.000Z', 111)]);
      } else {
        writeTurns(home, sharedId, [
          turn('2026-01-01T10:00:00.000Z', 111),
          turn('2026-01-01T10:05:00.000Z', 111),
        ]);
      }
      return { code: 0, stdout: '', sessionId: sharedId };
    };

    const first = await loopInit.initLoop({
      cwd,
      home,
      out: outRel,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent,
    });
    assert.equal(first.ok, true);

    fs.appendFileSync(path.join(cwd, 'SPEC.md'), '\nExtra scope.\n');
    const second = await loopInit.initLoop({
      cwd,
      home,
      out: outRel,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      force: true,
      dashboard: false,
      runAgent,
    });
    assert.equal(second.ok, true);

    const o = opts();
    const oldState = {
      name: 'loop-a',
      definitionPath: outAbs,
      definition: { name: 'loop-a', cwd, phases: [] },
    };
    const newState = {
      name: 'loop-renamed',
      definitionPath: outAbs,
      definition: { name: 'loop-renamed', cwd, phases: [] },
    };
    assert.equal(loopLib.loopPlanUsage(oldState, o), null);
    assert.deepEqual(loopLib.loopPlanUsage(newState, o), {
      totalTokens: 111,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sharedId],
    });
  });

  it('planUsage resolves the loops/definitions copy from loop init', async () => {
    const outRel = '.agentfleet/loop.json';
    const init = await loopInit.initLoop({
      cwd,
      home,
      out: outRel,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: true,
      runAgent: makeRunAgent('sess-dash', 3333, 'dash-loop', outRel),
    });
    assert.equal(init.ok, true);
    assert.ok(init.dashboardCopy, init);

    const defCopy = init.dashboardCopy;
    assert.ok(fs.existsSync(defCopy));

    const o = opts();
    const fromProject = {
      name: 'dash-loop',
      definitionPath: path.join(cwd, outRel),
      definition: { name: 'dash-loop', cwd, phases: [] },
    };
    const fromCopy = {
      name: 'dash-loop',
      definitionPath: defCopy,
      definition: { name: 'dash-loop', cwd, phases: [] },
    };
    const expected = { totalTokens: 3333, runs: 1, accuracy: 'reported', sessionIds: ['sess-dash'] };
    assert.deepEqual(loopLib.loopPlanUsage(fromProject, o), expected);
    assert.deepEqual(loopLib.loopPlanUsage(fromCopy, o), expected);
  });
});