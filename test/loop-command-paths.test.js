'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { escapingTokens } = require('../lib/loop-snapshot');
const loopInit = require('../lib/loop-init');
const { pathOperands } = require('../lib/loop-command-tokens');
const mainEscaping = require('./fixtures/loop-escaping-main');
const { allowlistedLegacyTokens } = require('../lib/loop-escaping-allowlist');

function projectRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-cmdpath-')));
}

function escTokens(command, root) {
  return escapingTokens(command, root).map((e) => e.token);
}

function mainTokens(command, root) {
  return mainEscaping.legacyEscapingTokens(command, root).map((e) => e.token);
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

const OUT = '/this/outside/path-does-not-exist';
const OUT2 = '/outside/target.txt';
const PAT = '/outside/patterns.txt';

/** Commands where main’s naive detector flags a non-allowlisted outside token (40+). */
const DIFFERENTIAL_CORPUS = [
  // basics
  `cat ${OUT}`,
  ['node', '/Users/other/x.js'],
  'node ../hello-aflt/improve-gate.js',
  'ls ~/secret',
  'test -f /tmp/aflt-missing-eval-out',
  `echo x > /tmp/aflt-missing-eval-out`,
  `grep -q foo ${OUT}`,
  // grep -e / --regexp / attached -e / -f
  `grep -e outsidepat ${OUT2}`,
  `grep --regexp=outsidepat ${OUT2}`,
  'grep -eoutsidepat /outside/file.txt',
  `grep -f ${PAT} ${OUT2}`,
  `grep -nf ${PAT}`,
  'grep -if /outside/patfile /outside/data.txt',
  'grep --color=always /outside/color-file.txt',
  'grep --color always /outside/color-file2.txt',
  String.raw`grep -e "$(cat /outside/embed)" local.txt`,
  "grep -e '`cat /outside/backtick`' local2.txt",
  // sed -e / --expression / -f
  'sed -e "r /outside/read.txt" in.txt',
  "sed -e 'w /tmp/sed-write.txt' in.txt",
  "sed -e 's/a/b/w /tmp/sed-sub.txt' in.txt",
  'sed -f /outside/sed.rules in.txt',
  'sed --expression=w\\ /outside/sed-expr.txt in.txt',
  // awk -f / --source
  ['awk', '-f', '/outside/rules.awk', 'data.txt'],
  'gawk --source=/outside/program.awk data.txt',
  'awk --source /outside/program.awk data.txt',
  // ripgrep -f / --ignore-file / --pre
  'rg --ignore-file /outside/ignore /outside/hay',
  'rg --pre /outside/prepipe -e pat /outside/hay',
  'rg -f /outside/rg-patterns.txt /outside/hay',
  // shell wrappers
  'bash /outside/run-me.sh',
  'dash /outside/dash-script.sh',
  `sh -c "cat ${OUT}"`,
  ['sh', '-c', 'node ../shared/check.js'],
  String.raw`sh -lc 'cat /outside/lc-target'`,
  String.raw`sh -c 'echo hi' > /tmp/aflt-missing-eval-out`,
  String.raw`bash -c 'grep foo /outside/nested'`,
  // compound / redirects / relative climbs
  `npm test && cat ${OUT}`,
  'cat ../../../../etc/outside-hop',
  ['sh', '-c', `cat ${OUT} > /outside/redirect-target`],
  'grep -v foo /outside/vfile.txt',
  'sed --file=/outside/sed2.rules in.txt',
  'rg --regexp=foo /outside/rgfile.txt',
];

const ISSUE186_ALLOWLIST_CORPUS = [
  "grep -q '/api/ingest' server.js",
  String.raw`awk '$2 ~ /^M[0-4]$/' file`,
  'grep -e "/api/foo" package.json',
  'rg /api/ingest server.js',
];

const DEV_NULL_CORPUS = [
  'npm test > /dev/null',
  'node scripts/run.js 2> /dev/stderr',
  'sh -c "echo ok" > /dev/stdout',
];

function countMainFlaggedTokens(commands, root) {
  let n = 0;
  for (const cmd of commands) {
    const allow = new Set(allowlistedLegacyTokens(cmd, root));
    for (const t of mainTokens(cmd, root)) {
      if (!allow.has(t)) n += 1;
    }
  }
  return n;
}

function mainPolicyWouldError(cmd, root) {
  const allow = new Set(allowlistedLegacyTokens(cmd, root));
  return mainTokens(cmd, root).some((t) => !allow.has(t));
}

describe('loop eval command path operands (#186)', () => {
  it('differential: new escaping ⊇ main escaping minus #186 allowlist', () => {
    const root = projectRoot();
    try {
      assert.ok(DIFFERENTIAL_CORPUS.length >= 40, `corpus size ${DIFFERENTIAL_CORPUS.length}`);
      let checked = 0;
      for (const cmd of [...DIFFERENTIAL_CORPUS, ...ISSUE186_ALLOWLIST_CORPUS]) {
        const main = mainTokens(cmd, root);
        const neu = escTokens(cmd, root);
        const allow = allowlistedLegacyTokens(cmd, root);
        for (const t of main) {
          if (allow.includes(t)) continue;
          checked += 1;
          assert.ok(
            neu.includes(t),
            `${JSON.stringify(cmd)}: main flagged ${t}; new has [${neu.join(', ')}]`
          );
        }
      }
      assert.ok(checked >= 22, `non-allowlisted main flags counted ${checked}`);
      const mainFlagCount = countMainFlaggedTokens(
        [...DIFFERENTIAL_CORPUS, ...ISSUE186_ALLOWLIST_CORPUS],
        root
      );
      assert.ok(mainFlagCount >= 22, `main_flag_count ${mainFlagCount}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('differential: never under-flag vs main; existing absolutes are not new errors', () => {
    const root = projectRoot();
    const companion = path.join(os.tmpdir(), `af-companion-${process.pid}.js`);
    try {
      fs.writeFileSync(companion, '// companion\n');
      const all = [
        ...DIFFERENTIAL_CORPUS,
        ...ISSUE186_ALLOWLIST_CORPUS,
        ['node', companion],
        [process.execPath, '-e', 'process.exit(0)'],
      ];
      for (const cmd of all) {
        const expectEsc = mainPolicyWouldError(cmd, root);
        const hasEsc = escapingTokens(cmd, root).length > 0;
        if (expectEsc) {
          assert.ok(hasEsc, `${JSON.stringify(cmd)}: main escapes; new did not`);
        }
      }
      assert.equal(escapingTokens([process.execPath, '-e', '0'], root).length, 0);
      assert.equal(escapingTokens(['node', companion], root).length, 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      try {
        fs.unlinkSync(companion);
      } catch (_) {
        /* ignore */
      }
    }
  });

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
    const missing = '/this/outside/path-does-not-exist';
    const cases = [
      { cmd: `cat ${missing}`, tokens: [missing] },
      { cmd: ['node', '/Users/other/x.js'], tokens: ['/Users/other/x.js'] },
      { cmd: 'node ../hello-aflt/improve-gate.js', tokens: ['../hello-aflt/improve-gate.js'] },
      { cmd: 'ls ~/secret', tokens: ['~/secret'] },
      { cmd: 'test -f /tmp/aflt-missing-eval-out', tokens: ['/tmp/aflt-missing-eval-out'] },
      { cmd: ['awk', '-f', '/outside/rules.awk', 'data.txt'], tokens: ['/outside/rules.awk'] },
      { cmd: `sh -c "cat ${missing}"`, tokens: [missing] },
      { cmd: ['sh', '-c', 'node ../shared/check.js'], tokens: ['../shared/check.js'] },
    ];
    try {
      assert.deepEqual(
        escTokens('echo x > /tmp/aflt-missing-eval-out', root),
        ['/tmp/aflt-missing-eval-out']
      );
      for (const { cmd, tokens } of cases) {
        const esc = escTokens(cmd, root);
        for (const t of tokens) {
          assert.ok(esc.includes(t), `${JSON.stringify(cmd)} should flag ${t}; got ${esc}`);
        }
        const errs = policyErrors(cmd, root);
        assert.ok(errs.some((e) => /outside the project folder/.test(e)), `${JSON.stringify(cmd)}`);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('QA: option operands (-e/-f), clustered flags, rg, shell, sed, redirects', () => {
    const root = projectRoot();
    try {
      const checks = [
        { cmd: 'grep -e outsidepat /outside/file.txt', token: '/outside/file.txt' },
        { cmd: 'grep --regexp=outsidepat /outside/file.txt', token: '/outside/file.txt' },
        { cmd: 'grep -f /outside/pat.txt /outside/file.txt', tokens: ['/outside/pat.txt', '/outside/file.txt'] },
        { cmd: 'grep -nf /outside/pat.txt', token: '/outside/pat.txt' },
        { cmd: 'rg --ignore-file /outside/ignore /outside/dir', token: '/outside/ignore' },
        { cmd: 'bash /outside/script.sh', token: '/outside/script.sh' },
        {
          cmd: String.raw`sh -c 'echo hi' > /tmp/aflt-missing-eval-out`,
          token: '/tmp/aflt-missing-eval-out',
        },
        { cmd: "sed -e '1w /outside/out.txt' in.txt", token: '/outside/out.txt' },
      ];
      for (const { cmd, token, tokens } of checks) {
        const esc = escTokens(cmd, root);
        for (const t of tokens || [token]) {
          assert.ok(esc.includes(t), `${JSON.stringify(cmd)} => ${esc}`);
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows harmless /dev/null (and stdout/stderr) redirects', () => {
    const root = projectRoot();
    try {
      for (const cmd of DEV_NULL_CORPUS) {
        assert.deepEqual(escTokens(cmd, root), [], cmd);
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
        [process.execPath, '-e', 'process.exit(0)'],
      ];
      for (const cmd of inProject) {
        assert.deepEqual(escTokens(cmd, root), [], `${JSON.stringify(cmd)}`);
      }
      const tail = escTokens('grep -q foo /this/outside/path-does-not-exist', root);
      assert.equal(tail.length, 1);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});