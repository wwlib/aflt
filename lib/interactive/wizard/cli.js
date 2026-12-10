'use strict';

const { parseArgs } = require('../../util');
const { listRecipes, getRecipe } = require('./loader');
const { defaultsFromRecipe, validateAllVariables, engineFromContext } = require('./vars');
const engineModels = require('../../engine-models');
const { makeWarning } = require('../../warnings');
const { resolveAllSteps } = require('./resolve');

/**
 * Pull every `--set name=value` / `--set=name=value` out of argv before
 * parseArgs (which would otherwise swallow the pair as a single flag value and
 * keep only the last one).
 */
function extractSetFlags(argv) {
  const sets = {};
  const rest = [];
  const list = argv || [];
  const take = (body) => {
    const eq = body.indexOf('=');
    if (eq > 0) sets[body.slice(0, eq)] = body.slice(eq + 1);
  };
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--') {
      rest.push(...list.slice(i));
      break;
    }
    if (a === '--set' && i + 1 < list.length) {
      take(String(list[i + 1]));
      i++;
      continue;
    }
    if (typeof a === 'string' && a.startsWith('--set=')) {
      take(a.slice('--set='.length));
      continue;
    }
    rest.push(a);
  }
  return { sets, argv: rest };
}

function cmdWizard(argv, opts = {}) {
  const extracted = extractSetFlags(argv);
  const sets = extracted.sets;
  const { args, flags } = parseArgs(extracted.argv);
  const asJson = Boolean(flags.json);
  const dryRun = Boolean(flags['dry-run']);
  const print = Boolean(flags.print);
  const list = Boolean(flags.list);

  if (list || (!args[0] && !flags.help && !flags.h)) {
    const recipes = listRecipes(opts);
    if (asJson) {
      return {
        ok: true,
        json: recipes.map((r) => ({
          id: r.id,
          valid: r.valid,
          title: r.valid ? r.recipe.title : null,
          description: r.valid ? r.recipe.description : null,
          errors: r.valid ? null : r.errors,
          source: r.valid ? r.recipe._meta.source : null,
        })),
      };
    }
    const lines = recipes.map((r) => {
      if (!r.valid) return `${r.id}\tINVALID\t${(r.errors || []).join('; ')}`;
      return `${r.id}\t${r.recipe.title}\t[${r.recipe._meta.source}]`;
    });
    return { ok: true, text: lines.join('\n') + (lines.length ? '\n' : '') };
  }

  if (flags.help || flags.h) {
    const usage =
      'usage: aflt wizard [<recipe>] [--set name=value ...]   # on a terminal: a few questions, then the loop starts\n' +
      '       aflt wizard --list [--json]\n' +
      '       aflt wizard <recipe> [--set name=value ...] [--dry-run] [--print] [--no-check] [--json]';
    return { ok: true, text: usage + '\n' };
  }

  const recipeId = args[0];
  const entry = getRecipe(recipeId, opts);
  if (!entry) return { ok: false, error: `unknown recipe: ${recipeId}` };
  if (!entry.valid) {
    return { ok: false, error: `invalid recipe: ${(entry.errors || []).join('; ')}` };
  }

  const recipe = entry.recipe;
  const values = { ...defaultsFromRecipe(recipe), ...sets };
  for (const [k, v] of Object.entries(sets)) {
    if (v === 'true') values[k] = true;
    if (v === 'false') values[k] = false;
  }
  const validated = validateAllVariables(recipe, values, opts.env || process.env);
  if (!validated.ok) return { ok: false, error: validated.errors.join('; ') };

  const resolved = resolveAllSteps(recipe, validated.values, { ...opts, env: opts.env || process.env });
  const out = {
    recipe: recipeId,
    dryRun,
    variables: validated.values,
    steps: resolved.map((s) => ({
      id: s.id,
      title: s.title,
      kind: s.kind,
      cwd: s.cwd,
      commands: s.commands,
      path: s.path,
      patch: s.patch,
      normalizePhaseGates: s.normalizePhaseGates,
    })),
  };

  if (asJson) return { ok: true, json: out, variables: validated.values, recipe };
  if (print || dryRun) {
    const lines = [`# ${recipe.title}`, '', ...resolved.map((s) => formatStepPrint(s))];
    return { ok: true, text: lines.join('\n') + '\n', dryRun: true, variables: validated.values, recipe };
  }
  return { ok: false, error: 'pass --print or --dry-run to show resolved steps without executing' };
}

/**
 * `cmdWizard` plus the engine check of a `--set model=` answer (skip with
 * --no-check). The model is checked before any step can save it.
 */
async function cmdWizardChecked(argv, opts = {}) {
  const result = cmdWizard(argv, opts);
  if (!result.ok || !result.variables) return result;
  const { sets, argv: rest } = extractSetFlags(argv);
  if (sets.model == null || rest.includes('--no-check')) return result;
  const values = result.variables;
  const engine = engineFromContext({ recipe: result.recipe, values });
  if (!engine || !values.model) return result;
  const check = await (opts.checkModel || engineModels.checkModel)(engine, values.model, {
    env: opts.env || process.env,
    spawn: opts.spawn,
  });
  if (!check.ok) return { ok: false, error: `model: ${check.message}`, suggestion: check.suggestion || null };
  if (check.warning) return { ...result, warnings: [makeWarning('model-unchecked', check.message, { field: 'model' })] };
  return result;
}

/**
 * The interactive start flow runs on a terminal unless the command asks for a
 * listing or a preview (--list, --json, --print, --dry-run, --help).
 * Returns { recipeId, sets } or null.
 */
function startFlowRequest(argv, opts = {}) {
  if (!opts.tty) return null;
  const extracted = extractSetFlags(argv);
  const { args, flags } = parseArgs(extracted.argv);
  for (const f of ['list', 'json', 'print', 'dry-run', 'help', 'h']) if (flags[f]) return null;
  // --from-live / --result-file: the live view's `n` runs this flow as a child.
  const resultFile = typeof flags['result-file'] === 'string' ? flags['result-file'] : null;
  return { recipeId: args[0] || null, sets: extracted.sets, fromLive: Boolean(flags['from-live']), resultFile };
}

function formatStepPrint(s) {
  const parts = [`## ${s.id}: ${s.title} (${s.kind})`, `cwd: ${s.cwd || '.'}`];
  if (s.commands) {
    for (const c of s.commands) parts.push(`  $ ${c.display || c.shell}`);
  }
  if (s.path) parts.push(`  path: ${s.path}`);
  if (s.patch) parts.push(`  patch: ${JSON.stringify(s.patch)}`);
  if (s.normalizePhaseGates != null) {
    parts.push(
      `  normalizePhaseGates: ${s.normalizePhaseGates}` +
        (String(s.normalizePhaseGates).toLowerCase() === 'none'
          ? ' (clear plan-next / approve phase gates)'
          : '')
    );
  }
  if (s.options) {
    for (const o of s.options) parts.push(`  ? ${o.label}: ${o.display}`);
  }
  return parts.join('\n');
}

module.exports = {
  cmdWizard,
  cmdWizardChecked,
  extractSetFlags,
  startFlowRequest,
};