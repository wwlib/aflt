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

test('start primer is listed first and points agents at the other guides', () => {
  const list = guides.listGuides();
  assert.equal(list[0].id, 'start');
  for (const q of ['primer', 'onboard']) assert.equal(guides.findGuide(q).guide.id, 'start');
  const text = guides.readGuide(list[0]);
  const ids = new Set(list.flatMap((g) => [g.id, ...g.aliases]));
  for (const [, ref] of text.matchAll(/aflt guide ([a-z0-9/-]+)/g)) assert.ok(ids.has(ref), `primer references unknown guide ${ref}`);
  assert.ok(guides.findGuide('how-to/retire-a-space').guide);
  const out = run();
  assert.match(out.stdout, /Read first: aflt guide start/);
  assert.ok(JSON.parse(run('--json').stdout).guides.every((g) => g.bytes > 0));
});

test('<cmd> --help prints just that command when it has no dedicated usage', () => {
  for (const cmd of ['spawn', 'wait', 'master']) {
    const r = spawnSync(process.execPath, [BIN, cmd, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, new RegExp(`^usage:\\n\\s+aflt ${cmd} `));
    assert.doesNotMatch(r.stdout, /aflt space create/);
  }
});
