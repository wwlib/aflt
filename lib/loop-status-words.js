'use strict';

/**
 * Plain-language status words for loops, phases, and sessions (spec section 7).
 * Pure helpers shared by the CLI, aflti, and the dashboard so they all say the
 * same thing. No I/O. Internal names (pending, gate, lock, ...) stay in logs
 * and --json; they never appear in the words returned here.
 */

/** Loop kinds used by plainStatus; each maps to one shown word. */
const LOOP_WORDS = {
  running: 'running',
  starting: 'starting',
  'not-running': 'not running',
  waiting: 'waiting for you',
  'waiting-on': 'waiting on another loop',
  paused: 'paused',
  stopped: 'stopped',
  finished: 'finished',
  failed: 'failed',
};

/** Status color roles (the UI chooses real colors; NO_COLOR is its concern). */
const LOOP_COLORS = {
  running: 'green',
  starting: 'green',
  'not-running': 'yellow',
  waiting: 'yellow',
  'waiting-on': 'yellow',
  paused: 'dim',
  stopped: 'dim',
  finished: 'dim',
  failed: 'red',
};

const SESSION_WORDS = {
  running: 'running',
  working: 'running',
  waiting: 'waiting for you',
  idle: 'idle',
  done: 'finished',
  completed: 'finished',
  failed: 'failed',
};

const PHASE_WORDS = {
  pending: 'not started',
  running: 'running',
  waiting: 'waiting for you',
  blocked: 'waiting on another loop',
  passed: 'finished',
  failed: 'failed',
  skipped: 'skipped',
};

/**
 * Word for a registry/session display state (running, waiting, idle, done, failed).
 * @param {string|null|undefined} state
 */
function plainSessionState(state) {
  const s = String(state || 'idle').toLowerCase();
  return SESSION_WORDS[s] || s;
}

/**
 * Word for one phase row. A `plan-next` phase reads as "planning next steps"
 * only while it runs; before it starts it reads "not started" like any other
 * pending phase.
 * @param {string|null|undefined} status phase status (pending|running|passed|failed|skipped|waiting)
 * @param {{ type?: string }} [opts]
 */
function plainPhaseState(status, opts = {}) {
  const s = String(status || 'pending').toLowerCase();
  if (opts && opts.type === 'plan-next' && s === 'running') {
    return 'planning next steps';
  }
  return PHASE_WORDS[s] || s;
}

/**
 * Word for a raw loop status when runner liveness is not considered.
 * Prefer `loop-diagnose.plainStatus` when the report carries a runner.
 * @param {string|null|undefined} status
 */
function plainLoopState(status) {
  const s = String(status || 'pending').toLowerCase();
  switch (s) {
    case 'running':
      return LOOP_WORDS.running;
    case 'pending':
    case 'queued':
      return LOOP_WORDS.starting;
    case 'waiting':
    case 'needs_human':
      return LOOP_WORDS.waiting;
    case 'paused':
      return LOOP_WORDS.paused;
    case 'stopped':
      return LOOP_WORDS.stopped;
    case 'completed':
    case 'done':
      return LOOP_WORDS.finished;
    case 'failed':
      return LOOP_WORDS.failed;
    default:
      return s;
  }
}

function formatElapsed(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (min < 60) return `${min}m ${rem}s`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m`;
}

/** "used / limit"; a missing, empty, or "unlimited" limit reads "unlimited". */
function formatBudgetUsed(used, limit) {
  const u = used == null ? 0 : used;
  const lim =
    limit == null || limit === '' || String(limit).toLowerCase() === 'unlimited'
      ? 'unlimited'
      : String(limit);
  return `${u} / ${lim}`;
}

function formatTokenCount(n) {
  return require('./usage').formatTokenCount(n);
}

/**
 * Extra human lines for `aflt loop status` when budget.maxTokens is set.
 * @param {object|null|undefined} budget summarizeLoopState `budget`
 * @returns {string[]}
 */
function budgetTokenStatusLines(budget) {
  if (!budget || budget.maxTokens == null) return [];
  const cap = budget.maxTokens;
  const used = budget.tokensUsed;
  const usedStr = used != null ? formatTokenCount(used) : '—';
  const capStr = formatTokenCount(cap);
  const cont = budget.continuation ? ' this continuation' : '';
  let head = `budget tokens${cont}: ${usedStr} / ${capStr}`;
  head += ' (cap checked between agent runs, not mid-run; total includes cache reads when reported)';
  if (budget.maxTokensExceeded && budget.maxTokensOverBy != null) {
    head += ` · exceeded by ${formatTokenCount(budget.maxTokensOverBy)}`;
  } else if (budget.maxTokensUsageKnown === false) {
    head += ' · usage unknown until engines report it';
  }
  const lines = [head];
  const b = budget.tokensBreakdown;
  if (b) {
    const parts = [];
    if (b.inputTokens != null) parts.push(`fresh input ${formatTokenCount(b.inputTokens)}`);
    if (b.outputTokens != null) parts.push(`output ${formatTokenCount(b.outputTokens)}`);
    if (b.cacheRead != null) parts.push(`cache read ${formatTokenCount(b.cacheRead)}`);
    if (b.cacheWrite != null && b.cacheWrite > 0) {
      parts.push(`cache write ${formatTokenCount(b.cacheWrite)}`);
    }
    if (parts.length) {
      const total =
        b.totalTokens != null ? formatTokenCount(b.totalTokens) : '—';
      lines.push(
        `budget token breakdown (loop total): ${parts.join(', ')} · total ${total}`
      );
    }
  }
  return lines;
}

function phaseLabel(phaseId, title) {
  if (!phaseId) return '(none yet)';
  if (title) return `${phaseId} · ${title}`;
  return String(phaseId);
}

/**
 * After this long without engine output, a running step reads "no output for
 * N min". It is still running; a quiet model is not a stopped one.
 */
const QUIET_AFTER_MS = 10 * 60 * 1000;

function minutesText(ms) {
  const mins = Math.floor(Math.max(0, ms) / 60000);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * Words for the last engine output of a running step, from
 * `{ at, source: 'output'|'start', quietAfterMs? }` (summarizeLoopState
 * `lastOutput`): "last output 2 min ago", "no output yet · started 3 min ago",
 * then "no output for 12 min" once `quietAfterMs` passes. '' when unknown.
 */
function lastOutputWords(lastOutput, nowMs = Date.now(), opts = {}) {
  if (!lastOutput || !lastOutput.at) return '';
  const at = Date.parse(lastOutput.at);
  if (!Number.isFinite(at)) return '';
  const quiet =
    opts.quietAfterMs != null
      ? opts.quietAfterMs
      : lastOutput.quietAfterMs != null
        ? lastOutput.quietAfterMs
        : QUIET_AFTER_MS;
  const ago = Math.max(0, nowMs - at);
  if (ago >= quiet) return `no output for ${minutesText(ago)}`;
  if (lastOutput.source === 'start') {
    return ago < 60000 ? 'started just now' : `no output yet · started ${minutesText(ago)} ago`;
  }
  return ago < 60000 ? 'last output just now' : `last output ${minutesText(ago)} ago`;
}

module.exports = {
  QUIET_AFTER_MS,
  lastOutputWords,
  LOOP_WORDS,
  LOOP_COLORS,
  PHASE_WORDS,
  SESSION_WORDS,
  plainSessionState,
  plainPhaseState,
  plainLoopState,
  formatElapsed,
  formatBudgetUsed,
  budgetTokenStatusLines,
  phaseLabel,
};
