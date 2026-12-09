'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const loopStatic = require('../lib/loop');
const ui = require('../templates/dashboard/dashboard.js');

const { evalGateFailures, evalPassed, buildFixPrompt, evalNoScoreJsonMessage } = loopStatic;

const ok = (stdout, stderr = '') => ({ code: 0, timedOut: false, stdout, stderr });
const json = (obj) => ok(JSON.stringify(obj));

describe('evalGateFailures (#50)', () => {
  it('names a missing tier in the issue scenario, with the count hint and ok:true note', () => {
    const spec = { exitCode: 0, minTiers: { reference: 80 } };
    const result = json({
      ok: true,
      overall: 100,
      tiers: { detection: 100 },
      counts: { reference: 0 },
    });
    const failures = evalGateFailures(spec, result);
    assert.equal(failures.length, 1);
    const [f] = failures;
    assert.equal(f.gate, 'minTiers.reference');
    assert.equal(f.kind, 'missing_tier');
    assert.match(f.reason, /^minTiers\.reference: tier missing from eval output \(needs >= 80\)/);
    assert.match(f.reason, /counts\.reference=0/);
    assert.match(f.reason, /ok: true/);
    assert.equal(evalPassed(spec, result), false);
  });

  it('returns [] when every gate passes or there is no contract', () => {
    const spec = { exitCode: 0, minOverall: 80, minTiers: { A: 80 }, noRegress: true };
    assert.deepEqual(evalGateFailures(spec, json({ overall: 90, tiers: { A: 85 } }), { baselineOverall: 90 }), []);
    assert.deepEqual(evalGateFailures({ exitCode: 0 }, ok('anything')), []);
  });

  it('reports no score JSON with the existing message', () => {
    const spec = { exitCode: 0, minTiers: { A: 80 } };
    const r = ok('plain text');
    const failures = evalGateFailures(spec, r);
    assert.deepEqual(failures, [{ gate: 'score', kind: 'no_score_json', reason: evalNoScoreJsonMessage(spec, r) }]);
  });

  it('covers minOverall missing and below', () => {
    const spec = { exitCode: 0, minOverall: 80 };
    assert.deepEqual(evalGateFailures(spec, json({ tiers: { A: 1 } })), [
      { gate: 'minOverall', kind: 'missing_overall', reason: 'minOverall: eval output has no numeric "overall"' },
    ]);
    assert.deepEqual(evalGateFailures(spec, json({ overall: 72 })), [
      { gate: 'minOverall', kind: 'below_min', reason: 'minOverall: 72 < 80' },
    ]);
  });

  it('covers minTiers no tiers, missing (null / non-numeric), below, and collects all', () => {
    const spec = { exitCode: 0, minTiers: { detection: 80, reference: 80, extra: 50 } };
    assert.deepEqual(evalGateFailures(spec, json({ overall: 90 })), [
      { gate: 'minTiers', kind: 'no_tiers', reason: 'minTiers: eval output has no "tiers" object' },
    ]);
    const failures = evalGateFailures(
      spec,
      json({ overall: 90, tiers: { detection: { score: 71 }, reference: null, extra: 'n/a' }, counts: { extra: 4 } })
    );
    assert.deepEqual(
      failures.map((f) => [f.gate, f.kind]),
      [
        ['minTiers.detection', 'below_min'],
        ['minTiers.reference', 'missing_tier'],
        ['minTiers.extra', 'missing_tier'],
      ]
    );
    assert.equal(failures[0].reason, 'minTiers.detection: 71 < 80');
    assert.equal(failures[1].reason, 'minTiers.reference: tier missing from eval output (needs >= 80)');
    assert.equal(failures[2].reason, 'minTiers.extra: tier missing from eval output (needs >= 50) (counts.extra=4)');
  });

  it('covers noRegress missing and regressed', () => {
    const spec = { exitCode: 0, noRegress: true };
    assert.equal(evalGateFailures(spec, json({ tiers: { A: 1 } }))[0].kind, 'missing_overall');
    assert.deepEqual(evalGateFailures(spec, json({ overall: 88 }), { baselineOverall: 91 }), [
      { gate: 'noRegress', kind: 'regressed', reason: 'noRegress: overall 88 < previous 91' },
    ]);
  });

  it('covers passRegex with and without a contract', () => {
    assert.deepEqual(evalGateFailures({ exitCode: 0, passRegex: 'PASS' }, ok('FAIL')), [
      { gate: 'passRegex', kind: 'no_match', reason: 'passRegex: output did not match /PASS/' },
    ]);
    assert.equal(evalGateFailures({ exitCode: 0, passRegex: '(' }, ok('x'))[0].kind, 'invalid_regex');
    const withContract = evalGateFailures(
      { exitCode: 0, minOverall: 50, passRegex: 'PASS' },
      json({ ok: true, overall: 90 })
    );
    assert.equal(withContract.length, 1);
    assert.equal(withContract[0].kind, 'no_match');
    assert.match(withContract[0].reason, /the scorer reported ok: true, but this gate failed/);
  });

  it('evaluates the contract even when the exit code is wrong', () => {
    const spec = { exitCode: 0, minOverall: 80 };
    const r = { code: 1, timedOut: false, stdout: JSON.stringify({ overall: 10 }), stderr: '' };
    assert.equal(evalGateFailures(spec, r)[0].kind, 'below_min');
    assert.equal(evalPassed(spec, r), false);
  });
});

