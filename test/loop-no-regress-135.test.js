'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const loop = require('../lib/loop');
const t = loop._test;

const spec = { exitCode: 0, noRegress: true };
const jsonResult = (overall) => ({
  code: 0,
  timedOut: false,
  stdout: JSON.stringify({ overall, mode: 'live' }),
  stderr: '',
});

function writeLiveHistory(dir, scores) {
  fs.mkdirSync(path.join(dir, 'eval'), { recursive: true });
  const body = scores.map((overall) => `${JSON.stringify({ mode: 'live', overall })}\n`).join('');
  fs.writeFileSync(path.join(dir, 'eval', 'history.jsonl'), body);
}

describe('noRegress baseline (#135)', () => {
  it('baselineOverallForNoRegress strips every trailing row matching the current score', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nr135-'));
    try {
      writeLiveHistory(tmp, [100, 95, 95]);
      assert.equal(t.baselineOverallForNoRegress(tmp, 95), 100);
      assert.equal(t.evalPassed(spec, jsonResult(95), { cwd: tmp }), false);
      assert.equal(t.evalPassed(spec, jsonResult(100), { cwd: tmp }), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('pinned phase baseline survives failed fix attempts that append lower live scores', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nr135-pin-'));
    try {
      writeLiveHistory(tmp, [100]);
      const phase = { id: 'live-eval', eval: spec };
      const phaseState = {};
      t.captureNoRegressBaseline(tmp);
      phaseState.noRegressBaseline = 100;

      writeLiveHistory(tmp, [100, 95]);
      const opts = t.evalOptsForPhase(phase, phaseState, tmp);
      assert.equal(opts.baselineOverall, 100);
      assert.equal(t.evalPassed(spec, jsonResult(95), opts), false);

      writeLiveHistory(tmp, [100, 95, 95]);
      assert.equal(t.evalPassed(spec, jsonResult(95), opts), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('re-captures baseline when a phase re-enters running after retry', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nr135-retry-'));
    try {
      writeLiveHistory(tmp, [100, 92]);
      const phase = { id: 'live-eval', eval: spec };
      const phaseState = { status: 'pending' };
      phaseState.noRegressBaseline = t.captureNoRegressBaseline(tmp);
      phaseState.status = 'running';
      assert.equal(phaseState.noRegressBaseline, 92);
      const opts = t.evalOptsForPhase(phase, phaseState, tmp);
      assert.equal(t.evalPassed(spec, jsonResult(93), opts), true);
      assert.equal(t.evalPassed(spec, jsonResult(91), opts), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});