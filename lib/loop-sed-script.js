'use strict';

/**
 * Fail-closed sed script parser: exempt only when the entire script parses with no
 * bytes left and every command is read-only:
 *   p P d D n N g G h H x l = q Q z ; b t T : (optional label) ; { } with nested
 *   read-only commands ; # comments ; s/re/repl/FLAGS (FLAGS ⊆ [gpiImM0-9], no w/e) ;
 *   y/src/dst/ (equal length) ; a/i/c\\ one-line text until ; or newline.
 * Addresses: N, $, /re/[IM], \\cREc, N,M, N~step, addr,+N, addr,~N, 0,/re/ ; optional !.
 * Never exempt: r R w W e F v, s…w or s…e, unknown commands, or trailing junk.
 */

const READONLY_SINGLE = new Set('pPdDnNgGhHx=lqQz'.split(''));
const READONLY_BT = new Set(['b', 't', 'T', ':']);
const S_FLAG_OK = /^[gpiImM0-9]*$/;

function skipWs(s, i) {
  while (i < s.length && /[ \t\r]/.test(s[i])) i += 1;
  return i;
}

function skipWsAndComments(s, i) {
  for (;;) {
    i = skipWs(s, i);
    if (i < s.length && s[i] === '#') {
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    break;
  }
  return i;
}

function readDelimited(s, i, delim) {
  if (i >= s.length) return { ok: false };
  let j = i;
  while (j < s.length) {
    if (s[j] === '\\' && j + 1 < s.length) {
      j += 2;
      continue;
    }
    if (s[j] === delim) return { ok: true, end: j + 1 };
    j += 1;
  }
  return { ok: false };
}

function readFilename(s, i) {
  i = skipWs(s, i);
  if (i >= s.length) return { ok: false };
  let j = i;
  while (j < s.length && !/[\s;}\n]/.test(s[j])) j += 1;
  if (j === i) return { ok: false };
  return { ok: true, value: s.slice(i, j), end: j };
}

function regexAddrModifiers(s, i) {
  if (i < s.length && (s[i] === 'I' || s[i] === 'M')) return i + 1;
  return i;
}

/** @returns {number | { ok: false }} */
function parseOneAddress(s, i) {
  i = skipWs(s, i);
  if (i >= s.length) return { ok: false };

  if (s[i] === '0') {
    i += 1;
    i = skipWs(s, i);
    if (s[i] !== ',') return { ok: false };
    i += 1;
    i = skipWs(s, i);
    if (s[i] !== '/' && s[i] !== '\\') return { ok: false };
  }

  if (s[i] === '$') {
    let j = i + 1;
    j = skipWs(s, j);
    if (j < s.length && s[j] === '+') {
      j += 1;
      if (!/\d/.test(s[j])) return { ok: false };
      while (j < s.length && /\d/.test(s[j])) j += 1;
    } else if (j < s.length && s[j] === '~') {
      j += 1;
      if (!/\d/.test(s[j])) return { ok: false };
      while (j < s.length && /\d/.test(s[j])) j += 1;
    }
    return j;
  }

  if (/\d/.test(s[i])) {
    let j = i;
    while (j < s.length && /\d/.test(s[j])) j += 1;
    j = skipWs(s, j);
    if (j < s.length && s[j] === '~') {
      j += 1;
      if (!/\d/.test(s[j])) return { ok: false };
      while (j < s.length && /\d/.test(s[j])) j += 1;
      return j;
    }
    if (j < s.length && s[j] === '+') {
      j += 1;
      if (!/\d/.test(s[j])) return { ok: false };
      while (j < s.length && /\d/.test(s[j])) j += 1;
      return j;
    }
    return j;
  }

  if (s[i] === '/') {
    const r = readDelimited(s, i + 1, '/');
    if (!r.ok) return r;
    return regexAddrModifiers(s, r.end);
  }

  if (s[i] === '\\') {
    if (i + 1 >= s.length) return { ok: false };
    const delim = s[i + 1];
    const r = readDelimited(s, i + 2, delim);
    if (!r.ok) return r;
    return regexAddrModifiers(s, r.end);
  }

  return { ok: false };
}

function parseAddressRange(s, i) {
  const a1 = parseOneAddress(s, i);
  if (typeof a1 !== 'number') return a1;
  let j = skipWs(s, a1);
  if (j < s.length && s[j] === ',') {
    const a2 = parseOneAddress(s, j + 1);
    if (typeof a2 !== 'number') return a2;
    return a2;
  }
  return a1;
}

