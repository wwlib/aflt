'use strict';

const os = require('os');
const path = require('path');
const { validateSpaceName, spaceHomeDir, envNonEmpty, normalizeProjectName } = require('../../util');
const { listEngines, validateModelId } = require('./models');
const engineModels = require('../../engine-models');
const { UNSET } = require('./config-edit');

const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const BUDGET_LIMIT_TYPES = new Set(['tokenBudget', 'budgetLimit']);

function isBudgetLimitType(type) {
  return BUDGET_LIMIT_TYPES.has(String(type || ''));
}

function isUnlimitedBudgetValue(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return !s || s === 'unlimited' || s === 'none' || s === '0';
}

/** Stored value stays "unlimited"; TUI / summary shows "no limits". */
function formatBudgetLimitDisplay(value) {
  return isUnlimitedBudgetValue(value) ? 'no limits' : String(value).trim();
}

function validateBudgetLimitValue(name, value) {
  if (isUnlimitedBudgetValue(value)) {
    return { ok: true, value: 'unlimited' };
  }
  const n = Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1) {
    return { ok: false, error: `${name}: unlimited or a positive integer` };
  }
  return { ok: true, value: String(n) };
}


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
    else if (v.type === 'model' && recipe.model && recipe.model.default) out[v.name] = String(recipe.model.default);
    else if (v.type === 'bool') out[v.name] = false;
    else out[v.name] = '';
  }
  return out;
}

