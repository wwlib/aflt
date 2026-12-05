'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { fleetDirFromEnv } = require('../../util');

function variablesHash(values) {
  const stable = JSON.stringify(values, Object.keys(values).sort());
  return crypto.createHash('sha256').update(stable).digest('hex').slice(0, 12);
}

function stateDir(env = process.env) {
  return path.join(fleetDirFromEnv(env), 'wizard-state');
}

function stateFilePath(recipeId, values, env = process.env) {
  const h = variablesHash(values);
  return path.join(stateDir(env), `${recipeId}-${h}.json`);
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
  const prefix = `${recipeId}-`;
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => path.join(dir, f));
}

module.exports = {
  variablesHash,
  stateDir,
  stateFilePath,
  writeStateAtomic,
  readState,
  findResumableStates,
};