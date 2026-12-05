'use strict';

const { ENGINES } = require('../../registry');
const { DEFAULT_MODELS } = require('../../loop-init');

/** Fallback pick-lists when no live engine API exists (marked in UI). */
const FALLBACK_MODELS = {
  cursor: [
    'auto',
    'composer-2.5',
    'claude-opus-5.5',
    'claude-sonnet-5.5',
    'gpt-6.2-sol-high',
    'gpt-5.3-codex',
  ],
  copilot: [
    'auto',
    'claude-opus-5.5',
    'claude-sonnet-5.5',
    'claude-opus-4.6',
    'gpt-5.2',
  ],
  opencode: ['auto', 'claude-opus-5.5', 'gpt-5.2'],
};

const MODEL_ID_RE = /^[A-Za-z0-9._:/@+-]+$/;

function listEngines() {
  return [...ENGINES].sort();
}

function modelsForEngine(engine, recipe) {
  const custom =
    recipe && recipe.models && recipe.models[engine] && Array.isArray(recipe.models[engine])
      ? recipe.models[engine].map(String)
      : null;
  if (custom && custom.length) return { models: custom, fallback: false };
  const defaults = DEFAULT_MODELS[engine];
  const fromDefaults = [];
  if (defaults) {
    if (defaults.build) fromDefaults.push(defaults.build);
    if (defaults.plan && defaults.plan !== defaults.build) fromDefaults.push(defaults.plan);
  }
  const fb = FALLBACK_MODELS[engine] || FALLBACK_MODELS.cursor;
  const merged = [...new Set([...fromDefaults, ...fb])];
  return { models: merged, fallback: true };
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

module.exports = {
  listEngines,
  modelsForEngine,
  validateModelId,
  FALLBACK_MODELS,
  MODEL_ID_RE,
};