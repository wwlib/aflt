'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const holdout = require('../lib/holdout');

const AF_JS = path.join(__dirname, '..', 'bin', 'af.js');

describe('aflt holdout library', () => {
  it('init, seal, and score without leaking answers on stdout', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-'));
    const key = path.join(tmp, 'key.bin');
    const r = holdout.initHoldout(tmp, { keyPath: key });
    assert.equal(r.ok, true);
    fs.writeFileSync(
      path.join(tmp, 'public/index.json'),
      JSON.stringify({
        version: 1,
        cases: [
          { id: 'c1', prompt: 'p1', type: 'exact' },
          { id: 'c2', prompt: 'p2', type: 'exact', control: true },
        ],
      })
    );
    fs.writeFileSync(
      path.join(tmp, 'sealed', 'answers.json'),
      JSON.stringify({ c1: 'yes', c2: 'no' })
    );
    const sealed = holdout.sealHoldout(tmp);
    assert.equal(sealed.ok, true);
    assert.equal(sealed.caseCount, 2);
    const pred = path.join(tmp, 'pred.json');
    fs.writeFileSync(pred, JSON.stringify({ cases: [{ id: 'c1', answer: 'yes' }, { id: 'c2', answer: 'no' }] }));
    const score = holdout.scoreHoldout(tmp, { predictions: pred, judgeDryRun: true });
    assert.equal(score.ok, true);
    assert.equal(score.overall, 100);
    assert.equal(score.judgeParseFailures, 0);
    const st = holdout.statusHoldout(tmp);
    assert.equal(st.caseCount, 2);
    assert.equal(st.controls, 1);
    assert.ok(st.lastScore);
  });

  it('rejects --key inside the git repository', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-git-'));
    fs.mkdirSync(path.join(root, '.git'));
    const holdDir = path.join(root, 'holdout');
    const badKey = path.join(root, 'sealed.key');
    const r = holdout.initHoldout(holdDir, { keyPath: badKey });
    assert.equal(r.ok, false);
    assert.match(r.error, /must not be inside the git repository/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('detects git worktrees where .git is a file', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-wt-'));
    fs.writeFileSync(path.join(root, '.git'), 'gitdir: /tmp/fake-gitdir\n');
    const badKey = path.join(root, 'key.bin');
    const r = holdout.initHoldout(path.join(root, 'holdout'), { keyPath: badKey });
    assert.equal(r.ok, false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects a dangling symlink --key whose target is inside the repository', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-dangle-'));
    fs.mkdirSync(path.join(root, '.git'));
    const inside = path.join(root, 'keys', 'would-be.key');
    const linkDir = path.join(os.tmpdir(), `aflt-ho-dangle-link-${process.pid}`);
    fs.mkdirSync(linkDir, { recursive: true });
    const dangling = path.join(linkDir, 'key.link');
    fs.symlinkSync(inside, dangling);
    assert.equal(fs.existsSync(dangling), false);
    const r = holdout.initHoldout(path.join(root, 'holdout'), { keyPath: dangling });
    assert.equal(r.ok, false);
    assert.equal(fs.existsSync(inside), false);
    const cli = spawnSync(
      process.execPath,
      [AF_JS, 'holdout', 'init', path.join(root, 'holdout'), '--key', dangling, '--json'],
      { encoding: 'utf8', env: { ...process.env, AGENTFLEET_TEST_HERMETIC: '1' } }
    );
    assert.notEqual(cli.status, 0);
    assert.equal(fs.existsSync(inside), false);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(linkDir, { recursive: true, force: true });
  });

  it('rejects --key when a symlink resolves inside the repository', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-sym-'));
    fs.mkdirSync(path.join(root, '.git'));
    const target = path.join(root, 'inner', 'real.key');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
    const linkDir = path.join(os.tmpdir(), `aflt-ho-link-${process.pid}`);
    fs.mkdirSync(linkDir, { recursive: true });
    const link = path.join(linkDir, 'key.link');
    fs.symlinkSync(target, link);
    const r = holdout.initHoldout(path.join(root, 'holdout'), { keyPath: link });
    assert.equal(r.ok, false);
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(linkDir, { recursive: true, force: true });
  });

  it('does not chmod pre-existing parent directories for a custom --key path', () => {
    const tmpMode = fs.statSync(os.tmpdir()).mode & 0o777;
    const keyPath = path.join(os.tmpdir(), `aflt-ho-custom-${process.pid}`, 'nested', 'k.key');
    const holdRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-nchmod-'));
    fs.mkdirSync(path.join(holdRoot, '.git'));
    const r = holdout.initHoldout(path.join(holdRoot, 'holdout'), { keyPath });
    assert.equal(r.ok, true);
    assert.equal(fs.statSync(os.tmpdir()).mode & 0o777, tmpMode);
    fs.rmSync(path.dirname(path.dirname(keyPath)), { recursive: true, force: true });
    fs.rmSync(holdRoot, { recursive: true, force: true });
  });

  it('CLI holdout init exits 1 with --json when --key is inside the repo', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-cli-'));
    fs.mkdirSync(path.join(root, '.git'));
    const run = spawnSync(
      process.execPath,
      [AF_JS, 'holdout', 'init', path.join(root, 'holdout'), '--key', path.join(root, 'bad.key'), '--json'],
      { encoding: 'utf8', env: { ...process.env, AGENTFLEET_TEST_HERMETIC: '1' } }
    );
    assert.notEqual(run.status, 0);
    const body = JSON.parse(run.stdout);
    assert.equal(body.ok, false);
    assert.match(body.error, /must not be inside the git repository/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('rejects a circular symlink --key path without hanging', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-cycle-'));
    fs.mkdirSync(path.join(root, '.git'));
    const a = path.join(root, 'link-a');
    const b = path.join(root, 'link-b');
    fs.symlinkSync(b, a);
    fs.symlinkSync(a, b);
    const keyPath = path.join(a, 'key.bin');
    const r = holdout.initHoldout(path.join(root, 'holdout'), { keyPath });
    assert.equal(r.ok, false);
    assert.match(r.error, /symlink loop|too many symlink components/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('creates the key parent directory with mode 0700', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-mode-'));
    const keyParent = path.join(root, 'private', 'keys');
    const keyPath = path.join(keyParent, 'holdout.key');
    const r = holdout.initHoldout(path.join(root, 'holdout'), { keyPath });
    assert.equal(r.ok, true);
    const st = fs.statSync(keyParent);
    assert.equal(st.mode & 0o777, 0o700);
    const keySt = fs.statSync(keyPath);
    assert.equal(keySt.mode & 0o777, 0o600);
    fs.rmSync(root, { recursive: true, force: true });
  });
});