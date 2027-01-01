'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { escapingTokens } = require('../lib/loop-snapshot');
const loopInit = require('../lib/loop-init');
const loop = require('../lib/loop');
const { pathOperands, isLegacyTokenExempt } = require('../lib/loop-command-tokens');
const { sedScriptMayExempt } = require('../lib/loop-sed-script');
const mainEscaping = require('./fixtures/loop-escaping-main');

function projectRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-cmdpath-')));
}

/** Outside the project root and guaranteed not to exist on disk. */
function missingOutside(root, ...parts) {
  return path.join(path.dirname(root), 'af-outside-missing', String(process.pid), ...parts);
}

function buildQaRound3Regression(root) {
  const out = (name) => missingOutside(root, name);
  return [
    { cmd: `sed 'r ${out('etc-x')}' f`, token: out('etc-x') },
    { cmd: `sed 'w ${out('tmp-x')}' f`, token: out('tmp-x') },
    { cmd: `sed '1r ${out('etc-x')}' f`, token: out('etc-x') },
    { cmd: `sed '/re/w ${out('tmp-x')}' f`, token: out('tmp-x') },
    { cmd: `sed 's/a/b/w ${out('tmp-x')}' f`, token: out('tmp-x') },
    { cmd: `sed -e "r ${out('read.txt')}" in.txt`, token: out('read.txt') },
    { cmd: "sed -e's/a/b/' ../outside", token: '../outside' },
    { cmd: `sh -ec 'cat ${out('etc-x')}'`, token: out('etc-x') },
    { cmd: `bash -euc 'cat ${out('outside-x')}'`, token: out('outside-x') },
    { cmd: `sh -c -- 'cat ${out('etc-x')}'`, token: out('etc-x') },
    { cmd: 'cat /dev/x', token: '/dev/x' },
    { cmd: 'node /dev/x', token: '/dev/x' },
    { cmd: 'grep -f /dev/x pat', token: '/dev/x' },
    { cmd: 'tee /dev/x', token: '/dev/x' },
    { cmd: 'cmd < /dev/x', token: '/dev/x' },
  ];
}

/** One escapingTokens case per sed address/flag form (QA round 4). */
function buildQaRound4SedForms(root) {
  const tgt = missingOutside(root, 'sed-target');
  const templates = [
    '1,3w FILE',
    '1,3W FILE',
    '$w FILE',
    '1,3r FILE',
    '1!w FILE',
    '/re/,/re2/w FILE',
    's/a/b/gw FILE',
    's/a/b/gpw FILE',
    's/a/b/2w FILE',
    's/a/b/Iw FILE',
  ];
  return templates.map((form) => {
    const script = form.replace(/FILE/g, tgt);
    return {
      form,
      cmd: `sed '${script}' f`,
      token: tgt,
    };
  });
}

function escTokens(command, root) {
  return escapingTokens(command, root).map((e) => e.token);
}

function mainTokens(command, root) {
  return mainEscaping.legacyEscapingTokens(command, root).map((e) => e.token);
}

function normalizeLegacyToken(t) {
  return String(t).replace(/[);]+$/g, '');
}

