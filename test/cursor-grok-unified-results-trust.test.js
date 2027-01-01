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
    const expectedResults = path.join(spaceHome, 'results');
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

  it('dry-run does not spawn or write a marker', () => {
    const cursor = freshCursor(env);
    const resultsDir = path.join(spaceHome, 'results');
    const r = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome,
      env,
      dryRun: true,
      spawnSync: fakeSpawn,
    });
    assert.equal(r.ok, true);
    assert.equal(r.dryRun, true);
    assert.equal(r.resultsDir, resultsDir);
    assert.deepEqual(r.wouldRun, { cwd: resultsDir, argv: ['--trust'] });
    assert.equal(spawns.length, 0);
    const marker = path.join(resultsDir, cursor.GROK_UNIFIED_RESULTS_TRUST_MARKER);
    assert.equal(fs.existsSync(marker), false);
  });
});