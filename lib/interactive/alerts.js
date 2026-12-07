'use strict';

const TERMINAL_STATES = new Set(['completed', 'failed']);

function loopNeedsHuman(loop) {
  if (!loop) return false;
  const status = loop.status != null ? String(loop.status) : '';
  return status === 'needs_human';
}

function sessionStateKey(row) {
  if (!row) return 'idle';
  const s = row.activityState || row.displayState || 'idle';
  if (s === 'done') return 'completed';
  if (s === 'running') return 'working';
  return String(s);
}

/** `space/name` for rows from a named space, so equal names in two spaces stay apart. */
function scoped(row, name) {
  return row && row.space ? `${row.space}/${name}` : String(name);
}

/**
 * Pure alert detection between consecutive dashboard snapshots.
 * First snapshot: no session alerts for already-terminal sessions.
 */
function detectAlerts(prev, next, { acknowledged = new Set() } = {}) {
  const items = [];
  if (!next) return { items, counts: { total: 0, unacked: 0 } };

  const prevSessions = new Map();
  for (const s of (prev && prev.sessions) || []) {
    if (s && s.id) prevSessions.set(scoped(s, s.id), sessionStateKey(s));
  }
  const first = !prev;
  for (const s of next.sessions || []) {
    if (!s || !s.id) continue;
    const cur = sessionStateKey(s);
    if (!TERMINAL_STATES.has(cur)) continue;
    const was = first ? null : prevSessions.get(scoped(s, s.id));
    if (first) {
      if (TERMINAL_STATES.has(cur)) continue;
    } else if (was === cur) continue;
    else if (was && TERMINAL_STATES.has(was)) continue;
    const id = `session:${scoped(s, s.id)}:${cur}`;
    if (acknowledged.has(id)) continue;
    items.push({
      id,
      kind: 'session',
      sessionId: s.id,
      space: s.space || null,
      title: s.title || s.id,
      state: cur,
      at: next.generatedAt || null,
    });
  }

  const prevLoops = new Map();
  for (const l of ((prev && prev.loops && prev.loops.loops) || [])) {
    if (l && l.name) prevLoops.set(scoped(l, l.name), loopNeedsHuman(l));
  }
  for (const l of (next.loops && next.loops.loops) || []) {
    if (!l || !l.name) continue;
    const nh = loopNeedsHuman(l);
    if (!nh) continue;
    const was = first ? false : Boolean(prevLoops.get(scoped(l, l.name)));
    if (first && nh) continue;
    if (!first && was) continue;
    const id = `loop:${scoped(l, l.name)}:needs_human`;
    if (acknowledged.has(id)) continue;
    items.push({
      id,
      kind: 'loop',
      loopName: l.name,
      space: l.space || null,
      title: l.name,
      state: 'needs_human',
      at: next.generatedAt || null,
    });
  }

  const unacked = items.filter((a) => !acknowledged.has(a.id));
  return {
    items: unacked,
    counts: { total: items.length, unacked: unacked.length },
    allDetected: items,
  };
}

function acknowledgeAlert(store, alertId) {
  const next = new Set(store || []);
  if (alertId) next.add(String(alertId));
  return next;
}

function clearAllAlerts(store, alertIds) {
  const next = new Set(store || []);
  for (const id of alertIds || []) next.add(String(id));
  return next;
}

module.exports = {
  detectAlerts,
  acknowledgeAlert,
  clearAllAlerts,
  sessionStateKey,
  loopNeedsHuman,
};