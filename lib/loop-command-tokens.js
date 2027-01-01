'use strict';

/**
 * Tokenize loop eval commands and classify which argv tokens are filesystem
 * operands (position-based: grep/sed/awk patterns and programs are exempt).
 */

const fs = require('fs');
const path = require('path');
const { isInside } = require('./loop-escaping-legacy');
const { isHarmlessRedirectTarget } = require('./loop-dev-redirect');
const { sedScriptMayExempt, sedExpressionPaths: sedPathsFromScript } = require('./loop-sed-script');

/** @typedef {{ value: string, quoted: "'" | '"' | null, fromArray?: boolean }} ShellToken */

const GREP_LIKE = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ripgrep']);
const AWK_LIKE = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const SED_LIKE = new Set(['sed', 'gsed']);
const SHELL_WRAPPERS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);

const FILE_OPTIONS = new Set(['-f', '--file', '--ignore-file', '--pre']);

/** Options that consume the next argv token (per command family). */
const OPT_TAKES_ARG = new Map([
  [
    'grep',
    new Set([
      '-e',
      '--regexp',
      '-f',
      '--file',
      '-m',
      '--max-count',
      '--label',
      '-C',
      '--context',
      '-A',
      '--after-context',
      '-B',
      '--before-context',
      '--include',
      '--exclude',
      '--exclude-dir',
      '--include-dir',
      '--color',
    ]),
  ],
  ['egrep', new Set(['-e', '--regexp', '-f', '--file'])],
  ['fgrep', new Set(['-e', '--regexp', '-f', '--file'])],
  [
    'rg',
    new Set([
      '-e',
      '--regexp',
      '-f',
      '--file',
      '-g',
      '--glob',
      '-t',
      '--type',
      '-m',
      '--max-count',
      '--ignore-file',
      '--pre',
      '-P',
      '--replace',
    ]),
  ],
  [
    'ripgrep',
    new Set([
      '-e',
      '--regexp',
      '-f',
      '--file',
      '-g',
      '--glob',
      '-t',
      '--type',
      '-m',
      '--max-count',
      '--ignore-file',
      '--pre',
      '-P',
      '--replace',
    ]),
  ],
  ['awk', new Set(['-f', '--file', '-F', '--field-separator', '-v', '--assign', '-W', '--source'])],
  ['gawk', new Set(['-f', '--file', '-F', '--field-separator', '-v', '--assign', '--source'])],
  ['mawk', new Set(['-f', '-F', '-v'])],
  ['nawk', new Set(['-f', '-F', '-v'])],
  ['sed', new Set(['-e', '--expression', '-f', '--file'])],
  ['gsed', new Set(['-e', '--expression', '-f', '--file'])],
]);

const REDIRECT_RE = /^(?:\d>>?|\d<<|>>?|<<|<|>&)$/;

function isShellRedirectToken(tok) {
  if (!tok || tok.quoted || tok.fromArray) return false;
  return REDIRECT_RE.test(tok.value);
}
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const AWK_INLINE_PROGRAM_OPTS = new Set(['--source', '-e']);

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

function sedExpressionPaths(expr) {
  return sedPathsFromScript(expr);
}

function noteSedProgram(exempt, note, script) {
  if (sedScriptMayExempt(script)) note(script);
}

function legacyWhitespaceOperands(command) {
  const tokens = Array.isArray(command)
    ? command.map(String)
    : typeof command === 'string'
      ? command.split(/\s+/).filter(Boolean)
      : [];
  return tokens
    .map(stripQuotes)
    .filter((t) => t && !t.startsWith('-'));
}

function flatSegmentTokens(command) {
  /** @type {{ seg: number, idx: number, value: string }[]} */
  const out = [];
  const segs = commandSegments(command);
  for (let si = 0; si < segs.length; si += 1) {
    const seg = segs[si];
    for (let ti = 1; ti < seg.length; ti += 1) {
      out.push({
        seg: si,
        idx: ti,
        value: seg[ti].value,
        quoted: seg[ti].quoted,
        fromArray: seg[ti].fromArray,
      });
    }
  }
  return out;
}

