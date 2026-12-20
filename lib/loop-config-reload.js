'use strict';

/**
 * Helpers for `aflt loop reload`: the reload-request.json file a live runner
 * picks up at its next safe point, and a plain change summary between the
 * loop's stored definition and the reloaded one. The reload itself
 * (validation, merge, apply) lives in lib/loop.js.
 */

const fs = require('fs');
const path = require('path');

const loopPrompt = require('./loop-prompt');

const RELOAD_REQUEST_FILENAME = 'reload-request.json';

/** Fields aflt adds to a definition at run time (prompt and script snapshots). */
const RUNTIME_PHASE_FIELDS = Object.freeze([
  ...loopPrompt.RUNTIME_PHASE_PROMPT_FIELDS,
]);

const RUNTIME_DEFINITION_FIELDS = Object.freeze([
  ...loopPrompt.RUNTIME_DEFINITION_FIELDS,
]);

function requestPath(loopDirAbs) {
  return path.join(loopDirAbs, RELOAD_REQUEST_FILENAME);
}

function readRequest(loopDirAbs) {
  const file = requestPath(loopDirAbs);
  try {
    if (!fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!raw.fileDefinition || typeof raw.fileDefinition !== 'object') return null;
    return raw;
  } catch (_) {
    return null;
  }
}

/** Atomically replace any queued request. */
function writeRequest(loopDirAbs, request) {
  fs.mkdirSync(loopDirAbs, { recursive: true, mode: 0o700 });
  const file = requestPath(loopDirAbs);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

function removeRequest(loopDirAbs) {
  try {
    fs.unlinkSync(requestPath(loopDirAbs));
  } catch (_) {
    /* ignore */
  }
}

function hasRequest(loopDirAbs) {
  return fs.existsSync(requestPath(loopDirAbs));
}

function comparableDefinition(definition) {
  if (!definition || typeof definition !== 'object') return definition;
  const out = { ...definition, phases: (definition.phases || []).map(comparablePhase) };
  for (const key of RUNTIME_DEFINITION_FIELDS) delete out[key];
  return out;
}

function comparablePhase(phase) {
  if (!phase || typeof phase !== 'object') return phase;
  const out = { ...phase };
  for (const key of RUNTIME_PHASE_FIELDS) delete out[key];
  if (out.eval && typeof out.eval === 'object' && out.eval.commandSource != null) {
    const ev = { ...out.eval, command: out.eval.commandSource };
    delete ev.commandSource;
    out.eval = ev;
  }
  return out;
}

function same(a, b) {
  return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
}

function protectedPathsOf(value) {
  return value && Array.isArray(value.paths) ? value.paths.slice() : null;
}

/**
 * What a reload changes: top-level keys, per-phase keys, added phases, and the
 * protected paths before/after (loop level and per phase) so the operator sees
 * any change to protection.
 */
function sharedPromptFields(def) {
  if (!def || typeof def !== 'object') return {};
  return {
    promptPreamble: def.promptPreamble || null,
    promptPreambleFile: def.promptPreambleFile || null,
    promptFooter: def.promptFooter || null,
    promptFooterFile: def.promptFooterFile || null,
    acceptance: def.acceptance || null,
  };
}

function summarizeChanges(before, after) {
  const b = before && typeof before === 'object' ? before : {};
  const a = after && typeof after === 'object' ? after : {};
  const bComp = comparableDefinition(b);
  const aComp = comparableDefinition(a);
  const topLevel = [...new Set([...Object.keys(bComp), ...Object.keys(aComp)])]
    .filter((k) => k !== 'phases' && !same(bComp[k], aComp[k]))
    .sort();
  const beforePhases = new Map((Array.isArray(b.phases) ? b.phases : []).filter(Boolean).map((p) => [p.id, p]));
  const changedPhases = [];
  const addedPhases = [];
  const protectedPhases = [];
  for (const p of Array.isArray(a.phases) ? a.phases : []) {
    if (!p || !p.id) continue;
    const prev = beforePhases.get(p.id);
    if (!prev) {
      addedPhases.push(p.id);
      if (protectedPathsOf(p.protected)) {
        protectedPhases.push({ id: p.id, before: null, after: protectedPathsOf(p.protected) });
      }
      continue;
    }
    const x = comparablePhase(prev);
    const y = comparablePhase(p);
    const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !same(x[k], y[k])).sort();
    if (keys.length) changedPhases.push({ id: p.id, keys });
    if (!same(prev.protected, p.protected)) {
      protectedPhases.push({ id: p.id, before: protectedPathsOf(prev.protected), after: protectedPathsOf(p.protected) });
    }
  }
  const loopProtected = same(b.protected, a.protected)
    ? null
    : {
        before: protectedPathsOf(b.protected),
        after: protectedPathsOf(a.protected),
        fromPhaseBefore: (b.protected && b.protected.fromPhase) || null,
        fromPhaseAfter: (a.protected && a.protected.fromPhase) || null,
      };
  const protectedChanged = Boolean(loopProtected) || protectedPhases.length > 0;

  const promptTextChanges = [];
  const beforeComparable = comparableDefinition(b);
  const afterComparable = comparableDefinition(a);
  for (const p of Array.isArray(a.phases) ? a.phases : []) {
    if (!p || !p.id) continue;
    const prev = beforePhases.get(p.id);
    if (!prev) continue;
    let fpBefore;
    let fpAfter;
    try {
      fpBefore = loopPrompt.phasePromptFingerprint(b, prev, { preferSourceFiles: false });
      fpAfter = loopPrompt.phasePromptFingerprint(a, p, { preferSourceFiles: true });
    } catch (_) {
      continue;
    }
    if (fpBefore === fpAfter) continue;
    const entry = changedPhases.find((x) => x.id === p.id);
    const structural = entry
      ? entry.keys.some((k) => k === 'prompt' || k === 'promptFile')
      : false;
    const sharedStructural = !same(sharedPromptFields(beforeComparable), sharedPromptFields(afterComparable));
    if (!structural && !sharedStructural) {
      promptTextChanges.push({ id: p.id });
      if (entry && !entry.keys.includes('prompt text')) entry.keys.push('prompt text');
      else if (!entry) changedPhases.push({ id: p.id, keys: ['prompt text'] });
    }
  }
  changedPhases.sort((x, y) => String(x.id).localeCompare(String(y.id)));
  for (const cp of changedPhases) cp.keys.sort();

  const sharedPromptChanged = !same(sharedPromptFields(bComp), sharedPromptFields(aComp));
  const sharedFileRoles = [];
  if (bComp.promptPreambleFile !== aComp.promptPreambleFile || bComp.promptPreamble !== aComp.promptPreamble) {
    sharedFileRoles.push('promptPreamble');
  }
  if (bComp.promptFooterFile !== aComp.promptFooterFile || bComp.promptFooter !== aComp.promptFooter) {
    sharedFileRoles.push('promptFooter');
  }

  const empty =
    !topLevel.length &&
    !changedPhases.length &&
    !addedPhases.length &&
    !promptTextChanges.length &&
    !sharedPromptChanged;
  return {
    topLevel,
    changedPhases,
    addedPhases,
    promptTextChanges,
    sharedPromptChanged,
    sharedFileRoles,
    protected: { loop: loopProtected, phases: protectedPhases },
    protectedChanged,
    empty,
  };
}