function shellPathsFromText(text) {
  try {
    return require('./loop-command-tokens').smartFileOperandValues(String(text));
  } catch (_) {
    return [];
  }
}

function parseSubstitute(s, i) {
  if (s[i] !== 's') return { ok: false };
  const delim = s[i + 1];
  if (!delim || delim === '\n' || delim === '\r') return { ok: false };
  let r = readDelimited(s, i + 2, delim);
  if (!r.ok) return r;
  r = readDelimited(s, r.end, delim);
  if (!r.ok) return r;
  let j = r.end;
  let flags = '';
  while (j < s.length && /[gpiImM0-9wWeE]/.test(s[j])) {
    flags += s[j];
    j += 1;
  }
  if (/[wWeE]/.test(flags)) {
    return { ok: true, end: j, readOnly: false, fileTargets: [], shellPaths: [] };
  }
  if (!S_FLAG_OK.test(flags)) {
    return { ok: false };
  }
  return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
}

function parseYtrans(s, i) {
  if (s[i] !== 'y') return { ok: false };
  const delim = s[i + 1];
  if (!delim || delim === '\n') return { ok: false };
  const a = readDelimited(s, i + 2, delim);
  if (!a.ok) return a;
  const b = readDelimited(s, a.end, delim);
  if (!b.ok) return b;
  const src = s.slice(i + 2, a.end - 1);
  const dst = s.slice(a.end, b.end - 1);
  if (src.length !== dst.length) return { ok: false };
  return { ok: true, end: b.end, readOnly: true, fileTargets: [], shellPaths: [] };
}

function parseAicText(s, i) {
  const c = s[i];
  if (c !== 'a' && c !== 'i' && c !== 'c') return { ok: false };
  let j = i + 1;
  if (j < s.length && s[j] === '\\') {
    j += 1;
    if (j < s.length && s[j] === '\n') {
      j += 1;
      while (j < s.length) {
        const nl = s.indexOf('\n', j);
        const slice = nl < 0 ? s.slice(j) : s.slice(j, nl);
        if (slice.trim() === '.') {
          j = nl < 0 ? s.length : nl + 1;
          return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
        }
        if (nl < 0) return { ok: false };
        j = nl + 1;
      }
      return { ok: false };
    }
    while (j < s.length && !/[;\n]/.test(s[j])) j += 1;
    return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
  }
  return { ok: false };
}

function parseLabel(s, i) {
  let j = i + 1;
  while (j < s.length && /[A-Za-z0-9_-]/.test(s[j])) j += 1;
  return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
}

function parseBlock(s, i) {
  if (s[i] !== '{') return { ok: false };
  let j = i + 1;
  let depth = 1;
  while (j < s.length && depth) {
    if (s[j] === '{') depth += 1;
    else if (s[j] === '}') {
      depth -= 1;
      if (depth === 0) {
        const inner = s.slice(i + 1, j);
        let k = 0;
        let readOnly = true;
        /** @type {string[]} */
        const fileTargets = [];
        /** @type {string[]} */
        const shellPaths = [];
        while (k < inner.length) {
          k = skipWsAndComments(inner, k);
          if (k >= inner.length) break;
          const sub = parseOneCommand(inner, k);
          if (!sub.ok) return { ok: false };
          if (!sub.readOnly) readOnly = false;
          fileTargets.push(...sub.fileTargets);
          shellPaths.push(...sub.shellPaths);
          k = sub.end;
          k = skipWsAndComments(inner, k);
          if (k < inner.length && inner[k] === ';') {
            k += 1;
            continue;
          }
          if (k < inner.length && inner[k] === '\n') {
            k += 1;
            continue;
          }
          if (k < inner.length) return { ok: false };
        }
        return {
          ok: true,
          end: j + 1,
          readOnly,
          fileTargets,
          shellPaths,
        };
      }
    }
    j += 1;
  }
  return { ok: false };
}

