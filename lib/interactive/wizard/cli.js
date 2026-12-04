'use strict';

const { parseArgs } = require('../../util');
const { listRecipes, getRecipe } = require('./loader');
const { defaultsFromRecipe, validateAllVariables } = require('./vars');
const { resolveAllSteps } = require('./resolve');

function parseSetFlags(flags, positional) {
  const sets = {};
  const rest = [...positional];
  while (rest.length) {
    const a = rest[0];
    if (a === '--set' && rest[1]) {
      const eq = rest[1].indexOf('=');
      if (eq > 0) {
        sets[rest[1].slice(0, eq)] = rest[1].slice(eq + 1);
      }
      rest.splice(0, 2);
      continue;
    }
    if (typeof a === 'string' && a.startsWith('--set=')) {
      const body = a.slice('--set='.length);
      const eq = body.indexOf('=');
      if (eq > 0) sets[body.slice(0, eq)] = body.slice(eq + 1);
      rest.shift();
      continue;
    }
    break;
  }
  return { sets, positional: rest };
}

function cmdWizard(argv, opts = {}) {
  const { args, flags } = parseArgs(argv || []);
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
      'usage: aflt wizard --list [--json]\n' +
      '       aflt wizard <recipe> [--set name=value ...] [--dry-run] [--print] [--json]';
    return { ok: true, text: usage + '\n' };
  }

  const recipeId = args[0];
  const { sets, positional: _p } = parseSetFlags(flags, args.slice(1));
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
    })),
  };

  if (asJson) return { ok: true, json: out };
  if (print || dryRun) {
    const lines = [`# ${recipe.title}`, '', ...resolved.map((s) => formatStepPrint(s))];
    return { ok: true, text: lines.join('\n') + '\n', dryRun: true };
  }
  return { ok: false, error: 'pass --print or --dry-run to show resolved steps without executing' };
}

function formatStepPrint(s) {
  const parts = [`## ${s.id}: ${s.title} (${s.kind})`, `cwd: ${s.cwd || '.'}`];
  if (s.commands) {
    for (const c of s.commands) parts.push(`  $ ${c.display || c.shell}`);
  }
  if (s.path) parts.push(`  path: ${s.path}`);
  if (s.patch) parts.push(`  patch: ${JSON.stringify(s.patch)}`);
  if (s.options) {
    for (const o of s.options) parts.push(`  ? ${o.label}: ${o.display}`);
  }
  return parts.join('\n');
}

module.exports = {
  cmdWizard,
  parseSetFlags,
};