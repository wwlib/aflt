'use strict';

/**
 * Shared loop prompts: preamble/footer, @include lines, composition, and
 * fingerprints for reload / approved-config tracking.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const loopSnapshot = require('./loop-snapshot');
const protectedPaths = require('./protected-paths');
const { expandUserPath } = require('./util');

const INCLUDE_LINE_RE = /^\s*@include\s+(.+?)\s*$/;

/** Fields snapshotted at loop start / reload (not in loop.json on disk). */
const RUNTIME_DEFINITION_FIELDS = Object.freeze([
  'promptPreambleSnapshot',
  'promptPreambleSource',
  'promptFooterSnapshot',
  'promptFooterSource',
]);

const RUNTIME_PHASE_PROMPT_FIELDS = Object.freeze(['promptSnapshot', 'promptFileSource']);

function normalizeRel(rel) {
  return String(rel || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function hashPromptContent(text) {
  return `sha256:prompt:${crypto.createHash('sha256').update(String(text == null ? '' : text)).digest('hex')}`;
}

function relativeToCwd(cwd, absPath) {
  if (!cwd || !absPath) return null;
  const rel = path.relative(path.resolve(cwd), path.resolve(absPath));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return normalizeRel(rel);
}

/**
 * Resolve a prompt file path (same search order as loop.resolvePromptFilePath).
 */
function resolvePromptFilePath(promptFile, opts = {}) {
  const expanded = expandUserPath(String(promptFile || '').trim());
  if (!expanded) return null;
  if (path.isAbsolute(expanded)) return expanded;
  const bases = [];
  if (opts.definitionDir) bases.push(opts.definitionDir);
  if (opts.baseDir) bases.push(opts.baseDir);
  if (opts.cwd) bases.push(opts.cwd);
  bases.push(process.cwd());
  const seen = new Set();
  for (const base of bases) {
    if (!base) continue;
    const absBase = path.resolve(base);
    if (seen.has(absBase)) continue;
    seen.add(absBase);
    const candidate = path.resolve(absBase, expanded);
    if (fs.existsSync(candidate)) return candidate;
  }
  const fallbackBase = opts.definitionDir || opts.baseDir || opts.cwd || process.cwd();
  return path.resolve(fallbackBase, expanded);
}

function workspaceRoot(definition) {
  return definition && definition.cwd ? path.resolve(definition.cwd) : process.cwd();
}

function assertInsideWorkspace(absPath, root, label) {
  if (!loopSnapshot.isInside(absPath, root)) {
    const err = new Error(`${label || 'path'} escapes the loop workspace: ${absPath}`);
    err.code = 'PROMPT_PATH';
    throw err;
  }
}

function readTextFile(absPath) {
  return fs.readFileSync(absPath, 'utf8');
}

/**
 * Expand `@include <path>` lines in `text`. Paths resolve relative to
 * `fromFile` when set, else `workspace`. Detects cycles.
 */
function expandIncludes(text, opts = {}) {
  const workspace = path.resolve(opts.workspace || process.cwd());
  const fromFile = opts.fromFile ? path.resolve(opts.fromFile) : null;
  const stack = new Set(opts.stack || []);

  const lines = String(text == null ? '' : text).split('\n');
  const out = [];
  for (const line of lines) {
    const m = line.match(INCLUDE_LINE_RE);
    if (!m) {
      out.push(line);
      continue;
    }
    const spec = m[1].trim().replace(/^['"]|['"]$/g, '');
    const baseDir = fromFile ? path.dirname(fromFile) : workspace;
    let target = path.isAbsolute(spec) ? path.resolve(spec) : path.resolve(baseDir, spec);
    try {
      target = fs.realpathSync(target);
    } catch (_) {
      const err = new Error(`@include file not found: ${spec}`);
      err.code = 'PROMPT_INCLUDE';
      throw err;
    }
    assertInsideWorkspace(target, workspace, `@include ${spec}`);
    const canon = target;
    if (stack.has(canon)) {
      const err = new Error(`@include cycle detected at ${spec}`);
      err.code = 'PROMPT_INCLUDE';
      throw err;
    }
    stack.add(canon);
    let nested;
    try {
      nested = readTextFile(target);
    } catch (e) {
      const err = new Error(`@include file not readable: ${spec}`);
      err.code = 'PROMPT_INCLUDE';
      throw err;
    }
    const expanded = expandIncludes(nested, { workspace, fromFile: target, stack });
    stack.delete(canon);
    out.push(expanded);
  }
  return out.join('\n');
}

function readSharedText(definition, field, snapshotField, sourceField, opts = {}) {
  if (
    !opts.preferSourceFiles &&
    definition[snapshotField] &&
    fs.existsSync(definition[snapshotField])
  ) {
    return readTextFile(definition[snapshotField]);
  }
  const inline = definition[field];
  if (inline != null && String(inline).trim()) return String(inline);
  const fileField = `${field}File`;
  const src =
    definition[sourceField] && fs.existsSync(definition[sourceField])
      ? definition[sourceField]
      : definition[fileField];
  if (!src) return '';
  const abs = path.resolve(String(src));
  return expandIncludes(readTextFile(abs), { workspace: workspaceRoot(definition), fromFile: abs });
}

function readPhasePromptBody(definition, phase, opts = {}) {
  const preferSource = Boolean(opts.preferSourceFiles);
  let text = '';
  let fromFile = null;
  if (phase.prompt != null && String(phase.prompt).trim()) {
    text = String(phase.prompt);
  } else if (!preferSource && phase.promptSnapshot && fs.existsSync(phase.promptSnapshot)) {
    // Snapshots store fully resolved text; do not re-expand @include from live disk.
    return readTextFile(phase.promptSnapshot);
  } else if (phase.promptFile) {
    if (!fs.existsSync(phase.promptFile)) {
      throw new Error(
        `phase ${phase.id}: promptFile ${phase.promptFile} no longer exists and there is no prompt snapshot`
      );
    }
    fromFile = phase.promptFile;
    text = readTextFile(phase.promptFile);
  } else {
    throw new Error(`phase ${phase.id}: missing prompt`);
  }
  if (fromFile) {
    return expandIncludes(text, { workspace: workspaceRoot(definition), fromFile: path.resolve(fromFile) });
  }
  return expandIncludes(text, { workspace: workspaceRoot(definition) });
}

/** Loop + phase acceptance merged without duplicating identical text. */
function effectiveAcceptance(definition, phase) {
  const parts = [];
  const loopAcc = definition && definition.acceptance ? String(definition.acceptance).trim() : '';
  const phaseAcc = phase && phase.acceptance ? String(phase.acceptance).trim() : '';
  if (loopAcc) parts.push(loopAcc);
  if (phaseAcc && phaseAcc !== loopAcc && !loopAcc.includes(phaseAcc) && !phaseAcc.includes(loopAcc)) {
    parts.push(phaseAcc);
  } else if (phaseAcc && !loopAcc) {
    parts.push(phaseAcc);
  }
  if (!parts.length) return null;
  return parts.join('\n\n');
}

function appendAcceptanceBlock(text, definition, phase) {
  const acc = effectiveAcceptance(definition, phase);
  if (!acc) return text == null ? '' : String(text);
  const PHASE_ACCEPTANCE_HEADING =
    '## Acceptance criteria (definition of done for this phase)';
  const PHASE_ACCEPTANCE_DONE_NOTE =
    'After you finish, aflt runs the eval and then the onPass commit/merge/push (a failed onPass fails the phase). Do not commit, push, or merge yourself.';
  const section = ['', PHASE_ACCEPTANCE_HEADING, acc, '', PHASE_ACCEPTANCE_DONE_NOTE].join('\n');
  const base = text == null ? '' : String(text).replace(/\s*$/, '');
  return `${base}${section}\n`;
}

/**
 * Composed prompt body (preamble + phase + footer + acceptance), without
 * global agent guardrails.
 */
function composePhasePromptBody(definition, phase, opts = {}) {
  const chunks = [];
  const preamble = readSharedText(
    definition,
    'promptPreamble',
    'promptPreambleSnapshot',
    'promptPreambleSource',
    opts
  );
  const footer = readSharedText(
    definition,
    'promptFooter',
    'promptFooterSnapshot',
    'promptFooterSource',
    opts
  );
  if (preamble && String(preamble).trim()) chunks.push(String(preamble).trimEnd());
  chunks.push(readPhasePromptBody(definition, phase, opts).trimEnd());
  if (footer && String(footer).trim()) chunks.push(String(footer).trimEnd());
  let body = chunks.filter(Boolean).join('\n\n');
  return appendAcceptanceBlock(body, definition, phase);
}

function phasePromptFingerprint(definition, phase, opts = {}) {
  return hashPromptContent(composePhasePromptBody(definition, phase, opts));
}

/**
 * Physical prompt-related files under cwd to track for reload approval.
 * Returns [{ rel, abs }] deduped.
 */
function collectPromptFilesForApproval(definition, cwd) {
  const root = path.resolve(cwd || definition.cwd);
  const seen = new Map();
  const addAbs = (abs, role) => {
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return;
    const canon = (() => {
      try {
        return fs.realpathSync(abs);
      } catch (_) {
        return path.resolve(abs);
      }
    })();
    if (!loopSnapshot.isInside(canon, root)) return;
    const rel = relativeToCwd(root, canon);
    if (!rel) return;
    if (!seen.has(rel)) seen.set(rel, { rel, abs: canon, role });
  };

  const pathOpts = { cwd: root, definitionDir: null, baseDir: root };
  if (definition.promptPreambleFile) addAbs(resolvePromptFilePath(definition.promptPreambleFile, pathOpts), 'preamble');
  if (definition.promptFooterFile) addAbs(resolvePromptFilePath(definition.promptFooterFile, pathOpts), 'footer');

  const includeQueue = [];
  const scanIncludes = (abs) => {
    if (!abs || !fs.existsSync(abs)) return;
    let text;
    try {
      text = readTextFile(abs);
    } catch (_) {
      return;
    }
    for (const line of text.split('\n')) {
      const m = line.match(INCLUDE_LINE_RE);
      if (!m) continue;
      const spec = m[1].trim().replace(/^['"]|['"]$/g, '');
      const baseDir = path.dirname(abs);
      const target = path.isAbsolute(spec) ? path.resolve(spec) : path.resolve(baseDir, spec);
      addAbs(target, 'include');
      includeQueue.push(target);
    }
  };

  for (const p of definition.phases || []) {
    if (!p) continue;
    const src =
      p.promptFileSource && fs.existsSync(p.promptFileSource)
        ? p.promptFileSource
        : p.promptFile;
    if (src) {
      const abs = path.resolve(src);
      addAbs(abs, `phase:${p.id}`);
      scanIncludes(abs);
    }
  }
  while (includeQueue.length) {
    const next = includeQueue.shift();
    scanIncludes(next);
  }
  if (definition.promptPreambleFile) scanIncludes(resolvePromptFilePath(definition.promptPreambleFile, pathOpts));
  if (definition.promptFooterFile) scanIncludes(resolvePromptFilePath(definition.promptFooterFile, pathOpts));

  return [...seen.values()].sort((a, b) => a.rel.localeCompare(b.rel));
}

function buildApprovedConfigFiles(cwd, loopFileAbs, loopFileText, definition) {
  const relLoop = relativeToCwd(cwd, loopFileAbs);
  const files = [];
  if (relLoop) {
    files.push({
      path: relLoop,
      hash: protectedPaths.hashLoopConfig(loopFileText),
      kind: 'loop-config',
    });
  }
  for (const entry of collectPromptFilesForApproval(definition, cwd)) {
    const text = readTextFile(entry.abs);
    files.push({ path: entry.rel, hash: hashPromptContent(text), kind: 'prompt' });
  }
  return files;
}

function normalizeApprovedConfig(approvedConfig) {
  if (!approvedConfig || typeof approvedConfig !== 'object') return { primary: null, files: [] };
  const files = [];
  if (Array.isArray(approvedConfig.files)) {
    for (const f of approvedConfig.files) {
      if (f && f.path && f.hash) files.push({ path: normalizeRel(f.path), hash: String(f.hash), kind: f.kind || null });
    }
  } else if (approvedConfig.path && approvedConfig.hash) {
    files.push({
      path: normalizeRel(approvedConfig.path),
      hash: String(approvedConfig.hash),
      kind: 'loop-config',
    });
  }
  const primary =
    approvedConfig.path && approvedConfig.hash
      ? { path: normalizeRel(approvedConfig.path), hash: String(approvedConfig.hash) }
      : files.find((f) => f.kind === 'loop-config') || files[0] || null;
  return { primary, files };
}

function hashMatchesKind(kind, relPath, text, hash) {
  if (kind === 'loop-config' || (relPath && relPath.endsWith('loop.json'))) {
    return protectedPaths.hashLoopConfig(text) === hash;
  }
  return hashPromptContent(text) === hash;
}

/**
 * Copy a prompt file into the loop snapshot dir with @include lines expanded.
 */
function writeResolvedPromptSnapshot(srcAbs, dstAbs, workspace) {
  const abs = path.resolve(srcAbs);
  const text = readTextFile(abs);
  const resolved = expandIncludes(text, { workspace: path.resolve(workspace), fromFile: abs });
  fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
  fs.writeFileSync(dstAbs, resolved, 'utf8');
}

function readWorkingTreeFile(cwd, relPath) {
  try {
    return fs.readFileSync(path.join(path.resolve(cwd), relPath), 'utf8');
  } catch (_) {
    return null;
  }
}

function isApprovedPromptPath(cwd, relPath, approvedConfig) {
  const norm = normalizeRel(relPath);
  const { files } = normalizeApprovedConfig(approvedConfig);
  for (const f of files) {
    if (normalizeRel(f.path) !== norm) continue;
    const cur = readWorkingTreeFile(cwd, norm);
    if (cur == null) return false;
    return hashMatchesKind(f.kind, norm, cur, f.hash);
  }
  return false;
}

function verifyApprovedConfig(cwd, approvedConfig, loopFileAbs, loopFileText) {
  const { files } = normalizeApprovedConfig(approvedConfig);
  if (!files.length) return false;
  for (const f of files) {
    let text;
    if (loopFileAbs && normalizeRel(f.path) === relativeToCwd(cwd, loopFileAbs)) {
      text = loopFileText;
    } else {
      try {
        text = fs.readFileSync(path.join(cwd, f.path), 'utf8');
      } catch (_) {
        return false;
      }
    }
    if (!hashMatchesKind(f.kind, f.path, text, f.hash)) return false;
  }
  return true;
}

function sharedPromptSummary(definition) {
  if (!definition) return null;
  const bits = [];
  if (definition.promptPreamble || definition.promptPreambleFile || definition.promptPreambleSnapshot) {
    bits.push('preamble');
  }
  if (definition.promptFooter || definition.promptFooterFile || definition.promptFooterSnapshot) {
    bits.push('footer');
  }
  if (definition.acceptance) bits.push('loop acceptance');
  return bits.length ? bits.join(', ') : null;
}

module.exports = {
  INCLUDE_LINE_RE,
  RUNTIME_DEFINITION_FIELDS,
  RUNTIME_PHASE_PROMPT_FIELDS,
  hashPromptContent,
  resolvePromptFilePath,
  expandIncludes,
  writeResolvedPromptSnapshot,
  readPhasePromptBody,
  effectiveAcceptance,
  appendAcceptanceBlock,
  composePhasePromptBody,
  phasePromptFingerprint,
  collectPromptFilesForApproval,
  buildApprovedConfigFiles,
  normalizeApprovedConfig,
  isApprovedPromptPath,
  verifyApprovedConfig,
  sharedPromptSummary,
  relativeToCwd,
};