'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Copy seedFrom to target only when target does not exist.
 * When target already exists and differs from the bundled seed, warn (never overwrite).
 * @returns {{ action: 'seeded'|'skipped-exists'|'no-seed', path: string, warning?: string }}
 */
function seedIfAbsent(targetPath, seedFrom) {
  const target = path.resolve(targetPath);
  if (fs.existsSync(target)) {
    const out = { action: 'skipped-exists', path: target };
    if (seedFrom) {
      const seed = path.resolve(seedFrom);
      if (fs.existsSync(seed)) {
        try {
          const a = fs.readFileSync(target);
          const b = fs.readFileSync(seed);
          if (!a.equals(b)) {
            out.warning =
              `existing file differs from bundled seed (left unchanged): ${target}`;
          }
        } catch (_) {
          /* ignore compare errors */
        }
      }
    }
    return out;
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
