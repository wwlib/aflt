'use strict';

/**
 * Pure list model for the live view: spaces first, each with its loops (and
 * phases when unfolded) then other sessions as chats. Every row carries
 * `{ space, home }` for actions; keys include the space so names can repeat.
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
const FOLDED_LOOP = new Set(['finished', 'stopped']);
const LIVE_LOOP = new Set(['running', 'starting', 'waiting-on']);

/** `space/name`, or just `name` when there is no space. */
function scopedId(space, name) {
  return space ? `${space}/${name}` : String(name);
}

function spaceExpandKey(space) {
  return `space:${space || ''}`;
}

/** When selection points at a nested row, expand its space (and loop for phases). */
function expandAncestors(expanded, key) {
  if (!key || key.startsWith('space:')) return;
  const colon = key.indexOf(':');
  if (colon < 0) return;
  const kind = key.slice(0, colon);
  const body = key.slice(colon + 1);
  const slash = body.indexOf('/');
  if (slash < 0) return;
  const space = body.slice(0, slash);
  expanded[spaceExpandKey(space)] = true;
  if (kind === 'phase') {
    const rest = body.slice(slash + 1);
    const colon2 = rest.indexOf(':');
    const loopName = colon2 >= 0 ? rest.slice(0, colon2) : rest;
    if (loopName) expanded[scopedId(space, loopName)] = true;
  }
}

function loopsOf(snapshot) {
  return (snapshot && snapshot.loops && Array.isArray(snapshot.loops.loops) && snapshot.loops.loops) || [];
}

const UNKNOWN_STATUS = { kind: 'unknown', word: 'unknown', detail: null, text: 'unknown', color: 'dim', runnerLive: null, phaseId: null, phase: '', elapsedMs: null, elapsed: '' };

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
    indent: 6,
  };
}

function spaceOf(row) {
  return (row && row.space) || null;
}

/** Home dirs shortened for the list (~/… when under the user's home). */
function shortFolder(cwd, home) {
  if (!cwd) return '';
  let t = String(cwd);
  const h = (home || process.env.HOME || '').trim();
  if (h && (t === h || t.startsWith(`${h}/`))) t = `~${t.slice(h.length)}`;
  return t;
}

