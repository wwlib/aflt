'use strict';

/**
 * Cross-loop dependencies for loop phases (`waitFor`).
 *
 * A phase may list what must be true before its agent step starts:
 *
 *   "waitFor": [
 *     { "loop": "loop-a" },                          // loop-a completed
 *     { "loop": "loop-a", "phase": "publish2" },     // that phase passed
 *     { "path": "../loop-a/dist/READY.json", "changedSince": "phaseStart" }
 *   ],
 *   "waitTimeoutSec": 36000
 *
 * Everything here is pure (no I/O of its own): the runner in lib/loop.js passes in
 * readers for other loops' state and for file times, so tests drive it directly.
 * Dependencies stay inside one space; a "space" key is rejected.
 */

const DEFAULT_WAIT_TIMEOUT_SEC = 24 * 60 * 60;
const WAIT_FOR_KEYS = new Set(['loop', 'phase', 'status', 'path', 'changedSince']);
const CHANGED_SINCE = new Set(['phaseStart', 'loopStart']);
const TERMINAL = new Set(['completed', 'failed', 'stopped']);

function str(value) {
  return value == null ? '' : String(value).trim();
}

/**
 * @param {unknown} raw  phase.waitTimeoutSec
 * @returns {{ ok: true, value: number }|{ ok: false, error: string }}
 *   0 means "wait with no limit"; omitted means DEFAULT_WAIT_TIMEOUT_SEC.
 */
function normalizeWaitTimeout(raw, label) {
  if (raw == null || raw === '') return { ok: true, value: DEFAULT_WAIT_TIMEOUT_SEC };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    return { ok: false, error: label + ': waitTimeoutSec must be an integer >= 0 (0 = no limit)' };
  }
  return { ok: true, value: n };
}

function normalizeDependency(raw, label, opts) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: label + ': must be an object like { "loop": "name", "phase": "id" }' };
  }
  if ('space' in raw) {
    return { ok: false, error: label + ': waitFor works inside one space; "space" is not supported' };
  }
  for (const key of Object.keys(raw)) {
    if (!WAIT_FOR_KEYS.has(key)) {
      return { ok: false, error: label + ': unknown key "' + key + '" (use loop, phase, status, path, changedSince)' };
    }
  }
  const loopRaw = str(raw.loop);
  const pathRaw = str(raw.path);
  if (loopRaw && pathRaw) {
    return { ok: false, error: label + ': give a loop or a path, not both' };
  }
  if (!loopRaw && !pathRaw) {
    return { ok: false, error: label + ': needs a "loop" (optionally with "phase") or a "path"' };
  }
  if (pathRaw) {
    if (raw.phase != null || raw.status != null) {
      return { ok: false, error: label + ': phase and status go with a loop, not a path' };
    }
    let changedSince = null;
    if (raw.changedSince != null && raw.changedSince !== '') {
      changedSince = str(raw.changedSince);
      if (!CHANGED_SINCE.has(changedSince)) {
        return { ok: false, error: label + ': changedSince must be "phaseStart" or "loopStart"' };
      }
    }
    return { ok: true, value: { path: pathRaw, changedSince } };
  }
  if (raw.changedSince != null) {
    return { ok: false, error: label + ': changedSince goes with a path' };
  }
  let loop;
  try {
    loop = opts.safeName(loopRaw);
  } catch (err) {
    return { ok: false, error: label + ': ' + (err && err.message ? err.message : String(err)) };
  }
  if (opts.ownLoop && loop === opts.ownLoop) {
    return {
      ok: false,
      error: label + ': a phase cannot wait on its own loop (phases of one loop already run in order)',
    };
  }
  if (raw.status != null && raw.status !== '') {
    const s = str(raw.status).toLowerCase();
    if (s !== 'completed' && s !== 'passed') {
      return { ok: false, error: label + ': status must be "completed" (a phase counts once it passed)' };
    }
  }
  const phase = str(raw.phase);
  if (raw.phase != null && raw.phase !== '' && !/^[A-Za-z0-9._-]+$/.test(phase)) {
    return { ok: false, error: label + ': phase must match [A-Za-z0-9._-]+' };
  }
  return { ok: true, value: { loop, phase: phase || null } };
}

