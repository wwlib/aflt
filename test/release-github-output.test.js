'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeReleaseStepOutputs } = require('../scripts/release-github-output.js');

test('writeReleaseStepOutputs records publish outputs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-gh-out-'));
  const outputPath = path.join(dir, 'output');
  fs.writeFileSync(outputPath, 'existing=true\n');
  writeReleaseStepOutputs({ action: 'publish', version: '0.1.2' }, { outputPath });
  const text = fs.readFileSync(outputPath, 'utf8');
  assert.match(text, /existing=true/);
  assert.match(text, /published=true/);
  assert.match(text, /version=0\.1\.2/);
  assert.match(text, /tag=v0\.1\.2/);
});

test('writeReleaseStepOutputs records skip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-gh-out-'));
  const outputPath = path.join(dir, 'output');
  writeReleaseStepOutputs({ action: 'skip', version: '0.1.1', name: '@wwlib/aflt' }, { outputPath });
  const text = fs.readFileSync(outputPath, 'utf8');
  assert.match(text, /published=false/);
  assert.doesNotMatch(text, /version=/);
});