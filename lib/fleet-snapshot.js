'use strict';

/**
 * Fleet snapshot: sessions, projects, loops, memory docs and history in one
 * read model. Shared by the dashboard (render + server) and the live view
 * collector, so neither needs the other.
 */

const fs = require('fs');
const path = require('path');
const displayStateLib = require('./display-state');
const herdr = require('./herdr');
const memory = require('./memory');
const orchestrate = require('./orchestrate');
const projectLib = require('./project');
const registry = require('./registry');
const loopContainer = require('./loop-container');
const taskCompletions = require('./task-completions');
const turns = require('./turns');
const agentDocs = require('./agent-docs');
const runHistory = require('./run-history');
const messagesLib = require('./messages');
const loopLib = require('./loop');
const { nowIso } = require('./util');

/**
 * Session usage summary plus Copilot credits from per-call records when the
 * stored summary has none (read-only; see making-of.withPerCallCredits).
 */
function withRecordedCredits(summary, sessionId, opts = {}) {
  try {
    return require('./making-of').withPerCallCredits(summary, sessionId, opts);
  } catch (_) {
    return summary;
  }
}

/** Resolve a fleet home from dashboard opts without mutating process.env. */
function resolveDashboardHome(opts = {}) {
  if (opts.home) return opts.home;
  if (opts.fleetHome) return opts.fleetHome;
  if (opts.env) {
    try {
      return require('./util').fleetDirFromEnv(opts.env);
    } catch (_) {
      /* fall through */
    }
  }
  return null;
}

const DASHBOARD_TZ = 'America/New_York';
const RECENT_MS = 5 * 60 * 1000;
const ACTIVE_PROJECT_MS = 24 * 60 * 60 * 1000;
const EVENTS_MAX = 40;
const MEMORY_DOCUMENT_BYTES = 32 * 1024;
const MEMORY_STATUS_NOTES = 10;
const HISTORY_SORTS = new Set(['recent', 'created', 'name', 'project']);

/**
 * Fallback shape when no sessions are available. Live payloads use
 * messagesLib.collectDashboardMessages (issue #2).
 */
const MESSAGES_HOOK = Object.freeze({
  deferred: false,
  issue: 2,
  reason: null,
  items: Object.freeze([]),
});

const DISPLAY_STATES = new Set(['running', 'idle', 'done', 'failed']);

/** Soft per-line budget for graph node labels (two lines before ellipsis). */
const SESSION_NODE_LABEL_LINE = 26;
const SESSION_NODE_LABEL_LINES = 2;
/** Backward-compatible single-line cap used by ellipsizeAtWord callers/tests. */
const SESSION_NODE_LABEL_MAX = SESSION_NODE_LABEL_LINE * SESSION_NODE_LABEL_LINES;

/**
 * Prefer the human session title (same as History). Fall back to a readable
 * form of the id. Truncate at a word/hyphen boundary with a trailing ellipsis
 * — never mid-word `pla-funne...29c501` slices.
 */
function ellipsizeAtWord(text, max) {
  const value = String(text == null ? '' : text).trim();
  const limit = Number.isFinite(max) && max > 1 ? Math.floor(max) : SESSION_NODE_LABEL_LINE;
  if (value.length <= limit) return value;
  const slice = value.slice(0, Math.max(1, limit - 1));
  const brk = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('-'), slice.lastIndexOf('_'));
  const minBrk = Math.floor(limit * 0.45);
  let keep = brk >= minBrk ? slice.slice(0, brk) : slice;
  keep = keep.replace(/[-\s_]+$/, '');
  if (!keep) keep = slice;
  return keep + '…';
}

/**
 * Wrap a long title/id onto up to SESSION_NODE_LABEL_LINES lines at word /
 * hyphen / underscore boundaries. Ellipsis only when text exceeds both lines.
 * Returns a single string with `\n` between lines (SVG renderers split on that).
 */
function wrapSessionNodeLabel(text, lineMax, maxLines) {
  const value = String(text == null ? '' : text).trim();
  const per = Number.isFinite(lineMax) && lineMax > 1 ? Math.floor(lineMax) : SESSION_NODE_LABEL_LINE;
  const linesMax =
    Number.isFinite(maxLines) && maxLines > 0 ? Math.floor(maxLines) : SESSION_NODE_LABEL_LINES;
  if (!value) return '';
  if (value.length <= per) return value;

  const lines = [];
  let rest = value;
  while (rest && lines.length < linesMax) {
    if (rest.length <= per) {
      lines.push(rest);
      rest = '';
      break;
    }
    const lastLine = lines.length === linesMax - 1;
    if (lastLine) {
      lines.push(ellipsizeAtWord(rest, per));
      rest = '';
      break;
    }
    const slice = rest.slice(0, per);
    const brk = Math.max(slice.lastIndexOf(' '), slice.lastIndexOf('-'), slice.lastIndexOf('_'));
    const minBrk = Math.floor(per * 0.4);
    let take;
    if (brk >= minBrk) {
      // Keep trailing '-' / '_' on this line; drop a trailing space.
      if (slice[brk] === ' ') {
        take = slice.slice(0, brk);
        rest = rest.slice(brk + 1);
      } else {
        take = slice.slice(0, brk + 1);
        rest = rest.slice(brk + 1);
      }
    } else {
      take = slice;
      rest = rest.slice(take.length);
    }
    if (!take) take = slice;
    lines.push(take);
  }
  return lines.join('\n');
}

function sessionNodeLabel(sessionOrId) {
  const s = sessionOrId && typeof sessionOrId === 'object' ? sessionOrId : { id: sessionOrId };
  const title = String(s.title || '').trim();
  if (title) return wrapSessionNodeLabel(title, SESSION_NODE_LABEL_LINE, SESSION_NODE_LABEL_LINES);
  return wrapSessionNodeLabel(String(s.id || ''), SESSION_NODE_LABEL_LINE, SESSION_NODE_LABEL_LINES);
}

/**
 * Format a timestamp for the snapshot header in America/New_York (ET).
 * Host TZ independent. Returns "" if the input is not a valid date.
 * Example: 2026-11-16T00:52:17.000Z → "2026-11-15 19:52:17 ET"
 * @param {string|number|Date} input
 * @param {string} [timeZone]
 * @returns {string}
 */
function formatSnapshotStamp(input, timeZone = DASHBOARD_TZ) {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  const pad = (value) => String(value).padStart(2, '0');
  return `${get('year')}-${pad(get('month'))}-${pad(get('day'))} ${pad(get('hour'))}:${pad(get('minute'))}:${pad(get('second'))} ET`;
}

function parseTimeMs(iso) {
  if (iso == null || iso === '') return null;
  const t = Date.parse(String(iso));
  return Number.isFinite(t) ? t : null;
}

const deriveDisplayState = displayStateLib.deriveDisplayState;
const enrichmentForSession = displayStateLib.enrichmentForSession;

function sessionInputState(session, enrichment, previous = {}, now = Date.now()) {
  const checkpoint = {
    lastSendAt: session.lastSendAt || null,
    runStartedAt: session.runStartedAt || null,
  };
  const reset = { seenWorking: false, idleTicks: 0, working: false, completed: false };
  if (session.status === 'done' || session.status === 'paused') {
    return { ...checkpoint, ...reset, awaitingInput: false };
  }
  const runtime = enrichment && enrichment.runtime;
  if (runtime === 'running') {
    const sameRun = previous.lastSendAt === checkpoint.lastSendAt &&
      previous.runStartedAt === checkpoint.runStartedAt;
    const agentState = orchestrate.agentStateFromHerdr(enrichment);
    const transition = orchestrate.detectWaitingTransition({
      ...(sameRun ? previous : reset),
      agentState,
      lastSendAt: checkpoint.lastSendAt,
      sendGraceMs: orchestrate.resolveSendGraceMs(),
      now,
    });
    const completed = transition.hint === 'waiting' &&
      (agentState === 'done' || (agentState === 'idle' && sameRun && previous.completed === true));
    return {
      ...checkpoint, ...transition,
      working: agentState === 'working', completed,
      awaitingInput: !completed && transition.hint === 'waiting',
    };
  }
  return {
    ...checkpoint, ...reset,
    awaitingInput: !['shell', 'exited', 'missing'].includes(runtime) && session.workerStatus === 'waiting',
  };
}

/**
 * Preserve force-sim positions across SSE state updates.
 * Pure: merges mutable fields onto existing nodes; marks whether the node-id set changed
 * (caller should reheat / rebuild layout only when `nodeSetChanged` is true).
 *
 * @param {{ nodes?: object[], links?: object[], w?: number, h?: number, cx?: number, cy?: number, alpha?: number }|null} prevSim
 * @param {{ nodes: object[], links: object[], w: number, h: number, cx: number, cy: number }} nextBuilt
 * @param {{ reheatAlpha?: number, preserveAlpha?: boolean }} [opts]
 * @returns {{ nodes: object[], links: object[], w: number, h: number, cx: number, cy: number, alpha: number, nodeSetChanged: boolean }}
 */