function mainRequiresNewEscape(cmd, t) {
  if (isLegacyTokenExempt(cmd, t)) return false;
  const n = normalizeLegacyToken(t);
  if (n !== t && isLegacyTokenExempt(cmd, n)) return false;
  return true;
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

/** Commands where main’s naive detector flags real outside file operands (40+). */
const DIFFERENTIAL_CORPUS = [
  `cat ${OUT}`,
  ['node', '/Users/other/x.js'],
  'node ../hello-aflt/improve-gate.js',
  'ls ~/secret',
  'test -f /tmp/aflt-missing-eval-out',
  `echo x > /tmp/aflt-missing-eval-out`,
  `grep -q foo ${OUT}`,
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
  'sed -e "r /outside/read.txt" in.txt',
  "sed -e 'w /tmp/sed-write.txt' in.txt",
  "sed -e 's/a/b/w /tmp/sed-sub.txt' in.txt",
  'sed -f /outside/sed.rules in.txt',
  'sed --expression=w\\ /outside/sed-expr.txt in.txt',
  ['awk', '-f', '/outside/rules.awk', 'data.txt'],
  'rg --ignore-file /outside/ignore /outside/hay',
  'rg --pre /outside/prepipe -e pat /outside/hay',
  'rg -f /outside/rg-patterns.txt /outside/hay',
  'bash /outside/run-me.sh',
  'dash /outside/dash-script.sh',
  `sh -c "cat ${OUT}"`,
  ['sh', '-c', 'node ../shared/check.js'],
  String.raw`sh -lc 'cat /outside/lc-target'`,
  String.raw`sh -c 'echo hi' > /tmp/aflt-missing-eval-out`,
  String.raw`bash -c 'grep foo /outside/nested'`,
  `npm test && cat ${OUT}`,
  'cat ../../../../etc/outside-hop',
  ['sh', '-c', `cat ${OUT} > /outside/redirect-target`],
  'grep -v foo /outside/vfile.txt',
  'sed --file=/outside/sed2.rules in.txt',
  'rg --regexp=foo /outside/rgfile.txt',
];

/** Main false-positives fixed by #186 (pattern/program position); differential may skip. */
const ISSUE186_PATTERN_CORPUS = [
  "grep -q '/api/ingest' server.js",
  String.raw`awk '$2 ~ /^M[0-4]$/' file`,
  'grep -e "/api/foo" package.json',
  'rg /api/ingest server.js',
  'awk --source /outside/program.awk data.txt',
  'gawk --source=/outside/program.awk data.txt',
];

const DEV_NULL_CORPUS = [
  'npm test > /dev/null',
  'node scripts/run.js 2> /dev/stderr',
  'sh -c "echo ok" > /dev/stdout',
];

/** QA file-operand regressions: path-like values must be flagged as files, not exempt by value. */
const FILE_OPERAND_REGRESSION = [
  { cmd: 'grep x /api/ingest', token: '/api/ingest' },
  { cmd: "grep '/api/ingest' /api/ingest", token: '/api/ingest' },
  { cmd: 'grep -f /api/ingest server.js', token: '/api/ingest' },
  { cmd: 'grep --file=/api/ingest server.js', token: '/api/ingest' },
  { cmd: 'grep -e PAT /api/ingest', token: '/api/ingest' },
  { cmd: 'echo x > /api/ingest', token: '/api/ingest' },
  { cmd: 'echo x >> /api/ingest', token: '/api/ingest' },
  { cmd: 'awk -f ../outside/xM[0-4].awk data.txt', token: '../outside/xM[0-4].awk' },
  { cmd: 'awk -f /api/ingest data.txt', token: '/api/ingest' },
  { cmd: 'sed -f /api/ingest in.txt', token: '/api/ingest' },
  { cmd: 'rg -f /api/ingest hay.txt', token: '/api/ingest' },
  { cmd: 'rg --ignore-file /api/ingest hay.txt', token: '/api/ingest' },
  { cmd: 'grep -e /outside/pat /outside/file', tokens: ['/outside/file'] },
  { cmd: 'grep -eoutsidepat /outside/onlyfile', token: '/outside/onlyfile' },
  { cmd: 'grep --regexp=/outside/pat /outside/file2', token: '/outside/file2' },
  { cmd: 'grep -nf /outside/patfile', token: '/outside/patfile' },
  { cmd: 'grep -if /outside/pat /outside/data', tokens: ['/outside/pat', '/outside/data'] },
  { cmd: 'cat /api/ingest', token: '/api/ingest' },
  { cmd: 'test -f /api/ingest', token: '/api/ingest' },
  { cmd: 'sed r /api/ingest', token: '/api/ingest' },
  { cmd: "sed -e 'w /api/ingest' in.txt", token: '/api/ingest' },
  { cmd: 'rg /outside/hay /outside/hay', token: '/outside/hay' },
  { cmd: 'fgrep -f /api/ingest list.txt', token: '/api/ingest' },
  { cmd: 'egrep -f /api/ingest list.txt', token: '/api/ingest' },
  { cmd: 'grep -e PATTERN /outside/target-file', token: '/outside/target-file' },
  { cmd: 'awk -f /outside/rules.awk /outside/data', tokens: ['/outside/rules.awk', '/outside/data'] },
  { cmd: 'rg --pre /outside/pre -e x /outside/hay', tokens: ['/outside/pre', '/outside/hay'] },
  { cmd: 'sh -c "cat /api/ingest"', token: '/api/ingest' },
  { cmd: 'bash -c "grep foo /api/ingest"', token: '/api/ingest' },
  { cmd: 'npm test && cat /api/ingest', token: '/api/ingest' },
];

describe('loop eval command path operands (#186)', () => {
  it('allowlist module removed', () => {
    assert.equal(
      fs.existsSync(path.join(__dirname, '../lib/loop-escaping-allowlist.js')),
      false
    );
  });

  it('architecture: legacy floor union smart paths (QA round 3 regressions)', () => {
    const root = projectRoot();
    try {
      const qa3 = buildQaRound3Regression(root);
      assert.ok(qa3.length >= 14, `cases ${qa3.length}`);
      for (const { cmd, token } of qa3) {
        const esc = escTokens(cmd, root);
        assert.ok(esc.includes(token), `${JSON.stringify(cmd)} => [${esc.join(', ')}]`);
      }
      assert.deepEqual(escTokens('npm test > /dev/null', root), []);
      assert.deepEqual(escTokens('echo ok 2> /dev/stderr', root), []);
      assert.deepEqual(escTokens('cat /dev/null > /dev/null', root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('QA round 5: sed parser fail-closed (must not exempt bypass programs)', () => {
    const root = projectRoot();
    try {
      const tgt = () => missingOutside(root, 'sed-blocker');
      const blocked = [
        { script: `/a/Iw ${tgt()}`, token: tgt() },
        { script: `s/a/b/ w ${tgt()}`, token: tgt() },
        { script: `s/a/b/p; 2,3w ${tgt()}`, token: tgt() },
        { script: `y/1/1/; w ${tgt()}`, token: tgt() },
        { script: `s|/|x|; p; 1,3w ${tgt()}`, token: tgt() },
        { script: 'e cat ../input', token: '../input' },
        { script: 's/a/b/e', token: null },
        { script: 'bogus!!!', token: null },
        { script: '1{unclosed', token: null },
        { script: 'F', token: null },
      ];
      for (const { script, token } of blocked) {
        assert.equal(
          sedScriptMayExempt(script),
          false,
          `must not exempt ${JSON.stringify(script)}`
        );
        const cmd = `sed '${script.replace(/'/g, "'\\''")}' f`;
        const esc = escTokens(cmd, root);
        if (token) {
          assert.ok(esc.includes(token), `${cmd} => [${esc.join(', ')}]`);
        }
      }
      const readOnly = [
        's/a/b/g',
        '/start/,/end/p',
        '1d',
        'y/abc/xyz/',
        '$!N;P;D',
      ];
      for (const script of readOnly) {
        assert.equal(sedScriptMayExempt(script), true, script);
        assert.deepEqual(escTokens(`sed '${script}' in.txt`, root), []);
      }
      const appendPoison = `; w ${tgt()}`;
      for (const script of readOnly) {
        const poisoned = script + appendPoison;
        assert.equal(sedScriptMayExempt(poisoned), false, poisoned);
        assert.ok(
          escTokens(`sed '${poisoned.replace(/'/g, "'\\''")}' f`, root).includes(tgt()),
          poisoned
        );
      }
      assert.deepEqual(escTokens(['echo', "'>'", '/dev/x'], root), ['/dev/x']);
      assert.deepEqual(escTokens('echo \'>\' > /dev/null', root), []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('QA round 4: sed address forms with r/W keep file targets flagged', () => {
    const root = projectRoot();
    try {
      const forms = buildQaRound4SedForms(root);
      assert.equal(forms.length, 10, `sed form count ${forms.length}`);
      for (const { form, cmd, token } of forms) {
        const esc = escTokens(cmd, root);
        assert.ok(esc.includes(token), `form ${form}: ${JSON.stringify(cmd)} => [${esc.join(', ')}]`);
      }
      const tgt = missingOutside(root, 'sed-e');
      assert.ok(
        escTokens(`sed -e '1,3w ${tgt}' f`, root).includes(tgt),
        'attached -e sed script with w'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  it('differential: new escaping ⊇ main escaping minus #186 pattern positions', () => {
    const root = projectRoot();
    try {
      assert.ok(DIFFERENTIAL_CORPUS.length >= 39, `corpus size ${DIFFERENTIAL_CORPUS.length}`);
      let checked = 0;
      for (const cmd of [...DIFFERENTIAL_CORPUS, ...ISSUE186_PATTERN_CORPUS]) {
        const main = mainTokens(cmd, root);
        const neu = escTokens(cmd, root);
        for (const t of main) {
          if (!mainRequiresNewEscape(cmd, t)) continue;
          checked += 1;
          const n = normalizeLegacyToken(t);
          assert.ok(
            neu.includes(t) || neu.includes(n),
            `${JSON.stringify(cmd)}: main flagged ${t}; new has [${neu.join(', ')}]`
          );
        }
      }
      assert.ok(checked >= 22, `main file-operand flags counted ${checked}`);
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
        ...ISSUE186_PATTERN_CORPUS,
        ['node', companion],
        [process.execPath, '-e', 'process.exit(0)'],
      ];
      for (const cmd of all) {
        const expectEsc = mainTokens(cmd, root).some((t) => mainRequiresNewEscape(cmd, t));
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

  it('file-operand regression: value allowlist must not hide file operands (27+)', () => {
    const root = projectRoot();
    try {
      assert.ok(FILE_OPERAND_REGRESSION.length >= 27, `cases ${FILE_OPERAND_REGRESSION.length}`);
      for (const { cmd, token, tokens } of FILE_OPERAND_REGRESSION) {
        const esc = escTokens(cmd, root);
        for (const t of tokens || [token]) {
          assert.ok(
            esc.includes(t),
            `${JSON.stringify(cmd)}: expected flag ${t}; got [${esc.join(', ')}]`
          );
          assert.ok(
            pathOperands(cmd).includes(t),
            `${JSON.stringify(cmd)}: pathOperands missing ${t}`
          );
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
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

  it('nice-to-have: regex/range patterns exempt; outside file operands still flagged', () => {
    const root = projectRoot();
    try {
      const grepCmd = 'grep -E "/v[0-9]+/" in-project.txt';
      const sedCmd = "sed -n '/start/,/end/p' in-project.txt";
      assert.deepEqual(escTokens(grepCmd, root), []);
      assert.deepEqual(escTokens(sedCmd, root), []);
      assert.ok(escTokens('grep -E "/v[0-9]+/" /outside/file', root).includes('/outside/file'));
      assert.ok(escTokens("sed -n '/start/,/end/p' /outside/in.txt", root).includes('/outside/in.txt'));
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
        { cmd: 'awk -W ../outside/file', token: '../outside/file' },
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

  it('loop validate does not throw on sed r/w/R/W and s///w scripts', () => {
    const root = projectRoot();
    try {
      fs.mkdirSync(path.join(root, 'in'), { recursive: true });
      fs.writeFileSync(path.join(root, 'in.txt'), 'x\n');
      const loopFile = path.join(root, '.agentfleet', 'loop.json');
      fs.mkdirSync(path.dirname(loopFile), { recursive: true });
      const cmds = [
        'sed -e "r /outside/read.txt" in.txt',
        "sed -e 'w /tmp/sed-write.txt' in.txt",
        "sed -e 's/a/b/w /tmp/sed-sub.txt' in.txt",
        'sed -R /outside/Rfile in.txt',
        'sed -W /outside/Wfile in.txt',
      ];
      for (const command of cmds) {
        fs.writeFileSync(
          loopFile,
          JSON.stringify({
            name: 'sed-path-scan',
            cwd: root,
            budget: { maxRuns: 2 },
            phases: [{ id: 'm0', prompt: 'p', eval: { command } }],
          })
        );
        assert.doesNotThrow(() => loop.validateFile(loopFile, { checkCwd: false }));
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