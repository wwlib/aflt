'use strict';

/**
 * readDeny: paths agents may not read during a loop phase (unlike protected.paths,
 * which only blocks edits). Enforced post-hoc after the agent step by scanning
 * runs/<id>/calls.jsonl (tool calls including shell commands).
 */

const fs = require('fs');
const path = require('path');
const { globToRegExp } = require('./protected-paths');

function normalizePattern(pattern) {
  let p = String(pattern).trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

/** Longest existing prefix realpath + rest (for paths that do not exist yet; macOS /var vs /private/var). */
function canonicalUnresolvedSlashes(abs) {
  const resolved = path.resolve(abs);
  const { root } = path.parse(resolved);
  const rest = resolved.slice(root.length).split(path.sep).filter(Boolean);
  for (let len = rest.length; len >= 1; len -= 1) {
    const probe = path.join(root, ...rest.slice(0, len));
    try {
      if (!fs.existsSync(probe)) continue;
      const rp = fs.realpathSync.native ? fs.realpathSync.native(probe) : fs.realpathSync(probe);
      return path.join(rp, ...rest.slice(len)).split(path.sep).join('/');
    } catch (_) {
      /* try shorter prefix */
    }
  }
  return resolved.split(path.sep).join('/');
}

/** Canonical absolute path with forward slashes (realpath when possible; macOS /private/tmp vs /tmp). */
function normAbsSlashes(p) {
  if (p == null || p === '') return null;
  const resolved = path.resolve(p);
  try {
    const rp = fs.realpathSync.native ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
    return rp.split(path.sep).join('/');
  } catch (_) {
    return canonicalUnresolvedSlashes(resolved);
  }
}

const READ_TOOL =
  /^(read|read_file|Read|grep|Grep|glob|glob_file_search|Glob|list|list_dir|List|search|find|cat|head|tail|codebase_search|file_search)/i;

const SHELL_TOOL =
  /^(shell|bash|sh|run_terminal_cmd|terminal|execute|exec|run_command|command|run_cmd)/i;

function normalizeReadDeny(raw, label) {
  if (raw == null) return { ok: true, value: null };
  const list = Array.isArray(raw) ? raw : null;
  if (!list || !list.length) {
    return { ok: false, error: `${label}: readDeny must be a non-empty array of glob/path patterns` };
  }
  const patterns = [];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) {
      return { ok: false, error: `${label}: readDeny entries must be non-empty strings` };
    }
    patterns.push(item.trim());
  }
  return { ok: true, value: patterns };
}

function pathRelativeToCwd(normAbsPath, cwdNorm) {
  if (!cwdNorm) return null;
  if (normAbsPath === cwdNorm) return '';
  const prefix = `${cwdNorm}/`;
  if (normAbsPath.startsWith(prefix)) return normAbsPath.slice(prefix.length);
  return null;
}

/**
 * @param {string} normPath absolute path with forward slashes
 * @param {string} pattern original deny pattern
 * @param {string|null} cwdNorm loop cwd absolute, forward slashes
 */
