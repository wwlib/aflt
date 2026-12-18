'use strict';

const path = require('path');
const fs = require('fs');
const readDeny = require('./read-deny');
const holdoutLib = require('./holdout');
const config = require('./config');

const REPORT_MODES = new Set(['every-round', 'on-pass', 'never']);

function normalizeHoldout(raw, label, opts = {}) {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${label}: holdout must be an object` };
  }
  const readDenyNorm = readDeny.normalizeReadDeny(raw.readDeny, `${label}.readDeny`);
  if (!readDenyNorm.ok) return readDenyNorm;
  const scorer =
    raw.scorer != null && String(raw.scorer).trim() !== '' ? String(raw.scorer).trim() : null;
  if (!scorer && !readDenyNorm.value) {
    return { ok: false, error: `${label}: holdout needs scorer and/or readDeny` };
  }
  let report = 'every-round';
  if (raw.report != null) {
    report = String(raw.report).trim();
    if (!REPORT_MODES.has(report)) {
      return { ok: false, error: `${label}: holdout.report must be every-round, on-pass, or never` };
    }
  }
  let select = false;
  if (raw.select != null) {
    if (typeof raw.select !== 'boolean') {
      return { ok: false, error: `${label}: holdout.select must be a boolean` };
    }
    select = raw.select;
  }
  if (select) {
    return { ok: false, error: `${label}: holdout.select must be false (holdout never gates phases)` };
  }
  let judge = null;
  if (raw.judge != null) {
    if (typeof raw.judge !== 'object' || Array.isArray(raw.judge)) {
      return { ok: false, error: `${label}: holdout.judge must be { engine, model? }` };
    }
    try {
      judge = {
        engine: config.validateEngine(raw.judge.engine),
        model: raw.judge.model != null ? String(raw.judge.model) : null,
      };
    } catch (err) {
      return { ok: false, error: `${label}: holdout.judge: ${err.message}` };
    }
  }
  const predictions =
    raw.predictions != null && String(raw.predictions).trim()
      ? String(raw.predictions).trim()
      : 'eval/holdout-predictions.json';
  return {
    ok: true,
    value: {
      scorer,
      readDeny: readDenyNorm.value,
      report,
      select,
      judge,
      predictions,
      ...(raw.dir != null && String(raw.dir).trim()
        ? { dir: String(raw.dir).trim() }
        : {}),
    },
  };
}

function effectiveReadDeny(definition) {
  const h = definition && definition.holdout;
  if (!h || !h.readDeny || !h.readDeny.length) return null;
  return h.readDeny;
}

function shouldRunHoldoutReport(definition, phasePassed) {
  const h = definition && definition.holdout;
  if (!h || !h.scorer) return false;
  if (h.report === 'never') return false;
  if (h.report === 'on-pass' && !phasePassed) return false;
  return true;
}

function parseCommandLine(cmd) {
  if (Array.isArray(cmd)) return cmd.map(String);
  const s = String(cmd);
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
  return out;
}

/**
 * Run holdout scorer (report-only). Never throws; returns { ok, result?, error? }.
 */
async function runHoldoutReport(state, phase, phaseState, opts = {}) {
  const def = state.definition;
  const holdout = def && def.holdout;
  if (!holdout || !holdout.scorer) return { ok: true, skipped: true };
  const cwd = def.cwd;
  const predictionsRel = holdout.predictions || 'eval/holdout-predictions.json';
  const predictionsPath = path.isAbsolute(predictionsRel)
    ? predictionsRel
    : path.join(cwd, predictionsRel);
  const vars = {
    predictions: predictionsPath,
    cwd,
    phase: phase.id,
    loop: state.name,
  };
  const cmdStr = holdoutLib.substituteHoldoutCommand(holdout.scorer, vars);
  const argv = parseCommandLine(cmdStr);
  if (typeof opts.runEval !== 'function') {
    return { ok: false, error: 'runEval missing' };
  }
  const env = { ...(opts.env || process.env) };
  if (holdout.judge) {
    env.AFLT_HOLDOUT_JUDGE_ENGINE = holdout.judge.engine;
    if (holdout.judge.model) env.AFLT_HOLDOUT_JUDGE_MODEL = holdout.judge.model;
  }
  const evalResult = await opts.runEval(
    { command: argv, exitCode: 0, cwd },
    { baseCwd: cwd, definitionDir: opts.definitionDir, env }
  );
  let parsed = null;
  const text = `${evalResult.stdout || ''}\n${evalResult.stderr || ''}`;
  if (typeof opts.parseScoreJson === 'function') {
    parsed = opts.parseScoreJson(text);
  }
  const record = {
    at: new Date().toISOString(),
    phaseId: phase.id,
    attempt: state.attempt,
    code: evalResult.code,
    overall: parsed && parsed.overall != null ? Number(parsed.overall) : null,
    judgeParseFailures:
      parsed && parsed.judgeParseFailures != null ? Number(parsed.judgeParseFailures) : null,
    devOverall: phaseState.evalScore != null ? phaseState.evalScore : null,
    reportOnly: true,
  };
  if (!Array.isArray(state.holdoutHistory)) state.holdoutHistory = [];
  state.holdoutHistory.push(record);
  phaseState.holdout = record;
  if (opts.saveState) opts.saveState(state);
  return {
    ok: evalResult.code === 0,
    record,
    evalResult,
    parsed,
    error: evalResult.code !== 0 ? 'holdout scorer exited non-zero' : null,
  };
}

function holdoutStatusForState(state) {
  const hist = Array.isArray(state.holdoutHistory) ? state.holdoutHistory : [];
  const last = hist.length ? hist[hist.length - 1] : null;
  return {
    rounds: hist.length,
    last,
    series: hist.map((h, i) => ({
      round: i + 1,
      phaseId: h.phaseId,
      devOverall: h.devOverall,
      holdoutOverall: h.overall,
      at: h.at,
    })),
  };
}

function snapshotHoldoutScorer(definition, loopDirAbs) {
  if (!definition || !definition.holdout || !definition.holdout.scorer) return;
  const loopSnapshot = require('./loop-snapshot');
  const root = definition.cwd;
  const scorer = definition.holdout.scorer;
  const tokens = parseCommandLine(scorer);
  const outside = loopSnapshot.outsideFileTokens(tokens, root);
  if (!outside.length) return;
  const fakePhase = { id: 'holdout', eval: { command: tokens } };
  loopSnapshot.snapshotLoopFiles(
    { cwd: root, phases: [fakePhase] },
    loopDirAbs,
    { refresh: true }
  );
  if (fakePhase.eval.command) {
    definition.holdout.scorerSource = scorer;
    definition.holdout.scorer = Array.isArray(fakePhase.eval.command)
      ? fakePhase.eval.command.join(' ')
      : fakePhase.eval.command;
  }
}

module.exports = {
  normalizeHoldout,
  effectiveReadDeny,
  shouldRunHoldoutReport,
  runHoldoutReport,
  holdoutStatusForState,
  snapshotHoldoutScorer,
  parseCommandLine,
};