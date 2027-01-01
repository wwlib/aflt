'use strict';

/**
 * QA5/6: legacy cwd stamp → by-out migration via real initLoop (stubbed engine).
 * Init sessions use main's project-scoped title: loop-init-<slug(project)>.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loopLib = require('../lib/loop');
const loopInit = require('../lib/loop-init');
const registry = require('../lib/registry');

const PROJECT = 'shared';

function projectInitSessionTitle(cwd) {
  const cfg = loopInit.readProjectConfig(cwd);
  const projectName = cfg.project || cfg.name || path.basename(cwd);
  return `loop-init-${loopInit.slugName(projectName)}`;
}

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

function snapshotLoopInitTree(home) {
  const root = path.join(home, 'loop-init');
  if (!fs.existsSync(root)) return [];
  const files = [];
  const walk = (dir, prefix) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (fs.statSync(full).isDirectory()) walk(full, rel);
      else files.push(rel);
    }
  };
  walk(root, '');
  return files;
}

function registerMainStyleInitSession(home, cwd, sessionId, tokens) {
  const title = projectInitSessionTitle(cwd);
  registry.add(
    {
      id: sessionId,
      title,
      chatId: `chat-${sessionId}`,
      cwd,
      engine: 'cursor',
      status: 'done',
      tags: ['loop', title, 'loop-phase'],
    },
    { env: { AGENTFLEET_HOME: home } }
  );
  if (tokens != null) writeTurns(home, sessionId, Array.isArray(tokens) ? tokens : [turn('2026-01-01T09:00:00.000Z', tokens)]);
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
    fs.writeFileSync(path.join(cwd, '.agentfleet.json'), JSON.stringify({ project: PROJECT }) + '\n');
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

  it('(1) pre-upgrade legacy a with project init session, then initLoop a-2: a keeps 2000 and a-2 gets only its delta', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-a-2.json';
    const sess = 'sess-upgrade-1';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    registerMainStyleInitSession(home, cwd, sess, 2000);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

    const runAgent = async () => {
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

  it('(2) two legacy loops a and b, stamp remembers b only: b keeps usage, a is null (unrecoverable on main)', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-b.json';
    const outC = '.agentfleet/loop-c.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    writeDraft(cwd, goodDraft('loop-b'), outB);

    const sess = 'sess-project-shared';
    registerMainStyleInitSession(home, cwd, sess, [turn('2026-01-01T08:30:00.000Z', 5000)]);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outB), sessionId: sess });

    const initC = await loopInit.initLoop({
      cwd,
      home,
      out: outC,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent: async () => {
        writeDraft(cwd, goodDraft('loop-c'), outC);
        writeTurns(home, sess, [
          turn('2026-01-01T08:30:00.000Z', 5000),
          turn('2026-01-01T11:00:00.000Z', 500),
        ]);
        return { code: 0, stdout: '', sessionId: sess };
      },
    });
    assert.equal(initC.ok, true);

    const o = opts();
    assert.equal(
      loopLib.loopPlanUsage(
        { name: 'loop-a', definitionPath: path.join(cwd, outA), definition: { name: 'loop-a', cwd, phases: [] } },
        o
      ),
      null
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-b', definitionPath: path.join(cwd, outB), definition: { name: 'loop-b', cwd, phases: [] } },
        o
      ),
      { totalTokens: 5000, runs: 1, accuracy: 'reported', sessionIds: [sess] }
    );
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-c', definitionPath: path.join(cwd, outC), definition: { name: 'loop-c', cwd, phases: [] } },
        o
      ),
      { totalTokens: 500, runs: 1, accuracy: 'reported', sessionIds: [sess] }
    );
  });

  it('(3) status-only loopPlanUsage does not migrate or null legacy stamp attribution for loop a', () => {
    const outA = '.agentfleet/loop-a.json';
    const outC = '.agentfleet/loop-c.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    const sess = 'sess-readonly';
    registerMainStyleInitSession(home, cwd, sess, 2000);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

    loopInit.recordPlanDraftMapping(
      {
        out: path.join(cwd, outC),
        loopName: 'loop-c',
        sessionId: sess,
        usage: { totalTokens: 900, turnCount: 1, accuracy: 'reported' },
        paths: [path.join(cwd, outC)],
        cwd,
      },
      { home }
    );

    const o = opts();
    const stateA = {
      name: 'loop-a',
      definitionPath: path.join(cwd, outA),
      definition: { name: 'loop-a', cwd, phases: [] },
    };
    assert.deepEqual(loopLib.loopPlanUsage(stateA, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sess],
    });
    assert.deepEqual(loopLib.loopPlanUsage(stateA, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sess],
    });
    const stampStill = loopInit.readLoopInitStamp(cwd, { home });
    assert.equal(planDraftRealpathOr(stampStill.out), planDraftRealpathOr(path.join(cwd, outA)));
  });

  it('ensureLegacyStampsMigrated skips stamp when the stamped definition file is missing', () => {
    writeMainStyleLegacyCwdStamp(home, cwd, {
      out: path.join(cwd, '.agentfleet', 'gone.json'),
      sessionId: 'sess-gone',
    });
    const { migrated } = loopInit.ensureLegacyStampsMigrated(cwd, { home });
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].skipped, true);
    assert.equal(migrated[0].reason, 'stamped-file-missing');
    assert.equal(fs.existsSync(path.join(home, 'loop-init', 'by-out')), false);
  });

  it('(3b) legacy loop from definitions copy: status read matches stamp without writing loop-init files', () => {
    const outA = '.agentfleet/loop-a.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    const sess = 'sess-copy-readonly';
    registerMainStyleInitSession(home, cwd, sess, 2000);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

    const copyPath = path.join(home, 'loops', 'definitions', 'loop-a.json');
    fs.mkdirSync(path.dirname(copyPath), { recursive: true });
    const draft = JSON.parse(fs.readFileSync(path.join(cwd, outA), 'utf8'));
    draft.cwd = cwd;
    fs.writeFileSync(copyPath, JSON.stringify(draft, null, 2) + '\n');

    const before = snapshotLoopInitTree(home);
    const o = opts();
    const state = {
      name: 'loop-a',
      definitionPath: copyPath,
      definition: { name: 'loop-a', cwd, phases: [] },
    };
    assert.deepEqual(loopLib.loopPlanUsage(state, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sess],
    });
    assert.deepEqual(snapshotLoopInitTree(home), before);
    assert.equal(loopInit.findPlanDraftMappingForDefinitionPath(copyPath, { home }), null);
  });

  it('(4) migrated legacy stamp records definitions copy path when the copy exists', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outB = '.agentfleet/loop-b.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    const sess = 'sess-def-copy';
    registerMainStyleInitSession(home, cwd, sess, 1500);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

    const copyPath = path.join(home, 'loops', 'definitions', 'loop-a.json');
    fs.mkdirSync(path.dirname(copyPath), { recursive: true });
    fs.copyFileSync(path.join(cwd, outA), copyPath);

    await loopInit.initLoop({
      cwd,
      home,
      out: outB,
      engine: 'cursor',
      model: 'auto',
      noCheck: true,
      dashboard: false,
      runAgent: async () => {
        writeDraft(cwd, goodDraft('loop-b'), outB);
        return { code: 0, stdout: '', sessionId: sess };
      },
    });

    const mapping = loopInit.findPlanDraftMappingForDefinitionPath(path.join(cwd, outA), { home });
    assert.ok(mapping);
    assert.ok(mapping.paths.includes(planDraftRealpathOr(copyPath)), mapping.paths);

    const o = opts();
    assert.deepEqual(
      loopLib.loopPlanUsage(
        { name: 'loop-a', definitionPath: copyPath, definition: { name: 'loop-a', cwd, phases: [] } },
        o
      ),
      { totalTokens: 1500, runs: 1, accuracy: 'reported', sessionIds: [sess] }
    );
  });

  it('(5) manual loop named like the project folder stays null after migration and new draft', async () => {
    const outA = '.agentfleet/loop-a.json';
    const outC = '.agentfleet/loop-c.json';
    const outManual = '.agentfleet/shared.json';
    writeDraft(cwd, goodDraft('loop-a'), outA);
    fs.writeFileSync(path.join(cwd, outManual), '{}\n');

    const sess = 'sess-manual';
    registerMainStyleInitSession(home, cwd, sess, 111);
    writeMainStyleLegacyCwdStamp(home, cwd, { out: path.join(cwd, outA), sessionId: sess });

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
        writeTurns(home, sess, [turn('2026-01-01T09:00:00.000Z', 111), turn('2026-01-01T10:00:00.000Z', 222)]);
        return { code: 0, stdout: '', sessionId: sess };
      },
    });

    const o = opts();
    assert.equal(
      loopLib.loopPlanUsage(
        {
          name: 'shared',
          definitionPath: path.join(cwd, outManual),
          definition: { name: 'shared', cwd, phases: [] },
        },
        o
      ),
      null
    );
  });
});

function planDraftRealpathOr(p) {
  const loopInit = require('../lib/loop-init');
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(String(p));
  }
}