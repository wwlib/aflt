'use strict';

/**
 * Immutable checks for `aflt loop`: protected path globs, a base-commit diff
 * guard, and a read-only base tree for eval harnesses. Zero dependencies.
 *
 * Globs are relative to the loop cwd and use `/` separators:
 *   `**`  any characters, including `/` (`a/**` = everything under a/)
 *   `**` + `/` zero or more directories (`**` + `/x.js` matches x.js and a/b/x.js)
 *   `*`   any characters except `/`; `?` one character except `/`
 * A pattern with no wildcards matches that exact path or anything below it,
 * and a trailing `/` means the directory and everything below it.
 *
 * Entries are evaluated in order, gitignore-style: a `!pattern` entry
 * un-protects what earlier entries protected, and the last matching entry
 * wins (`["eval/**", "!eval/history.jsonl"]`).
 *
 * DEFAULT_EXCLUDES (files aflt itself writes in the project) are implicit
 * exclusions evaluated first. A broad user glob does not re-protect them; only
 * an exact positive entry for that path does (`"eval/history.jsonl"`).
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PROTECTED_SOURCES = new Set(['base']);

function normalizePattern(pattern) {
  let p = String(pattern).trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function globToRegExp(pattern) {
  const p = normalizePattern(pattern);
  if (!p) throw new Error('empty glob');
  if (p.endsWith('/')) return globToRegExp(`${p}**`);
  const hasWildcard = /[*?]/.test(p);
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      if (p[i + 1] === '*') {
        if (p[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(hasWildcard ? `^${re}$` : `^${re}(?:/.*)?$`);
}

/** Project files aflt writes itself; never protected unless named exactly. */
const DEFAULT_EXCLUDES = Object.freeze(['eval/history.jsonl']);

function splitNegation(entry) {
  const s = String(entry).trim();
  return s.startsWith('!') ? { negate: true, glob: s.slice(1) } : { negate: false, glob: s };
}

function compileGlobs(patterns) {
  return (patterns || []).map((pattern) => {
    const { negate, glob } = splitNegation(pattern);
    const norm = normalizePattern(glob);
    return { pattern, negate, exact: /[*?]/.test(norm) || norm.endsWith('/') ? null : norm, re: globToRegExp(glob) };
  });
}

/**
 * Last-match-wins verdict for one path. Returns the positive pattern that
 * protects it, or null when it is not protected.
 */
function protectingPattern(rel, compiled) {
  const isDefaultExcluded = DEFAULT_EXCLUDES.includes(rel);
  let hit = null;
  for (const g of compiled) {
    if (!g.re.test(rel)) continue;
    if (g.negate) hit = null;
    else if (!isDefaultExcluded || g.exact === rel) hit = g.pattern;
  }
  return hit;
}

/** Changed paths that are protected, each with the pattern that matched it. */
function matchProtectedDetailed(changedPaths, patterns) {
  const compiled = compileGlobs(patterns);
  const hits = [];
  for (const file of changedPaths || []) {
    const pattern = protectingPattern(normalizePattern(file), compiled);
    if (pattern) hits.push({ path: file, pattern });
  }
  return hits;
}

/** Returns the changed paths that are protected by the glob list. */
function matchProtected(changedPaths, patterns) {
  return matchProtectedDetailed(changedPaths, patterns).map((h) => h.path);
}

/** `a.js (matched src/**), b.js (matched b.js)` for violation messages. */
function formatViolations(hits) {
  return (hits || [])
    .map((h) => (typeof h === 'string' ? h : `${h.path} (matched ${h.pattern})`))
    .join(', ');
}

/**
 * Validate a `protected` definition value: { paths: string[], source?: "base" }.
 * Entries may start with `!` (exclusion); at least one must protect something.
 * Returns { ok: true, value: null } when absent.
 */
