'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loop = require('../lib/loop');
const { initTestGitRepo } = require('./git-helpers');

const { parseEvalJsonFromResult, findLastJsonObject, evalNoScoreJsonMessage, evalPassed } = loop;

const ok = (stdout, stderr = '') => ({ code: 0, timedOut: false, stdout, stderr });

describe('parseEvalJsonFromResult (#45)', () => {
  const deep = {
    overall: 100,
    tiers: { A: 100, B: { score: 90, weight: 1 } },
    counts: { pass: 3 },
    stages: { x: { checks: [{ id: 'c1', detail: { nested: { level: 5 } } }] } },
  };

  it('still parses a whole-text JSON document directly', () => {
    assert.deepEqual(parseEvalJsonFromResult(ok(JSON.stringify(deep))), deep);
  });

  it('finds a deeply nested score object after TAP noise', () => {
    const tap = 'TAP version 13\n# Subtest: thing {\nok 1 - "quoted" {x}\n1..1\n# pass 1\n';
    assert.deepEqual(parseEvalJsonFromResult(ok(`${tap}${JSON.stringify(deep)}\n`)), deep);
  });

  it('tolerates noise after the score object', () => {
    const out = `start\n${JSON.stringify(deep)}\ndone { trailing\n`;
    assert.deepEqual(parseEvalJsonFromResult(ok(out)), deep);
  });

  it('handles braces and escaped quotes inside strings', () => {
    const obj = { overall: 88, tiers: { A: 88 }, note: 'a } brace and a { brace and \\"esc\\" "q"' };
    const parsed = parseEvalJsonFromResult(ok(`log line\n${JSON.stringify(obj)}`));
    assert.deepEqual(parsed, obj);
  });

  it('returns the last score object when several are printed', () => {
    const out = `${JSON.stringify({ overall: 10, tiers: { A: 10 } })}\nmid\n${JSON.stringify({
      overall: 95,
      tiers: { A: 95 },
    })}\n`;
    assert.equal(parseEvalJsonFromResult(ok(out)).overall, 95);
  });

  it('ignores trailing non-score objects and inner score-like objects', () => {
    const out = `${JSON.stringify({ overall: 70, stages: { s: { score: 1 } } })}\n{"event":"done"}\n`;
    assert.equal(parseEvalJsonFromResult(ok(out)).overall, 70);
  });

  it('prefers stdout over stderr', () => {
    const r = ok(`noise\n${JSON.stringify({ overall: 91 })}`, JSON.stringify({ overall: 12 }));
    assert.equal(parseEvalJsonFromResult(r).overall, 91);
  });

  it('falls back to stderr when stdout has no score JSON', () => {
    const r = ok('just text', `warn\n${JSON.stringify({ overall: 77, tiers: { A: 77 } })}`);
    assert.equal(parseEvalJsonFromResult(r).overall, 77);
  });

  it('returns null without score JSON', () => {
    assert.equal(parseEvalJsonFromResult(ok('no json { here', '')), null);
    assert.equal(findLastJsonObject('{"a":1}', (o) => o.overall != null), null);
  });

  it('lets evalPassed accept a deep score after test output', () => {
    const spec = { exitCode: 0, minOverall: 90, minTiers: { A: 90 } };
    assert.equal(evalPassed(spec, ok(`ok 1 - x\n# tests 1\n${JSON.stringify(deep)}`)), true);
  });
});

describe('evalNoScoreJsonMessage (#45)', () => {
  const spec = { exitCode: 0, minTiers: { A: 80 } };

  it('explains a missing score JSON with a single-line escaped excerpt', () => {
    const stdout = `line1\nline "two"\t${'x'.repeat(300)}`;
    const msg = evalNoScoreJsonMessage(spec, ok(stdout));
    assert.match(msg, /^eval output contained no parseable score JSON \(stdout \d+ bytes; first 200 chars: "/);
    assert.ok(msg.includes(`stdout ${Buffer.byteLength(stdout)} bytes`));
    assert.ok(!msg.includes('\n'));
    assert.ok(msg.includes('line1\\nline \\"two\\"\\t'));
  });

  it('is null when JSON is present, no contract is set, or the exit code already failed', () => {
    assert.equal(evalNoScoreJsonMessage(spec, ok(JSON.stringify({ tiers: { A: 1 } }))), null);
    assert.equal(evalNoScoreJsonMessage({ exitCode: 0 }, ok('text')), null);
    assert.equal(evalNoScoreJsonMessage(spec, { code: 1, timedOut: false, stdout: 'text', stderr: '' }), null);
  });
});

describe('loop run records a no-score lastError (#45)', () => {
  let home;
  let fleet;
  let repo;
  let stubBin;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nojson-home-'));
    fleet = path.join(home, '.agentfleet');
    fs.mkdirSync(fleet, { recursive: true });
    stubBin = path.join(home, 'cursor-agent');
    fs.writeFileSync(stubBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nojson-repo-'));
    initTestGitRepo(repo);
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('fails the phase with the no-score message, not a generic eval failure', async () => {
    const def = {
      name: 'nojson',
      cwd: repo,
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 5, maxHours: 1 },
      phases: [
        {
          id: 'score',
          type: 'script',
          eval: { command: ['true'], exitCode: 0, minTiers: { A: 80 } },
          onPass: 'none',
        },
      ],
    };
    const file = path.join(home, 'nojson.json');
    fs.writeFileSync(file, JSON.stringify(def));
    const result = await loop.runFromFile(file, {
      fresh: true,
      env: { ...process.env, HOME: home, AGENTFLEET_HOME: fleet, AGENTFLEET_CURSOR_BIN: stubBin },
      allowExisting: true,
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok 1 - all good\n', stderr: '', cwd: repo }),
    });
    assert.equal(result.ok, false);
    assert.ok(result.state, JSON.stringify(result));
    const ps = result.state.phases.score;
    assert.match(ps.lastError, /eval output contained no parseable score JSON \(stdout 16 bytes; first 200 chars: "ok 1 - all good\\n"\)/);
    assert.doesNotMatch(ps.lastError, /last eval exit/);
    assert.match(result.state.lastError, /no parseable score JSON/);
  });
});
