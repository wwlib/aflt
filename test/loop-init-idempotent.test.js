'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

function clearMods() {
  for (const m of ['../lib/util', '../lib/loop', '../lib/loop-init', '../lib/registry', '../lib/config', '../lib/turns', '../lib/usage']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function goodDraft(name = 'demo') {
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
      { id: 'm0', promptFile: 'prompts/m0.md', force: true, maxFixAttempts: 3, onPass: 'commit', eval: { command: 'node --test && node scripts/eval.js --json' } },
      { id: 'm1', promptFile: 'prompts/m1.md', gate: 'approve', force: true, onPass: 'commit', eval: { command: 'node --test' } },
      { id: 'plan-next', type: 'plan-next', model: 'auto', promptFile: 'prompts/plan-next.md', maxFixAttempts: 2, onPass: 'none', force: true },
    ],
  };
}

const PROMPTS = {
  'm0.md': 'Build the test harness (node:test smoke test) and an eval script scripts/eval.js that prints {"overall": n}.',
  'm1.md': 'Build the first feature. Keep the tests green.',
  'plan-next.md': 'Plan improve rounds from the eval. Stop after 3 improve rounds.',
};

function writeDraft(cwd, draft = goodDraft()) {
  const dir = path.join(cwd, '.agentfleet');
  fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
  for (const [f, text] of Object.entries(PROMPTS)) fs.writeFileSync(path.join(dir, 'prompts', f), text);
  fs.writeFileSync(path.join(dir, 'loop.json'), JSON.stringify(draft, null, 2));
}

describe('loop init is idempotent', () => {
  let home;
  let cwd;
  const prev = {};

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lii-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lii-cwd-'));
    for (const k of ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_BIN']) prev[k] = process.env[k];
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# demo\n\nA tiny CLI. Tests: node:test. Eval: run it end to end.\n');
    fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# demo agents\n\nKeep it small.\n');
  });

  afterEach(() => {
    clearMods();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('the same answers a second time skip without calling the engine', async () => {
    const li = require('../lib/loop-init');
    let calls = 0;
    const runAgent = async () => {
      calls += 1;
      writeDraft(cwd);
      return { code: 0, stdout: 'done', sessionId: 'sess-1' };
    };
    const first = await li.initLoop({ cwd, engine: 'cursor', model: 'auto', runAgent, dashboard: false });
    assert.equal(first.ok, true, (first.errors || []).join('; '));
    assert.equal(calls, 1);
    // The AGENTS.md pointer loop init added is not a changed answer.
    assert.match(fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8'), /aflt-loop/);

    const second = await li.initLoop({ cwd, engine: 'cursor', model: 'auto', runAgent, dashboard: false });
    assert.equal(second.ok, true);
    assert.equal(second.skipped, true);
    assert.equal(second.sessionId, 'sess-1');
    assert.equal(calls, 1);
    assert.ok(second.summary.length > 0);
  });

  it('different answers still refuse to overwrite without --force, and --force drafts again', async () => {
    const li = require('../lib/loop-init');
    let calls = 0;
    const runAgent = async () => {
      calls += 1;
      writeDraft(cwd);
      return { code: 0, stdout: 'done' };
    };
    await li.initLoop({ cwd, engine: 'cursor', model: 'auto', runAgent, dashboard: false });
    const changed = await li.initLoop({ cwd, engine: 'cursor', model: 'gpt-5', noCheck: true, runAgent, dashboard: false });
    assert.equal(changed.ok, false);
    assert.match(changed.error, /already exists/);
    assert.equal(calls, 1);

    fs.appendFileSync(path.join(cwd, 'SPEC.md'), '\nAlso count bytes.\n');
    const specChanged = await li.initLoop({ cwd, engine: 'cursor', model: 'auto', runAgent, dashboard: false });
    assert.equal(specChanged.ok, false);
    assert.equal(calls, 1);

    const forced = await li.initLoop({ cwd, engine: 'cursor', model: 'auto', force: true, runAgent, dashboard: false });
    assert.equal(forced.ok, true, (forced.errors || []).join('; '));
    assert.equal(forced.skipped, undefined);
    assert.equal(calls, 2);
  });

  it('reuses the existing loop-init session instead of adding a second one', async () => {
    const registry = require('../lib/registry');
    const li = require('../lib/loop-init');
    const slug = li.slugName(path.basename(cwd));
    const existing = registry.add({ title: `loop-init-${slug}`, chatId: 'chat-1', cwd, engine: 'cursor', status: 'active', tags: [] });
    assert.equal(li.findLoopInitSession(`loop-init-${slug}`, cwd, 'cursor').id, existing.id);
    assert.equal(li.findLoopInitSession(`loop-init-${slug}`, cwd, 'copilot'), null);

    const realLoop = require('../lib/loop');
    const seen = [];
    const loopLib = {
      ...realLoop,
      ensureSession: async (phase, definition, opts) => {
        seen.push(opts.existingSessionId);
        return registry.findExact(opts.existingSessionId);
      },
      runSessionPrompt: async () => {
        writeDraft(cwd);
        return { code: 0, stdout: 'done' };
      },
    };
    for (const force of [false, true]) {
      const r = await li.initLoop({ cwd, engine: 'cursor', model: 'auto', loopLib, force, dashboard: false });
      assert.equal(r.ok, true, (r.errors || []).join('; '));
    }
    assert.deepEqual(seen, [existing.id, existing.id]);
    const titles = registry.load().sessions.filter((s) => s.title === `loop-init-${slug}`);
    assert.equal(titles.length, 1);
  });
});
