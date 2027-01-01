'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const LEGACY_VERSION = 'cursor-agent 2026.01.01';
const UNIFIED_VERSION = 'grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]';

function writeShim(dir, name, body) {
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, body, { mode: 0o755 });
  return bin;
}

function legacyShim() {
  return `#!/usr/bin/env bash
case "$1" in
  --version) echo "${LEGACY_VERSION}"; exit 0 ;;
  --help) echo "Cursor Agent CLI"; exit 0 ;;
  create-chat) echo "create-chat" >> "$LOG"; echo "deadbeef-1111-4111-8111-ffffffffffff"; exit 0 ;;
  models) echo "auto - Auto"; exit 0 ;;
esac
echo "$@" >> "$LOG"
exit 0
`;
}

function unifiedShim() {
  return `#!/usr/bin/env bash
case "$1" in
  --version) echo "${UNIFIED_VERSION}"; exit 0 ;;
  --help) echo "Cursor Agent CLI"; exit 0 ;;
  models)
    echo "  - default"
    echo "  * grok-4.7 (default)"
    echo "  - composer-2.5"
    exit 0
    ;;
esac
echo "$@" >> "$LOG"
if [[ "$*" == *"-s"* ]]; then
  echo '{"type":"system","subtype":"init","session_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}'
  echo '{"type":"result","subtype":"success","result":"ok","session_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee","usage":{"inputTokens":1,"outputTokens":2}}'
fi
exit 0
`;
}

function freshCursor(env) {
  delete require.cache[require.resolve('../lib/cursor')];
  delete require.cache[require.resolve('../lib/engine-models')];
  delete require.cache[require.resolve('../lib/engine-chat')];
  return require('../lib/cursor');
}

