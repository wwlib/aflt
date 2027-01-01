'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { escapingTokens } = require('../lib/loop-snapshot');
const loopInit = require('../lib/loop-init');
const { pathOperands } = require('../lib/loop-command-tokens');

function projectRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-cmdpath-')));
}

function policyErrors(command, projectDir) {
  const raw = {
    name: 'x',
    budget: { maxRuns: 9 },
    phases: [
      {
        id: 'm0',
        prompt: 'Write the tests and the eval script.',
        eval: { command },
      },
      { id: 'm1', prompt: 'next', gate: 'approve', eval: { command: 'npm test' } },
    ],
  };
  return loopInit.checkLoopPolicy(raw, { projectDir }).errors;
}

describe('loop eval command path operands (#186)', () => {
  it('issue examples: grep URL path and awk regex are not outside-file false positives', () => {
    const root = projectRoot();
    try {
      const grepCmd = "grep -q '/api/ingest' server.js";
      const awkCmd = String.raw`awk '$2 ~ /^M[0-4]$/' file`;
      assert.deepEqual(escapingTokens(grepCmd, root), []);
      assert.deepEqual(escapingTokens(awkCmd, root), []);
      assert.deepEqual(pathOperands(grepCmd), ['server.js']);
      assert.deepEqual(pathOperands(awkCmd), ['file']);
      const grepErrs = policyErrors(grepCmd, root);
      const awkErrs = policyErrors(awkCmd, root);
      assert.ok(!grepErrs.some((e) => /outside the project folder/.test(e)), grepErrs.join('; '));
      assert.ok(!awkErrs.some((e) => /outside the project folder/.test(e)), awkErrs.join('; '));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('still flags real paths outside the project (true positives)', () => {
    const root = projectRoot();
    const cases = [
      { cmd: 'cat /etc/passwd', tokens: ['/etc/passwd'] },
      { cmd: ['node', '/Users/other/x.js'], tokens: ['/Users/other/x.js'] },
      { cmd: 'node ../hello-aflt/improve-gate.js', tokens: ['../hello-aflt/improve-gate.js'] },
      { cmd: 'ls ~/secret', tokens: ['~/secret'] },
      { cmd: 'test -f /tmp/out', tokens: ['/tmp/out'] },
      { cmd: ['awk', '-f', '/outside/rules.awk', 'data.txt'], tokens: ['/outside/rules.awk'] },
      { cmd: 'sh -c "cat /etc/passwd"', tokens: ['/etc/passwd'] },
      { cmd: ['sh', '-c', 'node ../shared/check.js'], tokens: ['../shared/check.js'] },
    ];
    try {
      assert.deepEqual(escapingTokens('echo x > /tmp/out', root).map((e) => e.token), ['/tmp/out']);
      for (const { cmd, tokens } of cases) {
        const esc = escapingTokens(cmd, root);
        for (const t of tokens) {
          assert.ok(esc.some((e) => e.token === t), `${JSON.stringify(cmd)} should flag ${t}; got ${esc.map((e) => e.token)}`);
        }
        const errs = policyErrors(cmd, root);
        assert.ok(errs.some((e) => /outside the project folder/.test(e)), `${JSON.stringify(cmd)} policy: ${errs.join('; ')}`);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('near cases: in-project operands and URL tokens stay clean', () => {
    const root = projectRoot();
    try {
      const inProject = [
        'npm test && node scripts/eval/eval.js --json',
        ['node', '.agentfleet/checks/improve-gate.cjs'],
        'rg /api/ingest server.js',
        'curl http://localhost:3000/api/x',
        ['sh', '-c', 'grep -q /api/ingest server.js'],
        'grep -e "/api/foo" package.json',
        'sed -n "1p" README.md',
      ];
      for (const cmd of inProject) {
        const esc = escapingTokens(cmd, root);
        assert.deepEqual(
          esc,
          [],
          `${JSON.stringify(cmd)} should not escape: ${esc.map((e) => e.token)}`
        );
      }
      const tail = escapingTokens('grep -q foo /etc/passwd', root);
      assert.equal(tail.length, 1);
      assert.equal(tail[0].token, '/etc/passwd');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});