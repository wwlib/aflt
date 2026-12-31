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

  it('caps total bytes, file count, and long lines', () => {
    const base = git(['rev-parse', 'HEAD']);
    const huge = 'x'.repeat(50_000);
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'huge.js'), `line1\n${huge}\n`);
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(path.join(repo, 'scripts', 'eval', `extra-${i}.js`), `e${i}\n`);
    }
    git(['add', '-A']);
    const hits = [{ path: 'scripts/eval/huge.js', pattern: 'scripts/**' }];
    for (let i = 0; i < 20; i++) {
      hits.push({ path: `scripts/eval/extra-${i}.js`, pattern: 'scripts/**' });
    }
    const summary = pp.summarizeProtectedDiff(repo, base, hits, {
      maxFiles: 3,
      maxTotalBytes: 800,
      maxLineChars: 40,
    });
    assert.equal(summary.truncated, true);
    assert.ok(summary.files.length <= 3);
    assert.ok(Buffer.byteLength(summary.text, 'utf8') <= 800);
    const excerpt = summary.files[0].excerpt || '';
    assert.ok(!excerpt.includes(huge.slice(0, 100)));
    const storable = pp.compactProtectedViolationDiffForState(summary);
    assert.ok(Buffer.byteLength(JSON.stringify(storable), 'utf8') < 20_000);
  });

  it('does not follow symlinks when reading untracked protected files', () => {
    const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-prot-secret-'));
    const secret = path.join(secretDir, 'secret.txt');
    fs.writeFileSync(secret, 'OUTSIDE_REPO_LEAK_314159');
    const link = path.join(repo, 'scripts', 'eval', 'via-symlink.js');
    try {
      fs.symlinkSync(secret, link);
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'ENOTSUP') {
        fs.rmSync(secretDir, { recursive: true, force: true });
        return;
      }
      throw e;
    }
    const base = git(['rev-parse', 'HEAD']);
    const summary = pp.summarizeProtectedDiff(repo, base, [
      { path: 'scripts/eval/via-symlink.js', pattern: 'scripts/**' },
    ]);
    assert.ok(summary.files[0].symlink);
    assert.ok(!JSON.stringify(summary).includes('OUTSIDE_REPO_LEAK'));
    fs.rmSync(secretDir, { recursive: true, force: true });
  });

  it('notes binary untracked protected files without embedding bytes', () => {
    const base = git(['rev-parse', 'HEAD']);
    const binPath = path.join(repo, 'scripts', 'eval', 'blob.bin');
    fs.writeFileSync(binPath, Buffer.from([0, 1, 2, 3, 0xff, 0xfe, 0xfd]));
    const summary = pp.summarizeProtectedDiff(repo, base, [
      { path: 'scripts/eval/blob.bin', pattern: 'scripts/**' },
    ]);
    assert.equal(summary.files[0].binary, true);
    assert.match(summary.files[0].excerpt, /binary/i);
  });

  it('uses literal git pathspecs for magic characters in filenames', () => {
    const base = git(['rev-parse', 'HEAD']);
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'a[1].js'), 'only-brackets\n');
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'a1.js'), 'innocent\n');
    git(['add', 'scripts/eval/a1.js', 'scripts/eval/a[1].js']);
    git(['commit', '-q', '-m', 'track both']);
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'a1.js'), 'innocent-changed\n');
    fs.writeFileSync(path.join(repo, 'scripts', 'eval', 'a[1].js'), 'changed-brackets\n');
    const summary = pp.summarizeProtectedDiff(repo, base, [
      { path: 'scripts/eval/a[1].js', pattern: 'scripts/**' },
    ]);
    assert.equal(summary.files.length, 1);
    assert.match(summary.text, /a\[1\]\.js/);
    assert.match(summary.files[0].excerpt || summary.text, /changed-brackets/);
    assert.ok(!summary.text.includes('innocent-changed'));
    assert.ok(summary.files[0].insertions >= 1);
  });
});