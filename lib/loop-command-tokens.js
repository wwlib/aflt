'use strict';

/**
 * Tokenize loop eval commands and classify which argv tokens are filesystem
 * operands (vs grep/sed/awk patterns, programs, URLs, shell operators).
 */

const path = require('path');

/** @typedef {{ value: string, quoted: "'" | '"' | null, fromArray?: boolean }} ShellToken */

const GREP_LIKE = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ripgrep']);
const AWK_LIKE = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const SED_LIKE = new Set(['sed', 'gsed']);
const SHELL_WRAPPERS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);

/** Options that consume the next argv token (per command family). */
const OPT_TAKES_ARG = new Map([
  ['grep', new Set(['-e', '--regexp', '-f', '--file', '-m', '--max-count', '--label', '--color', '-C', '--context', '-A', '--after-context', '-B', '--before-context', '--include', '--exclude', '--exclude-dir', '--include-dir'])],
  ['egrep', new Set(['-e', '--regexp', '-f', '--file'])],
  ['fgrep', new Set(['-e', '--regexp', '-f', '--file'])],
  ['rg', new Set(['-e', '--regexp', '-f', '--file', '-g', '--glob', '-t', '--type', '-m', '--max-count', '--ignore-file', '-P', '--replace'])],
  ['ripgrep', new Set(['-e', '--regexp', '-f', '--file', '-g', '--glob', '-t', '--type', '-m', '--max-count', '--ignore-file', '-P', '--replace'])],
  ['awk', new Set(['-f', '--file', '-F', '--field-separator', '-v', '--assign', '-W', '--source'])],
  ['gawk', new Set(['-f', '--file', '-F', '--field-separator', '-v', '--assign'])],
  ['mawk', new Set(['-f', '-F', '-v'])],
  ['nawk', new Set(['-f', '-F', '-v'])],
  ['sed', new Set(['-e', '--expression', '-f', '--file'])],
  ['gsed', new Set(['-e', '--expression', '-f', '--file'])],
]);

const REDIRECT_RE = /^(?:\d>>?|\d<<|>>?|<<)$/;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Shell-like split: whitespace outside quotes; quotes preserved in `value`
 * (without delimiters). Supports simple redirection tokens (> >> < << 2> …).
 * @param {string|readonly string[]} command
 * @returns {ShellToken[]}
 */
function tokenizeCommand(command) {
  if (Array.isArray(command)) {
    return command.map((v) => ({ value: String(v), quoted: null, fromArray: true }));
  }
  const s = String(command);
  /** @type {ShellToken[]} */
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1;
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      let buf = '';
      while (i < s.length && s[i] !== q) {
        if (q === '"' && s[i] === '\\' && i + 1 < s.length) {
          buf += s[i + 1];
          i += 2;
          continue;
        }
        buf += s[i];
        i += 1;
      }
      if (i < s.length) i += 1;
      tokens.push({ value: buf, quoted: q });
      continue;
    }
    let buf = '';
    while (i < s.length && !/\s/.test(s[i])) {
      buf += s[i];
      i += 1;
      if (REDIRECT_RE.test(buf) && (i >= s.length || /\s/.test(s[i]))) break;
    }
    if (buf) tokens.push({ value: buf, quoted: null });
  }
  return tokens;
}

/**
 * Split a compound command on `&&`, `||`, and `;` (not inside quotes).
 * @param {string} s
 * @returns {string[]}
 */
