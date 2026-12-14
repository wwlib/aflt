'use strict';

/**
 * #118: `aflt init --guidance <brief>` (what the wizard runs) seeds SPEC.md
 * with the brief's title and first paragraph, not the "Replace this line"
 * placeholder. An explicit --goal still wins.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const projectInit = require('../lib/project-init');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const QUICK_BRIEF = path.join(__dirname, '..', 'lib', 'interactive', 'recipes', 'quick-example', 'quick-example-brief.md');

describe('SPEC.md from a brief (#118)', () => {
  let home;
  let work;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-brief-home-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'af-brief-work-'));
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });

  function af(args) {
    const env = { ...process.env, HOME: home };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    return spawnSync(process.execPath, [afJs, ...args], { cwd: work, env, encoding: 'utf8', timeout: 30000 });
  }

  it('the bundled quick example brief gives its title and summary, and no placeholder', () => {
    const brief = path.join(work, 'quick-example-brief.md');
    fs.copyFileSync(QUICK_BRIEF, brief);
    const res = af(['init', 'quick-cli', '--space', 'quick-cli', '--engine', 'cursor', '--guidance', brief, '--yes', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const spec = fs.readFileSync(path.join(work, 'quick-cli', 'SPEC.md'), 'utf8');
    assert.doesNotMatch(spec, /Replace this line/);
    assert.match(spec, /## What we are building\n\nQuick CLI example: Build a tiny zero-dependency Node CLI that counts lines, words, and characters/);
    assert.match(spec, /See the brief for the details\./);
    assert.match(spec, /docs\/guidance\/quick-example-brief\.md/);
  });

  it('an explicit --goal wins over the brief', () => {
    const brief = path.join(work, 'b.md');
    fs.writeFileSync(brief, '# Something else\n\nNot this.\n');
    const res = af(['init', 'dice', '--engine', 'cursor', '--guidance', brief, '--goal', 'A dice roller CLI', '--yes', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const spec = fs.readFileSync(path.join(work, 'dice', 'SPEC.md'), 'utf8');
    assert.match(spec, /A dice roller CLI/);
    assert.doesNotMatch(spec, /Something else/);
  });

  it('briefSummary: title plus first paragraph, markdown removed, long text cut at a sentence', () => {
    assert.equal(projectInit.briefSummary('# Dice\n\nRoll **dice** with `roll 2d6`. See [docs](http://x).\n\n## More\n'), 'Dice: Roll dice with roll 2d6. See docs.');
    assert.equal(projectInit.briefSummary('# Only a title\n\n- a list item\n'), 'Only a title');
    assert.equal(projectInit.briefSummary('Just a paragraph.\n'), 'Just a paragraph.');
    assert.equal(projectInit.briefSummary(''), null);
    const long = '# T\n\n' + 'This sentence is long enough to count. '.repeat(20);
    const out = projectInit.briefSummary(long);
    assert.ok(out.length <= 305, out);
    assert.match(out, /count\.$/);
  });
});
