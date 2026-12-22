'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');

const {
  versionPublishedUrl,
  isVersionOnRegistry,
  releasePublish,
} = require('../scripts/release-publish.js');

test('versionPublishedUrl encodes scoped package names', () => {
  assert.equal(
    versionPublishedUrl('@wwlib/aflt', '0.1.1'),
    'https://registry.npmjs.org/@wwlib%2Faflt/0.1.1'
  );
  assert.equal(
    versionPublishedUrl('lodash', '4.17.21'),
    'https://registry.npmjs.org/lodash/4.17.21'
  );
});

test('isVersionOnRegistry treats 200 as published and 404 as absent', async () => {
  const fetch200 = async () => ({ status: 200, text: async () => '' });
  const fetch404 = async () => ({ status: 404, text: async () => '' });
  assert.equal(await isVersionOnRegistry('@wwlib/aflt', '0.1.1', fetch200), true);
  assert.equal(await isVersionOnRegistry('@wwlib/aflt', '9.9.9', fetch404), false);
});

test('isVersionOnRegistry rejects other HTTP statuses', async () => {
  const fetch500 = async () => ({ status: 500, text: async () => 'boom' });
  await assert.rejects(
    () => isVersionOnRegistry('@wwlib/aflt', '1.0.0', fetch500),
  /registry check failed: HTTP 500/
  );
});

test('releasePublish skips npm when version is already on the registry', async () => {
  let spawned = false;
  const fetch200 = async () => ({ status: 200, text: async () => '' });
  const result = await releasePublish({
    root: path.join(__dirname, '..'),
    fetchImpl: fetch200,
    spawnImpl: () => {
      spawned = true;
      return { status: 0 };
    },
  });
  assert.equal(result.action, 'skip');
  assert.equal(result.name, '@wwlib/aflt');
  assert.equal(spawned, false);
});

test('releasePublish runs npm publish when version is not on the registry', async () => {
  const fetch404 = async () => ({ status: 404, text: async () => '' });
  let argv;
  const result = await releasePublish({
    root: path.join(__dirname, '..'),
    fetchImpl: fetch404,
    spawnImpl: (cmd, args, opts) => {
      argv = { cmd, args, cwd: opts.cwd };
      return { status: 0 };
    },
  });
  assert.equal(result.action, 'publish');
  assert.deepEqual(argv, {
    cmd: 'npm',
    args: ['publish', '--provenance', '--access', 'public'],
    cwd: path.join(__dirname, '..'),
  });
});

test('releasePublish surfaces npm publish failure', async () => {
  const fetch404 = async () => ({ status: 404, text: async () => '' });
  await assert.rejects(
    () =>
      releasePublish({
        root: path.join(__dirname, '..'),
        fetchImpl: fetch404,
        spawnImpl: () => ({ status: 1 }),
      }),
    /npm publish exited 1/
  );
});

test('release publish main path writes GitHub Actions outputs on publish', async () => {
  const { writeReleaseStepOutputs } = require('../scripts/release-github-output.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rel-pub-'));
  const outputPath = path.join(dir, 'output');
  writeReleaseStepOutputs({ action: 'publish', version: '1.2.3' }, { outputPath });
  const text = fs.readFileSync(outputPath, 'utf8');
  assert.match(text, /published=true/);
  assert.match(text, /version=1\.2\.3/);
});