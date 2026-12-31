'use strict';

/**
 * Best-effort inference of a loop's target semver from definition fields.
 * Returns a sorted list of unique "M.m.p" strings, or [] when unknown.
 */

const COMPACT_V3 = /^v?(\d)(\d)(\d)$/i;
const SEMVER = /\b(\d+)\.(\d+)\.(\d+)\b/g;

function semverKey(major, minor, patch) {
  return `${Number(major)}.${Number(minor)}.${Number(patch)}`;
}

function pushVersion(set, major, minor, patch) {
  const m = Number(major);
  const n = Number(minor);
  const p = Number(patch);
  if (![m, n, p].every((x) => Number.isFinite(x) && x >= 0 && x <= 999)) return;
  set.add(semverKey(m, n, p));
}

function scrapeSemvers(text, set) {
  if (text == null || text === '') return;
  const s = String(text);
  SEMVER.lastIndex = 0;
  let m;
  while ((m = SEMVER.exec(s)) !== null) {
    pushVersion(set, m[1], m[2], m[3]);
  }
}

function compactFromToken(token) {
  const m = COMPACT_V3.exec(String(token).trim());
  if (!m) return null;
  return semverKey(m[1], m[2], m[3]);
}

function compactFromBasename(fileBase) {
  const base = String(fileBase || '');
  const m =
    base.match(/(?:^|[-_.])v?(\d)(\d)(\d)(?:[-_.]|$)/i) ||
    base.match(/eval[-_]?v?(\d)(\d)(\d)/i);
  if (!m) return null;
  return semverKey(m[1], m[2], m[3]);
}

function collectFromDefinition(definition) {
  const set = new Set();
  if (!definition || typeof definition !== 'object') return [];

  scrapeSemvers(definition.name, set);
  scrapeSemvers(definition.goal, set);
  scrapeSemvers(definition.acceptance, set);
  scrapeSemvers(definition.project, set);

  for (const p of definition.phases || []) {
    if (!p || typeof p !== 'object') continue;
    const compact = compactFromToken(p.id);
    if (compact) set.add(compact);
    scrapeSemvers(p.id, set);
    scrapeSemvers(p.title, set);
    scrapeSemvers(p.acceptance, set);
    if (p.eval && p.eval.command != null) {
      const cmd = p.eval.command;
      const joined = Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
      scrapeSemvers(joined, set);
      for (const part of Array.isArray(cmd) ? cmd : joined.split(/\s+/)) {
        const c = compactFromBasename(part);
        if (c) set.add(c);
      }
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

module.exports = {
  inferLoopTargetVersions: collectFromDefinition,
  compactFromToken,
  compactFromBasename,
  semverKey,
};