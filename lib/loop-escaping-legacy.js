'use strict';

/**
 * Frozen copy of origin/main escaping detection (whitespace tokenization).
 */

const fs = require('fs');
const path = require('path');

function canonicalPath(p) {
  if (!p) return p;
  try {
    if (fs.existsSync(p)) return fs.realpathSync(p);
  } catch (_) {
    /* ignore */
  }
  return path.resolve(p);
}

function isInside(p, root) {
  if (!p || !root) return false;
  const rel = path.relative(canonicalPath(root), canonicalPath(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function stripQuotes(s) {
  return String(s).replace(/^['"]|['"]$/g, '');
}

function legacyMainCandidateTokens(command) {
  const tokens = Array.isArray(command)
    ? command.map(String)
    : typeof command === 'string'
      ? command.split(/\s+/).filter(Boolean)
      : [];
  return tokens.map(stripQuotes).filter((t) => t && !t.startsWith('-'));
}

function legacyEscapingTokens(command, root) {
  if (!root) return [];
  const tokens = Array.isArray(command)
    ? command.map(String)
    : typeof command === 'string'
      ? command.split(/\s+/).filter(Boolean)
      : [];
  /** @type {{ token: string, resolved: string }[]} */
  const out = [];
  for (const raw of tokens) {
    const t = stripQuotes(raw);
    if (!t || t.startsWith('-')) continue;
    if (path.isAbsolute(t)) {
      if (!isInside(t, root) && !fs.existsSync(t) && /[\\/]/.test(t.slice(1))) {
        out.push({ token: t, resolved: t });
      }
      continue;
    }
    if (
      t === '..' ||
      t.startsWith('../') ||
      t.startsWith('..\\') ||
      /(^|[\\/])\.\.([\\/]|$)/.test(t)
    ) {
      const resolved = path.resolve(root, t);
      if (!isInside(resolved, root)) out.push({ token: t, resolved });
    }
  }
  return out;
}

module.exports = {
  legacyMainCandidateTokens,
  legacyEscapingTokens,
  isInside,
};