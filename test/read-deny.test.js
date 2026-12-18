'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readDeny = require('../lib/read-deny');

describe('readDeny', () => {
  it('matches absolute deny globs', () => {
    const secret = path.join(os.tmpdir(), 'holdout-secret');
    const pat = pathMatches(`${secret}/**`);
    assert.ok(pat);
    function pathMatches(p) {
      return readDeny.pathMatchesDeny(`${secret}/sealed/answers.enc`.split(path.sep).join('/'), [p]);
    }
  });

  it('matches absolute deny glob through symlinked prefix (macOS /tmp vs /private/tmp)', () => {
    const realBase = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-abs-real-'));
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-abs-link-'));
    const linkBase = path.join(linkParent, 'base');
    fs.symlinkSync(realBase, linkBase);
    fs.mkdirSync(path.join(realBase, 'holdout'), { recursive: true });
    fs.writeFileSync(path.join(realBase, 'holdout', 'a.txt'), 'x');
    const pat = `${linkBase}/holdout/**`;
    assert.equal(readDeny.pathMatchesDeny(path.join(realBase, 'holdout', 'a.txt'), [pat]), pat);
    assert.equal(readDeny.pathMatchesDeny(path.join(linkBase, 'holdout', 'a.txt'), [pat]), pat);
    fs.rmSync(linkParent, { recursive: true, force: true });
    fs.rmSync(realBase, { recursive: true, force: true });
  });

  it('matches relative patterns against resolved absolute paths (holdout/sealed/**)', () => {
    const cwd = path.join(os.tmpdir(), `aflt-rd-rel-${process.pid}`);
    fs.mkdirSync(path.join(cwd, 'holdout', 'sealed'), { recursive: true });
  const target = path.join(cwd, 'holdout', 'sealed', 'answers.enc');
    const hit = readDeny.pathMatchesDeny(target.split(path.sep).join('/'), ['holdout/sealed/**'], { cwd });
    assert.equal(hit, 'holdout/sealed/**');
    assert.equal(
      readDeny.pathMatchesDeny(path.join(cwd, 'holdout', 'public', 'index.json').split(path.sep).join('/'), [
        'holdout/sealed/**',
      ], { cwd }),
      null
    );
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('matches non-existent path under symlinked cwd (macOS /var vs /private/var)', () => {
    const realCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-real-miss-'));
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-link-miss-'));
    const cwdLink = path.join(linkParent, 'cwd');
    fs.symlinkSync(realCwd, cwdLink);
    fs.mkdirSync(path.join(realCwd, 'holdout', 'sealed'), { recursive: true });
    const missing = path.join(realCwd, 'holdout', 'sealed', 'answers.enc');
    assert.equal(fs.existsSync(missing), false);
    assert.equal(readDeny.pathMatchesDeny(missing, ['holdout/sealed/**'], { cwd: cwdLink }), 'holdout/sealed/**');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-miss-'));
    const sid = 'sess-symlink-cwd-missing';
    fs.mkdirSync(path.join(home, 'runs', sid), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sid, 'calls.jsonl'),
      JSON.stringify({
        v: 1,
        toolCalls: [{ name: 'shell', args: { command: 'cat holdout/sealed/answers.enc' } }],
      }) + '\n'
    );
    const hits = readDeny.findReadDenials(sid, ['holdout/sealed/**'], { home, cwd: cwdLink });
    assert.equal(hits.length, 1);
    assert.match(hits[0].path, /answers\.enc/);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(linkParent, { recursive: true, force: true });
    fs.rmSync(realCwd, { recursive: true, force: true });
  });

  it('finds read denials when loop cwd is a symlink (macOS /var vs /private/var)', () => {
    const realCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-real-'));
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-link-'));
    const cwdLink = path.join(linkParent, 'cwd');
    fs.symlinkSync(realCwd, cwdLink);
    const secretFile = path.join(realCwd, 'holdout', 'answers.enc');
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, 'x');
    const secretCanonical = fs.realpathSync(secretFile);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-'));
    const sid = 'sess-symlink-cwd';
    fs.mkdirSync(path.join(home, 'runs', sid), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sid, 'calls.jsonl'),
      JSON.stringify({
        v: 1,
        toolCalls: [{ name: 'read', args: { path: secretCanonical } }],
      }) + '\n'
    );
    const hits = readDeny.findReadDenials(sid, ['holdout/**'], { home, cwd: cwdLink });
    assert.equal(hits.length, 1);
    assert.match(hits[0].path, /answers\.enc/);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(linkParent, { recursive: true, force: true });
    fs.rmSync(realCwd, { recursive: true, force: true });
  });

  it('finds read tool paths in calls.jsonl', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-cwd-'));
    const secretFile = path.join(cwd, 'holdout', 'answers.enc');
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, 'x');
    const sid = 'sess-read-deny';
    fs.mkdirSync(path.join(home, 'runs', sid), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sid, 'calls.jsonl'),
      JSON.stringify({
        v: 1,
        toolCalls: [{ name: 'read', args: { path: secretFile } }],
      }) + '\n'
    );
    const hits = readDeny.findReadDenials(sid, ['holdout/**'], { home, cwd });
    assert.equal(hits.length, 1);
    assert.match(hits[0].path, /answers\.enc/);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('finds shell tool commands that read denied paths', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-sh-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-sh-cwd-'));
    const sid = 'sess-shell-deny';
    fs.mkdirSync(path.join(home, 'runs', sid), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sid, 'calls.jsonl'),
      JSON.stringify({
        v: 1,
        toolCalls: [{ name: 'shell', args: { command: 'cat holdout/sealed/answers.enc' } }],
      }) + '\n'
    );
    const hits = readDeny.findReadDenials(sid, ['holdout/sealed/**'], { home, cwd });
    assert.equal(hits.length, 1);
    assert.match(hits[0].path, /sealed/);
    assert.equal(hits[0].tool, 'shell');
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });
});