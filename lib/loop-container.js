'use strict';

const crypto = require('crypto');

/**
 * Loop-root registry rows group a loop's phase sessions (History nesting,
 * usage roll-up). They are containers, not chats: no engine session is
 * created for them and nothing may launch or resume them.
 *
 * New rows: `kind: "loop"` + `loopName` + a non-engine `loop-<uuid>` chatId.
 * Legacy rows (created with a real engine chat id) are recognised by the
 * `loop-root` tag.
 */

const CHAT_PREFIX = 'loop-';

function isLoopContainer(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.kind === 'loop') return true;
  return Array.isArray(session.tags) && session.tags.includes('loop-root');
}

function loopNameOf(session) {
  if (!session) return null;
  if (session.loopName) return String(session.loopName);
  const title = String(session.title || '');
  return title.startsWith('loop-') ? title.slice(5) : title || null;
}

function newContainerChatId() {
  return `${CHAT_PREFIX}${crypto.randomUUID()}`;
}

function containerMessage(session) {
  const name = loopNameOf(session) || '<name>';
  return (
    `"${session.title}" is a loop container, not a chat — nothing to resume or run. ` +
    `Use: aflt loop status ${name} · aflt making-of ${name} · dashboard Loops tab`
  );
}

function assertNotLoopContainer(session) {
  if (!isLoopContainer(session)) return;
  const err = new Error(containerMessage(session));
  err.code = 'LOOP_CONTAINER';
  throw err;
}

module.exports = {
  isLoopContainer,
  loopNameOf,
  newContainerChatId,
  containerMessage,
  assertNotLoopContainer,
};
