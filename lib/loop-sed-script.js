'use strict';

/**
 * Minimal sed script parse for r/R/w/W and s…w file targets.
 * Ambiguous scripts return ok: false (caller must not exempt the program token).
 */

function skipWs(s, i) {
  while (i < s.length && /[\s]/.test(s[i])) i += 1;
  return i;
}

function readDelimited(s, i, delim) {
  let j = i;
  while (j < s.length) {
    if (s[j] === '\\' && j + 1 < s.length) {
      j += 2;
      continue;
    }
    if (s[j] === delim) return { end: j, ok: true };
    j += 1;
  }
  return { ok: false };
}

function readToken(s, i) {
  i = skipWs(s, i);
  if (i >= s.length) return { ok: false };
  let j = i;
  while (j < s.length && !/[\s;}\n]/.test(s[j])) j += 1;
  if (j === i) return { ok: false };
  return { ok: true, value: s.slice(i, j), end: j };
}

/** @returns {number | { ok: false }} */
function parseOneAddress(s, i) {
  i = skipWs(s, i);
  if (i >= s.length) return { ok: false };
  if (s[i] === '$') {
    let j = i + 1;
    j = skipWs(s, j);
    if (s[j] === '+') {
      j += 1;
      while (j < s.length && /\d/.test(s[j])) j += 1;
    } else if (s[j] === '~') {
      j += 1;
      while (j < s.length && /\d/.test(s[j])) j += 1;
    }
    return j;
  }
  if (/\d/.test(s[i])) {
    let j = i;
    while (j < s.length && /\d/.test(s[j])) j += 1;
    j = skipWs(s, j);
    if (s[j] === ',') {
      const inner = parseOneAddress(s, j + 1);
      if (inner && typeof inner === 'object' && inner.ok === false) return inner;
      return typeof inner === 'number' ? inner : { ok: false };
    }
    if (s[j] === '+') {
      j += 1;
      while (j < s.length && /\d/.test(s[j])) j += 1;
      return j;
    }
    if (s[j] === '~') {
      j += 1;
      while (j < s.length && /\d/.test(s[j])) j += 1;
      return j;
    }
    return j;
  }
  if (s[i] === '/' || s[i] === '\\') {
    let delim = s[i];
    if (delim === '\\') {
      if (i + 1 >= s.length) return { ok: false };
      delim = s[i + 1];
      const r = readDelimited(s, i + 2, delim);
      if (!r.ok) return r;
      return r.end + 1;
    }
    const r = readDelimited(s, i + 1, '/');
    if (!r.ok) return r;
    return r.end + 1;
  }
  return { ok: false };
}

