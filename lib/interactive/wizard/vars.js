'use strict';

const os = require('os');
const path = require('path');
const { validateSpaceName, spaceHomeDir, envNonEmpty } = require('../../util');
const { listEngines, validateModelId, modelsForEngine } = require('./models');

const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Home dir for `env`, same order as loader.js: HOME, USERPROFILE, then os.homedir(). */
function homeFromEnv(env = process.env) {
  const e = env || process.env;
  return envNonEmpty(e, 'HOME') || envNonEmpty(e, 'USERPROFILE') || os.homedir();
}

function expandTilde(p, env = process.env) {
  const s = String(p || '').trim();
  if (!s) return s;
  if (s === '~') return homeFromEnv(env);
  if (s.startsWith('~/')) return path.join(homeFromEnv(env), s.slice(2));
  return s;
}

function defaultsFromRecipe(recipe) {
  const out = {};
  for (const v of recipe.variables || []) {
    if (v.default != null) out[v.name] = v.default;
    else if (v.type === 'bool') out[v.name] = false;
    else out[v.name] = '';
  }
  return out;
}

function resolveDerived(recipe, values, env = process.env) {
  const ctx = { ...values };
  for (const d of recipe.derived || []) {
    ctx[d.name] = substituteTemplate(String(d.template), ctx, { env, allowUnknown: false }).value;
  }
  // Built-in derived helpers for recipes using {spaceConfig}
  if (ctx.project && !ctx.spaceConfig) {
    try {
      const space = validateSpaceName(ctx.project);
      const spacesRoot = path.join(homeFromEnv(env), '.agentfleet', 'spaces');
      ctx.spaceConfig = path.join(spaceHomeDir(space, { spacesRoot }), 'config.json');
    } catch (_) {
      /* skip */
    }
  }
  if (ctx.projectsDir && ctx.project && !ctx.projectDir) {
    ctx.projectDir = path.join(expandTilde(ctx.projectsDir, env), ctx.project);
  }
  return ctx;
}

function validateVariableValue(v, value, ctx = {}) {
  const name = v.name;
  if (v.type === 'bool') {
    if (value === true || value === false || value === 'true' || value === 'false') {
      return { ok: true, value: value === true || value === 'true' };
    }
    return { ok: false, error: `${name}: bool expected` };
  }
  let s = value;
  if (v.type === 'path') {
    s = expandTilde(String(value ?? ''), ctx.env);
    if (v.required !== false && !String(s).trim()) return { ok: false, error: `${name}: path required` };
    return { ok: true, value: path.normalize(String(s)) };
  }
  s = String(value ?? '').trim();
  if (v.required !== false && !s && v.type !== 'bool') {
    return { ok: false, error: `${name}: required` };
  }
  if (v.type === 'port') {
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return { ok: false, error: `${name}: port must be 1-65535` };
    return { ok: true, value: n };
  }
  if (v.type === 'engine') {
    const engines = listEngines();
    if (!engines.includes(s)) return { ok: false, error: `${name}: engine must be ${engines.join('|')}` };
    return { ok: true, value: s };
  }
  if (v.type === 'model') {
    const m = validateModelId(s);
    if (!m.ok) return m;
    const engine = (ctx.values && ctx.values.engine) || (ctx.normalized && ctx.normalized.engine);
    const recipe = ctx.recipe;
    if (engine && recipe && recipe.models && Array.isArray(recipe.models[engine])) {
      const allowed = recipe.models[engine].map(String);
      if (allowed.length && !allowed.includes(m.value)) {
        return {
          ok: false,
          error: `${name}: "${m.value}" is not valid for engine ${engine} (allowed: ${allowed.join(', ')})`,
        };
      }
    }
    return { ok: true, value: m.value };
  }
  if (v.type === 'choice') {
    const choices = (v.validation && v.validation.choices) || v.choices || [];
    if (choices.length && !choices.includes(s)) {
      return { ok: false, error: `${name}: must be one of ${choices.join(', ')}` };
    }
    return { ok: true, value: s };
  }
  if (v.type === 'string' && name === 'project') {
    if (!SAFE_NAME_RE.test(s)) {
      return { ok: false, error: `${name}: safe name [A-Za-z0-9][A-Za-z0-9._-]*` };
    }
  }
  if (v.validation && v.validation.regex) {
    const re = new RegExp(v.validation.regex);
    if (!re.test(s)) return { ok: false, error: `${name}: does not match ${v.validation.regex}` };
  }
  if (v.validation && v.validation.min != null && s.length < v.validation.min) {
    return { ok: false, error: `${name}: min length ${v.validation.min}` };
  }
  return { ok: true, value: s };
}

function validateAllVariables(recipe, values, env = process.env) {
  const errors = [];
  const normalized = {};
  // Two-pass so model validation can see the chosen engine.
  for (const v of recipe.variables || []) {
    if (v.type === 'model') continue;
    const r = validateVariableValue(v, values[v.name], { env, recipe, values, normalized });
    if (!r.ok) errors.push(r.error);
    else normalized[v.name] = r.value;
  }
  for (const v of recipe.variables || []) {
    if (v.type !== 'model') continue;
    const r = validateVariableValue(v, values[v.name], { env, recipe, values, normalized });
    if (!r.ok) errors.push(r.error);
    else normalized[v.name] = r.value;
  }
  if (errors.length) return { ok: false, errors };
  const resolved = resolveDerived(recipe, normalized, env);
  return { ok: true, values: resolved };
}

const PLACEHOLDER_RE = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

