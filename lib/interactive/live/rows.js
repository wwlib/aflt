'use strict';

/**
 * Pure list model for the live view: loops (each followed by its phases when
 * unfolded), then the other sessions, grouped by project (space). Loop rows
 * carry loop status words from plainStatus; only phase rows and session rows
 * are agents. Every row carries the `{ space, home }` its actions must use, and
 * keys include the space, so two projects may have loops of the same name.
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
  blocked: 'yellow',
  failed: 'red',
  passed: 'dim',
  pending: 'dim',
  skipped: 'dim',
};

const LOOP_NEEDS_YOU = new Set(['waiting', 'failed', 'not-running']);
const FOLDED_BY_DEFAULT = new Set(['finished', 'stopped']);
const LIVE_LOOP = new Set(['running', 'starting', 'waiting-on']);

/** `space/name`, or just `name` for a row without a space. */
function scopedId(space, name) {
  return space ? `${space}/${name}` : String(name);
}

function loopsOf(snapshot) {
  return (snapshot && snapshot.loops && Array.isArray(snapshot.loops.loops) && snapshot.loops.loops) || [];
}

const UNKNOWN_STATUS = { kind: 'unknown', word: 'unknown', detail: null, text: 'unknown', color: 'dim', runnerLive: null, phaseId: null, phase: '', elapsedMs: null, elapsed: '' };

/** One odd loop record must not take the whole list down: fall back to a plain status. */
function loopStatusOf(loop) {
  try {
    return plainStatus(loop, loop && loop.diagnosis !== undefined ? { diagnosis: loop.diagnosis } : {});
  } catch (_) {
    try {
      return plainStatus(loop, { diagnosis: null });
    } catch (_2) {
      return { ...UNKNOWN_STATUS };
    }
  }
}

