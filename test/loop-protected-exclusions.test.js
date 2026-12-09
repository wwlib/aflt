'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const pp = require('../lib/protected-paths');
const diagnose = require('../lib/loop-diagnose');
const evalCoverage = require('../lib/eval-coverage');

function git(dir, args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8' }
  );
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function mod(name) {
  for (const m of ['../lib/loop', '../lib/notify', '../lib/config', '../lib/memory', '../lib/registry']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
  return require(name);
}

describe('protected.paths "!" exclusions (#46)', () => {
  const hit = (patterns, file) => pp.matchProtected([file], patterns).length === 1;

  it('excludes a path from an earlier broad glob', () => {
    const list = ['eval/**', '!eval/notes.md'];
    assert.equal(hit(list, 'eval/score.mjs'), true);
    assert.equal(hit(list, 'eval/notes.md'), false);
    assert.equal(hit(['docs/**', '!docs/design.md'], 'docs/design.md'), false);
    assert.equal(hit(['docs/**', '!docs/design.md'], 'docs/spec.md'), true);
  });

  it('later entries win', () => {
    assert.equal(hit(['!x/a.js', 'x/**'], 'x/a.js'), true);
    assert.equal(hit(['x/**', '!x/sub/**', 'x/sub/keep.js'], 'x/sub/keep.js'), true);
    assert.equal(hit(['x/**', '!x/sub/**', 'x/sub/keep.js'], 'x/sub/other.js'), false);
    assert.equal(hit(['x/**', '!x/sub'], 'x/sub/deep/file.js'), false);
  });

  it('never protects eval/history.jsonl by default, even under eval/** or a directory entry', () => {
    assert.deepEqual(pp.DEFAULT_EXCLUDES, ['eval/history.jsonl']);
    assert.equal(hit(['eval/**'], 'eval/history.jsonl'), false);
    assert.equal(hit(['eval'], 'eval/history.jsonl'), false);
    assert.equal(hit(['**'], 'eval/history.jsonl'), false);
    assert.equal(hit(['eval/**'], 'eval/score.mjs'), true);
  });

  it('an exact user entry re-protects a default exclusion; a later "!" undoes it', () => {
    assert.equal(hit(['eval/history.jsonl'], 'eval/history.jsonl'), true);
    assert.equal(hit(['./eval/history.jsonl', 'eval/**'], 'eval/history.jsonl'), true);
    assert.equal(hit(['eval/history.jsonl', '!eval/**'], 'eval/history.jsonl'), false);
  });

  it('reports the pattern that protects each path', () => {
    const hits = pp.matchProtectedDetailed(
      ['eval/score.mjs', 'eval/fixtures/a.json', 'eval/history.jsonl', 'app.js'],
      ['eval/*.mjs', 'eval/fixtures/**', 'eval/**']
    );
    assert.deepEqual(hits, [
      { path: 'eval/score.mjs', pattern: 'eval/**' },
      { path: 'eval/fixtures/a.json', pattern: 'eval/**' },
    ]);
    assert.equal(
      pp.formatViolations(pp.matchProtectedDetailed(['eval/score.mjs'], ['eval/*.mjs'])),
      'eval/score.mjs (matched eval/*.mjs)'
    );
  });

  it('normalizeProtected accepts "!" entries and rejects bad ones', () => {
    const ok = pp.normalizeProtected({ paths: ['eval/**', '!./eval/notes.md'] }, 'd');
    assert.equal(ok.ok, true, ok.error);
    assert.deepEqual(ok.value.paths, ['eval/**', '!eval/notes.md']);
    const dup = pp.normalizeProtected({ paths: ['x/**', '!x/a', 'x/**'] }, 'd');
    assert.deepEqual(dup.value.paths, ['!x/a', 'x/**']);
    for (const [bad, re] of [
      [{ paths: ['!eval/**'] }, /at least one pattern to protect/],
      [{ paths: ['a', '!'] }, /needs a pattern after "!"/],
      [{ paths: ['a', '!/etc/x'] }, /relative to the loop cwd/],
      [{ paths: ['a', '!../x'] }, /relative to the loop cwd/],
      [{ paths: ['a', '!!x'] }, /relative to the loop cwd/],
    ]) {
      const r = pp.normalizeProtected(bad, 'd');
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(r.error, re);
    }
  });

  it('effectivePatterns keeps order so phase entries come after loop entries', () => {
    const definition = { protected: { paths: ['eval/**'] }, phases: [{ id: 'm1' }] };
    const phase = { id: 'm1', protected: { paths: ['!eval/report.md'] } };
    const list = pp.effectivePatterns(definition, phase);
    assert.deepEqual(list, ['eval/**', '!eval/report.md']);
    assert.equal(hit(list, 'eval/report.md'), false);
  });

  it('diagnosis still reads violation paths from the matched-pattern message', () => {
    const d = diagnose.diagnoseLoop(
      {
        name: 'x',
        status: 'failed',
        phaseId: 'm1',
        lastError:
          'phase m1 failed: protected path(s) changed since base abcdef012345: .agentfleet/loop.json (matched .agentfleet/**).',
      },
      {}
    );
    assert.equal(d.details.protectedBudgetOnly, true);
  });

  it('protectedFixturesLockSummary tolerates "!" entries', () => {
    const s = evalCoverage.protectedFixturesLockSummary({
      protected: { paths: ['eval/**', '!eval/history.jsonl'], fromPhase: 'eval' },
    });
    assert.match(s, /eval\/\*\*, !eval\/history\.jsonl/);
  });
});

describe('aflt loop protected exclusions in a run (#46)', () => {
  let home;
  let repo;
  let stubBin;
  let prev;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-protx-home-')));
    stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-protx-cwd-')));
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    git(repo, ['init', '-q', '-b', 'main']);
    fs.mkdirSync(path.join(repo, 'eval'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'eval', 'score.mjs'), 'base\n');
    fs.writeFileSync(path.join(repo, 'eval', 'history.jsonl'), '{"overall":1}\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function run(paths, onRun) {
    const loop = mod('../lib/loop');
    const def = {
      name: 'protx',
      cwd: repo,
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      protected: { paths },
      phases: [
        { id: 'build', engine: 'cursor', prompt: 'x', eval: { command: ['true'], exitCode: 0 }, maxFixAttempts: 1, onPass: 'none' },
      ],
    };
    const file = path.join(home, 'protx.json');
    fs.writeFileSync(file, JSON.stringify(def));
    const r = await loop.runFromFile(file, {
      fresh: true,
      env: { ...process.env, HOME: home, AGENTFLEET_HOME: home, AGENTFLEET_CURSOR_BIN: stubBin },
      allowExisting: true,
      ensureSession: async () => ({ id: 's1', title: 't', engine: 'cursor', cwd: repo, status: 'active' }),
      runPrompt: async () => {
        onRun();
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r1' };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'pass', stderr: '', cwd: repo }),
    });
    return { r, state: loop.loadState('protx') };
  }

  it('a phase that appends eval/history.jsonl passes under eval/**', async () => {
    const { r } = await run(['eval/**'], () => {
      fs.appendFileSync(path.join(repo, 'eval', 'history.jsonl'), '{"overall":2}\n');
    });
    assert.equal(r.status, 'completed', r.error);
  });

  it('names the matching pattern per path in the violation message', async () => {
    const { r, state } = await run(['eval/*.mjs', '!eval/notes.md'], () => {
      fs.writeFileSync(path.join(repo, 'eval', 'score.mjs'), 'tampered\n');
      fs.writeFileSync(path.join(repo, 'eval', 'notes.md'), 'ok\n');
    });
    assert.equal(r.status, 'failed');
    assert.match(state.lastError, /protected path\(s\) changed since base [0-9a-f]+: eval\/score\.mjs \(matched eval\/\*\.mjs\)\./);
    assert.deepEqual(state.phases.build.protectedViolation, ['eval/score.mjs']);
    assert.deepEqual(state.phases.build.protectedViolationMatches, [{ path: 'eval/score.mjs', pattern: 'eval/*.mjs' }]);
    const ev = state.history.find((h) => h.event === 'loop.phase.protected_violation');
    assert.deepEqual(ev.protectedViolation, ['eval/score.mjs']);
  });

  it('an explicit history.jsonl entry re-protects it', async () => {
    const { r, state } = await run(['eval/history.jsonl'], () => {
      fs.appendFileSync(path.join(repo, 'eval', 'history.jsonl'), '{"overall":2}\n');
    });
    assert.equal(r.status, 'failed');
    assert.match(state.lastError, /eval\/history\.jsonl \(matched eval\/history\.jsonl\)/);
  });
});
