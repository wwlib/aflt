'use strict';

const fs = require('fs');
const path = require('path');
const runHistory = require('../run-history');
const registry = require('../registry');
const { fleetDirFromEnv } = require('../util');

const DEFAULT_CHUNK = 64 * 1024;

function resolveLogPath(session, env = process.env) {
  if (!session) return null;
  if (session.lastOutput && fs.existsSync(session.lastOutput)) return session.lastOutput;
  const home = fleetDirFromEnv(env);
  const dir = path.join(home, 'runs', session.id);
  const files = runHistory.listRunLogFiles(session, { home });
  if (!files.length) return null;
  return files[0].path;
}

/**
 * Incremental tail read: from byte offset (or last N bytes when offset omitted).
 */
function readLogTail(filePath, opts = {}) {
  if (!filePath) return { text: '', offset: 0, size: 0, path: null };
  let st;
  try {
    st = fs.statSync(filePath);
  } catch (_) {
    return { text: '', offset: 0, size: 0, path: filePath };
  }
  const size = st.size;
  const maxBytes = opts.maxBytes != null ? Number(opts.maxBytes) : DEFAULT_CHUNK;
  let offset = opts.offset != null ? Number(opts.offset) : Math.max(0, size - maxBytes);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  if (offset > size) offset = size;
  const len = Math.min(maxBytes, size - offset);
  if (len <= 0) {
    return { text: '', offset: size, size, path: filePath };
  }
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, buf, 0, len, offset);
  } finally {
    fs.closeSync(fd);
  }
  let text = buf.toString('utf8');
  if (offset > 0) {
    const nl = text.indexOf('\n');
    if (nl !== -1) text = text.slice(nl + 1);
  }
  return { text, offset: size, size, path: filePath };
}

function tailForSession(session, state = {}, env = process.env) {
  const logPath = resolveLogPath(session, env);
  const prevOffset = state.offset || 0;
  if (!logPath) {
    return { ...state, text: state.text || '', path: null, offset: 0, size: 0 };
  }
  const chunk = readLogTail(logPath, {
    offset: state.follow ? prevOffset : undefined,
    maxBytes: state.maxBytes,
  });
  const joined = state.follow ? (state.text || '') + chunk.text : chunk.text;
  const lines = joined.split('\n');
  const maxLines = state.maxLines || 200;
  const trimmed = lines.slice(-maxLines).join('\n');
  return {
    text: trimmed,
    offset: chunk.offset,
    size: chunk.size,
    path: logPath,
    follow: Boolean(state.follow),
  };
}

module.exports = {
  DEFAULT_CHUNK,
  resolveLogPath,
  readLogTail,
  tailForSession,
};