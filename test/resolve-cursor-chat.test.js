'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { workspaceHash } = require('../lib/cursor');
const purge = require('../lib/purge');

describe('resolveCursorChatDir', () => {
  let tmp;
  let env;
  const chatId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-resolve-chat-'));
    env = {
      ...process.env,
      HOME: tmp,
      AGENTFLEET_CURSOR_HOME: path.join(tmp, 'cursor-home'),
      AGENTFLEET_GROK_AGENT_HOME: path.join(tmp, 'grok-host'),
    };
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function mkdirChat(rootHome, cwd, id = chatId) {
    const dir = path.join(rootHome, 'chats', workspaceHash(cwd), id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'store.db'), 'x');
    return dir;
  }

  it('prefers the cwd-hash dir when it exists in exactly one root', () => {
    const cwd = path.join(tmp, 'projects', 'demo');
    const cursorDir = mkdirChat(env.AGENTFLEET_CURSOR_HOME, cwd);
    mkdirChat(env.AGENTFLEET_GROK_AGENT_HOME, path.join(tmp, 'other'));

    const otherId = 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee';
    const stray = path.join(env.AGENTFLEET_GROK_AGENT_HOME, 'chats', workspaceHash(cwd), otherId);
    fs.mkdirSync(stray, { recursive: true });

    const session = { chatId, cwd, engine: 'cursor' };
    const r = purge.resolveCursorChatDir(session, env);
    assert.equal(r.status, 'found');
    assert.equal(r.path, cursorDir);
  });

  it('reports ambiguous when the same cwd-hash chat exists in both roots', () => {
    const cwd = path.join(tmp, 'projects', 'demo');
    const a = mkdirChat(env.AGENTFLEET_CURSOR_HOME, cwd);
    const b = mkdirChat(env.AGENTFLEET_GROK_AGENT_HOME, cwd);
    assert.notEqual(a, b);

    const session = { chatId, cwd, engine: 'cursor' };
    const r = purge.resolveCursorChatDir(session, env);
    assert.equal(r.status, 'ambiguous');
    assert.equal(r.hits.length, 2);
  });
});