describe('evalPassed stays a wrapper (#50)', () => {
  const cases = [
    [{ exitCode: 0 }, ok('x'), true],
    [{ exitCode: 0 }, { code: 1, timedOut: false, stdout: '', stderr: '' }, false],
    [{ exitCode: 0 }, { code: 0, timedOut: true, stdout: '', stderr: '' }, false],
    [{ exitCode: 0, passRegex: 'ok' }, ok('all ok'), true],
    [{ exitCode: 0, passRegex: 'ok' }, ok('nope'), false],
    [{ exitCode: 0, minOverall: 80 }, json({ overall: 80 }), true],
    [{ exitCode: 0, minOverall: 80 }, json({ overall: 79.9 }), false],
    [{ exitCode: 0, minOverall: 80 }, ok('no json'), false],
    [{ exitCode: 0, minTiers: { A: 50 } }, json({ tiers: { A: { score: 50 } } }), true],
    [{ exitCode: 0, minTiers: { A: 50 } }, json({ tiers: { A: true } }), false],
    [{ exitCode: 0, minTiers: { A: 50 } }, json({ overall: 1 }), false],
    [{ exitCode: 0, minTiers: {} }, ok('no json'), true],
    [{ exitCode: 0, minOverall: 10, passRegex: '(' }, json({ overall: 50 }), false],
    [{ exitCode: 0, minOverall: 10, passRegex: 'overall' }, json({ overall: 50 }), true],
  ];
  for (const [spec, result, expected] of cases) {
    it(`${JSON.stringify(spec)} on ${JSON.stringify(result.stdout)} -> ${expected}`, () => {
      assert.equal(evalPassed(spec, result), expected);
    });
  }
});

