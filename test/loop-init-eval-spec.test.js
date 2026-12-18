'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const li = require('../lib/loop-init');
const pp = require('../lib/protected-paths');

function evalFirstDraft(overrides = {}) {
  const base = {
    name: 'chat-agent',
    project: 'chat-agent',
    cwd: '.',
    engine: 'cursor',
    model: 'auto',
    improveModel: 'auto',
    plannedPhaseGate: 'none',
    workdir: { mode: 'project' },
    protected: {
      paths: ['.agentfleet/**', 'eval/fixtures/**', 'scripts/eval/**'],
      fromPhase: 'eval',
      pathFromPhase: {
        'eval/fixtures/**': 'eval-spec',
        'scripts/eval/**': 'eval',
        '.agentfleet/**': 'eval-spec',
      },
    },
    allow: { commit: true, merge: false, push: false },
    budget: { maxRuns: 30, maxHours: 4, maxPhases: 12 },
    phases: [
      {
        id: 'm0',
        prompt: 'Build the test harness with unit tests and eval stub.',
        force: true,
        onPass: 'commit',
        eval: { command: 'npm test' },
      },
      {
        id: 'eval-spec',
        prompt: 'Write eval fixtures from SPEC only; no feature code.',
        model: 'gpt-5.3-codex',
        force: true,
        onPass: 'commit',
        eval: {
          command: 'node scripts/eval/check-fixture-coverage.js',
          coverage: { tiers: ['facts', 'updates'], minCasesPerTier: 3, minUpdateChains: 2 },
        },
      },
      {
        id: 'm1',
        promptFile: 'prompts/m1.md',
        gate: 'approve',
        force: true,
        onPass: 'commit',
        eval: { command: 'npm test && node scripts/eval/eval.js --json' },
      },
      {
        id: 'eval',
        promptFile: 'prompts/eval.md',
        force: true,
        onPass: 'commit',
        eval: { command: 'npm test && node scripts/eval/eval.js --json' },
      },
      {
        id: 'live-eval',
        type: 'script',
        onPass: 'commit',
        eval: {
          command: 'node scripts/eval/eval.js --json --live --write',
          minOverall: 0,
          noRegress: true,
          infraRetries: 1,
          timeoutSec: 1800,
        },
      },
      {
        id: 'plan-next',
        type: 'plan-next',
        model: 'gpt-5.3-codex',
        promptFile: 'prompts/plan-next.md',
        force: true,
        onPass: 'none',
      },
    ],
  };
  return { ...base, ...overrides, phases: overrides.phases || base.phases };
}

function writePrompts(tmp) {
  const dir = path.join(tmp, '.agentfleet', 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['m1.md', 'eval.md', 'plan-next.md']) {
    fs.writeFileSync(path.join(dir, f), 'Build feature work only inside the repo with tests and eval.');
  }
}

describe('loop init eval-first (eval-spec) policy', () => {
  it('accepts a guide-shaped eval-first draft', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lies-'));
    try {
      writePrompts(tmp);
      const r = li.checkLoopPolicy(evalFirstDraft(), { definitionDir: path.join(tmp, '.agentfleet') });
      assert.deepEqual(r.errors, [], r.errors.join('; '));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('requires eval-spec before the first feature milestone', () => {
    const d = evalFirstDraft();
    const spec = d.phases.find((p) => p.id === 'eval-spec');
    const m1 = d.phases.find((p) => p.id === 'm1');
    d.phases = d.phases.filter((p) => p.id !== 'eval-spec');
    d.phases.splice(d.phases.indexOf(m1) + 1, 0, spec);
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /before the first feature milestone|eval-spec must come after/);
  });

  it('requires gate approve on the first feature milestone', () => {
    const d = evalFirstDraft();
    delete d.phases.find((p) => p.id === 'm1').gate;
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /first feature milestone after eval-spec/);
  });

  it('requires pathFromPhase for eval/fixtures and harness after features', () => {
    const d = evalFirstDraft();
    delete d.protected.pathFromPhase['eval/fixtures/**'];
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /pathFromPhase\["eval\/fixtures\/\*\*"\]/);

    const d2 = evalFirstDraft();
    const evalPh = d2.phases.find((p) => p.id === 'eval');
    d2.phases = d2.phases.filter((p) => p.id !== 'eval');
    d2.phases.splice(d2.phases.findIndex((p) => p.id === 'm1'), 0, evalPh);
    const r2 = li.checkLoopPolicy(d2, { definitionDir: '/x' });
    assert.match(r2.errors.join('\n'), /after all feature build phases/);
  });

  it('pathFromPhase locks fixtures after eval-spec only', () => {
    const definition = {
      protected: {
        paths: ['eval/fixtures/**', 'scripts/eval/**'],
        fromPhase: 'eval',
        pathFromPhase: { 'eval/fixtures/**': 'eval-spec', 'scripts/eval/**': 'eval' },
      },
      phases: [
        { id: 'm0' },
        { id: 'eval-spec' },
        { id: 'm1' },
        { id: 'eval' },
      ],
    };
    const specIdx = 1;
    const m1Idx = 2;
    const evalIdx = 3;
    assert.deepEqual(pp.effectivePatterns(definition, { id: 'eval-spec' }, { phaseIndex: specIdx }), []);
    assert.deepEqual(pp.effectivePatterns(definition, { id: 'm1' }, { phaseIndex: m1Idx }), ['eval/fixtures/**']);
    assert.deepEqual(pp.effectivePatterns(definition, { id: 'eval' }, { phaseIndex: evalIdx }), [
      'eval/fixtures/**',
    ]);
  });

  it('loop guide Shape example passes eval-first policy when prompts exist', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lies-g-'));
    try {
      const guide = fs.readFileSync(path.join(__dirname, '..', 'templates', 'loop-guide.md'), 'utf8');
      const start = guide.indexOf('## 12. Shape');
      const block = guide.slice(start).match(/```json\n([\s\S]*?)\n```/);
      assert.ok(block, 'Shape section JSON block');
      const raw = JSON.parse(block[1].replace(/<[^>]+>/g, 'tierA'));
      const dir = path.join(tmp, '.agentfleet', 'prompts');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'm0.md'), 'Build the test harness with unit tests.');
      fs.writeFileSync(path.join(dir, 'eval-spec.md'), 'Write eval fixtures from SPEC with coverage tiers.');
      fs.writeFileSync(path.join(dir, 'm1.md'), 'Feature milestone with tests.');
      fs.writeFileSync(path.join(dir, 'eval.md'), 'Build eval harness without editing fixtures.');
      fs.writeFileSync(path.join(dir, 'plan-next.md'), 'Plan improve.');
      const r = li.checkLoopPolicy(raw, { definitionDir: path.join(tmp, '.agentfleet') });
      assert.deepEqual(r.errors, [], r.errors.join('; '));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});