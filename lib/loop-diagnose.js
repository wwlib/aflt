'use strict';

/**
 * Generic loop failure / attention diagnosis shared by the CLI, aflti and the
 * optional dashboard viewer. Pure-ish: given a status report (and optional
 * extras), returns a structured diagnosis with plain-language reason and
 * nextSteps (CLI commands plus action ids any UI can bind).
 */

const path = require('path');
const spaceLib = require('./space');
const words = require('./loop-status-words');

const SEVERITY = { error: 'error', warning: 'warning', info: 'info' };

function spaceFlag(space) {
  if (!space || space === '(none)' || space === 'default') return '';
  return ` --space ${shellQuote(space)}`;
}

/**
 * Resolve the named space for CLI hints: explicit opts/report → home path →
 * currentSpaceName. Never invents a default space.
 */
function resolveDiagnosisSpace(report, opts = {}) {
  const candidates = [
    opts.space,
    report && report.space,
    spaceLib.namedSpaceFromHome(opts.home),
    spaceLib.namedSpaceFromHome(report && report.home),
  ];
  try {
    candidates.push(require('./util').currentSpaceName());
  } catch (_) {
    /* ignore */
  }
  for (const c of candidates) {
    if (c == null) continue;
    const s = String(c).trim();
    if (!s || s === '(none)' || s === 'default') continue;
    try {
      return require('./util').validateSpaceName(s);
    } catch (_) {
      return s;
    }
  }
  return null;
}

function makingOfPath(loopName, space) {
  const base = `/making-of/${encodeURIComponent(loopName)}`;
  if (!space) return base;
  return `${base}?space=${encodeURIComponent(space)}`;
}

