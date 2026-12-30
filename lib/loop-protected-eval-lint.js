'use strict';

/**
 * Static lint for protected eval scripts (no execution). Warns when version
 * literals in a script do not match inferred loop target versions.
 */

const fs = require('fs');
const path = require('path');
const protectedPaths = require('./protected-paths');
const { makeWarning, mergeWarnings } = require('./warnings');
const targetVersion = require('./loop-target-version');

const SCRIPT_EXT = new Set(['.sh', '.bash', '.js', '.mjs', '.cjs', '.py']);
const VERSION_LITERAL = /\b(\d+)\.(\d+)\.(\d+)\b/g;
const ESCAPED_VERSION = /(\d+)\\\.(\d+)\\\.(\d+)/g;

function isScriptPath(rel) {
  const ext = path.posix.extname(String(rel).replace(/\\/g, '/')).toLowerCase();
  return SCRIPT_EXT.has(ext);
}

function pathTokensFromEvalCommand(command) {
  if (command == null) return [];
  const argv = Array.isArray(command) ? command.map(String) : String(command).split(/\s+/);
  const out = [];
  for (const t of argv) {
    const s = t.trim();
    if (!s) continue;
    if (s.startsWith('-')) continue;
    const norm = s.replace(/^\.\//, '');
    if (norm.includes('/') || SCRIPT_EXT.has(path.posix.extname(norm).toLowerCase())) {
      out.push(norm);
    }
  }
  return out;
}

function walkProjectFiles(cwd) {
  const root = path.resolve(cwd);
  const files = [];
  function walk(dir, prefix) {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of ents) {
      if (ent.name === '.git') continue;
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(abs, rel);
      else if (ent.isFile()) files.push(rel.replace(/\\/g, '/'));
    }
  }
  walk(root, '');
  return files;
}

function protectedEvalScriptPaths(definition) {
  const cwd = definition.cwd;
  if (!cwd) return [];
  const patterns = new Set();
  for (const phase of definition.phases || []) {
    for (const g of protectedPaths.effectivePatterns(definition, phase)) {
      patterns.add(g);
    }
    for (const rel of pathTokensFromEvalCommand(phase.eval && phase.eval.command)) {
      patterns.add(rel);
    }
  }
  const list = [...patterns];
  if (!list.length) return [];

  const hits = new Set();
  const allFiles = walkProjectFiles(cwd);
  for (const rel of allFiles) {
    if (!isScriptPath(rel)) continue;
    const explicit = patterns.has(rel);
    const protectedHit =
      explicit ||
      protectedPaths.matchProtected([rel], list).length > 0;
    if (protectedHit) hits.add(rel);
  }
  return [...hits].sort();
}

function versionsInScriptText(text) {
  const found = new Set();
  const body = String(text == null ? '' : text);
  for (const re of [VERSION_LITERAL, ESCAPED_VERSION]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(body)) !== null) {
      found.add(targetVersion.semverKey(m[1], m[2], m[3]));
    }
  }
  return [...found];
}

function mismatchingVersions(scriptVersions, targets) {
  if (!targets.length) return [];
  const targetSet = new Set(targets);
  return scriptVersions.filter((v) => !targetSet.has(v));
}

/**
 * @param {object} definition normalized loop definition
 * @param {{ cwd?: string }} [opts]
 * @returns {object[]} warnings (lib/warnings.js shape)
 */
function lintProtectedEvalScripts(definition, opts = {}) {
  const def = definition;
  const targets = targetVersion.inferLoopTargetVersions(def);
  if (!targets.length) return [];

  const paths = protectedEvalScriptPaths(def);
  if (!paths.length) return [];

  const warnings = [];
  const cwd = def.cwd || opts.cwd;
  if (!cwd) return [];

  for (const rel of paths) {
    const abs = path.join(cwd, rel);
    let text;
    try {
      text = fs.readFileSync(abs, 'utf8');
    } catch (_) {
      continue;
    }
    const found = versionsInScriptText(text);
    const bad = mismatchingVersions(found, targets);
    if (!bad.length) continue;

    const baseHint = targetVersion.compactFromBasename(path.posix.basename(rel));
    const msg =
      `Protected eval script ${rel} references version ${bad.join(', ')}` +
      ` but the loop target version looks like ${targets.join(', ')}` +
      (baseHint && !targets.includes(baseHint)
        ? ` (filename suggests ${baseHint})`
        : '') +
      '; update the script before the loop runs or eval may never pass.';
    warnings.push(
      makeWarning('protected-eval-version-mismatch', msg, {
        field: 'protected',
        script: rel,
        foundVersions: bad,
        targetVersions: targets,
        hint:
          'Align version checks in the protected eval script with the loop milestone (phase id, goal, or acceptance).',
      })
    );
  }
  return warnings;
}

module.exports = {
  lintProtectedEvalScripts,
  protectedEvalScriptPaths,
  versionsInScriptText,
  mergeProtectedEvalLintWarnings(definition, existing, opts) {
    return mergeWarnings(existing || [], lintProtectedEvalScripts(definition, opts));
  },
};