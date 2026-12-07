'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { cacheHome } = require('../../engine-models');

function shortHash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 12);
}

function variablesHash(values) {
  const stable = JSON.stringify(values, Object.keys(values).sort());
  return shortHash(stable);
}

/** Machine-level: the same folder whichever project the wizard is started from. */
function stateDir(env = process.env) {
  return path.join(cacheHome(env), 'wizard-state');
}

/**
 * Saved progress for one recipe in one project folder. Keyed by the folder,
 * not the answers: a changed answer must not hide the earlier progress, and
 * the file never stores answers (they always come from the current summary).
 */
function progressFilePath(recipeId, projectDir, env = process.env) {
  const key = projectDir ? path.resolve(String(projectDir)) : '';
  return path.join(stateDir(env), `progress-${recipeId}-${shortHash(key)}.json`);
}

function stateFilePath(recipeId, values, env = process.env) {
  return progressFilePath(recipeId, values && values.projectDir, env);
}

function writeStateAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readState(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function findResumableStates(recipeId, env = process.env) {
  const dir = stateDir(env);
  if (!fs.existsSync(dir)) return [];
  const prefix = `progress-${recipeId}-`;
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => path.join(dir, f));
}

module.exports = {
  shortHash,
  variablesHash,
  stateDir,
  progressFilePath,
  stateFilePath,
  writeStateAtomic,
  readState,
  findResumableStates,
};
