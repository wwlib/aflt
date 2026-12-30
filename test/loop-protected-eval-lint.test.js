'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const targetVersion = require('../lib/loop-target-version');
const lint = require('../lib/loop-protected-eval-lint');
const loop = require('../lib/loop');
const pp = require('../lib/protected-paths');

describe('loop target version inference', () => {
  it('reads compact phase ids and semvers from goal', () => {
    const v = targetVersion.inferLoopTargetVersions({
      name: 'high-noon',
      goal: 'Ship 0.6.8',
      phases: [{ id: 'v068', eval: { command: ['bash', 'scripts/eval-v068.sh'] } }],
    });
    assert.deepEqual(v, ['0.6.8']);
  });

  it('returns empty when no version hint exists', () => {
    assert.deepEqual(targetVersion.inferLoopTargetVersions({ name: 'x', phases: [{ id: 'build' }] }), []);
  });
});

describe('protected eval script lint', () => {
  let tmp;
  let repo;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-eval-lint-')));
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('warns when protected eval script checks an older semver', () => {
    const script = path.join(repo, 'scripts', 'eval-v068.sh');
    fs.writeFileSync(
      script,
      '#!/bin/bash\ngrep -q "version: 0\\.6\\.7" plugin.yml\ngrep -q "0\\.6\\.7" build.gradle.kts\n'
    );
    const def = {
      name: 'lint-loop',
      cwd: repo,
      protected: { paths: ['scripts/**'] },
      phases: [
        {
          id: 'v068',
          prompt: 'work',
          eval: { command: ['bash', 'scripts/eval-v068.sh'], exitCode: 0 },
        },
      ],
    };
    const validated = loop.validateDefinition(def, { checkCwd: false });
    assert.equal(validated.ok, true);
    const codes = (validated.warnings || []).map((w) => w.code);
    assert.ok(codes.includes('protected-eval-version-mismatch'), codes.join(', '));
    const msg = validated.warnings.find((w) => w.code === 'protected-eval-version-mismatch').message;
    assert.match(msg, /0\.6\.7/);
    assert.match(msg, /0\.6\.8/);
    assert.match(msg, /eval-v068\.sh/);
  });

  it('does not warn when script versions match target', () => {
    const script = path.join(repo, 'scripts', 'eval-v068.sh');
    fs.writeFileSync(script, 'grep -q "0\\.6\\.8" plugin.yml\n');
    const def = {
      name: 'lint-ok',
      cwd: repo,
      protected: { paths: ['scripts/**'] },
      phases: [
        {
          id: 'v068',
          prompt: 'work',
          eval: { command: ['bash', 'scripts/eval-v068.sh'], exitCode: 0 },
        },
      ],
    };
    const validated = loop.validateDefinition(def, { checkCwd: false });
    assert.equal(validated.ok, true);
    assert.equal(
      (validated.warnings || []).filter((w) => w.code === 'protected-eval-version-mismatch').length,
      0
    );
  });
});

describe('summarizeProtectedDiff', () => {
  let tmp;
  let repo;

  function git(args) {
    const { spawnSync } = require('child_process');
    const r = spawnSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, encoding: 'utf8' }
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-prot-diff-')));
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(repo, 'scripts', 'eval'), { recursive: true });
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'bot.js'), 'base\n');
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'init']);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('includes line delta and excerpt for changed protected files', () => {
    const base = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'bot.js'), 'base\ntampered\n');
    const summary = pp.summarizeProtectedDiff(repo, base, [
      { path: 'scripts/eval/bot.js', pattern: 'scripts/**' },
    ]);
    assert.equal(summary.files.length, 1);
    assert.ok(summary.files[0].insertions >= 1);
    assert.match(summary.text, /scripts\/eval\/bot\.js/);
    assert.match(summary.text, /\+/);
    assert.match(summary.text, /tampered/);
  });
});