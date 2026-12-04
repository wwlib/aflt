'use strict';

/**
 * Shared task list. Append-only JSONL under `$AGENTFLEET_HOME/tasks/<scope>.jsonl`.
 * Current state is the fold of those events. Messages do not resume anyone;
 * a handoff message records an ownership event here.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { fleetDir, fleetDirFromEnv, nowIso } = require('./util');

const TASK_STATUSES = new Set([
  'open',
  'claimed',
  'in_progress',
  'blocked',
  'review',
  'done',
  'canceled',
]);
const CLOSED_STATUSES = new Set(['done', 'canceled']);
const TASK_ID_RE = /^t-[a-f0-9]{8,32}$/;
const SCOPE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const DEFAULT_SCOPE = 'fleet';
const TITLE_MAX = 200;
const BODY_MAX = 8000;
const LINK_MAX = 500;
const LINKS_MAX = 10;
const HANDOFF_MODES = new Set(['master', 'direct', 'dm']);

const LOCK_WAIT_MS = 10000;
const LOCK_STALE_MS = 30000;
const LOCK_BACKOFF_MS = 25;

function resolveHome(opts = {}) {
  if (opts.home) return opts.home;
  if (opts.fleetHome) return opts.fleetHome;
  if (opts.env) return fleetDirFromEnv(opts.env);
  return fleetDir();
}

function tasksDir(opts = {}) {
  return path.join(resolveHome(opts), 'tasks');
}

function scopeLogPath(scope, opts = {}) {
  return path.join(tasksDir(opts), `${normalizeScope(scope)}.jsonl`);
}

function scopeLockPath(scope, opts = {}) {
  return path.join(tasksDir(opts), `${normalizeScope(scope)}.lock`);
}

function syncSleep(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, Math.max(1, Math.floor(ms)));
}

function isPidAlive(pid) {
  if (pid == null || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (_) {
    return false;
  }
}

function tryBreakStaleLock(lp, staleMs = LOCK_STALE_MS) {
  let st;
  try {
    st = fs.statSync(lp);
  } catch (_) {
    return false;
  }
  let stale = Date.now() - st.mtimeMs > staleMs;
  if (!stale) {
    try {
      const raw = fs.readFileSync(lp, 'utf8');
      const lines = String(raw).split(/\n/);
      const pid = Number(String(lines[0] || '').trim());
      const host = String(lines[1] || '').trim();
      if (host === os.hostname() && Number.isFinite(pid) && pid > 0 && !isPidAlive(pid)) {
        stale = true;
      }
    } catch (_) {
      /* ignore */
    }
  }
  if (!stale) return false;
  try {
    fs.unlinkSync(lp);
    return true;
  } catch (_) {
    return false;
  }
}

