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

function budgetAtLeast(def, params = {}) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const b = def.budget || {};
  const issues = [];
  const warns = [];
  if (params.maxPhases != null && (b.maxPhases == null || b.maxPhases < params.maxPhases)) {
    warns.push(`maxPhases ${b.maxPhases ?? '?'} < ${params.maxPhases}`);
  }
  if (params.maxRuns != null && (b.maxRuns == null || b.maxRuns < params.maxRuns)) {
    warns.push(`maxRuns ${b.maxRuns ?? '?'} < ${params.maxRuns}`);
  }
  if (params.maxHours != null && (b.maxHours == null || b.maxHours < params.maxHours)) {
    warns.push(`maxHours ${b.maxHours ?? '?'} < ${params.maxHours}`);
  }
  if (warns.length) return result('warn', warns.join('; '));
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

function phaseCount(def, params = {}) {
  if (def._readError) return result('fail', `loop.json: ${def._readError}`);
  const phases = def.phases || [];
  const build = phases.filter((p) => /^m\d+$/i.test(p.id || '') || (p.id && !['eval', 'plan-next'].includes(p.id)));
  const about = params.about != null ? Number(params.about) : 8;
  const hasEval = phases.some((p) => p.id === 'eval' || (p.type !== 'plan-next' && String(p.id).includes('eval')));
  const hasPlan = phases.some((p) => p.type === 'plan-next' || p.id === 'plan-next');
  const msgs = [];
  if (build.length < about - 2 || build.length > about + 4) {
    msgs.push(`build-ish phases: ${build.length} (expected about ${about} m0..m7 plus eval/plan-next)`);
  }
  if (!hasEval) msgs.push('missing eval phase');
  if (!hasPlan) msgs.push('missing plan-next phase');
  if (msgs.length) return result('warn', msgs.join('; '));
  return result('pass', `phase count looks reasonable (${phases.length} total)`);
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