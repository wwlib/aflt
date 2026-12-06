'use strict';

/**
 * Quiet, structured warnings (spec section 7 rule 3, PR 3).
 * No real engine, runner, or dashboard is started: the CLI checks use
 * `loop validate` and `loop start --no-run`, which never spawn a runner.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const warnings = require('../lib/warnings');
const loop = require('../lib/loop');
const loopInit = require('../lib/loop-init');
const wizardChecks = require('../lib/interactive/wizard/checks');
const wizardVars = require('../lib/interactive/wizard/vars');

let home;
let cwd;
let prev;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-warn-home-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-warn-cwd-'));
  prev = { home: process.env.AGENTFLEET_HOME, hhome: process.env.HOME };
  process.env.AGENTFLEET_HOME = home;
  process.env.HOME = home;
  warnings.resetPrinted();
});

afterEach(() => {
  for (const [k, v] of [
    ['AGENTFLEET_HOME', prev.home],
    ['HOME', prev.hhome],
  ]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

function def(overrides = {}) {
  return {
    name: 'warn-loop',
    cwd,
    allow: { commit: false, merge: false, push: false },
    budget: { maxRuns: 10, maxHours: 1 },
    phases: [
      { id: 'm1', type: 'script', onPass: 'commit', eval: { command: ['true'], exitCode: 0 } },
      { id: 'plan', type: 'plan-next', prompt: 'Plan the next phases.', force: true, onPass: 'none' },
    ],
    ...overrides,
  };
}

function writeDef(body = def(), file = 'loop.json') {
  const p = path.join(cwd, file);
  fs.writeFileSync(p, JSON.stringify(body, null, 2) + '\n');
  return p;
}

/** Capture everything written to stderr while `fn` runs. */
function captureStderr(fn) {
  const written = [];
  const real = process.stderr.write;
  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  try {
    return { value: fn(), written };
  } finally {
    process.stderr.write = real;
  }
}

function af(args) {
  const env = { ...process.env, AGENTFLEET_HOME: home, HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
  for (const k of ['AFLT_SPACE', 'AGENTFLEET_REGISTRY', 'AGENTFLEET_ID', 'AGENTFLEET_SESSION']) delete env[k];
  return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env, cwd, timeout: 60000 });
}

describe('warning objects', () => {
  it('carry a code, plain message, and optional hint/field, and still read as text', () => {
    const w = warnings.makeWarning('demo-code', 'Something is off.', { hint: 'Fix it.', field: 'a.b' });
    assert.deepEqual(JSON.parse(JSON.stringify(w)), {
      code: 'demo-code',
      message: 'Something is off.',
      hint: 'Fix it.',
      field: 'a.b',
    });
    assert.equal(`${w}`, 'Something is off.');
    assert.equal([w].join('\n'), 'Something is off.');
    assert.equal(/off/.test(w), true);
    assert.deepEqual(Object.keys(w), ['code', 'message', 'hint', 'field']);
  });

  it('wrap legacy strings under code "general"', () => {
    const w = warnings.toWarning('plain text');
    assert.equal(w.code, 'general');
    assert.equal(w.message, 'plain text');
  });

  it('merge drops repeats of the same code and message and keeps order', () => {
    const a = warnings.makeWarning('x', 'one');
    const merged = warnings.mergeWarnings([a, 'two'], [warnings.makeWarning('x', 'one'), 'two', 'three']);
    assert.deepEqual(
      merged.map((w) => w.message),
      ['one', 'two', 'three']
    );
  });

  it('countByCode groups for display', () => {
    const list = [
      warnings.makeWarning('a', 'first a'),
      warnings.makeWarning('b', 'b'),
      warnings.makeWarning('a', 'second a'),
    ];
    assert.deepEqual(
      warnings.countByCode(list).map((c) => [c.code, c.count]),
      [
        ['a', 2],
        ['b', 1],
      ]
    );
  });

  it('printWarnings prints each distinct warning once per command, with its hint', () => {
    const lines = [];
    const stream = { write: (s) => lines.push(s) };
    const list = [warnings.makeWarning('x', 'once', { hint: 'try this' }), 'legacy'];
    assert.equal(warnings.printWarnings(list, { stream }), 2);
    assert.equal(warnings.printWarnings(list, { stream }), 0, 'second call prints nothing');
    assert.deepEqual(lines, ['WARNING: once\n', '  try this\n', 'WARNING: legacy\n']);
    assert.equal(warnings.printWarnings(['q'], { stream, quiet: true }), 0);
  });
});

