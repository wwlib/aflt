'use strict';

const path = require('path');

const DEV_HARMLESS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr']);

function stripQuotes(s) {
  return String(s).replace(/^['"]|['"]$/g, '');
}

function isHarmlessDevPath(resolved) {
  if (!resolved) return false;
  return DEV_HARMLESS.has(path.normalize(String(resolved)));
}

function commandString(command) {
  return Array.isArray(command) ? command.join(' ') : String(command);
}

function isIssue186GrepPattern(command, token) {
  const t = stripQuotes(token);
  if (t !== '/api/ingest') return false;
  const s = commandString(command);
  return /\b(grep|rg|ripgrep|egrep|fgrep)\b/i.test(s) && /\/api\/ingest/.test(s);
}

function isIssue186AwkRegex(command, token) {
  const t = stripQuotes(token);
  if (!/\^?M\[0-4\]/.test(t)) return false;
  return /\bawk\b/i.test(commandString(command));
}

function isGrepRegexpOptionValue(command, token) {
  const t = stripQuotes(token);
  const s = commandString(command);
  if (!/\bgrep\b|\begrep\b|\bfgrep\b|\brg\b|\bripgrep\b/i.test(s)) return false;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (
    new RegExp(`-e\\s+['"]?${esc}['"]?(?:\\s|$)`).test(s) ||
    new RegExp(`--regexp=['"]?${esc}['"]?(?:\\s|$)`).test(s)
  );
}

function isAllowlistedOperand(command, token) {
  const t = stripQuotes(token);
  if (isIssue186GrepPattern(command, t)) return true;
  if (isIssue186AwkRegex(command, t)) return true;
  if (isGrepRegexpOptionValue(command, t)) return true;
  return false;
}

function allowlistedLegacyTokens(command, root) {
  const legacy = require('./loop-escaping-legacy');
  return legacy
    .legacyEscapingTokens(command, root)
    .filter((e) => isAllowlistedOperand(command, e.token))
    .map((e) => e.token);
}

module.exports = {
  isHarmlessDevPath,
  isAllowlistedOperand,
  allowlistedLegacyTokens,
};