function normalizeProtected(raw, label) {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${label}: protected must be an object like { "paths": ["scripts/eval/**"] }` };
  }
  if (!Array.isArray(raw.paths) || raw.paths.length === 0) {
    return { ok: false, error: `${label}: protected.paths must be a non-empty array of globs` };
  }
  const entries = [];
  for (const item of raw.paths) {
    if (typeof item !== 'string' || !item.trim()) {
      return { ok: false, error: `${label}: protected.paths entries must be non-empty strings` };
    }
    const { negate, glob } = splitNegation(item);
    const p = normalizePattern(glob);
    if (!p) {
      return { ok: false, error: `${label}: protected path "${item}" needs a pattern after "!"` };
    }
    if (p.startsWith('/') || p.startsWith('!') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) {
      return {
        ok: false,
        error: `${label}: protected path "${item}" must be relative to the loop cwd (no leading / and no ..)`,
      };
    }
    entries.push(negate ? `!${p}` : p);
  }
  if (!entries.some((e) => !e.startsWith('!'))) {
    return {
      ok: false,
      error: `${label}: protected.paths needs at least one pattern to protect ("!" entries only exclude)`,
    };
  }
  // Order matters once "!" entries exist: keep the last copy of a duplicate.
  const hasNegation = entries.some((e) => e.startsWith('!'));
  const paths = hasNegation
    ? entries.filter((e, i) => entries.lastIndexOf(e) === i)
    : entries.filter((e, i) => entries.indexOf(e) === i);
  let source = 'base';
  if (raw.source != null) {
    const s = String(raw.source).trim().toLowerCase();
    if (!PROTECTED_SOURCES.has(s)) {
      return { ok: false, error: `${label}: protected.source must be "base"` };
    }
    source = s;
  }
  let fromPhase = null;
  if (raw.fromPhase != null && String(raw.fromPhase).trim() !== '') {
    fromPhase = String(raw.fromPhase).trim();
    if (!/^[A-Za-z0-9._-]+$/.test(fromPhase)) {
      return { ok: false, error: `${label}: protected.fromPhase must match [A-Za-z0-9._-]+` };
    }
  }
  let pathFromPhase = null;
  if (raw.pathFromPhase != null) {
    if (typeof raw.pathFromPhase !== 'object' || Array.isArray(raw.pathFromPhase)) {
      return { ok: false, error: `${label}: protected.pathFromPhase must be an object mapping glob -> phase id` };
    }
    pathFromPhase = {};
    for (const [glob, phaseId] of Object.entries(raw.pathFromPhase)) {
      const g = normalizePattern(glob);
      if (!g || g.startsWith('!')) {
        return { ok: false, error: `${label}: protected.pathFromPhase keys must be non-negated globs` };
      }
      const pid = phaseId != null ? String(phaseId).trim() : '';
      if (!pid || !/^[A-Za-z0-9._-]+$/.test(pid)) {
        return { ok: false, error: `${label}: protected.pathFromPhase["${glob}"] must be a phase id` };
      }
      pathFromPhase[g] = pid;
    }
  }
  return { ok: true, value: { paths, source, fromPhase, pathFromPhase } };
}

function fromPhaseForGlob(defProt, globEntry) {
  if (!defProt) return null;
  const norm = normalizePattern(String(globEntry).trim().replace(/^!/, ''));
  if (defProt.pathFromPhase && defProt.pathFromPhase[norm]) {
    return defProt.pathFromPhase[norm];
  }
  if (defProt.pathFromPhase) {
    for (const [pattern, phaseId] of Object.entries(defProt.pathFromPhase)) {
      if (pattern === norm || (pattern.endsWith('/**') && norm.startsWith(pattern.slice(0, -3)))) {
        return phaseId;
      }
    }
  }
  return defProt.fromPhase || null;
}

function phaseIndexPastFrom(definition, fromPhaseId, curIdx, opts = {}) {
  if (!fromPhaseId) return true;
  const fromIdx =
    opts.fromPhaseIndex != null && opts.fromPhaseIndex >= 0
      ? opts.fromPhaseIndex
      : indexOfPhase(definition, fromPhaseId);
  if (fromIdx >= 0 && curIdx >= 0) return curIdx > fromIdx;
  if (fromIdx >= 0) return false;
  return true;
}

function indexOfPhase(definition, phaseId) {
  if (!definition || !Array.isArray(definition.phases) || phaseId == null) return -1;
  return definition.phases.findIndex((p) => p && p.id === phaseId);
}

/**
 * Union of loop-level (respecting fromPhase) and phase-level protected globs.
 * Loop-level `fromPhase` applies paths only to phases strictly after that id
 * (including phases plan-next inserts later).
 */
function effectivePatterns(definition, phase, opts = {}) {
  const out = [];
  const defProt = definition && definition.protected;
  if (defProt && Array.isArray(defProt.paths) && defProt.paths.length) {
    const curIdx =
      opts.phaseIndex != null && opts.phaseIndex >= 0
        ? opts.phaseIndex
        : phase && phase.id != null
          ? indexOfPhase(definition, phase.id)
          : -1;
  const legacyFromIdx =
      opts.fromPhaseIndex != null && opts.fromPhaseIndex >= 0
        ? opts.fromPhaseIndex
        : defProt.fromPhase
          ? indexOfPhase(definition, defProt.fromPhase)
          : -1;
    const usePerPathFrom =
      defProt.pathFromPhase && typeof defProt.pathFromPhase === 'object' && Object.keys(defProt.pathFromPhase).length;
    if (usePerPathFrom) {
      for (const entry of defProt.paths) {
        const fromPhaseId = fromPhaseForGlob(defProt, entry);
        const fromIdx = fromPhaseId ? indexOfPhase(definition, fromPhaseId) : legacyFromIdx;
        const applyLoop = phaseIndexPastFrom(definition, fromPhaseId || defProt.fromPhase, curIdx, {
          ...opts,
          fromPhaseIndex: fromIdx,
        });
        if (!fromPhaseId && !defProt.fromPhase) {
          out.push(entry);
        } else if (applyLoop) {
          out.push(entry);
        }
      }
    } else if (defProt.fromPhase) {
      let applyLoop = phaseIndexPastFrom(definition, defProt.fromPhase, curIdx, {
        ...opts,
        fromPhaseIndex: legacyFromIdx,
      });
      if (applyLoop) out.push(...defProt.paths);
    } else {
      out.push(...defProt.paths);
    }
  }
  const phaseProt = phase && phase.protected;
  if (phaseProt && Array.isArray(phaseProt.paths)) out.push(...phaseProt.paths);
  const hasNegation = out.some((p) => String(p).trim().startsWith('!'));
  return hasNegation
    ? out.filter((p, i) => out.lastIndexOf(p) === i)
    : out.filter((p, i) => out.indexOf(p) === i);
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: r.status === 0, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}

function headSha(cwd) {
  const r = git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.stdout.trim() || null : null;
}

/** Human-readable reason when headSha/baseSha cannot be read (null = HEAD ok). */
function baseShaFailureReason(cwd) {
  if (!cwd) return 'no cwd';
  const gitDir = git(cwd, ['rev-parse', '--git-dir']);
  if (!gitDir.ok) return 'not a git repository';
  const head = git(cwd, ['rev-parse', '--verify', 'HEAD']);
  if (!head.ok) {
    const err = (head.stderr || '').trim();
    if (/unknown revision|no commits|does not have any commits/i.test(err)) {
      return (
        'repository has no commits (configure git user.name/user.email or GIT_AUTHOR_NAME/GIT_AUTHOR_EMAIL ' +
        'before committing)'
      );
    }
    return err || 'HEAD unavailable';
  }
  return null;
}

function splitNul(text) {
  return text.split('\0').filter(Boolean);
}

/**
 * Paths (relative to cwd) changed since baseSha: committed, staged, unstaged
 * and untracked-but-not-ignored. Renames are reported as delete + add.
 * Returns null when git cannot answer (callers must fail closed).
 */
function changedPathsSince(cwd, baseSha) {
  if (!baseSha) return null;
  const sets = [
    ['diff', '--name-only', '-z', '--no-renames', '--relative', baseSha],
    ['diff', '--name-only', '-z', '--no-renames', '--relative', '--cached', baseSha],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ];
  const seen = new Set();
  for (const args of sets) {
    const r = git(cwd, args);
    if (!r.ok) return null;
    for (const f of splitNul(r.stdout)) seen.add(f);
  }
  return [...seen].sort();
}

/**
 * Fields on project `.agentfleet/loop.json` that aflt may rewrite at runtime
 * (`aflt loop budget`, `aflt loop model`, dashboard Raise limit). Changes that
 * only touch these keys must not trip a protected-path lock on `.agentfleet/**`.
 * `engine` moves with `model` (`aflt loop model --engine`).
 */
const AFLT_MANAGED_LOOP_JSON_FIELDS = Object.freeze(['budget', 'model', 'engine']);
/** Per-phase fields `aflt loop model --phase` may rewrite. */
const AFLT_MANAGED_PHASE_FIELDS = Object.freeze(['model', 'engine']);

function deepEqualJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function stripAfltManagedLoopFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const out = { ...raw };
  for (const key of AFLT_MANAGED_LOOP_JSON_FIELDS) delete out[key];
  if (Array.isArray(out.phases)) {
    out.phases = out.phases.map((p) => {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return p;
      const copy = { ...p };
      for (const key of AFLT_MANAGED_PHASE_FIELDS) delete copy[key];
      return copy;
    });
  }
  return out;
}