function uniqueFolders(items, getCwd) {
  const out = [];
  const seen = new Set();
  for (const it of items) {
    const cwd = getCwd(it);
    if (!cwd) continue;
    const s = shortFolder(cwd);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function chatCount(sessions) {
  return sessions.length;
}

function isLoopInitSession(s) {
  if (!s) return false;
  const tags = Array.isArray(s.tags) ? s.tags : [];
  return tags.some((t) => /^loop-init-/.test(String(t))) || /^loop-init-/.test(String(s.title || ''));
}

function loopRollupParts(loops) {
  const parts = [];
  let needs = 0;
  let running = 0;
  let finished = 0;
  let other = 0;
  for (const l of loops) {
    const st = loopStatusOf(l);
    if (LOOP_NEEDS_YOU.has(st.kind) || st.kind === 'failed') needs += 1;
    else if (st.kind === 'running' || st.kind === 'starting' || st.kind === 'waiting-on') running += 1;
    else if (st.kind === 'finished' || st.kind === 'stopped') finished += 1;
    else other += 1;
  }
  if (needs) parts.push(`${needs} need${needs === 1 ? 's' : ''} you`);
  if (running) parts.push(`${running} running`);
  if (finished) parts.push(`${finished} finished`);
  if (other) parts.push(`${other} other`);
  return parts;
}

function rollupText(loops, chatN) {
  const bits = loopRollupParts(loops);
  if (chatN) bits.push(`${chatN} chat${chatN === 1 ? '' : 's'}`);
  return bits.length ? bits.join(' · ') : 'empty';
}

function spaceNeedsYou(loops, sessions, loopAlert, sessionAlert) {
  for (const l of loops) {
    const id = scopedId(spaceOf(l), l.name);
    const st = loopStatusOf(l);
    if (LOOP_NEEDS_YOU.has(st.kind) || loopAlert.get(id)) return true;
  }
  for (const s of sessions) {
    const id = scopedId(spaceOf(s), s.id);
    const sk = sessionStateKey(s);
    if (!s.archived && (sk === 'waiting' || sessionAlert.get(id))) return true;
  }
  return false;
}

function spaceQuiet(loops, sessions, loopAlert, sessionAlert) {
  if (spaceNeedsYou(loops, sessions, loopAlert, sessionAlert)) return false;
  if (!loops.length && sessions.length) return false;
  if (!loops.length && !sessions.length) return true;
  if (loops.length && loops.every((l) => FOLDED_LOOP.has(loopStatusOf(l).kind))) {
    return !sessions.some((s) => {
      const sk = sessionStateKey(s);
      return sk === 'working' || sk === 'waiting' || sk === 'failed';
    });
  }
  return false;
}

function defaultSpaceOpen(quiet, expanded, spaceName) {
  const k = spaceExpandKey(spaceName);
  if (expanded[k] != null) return Boolean(expanded[k]);
  return !quiet;
}

function sortSpaceNames(names, byName) {
  return [...names].sort((a, b) => {
    const an = byName.get(a);
    const bn = byName.get(b);
    const aNeed = an && an.needsYou ? 1 : 0;
    const bNeed = bn && bn.needsYou ? 1 : 0;
    if (aNeed !== bNeed) return bNeed - aNeed;
    const ak = a == null ? '' : String(a);
    const bk = b == null ? '' : String(b);
    return ak.localeCompare(bk);
  });
}

/**
 * @param {object|null} snapshot
 * @param {{ expanded?: object, alerts?: object[], space?: string|null, showArchived?: boolean }} [ui]
 */
function buildRows(snapshot, ui = {}) {
  const expanded = { ...(ui.expanded || {}) };
  expandAncestors(expanded, ui.selectedKey);
  const alerts = Array.isArray(ui.alerts) ? ui.alerts : [];
  const only = ui.space || null;
  const showArchived = Boolean(ui.showArchived);
  const sessionAlert = new Map();
  const loopAlert = new Map();
  for (const a of alerts) {
    if (a.kind === 'session' && a.sessionId) sessionAlert.set(scopedId(a.space, a.sessionId), a);
    if (a.kind === 'loop' && a.loopName) loopAlert.set(scopedId(a.space, a.loopName), a);
  }

  const allSessions = ((snapshot && snapshot.sessions) || []).filter((s) => s && s.id);
  const archivedIds = new Set(allSessions.filter((s) => s.archived).map((s) => scopedId(spaceOf(s), s.id)));
  const sessions = allSessions.filter((s) => showArchived || !s.archived);
  const byId = new Map(sessions.map((s) => [scopedId(spaceOf(s), s.id), s]));

  const allLoops = loopsOf(snapshot).filter((l) => l && l.name);
  const loopRoots = new Set();
  const loopOwned = new Set();
  for (const l of allLoops) {
    if (l.loopRootSessionId) loopRoots.add(scopedId(spaceOf(l), l.loopRootSessionId));
    for (const p of l.phases || []) if (p && p.sessionId) loopOwned.add(scopedId(spaceOf(l), p.sessionId));
  }
  const loopArchived = (l) => Boolean(l.loopRootSessionId) && archivedIds.has(scopedId(spaceOf(l), l.loopRootSessionId));
  const loops = allLoops.filter((l) => showArchived || !loopArchived(l));

  const spaceNames = new Set();
  for (const sp of (snapshot && snapshot.spaces) || []) if (sp && sp.name) spaceNames.add(sp.name);
  for (const l of loops) spaceNames.add(spaceOf(l));
  for (const s of sessions) spaceNames.add(spaceOf(s));

  const loopsBySpace = new Map();
  for (const l of loops) {
    const sp = spaceOf(l);
    if (only && sp !== only) continue;
    if (!loopsBySpace.has(sp)) loopsBySpace.set(sp, []);
    loopsBySpace.get(sp).push(l);
  }

  const othersBySpace = new Map();
  for (const s of sessions) {
    const sp = spaceOf(s);
    if (only && sp !== only) continue;
    if (
      !isLoopInitSession(s) &&
      (s.loopName ||
        loopRoots.has(scopedId(sp, s.id)) ||
        (s.parent && loopRoots.has(scopedId(sp, s.parent))) ||
        loopOwned.has(scopedId(sp, s.id)))
    ) {
      continue;
    }
    if (!othersBySpace.has(sp)) othersBySpace.set(sp, []);
    othersBySpace.get(sp).push(s);
  }

  const spaceMeta = new Map();
  for (const name of spaceNames) {
    if (only && name !== only) continue;
    const spLoops = loopsBySpace.get(name) || [];
    const spSessions = othersBySpace.get(name) || [];
    const needsYou = spaceNeedsYou(spLoops, spSessions, loopAlert, sessionAlert);
    const quiet = spaceQuiet(spLoops, spSessions, loopAlert, sessionAlert);
    const spInfo = ((snapshot && snapshot.spaces) || []).find((x) => x && x.name === name) || null;
    const folders = uniqueFolders(
      [...spLoops, ...spSessions],
      (x) => x.cwd || null
    );
    spaceMeta.set(name, {
      name,
      home: (spInfo && spInfo.home) || (spLoops[0] && spLoops[0].home) || (spSessions[0] && spSessions[0].home) || null,
      folders,
      needsYou,
      quiet,
      rollup: rollupText(spLoops, chatCount(spSessions)),
      open: defaultSpaceOpen(quiet, expanded, name),
    });
  }

  if (only && !spaceMeta.has(only)) {
    spaceMeta.set(only, {
      name: only,
      home: null,
      folders: [],
      needsYou: false,
      quiet: true,
      rollup: 'empty',
      open: defaultSpaceOpen(true, expanded, only),
    });
  }

  if (showArchived) {
    for (const name of spaceMeta.keys()) {
      if ((loopsBySpace.get(name) || []).length || (othersBySpace.get(name) || []).length) {
        spaceMeta.get(name).open = true;
      }
    }
  }

  const rows = [];
  for (const spaceName of sortSpaceNames([...spaceMeta.keys()], spaceMeta)) {
    const meta = spaceMeta.get(spaceName);
    const spLoops = loopsBySpace.get(spaceName) || [];
    const spSessions = sortSessions(othersBySpace.get(spaceName) || []);
    rows.push({
      type: 'space',
      key: `space:${spaceName || ''}`,
      name: spaceName,
      space: spaceName,
      home: meta.home,
      folders: meta.folders,
      rollup: meta.rollup,
      needsYou: meta.needsYou,
      expanded: meta.open,
      ref: { space: spaceName, home: meta.home },
    });
    if (!meta.open) continue;

    for (const loop of spLoops) {
      const space = spaceOf(loop);
      const id = scopedId(space, loop.name);
      const ref = { name: loop.name, space, home: loop.home || null };
      const status = loopStatusOf(loop);
      const phases = Array.isArray(loop.phases) ? loop.phases : [];
      const loopOpen = expanded[id] != null ? Boolean(expanded[id]) : !FOLDED_LOOP.has(status.kind);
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
        expanded: loopOpen && phases.length > 0,
        indent: 4,
      });
      if (loopOpen) {
        for (const p of phases) {
          if (p && p.id) rows.push({ ...phaseRow(loop, ref, status, p, p.sessionId ? byId.get(scopedId(space, p.sessionId)) : null), loopArchived: archived });
        }
      }
    }

    for (const s of spSessions) {
      rows.push(sessionRow(s, spaceName, sessionAlert));
    }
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
    project: s.project || null,
    stateKey,
    word: words.plainSessionState(stateKey),
    color: SESSION_COLORS[stateKey] || 'dim',
    alert,
    archived,
    needsYou: !archived && (stateKey === 'waiting' || Boolean(alert)),
    indent: 4,
  };
}

