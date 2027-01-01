'use strict';

/**
 * #185: `planUsage` must belong to this loop only (loop definition / stamp `out`),
 * with cwd realpath matching and fleet `opts.home` isolation.
 */

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const loopLib = require('../lib/loop');
const loopInit = require('../lib/loop-init');

describe('#185 loopPlanUsage is scoped per loop', () => {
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

  function writeStamp(home, cwd, sessionId, outAbs, loopName) {
    const out = path.resolve(String(outAbs));
    const hash = crypto.createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
    const dir = path.join(home, 'loop-init');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${hash}.json`),
      JSON.stringify({
        sessionId,
        fingerprint: 'x',
        out,
        at: '2026-01-01T00:00:00.000Z',
      }) + '\n'
    );
    if (loopName) {
      loopInit.recordPlanDraftMapping({ out, loopName, sessionId, paths: [out] }, { home });
    }
  }

  function writeTurns(home, id, list) {
    fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
  }

  function opts(home, extraEnv = {}) {
    return {
      home,
      env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: home, AFLT_HOME_INTERNAL: '1', ...extraEnv },
    };
  }

  function session(id, title, cwd, tags) {
    return {
      id,
      title,
      engine: 'cursor',
      project: cwd ? path.basename(cwd) : 'adhoc',
      status: 'done',
      cwd: cwd || undefined,
      tags,
    };
  }

  it('empty planUsage when only another loop has drafting usage in the same space', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const cwdA = path.join(tmp, 'proj-a');
    const cwdB = path.join(tmp, 'proj-b');
    const loopA = path.join(cwdA, '.agentfleet', 'loop.json');
    const loopB = path.join(cwdB, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopA), { recursive: true });
    fs.mkdirSync(path.dirname(loopB), { recursive: true });
    fs.writeFileSync(loopA, '{}\n');
    fs.writeFileSync(loopB, '{}\n');

    const initB = 'init-b';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify(
        {
          sessions: [
            session(initB, 'loop-init-proj-b', cwdB, ['loop', 'loop-init-proj-b', 'loop-phase']),
            session('root-a', 'loop-loop-a', cwdA, ['loop', 'loop-a', 'loop-root']),
          ],
        },
        null,
        2
      )
    );
    writeTurns(home, initB, [turn('2026-01-01T10:00:00.000Z', 4000)]);
    writeStamp(home, cwdB, initB, loopB, 'loop-b');

    const stateA = {
      name: 'loop-a',
      definition: { name: 'loop-a', project: 'proj-a', cwd: cwdA, phases: [] },
      definitionPath: loopA,
    };

    const o = opts(home);
    assert.equal(loopLib.loopPlanUsage(stateA, o), null);
    assert.equal(loopLib.summarizeLoopState(stateA, null, o).planUsage, null);
  });

  it('two loops in the same folder each see only their own drafting; manual loop sees none', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const sharedCwd = path.join(tmp, 'shared-proj');
    const loopA = path.join(sharedCwd, '.agentfleet', 'loop-a.json');
    const loopB = path.join(sharedCwd, '.agentfleet', 'loop-b.json');
    const loopManual = path.join(sharedCwd, '.agentfleet', 'manual.json');
    fs.mkdirSync(path.dirname(loopA), { recursive: true });
    for (const f of [loopA, loopB, loopManual]) fs.writeFileSync(f, '{}\n');

    const initA = 'init-a';
    const initB = 'init-b';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify(
        {
          sessions: [
            session(initA, 'loop-init-shared-proj', sharedCwd, ['loop', 'loop-init-shared-proj', 'loop-phase']),
            session(initB, 'loop-init-shared-proj', sharedCwd, ['loop', 'loop-init-shared-proj', 'loop-phase']),
          ],
        },
        null,
        2
      )
    );
    writeTurns(home, initA, [turn('2026-01-01T09:00:00.000Z', 2000)]);
    writeTurns(home, initB, [turn('2026-01-01T10:00:00.000Z', 4000)]);
    writeStamp(home, sharedCwd, initB, loopB, 'loop-b');
    loopInit.recordPlanDraftMapping(
      { out: loopA, loopName: 'loop-a', sessionId: initA, paths: [loopA] },
      { home }
    );

    const o = opts(home);
    const stateA = {
      name: 'loop-a',
      definition: { name: 'loop-a', cwd: sharedCwd, phases: [] },
      definitionPath: loopA,
    };
    const stateB = {
      name: 'loop-b',
      definition: { name: 'loop-b', cwd: sharedCwd, phases: [] },
      definitionPath: loopB,
    };
    const stateManual = {
      name: 'manual',
      definition: { name: 'manual', cwd: sharedCwd, phases: [] },
      definitionPath: loopManual,
    };

    assert.deepEqual(loopLib.loopPlanUsage(stateA, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initA],
    });
    assert.deepEqual(loopLib.loopPlanUsage(stateB, o), {
      totalTokens: 4000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initB],
    });
    assert.equal(loopLib.loopPlanUsage(stateManual, o), null);
  });

  it('symlinked loop cwd still matches the init session cwd via realpaths', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const realCwd = path.join(tmp, 'real-proj');
    const linkCwd = path.join(tmp, 'link-proj');
    fs.mkdirSync(realCwd, { recursive: true });
    fs.symlinkSync(realCwd, linkCwd, 'dir');

    const loopFile = path.join(realCwd, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopFile), { recursive: true });
    fs.writeFileSync(loopFile, '{}\n');

    const initId = 'init-sym';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({ sessions: [session(initId, 'loop-init-real-proj', linkCwd, ['loop', 'loop-init-real-proj'])] })
    );
    writeTurns(home, initId, [turn('2026-01-01T12:00:00.000Z', 777)]);
    writeStamp(home, realCwd, initId, loopFile, 'sym-loop');

    const state = {
      name: 'sym-loop',
      definition: { name: 'sym-loop', cwd: linkCwd, phases: [] },
      definitionPath: path.join(linkCwd, '.agentfleet', 'loop.json'),
    };
    const plan = loopLib.loopPlanUsage(state, opts(home));
    assert.deepEqual(plan, { totalTokens: 777, runs: 1, accuracy: 'reported', sessionIds: [initId] });
  });

  it('reads stamps from opts.home, not from another fleet home', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const homeA = path.join(tmp, 'space-a');
    const homeB = path.join(tmp, 'space-b');
    const cwd = path.join(tmp, 'proj');
    const loopFile = path.join(cwd, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopFile), { recursive: true });
    fs.writeFileSync(loopFile, '{}\n');

    const initA = 'init-a';
    const initB = 'init-b';
    fs.mkdirSync(homeA, { recursive: true });
    fs.mkdirSync(homeB, { recursive: true });
    fs.writeFileSync(path.join(homeA, 'sessions.json'), JSON.stringify({ sessions: [session(initA, 't', cwd, [])] }));
    fs.writeFileSync(path.join(homeB, 'sessions.json'), JSON.stringify({ sessions: [session(initB, 't', cwd, [])] }));
    writeTurns(homeA, initA, [turn('2026-01-01T08:00:00.000Z', 100)]);
    writeTurns(homeB, initB, [turn('2026-01-01T08:01:00.000Z', 200)]);
    writeStamp(homeA, cwd, initA, loopFile, 'iso');
    writeStamp(homeB, cwd, initB, loopFile, 'iso');

    const state = {
      name: 'iso',
      definitionPath: loopFile,
      definition: { name: 'iso', cwd, phases: [] },
    };
    assert.deepEqual(loopLib.loopPlanUsage(state, opts(homeB)), {
      totalTokens: 200,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initB],
    });
    assert.deepEqual(loopLib.loopPlanUsage(state, opts(homeA)), {
      totalTokens: 100,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initA],
    });
  });

  it('untouched pre-upgrade: title/tag fallback matches main when there is no stamp or by-out', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const initId = 'init-nocwd';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [session(initId, 'loop-init-legacy', null, ['loop', 'loop-init-legacy', 'loop-phase'])],
      })
    );
    writeTurns(home, initId, [turn('2026-01-01T11:00:00.000Z', 321)]);

    const state = { name: 'legacy', definition: { name: 'legacy', project: 'legacy', phases: [] } };
    assert.deepEqual(loopLib.loopPlanUsage(state, opts(home)), {
      totalTokens: 321,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initId],
    });
  });

  it('untouched pre-upgrade: matches init session by tag when title was renamed', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const cwd = path.join(tmp, 'proj');
    const initId = 'init-renamed';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [
          session(initId, 'custom-title-after-rename', cwd, ['loop', 'loop-init-renamed-loop', 'loop-phase']),
        ],
      })
    );
    writeTurns(home, initId, [turn('2026-01-01T11:30:00.000Z', 55)]);

    const state = { name: 'renamed-loop', definition: { name: 'renamed-loop', phases: [] } };
    assert.deepEqual(loopLib.loopPlanUsage(state, opts(home)), {
      totalTokens: 55,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initId],
    });
  });

  it('manual loop in a project that already has by-out records gets null, not title/tag bleed', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const sharedCwd = path.join(tmp, 'shared-proj');
    const loopA = path.join(sharedCwd, '.agentfleet', 'loop-a.json');
    const loopManual = path.join(sharedCwd, '.agentfleet', 'manual.json');
    fs.mkdirSync(path.dirname(loopA), { recursive: true });
    fs.writeFileSync(loopA, '{}\n');
    fs.writeFileSync(loopManual, '{}\n');

    const initShared = 'init-shared';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [
          session(initShared, 'loop-init-shared-proj', sharedCwd, ['loop', 'loop-init-shared-proj', 'loop-phase']),
        ],
      })
    );
    writeTurns(home, initShared, [turn('2026-01-01T10:00:00.000Z', 6000)]);
    loopInit.recordPlanDraftMapping(
      { out: loopA, loopName: 'loop-a', sessionId: initShared, paths: [loopA], cwd: sharedCwd },
      { home }
    );

    const o = opts(home);
    const stateManual = {
      name: 'manual',
      definitionPath: loopManual,
      definition: { name: 'manual', cwd: sharedCwd, phases: [] },
    };
    assert.equal(loopLib.loopPlanUsage(stateManual, o), null);
  });

  it('definition under .agentfleet/ derives project cwd for init session matching', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const projectCwd = path.join(tmp, 'my-proj');
    const loopFile = path.join(projectCwd, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopFile), { recursive: true });
    fs.writeFileSync(loopFile, '{}\n');

    const initId = 'init-proj';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [session(initId, 'loop-init-my-proj', projectCwd, ['loop', 'loop-init-my-proj', 'loop-phase'])],
      })
    );
    writeTurns(home, initId, [turn('2026-01-01T12:00:00.000Z', 880)]);
    loopInit.recordPlanDraftMapping(
      { out: loopFile, loopName: 'my-loop', sessionId: initId, paths: [loopFile], cwd: projectCwd, usage: { totalTokens: 880, turnCount: 1 } },
      { home }
    );

    const state = {
      name: 'my-loop',
      definitionPath: loopFile,
      definition: { name: 'my-loop', phases: [] },
    };
    const plan = loopLib.loopPlanUsage(state, opts(home));
    assert.deepEqual(plan, { totalTokens: 880, runs: 1, accuracy: 'reported', sessionIds: [initId] });
  });

  it('upgrade: legacy loop a keeps usage, manual m null, by-out a-2 gets only its delta', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-upgrade-'));
    const home = path.join(tmp, 'space');
    const sharedCwd = path.join(tmp, 'shared-proj');
    const loopA = path.join(sharedCwd, '.agentfleet', 'loop-a.json');
    const loopB = path.join(sharedCwd, '.agentfleet', 'loop-a-2.json');
    const loopManual = path.join(sharedCwd, '.agentfleet', 'manual.json');
    fs.mkdirSync(path.dirname(loopA), { recursive: true });
    for (const f of [loopA, loopB, loopManual]) fs.writeFileSync(f, '{}\n');

    const sharedSession = 'init-upgrade';
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        sessions: [
          session(sharedSession, 'loop-init-shared-proj', sharedCwd, ['loop', 'loop-init-shared-proj', 'loop-phase']),
        ],
      })
    );
    writeTurns(home, sharedSession, [
      turn('2026-01-01T09:00:00.000Z', 2000),
      turn('2026-01-01T10:00:00.000Z', 4000),
    ]);

    const hash = crypto.createHash('sha256').update(path.resolve(sharedCwd)).digest('hex').slice(0, 16);
    fs.mkdirSync(path.join(home, 'loop-init'), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'loop-init', `${hash}.json`),
      JSON.stringify({
        sessionId: sharedSession,
        fingerprint: 'legacy',
        out: loopA,
        at: '2026-01-01T09:30:00.000Z',
      }) + '\n'
    );

    loopInit.recordPlanDraftMapping(
      {
        out: loopB,
        loopName: 'loop-a-2',
        sessionId: sharedSession,
        usage: { totalTokens: 6000, turnCount: 2, accuracy: 'reported' },
        usageStart: { totalTokens: 2000, turnCount: 1, accuracy: 'reported' },
        paths: [loopB],
        cwd: sharedCwd,
      },
      { home }
    );

    const o = opts(home);
    const stateA = {
      name: 'loop-a',
      definitionPath: loopA,
      definition: { name: 'loop-a', cwd: sharedCwd, phases: [] },
    };
    const stateB = {
      name: 'loop-a-2',
      definitionPath: loopB,
      definition: { name: 'loop-a-2', cwd: sharedCwd, phases: [] },
    };
    const stateManual = {
      name: 'manual',
      definitionPath: loopManual,
      definition: { name: 'manual', cwd: sharedCwd, phases: [] },
    };

    assert.deepEqual(loopLib.loopPlanUsage(stateA, o), {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sharedSession],
    });
    assert.deepEqual(loopLib.loopPlanUsage(stateB, o), {
      totalTokens: 4000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [sharedSession],
    });
    assert.equal(loopLib.loopPlanUsage(stateManual, o), null);
  });

  it('stored draft delta carries weaker accuracy when usage mixes reported and estimated', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-acc-'));
    const home = path.join(tmp, 'space');
    const cwd = path.join(tmp, 'proj');
    const loopFile = path.join(cwd, '.agentfleet', 'loop.json');
    fs.mkdirSync(path.dirname(loopFile), { recursive: true });
    fs.writeFileSync(loopFile, '{}\n');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions: [] }));

    loopInit.recordPlanDraftMapping(
      {
        out: loopFile,
        loopName: 'acc-loop',
        sessionId: 's-acc',
        usage: { totalTokens: 500, turnCount: 2, accuracy: 'reported' },
        usageStart: { totalTokens: 100, turnCount: 1, accuracy: 'estimated' },
        paths: [loopFile],
        cwd,
      },
      { home }
    );

    const state = {
      name: 'acc-loop',
      definitionPath: loopFile,
      definition: { name: 'acc-loop', cwd, phases: [] },
    };
    const plan = loopLib.loopPlanUsage(state, opts(home));
    assert.deepEqual(plan, {
      totalTokens: 400,
      runs: 1,
      accuracy: 'estimated',
      sessionIds: ['s-acc'],
    });
  });

  it('no definition file and no matching init session: null', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions: [] }));

    const state = { name: 'solo', definition: { name: 'solo', project: 'solo', phases: [] } };
    assert.equal(loopLib.loopPlanUsage(state, opts(home)), null);
  });
});