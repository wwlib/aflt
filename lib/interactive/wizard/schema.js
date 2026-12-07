'use strict';

const VALID_TYPES = new Set([
  'path',
  'string',
  'port',
  'tokenBudget',
  'budgetLimit',
  'model',
  'engine',
  'choice',
  'bool',
]);
const STEP_KINDS = new Set([
  'edit-file',
  'command',
  'config-edit',
  'review-gate',
  'aflt',
  'choice',
  // Older recipes only; the start flow skips it.
  'ensure-dashboard',
]);

/**
 * @returns {{ ok: true, recipe: object } | { ok: false, errors: string[] }}
 */
function validateRecipe(raw, { id } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['recipe must be a JSON object'] };
  }
  const name = String(raw.name || id || '').trim();
  if (!name) errors.push('recipe.name is required');
  if (!String(raw.title || '').trim()) errors.push('recipe.title is required');
  if (raw.description == null) errors.push('recipe.description is required');

  const variables = [];
  if (raw.variables != null) {
    if (!Array.isArray(raw.variables)) errors.push('variables must be an array');
    else {
      for (let i = 0; i < raw.variables.length; i++) {
        const v = raw.variables[i];
        const ve = validateVariable(v, i);
        errors.push(...ve);
        if (ve.length === 0) variables.push(v);
      }
    }
  }

  const derived = [];
  if (raw.derived != null) {
    if (!Array.isArray(raw.derived)) errors.push('derived must be an array');
    else {
      for (let i = 0; i < raw.derived.length; i++) {
        const d = raw.derived[i];
        if (!d || typeof d !== 'object') {
          errors.push(`derived[${i}] must be an object`);
          continue;
        }
        if (!String(d.name || '').trim()) errors.push(`derived[${i}].name is required`);
        if (d.template == null) errors.push(`derived[${i}].template is required`);
        derived.push(d);
      }
    }
  }

  const steps = [];
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    errors.push('steps must be a non-empty array');
  } else {
    for (let i = 0; i < raw.steps.length; i++) {
      const se = validateStep(raw.steps[i], i);
      errors.push(...se);
      steps.push(raw.steps[i]);
    }
  }

  if (raw.loopInitVars != null) {
    if (!Array.isArray(raw.loopInitVars)) {
      errors.push('loopInitVars must be an array of variable names');
    } else {
      const known = new Set(variables.map((v) => v.name));
      for (let i = 0; i < raw.loopInitVars.length; i++) {
        const n = String(raw.loopInitVars[i] || '').trim();
        if (!n) errors.push(`loopInitVars[${i}] must be a non-empty string`);
        else if (known.size && !known.has(n)) {
          errors.push(`loopInitVars[${i}]: unknown variable "${n}"`);
        }
      }
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    recipe: {
      ...raw,
      name,
      variables,
      derived,
      steps,
    },
  };
}

function validateVariable(v, i) {
  const errors = [];
  const label = `variables[${i}]`;
  if (!v || typeof v !== 'object') return [`${label} must be an object`];
  if (!String(v.name || '').trim()) errors.push(`${label}.name is required`);
  if (!String(v.label || '').trim()) errors.push(`${label}.label is required`);
  const type = v.type || 'string';
  if (!VALID_TYPES.has(type)) errors.push(`${label}.type must be one of ${[...VALID_TYPES].join(', ')}`);
  if (v.derived) errors.push(`${label}: use top-level derived[] instead of derived on a variable`);
  for (const flag of ['ask', 'advanced']) {
    if (v[flag] != null && typeof v[flag] !== 'boolean') errors.push(`${label}.${flag} must be true or false`);
  }
  return errors;
}

function validateProgress(p, label) {
  if (p == null) return [];
  if (typeof p === 'string') return p.trim() ? [] : [`${label}.progress must not be empty`];
  if (typeof p !== 'object' || Array.isArray(p)) return [`${label}.progress must be a string or { running, done, hint }`];
  const errors = [];
  if (!String(p.running || '').trim()) errors.push(`${label}.progress.running is required`);
  for (const k of ['done', 'hint']) {
    if (p[k] != null && typeof p[k] !== 'string') errors.push(`${label}.progress.${k} must be a string`);
  }
  return errors;
}

function validateStep(s, i) {
  const errors = [];
  const label = `steps[${i}]`;
  if (!s || typeof s !== 'object') return [`${label} must be an object`];
  if (!String(s.id || '').trim()) errors.push(`${label}.id is required`);
  if (!String(s.title || '').trim()) errors.push(`${label}.title is required`);
  errors.push(...validateProgress(s.progress, label));
  const kind = s.kind;
  if (!STEP_KINDS.has(kind)) {
    errors.push(`${label}.kind must be one of ${[...STEP_KINDS].join(', ')}`);
    return errors;
  }
  if (kind === 'command' || kind === 'aflt') {
    if (!s.commands && !s.command) errors.push(`${label}: command or commands required`);
  }
  if (kind === 'edit-file' && !s.path) errors.push(`${label}: path required for edit-file`);
  if (kind === 'config-edit') {
    if (!s.path) errors.push(`${label}: path required for config-edit`);
    if (!s.patch || typeof s.patch !== 'object') errors.push(`${label}: patch object required`);
  }
  if (kind === 'choice' && (!Array.isArray(s.options) || s.options.length < 2)) {
    errors.push(`${label}: choice needs at least 2 options`);
  }
  if (kind === 'ensure-dashboard') {
    if (!s.space && !s.spaceName) {
      errors.push(`${label}: space or spaceName required for ensure-dashboard`);
    }
  }
  if (kind === 'review-gate') {
    const hasChecks = Array.isArray(s.checks) && s.checks.length > 0;
    const hasChecklist = Array.isArray(s.checklist) && s.checklist.length > 0;
    if (!hasChecks && !hasChecklist) {
      errors.push(`${label}: checks (or an older checklist) required for review-gate`);
    }
  }
  return errors;
}

module.exports = {
  validateRecipe,
  VALID_TYPES,
  STEP_KINDS,
};