function readWorkingTreeFile(cwd, relPath) {
  try {
    return fs.readFileSync(path.join(cwd, relPath), 'utf8');
  } catch (_) {
    return null;
  }
}

function readBaseTreeFile(cwd, baseSha, relPath) {
  if (!baseSha) return null;
  const r = git(cwd, ['show', `${baseSha}:${relPath}`]);
  if (!r.ok) return null;
  return r.stdout;
}

/**
 * True when `relPath` is `.agentfleet/loop.json` and the only differences vs
 * the base revision are aflt-managed runtime fields (budget, model, engine).
 * Missing/unreadable/invalid JSON on either side → not ignorable (fail closed).
 */
function isAfltManagedLoopJsonOnlyChange(cwd, baseSha, relPath) {
  const norm = normalizePattern(relPath);
  if (norm !== '.agentfleet/loop.json') return false;
  const curRaw = readWorkingTreeFile(cwd, norm);
  if (curRaw == null) return false;
  const baseRaw = readBaseTreeFile(cwd, baseSha, norm);
  if (baseRaw == null) return false;
  let cur;
  let base;
  try {
    cur = JSON.parse(curRaw);
    base = JSON.parse(baseRaw);
  } catch (_) {
    return false;
  }
  if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return false;
  if (!base || typeof base !== 'object' || Array.isArray(base)) return false;
  return deepEqualJson(stripAfltManagedLoopFields(cur), stripAfltManagedLoopFields(base));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Content hash of a loop config file as approved by `aflt loop reload`.
 * aflt-managed fields (budget, model, engine) and key order are ignored, so a
 * later `aflt loop budget` / `aflt loop model` keeps the approval. Text that is
 * not a JSON object is hashed as is.
 */
function hashLoopConfig(text) {
  const raw = String(text == null ? '' : text);
  let body;
  try {
    const parsed = JSON.parse(raw);
    body =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? `json:${canonicalJson(stripAfltManagedLoopFields(parsed))}`
        : `raw:${raw}`;
  } catch (_) {
    body = `raw:${raw}`;
  }
  return `sha256:${crypto.createHash('sha256').update(body).digest('hex')}`;
}

/**
 * True when `relPath` is the config file an operator approved with
 * `aflt loop reload` and its working-tree content still has the approved hash.
 */
function isApprovedConfigFile(cwd, relPath, approvedConfig) {
  if (!approvedConfig) return false;
  return require('./loop-prompt').isApprovedPromptPath(cwd, relPath, approvedConfig);
}

/**
 * Protected paths changed since baseSha, each as { path, pattern } with the
 * pattern that protects it (null = git failed). opts.approvedConfig
 * ({ path, hash }) exempts that one file while its content matches the hash.
 */
function findViolationsDetailed(cwd, baseSha, patterns, opts = {}) {
  if (!patterns || patterns.length === 0) return [];
  const changed = changedPathsSince(cwd, baseSha);
  if (changed == null) return null;
  const approved = opts && opts.approvedConfig;
  return matchProtectedDetailed(changed, patterns).filter(
    (h) =>
      !isAfltManagedLoopJsonOnlyChange(cwd, baseSha, h.path) &&
      !isApprovedConfigFile(cwd, h.path, approved)
  );
}

/** Changed paths since baseSha that match the protected globs (null = git failed). */
function findViolations(cwd, baseSha, patterns, opts = {}) {
  const hits = findViolationsDetailed(cwd, baseSha, patterns, opts);
  return hits == null ? null : hits.map((h) => h.path);
}

/** Caps for protected-diff text built during a violation (see summarizeProtectedDiff). */
const PROTECTED_DIFF_SUMMARY_LIMITS = {
  maxFiles: 12,
  maxTotalBytes: 24 * 1024,
  maxLineChars: 400,
  maxExcerptLines: 48,
};

/** Smaller caps for JSON persisted on loop state (avoids atomicWriteJson throws). */
const PROTECTED_DIFF_STATE_LIMITS = {
  maxFiles: 8,
  maxTotalBytes: 6 * 1024,
  maxExcerptBytesPerFile: 900,
};

function truncateLine(line, maxChars) {
  const n = maxChars == null ? PROTECTED_DIFF_SUMMARY_LIMITS.maxLineChars : maxChars;
  if (!line || line.length <= n) return line;
  return line.slice(0, Math.max(0, n - 1)) + '…';
}

function truncateUtf8(str, maxBytes) {
  if (!str || maxBytes <= 0) return '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.slice(0, end).toString('utf8') + '…';
}

function isBinaryBuffer(buf) {
  if (!buf || !buf.length) return false;
  const sample = buf.slice(0, Math.min(buf.length, 8192));
  if (sample.includes(0)) return true;
  let control = 0;
  for (const b of sample) {
    if (b < 32 && b !== 9 && b !== 10 && b !== 13) control += 1;
  }
  return control / sample.length > 0.3;
}

/** Git path tail: `:(literal)` so `[]`, `*`, etc. in filenames cannot match other paths. */
function literalGitPathArgs(relPath) {
  const p = String(relPath || '').replace(/\\/g, '/');
  return ['--', `:(literal)${p}`];
}

function readUntrackedFileInfo(cwd, relPath) {
  const abs = path.join(cwd, relPath);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return { readable: false, excerptNote: '(unreadable untracked file)' };
  }
  if (st.isSymbolicLink()) {
    return { readable: false, symlink: true, excerptNote: `(symbolic link; contents not read)` };
  }
  if (!st.isFile()) {
    return { readable: false, excerptNote: '(not a regular file)' };
  }
  try {
    const buf = fs.readFileSync(abs);
    if (isBinaryBuffer(buf)) {
      return { readable: false, binary: true, excerptNote: `(binary, ${buf.length} bytes)` };
    }
    return { readable: true, text: buf.toString('utf8') };
  } catch {
    return { readable: false, excerptNote: '(unreadable untracked file)' };
  }
}

