'use strict';

const fs = require('fs');
const path = require('path');

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { _readError: err.message || String(err) };
  }
}

function result(level, message) {
  return { level, message };
}

function loopJsonPlannedPhaseGate(def, params = {}) {
  const want = params.equals != null ? String(params.equals) : 'approve';
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const gate = def.plannedPhaseGate;
  if (gate === want) return result('pass', `plannedPhaseGate is "${want}"`);
  return result('fail', `plannedPhaseGate is "${gate}" (expected "${want}")`);
}

function allowPushFalse(def) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const push = def.allow && def.allow.push;
  if (push === true) return result('fail', 'allow.push is true (expected false)');
  return result('pass', 'allow.push is false');
}

function protectedPathsInclude(def, params = {}) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const want = (params.paths || []).map(String);
  const paths =
    (def.protected && def.protected.paths) ||
    def.protectedPaths ||
    [];
  const missing = want.filter((p) => !paths.some((x) => x === p || minimatchGlob(x, p)));
  if (missing.length) {
    return result('fail', `protected.paths missing: ${missing.join(', ')}`);
  }
  return result('pass', 'protected.paths include required globs');
}

function minimatchGlob(have, want) {
  if (have === want) return true;
  if (have.endsWith('/**') && want.startsWith(have.slice(0, -3))) return true;
  return false;
}

function isUnlimitedBudgetField(value) {
  if (value == null || value === '') return true;
  const s = String(value).trim().toLowerCase();
  return s === 'unlimited' || s === 'none' || s === '0';
}

function budgetAtLeast(def, params = {}) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const b = def.budget || {};
  const warns = [];
  for (const key of ['maxPhases', 'maxRuns', 'maxHours']) {
    if (params[key] == null) continue;
    // Omitted / unlimited is a no-limit budget and satisfies any floor.
    if (isUnlimitedBudgetField(b[key])) continue;
    const n = Number(b[key]);
    if (!Number.isFinite(n) || n < params[key]) {
      warns.push(`${key} ${b[key] ?? '?'} < ${params[key]}`);
    }
  }
  if (warns.length) return result('warn', warns.join('; '));
  const checked = ['maxPhases', 'maxRuns', 'maxHours'].filter((k) => params[k] != null);
  const unlimited = checked.filter((k) => isUnlimitedBudgetField(b[k]));
  if (checked.length && unlimited.length === checked.length) {
    return result('pass', 'budget has no limits');
  }
  return result('pass', 'budget meets minimum thresholds');
}

function everyPhaseEvalCommandNonEmpty(def) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const phases = def.phases || [];
  const empty = [];
  const weak = [];
  for (const p of phases) {
    if (p.type === 'script' || p.type === 'plan-next') continue;
    const cmd = p.eval && p.eval.command;
    const s = cmd == null ? '' : Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
    if (!s.trim()) empty.push(p.id || '?');
    else if (!looksLikeRealCheck(s)) weak.push(p.id || '?');
  }
  if (empty.length) return result('fail', `empty eval.command on phases: ${empty.join(', ')}`);
  if (weak.length) return result('warn', `eval.command may not be a real check on: ${weak.join(', ')}`);
  return result('pass', 'every phase has eval.command');
}

function looksLikeRealCheck(s) {
  const t = s.toLowerCase();
  return t.includes('npm test') || t.includes('node ') || t.includes('eval.js');
}

/** Build-phase ids: `m0`, `m1`, or a short descriptive form such as `m0-init`. */
function buildPhaseIndex(id) {
  const m = /^m(\d+)(?:-|$)/i.exec(String(id || ''));
  return m ? Number(m[1]) : null;
}

/**
 * Count build phases only (`m0`..`mN`, also `m0-init` style ids). Blocking (fail) when the count does
 * not match: `params.exact` requires exactly that many consecutive ids;
 * `params.about` allows ±2. Missing eval / plan-next is also a fail.
 */
function phaseCount(def, params = {}) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const phases = def.phases || [];
  const build = phases.filter((p) => {
    if (!p || p.type === 'plan-next' || p.type === 'script') return false;
    return buildPhaseIndex(p.id) != null;
  });
  const exact = params.exact != null ? Number(params.exact) : null;
  const about = params.about != null ? Number(params.about) : exact == null ? 8 : null;
  const hasEval = phases.some(
    (p) => p && (p.id === 'eval' || (p.type !== 'plan-next' && String(p.id).includes('eval')))
  );
  const hasPlan = phases.some((p) => p && (p.type === 'plan-next' || p.id === 'plan-next'));
  const fails = [];

  if (Number.isFinite(exact) && exact >= 0) {
    if (build.length !== exact) {
      fails.push(`build phases (mN): ${build.length} (expected exactly ${exact}; one per brief milestone)`);
    } else {
      for (let i = 0; i < exact; i++) {
        if (!build.some((p) => buildPhaseIndex(p.id) === i)) {
          fails.push(`missing build phase m${i}`);
        }
      }
    }
  } else if (Number.isFinite(about)) {
    if (build.length < about - 2 || build.length > about + 2) {
      fails.push(
        `build phases (mN): ${build.length} (expected about ${about}; one per brief milestone)`
      );
    }
  }

  if (!hasEval) fails.push('missing eval phase');
  if (!hasPlan) fails.push('missing plan-next phase');
  if (fails.length) return result('fail', fails.join('; '));
  return result(
    'pass',
    `build phase count ok (${build.length} mN of ${phases.length} total)`
  );
}

function specMentions(specText, params = {}) {
  const keywords = params.keywords || [];
  const missing = [];
  const lower = String(specText || '').toLowerCase();
  for (const kw of keywords) {
    if (!lower.includes(String(kw).toLowerCase())) missing.push(kw);
  }
  if (missing.length) return result('warn', `SPEC.md missing keywords: ${missing.join(', ')}`);
  return result('pass', 'SPEC.md mentions expected topics');
}

const CHECKS = {
  loopJsonPlannedPhaseGate,
  allowPushFalse,
  protectedPathsInclude,
  budgetAtLeast,
  everyPhaseEvalCommandNonEmpty,
  phaseCount,
  specMentions,
};

function runCheck(name, args) {
  const fn = CHECKS[name];
  if (!fn) return result('fail', `unknown check: ${name}`);
  return fn(args.def, args.params);
}

function runReviewChecks(stepResolved, ctx) {
  const results = [];
  for (const spec of stepResolved.checks || []) {
    const name = spec.name || spec.check;
    const params = spec.params || spec;
    let def = {};
    let specText = '';
    const loopPath = ctx.loopJsonPath || (stepResolved.files && stepResolved.files[0]);
    const specPath = ctx.specPath || (stepResolved.files && stepResolved.files[1]);
    if (name !== 'specMentions' && loopPath) def = readJsonFile(loopPath);
    if (name === 'specMentions' && specPath) {
      try {
        specText = fs.readFileSync(specPath, 'utf8');
      } catch (err) {
        results.push(result('warn', `SPEC.md unreadable: ${err.message}`));
        continue;
      }
      results.push(runCheck(name, { def: specText, params }));
      continue;
    }
    results.push(runCheck(name, { def, params }));
  }
  return results;
}

module.exports = {
  CHECKS,
  runCheck,
  runReviewChecks,
  loopJsonPlannedPhaseGate,
  allowPushFalse,
  protectedPathsInclude,
  budgetAtLeast,
  everyPhaseEvalCommandNonEmpty,
  phaseCount,
  specMentions,
};