function singlePatternMatches(normPath, pattern, cwdNorm) {
  const p = normalizePattern(pattern).replace(/\\/g, '/');
  const isAbsPat = path.isAbsolute(pattern) || /^[A-Za-z]:/.test(p);
  const matchNorm = (pat, target) => {
    if (pat.endsWith('/**')) {
      const pre = pat.slice(0, -3);
      return target === pre || target.startsWith(`${pre}/`);
    }
    if (!/[*?]/.test(pat) && !pat.endsWith('/')) {
      if (target === pat || target.startsWith(`${pat}/`)) return true;
    }
    try {
      const globSrc = pat.startsWith('/') ? pat.slice(1) : pat;
      if (globToRegExp(globSrc).test(target.replace(/^\//, ''))) return true;
    } catch (_) {
      /* ignore */
    }
    return target === pat || target.startsWith(`${pat}/`);
  };

  const targets = [normPath];
  const rel = pathRelativeToCwd(normPath, cwdNorm);
  if (rel != null) targets.push(rel);

  const patterns = [p];
  if (!isAbsPat && cwdNorm) {
    const cwdLocal = cwdNorm.replace(/\//g, path.sep);
    patterns.push(normAbsSlashes(path.join(cwdLocal, p)));
  }

  for (const pat of patterns) {
    for (const target of targets) {
      if (matchNorm(pat, target)) return pattern;
    }
  }
  return null;
}

function pathMatchesDeny(absPath, patterns, opts = {}) {
  if (!absPath || !patterns || !patterns.length) return null;
  const norm = normAbsSlashes(absPath);
  const cwdNorm = opts.cwd ? normAbsSlashes(opts.cwd) : null;
  for (const pattern of patterns) {
    const hit = singlePatternMatches(norm, pattern, cwdNorm);
    if (hit) return hit;
  }
  return null;
}

function pathsFromShellCommand(cmd) {
  const out = [];
  const s = String(cmd || '');
  if (!s.trim()) return out;
  const builtinRe =
    /(?:\b(?:cat|head|tail|less|more|grep|rg|sed|awk|node|python\d*|perl|ruby)\b)\s+(['"]?)([^\s'";|&]+)\1/gi;
  for (const m of s.matchAll(builtinRe)) {
    if (m[2]) out.push(m[2]);
  }
  for (const m of s.matchAll(/(['"])((?:\.{0,2}\/|\~\/)[^'"]+)\1/g)) {
    out.push(m[2]);
  }
  for (const m of s.matchAll(/(?:^|[\s|;&])(~?[\w.-]*\/[\w./~-]+)/g)) {
    const t = m[1];
    if (t && !t.startsWith('http')) out.push(t);
  }
  return [...new Set(out)];
}

function pathsFromToolCall(tc) {
  const out = [];
  if (!tc || !tc.name) return out;
  const name = String(tc.name);
  if (SHELL_TOOL.test(name)) {
    const args = tc.args;
    const cmd =
      typeof args === 'string'
        ? args
        : args && (args.command || args.cmd || args.script || args.shell_command || args.input);
    return pathsFromShellCommand(cmd);
  }
  if (!READ_TOOL.test(name)) return out;
  const args = tc.args;
  if (typeof args === 'string') {
    out.push(...pathsFromShellCommand(args));
    const m = args.match(/(?:path|file)[=:\s]+["']?([^"'\s]+)/i);
    if (m) out.push(m[1]);
    return [...new Set(out)];
  }
  if (args && typeof args === 'object') {
    for (const k of ['path', 'file_path', 'target_file', 'filePath', 'target_directory', 'directory']) {
      if (args[k]) out.push(String(args[k]));
    }
  }
  return out;
}

function readCallsFile(sessionId, home) {
  if (!sessionId || !home) return [];
  const file = path.join(home, 'runs', sessionId, 'calls.jsonl');
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const calls = [];
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row && row.v) calls.push(row);
    } catch (_) {
      /* skip */
    }
  }
  return calls;
}

/**
 * @returns {null|Array<{path:string,pattern:string,tool:string}>}
 */
function findReadDenials(sessionId, patterns, opts = {}) {
  if (!patterns || !patterns.length) return [];
  const cwd = opts.cwd || process.cwd();
  const calls = readCallsFile(sessionId, opts.home);
  const hits = [];
  const seen = new Set();
  for (const call of calls) {
    for (const tc of call.toolCalls || []) {
      for (const raw of pathsFromToolCall(tc)) {
        const abs = resolveCheckPath(raw, cwd);
        if (!abs) continue;
        const pat = pathMatchesDeny(abs, patterns, { cwd });
        if (!pat) continue;
        const key = `${abs}\0${pat}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ path: abs, pattern: pat, tool: tc.name || 'tool' });
      }
    }
  }
  return hits;
}

function resolveCheckPath(token, cwd) {
  if (!token) return null;
  let t = String(token).trim();
  if (!t) return null;
  if (t.startsWith('~')) t = path.join(require('os').homedir(), t.slice(1).replace(/^\//, ''));
  const cwdBase = normAbsSlashes(cwd || process.cwd());
  const cwdLocal = cwdBase.replace(/\//g, path.sep);
  if (path.isAbsolute(t)) {
    return normAbsSlashes(t).replace(/\//g, path.sep);
  }
  return normAbsSlashes(path.join(cwdLocal, t)).replace(/\//g, path.sep);
}

function formatReadDenials(hits) {
  return (hits || [])
    .map((h) => `${h.path} (read denied by ${h.pattern}, tool ${h.tool})`)
    .join(', ');
}

module.exports = {
  normalizeReadDeny,
  pathMatchesDeny,
  findReadDenials,
  formatReadDenials,
  pathsFromToolCall,
  pathsFromShellCommand,
  READ_TOOL,
  SHELL_TOOL,
};