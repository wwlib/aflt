'use strict';

const { runReviewChecks } = require('./checks');

function wrapLine(line, width) {
  const w = Math.max(1, width);
  const s = String(line ?? '');
  if (s.length <= w) return [s];
  const out = [];
  let rest = s;
  while (rest.length > w) {
    out.push(rest.slice(0, w));
    rest = rest.slice(w);
  }
  out.push(rest);
  return out;
}

function tailLines(text, innerWidth, innerHeight) {
  const h = Math.max(1, innerHeight);
  const logical = String(text || '').split('\n');
  const wrapped = [];
  for (const line of logical) wrapped.push(...wrapLine(line, innerWidth));
  if (wrapped.length <= h) return wrapped.join('\n');
  return wrapped.slice(-h).join('\n');
}

function truncateLine(line, width) {
  const w = Math.max(4, width);
  const s = String(line ?? '');
  if (s.length <= w) return s;
  return `${s.slice(0, w - 1)}…`;
}

function collapseExplanation(text, maxChars = 120) {
  const t = String(text || '').trim();
  if (!t) return '';
  const m = t.match(/^[^.!?]+[.!?]/);
  const first = m ? m[0].trim() : t.split(/\n/)[0];
  if (first.length <= maxChars) return first;
  return `${first.slice(0, maxChars - 1)}…`;
}

function wizardStepsBandRows(screenRows, reviewGate = false) {
  const inner = Math.max(10, screenRows - 6);
  const frac = reviewGate ? 0.58 : 0.45;
  return Math.floor(inner * frac);
}

function wizardDetailInnerHeight(screenRows, reviewGate = false) {
  return Math.max(4, wizardStepsBandRows(screenRows, reviewGate) - 2);
}

function wizardDetailInnerWidth(screenCols, reviewGate) {
  const inner = Math.max(20, screenCols - 2);
  if (reviewGate) return Math.floor(inner * 0.65) - 2;
  return Math.floor(inner * 0.5) - 2;
}

function reviewGateLines(step, rawStep, review, opts = {}) {
  const width = opts.width ?? 110;
  const checks = runReviewChecks(step, {
    loopJsonPath: step.files && step.files[0],
    specPath: step.files && step.files[1],
  });
  const checklist = (rawStep.checklist || []).map((label, i) => ({
    label,
    checked: Boolean(review.checklist && review.checklist[i]),
    active: i === (opts.focusIndex ?? 0),
  }));
  const fails = checks.filter((c) => c.level === 'fail');
  const lines = [];
  const expl = collapseExplanation(step.explanation || '');
  if (expl) lines.push(truncateLine(expl, width));
  lines.push(truncateLine(`kind: ${step.kind}  cwd: ${step.cwd || '.'}`, width));
  lines.push(truncateLine('Checklist (Space/t):', width));
  for (const c of checklist) {
    const mark = c.active ? '>' : ' ';
    const box = c.checked ? '[x]' : '[ ]';
    lines.push(truncateLine(` ${box}${mark} ${c.label}`, width));
  }
  lines.push(truncateLine('Checks:', width));
  for (const ch of checks) {
    const tag = ch.level === 'fail' ? 'FAIL' : ch.level === 'warn' ? 'WRN' : 'OK';
    lines.push(truncateLine(` ${tag} ${ch.message}`, width));
  }
  if (fails.length) {
    lines.push(truncateLine('Fail: tick all · r · then y', width));
  }
  if (opts.showFile && opts.filePane) {
    lines.push('── file ──');
    lines.push(...String(opts.filePane).split('\n').slice(0, 4).map((l) => truncateLine(l, width)));
  }
  const canContinue =
    checklist.every((c) => c.checked) &&
    (fails.length === 0 || review.overrideTyped === 'y');
  return {
    lines,
    checks,
    checklist,
    fails,
    canContinue,
    fits(h, w) {
      if (w < width) return false;
      return lines.length <= h;
    },
    checksLineIndex: lines.findIndex((l) => l === 'Checks:'),
  };
}

function sliceDetailLines(lines, scrollTop, innerHeight) {
  const arr = Array.isArray(lines) ? lines : String(lines || '').split('\n');
  const h = Math.max(1, innerHeight);
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, arr.length - h)));
  const visible = arr.slice(top, top + h);
  const overflowAbove = top > 0;
  const overflowBelow = top + h < arr.length;
  return { visible, top, overflowAbove, overflowBelow, total: arr.length };
}

module.exports = {
  wrapLine,
  tailLines,
  truncateLine,
  collapseExplanation,
  wizardStepsBandRows,
  wizardDetailInnerHeight,
  wizardDetailInnerWidth,
  reviewGateLines,
  sliceDetailLines,
};