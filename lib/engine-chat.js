'use strict';

const cursor = require('./cursor');
const copilot = require('./copilot');
const opencode = require('./opencode');

/**
 * @returns {Promise<{ chatId: string, cursorSessionStart?: boolean }>}
 */
async function createEngineChatId(engineName, { cwd, title, quiet = true, env = process.env } = {}) {
  if (engineName === 'copilot') {
    return { chatId: copilot.newSessionId() };
  }
  if (engineName === 'opencode') {
    return { chatId: await opencode.createSession({ cwd, title }) };
  }
  const chatId = await cursor.createChat({ env });
  const out = { chatId };
  if (cursor.isUnifiedCursorCli(env)) out.cursorSessionStart = true;
  return out;
}

function normalizeEngineChatResult(result) {
  if (result && typeof result === 'object' && result.chatId != null) {
    return { chatId: String(result.chatId), cursorSessionStart: Boolean(result.cursorSessionStart) };
  }
  return { chatId: String(result), cursorSessionStart: false };
}

/** Copy chatId (+ unified -s flag) onto a registry entry object. */
function applyEngineChatFields(entry, result) {
  const norm = normalizeEngineChatResult(result);
  entry.chatId = norm.chatId;
  if (norm.cursorSessionStart) entry.cursorSessionStart = true;
  return entry;
}

module.exports = {
  createEngineChatId,
  normalizeEngineChatResult,
  applyEngineChatFields,
};