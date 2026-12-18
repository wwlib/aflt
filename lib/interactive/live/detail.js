'use strict';

/**
 * Pure detail-pane model for the selected row. Returns `{ title, lines }`
 * where each line is `{ text, style }` (style is a styles.js name or a status
 * color role). Words follow spec section 7; raw output stays behind `l`.
 */

const words = require('../../loop-status-words');
const { keysFor, fixStep } = require('./keymap');
const { locationForRow } = require('./rows');

const ENGINE_NAMES = { cursor: 'Cursor', copilot: 'Copilot', opencode: 'OpenCode' };
const LIMIT_WORDS = { maxTokens: 'token', maxRuns: 'agent run', maxHours: 'hour', maxPhases: 'step' };

function line(text, style = 'body') {
  return { text: String(text == null ? '' : text), style };
}

function blank() {
  return line('');
}

function engineName(e) {
  return ENGINE_NAMES[e] || (e ? String(e) : 'default engine');
}

function modelName(id) {
  if (!id) return 'Auto';
  try {
    return require('../../engine-models').friendlyNameFor(id);
  } catch (_) {
    return String(id);
  }
}

/** Compact token count, the same format `aflt usage` prints (shared with lib/usage.js). */
function shortNumber(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return require('../../usage').formatTokenCount(v) || '0';
}

/** "1 run", "9 runs". */
function runsText(runs) {
  return `${runs} run${Number(runs) === 1 ? '' : 's'}`;
}

/** Kinds whose loop is over: its time and cost are final, not "so far". */
const ENDED_KINDS = new Set(['finished', 'failed', 'stopped']);

/**
 * Text of any length as one paragraph (line breaks become spaces). The pane
 * wraps it to its own width, so nothing is cut at a fixed column; only an
 * extreme length is cut, with an ellipsis, to keep the pane readable.
 */