function parseAddresses(s, i) {
  let start = i;
  for (;;) {
    i = skipWs(s, i);
    if (i >= s.length) break;
    const next = parseOneAddress(s, i);
    if (next && typeof next === 'object' && next.ok === false) {
      if (i === start) return i;
      return { ok: false };
    }
    if (typeof next !== 'number') return { ok: false };
    i = next;
    i = skipWs(s, i);
    if (s[i] === ',') {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function parseSubstitute(s, i) {
  if (s[i] !== 's') return { ok: false };
  const delim = s[i + 1];
  if (!delim || delim === '\n' || delim === '\r') return { ok: false };
  let r = readDelimited(s, i + 2, delim);
  if (!r.ok) return r;
  r = readDelimited(s, r.end + 1, delim);
  if (!r.ok) return r;
  let j = r.end + 1;
  /** @type {string[]} */
  const files = [];
  let hasFileIO = false;
  while (j < s.length && /[gpGP0-9iIwIMlLaeE]/.test(s[j])) {
    if (s[j] === 'w' || s[j] === 'W') {
      hasFileIO = true;
      const tok = readToken(s, j + 1);
      if (!tok.ok) return { ok: false };
      files.push(tok.value);
      j = tok.end;
      break;
    }
    j += 1;
  }
  return { ok: true, end: j, hasFileIO, fileTargets: files };
}

/**
 * @param {string} chunk
 * @returns {{ ok: boolean, hasFileIO: boolean, fileTargets: string[] }}
 */
function parseSedCommandChunk(chunk) {
  let s = String(chunk).trim();
  if (!s || s === '}') return { ok: true, hasFileIO: false, fileTargets: [] };

  let i = 0;
  const addr = parseAddresses(s, i);
  if (addr && typeof addr === 'object' && addr.ok === false) {
    return { ok: false, hasFileIO: true, fileTargets: [] };
  }
  i = typeof addr === 'number' ? addr : 0;

  i = skipWs(s, i);
  if (i < s.length && s[i] === '!') i += 1;
  i = skipWs(s, i);
  if (i >= s.length) return { ok: true, hasFileIO: false, fileTargets: [] };

  if (s[i] === '{') {
    let depth = 0;
    let start = i;
    for (let j = i; j < s.length; j += 1) {
      if (s[j] === '{') depth += 1;
      else if (s[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          const inner = s.slice(start + 1, j);
          const parts = splitSedCommands(inner);
          if (parts === null) return { ok: false, hasFileIO: true, fileTargets: [] };
          /** @type {string[]} */
          const files = [];
          let hasFileIO = false;
          for (const p of parts) {
            const sub = parseSedCommandChunk(p);
            if (!sub.ok) return sub;
            if (sub.hasFileIO) hasFileIO = true;
            files.push(...sub.fileTargets);
          }
          return { ok: true, hasFileIO, fileTargets: files };
        }
      }
    }
    return { ok: false, hasFileIO: true, fileTargets: [] };
  }

  const c = s[i];
  if (c === 's') {
    const sub = parseSubstitute(s, i);
    if (!sub.ok) return { ok: false, hasFileIO: true, fileTargets: sub.fileTargets || [] };
    return {
      ok: true,
      hasFileIO: sub.hasFileIO,
      fileTargets: sub.fileTargets,
    };
  }
  if (c === 'r' || c === 'R' || c === 'w' || c === 'W') {
    const tok = readToken(s, i + 1);
    if (!tok.ok) return { ok: false, hasFileIO: true, fileTargets: [] };
    return { ok: true, hasFileIO: true, fileTargets: [tok.value] };
  }
  return { ok: true, hasFileIO: false, fileTargets: [] };
}

/**
 * Split script into commands on ; and newlines outside delimited regexes and braces.
 * @returns {string[] | null}
 */
function splitSedCommands(script) {
  const s = String(script);
  /** @type {string[]} */
  const parts = [];
  let buf = '';
  let i = 0;
  let brace = 0;
  let delim = null;
  let escape = false;

  const flush = () => {
    const t = buf.trim();
    if (t) parts.push(t);
    buf = '';
  };

  while (i < s.length) {
    const ch = s[i];
    if (delim) {
      buf += ch;
      if (escape) {
        escape = false;
        i += 1;
        continue;
      }
      if (ch === '\\') {
        escape = true;
        i += 1;
        continue;
      }
      if (ch === delim) delim = null;
      i += 1;
      continue;
    }
    if (ch === '{') {
      brace += 1;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === '}') {
      brace -= 1;
      buf += ch;
      i += 1;
      continue;
    }
    if ((ch === '/' || ch === '\\') && brace === 0) {
      if (ch === '\\' && i + 1 < s.length) {
        delim = s[i + 1];
        buf += ch + s[i + 1];
        i += 2;
        continue;
      }
      if (ch === '/') {
        delim = '/';
        buf += ch;
        i += 1;
        continue;
      }
    }
    if (brace === 0 && (ch === ';' || ch === '\n')) {
      flush();
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  flush();
  return parts;
}

function parseSedScript(script) {
  const parts = splitSedCommands(script);
  if (parts === null) {
    return { ok: false, hasFileCommands: true, fileTargets: [] };
  }
  /** @type {string[]} */
  const fileTargets = [];
  let hasFileCommands = false;
  let ambiguous = false;
  for (const p of parts) {
    const r = parseSedCommandChunk(p);
    if (!r.ok) ambiguous = true;
    if (r.hasFileIO) hasFileCommands = true;
    fileTargets.push(...r.fileTargets);
  }
  if (ambiguous) {
    return { ok: false, hasFileCommands: true, fileTargets };
  }
  return { ok: true, hasFileCommands, fileTargets };
}

function sedScriptMayExempt(script) {
  const p = parseSedScript(script);
  return p.ok && !p.hasFileCommands;
}

function sedExpressionPaths(expr) {
  const p = parseSedScript(expr);
  if (p.ok) return p.fileTargets;
  return [];
}

module.exports = {
  parseSedScript,
  sedScriptMayExempt,
  sedExpressionPaths,
  splitSedCommands,
};