function acquireScopeLock(scope, opts = {}) {
  const dir = tasksDir(opts);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lp = scopeLockPath(scope, opts);
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : LOCK_WAIT_MS;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lp, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n${os.hostname()}\n${nowIso()}\n`);
      } finally {
        fs.closeSync(fd);
      }
      return lp;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      tryBreakStaleLock(lp);
      syncSleep(LOCK_BACKOFF_MS + Math.floor(Math.random() * 15));
    }
  }
  throw Object.assign(new Error(`could not acquire task lock for ${normalizeScope(scope)}`), {
    code: 'LOCK_TIMEOUT',
  });
}

function releaseScopeLock(lp) {
  try {
    fs.unlinkSync(lp);
  } catch (_) {
    /* ignore */
  }
}

function withScopeLock(scope, fn, opts = {}) {
  const lp = acquireScopeLock(scope, opts);
  try {
    return fn();
  } finally {
    releaseScopeLock(lp);
  }
}

function normalizeScope(scope) {
  const raw = String(scope == null || String(scope).trim() === '' ? DEFAULT_SCOPE : scope)
    .trim()
    .toLowerCase();
  if (!SCOPE_RE.test(raw)) {
    throw Object.assign(
      new Error(`invalid task scope: ${scope} (want [a-z0-9][a-z0-9._-]{0,63})`),
      { code: 'BAD_SCOPE' }
    );
  }
  return raw;
}

/**
 * Project names become a scope when they already match, or after a light
 * sanitize (spaces and other characters → `-`). Otherwise `fleet`.
 */
function scopeFromProject(project) {
  if (project == null || String(project).trim() === '') return DEFAULT_SCOPE;
  const lower = String(project).trim().toLowerCase();
  if (SCOPE_RE.test(lower)) return lower;
  const sanitized = lower
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (SCOPE_RE.test(sanitized)) return sanitized;
  return DEFAULT_SCOPE;
}

function normalizeStatus(status, { allowEmpty = false } = {}) {
  if (status == null || status === '') {
    if (allowEmpty) return null;
    throw Object.assign(new Error('task status is required'), { code: 'BAD_STATUS' });
  }
  const s = String(status).trim().toLowerCase();
  if (!TASK_STATUSES.has(s)) {
    throw Object.assign(
      new Error(
        `invalid task status: ${status} (want open|claimed|in_progress|blocked|review|done|canceled)`
      ),
      { code: 'BAD_STATUS' }
    );
  }
  return s;
}

function normalizeTaskId(id, { required = false } = {}) {
  if (id == null || id === '' || id === true) {
    if (required) {
      throw Object.assign(new Error('task id is required'), { code: 'NO_TASK' });
    }
    return null;
  }
  const raw = String(id).trim().toLowerCase();
  if (!TASK_ID_RE.test(raw)) {
    throw Object.assign(new Error(`invalid task id: ${id} (want t- plus hex)`), { code: 'BAD_TASK' });
  }
  return raw;
}

function normalizeTitle(title) {
  const s = String(title == null ? '' : title).trim();
  if (!s) {
    throw Object.assign(new Error('task title is required'), { code: 'NO_TITLE' });
  }
  if (s.length > TITLE_MAX) {
    throw Object.assign(new Error(`task title too long (${s.length}; max ${TITLE_MAX})`), {
      code: 'TITLE_TOO_LONG',
    });
  }
  return s;
}

function normalizeBody(body) {
  if (body == null || body === true) return '';
  const s = String(body);
  if (s.length > BODY_MAX) {
    throw Object.assign(new Error(`task body too long (${s.length}; max ${BODY_MAX})`), {
      code: 'BODY_TOO_LONG',
    });
  }
  return s;
}

function normalizeLinks(links) {
  if (links == null || links === '') return [];
  const list = Array.isArray(links) ? links : String(links).split(',');
  const out = [];
  for (const item of list) {
    const s = String(item == null ? '' : item).trim();
    if (!s) continue;
    if (s.length > LINK_MAX || /[\r\n]/.test(s)) {
      throw Object.assign(new Error(`invalid task link: ${s.slice(0, 80)}`), { code: 'BAD_LINK' });
    }
    if (!out.includes(s)) out.push(s);
  }
  if (out.length > LINKS_MAX) {
    throw Object.assign(new Error(`too many task links (${out.length}; max ${LINKS_MAX})`), {
      code: 'BAD_LINK',
    });
  }
  return out;
}

function normalizeOwner(owner) {
  if (owner == null || owner === '' || owner === false) return null;
  const s = String(owner).trim();
  if (!s || s.length > 128 || /[\r\n]/.test(s)) {
    throw Object.assign(new Error(`invalid task owner: ${owner}`), { code: 'BAD_OWNER' });
  }
  return s;
}

function makeTaskId() {
  return 't-' + crypto.randomBytes(4).toString('hex');
}

function readEvents(scope, opts = {}) {
  const p = scopeLogPath(scope, opts);
  if (!fs.existsSync(p)) return [];
  let raw;
  try {
    raw = fs.readFileSync(p, 'utf8');
  } catch (_) {
    return [];
  }
  if (!raw.trim()) return [];
  const out = [];
  for (const line of raw.split(/\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch (_) {
      /* skip corrupt lines */
    }
  }
  return out;
}

function listScopeNames(opts = {}) {
  const dir = tasksDir(opts);
  if (!fs.existsSync(dir)) return [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const scope = name.slice(0, -'.jsonl'.length);
    if (!SCOPE_RE.test(scope)) continue;
    out.push(scope);
  }
  out.sort();
  return out;
}

function historyEntry(ev) {
  const row = { event: ev.event, ts: ev.ts || null };
  if (ev.by) row.by = ev.by;
  if (ev.status) row.status = ev.status;
  if (ev.owner != null) row.owner = ev.owner;
  if (ev.text) row.text = ev.text;
  if (ev.messageId) row.messageId = ev.messageId;
  if (ev.title && ev.event !== 'add') row.title = ev.title;
  return row;
}

function blankTask(ev) {
  return {
    id: ev.id,
    scope: ev.scope,
    title: ev.title || '',
    body: ev.body || '',
    status: ev.status || 'open',
    owner: ev.owner || null,
    createdBy: ev.createdBy || null,
    links: Array.isArray(ev.links) ? ev.links.slice() : [],
    createdAt: ev.ts || null,
    updatedAt: ev.ts || null,
    history: [historyEntry(ev)],
  };
}

function applyFolded(task, ev) {
  task.updatedAt = ev.ts || task.updatedAt;
  task.history.push(historyEntry(ev));
  if (ev.title != null && ev.event === 'update') task.title = ev.title;
  if (ev.body != null && (ev.event === 'update' || ev.event === 'add')) task.body = ev.body;
  if (Array.isArray(ev.links) && (ev.event === 'update' || ev.event === 'add')) {
    task.links = ev.links.slice();
  }
  if (ev.status) task.status = ev.status;
  if (Object.prototype.hasOwnProperty.call(ev, 'owner') && ev.event !== 'add') {
    task.owner = ev.owner;
  }
}

/**
 * Fold append-only events into current tasks. Unknown ids (an update before
 * add) are skipped. Later events win.
 */
function foldEvents(events) {
  const byId = new Map();
  const list = Array.isArray(events) ? events : [];
  for (const ev of list) {
    if (!ev || ev.kind !== 'task' || !ev.id || !ev.event) continue;
    if (ev.event === 'add') {
      byId.set(ev.id, blankTask(ev));
      continue;
    }
    const task = byId.get(ev.id);
    if (!task) continue;
    applyFolded(task, ev);
  }
  return [...byId.values()];
}

function appendEventUnlocked(scope, event, opts = {}) {
  const sc = normalizeScope(scope);
  const dir = tasksDir(opts);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = scopeLogPath(sc, opts);
  const line = JSON.stringify(event) + '\n';
  fs.appendFileSync(p, line, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(p, 0o600);
  } catch (_) {
    /* ignore */
  }
  return event;
}

function appendEvent(scope, event, opts = {}) {
  const sc = normalizeScope(scope);
  return withScopeLock(sc, () => appendEventUnlocked(sc, event, opts), opts);
}

function loadTaskInScope(scope, id, opts = {}) {
  const taskId = normalizeTaskId(id, { required: true });
  return foldEvents(readEvents(scope, opts)).find((t) => t.id === taskId) || null;
}

function findTaskScope(id, opts = {}) {
  const taskId = normalizeTaskId(id, { required: true });
  for (const scope of listScopeNames(opts)) {
    if (loadTaskInScope(scope, taskId, opts)) return scope;
  }
  throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
}

function indexSessions(sessions) {
  const byId = new Map();
  for (const s of sessions || []) {
    if (s && s.id) byId.set(String(s.id), s);
  }
  return byId;
}

function senderIsOwnerTeamMaster(senderId, ownerId, sessions) {
  if (!senderId || !ownerId) return false;
  const byId = indexSessions(sessions);
  const owner = byId.get(String(ownerId));
  if (!owner || !owner.parent) return false;
  return String(owner.parent) === String(senderId);
}

function assertSenderMayHandoff(task, fromId, sessions) {
  const from = String(fromId);
  if (task.owner === from) return;
  if (!task.owner && task.createdBy === from) return;
  if (senderIsOwnerTeamMaster(from, task.owner, sessions)) return;
  throw Object.assign(new Error('handoff not allowed for this sender'), { code: 'NOT_ALLOWED' });
}

function assertSenderMayDone(task, fromId, sessions) {
  if (fromId == null || fromId === '') return;
  const from = String(fromId);
  if (task.owner === from) return;
  if (task.createdBy === from) return;
  if (senderIsOwnerTeamMaster(from, task.owner, sessions)) return;
  throw Object.assign(new Error('done not allowed for this sender'), { code: 'NOT_ALLOWED' });
}

function tasksInScope(scope, opts = {}) {
  return foldEvents(readEvents(scope, opts));
}

function findTask(id, opts = {}) {
  const taskId = normalizeTaskId(id, { required: true });
  const hits = [];
  for (const scope of listScopeNames(opts)) {
    const task = tasksInScope(scope, opts).find((t) => t.id === taskId);
    if (task) hits.push(task);
  }
  if (hits.length === 0) {
    throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
  }
  if (hits.length > 1) {
    throw Object.assign(new Error(`task id is ambiguous: ${taskId}`), { code: 'AMBIGUOUS_TASK' });
  }
  return hits[0];
}

function listTasks(opts = {}) {
  const scopes = opts.scope != null && opts.scope !== '' ? [normalizeScope(opts.scope)] : listScopeNames(opts);
  const status = opts.status != null && opts.status !== '' ? normalizeStatus(opts.status) : null;
  const owner = opts.owner != null && opts.owner !== '' ? normalizeOwner(opts.owner) : null;
  const out = [];
  for (const scope of scopes) {
    for (const task of tasksInScope(scope, opts)) {
      if (status && task.status !== status) continue;
      if (owner && task.owner !== owner) continue;
      out.push(task);
    }
  }
  out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
  return out;
}

function baseEvent(scope, id, event, by) {
  return {
    kind: 'task',
    event,
    id,
    scope,
    ts: nowIso(),
    ...(by ? { by } : {}),
  };
}

function addTask(input = {}, opts = {}) {
  const scope = input.scope != null && input.scope !== '' ? normalizeScope(input.scope) : DEFAULT_SCOPE;
  const title = normalizeTitle(input.title);
  const body = normalizeBody(input.body);
  const links = normalizeLinks(input.links);
  const owner = normalizeOwner(input.owner);
  const createdBy = normalizeOwner(input.createdBy);
  const status = owner ? 'claimed' : 'open';
  const id = makeTaskId();
  const event = {
    ...baseEvent(scope, id, 'add', createdBy),
    title,
    body,
    status,
    owner,
    createdBy,
    links,
  };
  if (opts.dryRun || input.dryRun) {
    return { ok: true, dryRun: true, task: foldEvents([event])[0] };
  }
  appendEvent(scope, event, opts);
  return { ok: true, task: tasksInScope(scope, opts).find((t) => t.id === id) };
}

function assertOpen(task, action) {
  if (CLOSED_STATUSES.has(task.status)) {
    throw Object.assign(
      new Error(`task ${task.id} is ${task.status}; cannot ${action}`),
      { code: 'TASK_CLOSED' }
    );
  }
}

function updateTask(id, patch = {}, opts = {}) {
  const scope = findTaskScope(id, opts);
  const taskId = normalizeTaskId(id, { required: true });
  return withScopeLock(scope, () => {
    const existing = loadTaskInScope(scope, taskId, opts);
    if (!existing) {
      throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
    }
    assertOpen(existing, 'update');
    const by = normalizeOwner(patch.by || opts.by);
    const next = { ...baseEvent(existing.scope, existing.id, 'update', by) };
    let changed = false;
    if (patch.title != null && patch.title !== true) {
      next.title = normalizeTitle(patch.title);
      changed = true;
    }
    if (patch.body != null && patch.body !== true) {
      next.body = normalizeBody(patch.body);
      changed = true;
    }
    if (patch.status != null && patch.status !== true && patch.status !== '') {
      next.status = normalizeStatus(patch.status);
      changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'owner')) {
      next.owner = normalizeOwner(patch.owner);
      changed = true;
    }
    if (patch.links != null && patch.links !== true) {
      next.links = normalizeLinks(patch.links);
      changed = true;
    }
    if (!changed) {
      throw Object.assign(new Error('task update needs title, body, status, owner, or links'), {
        code: 'NO_FIELDS',
      });
    }
    const sessions = opts.sessions || [];
    if (next.status === 'done') {
      assertSenderMayDone(existing, by, sessions);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'owner')) {
      const newOwner = next.owner;
      const oldOwner = existing.owner;
      const ownerChanged =
        oldOwner == null ? newOwner != null : String(oldOwner) !== String(newOwner ?? '');
      if (ownerChanged && by != null) {
        const isSelfClaim = !oldOwner && newOwner === by;
        if (!isSelfClaim) {
          assertSenderMayHandoff(existing, by, sessions);
        }
      }
    }
    if (opts.dryRun || patch.dryRun) {
      const preview = foldEvents([...readEvents(scope, opts), next]).find((t) => t.id === existing.id);
      return { ok: true, dryRun: true, task: preview };
    }
    appendEventUnlocked(scope, next, opts);
    return { ok: true, task: loadTaskInScope(scope, taskId, opts) };
  }, opts);
}

function claimTask(id, owner, opts = {}) {
  const who = normalizeOwner(owner);
  if (!who) {
    throw Object.assign(new Error('claim needs an owner session (--as or AGENTFLEET_SESSION)'), {
      code: 'NO_ACTOR',
    });
  }
  const scope = findTaskScope(id, opts);
  const taskId = normalizeTaskId(id, { required: true });
  return withScopeLock(scope, () => {
    const existing = loadTaskInScope(scope, taskId, opts);
    if (!existing) {
      throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
    }
    if (existing.status === 'done' || existing.status === 'canceled') {
      throw Object.assign(new Error(`task ${existing.id} is ${existing.status}; cannot claim`), {
        code: 'TASK_CLOSED',
      });
    }
    if (existing.owner === who && (existing.status === 'claimed' || existing.status === 'in_progress')) {
      return { ok: true, unchanged: true, task: existing };
    }
    if (existing.owner && existing.owner !== who && !opts.force) {
      throw Object.assign(
        new Error(`task ${existing.id} is owned by ${existing.owner} (pass --force to take it)`),
        { code: 'NOT_OWNER' }
      );
    }
    const event = {
      ...baseEvent(existing.scope, existing.id, 'claim', who),
      owner: who,
      status: 'claimed',
    };
    if (opts.dryRun) {
      const preview = foldEvents([...readEvents(scope, opts), event]).find((t) => t.id === existing.id);
      return { ok: true, dryRun: true, task: preview };
    }
    appendEventUnlocked(scope, event, opts);
    return { ok: true, task: loadTaskInScope(scope, taskId, opts) };
  }, opts);
}

function doneTask(id, by, opts = {}) {
  const who = by != null && by !== '' ? normalizeOwner(by) : null;
  if (!who && !opts.allowHuman) {
    throw Object.assign(new Error('done needs an acting session (--as or AGENTFLEET_SESSION)'), {
      code: 'NO_ACTOR',
    });
  }
  const scope = findTaskScope(id, opts);
  const taskId = normalizeTaskId(id, { required: true });
  const sessions = opts.sessions || [];
  return withScopeLock(scope, () => {
    const existing = loadTaskInScope(scope, taskId, opts);
    if (!existing) {
      throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
    }
    if (existing.status === 'canceled') {
      throw Object.assign(new Error(`task ${existing.id} is canceled; cannot mark done`), {
        code: 'TASK_CLOSED',
      });
    }
    if (existing.status === 'done') {
      return { ok: true, unchanged: true, task: existing };
    }
    assertSenderMayDone(existing, who, sessions);
    const event = {
      ...baseEvent(existing.scope, existing.id, 'done', who),
      status: 'done',
      owner: existing.owner,
    };
    if (opts.dryRun) {
      const preview = foldEvents([...readEvents(scope, opts), event]).find((t) => t.id === existing.id);
      return { ok: true, dryRun: true, task: preview };
    }
    appendEventUnlocked(scope, event, opts);
    return { ok: true, task: loadTaskInScope(scope, taskId, opts) };
  }, opts);
}

/**
 * Validate that a coordination message may reference this task.
 * Does not write. Handoff requires a single direct recipient.
 */
function assertMessageEffect({ taskId, type, recipients, mode, fromId } = {}, opts = {}) {
  const id = normalizeTaskId(taskId, { required: true });
  const task = findTask(id, opts);
  const sessions = opts.sessions || [];
  if (type === 'handoff') {
    const one = Array.isArray(recipients) && recipients.length === 1 ? recipients[0] : null;
    if (!one || !HANDOFF_MODES.has(mode)) {
      throw Object.assign(
        new Error(
          'handoff needs one session (--to <id|title|master>), not a channel or all-siblings'
        ),
        { code: 'BAD_HANDOFF' }
      );
    }
    if (CLOSED_STATUSES.has(task.status)) {
      throw Object.assign(new Error(`task ${task.id} is ${task.status}; cannot hand off`), {
        code: 'TASK_CLOSED',
      });
    }
    if (!fromId) {
      throw Object.assign(new Error('handoff needs a sender session'), { code: 'NO_FROM' });
    }
    assertSenderMayHandoff(task, fromId, sessions);
  } else if (type === 'blocked' || type === 'review_request') {
    if (CLOSED_STATUSES.has(task.status)) {
      throw Object.assign(new Error(`task ${task.id} is ${task.status}; cannot mark ${type}`), {
        code: 'TASK_CLOSED',
      });
    }
  } else if (type === 'done') {
    if (task.status === 'canceled') {
      throw Object.assign(new Error(`task ${task.id} is canceled; cannot mark done`), {
        code: 'TASK_CLOSED',
      });
    }
    assertSenderMayDone(task, fromId, sessions);
  }
  return task;
}

function messageEffectEvent({ task, type, fromId, recipients, text, messageId }) {
  const by = fromId || null;
  const base = baseEvent(task.scope, task.id, type, by);
  base.messageId = messageId || null;
  if (text) base.text = String(text).slice(0, 500);
  if (type === 'handoff') {
    const owner = recipients && recipients[0] ? recipients[0].id : null;
    return { ...base, event: 'handoff', owner, status: 'claimed' };
  }
  if (type === 'blocked') return { ...base, event: 'blocked', status: 'blocked' };
  if (type === 'review_request') return { ...base, event: 'review_request', status: 'review' };
  if (type === 'done') {
    if (task.status === 'done') return null;
    return { ...base, event: 'done', status: 'done', owner: task.owner };
  }
  if (type === 'status') return { ...base, event: 'status' };
  return { ...base, event: 'note' };
}

/**
 * Record a message against a task and, for handoff / blocked / review_request
 * / done, move status and (for handoff) owner. `status` and plain notes only
 * append history.
 */
function applyMessageEffect(input = {}, opts = {}) {
  const taskId = normalizeTaskId(input.taskId, { required: true });
  const scope = findTaskScope(taskId, opts);
  return withScopeLock(scope, () => {
    const task = loadTaskInScope(scope, taskId, opts);
    if (!task) {
      throw Object.assign(new Error(`task not found: ${taskId}`), { code: 'NO_TASK' });
    }
    assertMessageEffect({ ...input, taskId }, opts);
    const fresh = loadTaskInScope(scope, taskId, opts);
    const event = messageEffectEvent({
      task: fresh,
      type: input.type,
      fromId: input.fromId,
      recipients: input.recipients,
      text: input.text,
      messageId: input.messageId,
    });
    if (!event) return { ok: true, unchanged: true, task: fresh };
    if (opts.dryRun || input.dryRun) {
      const preview = foldEvents([...readEvents(scope, opts), event]).find((t) => t.id === taskId);
      return { ok: true, dryRun: true, task: preview };
    }
    appendEventUnlocked(scope, event, opts);
    return { ok: true, task: loadTaskInScope(scope, taskId, opts) };
  }, opts);
}

module.exports = {
  TASK_STATUSES,
  CLOSED_STATUSES,
  DEFAULT_SCOPE,
  HANDOFF_MODES,
  tasksDir,
  scopeLogPath,
  normalizeScope,
  scopeFromProject,
  normalizeStatus,
  normalizeTaskId,
  normalizeTitle,
  normalizeBody,
  normalizeLinks,
  foldEvents,
  readEvents,
  listScopeNames,
  listTasks,
  findTask,
  addTask,
  updateTask,
  claimTask,
  doneTask,
  assertMessageEffect,
  assertSenderMayHandoff,
  assertSenderMayDone,
  applyMessageEffect,
  findTaskScope,
};