function selectableRows(rows) {
  return (rows || []).filter((r) => r.type !== 'header');
}

function needsYouCount(rows) {
  return (rows || []).filter((r) => r.needsYou && (r.type === 'loop' || r.type === 'session')).length;
}

/** Folders and project label helpers for the detail pane. */
function locationForRow(row, snapshot) {
  const space = row.space || null;
  let folders = [];
  if (row.type === 'space') folders = row.folders || [];
  else if (row.session && row.session.cwd) folders = [shortFolder(row.session.cwd)];
  else if (row.loop && row.loop.cwd) folders = [shortFolder(row.loop.cwd)];
  else if (space && snapshot) {
    const loops = loopsOf(snapshot).filter((l) => spaceOf(l) === space);
    const sessions = ((snapshot.sessions) || []).filter((s) => spaceOf(s) === space && s.cwd);
    folders = uniqueFolders([...loops, ...sessions], (x) => x.cwd);
  }
  const project =
    row.type === 'session' && row.session && row.session.project && row.session.project !== space
      ? row.session.project
      : row.project && row.project !== space
        ? row.project
        : null;
  return { space, folders, project };
}

module.exports = {
  buildRows,
  selectableRows,
  needsYouCount,
  loopStatusOf,
  scopedId,
  spaceExpandKey,
  locationForRow,
  shortFolder,
  rollupText,
  SESSION_COLORS,
  PHASE_COLORS,
};