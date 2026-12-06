'use strict';

const { modelsForEngine, listEngines } = require('./models');
const { validateVariableInContext, engineFromContext, isBudgetLimitType } = require('./vars');
const { runReviewChecks } = require('./checks');

function createWizardUiState() {
  return {
    sub: null,
    textInput: '',
    textInputPurpose: null,
    choiceIndex: 0,
    reviewFileIndex: 0,
    showReviewFile: false,
    failurePrompt: false,
    resumePrompt: false,
    resumePath: null,
    editCommandMode: false,
    commitConfirmShown: false,
    detailScrollTop: 0,
    outputScrollTop: 0,
  };
}

const WIZARD_HELP = {
  picker: [
    'j/k move recipe',
    'Enter select',
    'q quit interactive',
    '? help',
  ],
  vars: [
    'j/k move variable',
    'Enter toggle bool / open model or engine picker',
    'Space/t toggle bool',
    'e edit string/path/port (or model free text when picker open)',
    '/ model free text',
    'text entry: type value · Enter save · Esc cancel · Backspace delete',
    'r continue when all valid',
    'Esc/q back to recipes (not while typing)',
    '? help',
  ],
  'vars-model': [
    'Which model should the loop use?',
    'j/k move model',
    'Enter accept',
    '/ or e type model id',
    'Esc cancel picker',
  ],
  'vars-engine': ['j/k move engine', 'Enter accept', 'Esc cancel'],
  steps: [
    'j/k move step · [/] prev/next step (review gate while pending)',
    'r run step',
    's skip',
    'e edit command (this run only)',
    'x cancel running child',
    'f toggle output follow',
    'PageUp/PageDown or {/} scroll Detail',
    'failure: r retry failed step · s skip · a abort (clears if you move)',
    'Tab cycle views',
    'Esc/q wizard home',
    '? help',
  ],
  'steps-choice': ['j/k pick option', 'Enter choose and run', 'Esc back'],
  'steps-review': [
    'Space/t toggle checklist item',
    'j/k move checklist (while gate pending)',
    '[ / ] prev/next wizard step',
    'v view file in pane',
    'r run checks (passes when all ticked)',
    'y override when checks failed (one r then one y)',
    'Esc back',
  ],
  'steps-commit': ['y/Y confirm git commit', 'n/N/Esc cancel'],
};

function wizardHelpLines(phase, ui, extra = {}) {
  const key = extra.sub || ui.sub || phase;
  if (phase === 'vars' && (ui.textInputPurpose === 'model' || extra.modelMode)) return WIZARD_HELP['vars-model'];
  if (phase === 'vars' && extra.engineMode) return WIZARD_HELP['vars-engine'];
  if (phase === 'steps' && extra.stepKind === 'choice') return WIZARD_HELP['steps-choice'];
  if (phase === 'steps' && extra.stepKind === 'review-gate') return WIZARD_HELP['steps-review'];
  if (ui.commitConfirmShown) return WIZARD_HELP['steps-commit'];
  if (ui.failurePrompt) {
    return ['step failed', 'r retry', 's skip', 'a/A abort'];
  }
  if (ui.resumePrompt) {
    return ['Resume previous progress? (y/n)'];
  }
  return WIZARD_HELP[phase] || WIZARD_HELP.picker;
}

function statusBarWizard(phase, ui, extras = {}) {
  const help = wizardHelpLines(phase, ui, extras).join(' · ');
  if (ui.resumePrompt) return `resume? y/n · ${help}`;
  if (ui.failurePrompt) return `FAILED · ${help}`;
  if (ui.editCommandMode) return `edit command · Enter save · Esc cancel · Backspace delete`;
  if (ui.textInput) return `input: ${ui.textInput} · Enter save · Esc cancel · Backspace delete`;
  return help;
}

/**
 * Pure key handler: mutates ui snapshot and returns effects for the controller bridge.
 * effects: { type, ... }
 */
