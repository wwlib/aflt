'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const loop = require('../lib/loop');
const loopHoldout = require('../lib/loop-holdout');
const readDeny = require('../lib/read-deny');

describe('loop holdout definition', () => {
  it('validateDefinition accepts holdout block and rejects select:true', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-lh-'));
    const def = {
      name: 'ho-test',
      cwd,
      phases: [{ id: 'p1', session: 's', prompt: 'hi', eval: { command: 'true' } }],
      holdout: {
        readDeny: [path.join(cwd, 'holdout') + '/**'],
        report: 'every-round',
        select: false,
      },
    };
    const v = loop.validateDefinition(def, { checkCwd: false, checkPromptFiles: false });
    assert.equal(v.ok, true);
    assert.ok(v.definition.holdout);
    const bad = loop.validateDefinition(
      { ...def, holdout: { ...def.holdout, select: true } },
      { checkCwd: false, checkPromptFiles: false }
    );
    assert.equal(bad.ok, false);
  });

  it('holdout scorer failure does not fail evalPassed', () => {
    const evalResult = { code: 0, stdout: '{"overall": 90}\n', stderr: '' };
    assert.equal(
      loop.evalPassed({ command: 'true', exitCode: 0, minOverall: 50 }, evalResult, {}),
      true
    );
  });

  it('readDeny violations are formatted', () => {
    const t = readDeny.formatReadDenials([{ path: '/x', pattern: '/x/**', tool: 'read' }]);
    assert.match(t, /read denied/);
  });

  it('runHoldoutReport records history without throwing', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-lh-run-'));
    const state = {
      name: 'ho-run',
      attempt: 1,
      holdoutHistory: [],
      definition: {
        cwd,
        holdout: {
          scorer: 'node -e "console.log(JSON.stringify({overall:42}))"',
          report: 'every-round',
          select: false,
        },
      },
    };
    const phase = { id: 'improve-1' };
    const phaseState = { evalScore: 88 };
    const r = await loopHoldout.runHoldoutReport(state, phase, phaseState, {
      runEval: loop.runEval,
      parseScoreJson: (text) => loop.findLastJsonObject(text),
    });
    assert.equal(r.ok, true);
    assert.equal(state.holdoutHistory.length, 1);
    assert.equal(state.holdoutHistory[0].overall, 42);
    assert.equal(state.holdoutHistory[0].devOverall, 88);
  });
});