/**
 * @param {unknown} raw  phase.waitFor (one object or an array)
 * @param {string} label  e.g. phases[2]
 * @param {{ safeName: (name: string) => string, ownLoop?: string|null }} opts
 * @returns {{ ok: true, value: object[] }|{ ok: false, error: string }}  value is [] when absent
 */
function normalizeWaitFor(raw, label, opts) {
  if (raw == null) return { ok: true, value: [] };
  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const norm = normalizeDependency(list[i], label + '.waitFor[' + i + ']', opts);
    if (!norm.ok) return norm;
    out.push(norm.value);
  }
  return { ok: true, value: out };
}

/** "loop-a", "loop-a/publish2" or "file ../loop-a/dist/READY.json". */
function dependencyLabel(dep) {
  if (dep.path) return 'file ' + dep.path;
  return dep.phase ? dep.loop + '/' + dep.phase : dep.loop;
}

const STATUS_WORDS = {
  pending: 'not started',
  running: 'running',
  waiting: 'waiting for approval',
  paused: 'paused',
  needs_human: 'needs help',
  stopped: 'stopped',
  completed: 'finished',
  failed: 'failed',
};

function loopStatusWord(state) {
  const s = state && state.status ? String(state.status) : 'pending';
  return STATUS_WORDS[s] || s;
}

function phaseIsKnown(state, phaseId) {
  const defPhases = (state.definition && state.definition.phases) || [];
  return (
    defPhases.some((p) => p && p.id === phaseId) ||
    Boolean(state.phases && Object.prototype.hasOwnProperty.call(state.phases, phaseId))
  );
}

function evaluateLoopDependency(dep, ctx) {
  const label = dependencyLabel(dep);
  const base = { kind: 'loop', label, loop: dep.loop, phase: dep.phase || null };
  let state = null;
  try {
    state = ctx.readLoop(dep.loop);
  } catch (_) {
    state = null;
  }
  if (!state) {
    return { ...base, state: 'waiting', missing: true, reason: dep.loop + ' has not started yet' };
  }
  const status = String(state.status || 'pending');
  if (!dep.phase) {
    if (status === 'completed') return { ...base, state: 'met', reason: 'finished' };
    if (status === 'failed') {
      return { ...base, state: 'blocked', reason: dep.loop + ' failed' };
    }
    return { ...base, state: 'waiting', reason: dep.loop + ' is ' + loopStatusWord(state) };
  }
  const ps = state.phases && state.phases[dep.phase];
  if (ps && ps.status === 'passed') return { ...base, state: 'met', reason: 'passed' };
  if (ps && ps.status === 'failed') {
    return { ...base, state: 'blocked', reason: dep.loop + '/' + dep.phase + ' failed' };
  }
  if (status === 'failed') {
    return { ...base, state: 'blocked', reason: dep.loop + ' failed before ' + dep.phase + ' passed' };
  }
  if (status === 'completed') {
    const why = phaseIsKnown(state, dep.phase)
      ? dep.loop + ' finished without ' + dep.phase + ' passing'
      : dep.loop + ' has no phase named ' + dep.phase;
    return { ...base, state: 'blocked', reason: why };
  }
  const phaseWord = ps && ps.status ? String(ps.status) : 'not started';
  const loopWord = status === 'running' || status === 'pending' ? '' : ', ' + dep.loop + ' is ' + loopStatusWord(state);
  return { ...base, state: 'waiting', reason: dep.phase + ' is ' + phaseWord + loopWord };
}

function evaluatePathDependency(dep, ctx) {
  const label = dependencyLabel(dep);
  const base = { kind: 'path', label, path: dep.path, changedSince: dep.changedSince || null };
  let st = null;
  try {
    st = ctx.statPath(dep.path);
  } catch (_) {
    st = null;
  }
  if (!st) return { ...base, state: 'waiting', reason: dep.path + ' is not there yet' };
  if (!dep.changedSince) return { ...base, state: 'met', reason: 'exists' };
  const since = ctx.since && ctx.since[dep.changedSince];
  if (!Number.isFinite(since)) return { ...base, state: 'met', reason: 'exists' };
  if (st.mtimeMs > since) return { ...base, state: 'met', reason: 'changed' };
  return { ...base, state: 'waiting', reason: dep.path + ' has not changed since the ' + (dep.changedSince === 'phaseStart' ? 'phase' : 'loop') + ' started' };
}