function untrackedLineCount(cwd, relPath) {
  const info = readUntrackedFileInfo(cwd, relPath);
  if (!info.readable || !info.text) return 0;
  return info.text.split(/\r?\n/).length;
}

function parseNumstatLine(line) {
  const parts = String(line).trim().split(/\s+/);
  if (parts.length < 3) return null;
  const add = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0;
  const del = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0;
  return { insertions: add, deletions: del };
}

function numstatForPath(cwd, baseSha, relPath) {
  let insertions = 0;
  let deletions = 0;
  const specs = [
    ['diff', '--numstat', baseSha, ...literalGitPathArgs(relPath)],
    ['diff', '--numstat', '--cached', baseSha, ...literalGitPathArgs(relPath)],
  ];
  for (const args of specs) {
    const r = git(cwd, args);
    if (!r.ok) continue;
    for (const line of r.stdout.split(/\r?\n/)) {
      const ns = parseNumstatLine(line);
      if (ns) {
        insertions += ns.insertions;
        deletions += ns.deletions;
      }
    }
  }
  try {
    const atBase = git(cwd, ['cat-file', '-e', `${baseSha}:${relPath}`]);
    if (!atBase.ok) {
      insertions += untrackedLineCount(cwd, relPath);
    }
  } catch (_) {
    /* ignore */
  }
  return { insertions, deletions };
}