describe('one source for limit warnings', () => {
  const ctx = { hasPlanNext: true, phaseCount: 3 };

  it('a missing or explicit "unlimited" phase limit does not warn', () => {
    for (const maxPhases of [undefined, 'unlimited', 'none', 0, '0', 'UNLIMITED']) {
      const budget = maxPhases === undefined ? { maxRuns: 5 } : { maxRuns: 5, maxPhases };
      assert.deepEqual(warnings.budgetWarnings(budget, ctx), [], String(maxPhases));
      assert.deepEqual(warnings.budgetWarnings(budget, { ...ctx, policy: true }), [], String(maxPhases));
    }
  });

  it('asking for a note gives one coded warning for both missing and "unlimited"', () => {
    for (const budget of [{}, { maxPhases: 'unlimited' }]) {
      const w = warnings.budgetWarnings(budget, { ...ctx, warnUnlimitedPhases: true });
      assert.deepEqual(w.map((x) => x.code), ['no-phase-limit']);
      assert.equal(w[0].field, 'budget.maxPhases');
    }
    assert.deepEqual(warnings.budgetWarnings({}, { hasPlanNext: false, warnUnlimitedPhases: true }), []);
  });

  it('policy mode flags a phase limit far above the phases defined', () => {
    const w = warnings.budgetWarnings({ maxRuns: 1, maxPhases: 20 }, { ...ctx, policy: true });
    assert.deepEqual(w.map((x) => x.code), ['phase-limit-high']);
    assert.deepEqual(warnings.budgetWarnings({ maxRuns: 1, maxPhases: 20 }, ctx), []);
    assert.deepEqual(warnings.budgetWarnings({ maxRuns: 1, maxPhases: 8 }, { ...ctx, policy: true }), []);
  });

  it('policy mode asks for a run or time limit unless one is set or explicitly unlimited', () => {
    const codes = (b) => warnings.budgetWarnings(b, { hasPlanNext: false, policy: true }).map((x) => x.code);
    assert.deepEqual(codes({}), ['no-run-limit']);
    assert.deepEqual(codes({ maxRuns: 5 }), []);
    assert.deepEqual(codes({ maxHours: 'unlimited' }), []);
    assert.deepEqual(codes({ maxRuns: 'unlimited', maxHours: 'unlimited' }), []);
  });

  it('validateFile and checkLoopPolicy agree and share one implementation', () => {
    const body = def({ budget: { maxRuns: 10, maxHours: 1, maxPhases: 'unlimited' } });
    const v = loop.validateFile(writeDef(body));
    assert.equal(v.ok, true, (v.errors || []).join('; '));
    assert.equal(v.warnings.some((w) => /phase limit/i.test(w)), false);
    const policy = loopInit.checkLoopPolicy(body, { definitionDir: cwd, gate: false });
    assert.equal(policy.warnings.some((w) => /phase limit/i.test(w)), false);

    const opt = loop.validateFile(writeDef(body), { warnUnlimitedPhases: true });
    assert.deepEqual(opt.warnings.filter((w) => w.code === 'no-phase-limit').length, 1);
    // The draft check merges validator and policy lists: still one entry.
    const merged = warnings.mergeWarnings(opt.warnings, policy.warnings, opt.warnings);
    assert.equal(merged.filter((w) => w.code === 'no-phase-limit').length, 1);
  });
});

