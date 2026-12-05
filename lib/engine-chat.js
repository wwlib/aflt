'use strict';

const cursor = require('./cursor');
const copilot = require('./copilot');
const opencode = require('./opencode');

async function createEngineChatId(engineName, { cwd, title, quiet = true } = {}) {
  if (engineName === 'copilot') {
    return copilot.newSessionId();
  }
  if (engineName === 'opencode') {
    return opencode.createSession({ cwd, title });
  }
  return cursor.createChat();
}

module.exports = {
  createEngineChatId,
};