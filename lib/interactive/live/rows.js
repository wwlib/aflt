'use strict';

/**
 * Pure list model for the live view: loops (each followed by its phases when
 * unfolded), then the other sessions. Loop rows carry loop status words from
 * plainStatus; only phase rows and session rows are agents.
 */

const { plainStatus } = require('../../loop-diagnose');
const words = require('../../loop-status-words');
const { sessionStateKey } = require('../alerts');
const { sortSessions } = require('../viewmodel');

const SESSION_COLORS = {
  working: 'green',
  waiting: 'yellow',
  failed: 'red',
  idle: 'dim',
  completed: 'dim',
};

const PHASE_COLORS = {
  running: 'green',
  waiting: 'yellow',
  failed: 'red',
  passed: 'dim',
  pending: 'dim',
  skipped: 'dim',
};

const LOOP_NEEDS_YOU = new Set(['waiting', 'failed', 'not-running']);
const FOLDED_BY_DEFAULT = new Set(['finished', 'stopped']);
const LIVE_LOOP = new Set(['running', 'starting']);

function loopsOf(snapshot) {
  return (snapshot && snapshot.loops && Array.isArray(snapshot.loops.loops) && snapshot.loops.loops) || [];
}

function loopStatusOf(loop) {
  return plainStatus(loop, loop && loop.diagnosis !== undefined ? { diagnosis: loop.diagnosis } : {});
}

function phaseRow(loop, status, p, session) {
  let word = words.plainPhaseState(p.status, { type: p.type });
  let color = PHASE_COLORS[p.status] || 'dim';
  // A phase recorded as running under a loop that nothing is running is not running.
  if (p.status === 'running' && !LIVE_LOOP.has(status.kind)) {
    word = 'not running';
    color = 'yellow';
  }
  return {
    type: 'phase',
    key: `phase:${loop.name}:${p.id}`,
    loopName: loop.name,
    loop,
    loopStatus: status,
    phase: p,
    session: session || null,
    word,
    color,
    running: p.status === 'running' && LIVE_LOOP.has(status.kind),
    needsYou: false,
  };
}

/**
 * @param {object|null} snapshot collector snapshot (loops enriched with phases)
 * @param {{ expanded?: object, alerts?: object[] }} [ui]
 * @returns {object[]} rows; `type` is header | loop | phase | session
 */
function buildRows(snapshot, ui = {}) {
  const expanded = ui.expanded || {};
  const alerts = Array.isArray(ui.alerts) ? ui.alerts : [];
  const sessionAlert = new Map();
  const loopAlert = new Map();
  for (const a of alerts) {
    if (a.kind === 'session' && a.sessionId) sessionAlert.set(a.sessionId, a);
    if (a.kind === 'loop' && a.loopName) loopAlert.set(a.loopName, a);
  }
  const sessions = ((snapshot && snapshot.sessions) || []).filter((s) => s && s.id && !s.archived);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const loops = loopsOf(snapshot);
  const loopRoots = new Set();
  const loopOwned = new Set();
  for (const l of loops) {
    if (l.loopRootSessionId) loopRoots.add(l.loopRootSessionId);
    for (const p of l.phases || []) if (p && p.sessionId) loopOwned.add(p.sessionId);
  }

  const rows = [];
  if (loops.length) rows.push({ type: 'header', key: 'header:loops', label: 'Loops' });
  for (const loop of loops) {
    if (!loop || !loop.name) continue;
    const status = loopStatusOf(loop);
    const phases = Array.isArray(loop.phases) ? loop.phases : [];
    const open = expanded[loop.name] != null ? Boolean(expanded[loop.name]) : !FOLDED_BY_DEFAULT.has(status.kind);
    const alert = loopAlert.get(loop.name) || null;
    rows.push({
      type: 'loop',
      key: `loop:${loop.name}`,
      name: loop.name,
      loop,
      status,
      alert,
      needsYou: LOOP_NEEDS_YOU.has(status.kind) || Boolean(alert),
      hasPhases: phases.length > 0,
      expanded: open && phases.length > 0,
    });
    if (open) {
      for (const p of phases) {
        if (p && p.id) rows.push(phaseRow(loop, status, p, p.sessionId ? byId.get(p.sessionId) : null));
      }
    }
  }

  const others = sortSessions(
    sessions.filter(
      (s) => !s.loopName && !loopRoots.has(s.id) && !loopRoots.has(s.parent) && !loopOwned.has(s.id)
    )
  );
  if (others.length) rows.push({ type: 'header', key: 'header:sessions', label: 'Other sessions' });
  for (const s of others) {
    const stateKey = sessionStateKey(s);
    const alert = sessionAlert.get(s.id) || null;
    rows.push({
      type: 'session',
      key: `session:${s.id}`,
      session: s,
      stateKey,
      word: words.plainSessionState(stateKey),
      color: SESSION_COLORS[stateKey] || 'dim',
      alert,
      needsYou: stateKey === 'waiting' || Boolean(alert),
    });
  }
  return rows;
}

function selectableRows(rows) {
  return (rows || []).filter((r) => r.type !== 'header');
}

function needsYouCount(rows) {
  return (rows || []).filter((r) => r.needsYou && (r.type === 'loop' || r.type === 'session')).length;
}

module.exports = {
  buildRows,
  selectableRows,
  needsYouCount,
  loopStatusOf,
  SESSION_COLORS,
  PHASE_COLORS,
};
