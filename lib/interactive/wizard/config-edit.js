'use strict';

const fs = require('fs');
const path = require('path');

/** Sentinel: remove a (possibly dotted) key instead of setting it. */
const UNSET = Object.freeze({ __afltUnset: true });

function isUnset(v) {
  return Boolean(v && typeof v === 'object' && v.__afltUnset === true);
}

function setAtPath(obj, dotted, value) {
  const parts = String(dotted).split('.').filter(Boolean);
  if (!parts.length) return;
  if (parts.length === 1) {
    obj[parts[0]] = value;
    return;
  }
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cur[p] || typeof cur[p] !== 'object' || Array.isArray(cur[p])) {
      cur[p] = {};
    }
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

function deleteAtPath(obj, dotted) {
  const parts = String(dotted).split('.').filter(Boolean);
  if (!parts.length) return;
  if (parts.length === 1) {
    delete obj[parts[0]];
    return;
  }
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object' || Array.isArray(cur[parts[i]])) {
      return;
    }
    cur = cur[parts[i]];
  }
  delete cur[parts[parts.length - 1]];
}

function applyPatchObject(data, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (isUnset(v)) deleteAtPath(data, k);
    else setAtPath(data, k, v);
  }
  return data;
}

function applyConfigPatch(filePath, patch, opts = {}) {
  if (!fs.existsSync(filePath)) {
    if (opts.createIfMissing) {
      const data = {};
      applyPatchObject(data, patch);
      const after = JSON.stringify(data, null, 2) + '\n';
      return { before: '', after, data, created: true };
    }
    const err = new Error(`config file does not exist: ${filePath}`);
    err.code = 'ENOENT';
    throw err;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`${filePath} is not valid JSON: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${filePath} must be a JSON object`);
  }
  const before = JSON.stringify(data, null, 2);
  applyPatchObject(data, patch);
  const after = JSON.stringify(data, null, 2) + '\n';
  return { before: before + (before.endsWith('\n') ? '' : '\n'), after, data };
}

function writeConfigAtomic(filePath, after, opts = {}) {
  const dir = path.dirname(filePath);
  if (opts.dryRun) return { written: false, path: filePath };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.wizard-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, after, 'utf8');
  fs.renameSync(tmp, filePath);
  return { written: true, path: filePath };
}

function diffLines(before, after) {
  const b = before.split('\n');
  const a = after.split('\n');
  const lines = [];
  const max = Math.max(b.length, a.length);
  for (let i = 0; i < max; i++) {
    const bl = b[i];
    const al = a[i];
    if (bl === al) lines.push(`  ${al ?? ''}`);
    else {
      if (bl != null) lines.push(`- ${bl}`);
      if (al != null) lines.push(`+ ${al}`);
    }
  }
  return lines.join('\n');
}

module.exports = {
  UNSET,
  isUnset,
  setAtPath,
  deleteAtPath,
  applyPatchObject,
  applyConfigPatch,
  writeConfigAtomic,
  diffLines,
};
