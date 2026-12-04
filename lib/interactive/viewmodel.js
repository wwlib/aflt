'use strict';

const { sessionStateKey } = require('./alerts');

const STATE_ORDER = { working: 0, waiting: 1, failed: 2, completed: 3, idle: 4 };

function labelState(row) {
  const s = sessionStateKey(row);
  if (s === 'working') return 'Working';
  if (s === 'waiting') return 'Waiting';
  if (s === 'idle') return 'Idle';
  if (s === 'completed') return 'Completed';
  if (s === 'failed') return 'Failed';
  return s;
}

function sortSessions(rows, sort = 'state') {
  const list = [...(rows || [])];
  if (sort === 'title') {
    list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    return list;
  }
  if (sort === 'recent') {
    list.sort((a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')));
    return list;
  }
  list.sort((a, b) => {
    const ka = STATE_ORDER[sessionStateKey(a)] ?? 9;
    const kb = STATE_ORDER[sessionStateKey(b)] ?? 9;
    if (ka !== kb) return ka - kb;
    return String(b.lastUsed || '').localeCompare(String(a.lastUsed || ''));
  });
  return list;
}

function fleetRows(snapshot) {
  const rows = sortSessions((snapshot && snapshot.sessions) || []);
  return rows.map((s) => ({
    id: s.id,
    title: s.title || s.id,
    project: s.project || '',
    engine: s.engine || 'cursor',
    state: labelState(s),
    stateKey: sessionStateKey(s),
    cwd: s.cwd || '',
    lastExit: s.lastExit != null ? s.lastExit : null,
    lastUsed: s.lastUsed || null,
    raw: s,
  }));
}

function loopRows(snapshot) {
  const loops = (snapshot && snapshot.loops && snapshot.loops.loops) || [];
  return loops.map((l) => ({
    name: l.name,
    status: l.status || 'unknown',
    phase: l.currentPhase || l.phase || '',
    engine: l.engine || '',
    raw: l,
  }));
}

function formatGeneratedAtLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function statusBarText(vm) {
  const parts = [];
  if (vm.space) parts.push(`space:${vm.space}`);
  if (vm.generatedAt) parts.push(formatGeneratedAtLocal(vm.generatedAt));
  if (vm.collecting) parts.push('collecting…');
  else if (vm.collectError) parts.push(`collect error: ${vm.collectError}`);
  else parts.push('ready');
  const stats = vm.stats || {};
  parts.push(
    `W:${stats.workingSessions ?? stats.runningSessions ?? 0}` +
      ` ?:${stats.waiting ?? 0} I:${stats.idle ?? 0} C:${stats.completed ?? stats.done ?? 0} F:${stats.failed ?? 0}`
  );
  if (vm.alertCount != null && vm.prefs.showAlertCount !== false) {
    parts.push(`alerts:${vm.alertCount}`);
  }
  if (vm.view) parts.push(`view:${vm.view}`);
  return parts.join(' | ');
}

function sessionDetailModel(session, { tail, lastExchange } = {}) {
  if (!session) return null;
  const s = session.raw || session;
  return {
    id: s.id,
    title: s.title || s.id,
    prompt: s.prompt || s.lastPrompt || (lastExchange && lastExchange.lastPrompt) || '',
    engine: s.engine || 'cursor',
    cwd: s.cwd || '',
    state: labelState(s),
    lastExit: s.lastExit != null ? s.lastExit : null,
    lastError: s.lastError || null,
    created: s.created || null,
    lastUsed: s.lastUsed || null,
    lastRunAt: s.lastRunAt || null,
    lastReply: (lastExchange && lastExchange.lastResponse) || '',
    logTail: (tail && tail.text) || '',
    logPath: (tail && tail.path) || null,
    follow: Boolean(tail && tail.follow),
    raw: s,
  };
}

module.exports = {
  labelState,
  sortSessions,
  fleetRows,
  loopRows,
  formatGeneratedAtLocal,
  statusBarText,
  sessionDetailModel,
};