function resolveDerived(recipe, values, env = process.env) {
  const ctx = { ...values };
  // Folder, space and loop names all come from the same normalized project name.
  if (ctx.project) ctx.project = normalizeProjectName(ctx.project) || ctx.project;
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
  if (isBudgetLimitType(v.type)) {
    return validateBudgetLimitValue(name, value);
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
    if (!m.ok) return { ok: false, error: `${name}: ${m.error}` };
    const engine = engineFromContext(ctx);
    if (engine) {
      const known = engineModels.checkModelSync(engine, m.value, { env: ctx.env || process.env });
      if (!known.ok) {
        return { ok: false, error: `${name}: ${known.message}`, suggestion: known.suggestion || null };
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
    // One name for the folder, the space and the loop: dots, spaces and
    // uppercase become lowercase dashes (lib/util.js normalizeProjectName).
    s = normalizeProjectName(s);
    if (!s || !SAFE_NAME_RE.test(s)) {
      return { ok: false, error: `${name}: use letters and digits (other characters become dashes)` };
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

/**
 * Engine a model is checked against: the validated engine, else the current
 * value of the recipe's engine variable, else that variable's default.
 */
function engineFromContext(ctx = {}) {
  const valid = new Set(listEngines());
  const pick = (x) => {
    const s = x == null ? '' : String(x).trim();
    return valid.has(s) ? s : null;
  };
  const engineVar = ((ctx.recipe && ctx.recipe.variables) || []).find((x) => x && x.type === 'engine');
  const key = engineVar ? engineVar.name : 'engine';
  return (
    pick(ctx.normalized && ctx.normalized[key]) ||
    pick(ctx.values && ctx.values[key]) ||
    pick(engineVar && engineVar.default) ||
    null
  );
}

/**
 * Validate one variable with the full set of current values, so checks that
 * depend on another answer (a model depends on the engine) always run. Every
 * UI should validate a single field through this.
 */
function validateVariableInContext(recipe, v, values = {}, env = process.env) {
  return validateVariableValue(v, values[v.name], { env, recipe, values });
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
  // Allow `=` so `--var k=v` stays unquoted when values are simple.
  if (/^[A-Za-z0-9._/=:@%+-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\"'\"'`)}'`;
}

/**
 * Names of recipe variables to pass to `aflt loop init` as `--var k=v`.
 * Recipe may set `loopInitVars: ["port", ...]`; otherwise all `variables[].name`
 * are passed. Empty list / no variables → nothing appended (today's behavior).
 */
function loopInitVarNames(recipe) {
  if (!recipe) return [];
  if (Array.isArray(recipe.loopInitVars)) {
    return recipe.loopInitVars.map(String).filter(Boolean);
  }
  return (recipe.variables || []).map((v) => v && v.name).filter(Boolean);
}

/**
 * Build `--var k=v` argv fragments from resolved recipe values.
 * @returns {string[]} e.g. ['--var', 'port=8812']
 */
function buildLoopInitVarArgs(recipe, ctx) {
  const names = loopInitVarNames(recipe);
  const out = [];
  for (const name of names) {
    if (ctx[name] == null || ctx[name] === '') continue;
    out.push('--var', `${name}=${ctx[name]}`);
  }
  return out;
}

/**
 * Append recipe `--var` flags to an `aflt loop init` command line when missing.
 */
function appendLoopInitVars(displayLine, recipe, ctx) {
  const line = String(displayLine || '').trim();
  if (!/\baflt\s+loop\s+init\b/.test(line)) return line;
  if (/\s--var(=|\s)/.test(line)) return line;
  const args = buildLoopInitVarArgs(recipe, ctx);
  if (!args.length) return line;
  // Insert before trailing flags that are usually last is fine; append is enough.
  const parts = [];
  for (let i = 0; i < args.length; i += 2) {
    parts.push(`${args[i]} ${shellQuote(args[i + 1])}`);
  }
  return `${line} ${parts.join(' ')}`;
}

/**
 * When plannedPhaseGate is unattended (`none`), pass `--no-gate` so loop-init
 * policy does not require phase-level approve gates the pin step would clear.
 */
function appendLoopInitNoGate(displayLine, ctx) {
  const line = String(displayLine || '').trim();
  if (!/\baflt\s+loop\s+init\b/.test(line)) return line;
  if (/\s--no-gate\b/.test(line)) return line;
  const gate = ctx && ctx.plannedPhaseGate != null ? String(ctx.plannedPhaseGate).trim().toLowerCase() : '';
  if (gate !== 'none') return line;
  return `${line} --no-gate`;
}

/**
 * Ensure `aflt init …` binds the project's own space: inject `--space {project}`
 * when the resolved context has `project` and the command does not already set space.
 */
function ensureInitProjectSpace(displayLine, ctx) {
  const line = String(displayLine || '').trim();
  if (!/\baflt\s+init\b/.test(line)) return line;
  if (/\s--space(=|\s)/.test(line)) return line;
  const project = ctx && ctx.project != null ? String(ctx.project).trim() : '';
  if (!project) return line;
  // After `aflt init <name>` insert `--space <project>`.
  return line.replace(/\baflt\s+init\s+(\S+)/, (m, name) => `aflt init ${name} --space ${shellQuote(project)}`);
}

/**
 * Resolve a command template to argv string parts (for display) and shell line (for spawn).
 */
function resolveCommandTemplate(cmdTemplate, ctx, opts = {}) {
  const sub = substituteTemplate(cmdTemplate, ctx, opts);
  if (!sub.ok) return sub;
  let display = sub.value.trim();
  display = ensureInitProjectSpace(display, ctx);
  if (opts.recipe) display = appendLoopInitVars(display, opts.recipe, ctx);
  display = appendLoopInitNoGate(display, ctx);
  let line = display;
  if (line.startsWith('aflt ') || line === 'aflt') {
    const afJs = opts.afJs || path.join(__dirname, '..', '..', '..', 'bin', 'af.js');
    line = `node ${JSON.stringify(afJs)} ${line.slice(4).trimStart()}`;
  }
  return { ok: true, value: line, display };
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
    let normalizePhaseGates = null;
    if (step.normalizePhaseGates != null) {
      if (typeof step.normalizePhaseGates === 'string' && step.normalizePhaseGates.includes('{')) {
        normalizePhaseGates = substituteTemplate(step.normalizePhaseGates, ctx, { allowUnknown: true }).value;
      } else {
        normalizePhaseGates = String(step.normalizePhaseGates);
      }
    }
    return {
      ...base,
      path: p.ok ? expandTilde(p.value, opts.env) : p.value,
      patch,
      createIfMissing: Boolean(step.createIfMissing),
      normalizePhaseGates,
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
    const cmdOpts = { ...opts, recipe };
    return {
      ...base,
      options: (step.options || []).map((o) => {
        const cmd = resolveCommandTemplate(o.command, ctx, cmdOpts);
        return { label: o.label, command: cmd.ok ? cmd.value : o.command, display: cmd.display };
      }),
      selectedIndex: 0,
    };
  }

  const commands = [];
  const rawList = step.commands || (step.command ? [step.command] : []);
  const cmdOpts = { ...opts, recipe };
  for (const c of rawList) {
    const r = resolveCommandTemplate(c, ctx, cmdOpts);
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
  // Positive integer, or the explicit string "unlimited" when unlimited/empty/0.
  // Recipes use this for budget caps so loop.json records the choice instead of
  // dropping the field (a missing cap reads as "forgot", spec section 7.5).
  if (t === 'numberOrUnlimited') {
    if (v == null) return 'unlimited';
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || v <= 0) return 'unlimited';
      return Math.floor(v);
    }
    const s = String(v).trim().toLowerCase();
    if (!s || s === 'unlimited' || s === 'none' || s === '0') return 'unlimited';
    const n = Number(String(v).trim());
    if (!Number.isFinite(n) || n <= 0) return 'unlimited';
    return Math.floor(n);
  }
  // Positive integer, or UNSET when unlimited/empty/0 — used to pin optional
  // nested fields like budget.maxTokens without inventing a cap.
  if (t === 'numberOrUnset' || t === 'tokens') {
    if (v == null) return UNSET;
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || v <= 0) return UNSET;
      return Math.floor(v);
    }
    const s = String(v).trim().toLowerCase();
    if (!s || s === 'unlimited' || s === 'none' || s === '0') return UNSET;
    const n = Number(String(v).trim());
    if (!Number.isFinite(n) || n <= 0) return UNSET;
    return Math.floor(n);
  }
  return v;
}

module.exports = {
  homeFromEnv,
  expandTilde,
  defaultsFromRecipe,
  resolveDerived,
  validateVariableValue,
  validateVariableInContext,
  validateAllVariables,
  engineFromContext,
  substituteTemplate,
  substituteExplanation,
  shellQuote,
  loopInitVarNames,
  buildLoopInitVarArgs,
  appendLoopInitVars,
  appendLoopInitNoGate,
  ensureInitProjectSpace,
  resolveCommandTemplate,
  resolveStep,
  coercePatchValue,
  isBudgetLimitType,
  isUnlimitedBudgetValue,
  formatBudgetLimitDisplay,
  validateBudgetLimitValue,
  SAFE_NAME_RE,
};