function reduceWizardKey(ui, phase, key, ctx) {
  const effects = [];
  const k = String(key || '');

  if (ui.resumePrompt && phase === 'vars') {
    if (k === 'y' || k === 'Y') {
      ui.resumePrompt = false;
      effects.push({ type: 'resume-steps', path: ui.resumePath });
    } else if (k === 'n' || k === 'N' || k === 'escape') {
      ui.resumePrompt = false;
      ui.resumePath = null;
    }
    return effects;
  }

  if (ui.failurePrompt && phase === 'steps') {
    if (k === 'r') {
      ui.failurePrompt = false;
      effects.push({ type: 'retry-step' }, { type: 'run-step' });
    } else if (k === 's') {
      ui.failurePrompt = false;
      effects.push({ type: 'skip-step' });
    } else if (k === 'a' || k === 'A') {
      ui.failurePrompt = false;
      effects.push({ type: 'abort-wizard' });
    }
    return effects;
  }

  if (ui.commitConfirmShown) {
    if (k === 'y' || k === 'Y') {
      ui.commitConfirmShown = false;
      effects.push({ type: 'run-step', commitConfirmed: true });
    } else if (k === 'escape' || k === 'N' || k === 'n') {
      ui.commitConfirmShown = false;
    }
    return effects;
  }

  if (ui.textInputPurpose && phase === 'vars') {
    if (k === 'escape') {
      ui.textInput = '';
      ui.textInputPurpose = null;
      return effects;
    }
    if (k === 'enter') {
      const purpose = ui.textInputPurpose;
      const text = ui.textInput;
      ui.textInput = '';
      ui.textInputPurpose = null;
      if (purpose === 'model') {
        effects.push({ type: 'set-model-free', text });
      } else {
        effects.push({ type: 'set-var', name: purpose, value: text });
      }
      return effects;
    }
    if (k === 'backspace') {
      ui.textInput = ui.textInput.slice(0, -1);
      return effects;
    }
    if (k.length === 1) {
      ui.textInput += k;
      return effects;
    }
    return effects;
  }

  if (ui.editCommandMode && phase === 'steps') {
    if (k === 'escape') {
      ui.editCommandMode = false;
      ui.textInput = '';
      return effects;
    }
    if (k === 'enter') {
      effects.push({ type: 'set-edited-command', text: ui.textInput });
      ui.editCommandMode = false;
      ui.textInput = '';
      return effects;
    }
    if (k === 'backspace') {
      ui.textInput = ui.textInput.slice(0, -1);
      return effects;
    }
    if (k.length === 1) {
      ui.textInput += k;
      return effects;
    }
    return effects;
  }

  if (phase === 'picker') {
    if (k === 'j' || k === 'down') effects.push({ type: 'move', delta: 1 });
    else if (k === 'k' || k === 'up') effects.push({ type: 'move', delta: -1 });
    else if (k === 'enter') effects.push({ type: 'select-recipe' });
    return effects;
  }

  if (phase === 'vars') {
    const v = ctx.currentVar;
    if (ctx.modelMode === 'pick') {
      if (k === 'j' || k === 'down') effects.push({ type: 'model-pick-delta', delta: 1 });
      else if (k === 'k' || k === 'up') effects.push({ type: 'model-pick-delta', delta: -1 });
      else if (k === 'enter') effects.push({ type: 'model-pick-accept' });
      else if (k === 'escape') effects.push({ type: 'model-mode', mode: null });
      else if (k === '/' || k === 'e') {
        ui.textInputPurpose = 'model';
        ui.textInput = String(ctx.values.model || '');
      }
      return effects;
    }
    if (ctx.engineMode === 'pick') {
      if (k === 'j' || k === 'down') effects.push({ type: 'engine-pick-delta', delta: 1 });
      else if (k === 'k' || k === 'up') effects.push({ type: 'engine-pick-delta', delta: -1 });
      else if (k === 'enter') effects.push({ type: 'engine-pick-accept' });
      else if (k === 'escape') effects.push({ type: 'engine-mode', mode: null });
      return effects;
    }
    if (k === 'j' || k === 'down') effects.push({ type: 'move', delta: 1 });
    else if (k === 'k' || k === 'up') effects.push({ type: 'move', delta: -1 });
    else if (k === 'r') effects.push({ type: 'start-steps' });
    else if ((k === ' ' || k === 't') && v && v.type === 'bool') {
      effects.push({ type: 'toggle-bool', name: v.name });
    } else if (k === 'enter') {
      if (v && v.type === 'bool') effects.push({ type: 'toggle-bool', name: v.name });
      else if (v && v.type === 'model') effects.push({ type: 'model-mode', mode: 'pick' });
      else if (v && v.type === 'engine') effects.push({ type: 'engine-mode', mode: 'pick' });
      else if (v && (v.type === 'string' || v.type === 'path' || v.type === 'port' || isBudgetLimitType(v.type))) {
        ui.textInputPurpose = v.name;
        ui.textInput = String(ctx.values[v.name] ?? '');
      }
    } else if (k === 'e' && v && v.type === 'model') {
      ui.textInputPurpose = 'model';
      ui.textInput = String(ctx.values.model || '');
    } else if (k === '/' && v && v.type === 'model') {
      ui.textInputPurpose = 'model';
      ui.textInput = '';
    }     else if (k === 'e' && v && v.type !== 'bool' && v.type !== 'model' && v.type !== 'engine') {
      ui.textInputPurpose = v.name;
      ui.textInput = String(ctx.values[v.name] ?? '');
    } else if (k === 'escape') {
      effects.push({ type: 'abort-wizard' });
    }
    return effects;
  }

  if (phase === 'steps') {
    const step = ctx.resolvedStep;
    const raw = ctx.rawStep;
    if (step && step.kind === 'choice' && !ctx.running) {
      if (k === 'j' || k === 'down') effects.push({ type: 'choice-delta', delta: 1 });
      else if (k === 'k' || k === 'up') effects.push({ type: 'choice-delta', delta: -1 });
      else if (k === 'enter') effects.push({ type: 'run-step' });
      return effects;
    }
    if (step && step.kind === 'review-gate' && ctx.gatePending) {
      if (k === 'j' || k === 'down') effects.push({ type: 'review-focus-delta', delta: 1 });
      else if (k === 'k' || k === 'up') effects.push({ type: 'review-focus-delta', delta: -1 });
      else if (k === ']' || k === '}') effects.push({ type: 'move', delta: 1 });
      else if (k === '[' || k === '{') effects.push({ type: 'move', delta: -1 });
      else if (k === ' ' || k === 't') effects.push({ type: 'review-toggle', index: ui.reviewFileIndex });
      else if (k === 'v') ui.showReviewFile = !ui.showReviewFile;
      else if (k === 'y' || k === 'Y') effects.push({ type: 'review-override' });
      else if (k === 'r' || k === 'enter') effects.push({ type: 'run-step' });
      return effects;
    }
    if (k === 'pageup' || k === '{') {
      effects.push({ type: 'detail-scroll', delta: -3 });
      return effects;
    }
    if (k === 'pagedown' || k === '}') {
      effects.push({ type: 'detail-scroll', delta: 3 });
      return effects;
    }
    if (k === 'j' || k === 'down') effects.push({ type: 'move', delta: 1 });
    else if (k === 'k' || k === 'up') effects.push({ type: 'move', delta: -1 });
    else if (k === 'r' && !ctx.running) effects.push({ type: 'run-step' });
    else if (k === 's' && !ctx.running) effects.push({ type: 'skip-step' });
    else if (k === 'x') effects.push({ type: 'cancel-child' });
    else if (k === 'f') effects.push({ type: 'toggle-follow' });
    else     if (k === 'e' && !ctx.running && raw && raw.kind !== 'review-gate') {
      ui.editCommandMode = true;
      ui.textInput = ctx.commandPreview || '';
    } else if (k === 'escape') {
      effects.push({ type: 'abort-wizard' });
    }
    return effects;
  }

  return effects;
}

