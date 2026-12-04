'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Copy seedFrom to target only when target does not exist.
 * @returns {{ action: 'seeded'|'skipped-exists'|'no-seed', path: string }}
 */
function seedIfAbsent(targetPath, seedFrom) {
  const target = path.resolve(targetPath);
  if (fs.existsSync(target)) {
    return { action: 'skipped-exists', path: target };
  }
  if (!seedFrom) return { action: 'no-seed', path: target };
  const seed = path.resolve(seedFrom);
  if (!fs.existsSync(seed)) {
    throw new Error(`seedFrom not found: ${seed}`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(seed, target);
  return { action: 'seeded', path: target };
}

module.exports = {
  seedIfAbsent,
};