function diffExcerptForPath(cwd, baseSha, relPath, maxLines, maxLineChars) {
  const cap = Math.max(1, Math.min(maxLines || 12, PROTECTED_DIFF_SUMMARY_LIMITS.maxExcerptLines));
  const lineCap = maxLineChars != null ? maxLineChars : PROTECTED_DIFF_SUMMARY_LIMITS.maxLineChars;
  const chunks = [];
  for (const args of [
    ['diff', '-U0', '--no-color', baseSha, ...literalGitPathArgs(relPath)],
    ['diff', '-U0', '--no-color', '--cached', baseSha, ...literalGitPathArgs(relPath)],
  ]) {
    const r = git(cwd, args);
    if (!r.ok || !r.stdout.trim()) continue;
    chunks.push(r.stdout.trim());
  }
  let text = chunks.join('\n');
  if (!text) {
    const info = readUntrackedFileInfo(cwd, relPath);
    if (info.excerptNote && !info.readable) {
      return info.excerptNote;
    }
    if (info.readable && info.text) {
      const body = info.text.split(/\r?\n/).slice(0, cap);
      text = body.map((l) => `+${truncateLine(l, lineCap)}`).join('\n');
    } else {
      return '';
    }
  }
  const lines = text.split(/\r?\n/).map((l) => truncateLine(l, lineCap));
  const interesting = lines.filter((l) => /^[+-]/.test(l) && !/^[+-]{3}/.test(l));
  const pick = (interesting.length ? interesting : lines).slice(0, cap);
  if (pick.length < (interesting.length || lines.length)) {
    pick.push('…');
  }
  return pick.join('\n');
}

