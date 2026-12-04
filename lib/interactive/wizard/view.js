'use strict';

const { reviewGateViewModel } = require('./tui-model');
const {
  variableFormPanes,
  stepListLines,
} = require('./panes');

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
  } = opts;
  const lines = stepListLines(resolvedSteps, machine, selectedIndex);
  const step = resolvedSteps[selectedIndex];
  const raw = rawSteps && rawSteps[selectedIndex];
  let detail = '';
  if (step) {
    detail = [step.explanation || '(no description)', '', `kind: ${step.kind}`, `cwd: ${step.cwd || '.'}`].join(
      '\n'
    );
    if (step.commands && step.commands.length) {
      detail +=
        '\n\nCommands:\n' +
        step.commands.map((c) => `  $ ${c.display || c.shell}`).join('\n') +
        '\n(aflt steps run via node bin/af.js)';
    }
    if (step.options && step.options.length) {
      const sel = step.selectedIndex || 0;
      detail += '\n\nChoice options (j/k · Enter run):';
      detail +=
        '\n' +
        step.options.map((o, i) => `  ${i === sel ? '>' : ' '} ${o.label}`).join('\n');
    }
    if (step.kind === 'review-gate' && raw) {
      const rg = reviewGateViewModel(step, raw, review || { checklist: {} }, reviewFileIndex || 0, showReviewFile);
      detail += '\n\nChecklist (Space/t):';
      for (const c of rg.checklist) {
        detail += `\n  ${c.checked ? '[x]' : '[ ]'} ${c.active ? '>' : ' '} ${c.label}`;
      }
      detail += '\n\nChecks:';
      for (const ch of rg.checks) {
        const tag = ch.level === 'fail' ? 'FAIL' : ch.level === 'warn' ? 'WARN' : 'PASS';
        detail += `\n  ${tag} ${ch.message}`;
      }
      if (rg.fails.length) {
        detail += '\n\nFailures block until override (y) after all items ticked.';
      }
      if (showReviewFile && rg.filePane) {
        detail += '\n\n── file ──\n' + rg.filePane;
      }
      detail += `\n\nContinue: ${rg.canContinue ? 'yes' : 'no'}`;
    }
    if (commitPreview) {
      detail += '\n\n── Git commit confirm (y) ──';
      detail += `\ncwd: ${commitPreview.cwd}`;
      for (const c of commitPreview.commands) detail += `\n  $ ${c}`;
    }
    if (failurePrompt) {
      detail += '\n\n── Step failed ──';
      detail += '\n> retry (r)    skip (s)    abort (a)';
    }
    if (resumePrompt) {
      detail += '\n\nResume previous progress? (y/n)';
    }
    if (running) {
      detail += '\n\n[running… x cancel]';
    }
  }
  const followLabel = outputFollow ? 'follow:on' : 'follow:off';
  return {
    lines,
    detail,
    output: outputTail || '',
    outputMeta: followLabel,
  };
}

module.exports = {
  wizardPickerModel,
  wizardVarsModel,
  wizardStepsModel,
};