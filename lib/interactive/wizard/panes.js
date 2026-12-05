'use strict';

const { modelsForEngine, listEngines } = require('./models');
const { isBudgetLimitType, formatBudgetLimitDisplay, isUnlimitedBudgetValue } = require('./vars');

const MODEL_OTHER_LABEL = 'Other (type a model id)...';

function choiceDisplayValue(v, val) {
  if (val == null || val === '') return '(empty)';
  const key = String(val);
  const labels = v && v.choiceLabels && typeof v.choiceLabels === 'object' ? v.choiceLabels : null;
  if (labels && labels[key] != null && String(labels[key]).trim()) return String(labels[key]);
  return key;
}

function variableRow(v, val, selected, fieldError, maxWidth) {
  const mark = selected ? '>' : ' ';
  let display;
  if (v.type === 'bool') {
    display = `${val ? '[x]' : '[ ]'} ${val ? 'true' : 'false'}`;
  } else {
    let inner;
    if (v.type === 'choice') inner = choiceDisplayValue(v, val);
    else if (isBudgetLimitType(v.type)) inner = formatBudgetLimitDisplay(val);
    else inner = val == null || val === '' ? '(empty)' : String(val);
    const short = inner.length > 48 ? `${inner.slice(0, 45)}…` : inner;
    display = `[${short}]`;
  }
  let line = `${mark} ${v.label}  ${display}  (${v.type})`;
  if (selected && fieldError) line += `  ! ${fieldError}`;
  if (maxWidth != null && maxWidth > 8 && line.length > maxWidth) {
    line = `${line.slice(0, maxWidth - 1)}…`;
  }
  return line;
}

function defaultModelForRecipe(recipe, engine) {
  const defVar = (recipe.variables || []).find((x) => x.name === 'model');
  if (defVar && defVar.default) return String(defVar.default);
  const { models } = modelsForEngine(engine, recipe);
  return models.find((m) => m.includes('claude-opus-5.5')) || models[0] || '';
}

function buildModelPickLines(engine, recipe, pickIndex, values) {
  const { models, fallback } = modelsForEngine(engine, recipe);
  const def = defaultModelForRecipe(recipe, engine);
  const lines = [`Which model should the loop use? (${engine}${fallback ? ', suggested' : ''})`, ''];
  const allRows = [...models, MODEL_OTHER_LABEL];
  allRows.forEach((m, i) => {
    const mark = i === pickIndex ? '>' : ' ';
    let suffix = '';
    if (m === def && m !== MODEL_OTHER_LABEL) suffix = ' (default)';
    if (m === values.model && m !== MODEL_OTHER_LABEL && m !== def) suffix += ' (current)';
    lines.push(`${mark} ${m}${suffix}`);
  });
  return { lines, rowCount: allRows.length, models: allRows };
}

function buildEnginePickLines(pickIndex, current) {
  const engines = listEngines();
  const lines = ['Which engine should the loop use?', ''];
  engines.forEach((e, i) => {
    const mark = i === pickIndex ? '>' : ' ';
    const suffix = e === current ? ' (current)' : '';
    lines.push(`${mark} ${e}${suffix}`);
  });
  return { lines, engines };
}

function truncatePreview(previewObj, maxLines = 8) {
  const text = JSON.stringify(previewObj, null, 2);
  const lines = text.split('\n');
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines), `… (${lines.length - maxLines} more lines)`];
}

/**
 * Variable form view-model: separate panes for list, picker overlay, and preview.
 */
function variableFormPanes(recipe, values, selectedVar, opts = {}) {
  const {
    modelMode,
    engineMode,
    modelPickIndex = 0,
    enginePickIndex = 0,
    previewValues,
    fieldError,
    textInput,
    textInputPurpose,
    resumePrompt,
    previewMaxLines = 8,
  } = opts;
  const vars = recipe.variables || [];
  const resolvedPreview = previewValues || values;

  const rowWidth = opts.rowWidth;
  const varLines = vars.map((v, i) =>
    variableRow(
      v,
      values[v.name],
      i === selectedVar,
      i === selectedVar ? fieldError : null,
      rowWidth
    )
  );

  const budgetVars = vars.filter((v) => isBudgetLimitType(v.type));
  if (
    budgetVars.length &&
    budgetVars.every((v) => isUnlimitedBudgetValue(values[v.name]))
  ) {
    varLines.push('', 'Budgets: no limits');
  }

  if (resumePrompt) {
    varLines.push('', 'Resume previous progress? (y/n)');
  }

  let pickLines = [];
  let pickTitle = '';
  let subMode = 'fields';

  const v = vars[selectedVar];
  if (v && v.type === 'model' && modelMode === 'pick') {
    subMode = 'model-pick';
    pickTitle = 'Models';
    const pick = buildModelPickLines(values.engine || 'copilot', recipe, modelPickIndex, values);
    pickLines = pick.lines;
  } else if (v && v.type === 'engine' && engineMode === 'pick') {
    subMode = 'engine-pick';
    pickTitle = 'Engines';
    pickLines = buildEnginePickLines(enginePickIndex, values.engine).lines;
  } else if (v) {
    if (textInputPurpose === v.name || (textInputPurpose === 'model' && v.type === 'model')) {
      pickLines = [`Editing ${textInputPurpose}: ${textInput || ''}_`];
      subMode = 'edit';
    } else if (v.type === 'model') {
      pickLines = [
        'Which model should the loop use?',
        'Enter opens model list · / or e for free text',
      ];
    } else if (v.type === 'engine') {
      pickLines = ['Enter opens engine list'];
    }
  }

  if ((subMode === 'fields' || subMode === 'edit') && pickLines.length) {
    varLines.push('', '──', ...pickLines);
  }

  const previewLines = truncatePreview(resolvedPreview, previewMaxLines);

  return {
    varLines,
    pickLines,
    pickTitle,
    subMode,
    previewLines,
    selectedVar,
    hasErrors: Boolean(fieldError),
  };
}

function stepStatusWord(st) {
  const map = {
    pending: 'pending',
    running: 'running',
    done: 'done',
    failed: 'failed',
    skipped: 'skipped',
  };
  return map[st] || st || 'pending';
}

const STEP_ICONS = { pending: '○', running: '◐', done: '✓', failed: '✗', skipped: '⊘' };

function stepListLines(resolvedSteps, machine, selectedIndex) {
  return resolvedSteps.map((s, i) => {
    const st = (machine && machine.steps[s.id]) || { status: 'pending' };
    const mark = i === selectedIndex ? '>' : ' ';
    const icon = STEP_ICONS[st.status] || '?';
    const word = stepStatusWord(st.status);
    return `${mark} ${icon} ${word.padEnd(8)} ${s.id}: ${s.title}`;
  });
}

function isModelOtherIndex(pickIndex, engine, recipe) {
  const { models } = modelsForEngine(engine, recipe);
  return pickIndex >= models.length;
}

module.exports = {
  MODEL_OTHER_LABEL,
  choiceDisplayValue,
  variableRow,
  variableFormPanes,
  buildModelPickLines,
  buildEnginePickLines,
  stepListLines,
  stepStatusWord,
  truncatePreview,
  isModelOtherIndex,
  defaultModelForRecipe,
};