/**
 * Human-readable diff summary for protected-path violations since baseSha.
 * Keeps existing failure prefixes intact; append `.text` to the message.
 */
function summarizeProtectedDiff(cwd, baseSha, violationHits, opts = {}) {
  try {
    return summarizeProtectedDiffInner(cwd, baseSha, violationHits, opts);
  } catch {
    return { files: [], text: '', summaryError: true };
  }
}

function summarizeProtectedDiffInner(cwd, baseSha, violationHits, opts = {}) {
  if (!cwd || !baseSha || !violationHits || !violationHits.length) {
    return { files: [], text: '' };
  }
  const limits = { ...PROTECTED_DIFF_SUMMARY_LIMITS, ...opts };
  const maxExcerptLines =
    opts.maxExcerptLines != null ? opts.maxExcerptLines : limits.maxExcerptLines;
  const maxLineChars = opts.maxLineChars != null ? opts.maxLineChars : limits.maxLineChars;
  const maxFiles = opts.maxFiles != null ? opts.maxFiles : limits.maxFiles;
  const maxTotalBytes = opts.maxTotalBytes != null ? opts.maxTotalBytes : limits.maxTotalBytes;

  const hits = violationHits.slice(0, maxFiles);
  let truncated = hits.length < violationHits.length;
  const files = [];
  let totalBytes = 0;

  for (const hit of hits) {
    const rel = typeof hit === 'string' ? hit : hit.path;
    if (!rel) continue;
    if (totalBytes >= maxTotalBytes) {
      truncated = true;
      break;
    }
    const { insertions, deletions } = numstatForPath(cwd, baseSha, rel);
    let excerpt = diffExcerptForPath(cwd, baseSha, rel, maxExcerptLines, maxLineChars);
    excerpt = truncateUtf8(excerpt, Math.max(0, maxTotalBytes - totalBytes));

    const info = readUntrackedFileInfo(cwd, rel);
    const entry = {
      path: rel,
      pattern: typeof hit === 'object' && hit.pattern ? hit.pattern : null,
      insertions,
      deletions,
      excerpt,
    };
    if (info.binary) entry.binary = true;
    if (info.symlink) entry.symlink = true;
    files.push(entry);

    const delta = `+${insertions}/-${deletions}`;
    let block = `${rel} (${delta})`;
    if (excerpt) block += `:\n${excerpt}`;
    const blockBytes = Buffer.byteLength(block, 'utf8');
    if (totalBytes + blockBytes > maxTotalBytes) {
      truncated = true;
      break;
    }
    totalBytes += blockBytes;
  }

  const parts = files.map((f) => {
    const delta = `+${f.insertions}/-${f.deletions}`;
    let block = `${f.path} (${delta})`;
    if (f.excerpt) block += `:\n${f.excerpt}`;
    return block;
  });
  let text = parts.length ? ` Protected changes since base: ${parts.join('; ')}` : '';
  text = truncateUtf8(text, maxTotalBytes);
  const result = { files, text };
  if (truncated) result.truncated = true;
  return result;
}

