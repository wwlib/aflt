'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const li = require('../lib/loop-init');

const PROMPTS = {
  'm0.md': 'Build tests and scripts/eval/eval.js mock scorer.',
  'eval.md': 'Build eval fixtures transcript.json with all tiers.',
  'm1.md': 'Build persona after human approves baseline.',
  'plan-next.md': 'Plan improve rounds.',
};

function evalProjectDraft() {
  return {
    name: 'chat-agent',
    project: 'chat-agent',
    cwd: '.',
    engine: 'cursor',
    model: 'auto',
    improveModel: 'auto',
    plannedPhaseGate: 'none',
    workdir: { mode: 'project' },
    protected: { paths: ['.agentfleet/**', 'eval/fixtures/**', 'scripts/eval/**'], fromPhase: 'eval' },
    allow: { commit: true, merge: false, push: false },
    budget: { maxRuns: 30, maxHours: 4, maxPhases: 12 },
    phases: [
      {
        id: 'm0',
        prompt: 'Build the test harness and scripts/eval/eval.js eval scorer.',
        force: true,
        onPass: 'commit',
        eval: { command: 'npm test && node scripts/eval/eval.js --json' },
      },
      {
        id: 'eval',
        prompt: 'Build eval fixtures with eval.coverage tiers.',
        force: true,
        onPass: 'commit',
        eval: {
          command: 'npm test && node scripts/eval/eval.js --json',
          coverage: {
            tiers: ['facts', 'updates'],
            minCasesPerTier: 3,
            minUpdateChains: 2,
          },
        },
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
        id: 'm1',
        promptFile: 'prompts/m1.md',
        gate: 'approve',
        force: true,
        onPass: 'commit',
        eval: { command: 'npm test && node scripts/eval/eval.js --json' },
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
}

function writePrompts(tmp) {
  const dir = path.join(tmp, '.agentfleet', 'prompts');
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, text] of Object.entries(PROMPTS)) {
    fs.writeFileSync(path.join(dir, f), text);
  }
}

describe('loop init eval-milestone policy', () => {
  it('accepts a guide-shaped eval project draft', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-liep-'));
    try {
      writePrompts(tmp);
      const defDir = path.join(tmp, '.agentfleet');
      const r = li.checkLoopPolicy(evalProjectDraft(), { definitionDir: defDir });
      assert.deepEqual(r.errors, [], r.errors.join('; '));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('requires approve gate after live-eval, not right after m0 or eval', () => {
    const d = evalProjectDraft();
    delete d.phases[3].gate;
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /phase m1.*"gate": "approve"/);
    assert.doesNotMatch(r.errors.join('\n'), /after m0/i);
  });

  it('rejects live-eval after the approval gate', () => {
    const d = evalProjectDraft();
    const live = d.phases.find((p) => p.id === 'live-eval');
    const m1 = d.phases.find((p) => p.id === 'm1');
    d.phases = d.phases.filter((p) => p.id !== 'live-eval');
    d.phases.splice(d.phases.indexOf(m1) + 1, 0, live);
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /immediately after eval milestone/);
    assert.match(r.errors.join('\n'), /after live-eval.*not before/);
  });

  it('rejects gate on wrong phase when eval milestone exists', () => {
    const d = evalProjectDraft();
    d.phases[0].gate = 'approve';
    delete d.phases[3].gate;
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /right after live-eval/);
  });

  it('requires onPass commit when live-eval uses --write', () => {
    const d = evalProjectDraft();
    delete d.phases.find((p) => p.id === 'live-eval').onPass;
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /live-eval with --write must set "onPass": "commit"/);
  });

  it('enforces protected.fromPhase and live-eval contract', () => {
    const d = evalProjectDraft();
    d.protected.fromPhase = 'm0';
    const live = d.phases.find((p) => p.id === 'live-eval');
    live.eval = {
      command: 'node scripts/eval/eval.js --json --live --write',
      passRegex: 'tiers',
      timeoutSec: 1800,
    };
    const r = li.checkLoopPolicy(d, { definitionDir: '/x' });
    assert.match(r.errors.join('\n'), /protected\.fromPhase must be "eval"/);
    assert.match(r.errors.join('\n'), /passRegex/);
    assert.match(r.errors.join('\n'), /infraRetries/);
  });

  it('loop guide Shape example passes policy when prompts exist', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-liep-g-'));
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
      fs.writeFileSync(path.join(dir, 'm1.md'), 'Feature milestone.');
      fs.writeFileSync(path.join(dir, 'eval.md'), 'Build eval harness without editing fixtures.');
      fs.writeFileSync(path.join(dir, 'plan-next.md'), 'Plan improve.');
      const r = li.checkLoopPolicy(raw, { definitionDir: path.join(tmp, '.agentfleet') });
      assert.deepEqual(r.errors, [], r.errors.join('; '));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});