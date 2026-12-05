'use strict';

const fs = require('fs');
const path = require('path');

function applyConfigPatch(filePath, patch, opts = {}) {
  if (!fs.existsSync(filePath)) {
    if (opts.createIfMissing) {
      const data = {};
      for (const [k, v] of Object.entries(patch)) {
        data[k] = v;
      }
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
  for (const [k, v] of Object.entries(patch)) {
    data[k] = v;
  }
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
  applyConfigPatch,
  writeConfigAtomic,
  diffLines,
};