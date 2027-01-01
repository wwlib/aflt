'use strict';

/**
 * #185: `planUsage` must belong to this loop only. In a space with multiple
 * loops, another loop's `loop-init-*` session must not count when cwd and the
 * init stamp do not match this loop's project folder.
 */

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const loopLib = require('../lib/loop');
const loopInit = require('../lib/loop-init');

describe('#185 loopPlanUsage is scoped per loop project folder', () => {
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

  function writeStamp(home, cwd, sessionId) {
    const hash = crypto.createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
    const dir = path.join(home, 'loop-init');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${hash}.json`),
      JSON.stringify({ sessionId, fingerprint: 'x', out: '/loop.json', at: '2026-01-01T00:00:00.000Z' }) + '\n'
    );
  }

  function writeTurns(home, id, list) {
    fs.mkdirSync(path.join(home, 'runs', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'runs', id, 'turns.jsonl'), list.map((t) => JSON.stringify(t)).join('\n') + '\n');
  }

  function buildSpace() {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-plan-usage-185-'));
    const home = path.join(tmp, 'space');
    const cwdA = path.join(tmp, 'proj-a');
    const cwdB = path.join(tmp, 'proj-b');
    fs.mkdirSync(cwdA, { recursive: true });
    fs.mkdirSync(cwdB, { recursive: true });

    const session = (id, title, cwd, tags) => ({
      id,
      title,
      engine: 'cursor',
      project: path.basename(cwd),
      status: 'done',
      cwd,
      tags,
    });

    const initB = 'init-b';
    const sessions = [
      session(initB, 'loop-init-proj-b', cwdB, ['loop', 'loop-init-proj-b', 'loop-phase']),
      session('root-a', 'loop-loop-a', cwdA, ['loop', 'loop-a', 'loop-root']),
      session('m0-a', 'loop-loop-a-m0', cwdA, ['loop', 'loop-a', 'loop-phase']),
    ];
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions }, null, 2));

    writeTurns(home, initB, [turn('2026-01-01T10:00:00.000Z', 4000)]);
    writeTurns(home, 'm0-a', [turn('2026-01-01T10:05:00.000Z', 100)]);
    writeStamp(home, cwdB, initB);

    const stateA = {
      name: 'loop-a',
      status: 'running',
      definition: { name: 'loop-a', project: 'proj-b', cwd: cwdA, phases: [] },
      loopRootSessionId: 'root-a',
      phases: { m0: { sessionId: 'm0-a' } },
    };
    const stateB = {
      name: 'loop-b',
      status: 'completed',
      definition: { name: 'loop-b', project: 'proj-b', cwd: cwdB, phases: [] },
      loopRootSessionId: null,
      phases: {},
    };

    const env = { ...process.env, HOME: tmp, AGENTFLEET_HOME: home, AFLT_HOME_INTERNAL: '1' };
    return { home, env, stateA, stateB, initB };
  }

  it('empty planUsage when only another loop has drafting usage in the same space', () => {
    const { home, env, stateA } = buildSpace();
    assert.equal(loopLib.loopPlanUsage(stateA, { home, env }), null);
    const summary = loopLib.summarizeLoopState(stateA, { home, env });
    assert.equal(summary.planUsage, null);
  });

  it('each loop sees only its own plan drafting when both have loop-init sessions', () => {
    const { home, env, stateA, stateB, initB } = buildSpace();
    const cwdA = stateA.definition.cwd;
    const cwdB = stateB.definition.cwd;
    const initA = 'init-a';
    const sessions = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    sessions.sessions.unshift({
      id: initA,
      title: 'loop-init-proj-a',
      engine: 'cursor',
      project: 'proj-a',
      status: 'done',
      cwd: cwdA,
      tags: ['loop', 'loop-init-proj-a', 'loop-phase'],
    });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify(sessions, null, 2));
    writeTurns(home, initA, [turn('2026-01-01T09:00:00.000Z', 2000)]);
    writeStamp(home, cwdA, initA);

    const planA = loopLib.loopPlanUsage(stateA, { home, env });
    const planB = loopLib.loopPlanUsage(stateB, { home, env });
    assert.deepEqual(planA, {
      totalTokens: 2000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initA],
    });
    assert.deepEqual(planB, {
      totalTokens: 4000,
      runs: 1,
      accuracy: 'reported',
      sessionIds: [initB],
    });
  });
});