function listText(paths) {
  return paths && paths.length ? paths.join(', ') : 'none';
}

/** One plain line, e.g. `protected paths changed: loop eval/** -> eval/*.mjs; phase m2 changed: prompt`. */
function describeChanges(changes) {
  if (!changes || changes.empty) return 'no changes';
  const parts = [];
  if (changes.protectedChanged) {
    const bits = [];
    const lp = changes.protected.loop;
    if (lp) {
      let s = `loop ${listText(lp.before)} -> ${listText(lp.after)}`;
      if (lp.fromPhaseBefore !== lp.fromPhaseAfter) {
        s += ` (fromPhase ${lp.fromPhaseBefore || 'none'} -> ${lp.fromPhaseAfter || 'none'})`;
      }
      bits.push(s);
    }
    for (const p of changes.protected.phases) {
      bits.push(`phase ${p.id} ${listText(p.before)} -> ${listText(p.after)}`);
    }
    parts.push(`protected paths changed: ${bits.join('; ')}`);
  }
  const otherTop = changes.topLevel.filter((k) => k !== 'protected');
  if (otherTop.length) parts.push(`changed: ${otherTop.join(', ')}`);
  for (const p of changes.changedPhases) {
    const keys = p.keys.filter((k) => k !== 'protected');
    if (keys.length) parts.push(`phase ${p.id} changed: ${keys.join(', ')}`);
  }
  if (changes.sharedPromptChanged) {
    const bits = (changes.sharedFileRoles || []).length
      ? changes.sharedFileRoles.join(', ')
      : 'loop acceptance';
    parts.push(`shared prompt changed: ${bits}`);
  }
  if (changes.addedPhases.length) parts.push(`added phases: ${changes.addedPhases.join(', ')}`);
  return parts.join('; ') || 'no changes';
}

/** `path` relative to `cwd` with `/` separators, or null when outside cwd. */
function relativeConfigPath(cwd, file) {
  if (!cwd || !file) return null;
  const rel = path.relative(path.resolve(cwd), path.resolve(file));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

module.exports = {
  RELOAD_REQUEST_FILENAME,
  requestPath,
  readRequest,
  writeRequest,
  removeRequest,
  hasRequest,
  summarizeChanges,
  describeChanges,
  relativeConfigPath,
};
