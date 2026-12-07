'use strict';

const { ENGINES } = require('../../registry');
const engineModels = require('../../engine-models');

const MODEL_ID_RE = /^[A-Za-z0-9._:/@+-]+$/;

function listEngines() {
  return [...ENGINES].sort();
}

/** Ids from a recipe's legacy `models: { <engine>: [...] }` map (suggestions only). */
function recipeSuggestions(engine, recipe) {
  const list = recipe && recipe.models && recipe.models[engine];
  return Array.isArray(list) ? list.map(String).filter(Boolean) : [];
}

/**
 * Model ids to offer for an engine, from what the engine already told us
 * (cached list) or its built-in list. Never starts a process; the start flow
 * refreshes the list with `engineModels.listModels`.
 *
 * A recipe's old `models` list is not an allowlist: its ids are added as
 * suggestions only for engines that cannot list models (Copilot), where the
 * model check still probes them. For engines that list their models, an id
 * the engine did not list is never offered.
 *
 * @returns {{ models: string[], fallback: boolean, source: 'cache'|'builtin' }}
 */
function modelsForEngine(engine, recipe, opts = {}) {
  const env = opts.env || process.env;
  const eng = String(engine || 'cursor');
  const cached = eng === 'copilot' ? null : engineModels.readCache(eng, env);
  const known = cached ? cached.models.map((m) => m.id) : engineModels.builtinModels(eng).map((m) => m.id);
  const base = known.includes('auto') ? known : ['auto', ...known];
  const suggestions = recipeSuggestions(eng, recipe).filter((id) => (cached ? known.includes(id) : eng === 'copilot'));
  return {
    models: [...new Set([...base, ...suggestions])],
    fallback: !cached,
    source: cached ? 'cache' : 'builtin',
  };
}

function modelsWithNames(engine, recipe, opts = {}) {
  const env = opts.env || process.env;
  const { models, fallback, source } = modelsForEngine(engine, recipe, { env });
  const cached = engine === 'copilot' ? null : engineModels.readCache(engine, env);
  const names = new Map(((cached && cached.models) || []).map((m) => [m.id, m.name]));
  return {
    fallback,
    source,
    models: models.map((id) => ({ id, name: names.get(id) || engineModels.friendlyNameFor(id) })),
  };
}

function validateModelId(value) {
  const s = String(value || '').trim();
  if (!s) return { ok: false, error: 'model is required' };
  if (/\s/.test(s)) return { ok: false, error: 'model must not contain whitespace' };
  if (!MODEL_ID_RE.test(s)) {
    return { ok: false, error: 'model has invalid characters (allowed: A-Za-z0-9._:/@+-)' };
  }
  return { ok: true, value: s };
}

/** The recipe's default model (`model` variable default), else `auto`. */
function defaultModelForRecipe(recipe) {
  const defVar = ((recipe && recipe.variables) || []).find((x) => x && x.type === 'model');
  if (defVar && defVar.default) return String(defVar.default);
  const legacy = recipe && recipe.model && recipe.model.default;
  return legacy ? String(legacy) : 'auto';
}

module.exports = {
  listEngines,
  modelsForEngine,
  modelsWithNames,
  validateModelId,
  defaultModelForRecipe,
  friendlyNameFor: engineModels.friendlyNameFor,
  MODEL_ID_RE,
};
