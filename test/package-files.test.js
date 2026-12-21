'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function packList() {
  const r = spawnSync('npm', ['pack', '--dry-run'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const files = [];
  for (const line of (r.stderr + r.stdout).split('\n')) {
    const m = line.match(/^\s*npm notice\s+\d+(?:\.\d+)?(?:[kKmM]?B)\s+(.+)$/);
    if (m) files.push(m[1]);
  }
  assert.ok(files.length > 0, 'expected npm pack --dry-run file list');
  return files;
}

test('npm pack excludes docs/images and assets but keeps guide markdown', () => {
  const files = packList();
  const images = files.filter((f) => f.startsWith('docs/images/'));
  const assets = files.filter((f) => f.startsWith('assets/'));
  assert.equal(images.length, 0, `unexpected docs/images in pack: ${images.join(', ')}`);
  assert.equal(assets.length, 0, `unexpected assets in pack: ${assets.join(', ')}`);
  assert.ok(files.some((f) => f === 'docs/tutorial/09-loops.md'));
  assert.ok(files.some((f) => f === 'docs/reference/loop-runner.md'));
  assert.ok(files.some((f) => f === 'docs/agent-primer.md'));
});