function phaseRow(loop, ref, status, p, session) {
  let word = words.plainPhaseState(p.status, { type: p.type });
  let color = PHASE_COLORS[p.status] || 'dim';
  if (p.status === 'blocked' && p.waitingOn) word = `waiting on ${p.waitingOn}`;
  // A phase recorded as running under a loop that nothing is running is not running.
  if (p.status === 'running' && !LIVE_LOOP.has(status.kind)) {
    word = 'not running';
    color = 'yellow';
  }
  return {
    type: 'phase',
    key: `phase:${scopedId(ref.space, loop.name)}:${p.id}`,
    loopName: loop.name,
    loopRef: ref,
    space: ref.space,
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

function spaceOf(row) {
  return (row && row.space) || null;
}

function headerLabel(label, space) {
  return space ? `${label} · ${space}` : label;
}

/**
 * @param {object|null} snapshot collector snapshot (loops enriched with phases)
 * @param {{ expanded?: object, alerts?: object[], space?: string|null, showArchived?: boolean }} [ui]
 *   `space` shows only that project; null shows every project. Archived
 *   sessions, and loops whose loop root session is archived, are left out
 *   unless `showArchived` (then their rows carry `archived: true`).
 * @returns {object[]} rows; `type` is header | loop | phase | session
 */
function buildRows(snapshot, ui = {}) {
  const expanded = ui.expanded || {};
  const alerts = Array.isArray(ui.alerts) ? ui.alerts : [];
  const only = ui.space || null;
  const shown = (row) => !only || spaceOf(row) === only;
  const sessionAlert = new Map();
  const loopAlert = new Map();
  for (const a of alerts) {
    if (a.kind === 'session' && a.sessionId) sessionAlert.set(scopedId(a.space, a.sessionId), a);
    if (a.kind === 'loop' && a.loopName) loopAlert.set(scopedId(a.space, a.loopName), a);
  }
  const showArchived = Boolean(ui.showArchived);
  const all = ((snapshot && snapshot.sessions) || []).filter((s) => s && s.id && shown(s));
  const archivedIds = new Set(all.filter((s) => s.archived).map((s) => scopedId(spaceOf(s), s.id)));
  const sessions = all.filter((s) => showArchived || !s.archived);
  const byId = new Map(sessions.map((s) => [scopedId(spaceOf(s), s.id), s]));
  const loopRoots = new Set();
  const loopOwned = new Set();
  const allLoops = loopsOf(snapshot).filter((l) => l && l.name && shown(l));
  for (const l of allLoops) {
    if (l.loopRootSessionId) loopRoots.add(scopedId(spaceOf(l), l.loopRootSessionId));
    for (const p of l.phases || []) if (p && p.sessionId) loopOwned.add(scopedId(spaceOf(l), p.sessionId));
  }
  const loopArchived = (l) => Boolean(l.loopRootSessionId) && archivedIds.has(scopedId(spaceOf(l), l.loopRootSessionId));
  const loops = allLoops.filter((l) => showArchived || !loopArchived(l));

  const rows = [];
  let lastSpace;
  for (const loop of loops) {
    const space = spaceOf(loop);
    if (space !== lastSpace) {
      rows.push({ type: 'header', key: `header:loops:${space || ''}`, label: headerLabel('Loops', space), space });
      lastSpace = space;
    }
    const id = scopedId(space, loop.name);
    const ref = { name: loop.name, space, home: loop.home || null };
    const status = loopStatusOf(loop);
    const phases = Array.isArray(loop.phases) ? loop.phases : [];
    const open = expanded[id] != null ? Boolean(expanded[id]) : !FOLDED_BY_DEFAULT.has(status.kind);
    const archived = loopArchived(loop);
    const alert = archived ? null : loopAlert.get(id) || null;
    rows.push({
      type: 'loop',
      key: `loop:${id}`,
      id,
      name: loop.name,
      space,
      ref,
      loop,
      status,
      alert,
      archived,
      needsYou: !archived && (LOOP_NEEDS_YOU.has(status.kind) || Boolean(alert)),
      hasPhases: phases.length > 0,
      expanded: open && phases.length > 0,
    });
    if (open) {
      for (const p of phases) {
        if (p && p.id) rows.push({ ...phaseRow(loop, ref, status, p, p.sessionId ? byId.get(scopedId(space, p.sessionId)) : null), loopArchived: archived });
      }
    }
  }

  const others = sessions.filter((s) => {
    const space = spaceOf(s);
    return (
      !s.loopName &&
      !loopRoots.has(scopedId(space, s.id)) &&
      !(s.parent && loopRoots.has(scopedId(space, s.parent))) &&
      !loopOwned.has(scopedId(space, s.id))
    );
  });
  const spaceOrder = [];
  const bySpace = new Map();
  for (const s of others) {
    const space = spaceOf(s);
    if (!bySpace.has(space)) {
      bySpace.set(space, []);
      spaceOrder.push(space);
    }
    bySpace.get(space).push(s);
  }
  for (const space of spaceOrder) {
    rows.push({ type: 'header', key: `header:sessions:${space || ''}`, label: headerLabel('Other sessions', space), space });
    for (const s of sortSessions(bySpace.get(space))) rows.push(sessionRow(s, space, sessionAlert));
  }
  return rows;
}

function sessionRow(s, space, sessionAlert) {
  const id = scopedId(space, s.id);
  const stateKey = sessionStateKey(s);
  const archived = Boolean(s.archived);
  const alert = archived ? null : sessionAlert.get(id) || null;
  return {
    type: 'session',
    key: `session:${id}`,
    space,
    ref: { id: s.id, title: s.title || s.id, space, home: s.home || null },
    session: s,
    stateKey,
    word: words.plainSessionState(stateKey),
    color: SESSION_COLORS[stateKey] || 'dim',
    alert,
    archived,
    needsYou: !archived && (stateKey === 'waiting' || Boolean(alert)),
  };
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
  scopedId,
  SESSION_COLORS,
  PHASE_COLORS,
};
