'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const holdout = require('../lib/holdout');

describe('aflt holdout library', () => {
  it('init, seal, and score without leaking answers on stdout', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-ho-'));
    const key = path.join(tmp, 'key.bin');
    const r = holdout.initHoldout(tmp, { keyPath: key });
    assert.equal(r.ok, true);
    fs.writeFileSync(
      path.join(tmp, 'public/index.json'),
      JSON.stringify({
        version: 1,
        cases: [
          { id: 'c1', prompt: 'p1', type: 'exact' },
          { id: 'c2', prompt: 'p2', type: 'exact', control: true },
        ],
      })
    );
    fs.writeFileSync(
      path.join(tmp, 'sealed', 'answers.json'),
      JSON.stringify({ c1: 'yes', c2: 'no' })
    );
    const sealed = holdout.sealHoldout(tmp);
    assert.equal(sealed.ok, true);
    assert.equal(sealed.caseCount, 2);
    const pred = path.join(tmp, 'pred.json');
    fs.writeFileSync(pred, JSON.stringify({ cases: [{ id: 'c1', answer: 'yes' }, { id: 'c2', answer: 'no' }] }));
    const score = holdout.scoreHoldout(tmp, { predictions: pred, judgeDryRun: true });
    assert.equal(score.ok, true);
    assert.equal(score.overall, 100);
    assert.equal(score.judgeParseFailures, 0);
    const st = holdout.statusHoldout(tmp);
    assert.equal(st.caseCount, 2);
    assert.equal(st.controls, 1);
    assert.ok(st.lastScore);
  });
});