function shellQuote(s) {
  const t = String(s);
  if (/^[A-Za-z0-9_./:@+=,-]+$/.test(t)) return t;
  return `'${t.replace(/'/g, `'\\''`)}'`;
}

function step(label, cli, action = null, opts = {}) {
  return {
    label: String(label),
    cli: cli != null ? String(cli) : null,
    action: action != null ? String(action) : null,
    confirm: Boolean(opts.confirm),
    inputs: opts.inputs || null,
  };
}

/**
 * Whether space-local notify is configured (spaces do not inherit a global hook).
 */
function spaceNotifyStatus(opts = {}) {
  const home = opts.home || null;
  if (!home) {
    return { enabled: false, hint: null };
  }
  let cfg = null;
  try {
    const raw = require('fs').readFileSync(path.join(home, 'config.json'), 'utf8');
    cfg = JSON.parse(raw);
  } catch (_) {
    cfg = null;
  }
  const enabled = spaceLib.spaceNotifyEnabled(cfg);
  const space = opts.space || null;
  const flag = spaceFlag(space);
  const hint = enabled
    ? null
    : `Notifications are off for this space (spaces do not inherit a global notify hook). ` +
      `Set notify.url in the space config.json, then test with: ` +
      `aflt${flag} notify test` +
      ` (or export AFLT_NOTIFY_URL while AGENTFLEET_HOME points at the space).`;
  return { enabled, hint };
}

function parseBudgetExceeded(lastError) {
  const s = String(lastError || '');
  let m = s.match(/budget maxTokens exceeded \(([^/]+)\/([^)]+)\)/i);
  if (m) {
    return { field: 'maxTokens', used: Number(m[1]), limit: Number(m[2]), label: 'token' };
  }
  m = s.match(/budget maxRuns exceeded \(([^/]+)\/([^)]+)\)/i);
  if (m) {
    return { field: 'maxRuns', used: Number(m[1]), limit: Number(m[2]), label: 'run' };
  }
  m = s.match(/budget maxHours exceeded \(([^/]+)\/([^)]+)\)/i);
  if (m) {
    return { field: 'maxHours', used: Number(m[1]), limit: Number(m[2]), label: 'hour' };
  }
  m = s.match(/budget maxPhases exceeded \(([^/]+)\/([^)]+)\)/i);
  if (m) {
    return { field: 'maxPhases', used: Number(m[1]), limit: Number(m[2]), label: 'phase' };
  }
  if (/budget max(Tokens|Runs|Hours|Phases) exceeded/i.test(s)) {
    return { field: 'budget', used: null, limit: null, label: 'budget' };
  }
  return null;
}

function isRunnerDeadReport(report, opts = {}) {
  if (!report) return false;
  const recovery = report.runnerRecovery || (opts.state && opts.state.runnerRecovery) || null;
  if (recovery && recovery.reason === 'runner-dead') return true;
  const lock = report.lock || null;
  if (
    (report.status === 'running' || report.status === 'pending') &&
    lock &&
    lock.pid &&
    lock.alive === false &&
    (!lock.host || lock.sameHost !== false)
  ) {
    // Prefer library check when available.
    try {
      const loop = require('./loop');
      if (typeof loop.lockIsDeadOnThisHost === 'function' && loop.lockIsDeadOnThisHost(lock)) {
        return true;
      }
    } catch (_) {
      /* fall through */
    }
    if (lock.alive === false) return true;
  }
  if (report.status === 'running' && !lock && report.lockAlive === false) return true;
  return false;
}

/**
 * Whether a live runner process holds the loop. Returns null when the report
 * carries no runner information at all (hand-built or partial reports), so
 * callers never claim "not running" without evidence.
 *
 * @param {object} report
 * @returns {boolean|null}
 */
function runnerLiveOf(report) {
  if (!report || typeof report !== 'object') return null;
  if (report.runnerPid != null) return true;
  if (report.lock && report.lock.alive) return true;
  if (report.lockAlive === true) return true;
  const hasInfo =
    'runnerPid' in report ||
    'lock' in report ||
    report.lockAlive === false;
  return hasInfo ? false : null;
}

/**
 * @param {object} report statusReport / summarizeLoopState row
 * @param {object} [opts]
 * @param {string|null} [opts.space] named space for CLI flags
 * @param {string|null} [opts.home] space fleet home (notify check)
 * @param {object|null} [opts.state] raw state (runnerRecovery)
 * @returns {object|null} diagnosis or null when nothing actionable
 */
function diagnoseLoop(report, opts = {}) {
  if (!report || !report.name) return null;
  const name = String(report.name);
  const space = resolveDiagnosisSpace(report, opts);
  const flag = spaceFlag(space);
  const status = String(report.status || '');
  const home = opts.home || null;

  // 1. Approval gate
  if ((report.gate && report.gate.waiting) || status === 'waiting') {
    const phaseId = (report.gate && report.gate.phaseId) || report.phaseId || '?';
    const notify = spaceNotifyStatus({ home, space });
    const nextSteps = [
      step('Approve gate', `aflt${flag} loop approve ${name}`, 'approve'),
      step('Then resume', `aflt${flag} loop resume ${name}`, 'resume'),
    ];
    return {
      kind: 'waiting-approval',
      severity: SEVERITY.warning,
      reason: `Waiting for approval before phase ${phaseId}.`,
      details: {
        phaseId,
        costSoFar: (report.gate && report.gate.costSoFar) || null,
        notifyEnabled: notify.enabled,
        notifyHint: notify.hint,
      },
      nextSteps,
      warnings: notify.hint ? [notify.hint] : [],
    };
  }

  // 2. Dead runner
  if (isRunnerDeadReport(report, opts)) {
    const pid = report.lock && report.lock.pid != null ? report.lock.pid : null;
    return {
      kind: 'runner-dead',
      severity: SEVERITY.error,
      reason: 'Runner stopped unexpectedly' + (pid != null ? ` (pid ${pid} is not running).` : '.'),
      details: {
        deadPid: pid,
        recovery: (opts.state && opts.state.runnerRecovery) || report.runnerRecovery || null,
      },
      nextSteps: [
        step(
          'Resume (force)',
          `aflt${flag} loop resume ${name} --force`,
          'resume-force',
          { confirm: true }
        ),
      ],
      warnings: [],
    };
  }

  // 2b. Active or pending, but no live runner holds the loop.
  if ((status === 'running' || status === 'pending') && runnerLiveOf(report) === false) {
    const phaseId = report.phaseId || report.lastPhaseId || null;
    return {
      kind: 'not-running',
      severity: SEVERITY.warning,
      reason: 'Nothing is running this loop right now.',
      details: { phaseId, status },
      nextSteps: [step('Start it now', `aflt${flag} loop resume ${name} --detach`, 'resume')],
      warnings: [],
    };
  }

  // 3. Budget exceeded
  const budgetHit =
    parseBudgetExceeded(report.lastError) ||
    (status === 'failed' && report.budget && report.lastError && /budget/i.test(report.lastError)
      ? parseBudgetExceeded(report.lastError)
      : null);
  if (budgetHit || (status === 'failed' && /budget max/i.test(String(report.lastError || '')))) {
    const hit = budgetHit || { field: 'budget', used: null, limit: null, label: 'budget' };
    const used =
      hit.used != null
        ? hit.used
        : hit.field === 'maxTokens'
          ? report.budget && report.budget.tokensUsed
          : hit.field === 'maxRuns'
            ? report.budget && report.budget.runsUsed
            : hit.field === 'maxHours'
              ? report.budget && report.budget.hoursUsed
              : null;
    const limit =
      hit.limit != null
        ? hit.limit
        : report.budget
          ? report.budget[hit.field]
          : null;
    const fieldFlag =
      hit.field === 'maxTokens'
        ? '--max-tokens'
        : hit.field === 'maxRuns'
          ? '--max-runs'
          : hit.field === 'maxHours'
            ? '--max-hours'
            : '--max-runs';
    return {
      kind: 'budget-exceeded',
      severity: SEVERITY.error,
      reason:
        hit.field === 'budget'
          ? `Budget exceeded: ${report.lastError || 'limit reached'}.`
          : `Budget ${hit.field} exceeded` +
            (used != null && limit != null ? ` (${used}/${limit}).` : '.'),
      details: {
        field: hit.field,
        used,
        limit,
        budget: report.budget || null,
      },
      nextSteps: [
        step(
          'Raise limit',
          `aflt${flag} loop budget ${name} ${fieldFlag} N --resume`,
          'budget-raise',
          {
            confirm: true,
            inputs: [{ name: hit.field === 'budget' ? 'maxRuns' : hit.field, label: 'New limit' }],
          }
        ),
        step(
          'Remove limit',
          `aflt${flag} loop budget ${name} ${fieldFlag} unlimited --resume`,
          'budget-unlimited',
          {
            confirm: true,
            inputs: [{ name: hit.field === 'budget' ? 'maxRuns' : hit.field, label: 'Remove limit' }],
          }
        ),
        step('Resume only', `aflt${flag} loop resume ${name} --force`, 'resume-force', {
          confirm: true,
        }),
      ],
      warnings: [],
    };
  }

  // 4. Needs human
  if (status === 'needs_human') {
    return {
      kind: 'needs-human',
      severity: SEVERITY.warning,
      reason: report.lastError
        ? `Needs human attention: ${report.lastError}`
        : 'Loop needs human attention before it can continue.',
      details: { phaseId: report.phaseId || null },
      nextSteps: [
        step('Resume after addressing', `aflt${flag} loop resume ${name} --force`, 'resume-force', {
          confirm: true,
        }),
      ],
      warnings: [],
    };
  }

  // 5. Phase / loop failed
  if (status === 'failed') {
    const phaseId = report.phaseId || report.lastPhaseId || null;
    const evalText =
      report.currentEval && report.currentEval.text
        ? String(report.currentEval.text).slice(0, 800)
        : null;
    const makingOf = makingOfPath(name, space);
    const protMatch = String(report.lastError || '').match(
      /protected path\(s\) changed since base [0-9a-f]+:\s*([^\n]+?)(?:\.\s|$)/i
    );
    const protFiles = protMatch
      ? protMatch[1]
          .replace(/\.\s*$/, '')
          .split(',')
          .map((s) => s.trim().replace(/\s+\(matched [^)]*\)$/, ''))
          .filter(Boolean)
      : [];
    const protectedOnlyBudget =
      protFiles.length === 1 && protFiles[0] === '.agentfleet/loop.json';
    // When the only listed violation is loop.json (budget edits), retry/resume
    // are safe after updateLoopBudget — the protected check ignores budget-only diffs.
    return {
      kind: 'phase-failed',
      severity: SEVERITY.error,
      reason: report.lastError
        ? `Phase failed: ${String(report.lastError).split('\n')[0]}`
        : `Loop failed` + (phaseId ? ` at phase ${phaseId}.` : '.'),
      details: {
        phaseId,
        lastError: report.lastError || null,
        evalTail: evalText,
        logPath: makingOf,
        makingOfPath: makingOf,
        space: space || null,
        attempt: report.attempt != null ? report.attempt : null,
        protectedBudgetOnly: Boolean(protectedOnlyBudget),
      },
      nextSteps: [
        step(
          'Retry phase',
          phaseId
            ? `aflt${flag} loop retry ${name} --phase ${phaseId}`
            : `aflt${flag} loop retry ${name}`,
          'retry-phase',
          { confirm: true }
        ),
        step('Resume (force)', `aflt${flag} loop resume ${name} --force`, 'resume-force', {
          confirm: true,
        }),
        step(
          'Open Making of',
          `aflt${flag} making-of ${name}`,
          'making-of'
        ),
      ],
      warnings: [],
    };
  }

  // Running with live lock / healthy pending — no diagnosis banner.
  if (status === 'running' || status === 'pending' || status === 'paused' || status === 'completed') {
    return null;
  }

  if (status === 'stopped') {
    return {
      kind: 'stopped',
      severity: SEVERITY.info,
      reason: 'Loop was stopped.',
      details: { phaseId: report.phaseId || null },
      nextSteps: [
        step('Resume (force)', `aflt${flag} loop resume ${name} --force`, 'resume-force', {
          confirm: true,
        }),
      ],
      warnings: [],
    };
  }

  return null;
}

/**
 * Plain-language status for one loop (spec section 7 words). One source for the
 * CLI, aflti, and the dashboard; internal names stay out of the result.
 *
 * @param {object} report statusReport / summarizeLoopState row
 * @param {object} [opts] same as diagnoseLoop, plus `diagnosis` to reuse one
 * @returns {{
 *   kind: string, word: string, detail: string|null, text: string, color: string,
 *   runnerLive: boolean|null, phaseId: string|null, phase: string, elapsedMs: number|null,
 *   elapsed: string, tokens: string, runs: string, problem: string|null,
 *   nextStep: object|null
 * }}
 */
function plainStatus(report, opts = {}) {
  const r = report && typeof report === 'object' ? report : {};
  const status = String(r.status || 'pending').toLowerCase();
  const runnerLive = runnerLiveOf(r);
  let kind;
  let detail = null;
  if ((r.gate && r.gate.waiting) || status === 'waiting') {
    kind = 'waiting';
    detail = 'approval';
  } else if (status === 'needs_human') {
    kind = 'waiting';
    detail = 'needs help';
  } else if (status === 'running' && r.waitFor && r.waitFor.waitingOn && runnerLive !== false) {
    // Waiting on another loop's phase or a file: the runner is alive and makes no agent calls.
    kind = 'waiting-on';
    detail = r.waitFor.waitingOn;
  } else if (status === 'completed' || status === 'done') {
    kind = 'finished';
  } else if (status === 'failed') {
    kind = 'failed';
  } else if (status === 'paused') {
    kind = 'paused';
  } else if (status === 'stopped') {
    kind = 'stopped';
  } else if (status === 'running' || status === 'pending' || status === 'queued') {
    if (runnerLive === false) kind = 'not-running';
    else kind = status === 'running' ? 'running' : 'starting';
  } else {
    kind = status;
  }
  const word = kind === 'waiting-on' ? `waiting on ${detail}` : words.LOOP_WORDS[kind] || kind;
  const text = detail && kind !== 'waiting-on' ? `${word} (${detail})` : word;

  let diagnosis = opts.diagnosis !== undefined ? opts.diagnosis : r.diagnosis;
  if (diagnosis === undefined) {
    try {
      diagnosis = diagnoseLoop(r, opts);
    } catch (_) {
      diagnosis = null;
    }
  }
  let nextStep = null;
  if (diagnosis && Array.isArray(diagnosis.nextSteps) && diagnosis.nextSteps.length) {
    const first = diagnosis.nextSteps[0];
    nextStep = {
      label: diagnosis.kind === 'waiting-approval' ? 'Approve' : first.label,
      cli: first.cli || null,
      action: first.action || null,
    };
  }

  const budget = r.budget || {};
  const phaseId = r.phaseId || r.lastPhaseId || null;
  const elapsedMs = Number.isFinite(Number(r.elapsedMs)) ? Number(r.elapsedMs) : null;
  return {
    kind,
    word,
    detail,
    text,
    color: words.LOOP_COLORS[kind] || 'dim',
    runnerLive,
    phaseId,
    phase: words.phaseLabel(phaseId, r.phaseTitle),
    elapsedMs,
    elapsed: words.formatElapsed(elapsedMs),
    tokens: words.formatBudgetUsed(budget.tokensUsed, budget.maxTokens),
    runs: words.formatBudgetUsed(budget.runsUsed, budget.maxRuns),
    problem: diagnosis ? diagnosis.reason || null : null,
    nextStep,
  };
}

/**
 * Format a short human block for CLI (stdout/stderr).
 */
function formatDiagnosisText(diagnosis, opts = {}) {
  if (!diagnosis) return '';
  const lines = [];
  const title =
    diagnosis.severity === 'error'
      ? 'FAILURE'
      : diagnosis.severity === 'warning'
        ? 'ATTENTION'
        : 'NOTE';
  lines.push(`── ${title}: ${diagnosis.reason}`);
  if (diagnosis.details) {
    const d = diagnosis.details;
    if (d.used != null && d.limit != null) {
      lines.push(`   used/limit: ${d.used}/${d.limit}`);
    }
    if (d.evalTail) {
      const tail = String(d.evalTail).trim().split('\n').slice(-6).join('\n');
      lines.push('   eval tail:');
      for (const line of tail.split('\n')) lines.push(`     ${line}`);
    }
  }
  if (Array.isArray(diagnosis.warnings)) {
    for (const w of diagnosis.warnings) lines.push(`   ! ${w}`);
  }
  if (Array.isArray(diagnosis.nextSteps) && diagnosis.nextSteps.length) {
    lines.push('   Next steps:');
    for (const s of diagnosis.nextSteps) {
      if (s.cli) lines.push(`     • ${s.label}: ${s.cli}`);
      else lines.push(`     • ${s.label}`);
    }
  }
  return lines.join('\n') + (opts.trailingNewline === false ? '' : '\n');
}

module.exports = {
  SEVERITY,
  diagnoseLoop,
  plainStatus,
  runnerLiveOf,
  plainLoopState: words.plainLoopState,
  plainPhaseState: words.plainPhaseState,
  plainSessionState: words.plainSessionState,
  formatElapsed: words.formatElapsed,
  formatBudgetUsed: words.formatBudgetUsed,
  phaseLabel: words.phaseLabel,
  formatDiagnosisText,
  spaceNotifyStatus,
  parseBudgetExceeded,
  isRunnerDeadReport,
  spaceFlag,
  resolveDiagnosisSpace,
  makingOfPath,
};