function isRedirectHarmlessExemptInstance(command, token) {
  const want = stripQuotes(token);
  const legacyOps = legacyWhitespaceOperands(command);
  const flat = flatSegmentTokens(command);
  const segs = commandSegments(command);
  let occ = 0;
  for (let li = 0; li < legacyOps.length; li += 1) {
    if (legacyOps[li] !== want) continue;
    let seen = 0;
    for (const ft of flat) {
      if (stripQuotes(ft.value) !== want) continue;
      if (seen === occ) {
        const prev = segs[ft.seg][ft.idx - 1];
        if (prev && isShellRedirectToken(prev)) {
          return isHarmlessRedirectTarget(path.normalize(want));
        }
        return false;
      }
      seen += 1;
    }
    occ += 1;
  }
  return false;
}

function awkExpressionPaths(expr) {
  /** @type {string[]} */
  const out = [];
  const s = String(expr);
  for (const m of s.matchAll(/getline[^\n<]*<\s*([^\s;]+)/gi)) out.push(m[1]);
  for (const m of s.matchAll(/\bprint\b[^\n;]*>\s*([^\s;]+)/gi)) out.push(m[1]);
  return out;
}

function isAwkVarAssignment(v) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(v);
}

/** Extract sub-commands from $(…) and backticks for recursive path scanning. */
function embeddedShellStrings(s) {
  /** @type {string[]} */
  const subs = [];
  const str = String(s);
  let i = 0;
  while (i < str.length) {
    if (str[i] === '$' && str[i + 1] === '(') {
      let depth = 1;
      i += 2;
      let buf = '';
      while (i < str.length && depth) {
        if (str[i] === '(') depth += 1;
        else if (str[i] === ')') depth -= 1;
        if (depth) buf += str[i];
        i += 1;
      }
      if (buf) subs.push(buf);
      continue;
    }
    if (str[i] === '`') {
      i += 1;
      let buf = '';
      while (i < str.length && str[i] !== '`') {
        buf += str[i];
        i += 1;
      }
      if (i < str.length) i += 1;
      if (buf) subs.push(buf);
      continue;
    }
    i += 1;
  }
  return subs;
}

function expandPathStrings(rawValues) {
  /** @type {string[]} */
  const out = [];
  for (const raw of rawValues) {
    out.push(raw);
    for (const sub of embeddedShellStrings(raw)) {
      out.push(...smartFileOperandValues(sub));
    }
  }
  return out;
}

function parseLongOptEq(tv) {
  const eq = tv.indexOf('=');
  if (!tv.startsWith('--') || eq < 0) return null;
  return { opt: tv.slice(0, eq), value: tv.slice(eq + 1) };
}

function shellClusterHasC(tv) {
  if (tv === '-c' || tv === '--command') return true;
  if (tv.startsWith('-') && !tv.startsWith('--') && tv.length > 2 && tv.slice(1).includes('c')) return true;
  return false;
}

function parseAttachedShortOpt(tv) {
  if (!tv.startsWith('-') || tv.startsWith('--') || tv.length < 3) return null;
  const m = tv.match(/^-([A-Za-z]+)(.*)$/);
  if (!m) return null;
  return { letters: m[1], rest: m[2] };
}