function parseOneCommand(s, i) {
  i = skipWsAndComments(s, i);
  if (i >= s.length) return { ok: false };

  const addrStart = i;
  const ar = parseAddressRange(s, i);
  if (typeof ar !== 'number') {
    if (i === addrStart) {
      /* no address */
    } else {
      return { ok: false };
    }
  }
  i = typeof ar === 'number' ? ar : addrStart;

  i = skipWs(s, i);
  let negated = false;
  if (i < s.length && s[i] === '!') {
    negated = true;
    i += 1;
  }
  i = skipWs(s, i);
  if (i >= s.length) return { ok: false };

  const cmd = s[i];

  if (cmd === '{') {
    return parseBlock(s, i);
  }

  if (cmd === 's') {
    const sub = parseSubstitute(s, i);
    if (!sub.ok) return sub;
    i = sub.end;
    i = skipWs(s, i);
    if (i < s.length && !/[;\n}]/.test(s[i])) return { ok: false };
    return sub;
  }

  if (cmd === 'y') {
    const y = parseYtrans(s, i);
    if (!y.ok) return y;
    i = y.end;
    i = skipWs(s, i);
    if (i < s.length && !/[;\n}]/.test(s[i])) return { ok: false };
    return y;
  }

  if (cmd === 'r' || cmd === 'R' || cmd === 'w' || cmd === 'W') {
    const f = readFilename(s, i + 1);
    if (!f.ok) return { ok: false };
    return {
      ok: true,
      end: f.end,
      readOnly: false,
      fileTargets: [f.value],
      shellPaths: [],
    };
  }

  if (cmd === 'e') {
    let j = i + 1;
    while (j < s.length && !/[;\n}]/.test(s[j])) j += 1;
    const shell = s.slice(i + 1, j).trim();
    const paths = shellPathsFromText(shell);
    return {
      ok: true,
      end: j,
      readOnly: false,
      fileTargets: [],
      shellPaths: paths,
    };
  }

  if (cmd === 'F' || cmd === 'v') {
    return { ok: false };
  }

  if (cmd === 'a' || cmd === 'i' || cmd === 'c') {
    const a = parseAicText(s, i);
    if (!a.ok) return a;
    i = a.end;
    i = skipWs(s, i);
    if (i < s.length && !/[;\n}]/.test(s[i])) return { ok: false };
    return a;
  }

  if (cmd === ':') {
    const lab = parseLabel(s, i);
    if (!lab.ok) return lab;
    i = lab.end;
    if (i < s.length && !/[;\n}\s]/.test(s[i])) return { ok: false };
    return lab;
  }

  if (READONLY_BT.has(cmd)) {
    let j = i + 1;
    while (j < s.length && /[A-Za-z0-9_-]/.test(s[j])) j += 1;
    j = skipWs(s, j);
    if (j < s.length && !/[;\n}]/.test(s[j])) return { ok: false };
    return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
  }

  if (READONLY_SINGLE.has(cmd)) {
    const j = i + 1;
    const rest = skipWs(s, j);
    if (rest < s.length && !/[;\n}]/.test(s[rest])) return { ok: false };
    return { ok: true, end: j, readOnly: true, fileTargets: [], shellPaths: [] };
  }

  return { ok: false };
}

function parseSedScript(script) {
  const s = String(script);
  let i = 0;
  let readOnly = true;
  /** @type {string[]} */
  const fileTargets = [];
  /** @type {string[]} */
  const shellPaths = [];

  i = skipWsAndComments(s, i);
  if (i >= s.length) {
    return { ok: false, readOnly: false, hasFileCommands: true, fileTargets: [], shellPaths: [] };
  }

  while (i < s.length) {
    const cmd = parseOneCommand(s, i);
    if (!cmd.ok) {
      return { ok: false, readOnly: false, hasFileCommands: true, fileTargets, shellPaths };
    }
    if (!cmd.readOnly) readOnly = false;
    fileTargets.push(...(cmd.fileTargets || []));
    shellPaths.push(...(cmd.shellPaths || []));
    i = cmd.end;
    i = skipWsAndComments(s, i);
    if (i < s.length && s[i] === ';') {
      i += 1;
      i = skipWsAndComments(s, i);
      continue;
    }
    if (i < s.length && s[i] === '\n') {
      i += 1;
      i = skipWsAndComments(s, i);
      continue;
    }
    if (i < s.length) {
      return { ok: false, readOnly: false, hasFileCommands: true, fileTargets, shellPaths };
    }
    break;
  }

  return {
    ok: true,
    readOnly,
    hasFileCommands: !readOnly,
    fileTargets,
    shellPaths,
  };
}

function sedScriptMayExempt(script) {
  const p = parseSedScript(script);
  return p.ok === true && p.readOnly === true;
}

function sedExpressionPaths(expr) {
  const p = parseSedScript(expr);
  if (!p.ok) return [];
  return [...p.fileTargets, ...p.shellPaths.filter((t) => /[\\/]/.test(t) || t === '..' || t.startsWith('../'))];
}

module.exports = {
  parseSedScript,
  sedScriptMayExempt,
  sedExpressionPaths,
};