/**
 * @param {object[]} deps  normalized phase.waitFor
 * @param {{ readLoop: (name: string) => object|null, statPath: (p: string) => { mtimeMs: number }|null, since?: Record<string, number> }} ctx
 * @returns {{ status: 'met'|'waiting'|'blocked', deps: object[], blocked: object|null }}
 *   one view per dependency: { kind, label, state: met|waiting|blocked, reason, loop?, phase?, path? }
 */
function evaluateWaitFor(deps, ctx) {
  const views = (deps || []).map((dep) =>
    dep.path ? evaluatePathDependency(dep, ctx) : evaluateLoopDependency(dep, ctx)
  );
  const blocked = views.find((v) => v.state === 'blocked') || null;
  let status = 'met';
  if (blocked) status = 'blocked';
  else if (views.some((v) => v.state === 'waiting')) status = 'waiting';
  return { status, deps: views, blocked };
}

/** Loops this wait is still blocked on (views that are waiting on another loop). */
function unmetLoops(views) {
  const names = [];
  for (const v of views || []) {
    if (v.kind === 'loop' && v.state === 'waiting' && !names.includes(v.loop)) names.push(v.loop);
  }
  return names;
}

/**
 * A wait cycle: this loop waits on a loop that is itself waiting (runner alive)
 * on a chain of loops that comes back here. None of them can move.
 *
 * @param {string} self
 * @param {object[]} selfViews  this phase's evaluated dependency views
 * @param {(name: string) => object|null} readLoop
 * @param {(name: string) => boolean} runnerLive
 * @returns {string[]|null}  e.g. ['a', 'b', 'a']
 */
function findWaitCycle(self, selfViews, readLoop, runnerLive) {
  const seen = new Set();
  function next(name) {
    if (name === self) return [];
    let state = null;
    try {
      state = readLoop(name);
    } catch (_) {
      state = null;
    }
    if (!state || state.status !== 'running' || !state.waitFor || !runnerLive(name)) return null;
    return unmetLoops(state.waitFor.deps);
  }
  function walk(name, trail) {
    if (name === self) return trail.concat(self);
    if (seen.has(name)) return null;
    seen.add(name);
    const edges = next(name);
    if (!edges) return null;
    for (const e of edges) {
      const found = walk(e, trail.concat(name));
      if (found) return found;
    }
    return null;
  }
  for (const first of unmetLoops(selfViews)) {
    const found = walk(first, [self]);
    if (found) return found;
  }
  return null;
}

/** "loop-a/publish2", "loop-a/publish2 and file READY.json", "loop-a/publish2 and 2 more". */
function waitingOnText(views) {
  const labels = (views || []).filter((v) => v.state !== 'met').map((v) => v.label);
  if (!labels.length) return '';
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return labels[0] + ' and ' + labels[1];
  return labels[0] + ' and ' + (labels.length - 1) + ' more';
}

/** The stored, redacted-for-display shape of state.waitFor. */
function waitForView(waitFor) {
  if (!waitFor || typeof waitFor !== 'object') return null;
  return {
    phaseId: waitFor.phaseId || null,
    since: waitFor.since || null,
    checkedAt: waitFor.checkedAt || null,
    timeoutSec: waitFor.timeoutSec != null ? waitFor.timeoutSec : null,
    timeoutAt: waitFor.timeoutAt || null,
    summary: waitFor.summary || '',
    waitingOn: waitingOnText(waitFor.deps),
    deps: (waitFor.deps || []).map((d) => ({
      label: d.label,
      kind: d.kind,
      state: d.state,
      reason: d.reason || '',
      ...(d.loop ? { loop: d.loop } : {}),
      ...(d.phase ? { phase: d.phase } : {}),
    })),
  };
}

module.exports = {
  DEFAULT_WAIT_TIMEOUT_SEC,
  TERMINAL,
  normalizeWaitFor,
  normalizeWaitTimeout,
  dependencyLabel,
  evaluateWaitFor,
  findWaitCycle,
  unmetLoops,
  waitingOnText,
  waitForView,
};
