'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  versionTag,
  extractChangelogSection,
  releaseTagAndGithub,
} = require('../scripts/release-tag-github.js');

test('versionTag prefixes v', () => {
  assert.equal(versionTag('0.1.2'), 'v0.1.2');
});

test('extractChangelogSection reads version block with optional date', () => {
  const md = `# Changelog

## Unreleased

- foo

## 0.1.2 (2026-12-22)

- Bar item

## 0.1.1

- older
`;
  assert.equal(extractChangelogSection(md, '0.1.2'), '- Bar item');
  assert.equal(extractChangelogSection(md, '0.1.1'), '- older');
  assert.equal(extractChangelogSection(md, '9.9.9'), null);
});

test('releaseTagAndGithub creates tag, push, and gh release', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rel-tag-'));
  fs.writeFileSync(
    path.join(root, 'CHANGELOG.md'),
    `## Unreleased\n\n## 0.1.2\n\n- shipped\n`
  );
  const calls = [];
  const spawnImpl = (cmd, args) => {
    calls.push({ cmd, args });
    return { status: 0 };
  };
  const result = await releaseTagAndGithub({
    version: '0.1.2',
    root,
    spawnImpl,
    remoteTagExistsFn: () => false,
  });
  assert.equal(result.action, 'created');
  assert.deepEqual(
    calls.map((c) => [c.cmd, c.args[0], c.args[1]]),
    [
      ['git', 'tag', 'v0.1.2'],
      ['git', 'push', 'origin'],
      ['gh', 'release', 'create'],
    ]
  );
  const ghCall = calls[2];
  assert.ok(ghCall.args.includes('--latest'));
  assert.ok(ghCall.args.includes('--notes-file'));
});

test('releaseTagAndGithub skips when remote tag exists', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rel-tag-'));
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), '## 0.1.1\n\n- x\n');
  let spawned = false;
  const result = await releaseTagAndGithub({
    version: '0.1.1',
    root,
    spawnImpl: () => {
      spawned = true;
      return { status: 0 };
    },
    remoteTagExistsFn: () => true,
  });
  assert.equal(result.action, 'skip-tag-exists');
  assert.equal(spawned, false);
});