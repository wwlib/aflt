'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const guides = require('../lib/guides');

const BIN = path.join(__dirname, '..', 'bin', 'af.js');
const run = (...args) => spawnSync(process.execPath, [BIN, 'guide', ...args], { encoding: 'utf8' });

test('guide resolves loop-guide and tutorial aliases to shipped files', () => {
  const lg = guides.findGuide('loop-guide').guide;
  assert.equal(lg.path, path.join(guides.PKG_ROOT, 'templates', 'loop-guide.md'));
  for (const q of ['tutorial/09', 'tutorial/loops', 'TUTORIAL/09-LOOPS']) {
    assert.equal(guides.findGuide(q).guide.id, 'tutorial/09-loops', q);
  }
  const amb = guides.findGuide('loops');
  assert.match(amb.error, /ambiguous/);
  assert.ok(amb.candidates.length >= 2);
});

test('aflt guide prints text, path, url and json', () => {
  const text = run('loop-guide');
  assert.equal(text.status, 0);
  assert.equal(text.stdout, fs.readFileSync(path.join(guides.PKG_ROOT, 'templates', 'loop-guide.md'), 'utf8'));

  const p = run('tutorial/loops', '--path');
  assert.equal(p.stdout.trim(), path.join(guides.PKG_ROOT, 'docs', 'tutorial', '09-loops.md'));

  const u = run('loop-guide', '--url');
  assert.match(u.stdout.trim(), /^https:\/\/github\.com\/wwlib\/aflt\/blob\/v\d+\.\d+\.\d+\/templates\/loop-guide\.md$/);

  const list = JSON.parse(run('--json').stdout);
  assert.ok(list.guides.some((g) => g.id === 'agents'));

  const one = JSON.parse(run('agents', '--json').stdout);
  assert.equal(one.id, 'agents');
  assert.match(one.text, /AgentFleet/);

  const bad = run('nope');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown guide "nope"/);
});
