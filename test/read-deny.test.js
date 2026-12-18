'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readDeny = require('../lib/read-deny');

describe('readDeny', () => {
  it('matches absolute deny globs', () => {
    const secret = path.join(os.tmpdir(), 'holdout-secret');
    const pat = pathMatches(`${secret}/**`);
    assert.ok(pat);
    function pathMatches(p) {
      return readDeny.pathMatchesDeny(`${secret}/sealed/answers.enc`.split(path.sep).join('/'), [p]);
    }
  });

  it('finds read tool paths in calls.jsonl', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-rd-cwd-'));
    const secretFile = path.join(cwd, 'holdout', 'answers.enc');
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    fs.writeFileSync(secretFile, 'x');
    const sid = 'sess-read-deny';
    fs.mkdirSync(path.join(home, 'runs', sid), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sid, 'calls.jsonl'),
      JSON.stringify({
        v: 1,
        toolCalls: [{ name: 'read', args: { path: secretFile } }],
      }) + '\n'
    );
    const hits = readDeny.findReadDenials(sid, [`${path.join(cwd, 'holdout')}/**`], { home, cwd });
    assert.equal(hits.length, 1);
    assert.match(hits[0].path, /answers\.enc/);
  });
});