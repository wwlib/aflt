'use strict';

/**
 * readDeny: paths agents may not read during a loop phase (unlike protected.paths,
 * which only blocks edits). Enforced post-agent by scanning making-of calls.jsonl.
 */

const fs = require('fs');
const path = require('path');
const { globToRegExp } = require('./protected-paths');

function normalizePattern(pattern) {
  let p = String(pattern).trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

const READ_TOOL =
  /^(read|read_file|Read|grep|Grep|glob|glob_file_search|Glob|list|list_dir|List|search|find|cat|head|tail|codebase_search|file_search)/i;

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

function compileDeny(patterns) {
  return (patterns || []).map((pattern) => {
    const p = normalizePattern(pattern).replace(/\\/g, '/');
    const isAbs = path.isAbsolute(pattern) || /^[A-Za-z]:/.test(p);
    let re = null;
    if (p.endsWith('/**')) {
      re = null;
    } else {
      try {
        const globSrc = p.startsWith('/') ? p.slice(1) : p;
        re = globToRegExp(globSrc);
      } catch (_) {
        re = null;
      }
    }
    return {
      pattern,
      isAbs,
      prefix: p.endsWith('/**') ? p.slice(0, -3) : null,
      re,
      exact: !/[*?]/.test(p) && !p.endsWith('/') ? p : null,
    };
  });
}

function resolveCheckPath(token, cwd) {
  if (!token) return null;
  const t = String(token).trim();
  if (!t) return null;
  if (path.isAbsolute(t)) {
    try {
      return fs.realpathSync.native ? fs.realpathSync.native(t) : fs.realpathSync(t);
    } catch (_) {
      return path.resolve(t);
    }
  }
  return path.resolve(cwd || process.cwd(), t);
}

function pathMatchesDeny(absPath, patterns) {
  if (!absPath || !patterns || !patterns.length) return null;
  const norm = absPath.split(path.sep).join('/');
  const compiled = compileDeny(patterns);
  for (const g of compiled) {
    const patNorm = normalizePattern(g.pattern).replace(/\\/g, '/');
    if (g.prefix != null) {
      const pre = g.prefix;
      if (norm === pre || norm.startsWith(`${pre}/`)) return g.pattern;
      continue;
    }
    if (g.re && g.re.test(norm.replace(/^\//, ''))) return g.pattern;
    if (g.exact && (norm === patNorm || norm.startsWith(`${patNorm}/`))) return g.pattern;
    if (norm === patNorm || norm.startsWith(`${patNorm}/`)) return g.pattern;
  }
  return null;
}

function pathsFromToolCall(tc) {
  const out = [];
  if (!tc || !tc.name) return out;
  if (!READ_TOOL.test(String(tc.name))) return out;
  const args = tc.args;
  if (typeof args === 'string') {
    const m = args.match(/(?:path|file)[=:\s]+["']?([^"'\s]+)/i);
    if (m) out.push(m[1]);
    return out;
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
        const pat = pathMatchesDeny(abs.split(path.sep).join('/'), patterns);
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
  READ_TOOL,
};