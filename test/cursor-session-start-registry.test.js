'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const UNIFIED_VERSION = 'grok 2.0.25 [unified]';

function writeShim(dir, body) {
  const bin = path.join(dir, 'cursor-stub');
  fs.writeFileSync(bin, body, { mode: 0o755 });
  return bin;
}

function freshModules(env) {
  for (const m of [
    '../lib/cursor',
    '../lib/registry',
    '../lib/engine',
    '../lib/engine-chat',
    '../lib/dispatch',
    '../lib/util',
  ]) {
    delete require.cache[require.resolve(m)];
  }
  require('../lib/cursor').clearCursorBinaryProfileCache();
  process.env.AGENTFLEET_HOME = env.AGENTFLEET_HOME;
  return {
    registry: require('../lib/registry'),
    cursor: require('../lib/cursor'),
    engine: require('../lib/engine'),
    engineChat: require('../lib/engine-chat'),
    dispatch: require('../lib/dispatch'),
  };
}

describe('cursorSessionStart registry + argv', () => {
  let tmp;
  let stubDir;
  let env;
  let logPath;
  let mods;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-cursor-start-'));
    stubDir = path.join(tmp, 'stub');
    fs.mkdirSync(stubDir, { recursive: true });
    logPath = path.join(stubDir, 'invocations.log');
    const shim = `#!/usr/bin/env bash
case "$1" in
  --version) echo "${UNIFIED_VERSION}"; exit 0 ;;
esac
echo "$@" >> ${JSON.stringify(logPath)}
exit 0
`;
    const bin = writeShim(stubDir, shim);
    env = {
      ...process.env,
      HOME: tmp,
      AGENTFLEET_HOME: path.join(tmp, 'fleet'),
      AGENTFLEET_TEST_HERMETIC: '1',
      AGENTFLEET_CURSOR_BIN: bin,
    };
    fs.mkdirSync(env.AGENTFLEET_HOME, { recursive: true });
    mods = freshModules(env);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AGENTFLEET_CURSOR_BIN;
  });

  function baseSession(partial = {}) {
    return {
      title: 'worker',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      cwd: path.join(tmp, 'proj'),
      engine: 'cursor',
      role: 'worker',
      status: 'active',
      ...partial,
    };
  }

  it('normalizeEntry keeps cursorSessionStart through add, update, and reload', () => {
    const { registry } = mods;
    const s = registry.add(baseSession({ cursorSessionStart: true }));
    assert.equal(s.cursorSessionStart, true);
    const listed = registry.list().find((r) => r.id === s.id);
    assert.equal(listed.cursorSessionStart, true);

    registry.update(s.id, { cursorSessionStart: false });
    const after = registry.find(s.id);
    assert.equal(after.cursorSessionStart, false);

    const raw = JSON.parse(fs.readFileSync(path.join(env.AGENTFLEET_HOME, 'sessions.json'), 'utf8'));
    const row = raw.sessions.find((r) => r.id === s.id);
    assert.equal(row.cursorSessionStart, false);
  });

  it('new/send/run/spawn argv: -s while flag set, --resume after clear', async () => {
    const { registry, cursor, engine, engineChat } = mods;
    const created = await engineChat.createEngineChatId('cursor', { cwd: tmp, title: 't', env });
    assert.equal(created.cursorSessionStart, true);

    const entry = baseSession({ chatId: created.chatId, cursorSessionStart: true });
    const saved = registry.add(entry);

    const interactive = engine.buildInteractiveCommandString(saved, { trust: true });
    assert.ok(interactive.includes('-s'));
    assert.ok(!interactive.includes('--resume'));

    const runArgs = cursor.buildPrintArgs(saved, { prompt: 'run', env });
    assert.ok(runArgs.includes('-s'));

    const worker = registry.add(
      baseSession({
        title: 'spawn-child',
        chatId: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee',
        cursorSessionStart: true,
        parent: saved.id,
      })
    );
    const spawnArgs = cursor.buildPrintArgs(worker, { prompt: 'spawn', env });
    assert.ok(spawnArgs.includes('-s'));

    registry.update(saved.id, { cursorSessionStart: false });
    const sendArgs = cursor.buildPrintArgs(registry.find(saved.id), { prompt: 'send', env });
    assert.ok(sendArgs.includes('--resume'));
    assert.ok(!sendArgs.includes('-s'));
  });

  it('dispatch dry-run plans argv without executing the engine binary', () => {
    const { registry, dispatch } = mods;
    const messages = require('../lib/messages');
    const from = registry.add(
      baseSession({
        title: 'sender',
        chatId: '11111111-1111-4111-8111-111111111111',
        messaging: true,
        role: 'master',
      })
    );
    const to = registry.add(
      baseSession({
        title: 'target',
        chatId: '22222222-2222-4222-8222-222222222222',
        cursorSessionStart: true,
        messaging: true,
        parent: from.id,
      })
    );
    messages.postMessage({
      fromSession: from,
      to: to.id,
      text: 'wake me',
      delivery: 'wake',
      sessions: registry.list(),
    });

    const limits = dispatch.limitsFromEnv(env);
    const plan = (list) =>
      dispatch.planDispatch({
        dryRun: true,
        env,
        sessions: list,
        limits,
        isAlive: () => false,
        resolveBin: () => env.AGENTFLEET_CURSOR_BIN,
      });
    const action = plan(registry.list()).find((a) => a.sessionId === to.id);
    assert.ok(action && action.launch);
    assert.ok(action.argv.includes('-s'));
    assert.equal(fs.existsSync(logPath), false);

    registry.update(to.id, { cursorSessionStart: false });
    const action2 = plan(registry.list()).find((a) => a.sessionId === to.id);
    assert.ok(action2.argv.includes('--resume'));
  });
});