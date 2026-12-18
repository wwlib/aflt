'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { fleetDirFromEnv, envNonEmpty } = require('../../util');

function fleetRootFromEnv(env = process.env) {
  const home = envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || os.homedir();
  return path.join(home, '.agentfleet');
}
const { validateRecipe } = require('./schema');

const BUILTIN_ROOT = path.join(__dirname, '..', 'recipes');

/** Default wizard recipe order (cursor on first row); others sort alphabetically after. */
const BUILTIN_RECIPE_ORDER = ['quick-example', 'retro-rpg-example', 'holdout-improve-example'];

function compareRecipeId(a, b) {
  const ia = BUILTIN_RECIPE_ORDER.indexOf(a);
  const ib = BUILTIN_RECIPE_ORDER.indexOf(b);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return String(a).localeCompare(String(b));
}

function listBuiltinRecipeDirs() {
  if (!fs.existsSync(BUILTIN_ROOT)) return [];
  return fs
    .readdirSync(BUILTIN_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

function loadRecipeFile(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const id = path.basename(path.dirname(filePath));
  const validated = validateRecipe(raw, { id });
  if (!validated.ok) {
    return { id, path: filePath, valid: false, errors: validated.errors };
  }
  const recipe = validated.recipe;
  recipe._meta = {
    id: recipe.name || id,
    path: filePath,
    dir: path.dirname(filePath),
    source: filePath.includes(BUILTIN_ROOT) ? 'builtin' : 'user',
  };
  return { id: recipe._meta.id, path: filePath, valid: true, recipe };
}

function userRecipeDirs(opts = {}) {
  const env = opts.env || process.env;
  const dirs = [];
  const fleet = fleetRootFromEnv(env);
  dirs.push(path.join(fleet, 'recipes'));
  const home = fleetDirFromEnv(env);
  const homeRecipes = path.join(home, 'recipes');
  if (homeRecipes !== dirs[0]) dirs.push(homeRecipes);
  return dirs;
}

/**
 * User recipe with the same name overrides a built-in recipe.
 */
function listRecipes(opts = {}) {
  const byName = new Map();

  for (const dirName of listBuiltinRecipeDirs()) {
    const file = path.join(BUILTIN_ROOT, dirName, 'recipe.json');
    if (!fs.existsSync(file)) continue;
    try {
      const loaded = loadRecipeFile(file);
      byName.set(loaded.id, loaded);
    } catch (err) {
      byName.set(dirName, {
        id: dirName,
        path: file,
        valid: false,
        errors: [err.message || String(err)],
      });
    }
  }

  for (const userDir of userRecipeDirs(opts)) {
    if (!fs.existsSync(userDir)) continue;
    for (const name of fs.readdirSync(userDir)) {
      const tryFlat = path.join(userDir, name);
      let recipeFile = null;
      if (name.endsWith('.json') && fs.statSync(tryFlat).isFile()) recipeFile = tryFlat;
      else {
        const sub = path.join(userDir, name, 'recipe.json');
        if (fs.existsSync(sub)) recipeFile = sub;
      }
      if (!recipeFile) continue;
      try {
        const loaded = loadRecipeFile(recipeFile);
        loaded.recipe = loaded.recipe || null;
        if (loaded.valid && loaded.recipe) loaded.recipe._meta.source = 'user';
        byName.set(loaded.id, loaded);
      } catch (err) {
        const id = path.basename(recipeFile, '.json');
        byName.set(id, {
          id,
          path: recipeFile,
          valid: false,
          errors: [err.message || String(err)],
        });
      }
    }
  }

  return [...byName.values()].sort((a, b) => compareRecipeId(String(a.id), String(b.id)));
}

function getRecipe(id, opts = {}) {
  const list = listRecipes(opts);
  return list.find((r) => r.id === id) || null;
}

module.exports = {
  listRecipes,
  getRecipe,
  loadRecipeFile,
  BUILTIN_ROOT,
  userRecipeDirs,
};