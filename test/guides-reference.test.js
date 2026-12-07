'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const guides = require('../lib/guides');

const BIN = path.join(__dirname, '..', 'bin', 'af.js');
const run = (...args) => spawnSync(process.execPath, [BIN, 'guide', ...args], { encoding: 'utf8' });
const REF_DIR = path.join(guides.PKG_ROOT, 'docs', 'reference');

test('docs/reference/*.md are listed as reference/<stem> with bare-stem aliases when free', () => {
  const files = fs.readdirSync(REF_DIR).filter((f) => f.endsWith('.md')).sort();
  assert.ok(files.length >= 17, `expected reference pages, got ${files.length}`);
  const list = guides.listGuides();
  const byId = new Map(list.map((g) => [g.id, g]));

  for (const f of files) {
    const stem = f.replace(/\.md$/, '');
    const id = `reference/${stem}`;
    const g = byId.get(id);
    assert.ok(g, `missing guide ${id}`);
    assert.equal(g.group, guides.GROUP_REFERENCE);
    assert.equal(g.path, path.join(REF_DIR, f));
    assert.ok(g.bytes > 0);
  }

  // Non-colliding stems resolve via bare alias.
  assert.equal(guides.findGuide('caveats').guide.id, 'reference/caveats');
  assert.equal(guides.findGuide('command-reference').guide.id, 'reference/command-reference');
  assert.equal(guides.findGuide('loop-runner').guide.id, 'reference/loop-runner');

  // Colliding stems keep the existing template guides.
  assert.equal(guides.findGuide('agent-docs').guide.id, 'agent-docs');
  assert.match(guides.findGuide('agent-docs').guide.path, /templates[/\\]AGENT-DOCS\.md$/);
  assert.equal(guides.findGuide('documentarian').guide.id, 'documentarian');
  assert.match(guides.findGuide('documentarian').guide.path, /templates[/\\]documentarian\.md$/);

  // Reference pages remain reachable under their full ids.
  assert.equal(guides.findGuide('reference/agent-docs').guide.id, 'reference/agent-docs');
  assert.equal(guides.findGuide('reference/documentarian').guide.id, 'reference/documentarian');
});

test('moved README sibling pages and virtual reference index are listed', () => {
  const list = guides.listGuides();
  const byId = new Map(list.map((g) => [g.id, g]));
  for (const id of ['whats-new', 'features', 'screenshots', 'cli-commands-quickstart']) {
    const g = byId.get(id);
    assert.ok(g, `missing ${id}`);
    assert.equal(g.group, guides.GROUP_REFERENCE);
    assert.ok(!g.virtual);
  }

  const index = byId.get('reference');
  assert.ok(index);
  assert.equal(index.virtual, true);
  assert.equal(index.group, guides.GROUP_REFERENCE);
  assert.deepEqual(index.aliases, ['reference-index']);
  assert.equal(index.path, REF_DIR);
  assert.match(index.url, /\/tree\/v\d+\.\d+\.\d+\/docs\/reference$/);

  const text = guides.readGuideText(index);
  const refGroup = list.filter((g) => g.group === guides.GROUP_REFERENCE && g.id !== 'reference');
  for (const g of refGroup) {
    assert.match(text, new RegExp(`\\b${g.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), g.id);
  }
  assert.equal(guides.findGuide('reference-index').guide.id, 'reference');
});

test('aflt guide readme appends reference list; --path stays the README file', () => {
  const readmePath = path.join(guides.PKG_ROOT, 'README.md');
  const readmeBody = fs.readFileSync(readmePath, 'utf8');
  const printed = run('readme');
  assert.equal(printed.status, 0);
  assert.ok(printed.stdout.startsWith(readmeBody.trimEnd()) || printed.stdout.startsWith(readmeBody));
  assert.match(printed.stdout, /\n\n---\n/, 'blank line before appendix --- so Markdown does not treat it as a setext underline');
  assert.match(printed.stdout, /Reference pages \(moved out of this README; read with aflt guide <name>\)/);
  assert.match(printed.stdout, /aflt guide reference`/);
  assert.match(printed.stdout, /aflt guide reference\/loop-runner`/);
  assert.match(printed.stdout, /aflt guide whats-new`/);

  const p = run('readme', '--path');
  assert.equal(p.status, 0);
  assert.equal(p.stdout.trim(), readmePath);

  const j = JSON.parse(run('readme', '--json').stdout);
  assert.equal(j.path, readmePath);
  assert.match(j.text, /Reference pages \(moved out of this README/);
  assert.ok(j.text.startsWith(readmeBody.trimEnd()) || j.text.startsWith(readmeBody));
});

test('aflt guide listing shows reference group header; JSON has group fields', () => {
  const out = run();
  assert.equal(out.status, 0);
  assert.match(out.stdout, /Reference \(moved out of the README\)/);
  assert.match(out.stdout, /reference\/loop-runner/);
  assert.match(out.stdout, /whats-new/);

  const list = JSON.parse(run('--json').stdout);
  assert.ok(list.guides.every((g) => typeof g.group === 'string' && g.group.length > 0));
  const virt = list.guides.find((g) => g.id === 'reference');
  assert.equal(virt.virtual, true);
  assert.equal(virt.group, guides.GROUP_REFERENCE);
  assert.ok(list.guides.every((g) => g.bytes > 0));
});

test('partial match for loops stays ambiguous after reference pages', () => {
  const amb = guides.findGuide('loops');
  assert.match(amb.error, /ambiguous/);
  assert.ok(amb.candidates.length >= 2);
});