function applyStepResult(ui, result) {
  if (result && result.needCommitConfirm) {
    ui.commitConfirmShown = true;
    return;
  }
  if (result && result.ok === false && !result.needReviewOverride) {
    ui.failurePrompt = true;
  }
  if (result && result.needReviewOverride) {
    /* awaiting y after failed checks */
  }
  if (result && result.ok) ui.failurePrompt = false;
}

function beginResumePrompt(ui, resumePaths) {
  if (resumePaths && resumePaths.length) {
    ui.resumePrompt = true;
    ui.resumePath = resumePaths[0];
  }
}

function buildVarContext(recipe, values, varIndex, modelMode, engineMode, env = process.env) {
  const vars = recipe.variables || [];
  const v = vars[varIndex];
  const errors = [];
  for (const vr of vars) {
    const r = validateVariableInContext(recipe, vr, values, env);
    if (!r.ok) errors.push(r.error);
  }
  let engineModels = [];
  if (v && v.type === 'model') {
    const eng = engineFromContext({ recipe, values }) || 'copilot';
    engineModels = modelsForEngine(eng, recipe, { env }).models;
  }
  let engines = [];
  if (v && v.type === 'engine') engines = listEngines();
  return { currentVar: v, values, errors, engineModels, engines, modelMode, engineMode };
}

function reviewGateViewModel(step, rawStep, review, fileIndex, showFile) {
  const checks = runReviewChecks(step, {
    loopJsonPath: step.files && step.files[0],
    specPath: step.files && step.files[1],
  });
  const checklist = (rawStep.checklist || []).map((label, i) => ({
    label,
    checked: Boolean(review.checklist[i]),
    active: i === fileIndex,
  }));
  const fails = checks.filter((c) => c.level === 'fail');
  let filePane = '';
  if (showFile && step.files && step.files.length) {
    const fs = require('fs');
    const p = step.files[Math.min(fileIndex, step.files.length - 1)];
    try {
      filePane = fs.readFileSync(p, 'utf8').slice(0, 8000);
    } catch (err) {
      filePane = `(cannot read ${p}: ${err.message})`;
    }
  }
  const canContinue =
    checklist.every((c) => c.checked) && (fails.length === 0 || review.overrideTyped === 'y');
  return { checks, checklist, fails, filePane, canContinue };
}

module.exports = {
  createWizardUiState,
  wizardHelpLines,
  statusBarWizard,
  reduceWizardKey,
  applyStepResult,
  beginResumePrompt,
  buildVarContext,
  reviewGateViewModel,
  WIZARD_HELP,
};