function collectShellWrapperPaths(seg) {
  /** @type {string[]} */
  const out = [];
  let i = 1;
  while (i < seg.length) {
    const tv = seg[i].value;
    if (shellClusterHasC(tv)) {
      i += 1;
      if (seg[i] && seg[i].value === '--') i += 1;
      const script = seg[i];
      if (script) out.push(...expandPathStrings(smartFileOperandValues(script.value)));
      i += script ? 1 : 0;
      continue;
    }
    if (REDIRECT_RE.test(tv)) {
      const next = seg[i + 1];
      if (next) {
        const resolved = path.normalize(stripQuotes(next.value));
        if (!isHarmlessRedirectTarget(resolved)) out.push(next.value);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (!tv.startsWith('-') && looksLikePathToken(tv)) {
      out.push(tv);
    }
    i += 1;
  }
  return out;
}

/**
 * @param {ShellToken[]} tokens
 * @returns {Set<number>}
 */
function pathOperandIndices(tokens) {
  /** @type {Set<number>} */
  const paths = new Set();
  if (!tokens.length) return paths;

  const base = cmdBase(tokens[0].value);
  if (SHELL_WRAPPERS.has(base)) return paths;

  const takes = optSet(base);
  let i = 1;
  let hasRegexpOpt = false;
  let hasPatternFileF = false;
  let hasScriptFromE = false;
  let hasScriptFromF = false;
  let hasAwkProgramFile = false;
  let hasAwkInlineProgram = false;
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
        const resolved = path.normalize(stripQuotes(next.value));
        if (!isHarmlessRedirectTarget(resolved)) paths.add(i + 1);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    const longEq = parseLongOptEq(tv);
    if (longEq) {
      if (longEq.opt === '--color') {
        i += 1;
        continue;
      }
      if (FILE_OPTIONS.has(longEq.opt) || longEq.opt === '--ignore-file') {
        if (GREP_LIKE.has(base) && longEq.opt === '--file') hasPatternFileF = true;
      }
      if (longEq.opt === '--regexp') hasRegexpOpt = true;
      if (longEq.opt === '--expression' && SED_LIKE.has(base)) hasScriptFromE = true;
      if (longEq.opt === '--file' && SED_LIKE.has(base)) hasScriptFromF = true;
      if (longEq.opt === '--file' && AWK_LIKE.has(base)) hasAwkProgramFile = true;
      if (longEq.opt === '--source' && AWK_LIKE.has(base)) hasAwkInlineProgram = true;
      i += 1;
      continue;
    }

    const attached = parseAttachedShortOpt(tv);
    if (attached && SED_LIKE.has(base) && attached.letters.includes('e') && attached.rest) {
      hasScriptFromE = true;
      i += 1;
      continue;
    }
    if (attached && SED_LIKE.has(base) && attached.letters.includes('f') && attached.rest) {
      hasScriptFromF = true;
      if (looksLikePathToken(attached.rest) || path.isAbsolute(attached.rest)) {
        /* -f/path handled in collectPathOperandValues via attached scan */
      }
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-' && !tv.startsWith('--') && tv.length > 2) {
      const flags = tv.slice(1);
      let fi = 0;
      while (fi < flags.length) {
        const c = flags[fi];
        if (GREP_LIKE.has(base) && c === 'e') hasRegexpOpt = true;
        if (SED_LIKE.has(base) && c === 'e') hasScriptFromE = true;
        if ((GREP_LIKE.has(base) || SED_LIKE.has(base) || AWK_LIKE.has(base)) && c === 'f') {
          if (fi === flags.length - 1 && tokens[i + 1]) {
            paths.add(i + 1);
            if (GREP_LIKE.has(base)) hasPatternFileF = true;
            if (SED_LIKE.has(base)) hasScriptFromF = true;
            if (AWK_LIKE.has(base)) hasAwkProgramFile = true;
          }
        }
        fi += 1;
      }
      i += 1;
      continue;
    }

    if (tv.startsWith('-') && tv !== '-') {
      if (takes.has(tv)) {
        if (tv === '-e' || tv === '--regexp') hasRegexpOpt = true;
        if ((tv === '-e' || tv === '--expression') && SED_LIKE.has(base)) hasScriptFromE = true;
        const arg = tokens[i + 1];
        if (arg) {
          if (FILE_OPTIONS.has(tv) || tv === '--ignore-file' || tv === '--pre') {
            paths.add(i + 1);
            if (tv === '-f' || tv === '--file') {
              if (GREP_LIKE.has(base)) hasPatternFileF = true;
              if (SED_LIKE.has(base)) hasScriptFromF = true;
              if (AWK_LIKE.has(base)) hasAwkProgramFile = true;
            }
          }
          if (AWK_LIKE.has(base) && tv === '-W') paths.add(i + 1);
          if (AWK_LIKE.has(base) && AWK_INLINE_PROGRAM_OPTS.has(tv)) hasAwkInlineProgram = true;
          i += 2;
          continue;
        }
      }
      if (tv === '--color') {
        const arg = tokens[i + 1];
        if (arg) {
          i += 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (tv.startsWith('-')) {
      i += 1;
      continue;
    }
    positionals.push(i);
    i += 1;
  }

  if (GREP_LIKE.has(base)) {
    if (hasRegexpOpt || hasPatternFileF) {
      for (const p of positionals) paths.add(p);
    } else if (positionals.length >= 2) {
      for (let p = 1; p < positionals.length; p += 1) paths.add(positionals[p]);
    } else if (positionals.length === 1) {
      const v = tokens[positionals[0]].value;
      if (looksLikePathToken(v) || path.isAbsolute(v)) paths.add(positionals[0]);
    }
    return paths;
  }

  if (AWK_LIKE.has(base)) {
    const progFromPos = !hasAwkProgramFile && !hasAwkInlineProgram;
    for (let pi = 0; pi < positionals.length; pi += 1) {
      const idx = positionals[pi];
      const v = tokens[idx].value;
      if (progFromPos && pi === 0) continue;
      if (isAwkVarAssignment(v)) continue;
      paths.add(idx);
    }
    return paths;
  }

  if (SED_LIKE.has(base)) {
    const scriptFromPos = !hasScriptFromE && !hasScriptFromF;
    for (let pi = 0; pi < positionals.length; pi += 1) {
      if (scriptFromPos && pi === 0) continue;
      paths.add(positionals[pi]);
    }
    return paths;
  }

  if (base === 'node' || base === 'nodejs' || base === 'python' || base === 'python3') {
    let skipScriptPath = false;
    for (let j = 1; j < tokens.length; j += 1) {
      const v = tokens[j].value;
      if (v === '-e' || v === '--eval') {
        skipScriptPath = true;
        break;
      }
    }
    for (const p of positionals) {
      if (skipScriptPath && p === positionals[0]) continue;
      const v = tokens[p].value;
      if (base.startsWith('node') && p === positionals[0] && (v === '-e' || v.endsWith('.js') || looksLikePathToken(v))) {
        if (v === '-e') continue;
      }
      if (looksLikePathToken(v) || path.isAbsolute(v)) paths.add(p);
    }
    return paths;
  }

  for (const p of positionals) paths.add(p);
  return paths;
}

function collectEmbeddedPathsFromPrograms(tokens) {
  /** @type {string[]} */
  const out = [];
  const base = tokens.length ? cmdBase(tokens[0].value) : '';
  if (!SED_LIKE.has(base) && !AWK_LIKE.has(base)) return out;

  const takes = optSet(base);
  let hasScriptFromE = false;
  let hasScriptFromF = false;
  let hasAwkProgramFile = false;
  let hasAwkInlineProgram = false;
  /** @type {number[]} */
  const positionals = [];
  let i = 1;

  while (i < tokens.length) {
    const tv = tokens[i].value;
    if (tv === '&&' || tv === '||' || tv === ';' || tv === '|') {
      i += 1;
      continue;
    }
    if (REDIRECT_RE.test(tv)) {
      i += tokens[i + 1] ? 2 : 1;
      continue;
    }
    const longEq = parseLongOptEq(tv);
    if (longEq) {
      if (longEq.opt === '--expression' && SED_LIKE.has(base)) {
        hasScriptFromE = true;
        out.push(...sedExpressionPaths(longEq.value).filter(looksLikePathToken));
      }
      if (longEq.opt === '--source' && AWK_LIKE.has(base)) {
        hasAwkInlineProgram = true;
        out.push(...awkExpressionPaths(longEq.value).filter(looksLikePathToken));
      }
      if (longEq.opt === '--file' && SED_LIKE.has(base)) hasScriptFromF = true;
      if (longEq.opt === '--file' && AWK_LIKE.has(base)) hasAwkProgramFile = true;
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-' && tv.length > 2 && !tv.startsWith('--')) {
      const flags = tv.slice(1);
      if (SED_LIKE.has(base) && flags.includes('e')) hasScriptFromE = true;
      if (SED_LIKE.has(base) && flags.includes('f')) hasScriptFromF = true;
      if (AWK_LIKE.has(base) && flags.includes('f')) hasAwkProgramFile = true;
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-' && takes.has(tv)) {
      const arg = tokens[i + 1];
      if ((tv === '-e' || tv === '--expression') && SED_LIKE.has(base) && arg) {
        hasScriptFromE = true;
        out.push(...sedExpressionPaths(arg.value).filter(looksLikePathToken));
      }
      if (AWK_LIKE.has(base) && AWK_INLINE_PROGRAM_OPTS.has(tv) && arg) {
        hasAwkInlineProgram = true;
        out.push(...awkExpressionPaths(arg.value).filter(looksLikePathToken));
      }
      if ((tv === '-f' || tv === '--file') && SED_LIKE.has(base)) hasScriptFromF = true;
      if ((tv === '-f' || tv === '--file') && AWK_LIKE.has(base)) hasAwkProgramFile = true;
      i += arg ? 2 : 1;
      continue;
    }
    positionals.push(i);
    i += 1;
  }

  const sedScriptFromPos = SED_LIKE.has(base) && !hasScriptFromE && !hasScriptFromF;
  const awkProgFromPos = AWK_LIKE.has(base) && !hasAwkProgramFile && !hasAwkInlineProgram;

  if (sedScriptFromPos && positionals.length) {
    const v = tokens[positionals[0]].value;
    out.push(...sedExpressionPaths(v).filter(looksLikePathToken));
  }
  if (awkProgFromPos && positionals.length) {
    const v = tokens[positionals[0]].value;
    out.push(...awkExpressionPaths(v).filter(looksLikePathToken));
  }

  return out;
}

function collectPathOperandValues(tokens) {
  const idx = pathOperandIndices(tokens);
  /** @type {string[]} */
  const out = [];
  const base = tokens.length ? cmdBase(tokens[0].value) : '';
  for (let i = 1; i < tokens.length; i += 1) {
    const tv = tokens[i].value;
    const attached = parseAttachedShortOpt(tv);
    if (attached && SED_LIKE.has(base) && attached.letters.includes('e') && attached.rest) {
      out.push(...sedExpressionPaths(attached.rest).filter(looksLikePathToken));
    }
    const longEq = parseLongOptEq(tv);
    if (longEq) {
      if (FILE_OPTIONS.has(longEq.opt) || longEq.opt === '--ignore-file' || longEq.opt === '--pre') {
        out.push(longEq.value);
      }
      if (longEq.opt === '--expression' && SED_LIKE.has(base)) {
        out.push(...sedExpressionPaths(longEq.value).filter(looksLikePathToken));
      }
      if (longEq.opt === '--source' && AWK_LIKE.has(base)) {
        out.push(...awkExpressionPaths(longEq.value).filter(looksLikePathToken));
      }
    }
  }
  for (const pi of idx) {
    const t = tokens[pi];
    if (!t) continue;
    const v = t.value.trim();
    if (!v || REDIRECT_RE.test(v)) continue;
    if (URL_RE.test(v)) continue;
    out.push(v);
  }
  out.push(...collectEmbeddedPathsFromPrograms(tokens));
  return out;
}

function smartFileOperandValues(command) {
  /** @type {string[]} */
  const all = [];
  for (const seg of commandSegments(command)) {
    const base = seg.length ? cmdBase(seg[0].value) : '';
    if (SHELL_WRAPPERS.has(base)) {
      all.push(...collectShellWrapperPaths(seg));
      continue;
    }
    all.push(...collectPathOperandValues(seg));
    for (let j = 1; j < seg.length; j += 1) {
      for (const sub of embeddedShellStrings(seg[j].value)) {
        all.push(...smartFileOperandValues(sub));
      }
    }
  }
  return expandPathStrings(all);
}

function pathOperands(command) {
  return smartFileOperandValues(command);
}

function stripQuotes(s) {
  return String(s).replace(/^['"]|['"]$/g, '');
}

/** Tokens occupying pattern/program positions (and harmless redirect targets only). */
function exemptPatternTokensForSegment(tokens) {
  /** @type {Set<string>} */
  const exempt = new Set();
  const note = (val) => {
    if (!val) return;
    exempt.add(val);
    const s = stripQuotes(val);
    if (s !== val) exempt.add(s);
  };

  if (!tokens.length) return exempt;
  const base = cmdBase(tokens[0].value);
  if (SHELL_WRAPPERS.has(base)) return exempt;

  const takes = optSet(base);
  let hasRegexpOpt = false;
  let hasPatternFileF = false;
  let hasScriptFromE = false;
  let hasScriptFromF = false;
  let hasAwkProgramFile = false;
  let hasAwkInlineProgram = false;
  /** @type {number[]} */
  const positionals = [];
  let i = 1;

  while (i < tokens.length) {
    const tv = tokens[i].value;
    if (REDIRECT_RE.test(tv)) {
      i += tokens[i + 1] ? 2 : 1;
      continue;
    }
    const attached = parseAttachedShortOpt(tv);
    if (attached && attached.rest) {
      if (GREP_LIKE.has(base) && attached.letters.includes('e')) {
        hasRegexpOpt = true;
        note(attached.rest);
        i += 1;
        continue;
      }
      if (SED_LIKE.has(base) && attached.letters.includes('e')) {
        hasScriptFromE = true;
        noteSedProgram(exempt, note, attached.rest);
        i += 1;
        continue;
      }
    }
    const longEq = parseLongOptEq(tv);
    if (longEq) {
      if (longEq.opt === '--regexp' && GREP_LIKE.has(base)) note(longEq.value);
      if (longEq.opt === '--expression' && SED_LIKE.has(base)) {
        hasScriptFromE = true;
        noteSedProgram(exempt, note, longEq.value);
      }
      if (longEq.opt === '--source' && AWK_LIKE.has(base)) {
        hasAwkInlineProgram = true;
        note(longEq.value);
      }
      if (longEq.opt === '--file' && GREP_LIKE.has(base)) hasPatternFileF = true;
      if (longEq.opt === '--file' && SED_LIKE.has(base)) hasScriptFromF = true;
      if (longEq.opt === '--file' && AWK_LIKE.has(base)) hasAwkProgramFile = true;
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-' && !tv.startsWith('--') && tv.length > 2) {
      const flags = tv.slice(1);
      for (const c of flags) {
        if (GREP_LIKE.has(base) && c === 'e') hasRegexpOpt = true;
        if (SED_LIKE.has(base) && c === 'e') hasScriptFromE = true;
      }
      i += 1;
      continue;
    }
    if (tv.startsWith('-') && tv !== '-' && takes.has(tv)) {
      if (tv === '-e' || tv === '--regexp') {
        hasRegexpOpt = true;
        const arg = tokens[i + 1];
        if (arg) note(arg.value);
      }
      if ((tv === '-e' || tv === '--expression') && SED_LIKE.has(base)) {
        hasScriptFromE = true;
        const arg = tokens[i + 1];
        if (arg) noteSedProgram(exempt, note, arg.value);
      }
      if (AWK_LIKE.has(base) && AWK_INLINE_PROGRAM_OPTS.has(tv)) {
        hasAwkInlineProgram = true;
        const arg = tokens[i + 1];
        if (arg) note(arg.value);
      }
      if (tv === '-f' || tv === '--file') {
        if (GREP_LIKE.has(base)) hasPatternFileF = true;
        if (SED_LIKE.has(base)) hasScriptFromF = true;
        if (AWK_LIKE.has(base)) hasAwkProgramFile = true;
      }
      i += tokens[i + 1] ? 2 : 1;
      continue;
    }
    if (tv.startsWith('-')) {
      i += 1;
      continue;
    }
    positionals.push(i);
    i += 1;
  }

  if (GREP_LIKE.has(base) && !hasRegexpOpt && !hasPatternFileF && positionals.length >= 2) {
    note(tokens[positionals[0]].value);
  }
  if (GREP_LIKE.has(base) && !hasRegexpOpt && !hasPatternFileF && positionals.length === 1) {
    const v = tokens[positionals[0]].value;
    if (!looksLikePathToken(v) && !path.isAbsolute(v)) note(v);
  }

  if (SED_LIKE.has(base) && !hasScriptFromE && !hasScriptFromF && positionals.length) {
    noteSedProgram(exempt, note, tokens[positionals[0]].value);
  }

  if (AWK_LIKE.has(base) && !hasAwkProgramFile && !hasAwkInlineProgram && positionals.length) {
    note(tokens[positionals[0]].value);
  }

  return exempt;
}

function exemptPatternTokens(command) {
  /** @type {Set<string>} */
  const exempt = new Set();
  for (const seg of commandSegments(command)) {
    for (const v of exemptPatternTokensForSegment(seg)) exempt.add(v);
  }
  return [...exempt];
}

/** Legacy whitespace may split a program token; drop fragments inside exempt program/pattern text. */
function legacyTokenExemptByProgram(exemptValues, token) {
  const t = stripQuotes(token);
  for (const prog of exemptValues) {
    const p = stripQuotes(prog);
    if (!p.includes(t)) continue;
    for (const f of sedExpressionPaths(p)) {
      if (stripQuotes(f) === t || f === t) return false;
    }
    for (const f of awkExpressionPaths(p)) {
      if (stripQuotes(f) === t || f === t) return false;
    }
    return true;
  }
  return false;
}

function isLegacyTokenExempt(command, token, exemptList = exemptPatternTokens(command)) {
  const t = stripQuotes(token);
  if (exemptList.includes(token) || exemptList.includes(t)) return true;
  if (isRedirectHarmlessExemptInstance(command, token)) return true;
  return legacyTokenExemptByProgram(exemptList, token);
}

function newOutsidePathEntries(command, root) {
  if (!root) return [];
  const legacyCand = new Set(require('./loop-escaping-legacy').legacyMainCandidateTokens(command));
  /** @type {Map<string, string>} */
  const seen = new Map();

  for (const raw of smartFileOperandValues(command)) {
    const t = stripQuotes(raw).trim();
    if (!t) continue;
    const expanded = expandUser(t);
    let resolved = expanded;
    if (!path.isAbsolute(expanded)) {
      if (!looksLikePathToken(t)) continue;
      resolved = path.resolve(root, expanded);
    }
    if (isInside(resolved, root)) continue;
    if (path.isAbsolute(resolved)) {
      if (fs.existsSync(resolved) && legacyCand.has(t)) continue;
      if (!fs.existsSync(resolved) && !/[\\/]/.test(resolved.slice(1))) continue;
    }
    const key = `${t}\0${resolved}`;
    if (!seen.has(key)) seen.set(key, t);
  }

  return [...seen.entries()].map(([k, token]) => ({ token, resolved: k.split('\0')[1] }));
}

function looksLikePathToken(t) {
  if (!t) return false;
  if (URL_RE.test(t)) return false;
  if (t === '..' || t.startsWith('../') || t.startsWith('..\\')) return true;
  if (t.startsWith('~/') || t.startsWith('~\\')) return true;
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
  smartFileOperandValues,
  pathOperandIndices,
  looksLikePathToken,
  expandUser,
  GREP_LIKE,
  cmdBase,
  sedExpressionPaths,
  awkExpressionPaths,
  exemptPatternTokens,
  newOutsidePathEntries,
  isLegacyTokenExempt,
  legacyTokenExemptByProgram,
};