describe('buildFixPrompt lists failed gates (#50)', () => {
  it('puts Failed gates before ## Phase and keeps the eval output', () => {
    const prompt = buildFixPrompt(
      { id: 'm0', eval: { exitCode: 0 } },
      {
        code: 0,
        timedOut: false,
        stdout: '{"overall":100}',
        stderr: '',
        gateFailures: [{ gate: 'minTiers.reference', kind: 'missing_tier', reason: 'minTiers.reference: tier missing' }],
      }
    );
    const gatesAt = prompt.indexOf('Failed gates:');
    assert.ok(gatesAt > 0, prompt);
    assert.ok(gatesAt < prompt.indexOf('## Phase'));
    assert.match(prompt, /- minTiers\.reference \(missing_tier\): minTiers\.reference: tier missing/);
    assert.match(prompt, /check the dataset\/config that produces it/);
    assert.match(prompt, /## Eval output\n\{"overall":100\}/);
  });

  it('adds nothing without gate failures', () => {
    const prompt = buildFixPrompt({ id: 'm0' }, { code: 1, timedOut: false, stdout: 'x', stderr: '' });
    assert.doesNotMatch(prompt, /Failed gates:/);
  });
});

function clearMods() {
  for (const m of ['../lib/loop', '../lib/registry', '../lib/config', '../lib/memory', '../lib/notify']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

describe('loop runner names failed gates and keeps retrying (#50)', () => {
  let home;
  let fleet;
  let cwd;
  let prev;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-gates-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-gates-cwd-'));
    spawnSync('git', ['init'], { cwd, encoding: 'utf8' });
    fs.writeFileSync(path.join(cwd, 'README.md'), '# gates\n');
    spawnSync('git', ['-C', cwd, 'add', 'README.md'], { encoding: 'utf8' });
    spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init'], {
      encoding: 'utf8',
    });
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    fleet = path.join(home, 'fleet');
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = fleet;
    fs.mkdirSync(fleet, { recursive: true });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const missingTier = JSON.stringify({
    ok: true,
    overall: 100,
    tiers: { detection: 100 },
    counts: { reference: 0 },
  });
  const green = JSON.stringify({ ok: true, overall: 100, tiers: { detection: 100, reference: 90 } });

  it('retries with the gate named, escalates with gateFailures, then clears them on pass', async () => {
    const loop = require('../lib/loop');
    const name = 'gates';
    const def = {
      name,
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 20, maxHours: 1 },
      escalation: { afterFailedRounds: 3, event: 'loop.needs_human' },
      phases: [
        {
          id: 'm0',
          session: `${name}-m0`,
          prompt: 'build it',
          eval: { command: ['true'], exitCode: 0, minTiers: { reference: 80 } },
          maxFixAttempts: 2,
          onPass: 'none',
        },
      ],
    };
    const prompts = [];
    const reports = [];
    let evalOut = missingTier;
    const harness = (fresh) => ({
      env: process.env,
      fresh,
      ...(fresh ? {} : { resume: true }),
      ensureSession: async () => ({ id: 'sess-g', title: 'gates-m0', engine: 'cursor', cwd, status: 'active' }),
      runPrompt: async (_session, prompt) => {
        prompts.push(prompt);
        if (prompts.length === 2) reports.push(loop.statusReport(name));
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '' };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: evalOut, stderr: '', cwd }),
    });

    const r = await loop.runLoop(def, harness(true));
    assert.equal(r.status, 'needs_human');
    assert.equal(prompts.length, 3, 'initial run + 2 fix attempts');

    const evalFailed = r.state.history.filter((h) => h.event === 'loop.phase.eval_failed');
    assert.equal(evalFailed.length, 2);
    assert.match(evalFailed[0].summary, /^eval gate failed: minTiers\.reference: tier missing/);
    assert.match(evalFailed[0].summary, /fix attempt 1\/2$/);

    for (const p of prompts.slice(1)) {
      assert.match(p, /Failed gates:/);
      assert.match(p, /minTiers\.reference/);
    }
    assert.doesNotMatch(prompts[0], /Failed gates:/);

    const ps = r.state.phases.m0;
    assert.equal(ps.gateFailures.length, 1);
    assert.equal(ps.gateFailures[0].gate, 'minTiers.reference');
    assert.equal(ps.lastEval.gateFailures[0].kind, 'missing_tier');
    assert.equal(
      ps.lastError,
      'phase m0 failed after 2 fix attempt(s); gate(s) failed: minTiers.reference (tier missing from eval output)'
    );
    assert.match(r.state.lastError, /minTiers\.reference/);

    const bundle = JSON.parse(fs.readFileSync(loop.needsHumanPath(name), 'utf8'));
    assert.equal(bundle.gateFailures[0].gate, 'minTiers.reference');
    assert.match(bundle.lastError, /^Failed gates: minTiers\.reference: tier missing from eval output \(needs >= 80\)/);
    assert.deepEqual(r.state.lastNeedsHumanBundle.gateFailures, bundle.gateFailures);

    // While the fix attempt was running, status showed the failing gate.
    assert.equal(reports.length, 1);
    assert.equal(reports[0].status, 'running');
    assert.equal(reports[0].gateFailures[0].gate, 'minTiers.reference');
    const pipeM0 = reports[0].pipeline.find((p) => p.id === 'm0');
    assert.equal(pipeM0.gateFailures[0].gate, 'minTiers.reference');
    assert.match(pipeM0.lastError, /^gate failed: minTiers\.reference \(tier missing from eval output\)/);

    const cards = ui.renderLoopPhaseCards(reports[0].pipeline);
    assert.match(cards, /loops-phase-gates/);
    assert.match(cards, /minTiers\.reference/);
    const detail = ui.renderLoopDetailHtml(reports[0]);
    assert.match(detail, /Failed gates/);
    assert.match(detail, /loops-detail-gates/);
    assert.notEqual(
      ui.loopSyncSignature(reports[0]),
      ui.loopSyncSignature({ ...reports[0], gateFailures: [] })
    );

    const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'af.js'), 'loop', 'status', name], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, AGENTFLEET_HOME: fleet },
      timeout: 30000,
    });
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /\nfailed gates:\n {2}- minTiers\.reference: tier missing from eval output/);

    evalOut = green;
    const resumed = await loop.resumeLoop(name, harness(false));
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.state.phases.m0.gateFailures, undefined);
    assert.deepEqual(loop.statusReport(name).gateFailures, []);
  });
});

describe('dashboard renders gate failures safely (#50)', () => {
  it('escapes gate text', () => {
    const html = ui.renderLoopGateFailures([{ gate: '<x>', kind: 'k', reason: '<b>r</b>' }], 'loops-phase-gates');
    assert.match(html, /&lt;x&gt;/);
    assert.doesNotMatch(html, /<b>r<\/b>/);
    assert.equal(ui.renderLoopGateFailures([], 'x'), '');
  });
});