function substituteTemplate(template, ctx, opts = {}) {
  const missing = [];
  const out = String(template).replace(PLACEHOLDER_RE, (_, key) => {
    if (ctx[key] == null || ctx[key] === '') {
      missing.push(key);
      return '';
    }
    return String(ctx[key]);
  });
  if (missing.length && !opts.allowUnknown) {
    return { ok: false, error: `unknown or empty placeholders: ${[...new Set(missing)].join(', ')}`, value: out };
  }
  return { ok: true, value: out };
}

function shellQuote(arg) {
  const s = String(arg);
  if (/^[A-Za-z0-9._/:@%+-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\"'\"'`)}'`;
}

/**
 * Resolve a command template to argv string parts (for display) and shell line (for spawn).
 */
function resolveCommandTemplate(cmdTemplate, ctx, opts = {}) {
  const sub = substituteTemplate(cmdTemplate, ctx, opts);
  if (!sub.ok) return sub;
  let line = sub.value.trim();
  if (line.startsWith('aflt ') || line === 'aflt') {
    const afJs = opts.afJs || path.join(__dirname, '..', '..', '..', 'bin', 'af.js');
    line = `node ${JSON.stringify(afJs)} ${line.slice(4).trimStart()}`;
  }
  return { ok: true, value: line, display: sub.value.trim() };
}

function substituteExplanation(template, ctx) {
  return String(template || '').replace(PLACEHOLDER_RE, (_, key) => {
    if (ctx[key] != null && ctx[key] !== '') return String(ctx[key]);
    return `{${key}}`;
  });
}

function resolveStep(recipe, step, ctx, opts = {}) {
  const cwdTpl = step.cwd || '{projectDir}';
  const cwdSub = substituteTemplate(cwdTpl, ctx);
  const cwd = cwdSub.ok ? path.resolve(expandTilde(cwdSub.value, opts.env)) : null;

  const base = {
    id: step.id,
    title: step.title,
    explanation: substituteExplanation(step.explanation || '', ctx),
    kind: step.kind,
    cwd,
    commits: Boolean(step.commits),
    allowPush: Boolean(step.allowPush),
  };

  if (step.kind === 'edit-file') {
    const p = substituteTemplate(step.path, ctx);
    return {
      ...base,
      path: p.ok ? expandTilde(p.value, opts.env) : p.value,
      seedFrom: step.seedFrom ? path.join(recipe._meta.dir, step.seedFrom) : null,
      pathError: p.ok ? null : p.error,
    };
  }

  if (step.kind === 'config-edit') {
    const p = substituteTemplate(step.path, ctx);
    const patch = {};
    for (const [k, v] of Object.entries(step.patch || {})) {
      if (typeof v === 'string' && v.includes('{')) {
        const sub = substituteTemplate(v, ctx);
        patch[k] = sub.ok ? coercePatchValue(k, sub.value, step.patchTypes) : v;
      } else {
        patch[k] = coercePatchValue(k, v, step.patchTypes);
      }
    }
    return {
      ...base,
      path: p.ok ? expandTilde(p.value, opts.env) : p.value,
      patch,
      createIfMissing: Boolean(step.createIfMissing),
      pathError: p.ok ? null : p.error,
    };
  }

  if (step.kind === 'review-gate') {
    const files = (step.files || []).map((f) => {
      const sub = substituteTemplate(f, ctx);
      return sub.ok ? expandTilde(sub.value, opts.env) : f;
    });
    const checklist = (step.checklist || []).map((line) => substituteExplanation(line, ctx));
    const checks = (step.checks || []).map((spec) => {
      const next = { ...spec, params: { ...(spec.params || {}) } };
      for (const [k, v] of Object.entries(next.params)) {
        if (typeof v === 'string' && v.includes('{')) {
          const sub = substituteTemplate(v, ctx, { allowUnknown: true });
          next.params[k] = sub.value;
        }
      }
      if (next.equals != null && typeof next.equals === 'string' && next.equals.includes('{')) {
        next.equals = substituteTemplate(next.equals, ctx, { allowUnknown: true }).value;
      }
      return next;
    });
    return {
      ...base,
      files,
      checklist,
      checks,
      overridePhrase: step.overridePhrase || 'override',
    };
  }

  if (step.kind === 'ensure-dashboard') {
    const spaceTpl = step.space || step.spaceName || '{project}';
    const spaceSub = substituteTemplate(spaceTpl, ctx);
    return {
      ...base,
      space: spaceSub.ok ? spaceSub.value : spaceTpl,
      spaceError: spaceSub.ok ? null : spaceSub.error,
    };
  }

  if (step.kind === 'choice') {
    return {
      ...base,
      options: (step.options || []).map((o) => {
        const cmd = resolveCommandTemplate(o.command, ctx, opts);
        return { label: o.label, command: cmd.ok ? cmd.value : o.command, display: cmd.display };
      }),
      selectedIndex: 0,
    };
  }

  const commands = [];
  const rawList = step.commands || (step.command ? [step.command] : []);
  for (const c of rawList) {
    const r = resolveCommandTemplate(c, ctx, opts);
    commands.push({
      template: c,
      shell: r.ok ? r.value : c,
      display: r.display || c,
      error: r.ok ? null : r.error,
    });
  }
  return { ...base, commands };
}

function coercePatchValue(key, v, patchTypes) {
  const types = patchTypes && typeof patchTypes === 'object' ? patchTypes : {};
  const t = types[key];
  if (t === 'bool') {
    if (typeof v === 'boolean') return v;
    const s = String(v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes';
  }
  return v;
}

module.exports = {
  homeFromEnv,
  expandTilde,
  defaultsFromRecipe,
  resolveDerived,
  validateVariableValue,
  validateAllVariables,
  substituteTemplate,
  substituteExplanation,
  shellQuote,
  resolveCommandTemplate,
  resolveStep,
  SAFE_NAME_RE,
};