function paragraph(s, max = 1500) {
  const t = String(s || '').replace(/\s*\n\s*/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function capitalize(s) {
  const t = String(s || '');
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

/** Space, folder(s), and project (when it differs from the space name). */
function locationLines(row, snapshot) {
  const { space, folders, project } = locationForRow(row, snapshot);
  const lines = [];
  if (space) lines.push(line(`Home: ${space}`, 'muted'));
  if (folders && folders.length) {
    const label = folders.length === 1 ? 'Folder' : 'Folders';
    lines.push(line(`${label}: ${folders.join(', ')}`, 'muted'));
  }
  if (project) lines.push(line(`Project: ${project}`, 'muted'));
  return lines;
}

function defaultFormatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function limitsText(budget = {}) {
  const parts = [];
  if (budget.maxHours != null) parts.push(`${budget.maxHours} h`);
  if (budget.maxRuns != null) parts.push(`${budget.maxRuns} agent run${Number(budget.maxRuns) === 1 ? '' : 's'}`);
  if (budget.maxTokens != null) parts.push(`${shortNumber(budget.maxTokens)} tokens`);
  if (budget.maxPhases != null) parts.push(`${budget.maxPhases} steps`);
  return parts.length ? parts.join(', ') : 'none';
}

/** Token total from the loop's usage totals (loop.loopUsageTotals); "~… (estimated)" only when nothing was engine-reported. */
function tokensText(usage) {
  const u = usage || {};
  if (u.totalTokens == null) return '';
  return u.accuracy === 'estimated'
    ? `~${shortNumber(u.totalTokens)} tokens (estimated)`
    : `${shortNumber(u.totalTokens)} tokens`;
}

/** Plan writing (`aflt loop init`) usage, when there is any: `{ totalTokens, runs }` or null. */
function planUsageOf(loop) {
  const p = loop && loop.planUsage;
  if (!p || typeof p !== 'object') return null;
  const runs = Number(p.runs) || 0;
  const tokens = p.totalTokens != null && Number.isFinite(Number(p.totalTokens)) ? Number(p.totalTokens) : null;
  return runs || tokens ? { totalTokens: tokens, runs } : null;
}

function stepTokensOf(loop) {
  const b = loop.budget || {};
  const u = loop.usage || {};
  if (u.totalTokens != null) return Number(u.totalTokens);
  return b.tokensUsed != null ? Number(b.tokensUsed) : null;
}

function stepRunsOf(loop) {
  const b = loop.budget || {};
  return b.runsUsed != null ? b.runsUsed : loop.runsUsed;
}

function usageText(loop) {
  const b = loop.budget || {};
  const u = loop.usage || {};
  const bits = [];
  const tokens = u.totalTokens != null ? tokensText(u) : b.tokensUsed != null ? `${shortNumber(b.tokensUsed)} tokens` : '';
  if (tokens) bits.push(tokens);
  const runs = stepRunsOf(loop);
  if (runs != null) bits.push(runsText(runs));
  // With plan writing to show as well, say that these are the loop's own steps (what the limits count).
  return bits.length && planUsageOf(loop) ? `steps used ${bits.join(' · ')}` : bits.join(' · ');
}

/** "Plan writing: 149k tokens · 2 runs (aflt loop init; not counted in limits)", or ''. */
function planText(loop) {
  const p = planUsageOf(loop);
  if (!p) return '';
  const bits = [];
  if (p.totalTokens != null) bits.push(`${shortNumber(p.totalTokens)} tokens`);
  if (p.runs) bits.push(runsText(p.runs));
  return `Plan writing: ${bits.join(' · ')} (aflt loop init; not counted in limits)`;
}

/** Steps plus plan writing, the way `aflt usage` counts the loop's work: "509k tokens · 6 runs", or ''. */
function allUsageText(loop) {
  const p = planUsageOf(loop);
  if (!p) return '';
  const steps = stepTokensOf(loop);
  const bits = [];
  if (steps != null || p.totalTokens != null) bits.push(`${shortNumber((steps || 0) + (p.totalTokens || 0))} tokens`);
  const runs = stepRunsOf(loop);
  bits.push(runsText((Number(runs) || 0) + p.runs));
  return bits.join(' · ');
}

function costText(loop) {
  const gateCost = loop.gate && loop.gate.costSoFar;
  if (gateCost && typeof gateCost === 'object' && gateCost.text) return gateCost.text;
  if (typeof gateCost === 'string') return gateCost;
  const u = loop.usage || {};
  const parts = [];
  const all = allUsageText(loop);
  if (all) parts.push(`${all} in all, with plan writing`);
  else if (u.totalTokens != null) parts.push(tokensText(u));
  if (u.credits != null) parts.push(`${Number(u.credits).toFixed(u.credits < 10 ? 2 : 1)} Copilot credits`);
  if (u.usd != null) parts.push(`($${Number(u.usd).toFixed(2)})`);
  return parts.join(' · ');
}

const HISTORY_WORDS = {
  'loop.started': () => 'loop started',
  'loop.activated': () => 'loop started',
  'loop.continued': () => 'continued with new steps',
  'loop.completed': () => 'loop finished',
  'loop.failed': () => 'loop failed',
  'loop.stopped': () => 'stopped',
  'loop.paused': () => 'paused',
  'loop.resume_requested': () => 'asked to continue',
  'loop.phase.started': (p) => `${p} started`,
  'loop.phase.passed': (p) => `${p} passed`,
  'loop.phase.failed': (p) => `${p} failed`,
  'loop.phase.eval_failed': (p) => `${p} checks failed; fixing`,
  'loop.phase.stalled': (p) => `${p} went quiet and was stopped`,
  'loop.phase.retry': (p) => `trying ${p} again`,
  'loop.phase.planned': () => 'planned new steps',
  'loop.phase.infra_retry': (p) => `${p} retried after a hiccup`,
  'loop.gate.waiting': (p) => `waiting for your OK before ${p}`,
  'loop.gate.approved': (p) => `you approved ${p}`,
  'loop.phase.waiting': (p) => `${p} is waiting on another loop`,
  'loop.phase.wait_done': (p) => `${p} is no longer waiting`,
  'loop.phase.wait_blocked': (p) => `${p} cannot start: a dependency failed`,
  'loop.phase.wait_cycle': (p) => `${p} cannot start: loops wait on each other`,
  'loop.phase.wait_timeout': (p) => `${p} gave up waiting`,
  'loop.engine.failover': () => 'switched to another AI engine',
  'loop.model.updated': () => 'model changed',
  'loop.model.fallback': (p) => `${p} used Auto instead of the chosen model`,
  'loop.budget.updated': () => 'limits changed',
};

function historyLines(loop, fmt) {
  const out = [];
  for (const h of (loop.historyTail || []).slice().reverse()) {
    const fn = h && HISTORY_WORDS[h.event];
    if (!fn) continue;
    out.push(line(`  ${fmt(h.at)} ${fn(h.phaseId || 'a step')}`.trimEnd(), 'muted'));
    if (out.length >= 6) break;
  }
  return out;
}

/** Notes from loop warnings, one per code with a count. */
function noteLines(loop) {
  const byCode = new Map();
  for (const w of loop.warnings || []) {
    if (!w) continue;
    const code = w.code || w.message;
    const prev = byCode.get(code);
    if (prev) prev.count += 1;
    else byCode.set(code, { message: paragraph(w.message || String(w)), count: 1 });
  }
  if (!byCode.size) return [];
  const out = [blank(), line(`Notes (${byCode.size})`, 'title')];
  for (const n of byCode.values()) out.push(line(`  · ${n.message}${n.count > 1 ? `  (x${n.count})` : ''}`, 'muted'));
  return out;
}

function previousPassed(phases, beforeId) {
  let prev = null;
  for (const p of phases || []) {
    if (p.id === beforeId) break;
    if (p.status === 'passed') prev = p;
  }
  return prev;
}

/** Headline and plain explanation of a loop problem (from its diagnosis). */
function problemBlock(loop, status) {
  const d = loop.diagnosis;
  if (!d) return null;
  const details = d.details || {};
  const phases = loop.phases || [];
  switch (d.kind) {
    case 'waiting-approval': {
      const next = details.phaseId || loop.phaseId;
      const prev = previousPassed(phases, next);
      const nextPhase = phases.find((p) => p.id === next);
      const lines = [
        prev
          ? `${prev.id} finished. Before starting ${next} the loop wants your OK.`
          : `Before starting ${next} the loop wants your OK.`,
      ];
      if (nextPhase && nextPhase.title) lines.push(`Next step: "${nextPhase.title}"`);
      return { headline: 'WAITING FOR YOU', lines, color: 'yellow' };
    }
    case 'not-running':
      return { headline: 'NOT RUNNING', lines: ['The loop is set up, but no process is working on it.'], color: 'yellow' };
    case 'runner-dead':
      return { headline: 'NOT RUNNING', lines: ['The process working on this loop stopped unexpectedly.'], color: 'red' };
    case 'budget-exceeded': {
      const what = LIMIT_WORDS[details.field] || 'set';
      const nums = details.used != null && details.limit != null ? ` (${details.used} of ${details.limit})` : '';
      return { headline: 'LIMIT REACHED', lines: [`It reached its ${what} limit${nums}.`], color: 'red' };
    }
    case 'needs-human': {
      const lines = ['It stopped and needs your help.'];
      if (loop.lastError) lines.push(`Reason: ${paragraph(loop.lastError)}`);
      return { headline: 'WAITING FOR YOU', lines, color: 'yellow' };
    }
    case 'phase-failed': {
      const p = details.phaseId || status.phaseId;
      const lines = [p ? `${p} failed.` : 'The loop failed.'];
      if (details.lastError || loop.lastError) lines.push(`Reason: ${paragraph(details.lastError || loop.lastError)}`);
      return { headline: 'FAILED', lines, color: 'red' };
    }
    case 'stopped':
      return { headline: 'STOPPED', lines: ['The loop was stopped.'], color: 'dim' };
    default:
      return null;
  }
}

const KEY_FOR_STEP = {
  approve: 'a',
  'resume-force': 'r',
  'retry-phase': 't',
  'budget-unlimited': 'L',
  'budget-raise': 'L',
  'making-of': 'M',
};

function loopDetail(row, ctx = {}) {
  const loop = row.loop;
  const status = row.status;
  const fmt = ctx.formatTime || defaultFormatTime;
  const phases = loop.phases || [];
  const lines = [...locationLines(row, ctx.snapshot)];
  const idx = phases.findIndex((p) => p.id === status.phaseId);
  const stepText =
    idx >= 0 && !['finished'].includes(status.kind) ? ` · step ${idx + 1} of ${phases.length} · ${status.phaseId}` : '';
  lines.push(line(`${capitalize(status.text)}${stepText}`, status.color));
  const ended = ENDED_KINDS.has(status.kind);
  const started = loop.startedAt ? `Started ${fmt(loop.startedAt)} · ` : '';
  if (status.elapsedMs != null) {
    if (ended) lines.push(line(started ? `${started}ran ${status.elapsed}` : `Ran ${status.elapsed}`));
    else lines.push(line(`${started}${status.elapsed} so far`));
  }
  lines.push(line(`AI: ${engineName(loop.engine)} · ${modelName(loop.model)}`));
  const usage = usageText(loop);
  lines.push(line(`Limits: ${limitsText(loop.budget)}${usage ? ` · ${usage}` : ''}`));
  const plan = planText(loop);
  if (plan) lines.push(line(plan, 'muted'));
  const cost = costText(loop);
  if (cost) lines.push(line(`${ended ? 'Cost' : 'Cost so far'}: ${cost}`));

  const problem = problemBlock(loop, status);
  const keys = keysFor(row, ctx);
  const fix = fixStep(loop);
  if (problem) {
    lines.push(blank());
    lines.push(line(problem.headline, problem.color));
    for (const t of problem.lines) lines.push(line(t));
    const shown = [];
    if (fix) {
      const key = fix.op === 'approve' ? 'a' : 'f';
      shown.push({ key, label: fix.label });
    }
    for (const step of (loop.diagnosis.nextSteps || []).slice(1)) {
      const key = KEY_FOR_STEP[step.action];
      if (!key || shown.some((s) => s.key === key) || !keys.some((k) => k.keys.includes(key))) continue;
      const label = require('./keymap').fixLabel(step.action, loop.diagnosis.details || {});
      if (label) shown.push({ key, label });
    }
    if (problem.headline !== 'STOPPED' || shown.length) {
      for (const s of shown) lines.push(line(`  ${s.key}  ${s.label}`, 'key'));
    }
    if (loop.diagnosis.kind === 'waiting-approval') {
      if (keys.some((k) => k.keys.includes('x'))) lines.push(line('  x  stop the loop', 'key'));
      lines.push(line('  l  read the log first', 'key'));
    }
  }

  if (!['finished', 'failed', 'stopped'].includes(status.kind)) {
    const cur = phases.find((p) => p.id === status.phaseId);
    if (cur) {
      const doing = cur.type === 'plan-next' ? 'planning next steps' : stepWords(loop.step);
      const tryText = loop.attempt ? ` (try ${loop.attempt})` : '';
      lines.push(blank());
      lines.push(line(`Now: ${cur.id}${doing ? `, ${doing}` : ''}${tryText}`));
      const live = liveText(loop, ctx.nowMs != null ? ctx.nowMs : Date.now());
      if (live) lines.push(line(`  ${live}`, live.startsWith('no output for') ? 'yellow' : 'muted'));
    }
  }
  if (loop.waitFor && loop.waitFor.waitingOn) {
    lines.push(blank());
    lines.push(line(`Waiting on ${loop.waitFor.waitingOn}`, 'yellow'));
    for (const d of loop.waitFor.deps || []) {
      if (d.state !== 'met') lines.push(line(`  ${d.reason}`, 'muted'));
    }
    const until = loop.waitFor.timeoutAt ? ` · gives up ${fmt(loop.waitFor.timeoutAt)}` : '';
    lines.push(line(`  No agent calls while it waits${until}`, 'muted'));
  }
  const lastPassed = [...phases].reverse().find((p) => p.status === 'passed');
  if (lastPassed) {
    const score = lastPassed.evalScore != null ? ` (eval score ${lastPassed.evalScore})` : '';
    lines.push(line(`Last: ${lastPassed.id} passed${score}`));
  }
  if (status.kind === 'finished' && loop.continuationCount) {
    lines.push(line(`Continued ${loop.continuationCount} time${loop.continuationCount === 1 ? '' : 's'}`));
  }

  lines.push(...noteLines(loop));
  const recent = historyLines(loop, fmt);
  if (recent.length) {
    lines.push(blank());
    lines.push(line('Recent', 'title'));
    lines.push(...recent);
  }
  return { title: loop.name, lines };
}

/** "last output 2 min ago · 14 calls so far" for the step running now ('' when no engine is working). */
function liveText(loop, nowMs) {
  const lo = loop.lastOutput;
  if (!lo) return '';
  const bits = [];
  const w = words.lastOutputWords(lo, nowMs);
  if (w) bits.push(w);
  if (lo.calls) bits.push(`${lo.calls} call${lo.calls === 1 ? '' : 's'} so far`);
  return bits.join(' · ');
}

function stepWords(step) {
  switch (step) {
    case 'run':
      return 'working';
    case 'eval':
      return 'running checks';
    case 'fix':
      return 'fixing what the checks found';
    case 'gate':
      return 'waiting for your OK';
    case 'wait':
      return 'waiting on another loop';
    default:
      return '';
  }
}

function exchangeLines(extras = {}) {
  const lines = [];
  lines.push(blank());
  lines.push(line('Prompt', 'title'));
  lines.push(line(firstLines(extras.prompt, 6) || '(none)', extras.prompt ? 'body' : 'muted'));
  lines.push(blank());
  lines.push(line('Last reply', 'title'));
  lines.push(line(firstLines(extras.lastReply, 8) || '(none yet)', extras.lastReply ? 'body' : 'muted'));
  if (extras.usage) {
    const u = extras.usage;
    const bits = [];
    if (u.totalTokens != null) bits.push(`${shortNumber(u.totalTokens)} tokens`);
    if (u.credits != null) bits.push(`${Number(u.credits).toFixed(2)} Copilot credits`);
    if (u.usd != null) bits.push(`$${Number(u.usd).toFixed(2)}`);
    if (bits.length) {
      lines.push(blank());
      lines.push(line(`Usage: ${bits.join(' · ')}`));
    }
  }
  if (extras.logTail) {
    lines.push(blank());
    lines.push(line('Log (l for more)', 'title'));
    for (const t of String(extras.logTail).split('\n').filter((x) => x.trim()).slice(-5)) lines.push(line(t, 'muted'));
  }
  return lines;
}

function firstLines(text, n) {
  if (!text) return '';
  return String(text).split('\n').slice(0, n).join('\n');
}

function phaseDetail(row, extras = {}, ctx = {}) {
  const p = row.phase;
  const lines = [...locationLines(row, ctx.snapshot)];
  lines.push(line(`${capitalize(row.word)}${p.title ? ` · ${p.title}` : ''}`, row.color));
  lines.push(line(`Step of ${row.loopName} · ${p.type === 'plan-next' ? 'plans the next steps' : 'build step'}`));
  if (p.attempts) lines.push(line(`Tries: ${p.attempts}`));
  if (p.engine) lines.push(line(`AI: ${engineName(p.engine)}`));
  if (p.evalScore != null) lines.push(line(`Eval score: ${p.evalScore}`));
  if (p.acceptance) lines.push(line(`Done when: ${paragraph(p.acceptance)}`));
  if (p.lastError) lines.push(line(`Reason: ${paragraph(p.lastError)}`, 'error'));
  if (p.sessionId) lines.push(...exchangeLines(extras));
  else {
    lines.push(blank());
    lines.push(line('Not started yet.', 'muted'));
  }
  return { title: `${row.loopName} · ${p.id}`, lines };
}

function sessionDetail(row, extras = {}, ctx = {}) {
  const s = row.session;
  const lines = [...locationLines(row, ctx.snapshot)];
  lines.push(line(capitalize(row.word), row.color));
  lines.push(line(`AI: ${engineName(s.engine)}${s.model ? ` · ${modelName(s.model)}` : ''}`));
  if (row.alert) {
    lines.push(line(row.alert.state === 'failed' ? 'It failed since you last looked.' : 'It finished since you last looked.', row.color));
  }
  lines.push(...exchangeLines(extras));
  return { title: s.title || s.id, lines };
}

function spaceDetail(row) {
  const lines = [...locationLines(row, null)];
  lines.push(line(row.rollup || '', 'body'));
  if (row.needsYou) lines.push(line('Something here needs you.', 'yellow'));
  lines.push(blank());
  lines.push(line('Press enter to fold or unfold. S zips and deletes this home.', 'muted'));
  return { title: row.name || '(space)', lines };
}

function detailFor(row, extras, ctx) {
  if (!row) return null;
  if (row.type === 'space') return spaceDetail(row);
  if (row.type === 'loop') return loopDetail(row, ctx || {});
  if (row.type === 'phase') return phaseDetail(row, extras, ctx || {});
  if (row.type === 'session') return sessionDetail(row, extras, ctx || {});
  return null;
}

module.exports = {
  detailFor,
  locationLines,
  spaceDetail,
  loopDetail,
  phaseDetail,
  sessionDetail,
  problemBlock,
  limitsText,
  engineName,
  modelName,
  shortNumber,
  tokensText,
  liveText,
  HISTORY_WORDS,
  defaultFormatTime,
};
