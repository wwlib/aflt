'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const UNIFIED_VERSION = 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]';
const LEGACY_VERSION = 'cursor-agent 2026.01.01';

function writeShim(dir, name, body) {
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, body, { mode: 0o755 });
  return bin;
}

function unifiedShim(logPath) {
  return `#!/usr/bin/env bash
case "$1" in
  --version) echo "${UNIFIED_VERSION}"; exit 0 ;;
  --trust) echo "trust cwd=$(pwd) argv=$*" >> "${logPath}"; exit 0 ;;
esac
echo "$@" >> "${logPath}"
exit 0
`;
}

function legacyShim(logPath) {
  return `#!/usr/bin/env bash
case "$1" in
  --version) echo "${LEGACY_VERSION}"; exit 0 ;;
  --trust) echo "LEGACY-TRUST" >> "${logPath}"; exit 0 ;;
esac
echo "$@" >> "${logPath}"
exit 0
`;
}

function freshCursor(env) {
  delete require.cache[require.resolve('../lib/cursor')];
  return require('../lib/cursor');
}

function realResultsDir(spaceHome) {
  const p = path.join(spaceHome, 'results');
  fs.mkdirSync(p, { recursive: true });
  return fs.realpathSync(p);
}

describe('Grok unified space results trust (#183)', () => {
  let tmp;
  let stubDir;
  let logPath;
  let spaceHome;
  let env;
  const spawns = [];

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-grok-trust-'));
    stubDir = path.join(tmp, 'bin');
    fs.mkdirSync(stubDir, { recursive: true });
    logPath = path.join(tmp, 'trust.log');
    spaceHome = path.join(tmp, '.agentfleet', 'spaces', 'demo');
    fs.mkdirSync(spaceHome, { recursive: true });
    writeShim(stubDir, 'grok-unified', unifiedShim(logPath));
    spawns.length = 0;
    env = {
      ...process.env,
      HOME: tmp,
      AGENTFLEET_HOME: spaceHome,
      AGENTFLEET_CURSOR_BIN: path.join(stubDir, 'grok-unified'),
      AGENTFLEET_TEST_HERMETIC: '1',
    };
    freshCursor(env).clearCursorBinaryProfileCache();
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function fakeSpawn(bin, argv, opts) {
    spawns.push({ bin, argv, cwd: opts && opts.cwd });
    return { status: 0, stdout: '', stderr: '', error: null };
  }

  it('unified CLI runs grok --trust only inside the space results directory', () => {
    const cursor = freshCursor(env);
    const expectedResults = realResultsDir(spaceHome);
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, true);
    assert.equal(r.trusted, true);
    assert.equal(r.resultsDir, expectedResults);
    assert.equal(spawns.length, 1);
    assert.deepEqual(spawns[0].argv, ['--trust']);
    assert.equal(spawns[0].cwd, expectedResults);
    const marker = path.join(
      expectedResults,
      cursor.GROK_UNIFIED_RESULTS_TRUST_MARKER
    );
    assert.ok(fs.existsSync(marker));
    const data = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.equal(data.workspacePath, expectedResults);
  });

  it('legacy cursor-agent path does not run results trust', () => {
    const legacyLog = path.join(tmp, 'legacy-trust.log');
    writeShim(stubDir, 'grok-legacy', legacyShim(legacyLog));
    env.AGENTFLEET_CURSOR_BIN = path.join(stubDir, 'grok-legacy');
    freshCursor(env).clearCursorBinaryProfileCache();
    const cursor = freshCursor(env);
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, true);
    assert.equal(r.reason, 'legacy-cli');
    assert.equal(spawns.length, 0);
    assert.equal(fs.existsSync(legacyLog), false);
  });

  it('does not trust parent or sibling directories', () => {
    const cursor = freshCursor(env);
    cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(spawns.length, 1);
    const trustedCwd = spawns[0].cwd;
    assert.notEqual(trustedCwd, spaceHome);
    assert.notEqual(trustedCwd, path.join(spaceHome, 'plans'));
    assert.notEqual(trustedCwd, path.dirname(spaceHome));
    assert.equal(path.basename(trustedCwd), 'results');
  });

  it('rejects symlink escape outside the space', () => {
    const outside = path.join(tmp, 'outside-results');
    fs.mkdirSync(outside, { recursive: true });
    const link = path.join(spaceHome, 'results');
    fs.symlinkSync(outside, link);
    const cursor = freshCursor(env);
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /symlink escape/);
    assert.equal(spawns.length, 0);
  });

  it('is idempotent after marker is written', () => {
    const cursor = freshCursor(env);
    const first = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(first.trusted, true);
    assert.equal(spawns.length, 1);
    const second = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(second.ok, true);
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already-trusted');
    assert.equal(spawns.length, 1);
  });

  it('refuses a symlink trust marker pointing outside results', () => {
    const cursor = freshCursor(env);
    const resultsDir = path.join(spaceHome, 'results');
    fs.mkdirSync(resultsDir, { recursive: true });
    const outside = path.join(tmp, 'marker-outside');
    fs.mkdirSync(outside, { recursive: true });
    const marker = path.join(resultsDir, cursor.GROK_UNIFIED_RESULTS_TRUST_MARKER);
    fs.symlinkSync(path.join(outside, 'leak.txt'), marker);
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /symlink|marker/i);
    assert.equal(spawns.length, 1, 'trust CLI still runs when marker is untrusted');
  });

  it('rejects results that is a file, not a directory', () => {
    const cursor = freshCursor(env);
    const resultsFile = path.join(spaceHome, 'results');
    fs.mkdirSync(spaceHome, { recursive: true });
    fs.writeFileSync(resultsFile, 'not-a-dir');
    assert.throws(
      () => cursor.resolveTrustedSpaceResultsDir(spaceHome),
      /directory named results/
    );
  });

  it('rejects .. segments that escape the intended space layout', () => {
    const cursor = freshCursor(env);
    const nested = path.join(spaceHome, 'inner');
    fs.mkdirSync(path.join(nested, 'results'), { recursive: true });
    const viaDotDot = path.join(spaceHome, 'inner', '..', 'inner');
    const resultsDir = cursor.resolveTrustedSpaceResultsDir(viaDotDot);
    assert.equal(resultsDir, realResultsDir(nested));
    const escapeHome = path.join(spaceHome, 'inner', '..', '..', path.basename(spaceHome), 'inner');
    const escaped = cursor.resolveTrustedSpaceResultsDir(escapeHome);
    assert.equal(escaped, realResultsDir(nested));
  });

  it('rejects a symlinked space home parent that widens results outside the link target', () => {
    const cursor = freshCursor(env);
    const realSpace = path.join(tmp, 'real-space');
    const linkParent = path.join(tmp, 'link-parent');
    fs.mkdirSync(path.join(realSpace, 'results'), { recursive: true });
    fs.mkdirSync(linkParent, { recursive: true });
    fs.symlinkSync(realSpace, path.join(linkParent, 'linked'));
    const resultsDir = cursor.resolveTrustedSpaceResultsDir(path.join(linkParent, 'linked'));
    assert.equal(resultsDir, realResultsDir(realSpace));
    const outside = path.join(tmp, 'other-results');
    fs.mkdirSync(outside, { recursive: true });
    fs.rmSync(path.join(realSpace, 'results'), { recursive: true, force: true });
    fs.symlinkSync(outside, path.join(realSpace, 'results'));
    assert.throws(
      () => cursor.resolveTrustedSpaceResultsDir(path.join(linkParent, 'linked')),
      /symlink escape/
    );
  });

  it('spawnInteractive runs results trust before unified cursor resume', async () => {
    const interactiveLog = path.join(tmp, 'interactive.log');
    const body = `#!/usr/bin/env bash
case "\$1" in
  --version) echo "${UNIFIED_VERSION}"; exit 0 ;;
  --trust) echo "trust cwd=\$(pwd)" >> "${interactiveLog}"; exit 0 ;;
esac
echo "\$@" >> "${interactiveLog}"
exit 0
`;
    writeShim(stubDir, 'grok-interactive', body);
    env.AGENTFLEET_CURSOR_BIN = path.join(stubDir, 'grok-interactive');
    freshCursor(env).clearCursorBinaryProfileCache();
    delete require.cache[require.resolve('../lib/engine')];
    const engine = require('../lib/engine');
    const session = {
      engine: 'cursor',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      cwd: path.join(tmp, 'worker-project'),
    };
    fs.mkdirSync(session.cwd, { recursive: true });
    const cursor = freshCursor(env);
    const bin = cursor.resolveCursorBin(env);
    await engine.spawnInteractive([bin, '--resume', session.chatId], { cwd: session.cwd, env, session });
    const log = fs.readFileSync(interactiveLog, 'utf8');
    assert.match(log, /trust cwd=.*\/results/);
    assert.match(log, /--resume/);
    assert.ok(
      fs.existsSync(path.join(realResultsDir(spaceHome), cursor.GROK_UNIFIED_RESULTS_TRUST_MARKER))
    );
  });

  it('dry-run does not spawn or write a marker', () => {
    const cursor = freshCursor(env);
    const expectedResults = realResultsDir(spaceHome);
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      dryRun: true,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, true);
    assert.equal(r.dryRun, true);
    assert.equal(r.resultsDir, expectedResults);
    assert.equal(r.wouldRun.cwd, expectedResults);
    assert.deepEqual(r.wouldRun.argv, ['--trust']);
    assert.ok(r.wouldRun.bin);
    assert.equal(spawns.length, 0);
    const marker = path.join(expectedResults, cursor.GROK_UNIFIED_RESULTS_TRUST_MARKER);
    assert.equal(fs.existsSync(marker), false);
  });
});