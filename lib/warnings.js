'use strict';

/**
 * Structured warnings (spec section 7, rule 3).
 *
 * Library code returns warnings as `{ code, message, hint?, field? }` and does
 * not print them; the caller (CLI or aflti) decides what to show. `message` is
 * plain language; `hint` carries the technical fix (field names, flags).
 *
 * A warning is still usable as text: `String(w)`, `${w}`, `[w].join()` and
 * `/re/.test(w)` all give the message, so older string consumers keep working.
 * `JSON.stringify` and spread show only the data fields.
 */

const GENERAL_CODE = 'general';

function withText(warning) {
  Object.defineProperty(warning, 'toString', {
    value() {
      return this.message;
    },
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return warning;
}

/**
 * @param {string} code    stable kebab-case id (dedupe key)
 * @param {string} message plain-language text
 * @param {{ hint?: string, field?: string, [k: string]: any }} [extra]
 */
function makeWarning(code, message, extra = {}) {
  const w = { code: String(code || GENERAL_CODE), message: String(message == null ? '' : message) };
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined || v === null || k === 'code' || k === 'message') continue;
      w[k] = v;
    }
  }
  return withText(w);
}

/** Accept a warning object or a legacy string. */
function toWarning(w) {
  if (w && typeof w === 'object' && typeof w.message === 'string') {
    return typeof w.toString === 'function' && w.toString !== Object.prototype.toString
      ? w
      : withText({ ...w, code: w.code || GENERAL_CODE });
  }
  return makeWarning(GENERAL_CODE, String(w == null ? '' : w));
}

function warningText(w) {
  return toWarning(w).message;
}

function warningKey(w) {
  const x = toWarning(w);
  return `${x.code}\u0000${x.message}`;
}

/** Concatenate warning lists, drop repeats (same code and message), keep order. */
function mergeWarnings(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const item of list || []) {
      const w = toWarning(item);
      const key = warningKey(w);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

/** Group by code for display: [{ code, message, hint, count }]. */
function countByCode(list) {
  const byCode = new Map();
  for (const item of list || []) {
    const w = toWarning(item);
    const hit = byCode.get(w.code);
    if (hit) hit.count += 1;
    else byCode.set(w.code, { code: w.code, message: w.message, hint: w.hint, count: 1 });
  }
  return [...byCode.values()];
}

// One command = one process, so a process-wide set gives "at most once per command".
const printedInProcess = new Set();

function resetPrinted() {
  printedInProcess.clear();
}

/**
 * Print warnings to a stream, each distinct warning once per command.
 * @param {Array} list
 * @param {{ stream?: { write: Function }, seen?: Set<string>, prefix?: string, quiet?: boolean }} [opts]
 * @returns {number} how many lines were printed
 */
function printWarnings(list, opts = {}) {
  if (opts.quiet) return 0;
  const stream = opts.stream || process.stderr;
  const seen = opts.seen || printedInProcess;
  const prefix = opts.prefix != null ? opts.prefix : 'WARNING: ';
  let n = 0;
  for (const item of list || []) {
    const w = toWarning(item);
    const key = warningKey(w);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      stream.write(`${prefix}${w.message}\n`);
      if (w.hint) stream.write(`  ${w.hint}\n`);
      n += 1;
    } catch (_) {
      /* ignore */
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Budget warnings: the one source for loop validation and `loop init` policy.
// ---------------------------------------------------------------------------

/**
 * True when the author wrote an explicit "no limit": "unlimited", "none", or 0.
 * (A missing field is not a choice, so it is not explicit.)
 */
function isExplicitUnlimited(raw) {
  if (raw == null || raw === '') return false;
  const s = String(raw).trim().toLowerCase();
  return s === 'unlimited' || s === 'none' || s === '0';
}

/** A usable cap, or an explicit "unlimited", counts as a decision. */
function isBudgetDecided(raw) {
  return raw != null && raw !== '';
}

/**
 * Warnings about loop limits. Called by `validateDefinition` (loop.js) and
 * `checkLoopPolicy` (loop-init.js); nothing else builds these.
 *
 * A missing `budget.maxPhases` and an explicit `"unlimited"` both mean no cap
 * and neither warns (spec 7.5: respect the user's choice). A caller that wants
 * a note about it anyway passes `warnUnlimitedPhases`.
 *
 * @param {object} rawBudget the budget object as written (before normalizing)
 * @param {{ hasPlanNext: boolean, phaseCount: number, policy?: boolean,
 *   warnUnlimitedPhases?: boolean }} ctx
 *   `policy: true` (the `loop init` checks) also reports a missing run/time
 *   limit (an explicit "unlimited" counts as set) and a phase limit that is
 *   far above the phases defined.
 */
function budgetWarnings(rawBudget, ctx = {}) {
  const budget = rawBudget && typeof rawBudget === 'object' && !Array.isArray(rawBudget) ? rawBudget : {};
  const out = [];
  if (ctx.policy && !isBudgetDecided(budget.maxRuns) && !isBudgetDecided(budget.maxHours)) {
    out.push(
      makeWarning('no-run-limit', 'No run or time limit is set, so the loop can keep going.', {
        field: 'budget.maxRuns',
        hint: 'Set budget.maxRuns or budget.maxHours to a number, or "unlimited" if that is what you want.',
      })
    );
  }
  if (ctx.hasPlanNext) {
    const unlimited = !isBudgetDecided(budget.maxPhases) || isExplicitUnlimited(budget.maxPhases);
    if (unlimited) {
      if (ctx.warnUnlimitedPhases) {
        out.push(
          makeWarning('no-phase-limit', 'No phase limit is set, so planning can keep adding phases.', {
            field: 'budget.maxPhases',
            hint: 'Set budget.maxPhases to a number to cap planning.',
          })
        );
      }
    } else if (ctx.policy) {
      const n = Number(budget.maxPhases);
      if (Number.isFinite(n) && n > Number(ctx.phaseCount || 0) + 6) {
        out.push(
          makeWarning(
            'phase-limit-high',
            `Phase limit ${n} leaves room for more than 3 improve rounds (${ctx.phaseCount} phases defined).`,
            { field: 'budget.maxPhases' }
          )
        );
      }
    }
  }
  return out;
}

module.exports = {
  GENERAL_CODE,
  makeWarning,
  toWarning,
  warningText,
  warningKey,
  mergeWarnings,
  countByCode,
  printWarnings,
  resetPrinted,
  isExplicitUnlimited,
  budgetWarnings,
};