function mergeSimPreserve(prevSim, nextBuilt, opts = {}) {
  const nextNodes = Array.isArray(nextBuilt && nextBuilt.nodes) ? nextBuilt.nodes : [];
  const nextLinks = Array.isArray(nextBuilt && nextBuilt.links) ? nextBuilt.links : [];
  const prevNodes = prevSim && Array.isArray(prevSim.nodes) ? prevSim.nodes : [];
  const prevById = new Map();
  for (const n of prevNodes) {
    if (n && n.id != null) prevById.set(n.id, n);
  }
  const prevIds = new Set(prevById.keys());
  const nextIds = new Set(nextNodes.map((n) => n && n.id).filter((id) => id != null));
  let nodeSetChanged = prevIds.size !== nextIds.size;
  if (!nodeSetChanged) {
    for (const id of nextIds) {
      if (!prevIds.has(id)) {
        nodeSetChanged = true;
        break;
      }
    }
  }

  const nodes = nextNodes.map((n) => {
    const prev = prevById.get(n.id);
    if (!prev) return n;
    return {
      ...n,
      x: prev.x,
      y: prev.y,
      vx: prev.vx != null ? prev.vx : 0,
      vy: prev.vy != null ? prev.vy : 0,
      fixed: prev.fixed != null ? prev.fixed : n.fixed,
    };
  });

  const byId = new Map();
  for (const n of nodes) byId.set(n.id, n);
  const links = nextLinks
    .map((l) => {
      const source = typeof l.source === 'object' && l.source ? l.source : byId.get(l.source);
      const target = typeof l.target === 'object' && l.target ? l.target : byId.get(l.target);
      // Prefer merged node objects when link already holds object refs from a rebuild
      const src = source && source.id != null && byId.has(source.id) ? byId.get(source.id) : source;
      const tgt = target && target.id != null && byId.has(target.id) ? byId.get(target.id) : target;
      if (!src || !tgt) return null;
      return {
        source: src,
        target: tgt,
        kind: l.kind,
        recent: l.recent,
      };
    })
    .filter(Boolean);

  let alpha;
  if (opts.preserveAlpha && prevSim && typeof prevSim.alpha === 'number' && !nodeSetChanged) {
    alpha = prevSim.alpha;
  } else if (nodeSetChanged || !prevSim) {
    alpha = opts.reheatAlpha != null ? opts.reheatAlpha : 1;
  } else {
    alpha = typeof prevSim.alpha === 'number' ? prevSim.alpha : 1;
  }

  return {
    nodes,
    links,
    w: nextBuilt.w,
    h: nextBuilt.h,
    cx: nextBuilt.cx,
    cy: nextBuilt.cy,
    alpha,
    nodeSetChanged,
  };
}

function sessionActivityMs(session) {
  const times = [
    parseTimeMs(session && session.lastUsed),
    parseTimeMs(session && session.lastRunAt),
    parseTimeMs(session && session.created),
  ].filter((t) => t != null);
  return times.length ? Math.max(...times) : null;
}

function memoryRecordActivityMs(rec) {
  const times = [
    parseTimeMs(rec && rec.lastUsed),
    parseTimeMs(rec && rec.end),
    parseTimeMs(rec && rec.start),
  ].filter((t) => t != null);
  return times.length ? Math.max(...times) : null;
}

function bucketIndex(ms, startMs, bucketMs, count) {
  if (ms == null || !Number.isFinite(ms)) return -1;
  const i = Math.floor((ms - startMs) / bucketMs);
  if (i < 0 || i >= count) return -1;
  return i;
}

function buildSparkline(timestamps, nowMs, windowMs, buckets) {
  const series = new Array(buckets).fill(0);
  const startMs = nowMs - windowMs;
  const bucketMs = windowMs / buckets;
  for (const ms of timestamps) {
    const i = bucketIndex(ms, startMs, bucketMs, buckets);
    if (i >= 0) series[i] += 1;
  }
  return series;
}

function pushEvent(events, ev) {
  if (!ev || !ev.at) return;
  events.push(ev);
}

/**
 * Pure aggregation. Does not read HOME / registry / Herdr.
 *
 * @param {{
 *   sessions?: object[],
 *   memoryRecords?: object[],
 *   memoryProjects?: object[],
 *   memoryErrors?: string[],
 *   memoryConfigured?: boolean,
 *   enrichmentById?: Record<string, object>,
 *   sessionActivityById?: Record<string, object>,
 *   completionsById?: Record<string, object>,
 *   completionErrors?: string[],
 *   captureCompletions?: boolean,
 *   now?: string|number|Date,
 *   isAlive?: (pid: number) => boolean,
 *   projectCache?: object,
 *   projectMetaById?: Record<string, object>,
 * }} input
 */