/**
 * Shrink a summarizeProtectedDiff result before writing loop state JSON.
 */
function compactProtectedViolationDiffForState(summary) {
  if (!summary || typeof summary !== 'object') {
    return { files: [], text: '' };
  }
  const lim = PROTECTED_DIFF_STATE_LIMITS;
  const files = (summary.files || []).slice(0, lim.maxFiles).map((f) => {
    const o = {
      path: f.path,
      pattern: f.pattern,
      insertions: f.insertions,
      deletions: f.deletions,
    };
    if (f.binary) o.binary = true;
    if (f.symlink) o.symlink = true;
    if (f.excerpt) {
      o.excerpt = truncateUtf8(String(f.excerpt), lim.maxExcerptBytesPerFile);
    }
    return o;
  });
  const out = {
    files,
    text: summary.text ? truncateUtf8(String(summary.text), lim.maxTotalBytes) : undefined,
  };
  if (summary.summaryError) out.summaryError = true;
  if (summary.truncated) out.truncated = true;
  return out;
}

/**
 * Cap the full failure message attached to phase eval / history.
 */
function capProtectedFailureMessage(message, maxBytes) {
  const n = maxBytes == null ? 8000 : maxBytes;
  return truncateUtf8(String(message || ''), n);
}

/**
 * Check out baseSha into a detached, throwaway git worktree so eval scripts and
 * harness files can be loaded from the base commit, never the mutable tree.
 * @returns {{ path: string, cleanup: () => void }}
 */
function materializeBaseTree(cwd, baseSha, dest) {
  if (!baseSha) throw new Error('materializeBaseTree: baseSha is required');
  let tmpRoot = null;
  let target = dest ? path.resolve(dest) : null;
  if (!target) {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-base-'));
    target = path.join(tmpRoot, 'base');
  }
  const r = git(cwd, ['worktree', 'add', '--detach', target, baseSha]);
  if (!r.ok) {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
    throw new Error(`git worktree add failed: ${r.stderr.trim() || 'unknown error'}`);
  }
  let cleaned = false;
  return {
    path: target,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      git(cwd, ['worktree', 'remove', '--force', target]);
      git(cwd, ['worktree', 'prune']);
      fs.rmSync(tmpRoot || target, { recursive: true, force: true });
    },
  };
}

module.exports = {
  DEFAULT_EXCLUDES,
  globToRegExp,
  matchProtected,
  matchProtectedDetailed,
  formatViolations,
  normalizeProtected,
  fromPhaseForGlob,
  phaseIndexPastFrom,
  indexOfPhase,
  effectivePatterns,
  headSha,
  baseShaFailureReason,
  changedPathsSince,
  findViolations,
  findViolationsDetailed,
  materializeBaseTree,
  AFLT_MANAGED_LOOP_JSON_FIELDS,
  AFLT_MANAGED_PHASE_FIELDS,
  stripAfltManagedLoopFields,
  isAfltManagedLoopJsonOnlyChange,
  hashLoopConfig,
  isApprovedConfigFile,
  summarizeProtectedDiff,
  compactProtectedViolationDiffForState,
  capProtectedFailureMessage,
  PROTECTED_DIFF_SUMMARY_LIMITS,
  PROTECTED_DIFF_STATE_LIMITS,
  literalGitPathArgs,
  truncateUtf8,
  isBinaryBuffer,
};
