'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'examples', 'loops', 'holdout-improve');

describe('holdout-improve example layout (wizard copy)', () => {
  it('runs scripts/ eval commands from the project root after copy', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-layout-'));
    fs.cpSync(SRC, root, { recursive: true });
    fs.mkdirSync(path.join(root, 'holdout', 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'holdout', 'public', 'index.json'),
      JSON.stringify({
        version: 1,
        cases: [
          { id: 'a', prompt: 'p', control: false },
          { id: 'b', prompt: 'p2', control: true },
        ],
      })
    );
    const check = spawnSync(process.execPath, ['scripts/check-index.js'], { cwd: root, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr || check.stdout);
    const dev = spawnSync(process.execPath, ['scripts/dev-eval.js'], { cwd: root, encoding: 'utf8' });
    assert.equal(dev.status, 0, dev.stderr || dev.stdout);
    assert.ok(fs.existsSync(path.join(root, 'eval', 'holdout-predictions.json')));
    const builder = JSON.parse(fs.readFileSync(path.join(root, 'holdout-builder.json'), 'utf8'));
    const improve = JSON.parse(fs.readFileSync(path.join(root, 'holdout-improve.json'), 'utf8'));
    assert.deepEqual(builder.phases[1].eval.command, ['node', 'scripts/check-index.js']);
    assert.deepEqual(improve.phases[1].eval.command, ['node', 'scripts/dev-eval.js']);
    fs.rmSync(root, { recursive: true, force: true });
  });
});