describe('library calls never print', () => {
  it('validateFile returns coded warnings and writes nothing to stderr', () => {
    const file = writeDef();
    const { value, written } = captureStderr(() => loop.validateFile(file, { quiet: true }));
    assert.equal(value.ok, true);
    const w = value.warnings.find((x) => x.code === 'on-pass-not-allowed');
    assert.ok(w, JSON.stringify(value.warnings));
    assert.ok(w.message && w.hint && w.field);
    assert.deepEqual(written, []);
    // And without quiet: validation is pure either way.
    assert.deepEqual(captureStderr(() => loop.validateFile(file)).written, []);
  });

  it('startFromFile no longer writes WARNING lines, with or without quiet', () => {
    for (const quiet of [undefined, true]) {
      warnings.resetPrinted();
      const file = writeDef(def({ name: `warn-start-${quiet ? 'q' : 'n'}` }));
      const { value, written } = captureStderr(() => loop.startFromFile(file, quiet ? { quiet } : {}));
      assert.equal(value.ok, true, value.error);
      assert.deepEqual(written, [], `printed: ${written.join('')}`);
      assert.deepEqual(value.warnings.map((w) => w.code), ['on-pass-not-allowed']);
      // Registering again changes nothing and carries no warnings.
      const again = loop.startFromFile(file, {});
      assert.equal(again.alreadyRegistered, true);
      assert.deepEqual(again.warnings, []);
    }
  });

  it('initLoop returns coded warnings, prints none, and quiet silences the progress log', async () => {
    fs.writeFileSync(path.join(cwd, 'SPEC.md'), '# demo\n\nA tiny CLI. Tests: node:test. Eval: run it end to end.\n');
    const writeDraft = () => {
      const dir = path.join(cwd, '.agentfleet');
      fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'prompts', 'm0.md'), 'Build the test harness and an eval script.');
      fs.writeFileSync(path.join(dir, 'prompts', 'plan-next.md'), 'Plan improve rounds. Stop after 3.');
      fs.writeFileSync(
        path.join(dir, 'loop.json'),
        JSON.stringify({
          name: 'demo',
          project: 'demo',
          cwd: '.',
          engine: 'cursor',
          model: 'auto',
          improveModel: 'auto',
          plannedPhaseGate: 'none',
          allow: { commit: false, merge: false, push: false },
          budget: { maxPhases: 'unlimited' },
          phases: [
            {
              id: 'm0',
              promptFile: 'prompts/m0.md',
              force: true,
              eval: { command: 'node --test && node scripts/eval.js --json' },
            },
            {
              id: 'plan-next',
              type: 'plan-next',
              model: 'auto',
              promptFile: 'prompts/plan-next.md',
              gate: 'approve',
              force: true,
              onPass: 'none',
            },
          ],
        })
      );
    };
    const logs = [];
    const { value: r, written } = await (async () => {
      const real = process.stderr.write;
      const out = [];
      process.stderr.write = (c) => {
        out.push(String(c));
        return true;
      };
      try {
        const result = await loopInit.initLoop({
          cwd,
          engine: 'cursor',
          dashboard: false,
          agentsPointer: false,
          quiet: true,
          log: (m) => logs.push(m),
          runAgent: async () => {
            writeDraft();
            return { code: 0, stdout: 'done', sessionId: null };
          },
        });
        return { value: result, written: out };
      } finally {
        process.stderr.write = real;
      }
    })();
    assert.equal(r.ok, true, (r.errors || []).join('; '));
    assert.deepEqual(written, []);
    assert.deepEqual(logs, [], 'quiet silences the progress log');
    assert.ok(r.warnings.length > 0);
    for (const w of r.warnings) {
      assert.equal(typeof w.code, 'string', JSON.stringify(w));
      assert.equal(typeof w.message, 'string');
    }
    // "unlimited" maxPhases: no phase-limit warning; the missing run/time limit is reported once.
    assert.equal(r.warnings.some((w) => /phase/.test(w.code)), false);
    assert.equal(r.warnings.filter((w) => w.code === 'no-run-limit').length, 1);
  });
});