function splitCompoundShell(s) {
  /** @type {string[]} */
  const parts = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === q && s[i - 1] !== '\\') q = null;
      continue;
    }
    if (c === "'" || c === '"') {
      q = c;
      cur += c;
      continue;
    }
    if (c === '&' && s[i + 1] === '&') {
      parts.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (c === '|' && s[i + 1] === '|') {
      parts.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (c === ';') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** @param {string|readonly string[]} command */
function commandSegments(command) {
  if (Array.isArray(command)) return [tokenizeCommand(command)];
  const compound = splitCompoundShell(String(command));
  return compound.map((seg) => tokenizeCommand(seg));
}

function cmdBase(argv0) {
  if (!argv0) return '';
  const base = path.basename(String(argv0).replace(/['"]/g, ''));
  const stripped = base.endsWith('.exe') ? base.slice(0, -4) : base;
  return stripped.toLowerCase();
}

function optSet(family) {
  return OPT_TAKES_ARG.get(family) || new Set();
}

/**
 * Indices into `tokens` that are filesystem path operands (not patterns/programs).
 * @param {ShellToken[]} tokens
 * @returns {Set<number>}
 */
function pathOperandIndices(tokens) {
  /** @type {Set<number>} */
  const paths = new Set();
  if (!tokens.length) return paths;

  const base = cmdBase(tokens[0].value);
  if (SHELL_WRAPPERS.has(base)) {
    return paths;
  }

  let i = 1;
  const takes = optSet(base);
  /** @type {number[]} */
  const positionals = [];

  while (i < tokens.length) {
    const tv = tokens[i].value;
    if (tv === '&&' || tv === '||' || tv === ';' || tv === '|') {
      i += 1;
      continue;
    }
    if (REDIRECT_RE.test(tv)) {
      const next = tokens[i + 1];
      if (next) {
        paths.add(i + 1);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-') {
      if (takes.has(tv)) {
        const arg = tokens[i + 1];
        if (arg) {
          if (tv === '-f' || tv === '--file') paths.add(i + 1);
          i += 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    positionals.push(i);
    i += 1;
  }

  if (GREP_LIKE.has(base)) {
    if (positionals.length >= 2) {
      for (let p = 1; p < positionals.length; p += 1) paths.add(positionals[p]);
    }
    return paths;
  }

  if (AWK_LIKE.has(base)) {
    if (positionals.length >= 1) {
      for (let p = 1; p < positionals.length; p += 1) paths.add(positionals[p]);
    }
    return paths;
  }

  if (SED_LIKE.has(base)) {
    if (positionals.length >= 2) {
      for (let p = 1; p < positionals.length; p += 1) paths.add(positionals[p]);
    }
    return paths;
  }

  if (base === 'node' || base === 'nodejs' || base === 'python' || base === 'python3') {
    if (positionals.length >= 1) paths.add(positionals[0]);
    for (let p = 1; p < positionals.length; p += 1) {
      const v = tokens[positionals[p]].value;
      if (looksLikePathToken(v)) paths.add(positionals[p]);
    }
    return paths;
  }

  for (const p of positionals) paths.add(p);
  return paths;
}

/** @param {ShellToken[]} tokens */
function collectPathOperandValues(tokens) {
  const idx = pathOperandIndices(tokens);
  /** @type {string[]} */
  const out = [];
  for (const i of idx) {
    const t = tokens[i];
    if (!t) continue;
    const v = t.value.trim();
    if (!v || v.startsWith('-') || REDIRECT_RE.test(v)) continue;
    if (URL_RE.test(v)) continue;
    out.push(v);
  }
  return out;
}

/**
 * All filesystem path operand strings in a command (all compound segments).
 * @param {string|readonly string[]} command
 * @returns {string[]}
 */
function pathOperands(command) {
  /** @type {string[]} */
  const all = [];
  for (const seg of commandSegments(command)) {
    const base = seg.length ? cmdBase(seg[0].value) : '';
    if (SHELL_WRAPPERS.has(base)) {
      for (let i = 1; i < seg.length; i += 1) {
        const tv = seg[i].value;
        if (tv === '-c' || tv === '--command') {
          const script = seg[i + 1];
          if (script) all.push(...pathOperands(script.value));
          break;
        }
      }
      continue;
    }
    all.push(...collectPathOperandValues(seg));
  }
  return all;
}

function looksLikePathToken(t) {
  if (!t) return false;
  if (URL_RE.test(t)) return false;
  if (t === '..' || t.startsWith('../') || t.startsWith('..\\')) return true;
  if (t.startsWith('~/') || t === '~') return true;
  if (path.isAbsolute(t)) return true;
  if (/[\\/]/.test(t)) return true;
  return false;
}

function expandUser(p) {
  if (p === '~') return require('os').homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(require('os').homedir(), p.slice(2));
  }
  return p;
}

module.exports = {
  tokenizeCommand,
  commandSegments,
  pathOperands,
  pathOperandIndices,
  looksLikePathToken,
  expandUser,
  GREP_LIKE,
};