describe('Grok 2.x unified Cursor CLI', () => {
  let stubDir;
  let env;
  let logPath;

  beforeEach(() => {
    stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-grok-'));
    logPath = path.join(stubDir, 'args.log');
    const legacyBody = legacyShim().replace(/\$LOG/g, logPath);
    const unifiedBody = unifiedShim().replace(/\$LOG/g, logPath);
    writeShim(stubDir, 'cursor-agent-legacy', legacyBody);
    writeShim(stubDir, 'cursor-agent-unified', unifiedBody);
    env = {
      ...process.env,
      AGENTFLEET_CURSOR_BIN: path.join(stubDir, 'cursor-agent-unified'),
      AGENTFLEET_TEST_HERMETIC: '1',
    };
    freshCursor(env).clearCursorBinaryProfileCache();
  });

  afterEach(() => {
    fs.rmSync(stubDir, { recursive: true, force: true });
    delete process.env.AGENTFLEET_CURSOR_BIN;
  });

  it('detects unified via --version [unified]', () => {
    const cursor = freshCursor(env);
    const p = cursor.probeCursorBinary(env.AGENTFLEET_CURSOR_BIN, env);
    assert.equal(p.unified, true);
    assert.equal(p.isCursor, true);
    assert.equal(cursor.isUnifiedCursorCli(env), true);
  });

  it('does not probe PATH for unified when hermetic and AGENTFLEET_CURSOR_BIN is unset', () => {
    const bare = { ...process.env, AGENTFLEET_TEST_HERMETIC: '1' };
    delete bare.AGENTFLEET_CURSOR_BIN;
    const cursor = freshCursor(bare);
    cursor.clearCursorBinaryProfileCache();
    assert.equal(cursor.isUnifiedCursorCli(bare), false);
    assert.equal(cursor.describeCursorBin(bare).via, 'hermetic-no-cursor-bin');
  });

  it('legacy shim still uses create-chat', async () => {
    const legacyLog = path.join(stubDir, 'legacy.log');
    const legacyBin = path.join(stubDir, 'cursor-agent-legacy');
    const legacyBody = legacyShim().replace(/\$LOG/g, legacyLog);
    fs.writeFileSync(legacyBin, legacyBody, { mode: 0o755 });
    env.AGENTFLEET_CURSOR_BIN = legacyBin;
    freshCursor(env).clearCursorBinaryProfileCache();
    const cursor = freshCursor(env);
    assert.equal(cursor.isUnifiedCursorCli(env), false);
    const id = await cursor.createChat({ env });
    assert.equal(id, 'deadbeef-1111-4111-8111-ffffffffffff');
    assert.ok(fs.readFileSync(legacyLog, 'utf8').includes('create-chat'));
  });

  it('unified createChat mints a local UUID without create-chat', async () => {
    const cursor = freshCursor(env);
    const id = await cursor.createChat({ env });
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    if (fs.existsSync(logPath)) {
      const log = fs.readFileSync(logPath, 'utf8');
      assert.ok(!log.includes('create-chat'));
    }
  });

  it('first headless turn uses -s; follow-up uses --resume', () => {
    const cursor = freshCursor(env);
    const sid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const session = { chatId: sid, cwd: '/tmp/ws', cursorSessionStart: true };
    const first = cursor.buildPrintArgs(session, { prompt: 'hi', env });
    assert.ok(first.includes('-s'));
    assert.ok(first.includes(sid));
    assert.ok(!first.includes('--resume'));

    const cont = cursor.buildPrintArgs(
      { chatId: sid, cwd: '/tmp/ws', cursorSessionStart: false },
      { prompt: 'again', env }
    );
    assert.ok(cont.includes('--resume'));
    assert.ok(!cont.includes('-s'));
  });

  it('parseCursorModelsOutput accepts bulleted models list', () => {
    const { parseCursorModelsOutput } = require('../lib/engine-models');
    const text = `  - default\n  * grok-4.7 (default)\n  - composer-2.5\n`;
    const models = parseCursorModelsOutput(text);
    const ids = models.map((m) => m.id);
    assert.deepEqual(ids, ['default', 'grok-4.7', 'composer-2.5']);
    assert.equal(models.find((m) => m.id === 'grok-4.7').isDefault, true);
  });

  it('findCursorTranscriptDir searches grok agent-host projects', () => {
    const turns = require('../lib/turns');
    const cursor = freshCursor(env);
    const chatId = 'cccccccc-dddd-eeee-ffff-000000000001';
    const grokHome = path.join(stubDir, 'grok-host');
    const slug = 'proj-slug';
    const dir = path.join(grokHome, 'projects', slug, 'agent-transcripts', chatId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${chatId}.jsonl`), '{}\n');

    const envGrok = { ...env, AGENTFLEET_GROK_AGENT_HOME: grokHome, AGENTFLEET_CURSOR_HOME: path.join(stubDir, 'empty-cursor') };
    const loc = turns.findCursorTranscriptDir(chatId, envGrok);
    assert.equal(loc.status, 'found');
    assert.equal(loc.path, dir);
    assert.ok(cursor.cursorProjectRoots(envGrok).some((p) => p.includes('grok-host')));
  });

  it('parseCursorPrintOutput handles empty stdout without result line', () => {
    const cursor = freshCursor(env);
    const parsed = cursor.parseCursorPrintOutput('', { format: 'stream-json' });
    assert.equal(parsed.result, '');
    assert.equal(parsed.usage, null);
  });

  it('parseCursorPrintOutput aggregates assistant stream-json', () => {
    const cursor = freshCursor(env);
    const stdout = [
      '{"type":"system","subtype":"init","session_id":"s1"}',
      '{"type":"assistant","message":"hel"}',
      '{"type":"assistant","message":"lo"}',
    ].join('\n');
    const parsed = cursor.parseCursorPrintOutput(stdout, { format: 'stream-json' });
    assert.equal(parsed.result, 'hello');
  });

  it('engine-chat sets cursorSessionStart for unified', async () => {
    const { createEngineChatId } = require('../lib/engine-chat');
    const r = await createEngineChatId('cursor', { cwd: '/tmp', title: 't', env });
    assert.ok(r.cursorSessionStart);
    assert.match(r.chatId, /^[0-9a-f-]{36}$/);
  });

  it('clearCursorSessionStartPatch only on success', () => {
    const cursor = freshCursor(env);
    const session = { cursorSessionStart: true };
    assert.deepEqual(cursor.clearCursorSessionStartPatch(session, 0), { cursorSessionStart: false });
    assert.equal(cursor.clearCursorSessionStartPatch(session, 1), null);
  });
});