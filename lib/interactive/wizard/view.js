'use strict';

const { reviewGateViewModel } = require('./tui-model');
const {
  variableFormPanes,
  stepListLines,
} = require('./panes');
const { tailLines, reviewGateLines, sliceDetailLines, collapseExplanation } = require('./layout');

function wizardPickerModel(recipes, selected) {
  return {
    items: recipes.map((r) => {
      if (!r.valid) return `[INVALID] ${r.id} — ${(r.errors || [])[0] || 'error'}`;
      return `${r.id} — ${r.recipe.title}`;
    }),
    descriptions: recipes.map((r) =>
      r.valid ? String(r.recipe.description || '').split('\n')[0] : (r.errors || []).join('; ')
    ),
    selected,
  };
}

function wizardVarsModel(recipe, values, selectedVar, opts = {}) {
  return variableFormPanes(recipe, values, selectedVar, opts);
}

function wizardStepsModel(resolvedSteps, machine, selectedIndex, outputTail, opts = {}) {
  const {
    rawSteps,
    review,
    reviewFileIndex,
    showReviewFile,
    running,
    outputFollow,
    commitPreview,
    failurePrompt,
    resumePrompt,
    detailScrollTop = 0,
    detailInnerHeight = 14,
    detailInnerWidth = 58,
    outputInnerWidth = 118,
    outputInnerHeight = 16,
    screenRows = 40,
    reviewGateLayout = false,
  } = opts;
  const lines = stepListLines(resolvedSteps, machine, selectedIndex);
  const step = resolvedSteps[selectedIndex];
  const raw = rawSteps && rawSteps[selectedIndex];
  let detailLines = [];
  let detailChecksIndex = -1;
  let detail = '';

  if (step) {
    const expl =
      step.kind === 'review-gate' && reviewGateLayout
        ? collapseExplanation(step.explanation || '')
        : step.explanation || '(no description)';
    detailLines.push(expl, '', `kind: ${step.kind}`, `cwd: ${step.cwd || '.'}`);
    if (step.commands && step.commands.length) {
      detailLines.push('', 'Commands:');
      for (const c of step.commands) {
        detailLines.push(`  $ ${c.display || c.shell}`);
      }
      if (step.kind === 'aflt') {
        detailLines.push('(aflt steps run via node bin/af.js)');
      }
    }
    if (step.options && step.options.length) {
      const sel = step.selectedIndex || 0;
      detailLines.push('', 'Choice options (j/k · Enter run):');
      detailLines.push(
        ...step.options.map((o, i) => `  ${i === sel ? '>' : ' '} ${o.label}`)
      );
    }
    if (step.kind === 'review-gate' && raw) {
      const rgVm = reviewGateViewModel(
        step,
        raw,
        review || { checklist: {} },
        reviewFileIndex || 0,
        showReviewFile
      );
      let rg;
      if (reviewGateLayout) {
        rg = reviewGateLines(step, raw, review || { checklist: {} }, {
          width: detailInnerWidth,
          focusIndex: reviewFileIndex || 0,
          showFile: showReviewFile,
          filePane: rgVm.filePane,
        });
        detailLines = rg.lines;
        detailChecksIndex = rg.checksLineIndex;
      } else {
        detailLines.push('', 'Checklist (Space/t):');
        for (const c of rgVm.checklist) {
          detailLines.push(`  ${c.checked ? '[x]' : '[ ]'} ${c.active ? '>' : ' '} ${c.label}`);
        }
        detailLines.push('', 'Checks:');
        detailChecksIndex = detailLines.length - 1 - rgVm.checks.length;
        for (const ch of rgVm.checks) {
          const tag = ch.level === 'fail' ? 'FAIL' : ch.level === 'warn' ? 'WARN' : 'PASS';
          detailLines.push(`  ${tag} ${ch.message}`);
        }
        if (rgVm.fails.length) {
          detailLines.push('', 'Failures block until override (y) after all items ticked.');
        }
        if (showReviewFile && rgVm.filePane) {
          detailLines.push('', '── file ──', ...String(rgVm.filePane).split('\n'));
        }
        detailLines.push('', `Continue: ${rgVm.canContinue ? 'yes' : 'no'}`);
      }
    }
    if (commitPreview) {
      detailLines.push('', '── Git commit confirm (y) ──', `cwd: ${commitPreview.cwd}`);
      for (const c of commitPreview.commands) detailLines.push(`  $ ${c}`);
    }
    if (failurePrompt) {
      detailLines.push('', '── Step failed ──', '> retry (r)    skip (s)    abort (a)');
    }
    if (resumePrompt) {
      detailLines.push('', 'Resume previous progress? (y/n)');
    }
    if (running) {
      detailLines.push('', '[running… x cancel]');
    }
    const sliced = sliceDetailLines(detailLines, detailScrollTop, detailInnerHeight);
    detail = sliced.visible.join('\n');
  }

  const followLabel = outputFollow ? 'follow:on' : 'follow:off';
  let output = outputTail || '';
  if (outputFollow) {
    output = tailLines(output, outputInnerWidth, outputInnerHeight);
  }
  return {
    lines,
    detail,
    detailLines,
    detailChecksIndex,
    detailScrollTop: step
      ? sliceDetailLines(detailLines, detailScrollTop, detailInnerHeight).top
      : 0,
    detailOverflowAbove: step
      ? sliceDetailLines(detailLines, detailScrollTop, detailInnerHeight).overflowAbove
      : false,
    detailOverflowBelow: step
      ? sliceDetailLines(detailLines, detailScrollTop, detailInnerHeight).overflowBelow
      : false,
    output,
    outputMeta: followLabel,
    reviewGateLayout: Boolean(step && step.kind === 'review-gate' && reviewGateLayout),
    stepsPaneWidth: step && step.kind === 'review-gate' && reviewGateLayout ? '35%' : '50%',
    detailPaneWidth: step && step.kind === 'review-gate' && reviewGateLayout ? '65%' : '50%',
    wizardBandHeight: opts.wizardBandHeight,
  };
}

module.exports = {
  wizardPickerModel,
  wizardVarsModel,
  wizardStepsModel,
};