describe('each warning prints at most once per command', () => {
  it('loop start prints it once on stderr, and none in --json mode', () => {
    const file = writeDef();
    const out = af(['loop', 'start', file, '--no-run']);
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stderr.split('\n').filter((l) => l.startsWith('WARNING:'));
    assert.equal(lines.length, 1, out.stderr);
    assert.match(lines[0], /not allowed|skipped/i);
    assert.equal(out.stdout.trim().split('\n').length, 1, out.stdout);

    // A repeat start is a no-op: nothing is printed again.
    const again = af(['loop', 'start', file, '--no-run']);
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stderr, /WARNING:/);

    const jsonFile = writeDef(def({ name: 'warn-loop-json' }), 'json.json');
    const j = af(['loop', 'start', jsonFile, '--no-run', '--json']);
    assert.equal(j.status, 0, j.stderr);
    assert.doesNotMatch(j.stderr, /WARNING:/);
    const body = JSON.parse(j.stdout);
    assert.deepEqual(body.warnings.map((w) => w.code), ['on-pass-not-allowed']);
    assert.ok(body.warnings[0].message);
  });

  it('loop validate prints each warning once and --json carries the codes', () => {
    const file = writeDef();
    const out = af(['loop', 'validate', file]);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stderr.split('\n').filter((l) => l.startsWith('WARNING:')).length, 1, out.stderr);

    const j = af(['loop', 'validate', file, '--json']);
    const body = JSON.parse(j.stdout);
    assert.deepEqual(body.warnings.map((w) => w.code), ['on-pass-not-allowed']);
  });
});

describe('recipes write "unlimited" and phaseCount accepts descriptive ids', () => {
  it('numberOrUnlimited writes the word, or the number', () => {
    const t = { 'budget.maxRuns': 'numberOrUnlimited' };
    for (const v of ['unlimited', 'none', '0', '', 0, null, 'nope', -3]) {
      assert.equal(wizardVars.coercePatchValue('budget.maxRuns', v, t), 'unlimited', String(v));
    }
    assert.equal(wizardVars.coercePatchValue('budget.maxRuns', '48', t), 48);
    assert.equal(wizardVars.coercePatchValue('budget.maxRuns', 12.7, t), 12);
  });

  it('both built-in recipes write every budget field with the explicit word', () => {
    const { getRecipe } = require('../lib/interactive/wizard/loader');
    for (const id of ['quick-example', 'retro-rpg-example']) {
      const { recipe } = getRecipe(id);
      const pin = recipe.steps.find((s) => s.id === 'apply-loop-settings');
      for (const key of ['budget.maxTokens', 'budget.maxPhases', 'budget.maxHours', 'budget.maxRuns']) {
        assert.equal(pin.patchTypes[key], 'numberOrUnlimited', `${recipe.id} ${key}`);
      }
    }
  });

  function loopJson(ids) {
    return {
      phases: [
        ...ids.map((id) => ({ id, prompt: 'x', eval: { command: 'npm test' } })),
        { id: 'eval', type: 'script', eval: { command: 'node scripts/eval/eval.js --json' } },
        { id: 'plan-next', type: 'plan-next' },
      ],
    };
  }

  it('phaseCount accepts m0-init style ids (m<digits> then end or "-")', () => {
    const ok = wizardChecks.phaseCount(loopJson(['m0-init', 'm1-count']), { exact: 2 });
    assert.equal(ok.level, 'pass', ok.message);
    const mixed = wizardChecks.phaseCount(loopJson(['m0', 'm1-count', 'M2-Story']), { exact: 3 });
    assert.equal(mixed.level, 'pass', mixed.message);
  });

  it('phaseCount still rejects wrong counts, gaps, and look-alike ids', () => {
    const wrong = wizardChecks.phaseCount(loopJson(['m0-init', 'm1-count', 'm2-x']), { exact: 2 });
    assert.equal(wrong.level, 'fail');
    const gap = wizardChecks.phaseCount(loopJson(['m0-init', 'm2-json']), { exact: 2 });
    assert.equal(gap.level, 'fail');
    assert.match(gap.message, /missing build phase m1/);
    // "m1x", "mild", "m" are not build milestones.
    const lookalike = wizardChecks.phaseCount(loopJson(['m0-init', 'm1x', 'mild']), { exact: 1 });
    assert.equal(lookalike.level, 'pass', lookalike.message);
  });
});