function aggregateDashboard(input = {}) {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const memoryRecords = Array.isArray(input.memoryRecords) ? input.memoryRecords : [];
  const memoryProjects = Array.isArray(input.memoryProjects) ? input.memoryProjects : [];
  const projectMetaById =
    input.projectMetaById && typeof input.projectMetaById === 'object'
      ? input.projectMetaById
      : {};
  const enrichmentById = input.enrichmentById && typeof input.enrichmentById === 'object'
    ? input.enrichmentById
    : {};
  const isAlive = input.isAlive;
  const cache = input.projectCache || projectLib.createLookupCache();
  const nowDate =
    input.now instanceof Date
      ? input.now
      : input.now != null
        ? new Date(input.now)
        : new Date();
  const nowMs = nowDate.getTime();
  const generatedAt =
    typeof input.now === 'string' && Number.isFinite(Date.parse(input.now))
      ? String(input.now)
      : nowDate.toISOString();

  const byId = new Map();
  const childrenByParent = new Map();
  for (const s of sessions) {
    if (!s || !s.id) continue;
    byId.set(s.id, s);
    if (s.parent) {
      if (!childrenByParent.has(s.parent)) childrenByParent.set(s.parent, []);
      childrenByParent.get(s.parent).push(s.id);
    }
  }

  const projectMap = new Map(); // name → { name, sessions: [], displayStates, lastActivity }
  const sessionViews = [];
  const links = [];
  const activityTimes = [];
  const events = [];

  function ensureProject(name) {
    const key = name || projectLib.ADHOC_NAME;
    if (!projectMap.has(key)) {
      const meta = projectMetaById[key] || null;
      projectMap.set(key, {
        name: key,
        sessionIds: [],
        displayStates: [],
        lastActivity: null,
        fromMemoryOnly: true,
        repositories: meta ? meta.repositories || [] : [],
        relationships: meta ? meta.relationships || [] : [],
        metaProblems: meta ? meta.problems || [] : [],
        displayName: meta && meta.name ? meta.name : null,
      });
    }
    return projectMap.get(key);
  }

  // Ensure mapped memory projects appear even with zero sessions.
  for (const id of Object.keys(projectMetaById)) {
    ensureProject(id);
  }

  const loopRoots = currentLoopRoots(input.loopRootActivityById);
  const resolveProject = (s) => projectLib.resolveProjectName(s, { cache }) || projectLib.ADHOC_NAME;

  for (const s of sessions) {
    if (!s || !s.id) continue;
    const project = resolveProject(s);
    const enrichment = enrichmentForSession(s, enrichmentById);
    let displayState = deriveDisplayState(s, enrichment, { isAlive });
    const activity = input.sessionActivityById?.[s.id] || sessionInputState(s, enrichment, {}, nowMs);
    let activityState = displayState;
    if (displayState === 'done') activityState = 'completed';
    else if (displayState !== 'failed' && s.status !== 'paused') {
      if (activity.working) activityState = 'working';
      else if (activity.completed) activityState = 'completed';
      else if (activity.awaitingInput) activityState = 'waiting';
      else if (displayStateLib.isPidAlive(s.runPid, isAlive)) {
        // Live engine pid (headless) → working even when OSC status is absent (Cursor).
        activityState = 'working';
      } else if (s.workerStatus === 'done' && displayState !== 'running') {
        activityState = 'completed';
      } else if (displayState === 'running') {
        activityState = 'working';
      } else {
        // Live Herdr pane (runtime running/shell) without working signal → idle,
        // matching Herdr's Agents panel — not the Running card.
        activityState = 'idle';
      }
    }
    // Loop-root master: derive Working/Waiting/Done from live loop state (its
    // registry lastUsed never moves while children run).
    const loopRootAct =
      input.loopRootActivityById && input.loopRootActivityById[s.id]
        ? input.loopRootActivityById[s.id]
        : null;
    if (loopRootAct && !s.archived && s.status !== 'paused') {
      const liveWorking =
        activityState === 'working' || displayStateLib.isPidAlive(s.runPid, isAlive);
      if (!liveWorking) {
        if (loopRootAct.displayState) displayState = loopRootAct.displayState;
        if (loopRootAct.activityState) activityState = loopRootAct.activityState;
      }
    } else {
      // Loop worker sessions stay registry-active after their phase ends; use the
      // loop's recorded phase/loop outcome unless the session is live right now.
      const loopOutcome = input.loopSessionOutcomes ? input.loopSessionOutcomes[s.id] : null;
      if (
        loopOutcome &&
        !s.archived &&
        s.status !== 'paused' &&
        displayState === 'idle' &&
        activityState !== 'working' &&
        activityState !== 'waiting'
      ) {
        if (loopOutcome === 'failed') {
          displayState = 'failed';
          activityState = 'failed';
        } else if (loopOutcome === 'completed' || loopOutcome === 'passed') {
          displayState = 'done';
          activityState = 'completed';
        } else if (loopOutcome === 'working' || loopOutcome === 'running') {
          displayState = 'running';
          activityState = 'working';
        } else if (loopOutcome === 'waiting') {
          displayState = 'idle';
          activityState = 'waiting';
        }
      }
    }
    // An earlier start of a loop whose state now points at another root: it
    // nests under the current root and reads as finished, not as a stray idle runner.
    const loopName = loopContainer.isLoopContainer(s) ? loopContainer.loopNameOf(s) : null;
    const currentRootId = loopName ? loopRoots.byLoop.get(loopName) : null;
    const previousRun = Boolean(
      currentRootId &&
        currentRootId !== s.id &&
        byId.has(currentRootId) &&
        resolveProject(byId.get(currentRootId)) === project
    );
    if (previousRun && !s.archived && activityState !== 'working' && activityState !== 'waiting') {
      displayState = 'done';
      activityState = 'completed';
    }
    const viewParent = previousRun ? currentRootId : s.parent || null;
    const phaseRef = loopRoots.phaseBySession.get(s.id) || null;
    const awaitingInput = activityState === 'waiting';
    let activityMs = sessionActivityMs(s);
    if (loopRootAct && loopRootAct.lastActivityAt) {
      const loopMs = parseTimeMs(loopRootAct.lastActivityAt);
      if (loopMs != null && (activityMs == null || loopMs > activityMs)) {
        activityMs = loopMs;
      }
    }
    const recent = activityMs != null && nowMs - activityMs <= RECENT_MS;
    const children = childrenByParent.get(s.id) || [];
    const completion = input.completionsById?.[s.id] || null;

    if (activityMs != null && !s.archived) activityTimes.push(activityMs);

    const proj = ensureProject(project);
    // Archived sessions stay in sessionViews/history for the Show-archived toggle,
    // but do not inflate Active / running roll-ups.
    if (!s.archived) {
      proj.fromMemoryOnly = false;
      proj.sessionIds.push(s.id);
      proj.displayStates.push(displayState);
      if (completion && (!proj.completion || completion.at >= proj.completion.at)) {
        proj.completion = completion;
      }
      if (activityMs != null && (proj.lastActivity == null || activityMs > proj.lastActivity)) {
        proj.lastActivity = activityMs;
      }
    } else if (proj.sessionIds.length === 0 && !proj.fromMemoryOnly) {
      // Keep the project hub visible when only archived members remain.
      proj.fromMemoryOnly = false;
    }

    sessionViews.push({
      id: s.id,
      nodeLabel: memory.redactSensitive(
        sessionNodeLabel(s) + (previousRun ? `\n${PREVIOUS_RUN_LABEL}` : '')
      ),
      title: memory.redactSensitive(s.title || s.id),
      project,
      engine: s.engine || 'cursor',
      loopName,
      previousRun,
      runLabel: previousRun ? PREVIOUS_RUN_LABEL : null,
      loopPhases: loopRootAct && Array.isArray(loopRootAct.phases)
        ? loopRootAct.phases.map((p) => loopPhaseView(p, s.id, loopRootAct))
        : null,
      loopPhaseId: phaseRef ? phaseRef.id : null,
      loopPhaseIndex: phaseRef ? phaseRef.index : null,
      status: s.status || 'done',
      archived: Boolean(s.archived),
      archivedAt: s.archivedAt || null,
      displayState,
      activityState,
      completion,
      awaitingInput,
      cwd: s.cwd ? memory.redactSensitive(s.cwd) : null,
      model: s.model || null,
      notes: s.notes ? memory.redactSensitive(s.notes) : null,
      role: s.role || null,
      parent: viewParent,
      registryParent: s.parent || null,
      workerStatus: s.workerStatus || null,
      created: s.created || null,
      lastUsed:
        (loopRootAct && loopRootAct.lastActivityAt) || s.lastUsed || null,
      lastRunAt: s.lastRunAt || null,
      lastExit: s.lastExit != null ? s.lastExit : null,
      lastError: s.lastError ? memory.redactSensitive(s.lastError) : null,
      runPid: s.runPid != null ? s.runPid : null,
      headlessRunning: displayStateLib.isPidAlive(s.runPid, isAlive),
      runStartedAt: s.runStartedAt || null,
      herdr: enrichment
        ? {
            runtime: herdr.displayRuntime(enrichment.runtime),
            address: enrichment.address || null,
            name: enrichment.name || null,
            exitCode: enrichment.exitCode != null ? enrichment.exitCode : null,
            status: enrichment.status != null ? enrichment.status : null,
            checkedAt: enrichment.checkedAt || null,
          }
        : s.herdr && typeof s.herdr === 'object'
          ? {
              runtime: herdr.displayRuntime(s.herdr.runtime),
              address: s.herdr.address || null,
              name: s.herdr.name || null,
              exitCode: s.herdr.exitCode != null ? s.herdr.exitCode : null,
              status: s.herdr.status != null ? s.herdr.status : null,
              checkedAt: s.herdr.checkedAt || null,
            }
          : null,
      children,
      recent,
    });

    if (completion) {
      pushEvent(events, {
        at: completion.at, type: 'task-complete', sessionId: s.id,
        title: s.title || s.id, project, text: `Task Complete · ${s.title || s.id}`,
      });
    }
    if (viewParent && viewParent !== s.id && byId.has(viewParent)) {
      links.push({ from: viewParent, to: s.id, kind: previousRun ? 'previous-run' : 'parent' });
    } else {
      links.push({ from: `project:${project}`, to: s.id, kind: 'project' });
    }
    const phaseViews = sessionViews[sessionViews.length - 1].loopPhases || [];
    for (const phase of phaseViews) {
      if (phase.noAgent) links.push({ from: s.id, to: phase.nodeId, kind: 'loop-phase' });
    }

    if (s.created) {
      pushEvent(events, {
        at: s.created,
        type: 'created',
        sessionId: s.id,
        title: s.title || s.id,
        project,
        text: `created · ${s.title || s.id}`,
      });
    }
    if (s.lastRunAt) {
      pushEvent(events, {
        at: s.lastRunAt,
        type: 'run',
        sessionId: s.id,
        title: s.title || s.id,
        project,
        text: `run · ${s.title || s.id}`,
      });
    }
    if (s.lastUsed && s.lastUsed !== s.created && s.lastUsed !== s.lastRunAt) {
      pushEvent(events, {
        at: s.lastUsed,
        type: 'used',
        sessionId: s.id,
        title: s.title || s.id,
        project,
        text: `active · ${s.title || s.id}`,
      });
    }
    if (displayState === 'failed' && (s.lastError || s.lastExit != null)) {
      const when = s.lastUsed || s.lastRunAt || s.created || generatedAt;
      pushEvent(events, {
        at: when,
        type: 'failed',
        sessionId: s.id,
        title: s.title || s.id,
        project,
        text:
          'failed · ' +
          (s.title || s.id) +
          (s.lastExit != null ? ' (exit ' + s.lastExit + ')' : ''),
      });
    } else if (s.status === 'done' && (s.lastUsed || s.lastRunAt)) {
      pushEvent(events, {
        at: s.lastUsed || s.lastRunAt,
        type: 'done',
        sessionId: s.id,
        title: s.title || s.id,
        project,
        text: `done · ${s.title || s.id}`,
      });
    }
  }

  applyLoopGroupStates(sessionViews);

  for (const rec of memoryRecords) {
    if (!rec) continue;
    const project =
      projectLib.canonicalProjectName(
        (rec.project && String(rec.project).trim()) || projectLib.ADHOC_NAME
      ) || projectLib.ADHOC_NAME;
    const proj = ensureProject(project);
    const ms = memoryRecordActivityMs(rec);
    if (ms != null) {
      activityTimes.push(ms);
      if (proj.lastActivity == null || ms > proj.lastActivity) {
        proj.lastActivity = ms;
      }
    }
    if (rec.id && !byId.has(rec.id) && rec.start) {
      pushEvent(events, {
        at: rec.start,
        type: 'memory',
        sessionId: rec.id,
        title: rec.title || rec.id,
        project,
        text: `history · ${rec.title || rec.id}`,
      });
    }
  }

  for (const context of memoryProjects) {
    const project = [...projectMap.values()].find(
      (p) => memory.sanitizeFolderName(p.name) === context.folder
    ) || ensureProject(context.project);
    project.memory = context;
  }

  const checkpointByProject = new Map();
  for (const cp of input.checkpoints || []) {
    if (cp && cp.project) checkpointByProject.set(cp.project, cp);
  }

  const sessionsByProject = new Map();
  for (const s of sessionViews) {
    if (!sessionsByProject.has(s.project)) sessionsByProject.set(s.project, []);
    sessionsByProject.get(s.project).push(s);
  }

  const projects = [...projectMap.values()]
    .map((p) => {
      // Project badge/ring/filter state rolls up from live (non-archived) sessions only
      // (waiting > running > failed > idle > done). Never from project "active"/open.
      const allMembers = sessionsByProject.get(p.name) || [];
      const members = allMembers.filter((s) => !s.archived);
      const filterStates = members.map(sessionFilterState);
      const displayState = rollupProjectFilterState(filterStates);
      const runningCount = filterStates.filter((d) => d === 'working').length;
      const sessionCount = members.length;
      const archivedCount = allMembers.filter((s) => s.archived).length;
      // Archived-only projects are still real projects (Show archived), not memory-only.
      const fromMemoryOnly =
        Boolean(p.fromMemoryOnly) || (sessionCount === 0 && archivedCount === 0);
      const recentlyActive =
        !fromMemoryOnly &&
        sessionCount > 0 &&
        (runningCount > 0 ||
          displayState === 'waiting' ||
          (p.lastActivity != null && nowMs - p.lastActivity <= ACTIVE_PROJECT_MS));
      return {
        id: `project:${p.name}`,
        name: p.name,
        displayName: p.displayName || null,
        displayState,
        filterState: displayState,
        sessionCount,
        archivedCount,
        runningCount,
        workingCount: runningCount,
        lastActivity: p.lastActivity != null ? new Date(p.lastActivity).toISOString() : null,
        // Memory-only / zero-session folders never count as Active projects.
        active: recentlyActive,
        fromMemoryOnly,
        memory: p.memory || null,
        completion: p.completion || null,
        checkpoint: checkpointByProject.get(p.name) || null,
        repositories: p.repositories || [],
        relationships: p.relationships || [],
        metaProblems: p.metaProblems || [],
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const engines = { cursor: 0, copilot: 0, opencode: 0 };
  let runningSessions = 0;
  let open = 0;
  let idle = 0;
  let done = 0;
  let failed = 0;
  let waiting = 0;
  for (const s of sessionViews) {
    if (s.archived) continue;
    const eng =
      s.engine === 'copilot' ? 'copilot' : s.engine === 'opencode' ? 'opencode' : 'cursor';
    engines[eng] += 1;
    // Counts follow the same live filter state as History/Graph (not bare displayState).
    const live = sessionFilterState(s);
    if (live === 'working') {
      runningSessions += 1;
      open += 1;
    } else if (live === 'waiting') {
      waiting += 1;
    } else if (live === 'idle') {
      idle += 1;
    } else if (live === 'failed') {
      failed += 1;
    } else if (live === 'completed') {
      done += 1;
    }
  }

  const activeProjects = projects.filter((p) => p.active && !isSessionlessProject(p)).length;

  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const trimmedEvents = events.slice(0, EVENTS_MAX);

  const homeOpts = {
    home: input.home || input.fleetHome || undefined,
    fleetHome: input.fleetHome || input.home || undefined,
    env: input.env || undefined,
  };
  const dashMessages = messagesLib.collectDashboardMessages(sessionViews, homeOpts);
  const historyTree = buildHistoryTree({
    projects,
    sessions: sessionViews,
    nowMs,
    sort: input.historySort || 'recent',
    messageMarkersById: dashMessages.bySessionId || {},
    ...homeOpts,
  });

  const loopsPayload =
    input.loops && typeof input.loops === 'object'
      ? input.loops
      : { ok: true, loops: [] };

  const spaceName =
    input.space !== undefined
      ? input.space
      : (() => {
          try {
            return require('./util').currentSpaceName() || null;
          } catch (_) {
            return null;
          }
        })();

  return {
    generatedAt,
    space: spaceName || null,
    // Always open on History; Loops stays one click / ?view=loops away.
    defaultView: 'history',
    views: ['history', 'graph', 'loops'],
    historySort: HISTORY_SORTS.has(input.historySort) ? input.historySort : 'recent',
    // Same 24h window as project `active` / History dormant collapse threshold.
    dormantAfterMs: ACTIVE_PROJECT_MS,
    historyTree,
    // Issue #2: cross-session / team messages for History markers + panel.
    messages: {
      deferred: false,
      issue: 2,
      reason: null,
      items: dashMessages.items || [],
    },
    stats: {
      activeProjects,
      runningSessions,
      workingSessions: runningSessions,
      engines,
      open,
      waiting,
      idle,
      done,
      completed: done,
      failed,
      sessions: sessionViews.length,
      projects: projects.length,
    },
    projects,
    sessions: sessionViews,
    links,
    sparkline24h: buildSparkline(activityTimes, nowMs, 24 * 60 * 60 * 1000, 24),
    sparkline7d: buildSparkline(activityTimes, nowMs, 7 * 24 * 60 * 60 * 1000, 7),
    events: trimmedEvents,
    completions: {
      captureEnabled: Boolean(input.captureCompletions),
      errors: input.completionErrors || [],
    },
    memory: {
      present: memoryRecords.length > 0 || memoryProjects.length > 0,
      recordCount: memoryRecords.length,
      configured: Boolean(input.memoryConfigured),
      errors: input.memoryErrors || [],
    },
    // Opt-in agentDocs checkpoints (issue #3). Age/overdue is status only — not progress.
    // Doc Bot notifications are batched after notes are written (messaging optional).
    checkpoints: {
      projects: input.checkpoints || [],
      missing: (input.checkpoints || []).filter((c) => c && c.missing).length,
      overdue: (input.checkpoints || []).filter((c) => c && c.overdue).length,
      retryDue: (input.checkpoints || []).filter((c) => c && c.retryDue).length,
      docBotQueue: input.docBotQueue || agentDocs.summarizeDocBotQueue(),
      docBotNotify: agentDocs.DOC_BOT_NOTIFY_DEFERRED,
    },
    // Milestone 3: loops summary for the Loops view (refreshed with SSE).
    loops: {
      ok: loopsPayload.ok !== false,
      loops: Array.isArray(loopsPayload.loops) ? loopsPayload.loops : [],
      definitionsDir: loopsPayload.definitionsDir || null,
      error: loopsPayload.error || null,
    },
  };
}

/**
 * A loop root is a group, not an agent. Its state starts from the loop's own
 * status (waiting for approval, finished, failed, not running; see
 * display-state.deriveLoopRootDisplayState) and then follows its phase
 * sessions: a phase waiting for you or working shows on the group. A finished
 * or failed loop keeps that state even if a phase session still looks live.
 * Mutates `views` in place; adds `group: 'loop'` and `phaseCount`.
 */
function applyLoopGroupStates(views) {
  const byParent = new Map();
  for (const v of views) {
    if (!v || !v.parent || v.archived) continue;
    if (!byParent.has(v.parent)) byParent.set(v.parent, []);
    byParent.get(v.parent).push(v);
  }
  for (const v of views) {
    if (!v || !v.loopName) continue;
    const phases = (byParent.get(v.id) || []).filter((p) => !p.previousRun);
    v.group = 'loop';
    v.phaseCount = phases.length;
    v.stepCount = Array.isArray(v.loopPhases) ? v.loopPhases.length : phases.length;
    if (v.archived) continue;
    const own = sessionFilterState(v);
    if (own === 'waiting' || own === 'failed' || own === 'completed') continue;
    const phaseStates = phases.map(sessionFilterState);
    if (phaseStates.includes('waiting')) {
      v.displayState = 'idle';
      v.activityState = 'waiting';
      v.awaitingInput = true;
    } else if (phaseStates.includes('working')) {
      v.displayState = 'running';
      v.activityState = 'working';
      v.awaitingInput = false;
    }
  }
  return views;
}

const PREVIOUS_RUN_LABEL = 'previous run (stopped)';
const NO_AGENT_LABEL = 'no agent';

/**
 * From `loop.collectLoopRootActivity`: loop name → current root session id,
 * and phase session id → { id, index } of the first phase it ran.
 */
function currentLoopRoots(loopRootActivityById) {
  const byLoop = new Map();
  const phaseBySession = new Map();
  for (const [rootId, act] of Object.entries(loopRootActivityById || {})) {
    if (!act) continue;
    if (act.loop) byLoop.set(String(act.loop), rootId);
    for (const p of Array.isArray(act.phases) ? act.phases : []) {
      if (p && p.sessionId && !phaseBySession.has(p.sessionId)) {
        phaseBySession.set(p.sessionId, { id: p.id, index: p.index });
      }
    }
  }
  return { byLoop, phaseBySession };
}

function loopPhaseNodeId(rootId, phaseId) {
  return `loop-phase:${rootId}:${phaseId}`;
}

/** Graph label for a step node: `publish · 87` over `no agent`. */
function loopPhaseGraphLabel(phase) {
  const score = phase.evalScore != null ? ` · ${phase.evalScore}` : '';
  return `${phase.id}${score}\n${NO_AGENT_LABEL}`;
}

/**
 * One phase of a loop root (from `loop.loopPhaseSummaries`) with the state
 * History / Graph use. Phase sessions keep their own session state; this is
 * what step nodes (command-only phases) show.
 */
function loopPhaseView(phase, rootId, rootAct) {
  const runnerLive = Boolean(rootAct && rootAct.activityState === 'working');
  const states = displayStateLib.deriveLoopPhaseDisplayState(phase.status, { runnerLive });
  const view = {
    nodeId: loopPhaseNodeId(rootId, phase.id),
    id: phase.id,
    title: phase.title ? memory.redactSensitive(String(phase.title)) : null,
    index: phase.index,
    type: phase.type || 'run',
    status: phase.status || 'pending',
    evalScore: phase.evalScore != null ? phase.evalScore : null,
    sessionId: phase.sessionId || null,
    current: Boolean(phase.current),
    attempts: phase.attempts || 0,
    lastError: phase.lastError || null,
    noAgent: Boolean(phase.noAgent),
    displayState: states.displayState,
    activityState: states.activityState,
  };
  view.filterState = sessionFilterState(view);
  view.label = loopPhaseGraphLabel(view);
  return view;
}

/** History / Graph node for a command-only phase under its loop root. */
function loopPhaseNode(root, phase) {
  return {
    id: phase.nodeId,
    kind: 'loop-phase',
    noAgent: true,
    title: phase.title ? `${phase.id} · ${phase.title}` : phase.id,
    label: phase.label || loopPhaseGraphLabel(phase),
    project: root.project,
    loopName: root.loopName || null,
    loopRootId: root.id,
    phaseId: phase.id,
    phaseIndex: phase.index,
    phaseType: phase.type,
    status: phase.status,
    evalScore: phase.evalScore,
    current: phase.current,
    lastError: phase.lastError,
    displayState: phase.displayState,
    activityState: phase.activityState,
    filterState: phase.filterState,
    awaitingInput: phase.activityState === 'waiting',
    archived: Boolean(root.archived),
  };
}

/** Canonical live-state keys shared by History, Graph, filters, and stats. */
const LIVE_STATES = Object.freeze(['waiting', 'working', 'failed', 'idle', 'completed']);
const STATE_LABELS = Object.freeze({
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  completed: 'Completed',
  failed: 'Failed',
});
/** Roll-up priority (highest first). */
const FILTER_PRIORITY = Object.freeze(['waiting', 'working', 'failed', 'idle', 'completed']);

/**
 * Per-session live filter/badge state (History rows, Graph leaves, Working counts).
 * "working" means actually working (activity working / displayState running from
 * OSC working or live runPid) — not merely herdr.runtime pane-alive.
 * @returns {'waiting'|'working'|'failed'|'idle'|'completed'}
 */
function sessionFilterState(s) {
  if (!s) return 'completed';
  if (s.awaitingInput || s.activityState === 'waiting') return 'waiting';
  // Completed turn: lifecycle done → completed; still-active/live pane → idle (not working).
  if (s.activityState === 'completed') {
    if (s.displayState === 'failed') return 'failed';
    if (s.displayState === 'running' || s.displayState === 'idle') return 'idle';
    return 'completed';
  }
  if (s.activityState === 'working' || s.displayState === 'running') return 'working';
  if (s.displayState === 'failed') return 'failed';
  if (s.displayState === 'idle') return 'idle';
  return 'completed';
}

/**
 * Project roll-up from session live states only: waiting > working > failed > idle > completed.
 * Empty project (no sessions) → idle. Never uses a project-level open/active flag.
 * @param {string[]} states
 * @returns {'waiting'|'working'|'failed'|'idle'|'completed'}
 */
function rollupProjectFilterState(states) {
  if (!states || states.length === 0) return 'idle';
  for (const key of FILTER_PRIORITY) {
    if (states.includes(key)) return key;
  }
  return 'idle';
}

function stateLabel(state) {
  if (state === 'running') return STATE_LABELS.working;
  if (state === 'done') return STATE_LABELS.completed;
  return STATE_LABELS[state] || STATE_LABELS.completed;
}

/** True when a project has no registry sessions (memory-folder-only clutter). */
function isSessionlessProject(p) {
  if (!p) return true;
  if (p.fromMemoryOnly) return true;
  const n = p.sessionCount != null ? Number(p.sessionCount) : null;
  if (n != null) return !(n > 0);
  return false;
}

/**
 * Dormant = roll-up idle/completed and last activity older than ACTIVE_PROJECT_MS
 * (same 24h window History uses for "active" projects). working/waiting/failed
 * are never dormant. Missing lastActivity is not treated as dormant (nothing to
 * compare against the threshold).
 *
 * @param {object|null|undefined} p
 * @param {number} [nowMs]
 * @param {number} [dormantAfterMs]
 * @returns {boolean}
 */
function isDormantProject(p, nowMs = Date.now(), dormantAfterMs = ACTIVE_PROJECT_MS) {
  if (!p) return false;
  const state = p.filterState || p.displayState || 'idle';
  if (state === 'working' || state === 'running' || state === 'waiting' || state === 'failed') {
    return false;
  }
  const last = parseTimeMs(p.lastActivity);
  if (last == null) return false;
  const windowMs = Number(dormantAfterMs);
  const threshold = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : ACTIVE_PROJECT_MS;
  return nowMs - last > threshold;
}

/**
 * Collapsible project → session → child tree with finished-turn Gantt markers.
 * Projects with any working/waiting session start expanded; fully dormant
 * projects start collapsed. Sessionless memory-only projects are grouped at
 * the bottom under "No sessions (N)" (collapsed by default). Manual collapse
 * is a client-side override.
 */
function buildHistoryTree({
  projects,
  sessions,
  nowMs,
  sort = 'recent',
  messageMarkersById = {},
  home = null,
  fleetHome = null,
  env = null,
} = {}) {
  const sessionById = new Map((sessions || []).map((s) => [s.id, s]));
  const childrenOf = new Map();
  const homeOpts = {
    home: home || fleetHome || undefined,
    fleetHome: fleetHome || home || undefined,
    env: env || undefined,
  };
  for (const s of sessions || []) {
    if (!s || !s.parent || !sessionById.has(s.parent)) continue;
    const parent = sessionById.get(s.parent);
    // History tree is project-scoped: only nest same-project parent/child.
    // Cross-project workers still appear as roots under their own project.
    if (!parent || parent.project !== s.project) continue;
    if (!childrenOf.has(s.parent)) childrenOf.set(s.parent, []);
    childrenOf.get(s.parent).push(s);
  }

  let rangeStart = null;
  let rangeEnd = null;
  function noteRange(at) {
    const a = parseTimeMs(at);
    if (a == null) return;
    if (rangeStart == null || a < rangeStart) rangeStart = a;
    if (rangeEnd == null || a > rangeEnd) rangeEnd = a;
  }

  function sessionNode(s, depth) {
    const markers = runHistory.sessionActivityMarkers(s, { now: nowMs, ...homeOpts });
    for (const m of markers) noteRange(m.at);
    // Also bound the axis with session activity so empty-marker rows still fit.
    noteRange(s.lastUsed || s.lastRunAt || s.created);
    const msgMarkers = Array.isArray(messageMarkersById[s.id])
      ? messageMarkersById[s.id]
      : [];
    for (const m of msgMarkers) noteRange(m.at);
    const childSessions = (childrenOf.get(s.id) || []).slice().sort(sessionSortFn(sort));
    const kids =
      Array.isArray(s.loopPhases) && s.loopPhases.length
        ? loopChildNodes(s, childSessions, depth + 1)
        : childSessions.map((c) => sessionNode(c, depth + 1));
    const filterState = sessionFilterState(s);
    const queuedCount = msgMarkers.filter((m) => m && m.status === 'queued' && m.direction === 'in').length;
    let sessionUsage = null;
    try {
      const turnsLib = require('./turns');
      const usageLib = require('./usage');
      const summary = withRecordedCredits(turnsLib.readUsageSummary(s.id, homeOpts), s.id, homeOpts);
      sessionUsage = usageLib.compactUsageSummary(summary);
    } catch (_) {
      sessionUsage = null;
    }
    return {
      id: s.id,
      kind: 'session',
      title: s.title,
      project: s.project,
      engine: s.engine,
      loopName: s.loopName || null,
      group: s.group || null,
      phaseCount: s.phaseCount != null ? s.phaseCount : null,
      stepCount: s.stepCount != null ? s.stepCount : null,
      previousRun: Boolean(s.previousRun),
      runLabel: s.runLabel || null,
      phaseIndex: s.loopPhaseIndex != null ? s.loopPhaseIndex : null,
      status: s.status,
      archived: Boolean(s.archived),
      archivedAt: s.archivedAt || null,
      displayState: s.displayState,
      activityState: s.activityState,
      awaitingInput: Boolean(s.awaitingInput),
      filterState,
      herdr: s.herdr || null,
      parent: s.parent || null,
      role: s.role || null,
      depth,
      created: s.created || null,
      lastActivity: s.lastUsed || s.lastRunAt || s.created || null,
      markers,
      // Legacy alias — empty (no span bars). Prefer markers.
      segments: [],
      children: kids,
      // Issue #2: per-row message markers (queued→waiting, read→idle, completed→completed).
      messageMarkers: msgMarkers,
      messageQueued: queuedCount,
      usage: sessionUsage,
    };
  }

  /**
   * A loop root's children in the Loops tab's phase order: command-only phases
   * as step nodes, prompt phases as their sessions, then other children
   * (failover / worker sessions) and earlier runs last. `phaseOrder` lets the
   * client keep this order when it re-sorts rows.
   */
  function loopChildNodes(root, childSessions, depth) {
    const byChildId = new Map(childSessions.map((c) => [c.id, c]));
    const placed = new Set();
    const out = [];
    for (const phase of root.loopPhases) {
      if (phase.noAgent) {
        out.push({
          ...loopPhaseNode(root, phase),
          depth,
          lastActivity: null,
          markers: [],
          segments: [],
          children: [],
          messageMarkers: [],
          usage: null,
        });
        continue;
      }
      const child = phase.sessionId ? byChildId.get(phase.sessionId) : null;
      if (!child || placed.has(child.id)) continue;
      placed.add(child.id);
      out.push(sessionNode(child, depth));
    }
    const rest = childSessions.filter((c) => !placed.has(c.id));
    for (const c of rest) if (!c.previousRun) out.push(sessionNode(c, depth));
    for (const c of rest) if (c.previousRun) out.push(sessionNode(c, depth));
    out.forEach((n, i) => {
      n.phaseOrder = i;
    });
    return out;
  }

  function sessionSortFn(mode) {
    return (a, b) => {
      if (mode === 'name') return String(a.title || '').localeCompare(String(b.title || ''));
      if (mode === 'created') {
        return String(b.created || '').localeCompare(String(a.created || ''));
      }
      if (mode === 'project') {
        const pc = String(a.project || '').localeCompare(String(b.project || ''));
        if (pc) return pc;
      }
      const am = parseTimeMs(a.lastUsed || a.lastRunAt || a.created) || 0;
      const bm = parseTimeMs(b.lastUsed || b.lastRunAt || b.created) || 0;
      return bm - am || String(a.title || '').localeCompare(String(b.title || ''));
    };
  }

  function isHistoryRoot(s) {
    if (!s.parent || !sessionById.has(s.parent)) return true;
    const parent = sessionById.get(s.parent);
    // Parent in another project → still a root under this project.
    return !parent || parent.project !== s.project;
  }

  const projectRows = (projects || []).map((p) => {
    const members = (sessions || []).filter((s) => s.project === p.name);
    const liveMembers = members.filter((s) => !s.archived);
    const filterStates = liveMembers.map(sessionFilterState);
    const rollup = rollupProjectFilterState(filterStates);
    const hasLiveAttention = rollup === 'waiting' || rollup === 'working';
    const sessionCount = p.sessionCount != null ? p.sessionCount : liveMembers.length;
    const archivedCount =
      p.archivedCount != null ? p.archivedCount : members.filter((s) => s.archived).length;
    const fromMemoryOnly =
      Boolean(p.fromMemoryOnly) || (sessionCount === 0 && archivedCount === 0);
    const roots = members.filter(isHistoryRoot);
    const childNodes = roots
      .slice()
      .sort(sessionSortFn(sort))
      .map((s) => sessionNode(s, 1));
    let projectUsage = null;
    try {
      const usageLib = require('./usage');
      const collect = (nodes, acc) => {
        for (const n of nodes || []) {
          if (n && n.usage) acc.push(n.usage);
          if (n && n.children) collect(n.children, acc);
        }
      };
      const summaries = [];
      collect(childNodes, summaries);
      projectUsage = usageLib.compactUsageSummary(
        usageLib.mergeUsageSummaries(summaries)
      );
    } catch (_) {
      projectUsage = null;
    }
    return {
      id: p.id,
      kind: 'project',
      name: p.name,
      // Same roll-up as projects[] (Graph hubs, detail badge, Working counts).
      displayState: rollup,
      filterState: rollup,
      active: !fromMemoryOnly && sessionCount > 0 && (Boolean(p.active) || hasLiveAttention),
      // Expand when any session is working or waiting; dormant projects start collapsed.
      collapsed: !hasLiveAttention,
      lastActivity: p.lastActivity,
      sessionCount,
      archivedCount,
      runningCount: p.runningCount,
      workingCount: p.runningCount,
      usage: projectUsage,
      fromMemoryOnly,
      depth: 0,
      children: childNodes,
      messageMarkers: [],
    };
  });

  const sortMode = HISTORY_SORTS.has(sort) ? sort : 'recent';
  function sortProjectRows(rows) {
    rows.sort((a, b) => {
      if (sortMode === 'name' || sortMode === 'project') {
        return String(a.name).localeCompare(String(b.name));
      }
      if (sortMode === 'created') {
        const am = parseTimeMs(a.lastActivity) || 0;
        const bm = parseTimeMs(b.lastActivity) || 0;
        return bm - am || String(a.name).localeCompare(String(b.name));
      }
      // recent (default): active first, then lastActivity desc
      if (a.active !== b.active) return a.active ? -1 : 1;
      const am = parseTimeMs(a.lastActivity) || 0;
      const bm = parseTimeMs(b.lastActivity) || 0;
      return bm - am || String(a.name).localeCompare(String(b.name));
    });
    return rows;
  }

  const withSessions = sortProjectRows(projectRows.filter((p) => !isSessionlessProject(p)));
  const noSessionRows = sortProjectRows(
    projectRows
      .filter((p) => isSessionlessProject(p))
      .map((p) => Object.assign({}, p, { depth: 1, collapsed: true }))
  );
  const noSessions =
    noSessionRows.length > 0
      ? {
          id: 'group:no-sessions',
          kind: 'no-sessions-group',
          label: `No sessions (${noSessionRows.length})`,
          collapsed: true,
          depth: 0,
          children: noSessionRows,
          messageMarkers: [],
        }
      : null;

  if (rangeStart == null) rangeStart = nowMs - 7 * 24 * 60 * 60 * 1000;
  if (rangeEnd == null || rangeEnd <= rangeStart) rangeEnd = rangeStart + 1;
  // Axis domain always reaches "now" so History presets can anchor the right edge
  // at wall clock even when the newest marker is older.
  rangeEnd = Math.max(rangeEnd, nowMs);

  return {
    sort: sortMode,
    range: {
      start: new Date(rangeStart).toISOString(),
      end: new Date(rangeEnd).toISOString(),
    },
    projects: withSessions,
    noSessions,
  };
}

/**
 * Detailed history panel payload for a project or session (lazy-loaded).
 * Always redacts sensitive values.
 */
function collectHistoryDetail(opts = {}) {
  const cache = opts.projectCache || projectLib.createLookupCache();
  const sessions =
    opts.sessions != null
      ? opts.sessions
      : registry.list({
          includeDone: true,
          includeArchived: opts.includeArchived === true,
        });
  const resolved =
    opts.memoryRepo != null
      ? { path: opts.memoryRepo }
      : memory.resolveMemoryRepo(opts.env || process.env);
  const memoryRepo = resolved && resolved.path;
  const context =
    opts.memoryProjects != null
      ? { projects: opts.memoryProjects, errors: [] }
      : loadMemoryProjects(memoryRepo);
  const completions =
    opts.completionsById != null
      ? { bySessionId: opts.completionsById, errors: [] }
      : taskCompletions.collectTaskCompletions(sessions, {
          memoryRepo,
          capture: false,
          env: opts.env || process.env,
          projectCache: cache,
        });
  const checkpoints =
    opts.checkpoints != null
      ? opts.checkpoints
      : agentDocs.collectCheckpointStatuses(sessions, {
          now: opts.now,
          env: opts.env || process.env,
          projectCache: cache,
        });

  const projectName = opts.project
    ? projectLib.canonicalProjectName(opts.project)
    : null;
  const sessionId = opts.sessionId || null;

  let focusSessions = sessions;
  if (sessionId) {
    focusSessions = sessions.filter((s) => s && s.id === sessionId);
  } else if (projectName) {
    focusSessions = sessions.filter((s) => {
      const name = projectLib.resolveProjectName(s, { cache }) || projectLib.ADHOC_NAME;
      return name === projectName;
    });
  }

  const projectMemory =
    (context.projects || []).find((p) => p.project === (projectName || (focusSessions[0] && projectLib.resolveProjectName(focusSessions[0], { cache })))) ||
    null;
  const checkpoint =
    (checkpoints || []).find((c) => c && c.project === (projectMemory && projectMemory.project)) ||
    null;

  const home =
    opts.home ||
    opts.fleetHome ||
    resolveDashboardHome(opts) ||
    undefined;
  const homeOpts = {
    home,
    fleetHome: home,
    env: opts.env || undefined,
  };

  const lists = [];
  const msgMarkerLists = [];
  for (const s of focusSessions) {
    if (!s || !s.id) continue;
    const proj =
      projectLib.resolveProjectName(s, { cache }) || projectLib.ADHOC_NAME;
    lists.push(
      runHistory.historyEventsFromRunLogs(s, { project: proj, redact: true, ...homeOpts })
    );
    lists.push(
      runHistory.historyEventsFromTurns(s, { project: proj, redact: true, ...homeOpts })
    );
    lists.push(
      runHistory.historyEventsFromCompletions(s, completions.bySessionId[s.id], {
        project: proj,
        redact: true,
      })
    );
    const msgEvents = messagesLib.historyEventsFromMessages(s, {
      project: proj,
      redact: true,
      ...homeOpts,
    });
    lists.push(msgEvents);
    msgMarkerLists.push(
      ...(messagesLib.collectDashboardMessages([s], homeOpts).bySessionId[s.id] || [])
    );
  }
  if (projectMemory) {
    lists.push(runHistory.historyEventsFromStatusNotes(projectMemory, { project: projectMemory.project }));
  }

  const history = runHistory.mergeHistoryEvents(lists, { max: runHistory.HISTORY_EVENTS_MAX });
  const leftOff = runHistory.buildLeftOff({
    sessions: focusSessions,
    completionsById: completions.bySessionId,
    projectMemory,
    checkpoint,
    history,
  });

  const dashMessages = messagesLib.collectDashboardMessages(focusSessions, homeOpts);

  let usageSummary = null;
  try {
    const turnsLib = require('./turns');
    const usageLib = require('./usage');
    if (sessionId && focusSessions[0]) {
      usageSummary = usageLib.compactUsageSummary(
        withRecordedCredits(
          turnsLib.readUsageSummary(focusSessions[0].id, homeOpts),
          focusSessions[0].id,
          homeOpts
        )
      );
    } else {
      const summaries = focusSessions
        .filter((s) => s && s.id)
        .map((s) => withRecordedCredits(turnsLib.readUsageSummary(s.id, homeOpts), s.id, homeOpts))
        .filter(Boolean);
      usageSummary = usageLib.compactUsageSummary(
        usageLib.mergeUsageSummaries(summaries)
      );
    }
  } catch (_) {
    usageSummary = null;
  }

  return {
    generatedAt: nowIso(),
    scope: sessionId
      ? { type: 'session', id: sessionId }
      : { type: 'project', name: projectName || (projectMemory && projectMemory.project) || null },
    leftOff,
    history,
    usageSummary,
    messages: {
      deferred: false,
      issue: 2,
      reason: null,
      items: dashMessages.items || [],
      messageMarkers: msgMarkerLists,
    },
    memoryErrors: context.errors || [],
  };
}

/**
 * Read optional memory per-project `_aflt/sessions.jsonl` records. Never throws.
 */
function loadMemoryRecords(memoryRepo) {
  const out = [];
  if (!memoryRepo) return out;
  let folders;
  try {
    folders = memory.listRepoProjectFolders(memoryRepo);
  } catch (_) {
    return out;
  }
  for (const folder of folders) {
    const file = path.join(memoryRepo, folder, memory.GENERATED_DIR, 'sessions.jsonl');
    let raw;
    try {
      if (!fs.existsSync(file)) continue;
      raw = fs.readFileSync(file, 'utf8');
    } catch (_) {
      continue;
    }
    for (const line of raw.split(/\n/)) {
      const t = line.trim();
      if (!t) continue;
      try {
        const obj = JSON.parse(t);
        if (obj && typeof obj === 'object') {
          if (!obj.project) obj.project = folder;
          out.push(obj);
        }
      } catch (_) {
        /* skip bad line */
      }
    }
  }
  return out;
}

/**
 * Read only known Markdown documents, bounded and contained within the memory repo.
 * Markdown is displayed as text, never interpreted as HTML or executable links.
 */
function loadMemoryProjects(memoryRepo) {
  const result = { projects: [], errors: [] };
  if (!memoryRepo) return result;
  let root;
  let folders;
  try {
    root = fs.realpathSync(memoryRepo);
    folders = fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
      .map((entry) => entry.name).sort();
  } catch (err) {
    result.errors.push(`Cannot read memory repo (${err.code || err.message})`);
    return result;
  }

  function contained(relative) {
    const real = fs.realpathSync(path.join(root, relative));
    const fromRoot = path.relative(root, real);
    if (fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
      throw new Error('path resolves outside memory repo');
    }
    return real;
  }

  function readDocument(relative, kind, errors, limit = MEMORY_DOCUMENT_BYTES) {
    let fd;
    try {
      const real = contained(relative);
      const st = fs.statSync(real);
      if (!st.isFile()) throw new Error('not a regular file');
      fd = fs.openSync(real, 'r');
      const buffer = Buffer.alloc(limit + 1);
      const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
      const content = memory.redactSensitive(buffer.subarray(0, Math.min(size, limit)).toString('utf8'));
      const heading = content.match(/^#\s+(.+?)\s*$/m);
      const out = {
        kind,
        path: relative.split(path.sep).join('/'),
        title: heading ? heading[1] : path.basename(relative),
        content,
        truncated: size > limit,
        mtimeMs: st.mtimeMs,
      };
      if (kind === 'status') {
        const at = memory.resolveStatusNoteAt(path.basename(relative), {
          content,
          mtimeMs: st.mtimeMs,
        });
        if (at) out.at = at;
      }
      return out;
    } catch (err) {
      if (err.code !== 'ENOENT') errors.push(`${relative}: ${err.code || err.message}`);
      return null;
    } finally {
      if (fd != null) fs.closeSync(fd);
    }
  }

  const dashboard = readDocument(memory.DASHBOARD_REL, 'summary', result.errors, 128 * 1024);
  const summaries = new Map();
  if (dashboard) {
    if (dashboard.truncated) result.errors.push('Doc Bot summary source exceeds 128 KiB; some summaries may be unavailable');
    const block = memory.extractDocBotSummaryInner(dashboard.content) || '';
    for (const line of block.split('\n')) {
      if (!line.trim().startsWith('|')) continue;
      const cells = line.trim().slice(1).replace(/\|$/, '').split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replace(/\\\|/g, '|'));
      if (cells.length !== 3 || /^:?-+:?$/.test(cells[0])) continue;
      const name = cells[0].replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1').replace(/^`|`$/g, '');
      summaries.set(projectLib.canonicalProjectName(name), { moved: cells[1], blocked: cells[2] });
    }
  }

  for (const folder of folders) {
    const project = projectLib.canonicalProjectName(folder);
    if (project !== folder && folders.includes(project)) continue;
    const errors = [];
    try {
      if (!fs.statSync(contained(folder)).isDirectory()) continue;
    } catch (err) {
      result.errors.push(`${folder}: ${err.code || err.message}`);
      continue;
    }
    const documents = [];
    for (const [file, kind] of [['README.md', 'readme'], ['dashboard.md', 'dashboard']]) {
      const document = readDocument(path.join(folder, file), kind, errors);
      if (document) documents.push(document);
    }
    let archivedStatusNotes = 0;
    try {
      const notes = contained(path.join(folder, 'status-notes'));
      // Live notes only — ignore status-notes/archive/ when finding pickup docs.
      // aflt never auto-moves or deletes; archived files may be labeled below.
      const names = memory.sortStatusNoteFilenamesNewestFirst(
        fs.readdirSync(notes, { withFileTypes: true })
          .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) &&
            /^\d{4}-\d{2}-\d{2}.*\.md$/i.test(entry.name))
          .map((entry) => entry.name),
        notes
      );
      for (const name of names.slice(0, MEMORY_STATUS_NOTES)) {
        const document = readDocument(path.join(folder, 'status-notes', name), 'status', errors);
        if (document) {
          documents.push({
            ...document,
            date: name.slice(0, 10),
            archived: false,
          });
        }
      }
      try {
        const archivedDir = path.join(notes, 'archive');
        archivedStatusNotes = fs.readdirSync(archivedDir, { withFileTypes: true })
          .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && /\.md$/i.test(entry.name))
          .length;
      } catch (archErr) {
        if (archErr.code !== 'ENOENT') {
          errors.push(`${folder}/status-notes/archive: ${archErr.code || archErr.message}`);
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') errors.push(`${folder}/status-notes: ${err.code || err.message}`);
    }
    result.projects.push({
      project,
      folder: memory.sanitizeFolderName(project),
      summary: summaries.get(project) || null,
      documents,
      archivedStatusNotes,
      archivePolicy: 'never-auto-move-or-delete',
      errors,
    });
  }
  return result;
}

/**
 * Collect live dashboard state. Never mutates registry; note capture is opt-in.
 */
function collectState(opts = {}) {
  const cache = opts.projectCache || projectLib.createLookupCache();
  // Include archived so the Show-archived toggle can filter client-side; stats
  // and Active roll-ups ignore them (see aggregateDashboard).
  const sessions =
    opts.sessions != null
      ? opts.sessions
      : registry.list({
          includeDone: true,
          includeArchived: opts.includeArchived !== false,
        });

  const resolved =
    opts.memoryRepo != null
      ? { path: opts.memoryRepo }
      : memory.resolveMemoryRepo(opts.env || process.env);
  const memoryRepo = resolved && resolved.path;
  const completions = taskCompletions.collectTaskCompletions(sessions, {
    cache: opts.completionCache,
    memoryRepo,
    capture: Boolean(opts.captureCompletions),
    env: opts.env || process.env,
    projectCache: cache,
  });
  const memoryRecords = opts.memoryRecords != null
    ? opts.memoryRecords : loadMemoryRecords(memoryRepo);
  const context = opts.memoryProjects != null
    ? { projects: opts.memoryProjects, errors: [] } : loadMemoryProjects(memoryRepo);

  let projectMetaById = opts.projectMetaById;
  if (projectMetaById == null) {
    projectMetaById = {};
    try {
      const projectMeta = require('./project-meta');
      const report = projectMeta.buildProjectsReport({
        memoryRepo,
        env: opts.env || process.env,
      });
      for (const p of report.projects || []) {
        if (p && p.id) projectMetaById[p.id] = p;
      }
    } catch (_) {
      projectMetaById = {};
    }
  }

  let enrichmentById = opts.enrichmentById;
  if (enrichmentById == null) {
    enrichmentById = {};
    let fetchResult = opts.herdrFetch;
    if (fetchResult == null) {
      try {
        fetchResult = herdr.fetchHerdrTerminals(opts.herdrOpts || {});
      } catch (_) {
        fetchResult = { ok: false, error: 'herdr fetch failed', terminals: [], checkedAt: nowIso() };
      }
    }
    if (fetchResult && fetchResult.ok) {
      const enriched = herdr.enrichSessions(sessions, fetchResult);
      for (const e of enriched) {
        if (e && e.session && e.session.id) {
          enrichmentById[e.session.id] = e;
        }
      }
    }
  }

  const sessionActivityById = {};
  const previousActivityById = {};
  const nowMs = opts.now != null ? new Date(opts.now).getTime() : Date.now();
  for (const session of sessions) {
    if (!session || !session.id) continue;
    const prev = opts.waitingState?.get(session.id);
    if (prev) previousActivityById[session.id] = prev;
    const next = sessionInputState(session, enrichmentForSession(session, enrichmentById),
      prev, nowMs);
    sessionActivityById[session.id] = next;
    if (opts.waitingState) opts.waitingState.set(session.id, next);
  }
  if (opts.waitingState) {
    for (const id of opts.waitingState.keys()) {
      if (!Object.hasOwn(sessionActivityById, id)) opts.waitingState.delete(id);
    }
  }

  // Interactive turn capture → local runs/<id>/turns.jsonl (always; not gated by
  // --capture-completions). Memory status-notes remain opt-in above.
  let turnErrors = [];
  if (opts.captureTurns !== false) {
    try {
      const captured = turns.captureSessions(sessions, {
        env: opts.env || process.env,
        cache: opts.turnCache,
        sessionActivityById,
        previousActivityById,
        captureOsc: opts.captureOsc !== false,
      });
      turnErrors = captured.errors || [];
    } catch (err) {
      turnErrors = [memory.redactSensitive(String(err && err.message ? err.message : err))];
    }
  }

  const checkpoints = agentDocs.collectCheckpointStatuses(sessions, {
    now: opts.now,
    env: opts.env || process.env,
    projectCache: cache,
  });
  let docBotQueue = null;
  try {
    docBotQueue = agentDocs.summarizeDocBotQueue();
  } catch (_) {
    docBotQueue = null;
  }

  let loops = { ok: true, loops: [], definitionsDir: null };
  // Prefer an explicit map (including {}); only auto-collect when the key is omitted.
  let loopSessionOutcomes =
    opts.loopSessionOutcomes !== undefined ? opts.loopSessionOutcomes : undefined;
  let loopRootActivityById =
    opts.loopRootActivityById !== undefined ? opts.loopRootActivityById : undefined;
  const viewHomeEarly = resolveDashboardHome(opts);
  const outcomeHomeOpts = {
    home: viewHomeEarly || opts.home || opts.fleetHome,
    fleetHome: opts.fleetHome || viewHomeEarly || opts.home,
    env: opts.env,
  };
  if (loopSessionOutcomes === undefined) {
    try {
      loopSessionOutcomes = loopLib.collectSessionOutcomes(null, outcomeHomeOpts);
    } catch (_) {
      loopSessionOutcomes = null;
    }
  }
  if (loopRootActivityById === undefined) {
    try {
      loopRootActivityById = loopLib.collectLoopRootActivity(null, outcomeHomeOpts);
    } catch (_) {
      loopRootActivityById = null;
    }
  }
  if (opts.loops != null) {
    loops = opts.loops;
  } else {
    try {
      const report = (opts.loopStatusReport || loopLib.statusReport)(null);
      loops = {
        ok: report.ok !== false,
        loops: report.loops || [],
        definitionsDir: loopLib.resolveDefinitionsDir(),
        error: report.error || null,
      };
    } catch (err) {
      loops = {
        ok: false,
        loops: [],
        definitionsDir: null,
        error: String(err && err.message ? err.message : err),
      };
    }
  }

  const viewHome = resolveDashboardHome(opts);
  return aggregateDashboard({
    sessions,
    memoryRecords,
    memoryProjects: context.projects,
    memoryErrors: context.errors,
    memoryConfigured: Boolean(memoryRepo),
    projectMetaById,
    enrichmentById,
    sessionActivityById,
    completionsById: completions.bySessionId,
    completionErrors: [...(completions.errors || []), ...turnErrors].slice(0, 40),
    captureCompletions: opts.captureCompletions,
    checkpoints,
    docBotQueue,
    loops,
    loopSessionOutcomes,
    loopRootActivityById,
    now: opts.now,
    isAlive: opts.isAlive,
    projectCache: cache,
    space: opts.space,
    home: viewHome || opts.home || opts.fleetHome || undefined,
    fleetHome: opts.fleetHome || viewHome || opts.home || undefined,
    env: opts.env || undefined,
  });
}

/**
 * Sessions and loops of one fleet home (a named space or any explicit home),
 * read without touching process.env. Lighter than the dashboard's view: no
 * memory repo, project docs or turn capture. Every loop and session row is
 * tagged with `{ space, home }` so callers can act on the right home.
 *
 * @param {string} home fleet home directory
 * @param {{ space?: string|null, herdrFetch?: object, isAlive?: Function,
 *   now?: string|number, env?: object }} [opts]
 */
function collectStateForHome(home, opts = {}) {
  const resolvedHome = path.resolve(String(home));
  const space =
    opts.space !== undefined ? opts.space : require('./space').namedSpaceFromHome(resolvedHome) || null;
  const env = require('./home-internal').internalHomeEnv(opts.env || process.env, resolvedHome);
  let sessions = [];
  try {
    sessions = registry.loadFromHome(resolvedHome).sessions.slice();
  } catch (_) {
    sessions = [];
  }
  let loops;
  try {
    const report = loopLib.statusReportForHome(resolvedHome, null, { space, env });
    loops = { ok: report.ok !== false, loops: report.loops || [], error: report.error || null };
  } catch (err) {
    loops = { ok: false, loops: [], error: String(err && err.message ? err.message : err) };
  }
  const state = collectState({
    env,
    home: resolvedHome,
    fleetHome: resolvedHome,
    space,
    sessions,
    loops,
    memoryRepo: '',
    memoryRecords: [],
    memoryProjects: [],
    projectMetaById: {},
    captureTurns: false,
    captureCompletions: false,
    herdrFetch: opts.herdrFetch,
    isAlive: opts.isAlive,
    now: opts.now,
  });
  const tag = (row) => (row && typeof row === 'object' ? { ...row, space, home: resolvedHome } : row);
  return {
    ...state,
    space,
    home: resolvedHome,
    sessions: (state.sessions || []).map(tag),
    loops: { ...(state.loops || {}), loops: ((state.loops && state.loops.loops) || []).map(tag) },
  };
}

module.exports = {
  collectStateForHome,
  withRecordedCredits,
  resolveDashboardHome,
  DASHBOARD_TZ,
  RECENT_MS,
  ACTIVE_PROJECT_MS,
  EVENTS_MAX,
  MEMORY_DOCUMENT_BYTES,
  MEMORY_STATUS_NOTES,
  HISTORY_SORTS,
  MESSAGES_HOOK,
  DISPLAY_STATES,
  SESSION_NODE_LABEL_LINE,
  SESSION_NODE_LABEL_LINES,
  SESSION_NODE_LABEL_MAX,
  ellipsizeAtWord,
  wrapSessionNodeLabel,
  sessionNodeLabel,
  formatSnapshotStamp,
  parseTimeMs,
  deriveDisplayState,
  enrichmentForSession,
  sessionInputState,
  mergeSimPreserve,
  sessionActivityMs,
  memoryRecordActivityMs,
  bucketIndex,
  buildSparkline,
  pushEvent,
  aggregateDashboard,
  LIVE_STATES,
  STATE_LABELS,
  FILTER_PRIORITY,
  applyLoopGroupStates,
  PREVIOUS_RUN_LABEL,
  NO_AGENT_LABEL,
  currentLoopRoots,
  loopPhaseNodeId,
  loopPhaseGraphLabel,
  loopPhaseView,
  loopPhaseNode,
  sessionFilterState,
  rollupProjectFilterState,
  stateLabel,
  isSessionlessProject,
  isDormantProject,
  buildHistoryTree,
  collectHistoryDetail,
  loadMemoryRecords,
  loadMemoryProjects,
  collectState,
};
