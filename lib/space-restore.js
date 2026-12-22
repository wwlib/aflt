'use strict';

/**
 * Restore a named space from a zip made by "aflt space archive" (or the live
 * view's S zip and delete flow).
 *
 *   aflt space restore <zip> [--as NAME] [--overwrite] [--no-engine] [--dry-run] [--json]
 *
 * The zip is checked before anything is written: it must pass "unzip -t",
 * hold only MANIFEST.json, space/ and engine/, have no path escapes and no entry
 * below a symlink, and its MANIFEST.json must be well formed. The space is
 * unpacked into a private staging folder beside the spaces folder, checked, and
 * only then renamed into spaces/<name>. A space that already exists is never
 * merged or overwritten unless --overwrite is given; then it is moved to
 * <fleet root>/restore-backups/ (never deleted) and only when nothing in it is
 * running. Engine chats go back to where the engine expects them only when the
 * destination is free, the layout matches this machine and the ids agree.
 * The zip is only ever read.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const copilot = require('./copilot');
const cursor = require('./cursor');
const loop = require('./loop');
const orchestrate = require('./orchestrate');
const registry = require('./registry');
const spaceRetire = require('./space-retire');
const archiveLib = require('./archive');
const turns = require('./turns');
const {
  plistBasenameForSpace,
  serviceLabelForSpace,
  spacesRootDir,
  validateSpaceName,
  which,
} = require('./util');

const ARCHIVE_TOOL = 'aflt space archive';
const TOP_LEVEL = new Set(['MANIFEST.json', 'space', 'engine']);
const FORBIDDEN_SEGMENTS = new Set(['mcp-oauth-config', 'session-token-keys']);
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{32}$/i;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_JSON_REWRITE_BYTES = 8 * 1024 * 1024;

function fail(code, message, extra = {}) {
  return { ok: false, code, error: message, ...extra };
}

function chmodSafe(p, mode) {
  try {
    fs.chmodSync(p, mode);
  } catch (_) {
    /* best effort */
  }
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (_) {
    return null;
  }
}

function insideOrEqual(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stampOf(d) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-` +
    `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function ensureUnzip(env) {
  const bin = which('unzip', env) || which('unzip');
  if (!bin) {
    const err = new Error('"unzip" binary not found on PATH (required for aflt space restore)');
    err.code = 'SPACE_RESTORE_BIN_MISSING';
    throw err;
  }
  return bin;
}

/**
 * List a zip: [{ name, type }] where type is '-' file, 'd' directory, 'l'
 * symlink or another unzip type letter. Reads the central directory only.
 */
function listZipEntries(unzipBin, zipPath, env) {
  const run = (flag) =>
    spawnSync(unzipBin, [flag, zipPath], {
      encoding: 'utf8',
      env,
      timeout: 60000,
      maxBuffer: 64 * 1024 * 1024,
    });
  const names = run('-Z1');
  const info = run('-Z');
  if (names.status !== 0 || info.status !== 0) {
    throw new Error(`could not list the archive: ${(names.stderr || info.stderr || '').trim()}`);
  }
  const nameList = String(names.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l !== '');
  const types = String(info.stdout || '')
    .split(/\r?\n/)
    .map((l) => /^([-dlcbps?])[-rwxsStT?]{9}\s/.exec(l))
    .filter(Boolean)
    .map((m) => m[1]);
  if (types.length !== nameList.length) {
    throw new Error('could not read the archive listing (entry names and types disagree)');
  }
  return nameList.map((name, i) => ({ name, type: types[i] }));
}

/** Problems that make a zip unsafe to unpack at all. */
function entryProblems(entries) {
  const problems = [];
  const symlinks = [];
  for (const e of entries) {
    const n = e.name;
    if (n.includes('\0') || n.includes('\\') || n.startsWith('/') || /^[A-Za-z]:/.test(n)) {
      problems.push(`unsafe entry name: ${JSON.stringify(n)}`);
      continue;
    }
    const segs = n.split('/').filter((s, i, a) => s !== '' || i === a.length - 1);
    if (segs.some((s) => s === '..' || s === '.')) {
      problems.push(`path escape in entry: ${n}`);
      continue;
    }
    if (!TOP_LEVEL.has(segs[0])) {
      problems.push(`unexpected entry outside MANIFEST.json, space/ and engine/: ${n}`);
      continue;
    }
    const bad = segs.find((s) => FORBIDDEN_SEGMENTS.has(s));
    if (bad) {
      problems.push(`forbidden path segment "${bad}": ${n}`);
      continue;
    }
    if (e.type === 'l') symlinks.push(n.replace(/\/+$/, ''));
    else if (e.type !== '-' && e.type !== 'd') {
      problems.push(`unsupported entry type "${e.type}": ${n}`);
    }
  }
  for (const link of symlinks) {
    const under = entries.find((e) => e.name.startsWith(link + '/'));
    if (under) {
      problems.push(`entry below a symlink: ${under.name} (symlink ${link})`);
    }
  }
  return { problems, symlinks };
}

function compareVersions(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** True for pre–0.1.0 npm releases (1.15.x and the rest of the old 1.x line). */
function isLegacyPreResetVersion(version) {
  const parts = String(version).split('.').map((x) => parseInt(x, 10) || 0);
  return parts[0] === 1;
}

/** Whether an archive's aflt version should trigger newer_archive (ignores naive 1.x > 0.x). */
function isArchiveVersionNewer(archiveVersion, currentVersion) {
  if (isLegacyPreResetVersion(archiveVersion) && !isLegacyPreResetVersion(currentVersion)) {
    return false;
  }
  return compareVersions(archiveVersion, currentVersion) > 0;
}

/** Validate a parsed MANIFEST.json. Returns { errors, warnings }. */
function validateManifest(manifest, currentVersion) {
  const errors = [];
  const warnings = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { errors: ['MANIFEST.json is not an object'], warnings };
  }
  if (manifest.tool !== ARCHIVE_TOOL) {
    errors.push(`MANIFEST.json tool is ${JSON.stringify(manifest.tool)}, expected "${ARCHIVE_TOOL}"`);
  }
  try {
    validateSpaceName(manifest.space);
  } catch (err) {
    errors.push(`MANIFEST.json space: ${err.message}`);
  }
  if (typeof manifest.spacePath !== 'string' || !path.isAbsolute(manifest.spacePath)) {
    errors.push('MANIFEST.json spacePath must be an absolute path');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    errors.push('MANIFEST.json createdAt is missing or not a date');
  }
  if (typeof manifest.engineIncluded !== 'boolean') {
    errors.push('MANIFEST.json engineIncluded must be true or false');
  }
  if (!Array.isArray(manifest.sessions)) {
    errors.push('MANIFEST.json sessions must be a list');
  } else {
    const seen = new Set();
    manifest.sessions.forEach((s, i) => {
      const where = `MANIFEST.json sessions[${i}]`;
      if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !s.id) {
        errors.push(`${where} has no id`);
        return;
      }
      if (seen.has(s.id)) errors.push(`${where} repeats id ${s.id}`);
      seen.add(s.id);
      if (s.enginePaths != null && !Array.isArray(s.enginePaths)) {
        errors.push(`${where} enginePaths must be a list`);
        return;
      }
      for (const item of s.enginePaths || []) {
        if (!item || typeof item.dest !== 'string' || typeof item.kind !== 'string') {
          errors.push(`${where} has an engine path without kind and dest`);
        }
      }
    });
  }
  if (!Array.isArray(manifest.loops)) {
    errors.push('MANIFEST.json loops must be a list');
  }
  if (typeof manifest.version === 'string' && currentVersion) {
    if (isArchiveVersionNewer(manifest.version, currentVersion)) {
      warnings.push({
        code: 'newer_archive',
        message: `the archive was made by aflt ${manifest.version}, newer than this aflt (${currentVersion}); some files may be unknown to it`,
      });
    }
  }
  return { errors, warnings };
}

function readZipText(unzipBin, zipPath, entry, env) {
  const res = spawnSync(unzipBin, ['-p', zipPath, entry], {
    encoding: 'utf8',
    env,
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) return null;
  return String(res.stdout || '');
}

/** Loops and sessions in a space folder that are running right now. */
function activeInSpaceHome(spacePath, opts) {
  const found = [];
  let report = null;
  try {
    report = loop.statusReportForHome(spacePath);
  } catch (_) {
    report = null;
  }
  if (report && report.ok && Array.isArray(report.loops)) {
    for (const l of report.loops) {
      if (l.active || (l.runnerPid != null && opts.isAlive(l.runnerPid))) {
        const pid = l.runnerPid ? ` (runner pid ${l.runnerPid})` : '';
        found.push(`loop "${l.name}" is active${pid}`);
      }
    }
  }
  let data = null;
  try {
    data = registry.loadFromHome(spacePath);
  } catch (_) {
    data = null;
  }
  for (const s of (data && data.sessions) || []) {
    const busy = archiveLib.sessionBusyForMutation(s, {
      isAlive: opts.isAlive,
      hostname: opts.hostname,
    });
    if (busy.busy) found.push(`session "${s.title || s.id}" is ${busy.reason}`);
  }
  return found;
}

/**
 * Where one archived engine item goes on this machine, or why it cannot go.
 * Never trusts the manifest's absolute "src" except for the Cursor project
 * folder name; the destination is rebuilt from the zip-relative path, the
 * session's chat id and the current engine home.
 */
function planEngineItem(session, item, ctx) {
  const base = { sessionId: session.id, kind: item.kind, dest: item.dest };
  const skip = (reason) => ({ ...base, action: 'skip', reason });
  if (ctx.noEngine) return skip('engine restore turned off (--no-engine)');
  if (item.kind === 'lock') return skip('lock files are not restored');

  const parts = String(item.dest).split('/');
  const chatId = session.chatId != null ? String(session.chatId) : '';
  if (parts[0] !== 'engine' || parts.some((p) => p === '' || p === '.' || p === '..')) {
    return skip('unrecognised layout');
  }
  if (!UUID_RE.test(chatId)) return skip('chat id is not a UUID');

  let target = null;
  let root = ctx.cursorHome;
  if (parts[1] === 'cursor' && item.kind === 'chat' && parts[2] === 'chats' && parts.length === 5) {
    const hash = parts[3];
    if (!HASH_RE.test(hash) || parts[4] !== chatId) return skip('chat path does not match the session');
    const cwd = session.cwd != null ? String(session.cwd) : '';
    if (!cwd) return skip('session has no cwd');
    if (cursor.workspaceHash(cwd) !== hash.toLowerCase()) {
      return skip('workspace hash does not match this machine for the session cwd');
    }
    target = path.join(ctx.cursorHome, 'chats', hash, chatId);
  } else if (
    parts[1] === 'cursor' &&
    item.kind === 'transcript' &&
    parts[2] === 'agent-transcripts' &&
    parts.length === 4
  ) {
    if (parts[3] !== chatId) return skip('transcript path does not match the session');
    const m = /(?:^|[/\\])projects[/\\]([^/\\]+)[/\\]agent-transcripts[/\\][^/\\]+$/.exec(
      String(item.src || '')
    );
    const slug = m ? m[1] : '';
    if (!SLUG_RE.test(slug)) return skip('transcript project folder is unknown');
    target = path.join(ctx.cursorHome, 'projects', slug, 'agent-transcripts', chatId);
  } else if (
    parts[1] === 'copilot' &&
    item.kind === 'chat' &&
    parts[2] === 'session-state' &&
    parts.length === 4
  ) {
    if (parts[3] !== chatId) return skip('chat path does not match the session');
    root = ctx.copilotRoot;
    target = path.join(ctx.copilotRoot, chatId);
  } else {
    return skip('unrecognised layout');
  }

  if (!insideOrEqual(root, target)) return skip('destination escapes the engine folder');
  if (ctx.claimed.has(target)) return skip('same destination as another session');
  if (lstatOrNull(target)) return skip('already exists on this machine');
  if (!ctx.zipHas(item.dest)) return skip('not in the archive');
  ctx.claimed.add(target);
  return { ...base, action: 'restore', target };
}

function walkFiles(root, visit) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (_) {
      continue;
    }
    for (const name of names) {
      const full = path.join(dir, name);
      const st = lstatOrNull(full);
      if (!st) continue;
      if (st.isDirectory()) stack.push(full);
      visit(full, st);
    }
  }
}

/** Remove symlinks and anything that is not a plain file or folder from a staged tree. */
function sanitizeStaged(root) {
  const removed = [];
  walkFiles(root, (full, st) => {
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
      fs.rmSync(full, { force: true });
      removed.push(path.relative(root, full));
    }
  });
  return removed;
}

function countFiles(root) {
  let n = 0;
  walkFiles(root, (full, st) => {
    if (st.isFile()) n += 1;
  });
  return n;
}

/**
 * Point recorded paths at the new space folder and, when the name changes, at
 * the new name. Only *.json files outside memory/ are touched, and only when
 * the result still parses.
 */
function rewriteSpaceFiles(stagedSpace, change) {
  const out = { rewritten: [], failed: [] };
  const pathRe =
    change.oldPath && change.oldPath !== change.newPath
      ? new RegExp(escapeRegExp(change.oldPath) + '(?![A-Za-z0-9._-])', 'g')
      : null;
  if (!pathRe && !change.renamed) return out;
  walkFiles(stagedSpace, (full, st) => {
    if (!st.isFile() || !full.endsWith('.json') || st.size > MAX_JSON_REWRITE_BYTES) return;
    const rel = path.relative(stagedSpace, full).split(path.sep);
    if (rel[0] === 'memory') return;
    let text;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch (_) {
      return;
    }
    let next = pathRe ? text.replace(pathRe, () => change.newPath) : text;
    if (change.renamed && rel.length === 1 && rel[0] === 'config.json') {
      try {
        const cfg = JSON.parse(next);
        if (cfg && typeof cfg === 'object') {
          cfg.space = { ...(cfg.space || {}), name: change.newName };
          if (cfg.service && typeof cfg.service === 'object') {
            cfg.service = {
              ...cfg.service,
              label: serviceLabelForSpace(change.newName),
              plist: plistBasenameForSpace(change.newName),
            };
          }
          next = JSON.stringify(cfg, null, 2) + '\n';
        }
      } catch (_) {
        /* the parse check below reports it */
      }
    }
    if (next === text) return;
    try {
      JSON.parse(next);
    } catch (_) {
      out.failed.push(rel.join('/'));
      return;
    }
    fs.writeFileSync(full, next);
    chmodSafe(full, st.mode & 0o777);
    out.rewritten.push(rel.join('/'));
  });
  return out;
}

function copyEngineItem(src, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const tmp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.aflt-restoring-${process.pid}`
  );
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    fs.cpSync(src, tmp, {
      recursive: true,
      dereference: false,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
    });
    if (lstatOrNull(target)) throw new Error('destination appeared while restoring');
    fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function uniqueBackupPath(fleetRoot, name, stamp) {
  const dir = path.join(fleetRoot, 'restore-backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let p = path.join(dir, `${name}-${stamp}`);
  for (let i = 2; lstatOrNull(p); i++) p = path.join(dir, `${name}-${stamp}-${i}`);
  return p;
}

/**
 * Restore a space from an archive zip.
 *
 * @param {string} zipPath
 * @param {{ as?: string, overwrite?: boolean, dryRun?: boolean, noEngine?: boolean,
 *   env?: object, originalEnv?: object, spacesRoot?: string, now?: Date|string,
 *   isAlive?: (pid:number)=>boolean, hostname?: string }} [opts]
 */
function restoreSpace(zipPath, opts = {}) {
  const env = opts.env || process.env;
  const originalEnv = opts.originalEnv || env;
  const dryRun = Boolean(opts.dryRun);
  const overwrite = Boolean(opts.overwrite);
  const isAlive = opts.isAlive || orchestrate.defaultIsAlive;
  const hostname = opts.hostname || os.hostname();
  const blockers = [];
  const warnings = [];

  if (!zipPath) return fail('SPACE_RESTORE_USAGE', 'archive path required');
  let asName = null;
  if (opts.as === true) return fail('SPACE_RESTORE_USAGE', '--as needs a space name');
  if (opts.as != null) {
    try {
      asName = validateSpaceName(opts.as);
    } catch (err) {
      return fail('SPACE_INVALID', err.message);
    }
  }

  const abs = path.resolve(String(zipPath));
  const zipStat = fs.existsSync(abs) ? fs.statSync(abs) : null;
  if (!zipStat || !zipStat.isFile()) {
    return fail('SPACE_RESTORE_ZIP_NOT_FOUND', `archive not found: ${abs}`, { zip: abs });
  }

  let unzipBin;
  try {
    unzipBin = ensureUnzip(env);
  } catch (err) {
    return fail(err.code, err.message);
  }

  const tq = spawnSync(unzipBin, ['-tq', abs], { encoding: 'utf8', env, timeout: 120000 });
  if (tq.status !== 0) {
    return fail(
      'SPACE_RESTORE_ZIP_INVALID',
      `archive failed unzip -tq: ${(tq.stderr || tq.stdout || '').trim()}`,
      { zip: abs }
    );
  }

  let entries;
  try {
    entries = listZipEntries(unzipBin, abs, env);
  } catch (err) {
    return fail('SPACE_RESTORE_ZIP_INVALID', err.message, { zip: abs });
  }
  const names = new Set(entries.map((e) => e.name.replace(/\/+$/, '')));
  const unsafe = entryProblems(entries);
  if (unsafe.problems.length) {
    return fail('SPACE_RESTORE_ZIP_UNSAFE', unsafe.problems[0], {
      zip: abs,
      problems: unsafe.problems,
    });
  }
  if (!names.has('MANIFEST.json')) {
    return fail('SPACE_RESTORE_MANIFEST', 'archive missing MANIFEST.json', { zip: abs });
  }
  if (![...names].some((n) => n.startsWith('space/'))) {
    return fail('SPACE_RESTORE_MANIFEST', 'archive has no space/ folder', { zip: abs });
  }

  let manifest;
  try {
    manifest = JSON.parse(readZipText(unzipBin, abs, 'MANIFEST.json', env) || '');
  } catch (err) {
    return fail('SPACE_RESTORE_MANIFEST', `MANIFEST.json invalid JSON: ${err.message}`, { zip: abs });
  }
  const checked = validateManifest(manifest, spaceRetire.packageVersion());
  if (checked.errors.length) {
    return fail('SPACE_RESTORE_MANIFEST', checked.errors[0], {
      zip: abs,
      problems: checked.errors,
    });
  }
  warnings.push(...checked.warnings);

  const originalSpace = manifest.space;
  const name = asName || originalSpace;
  const renamed = name !== originalSpace;
  const spacesRoot = path.resolve(opts.spacesRoot || spacesRootDir());
  const fleetRoot = path.dirname(spacesRoot);
  const target = path.join(spacesRoot, name);
  const existing = lstatOrNull(target);
  const spaceFileCount = entries.filter((e) => e.type === '-' && e.name.startsWith('space/')).length;

  const result = {
    zip: abs,
    sha256: null,
    bytes: zipStat.size,
    originalSpace,
    space: name,
    spacePath: target,
    renamed,
    overwritten: false,
    backupPath: null,
    backupDir: path.join(fleetRoot, 'restore-backups'),
    dryRun,
    manifest: {
      tool: manifest.tool,
      version: manifest.version || null,
      createdAt: manifest.createdAt,
      space: originalSpace,
      spacePath: manifest.spacePath,
      sessions: manifest.sessions.length,
      loops: manifest.loops.length,
      engineIncluded: manifest.engineIncluded,
      redacted: Array.isArray(manifest.redacted) ? manifest.redacted.length : 0,
    },
    files: spaceFileCount,
    skippedSymlinks: unsafe.symlinks,
    engine: { plan: [], restored: [], skipped: [] },
    rewritten: [],
    warnings,
    blockers,
    verify: null,
  };

  // An existing space is never merged and only replaced on request.
  if (existing) {
    if (!overwrite) {
      blockers.push({
        code: 'space_exists',
        message: `space "${name}" already exists (${target})`,
        hint: `Restore under another name with --as NEW-NAME, or replace it with --overwrite (the current folder is kept under ${path.join(fleetRoot, 'restore-backups')}).`,
      });
    } else {
      if (insideOrEqual(target, abs)) {
        blockers.push({
          code: 'zip_inside_target',
          message: `the archive is inside the space it would replace (${target})`,
          hint: 'Move the zip out of the space folder first.',
        });
      }
      for (const message of activeInSpaceHome(target, { isAlive, hostname })) {
        blockers.push({
          code: 'target_active',
          message: `cannot replace space "${name}": ${message}`,
          hint: `Stop it first (aflt --space ${name} loop stop NAME, aflt --space ${name} stop ID).`,
        });
      }
      for (const b of spaceRetire.envOverrideBlockers(name, target, originalEnv)) {
        blockers.push(b);
      }
    }
  }

  // Runs the archive itself recorded as active.
  for (const l of manifest.loops) {
    if (l && l.active && l.runnerPid != null && isAlive(l.runnerPid)) {
      blockers.push({
        code: 'archive_run_active',
        message: `loop "${l.name}" was active when archived and its runner (pid ${l.runnerPid}) is still running on this machine`,
        hint: 'Stop that loop first, then restore.',
      });
    } else if (l && l.active) {
      warnings.push({
        code: 'loop_was_active',
        message: `loop "${l.name}" was active when archived; it is restored as it was and not resumed`,
      });
    }
  }
  try {
    const regText = readZipText(unzipBin, abs, 'space/sessions.json', env);
    const reg = regText ? JSON.parse(regText) : null;
    for (const s of (reg && reg.sessions) || []) {
      const sameHost = !s.runHost || s.runHost === hostname;
      if (s && s.runPid != null && sameHost && isAlive(s.runPid)) {
        blockers.push({
          code: 'archive_run_active',
          message: `session "${s.title || s.id}" was running (pid ${s.runPid}) when archived and that pid is alive on this machine`,
          hint: 'Stop it first, then restore.',
        });
      }
    }
  } catch (_) {
    warnings.push({ code: 'registry_unreadable', message: 'space/sessions.json in the archive could not be read' });
  }

  // Engine chats: plan each item; restore only the safe ones.
  const engineCtx = {
    noEngine: Boolean(opts.noEngine),
    cursorHome: turns.cursorHome(env),
    copilotRoot: copilot.sessionStateRoot(env),
    claimed: new Set(),
    zipHas: (rel) => names.has(rel),
  };
  for (const s of manifest.sessions) {
    for (const item of s.enginePaths || []) {
      result.engine.plan.push(planEngineItem(s, item, engineCtx));
    }
  }
  if (manifest.engineIncluded === false) {
    warnings.push({ code: 'no_engine_data', message: 'the archive was made without engine chats (--no-engine)' });
  }
  const missingCwds = new Set();
  for (const p of result.engine.plan) {
    if (p.action !== 'restore') continue;
    const s = manifest.sessions.find((x) => x.id === p.sessionId);
    if (s && s.cwd && !fs.existsSync(s.cwd)) missingCwds.add(s.cwd);
  }
  if (missingCwds.size) {
    warnings.push({
      code: 'cwd_missing',
      message: `project folder not found on this machine: ${[...missingCwds].join(', ')}; chats are restored but cannot resume until it exists`,
    });
  }
  if (Array.isArray(manifest.redacted) && manifest.redacted.length) {
    const what = manifest.redacted.map((r) => `${r.path}:${r.field}`).join(', ');
    warnings.push({
      code: 'redacted',
      message: `secrets were redacted when archived (${what}); set them again if needed`,
    });
  }
  const mem = manifest.memoryRepo;
  if (mem && mem.path && mem.insideSpace === false) {
    warnings.push({
      code: 'memory_outside_space',
      message: `the memory repo lived outside the space (${mem.path}) and is not in the archive; config.json still points there`,
    });
  }
  if (unsafe.symlinks.length) {
    warnings.push({
      code: 'symlinks_skipped',
      message: `${unsafe.symlinks.length} symlink(s) in the archive are not restored`,
    });
  }
  if (renamed) {
    warnings.push({
      code: 'renamed',
      message: `restored as "${name}" (archived as "${originalSpace}"): recorded paths and the service label are updated; a dashboard port in config.json is kept, so change it if both spaces serve`,
    });
  }

  if (blockers.length) {
    return { ...result, ok: false, code: 'SPACE_RESTORE_BLOCKED', error: blockers[0].message };
  }
  if (dryRun) {
    result.engine.skipped = result.engine.plan.filter((p) => p.action === 'skip');
    result.engine.chats = engineChatsOf({ ...result, dryRun: true });
    return { ...result, ok: true };
  }

  // Real restore: stage, check, then rename into place.
  result.sha256 = sha256File(abs);
  fs.mkdirSync(fleetRoot, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(fleetRoot, '.restore-staging-'));
  chmodSafe(staging, 0o700);
  const stop = (code, message) => ({ ...result, ...fail(code, message) });
  try {
    // Symlink entries are never extracted (macOS unzip fails on some of them, and they are not restored anyway).
    const esc = (n) => n.replace(/[\\*?[\]]/g, (c) => '\\' + c);
    const skipArgs = unsafe.symlinks.length ? ['-x', ...unsafe.symlinks.map(esc)] : [];
    const un = spawnSync(unzipBin, ['-q', '-d', staging, abs, ...skipArgs], {
      encoding: 'utf8',
      env,
      timeout: 600000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (un.status !== 0) {
      return stop('SPACE_RESTORE_EXTRACT', `unzip failed: ${(un.stderr || un.stdout || '').trim()}`);
    }
    sanitizeStaged(staging);
    const stagedSpace = path.join(staging, 'space');
    const stagedStat = lstatOrNull(stagedSpace);
    if (!stagedStat || !stagedStat.isDirectory()) {
      return stop('SPACE_RESTORE_EXTRACT', 'archive has no space/ folder');
    }

    const rw = rewriteSpaceFiles(stagedSpace, {
      oldPath: manifest.spacePath,
      newPath: target,
      renamed,
      newName: name,
    });
    result.rewritten = rw.rewritten;
    if (rw.failed.length) {
      warnings.push({
        code: 'rewrite_failed',
        message: `could not update recorded paths in: ${rw.failed.join(', ')}`,
      });
    }

    const gotFiles = countFiles(stagedSpace);
    const expectedFiles = spaceFileCount;
    let sessionCount;
    try {
      sessionCount = registry.loadFromHome(stagedSpace).sessions.length;
    } catch (err) {
      return stop('SPACE_RESTORE_VERIFY', `restored registry is unreadable: ${err.message}; nothing was changed`);
    }
    result.verify = {
      ok: gotFiles === expectedFiles && sessionCount === manifest.sessions.length,
      files: gotFiles,
      expectedFiles,
      sessions: sessionCount,
      expectedSessions: manifest.sessions.length,
    };
    if (!result.verify.ok) {
      return stop(
        'SPACE_RESTORE_VERIFY',
        `restored tree does not match the manifest (files ${gotFiles}/${expectedFiles}, sessions ${sessionCount}/${manifest.sessions.length}); nothing was changed`
      );
    }

    fs.mkdirSync(spacesRoot, { recursive: true, mode: 0o700 });
    chmodSafe(stagedSpace, 0o700);
    let backup = null;
    if (lstatOrNull(target)) {
      if (!overwrite) {
        return stop('SPACE_EXISTS', `space "${name}" appeared while restoring; nothing was changed`);
      }
      backup = uniqueBackupPath(fleetRoot, name, stampOf(opts.now ? new Date(opts.now) : new Date()));
      fs.renameSync(target, backup);
    }
    try {
      fs.renameSync(stagedSpace, target);
    } catch (err) {
      if (backup) fs.renameSync(backup, target);
      return stop('SPACE_RESTORE_MOVE', `could not move the restored space into place: ${err.message}`);
    }
    result.overwritten = Boolean(backup);
    result.backupPath = backup;

    for (const p of result.engine.plan) {
      if (p.action !== 'restore') {
        result.engine.skipped.push(p);
        continue;
      }
      try {
        const src = path.join(staging, p.dest);
        if (!lstatOrNull(src)) throw new Error('not extracted');
        copyEngineItem(src, p.target);
        result.engine.restored.push(p);
      } catch (err) {
        result.engine.skipped.push({ ...p, action: 'skip', reason: `copy failed: ${err.message}` });
      }
    }
    result.engine.chats = engineChatsOf({ ...result, dryRun: false });
    return { ...result, ok: true };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

const ENGINE_LABELS = { cursor: 'Cursor', copilot: 'Copilot' };

/** The engine an archived engine item belongs to ("cursor", "copilot"), from its zip path. */
function engineOfItem(p) {
  const parts = String((p && p.dest) || '').split('/');
  return parts[0] === 'engine' && parts[1] ? parts[1] : 'other';
}

/**
 * Engine items counted as chats, not files: one chat per session and engine.
 * A Cursor chat and its agent transcript are one chat. A chat is "put back"
 * when any of its files is restored, else "left alone" (with the first
 * reason). Lock files are never counted. Only engines that have items appear,
 * in a stable order (Cursor, Copilot, then others).
 * @param {object[]} put restored (or to-be-restored) items
 * @param {object[]} left skipped items
 * @returns {{ engine: string, label: string, put: number, left: number, transcripts: number, reasons: Record<string, number> }[]}
 */
function engineChatCounts(put, left) {
  const chats = new Map();
  const add = (p, restored) => {
    if (!p || p.kind === 'lock') return;
    const engine = engineOfItem(p);
    const k = engine + ' ' + String(p.sessionId);
    let c = chats.get(k);
    if (!c) {
      c = { engine, restored: false, transcripts: 0, reason: null };
      chats.set(k, c);
    }
    if (restored) {
      c.restored = true;
      if (p.kind === 'transcript') c.transcripts += 1;
    } else if (!c.reason) {
      c.reason = p.reason || 'skipped';
    }
  };
  for (const p of put || []) add(p, true);
  for (const p of left || []) add(p, false);
  const byEngine = new Map();
  for (const c of chats.values()) {
    let e = byEngine.get(c.engine);
    if (!e) {
      e = { engine: c.engine, label: ENGINE_LABELS[c.engine] || c.engine, put: 0, left: 0, transcripts: 0, reasons: {} };
      byEngine.set(c.engine, e);
    }
    if (c.restored) {
      e.put += 1;
      e.transcripts += c.transcripts;
    } else {
      e.left += 1;
      e.reasons[c.reason] = (e.reasons[c.reason] || 0) + 1;
    }
  }
  const order = ['cursor', 'copilot'];
  const rank = (e) => (order.includes(e) ? order.indexOf(e) : order.length);
  return [...byEngine.values()].sort((a, b) => rank(a.engine) - rank(b.engine) || (a.engine < b.engine ? -1 : 1));
}

/** engineChatCounts for a restore result: the planned items for a dry run, the restored ones after. */
function engineChatsOf(result) {
  const engine = (result && result.engine) || {};
  const plan = engine.plan || [];
  const put = result && result.dryRun ? plan.filter((p) => p.action === 'restore') : engine.restored || [];
  const left = result && result.dryRun ? plan.filter((p) => p.action === 'skip') : engine.skipped || [];
  return engineChatCounts(put, left);
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Plain-text report for a restoreSpace result (dry run, success or refusal). */
function formatRestoreSummary(result) {
  const lines = [];
  const m = result.manifest || {};
  if (!result.ok) {
    lines.push(`aflt space restore: ${result.blockers && result.blockers.length ? 'blocked' : 'not restored'}`);
    const list =
      result.blockers && result.blockers.length
        ? result.blockers
        : [{ code: result.code, message: result.error }];
    for (const b of list) {
      lines.push(`  [${b.code}] ${b.message}`);
      if (b.hint) lines.push(`    hint: ${b.hint}`);
    }
    return lines.join('\n') + '\n';
  }
  const verb = result.dryRun ? 'would restore' : 'restored';
  const was = result.renamed ? ` (archived as ${result.originalSpace})` : '';
  lines.push(`${result.dryRun ? 'dry run: ' : ''}${verb} space ${result.space}${was}`);
  const sha = result.sha256 ? `, sha256 ${result.sha256.slice(0, 12)}…` : '';
  lines.push(`  archive:  ${result.zip} (${formatBytes(result.bytes)}${sha})`);
  lines.push(`  made by:  aflt ${m.version || '?'} on ${m.createdAt}`);
  lines.push(`  space:    ${result.spacePath}`);
  lines.push(`  contents: ${result.files} file(s), ${m.sessions} session(s), ${m.loops} loop(s)`);
  if (result.overwritten) lines.push(`  replaced: the previous folder is kept at ${result.backupPath}`);
  if (result.rewritten.length) {
    lines.push(`  updated:  recorded paths in ${result.rewritten.length} file(s)`);
  }
  const restoring = result.dryRun
    ? result.engine.plan.filter((p) => p.action === 'restore')
    : result.engine.restored;
  const skipped = result.engine.skipped;
  lines.push(
    `  engine:   ${restoring.length} item(s) ${result.dryRun ? 'would be restored' : 'restored'}, ${skipped.length} skipped`
  );
  for (const c of engineChatsOf(result)) {
    const t = c.transcripts ? ` (with ${c.transcripts} transcript${c.transcripts === 1 ? '' : 's'})` : '';
    lines.push(
      `  chats:    ${c.label}: ${c.put} chat${c.put === 1 ? '' : 's'} ${result.dryRun ? 'would be restored' : 'restored'}${t}, ${c.left} left alone`
    );
  }
  const reasons = {};
  for (const p of skipped) reasons[p.reason] = (reasons[p.reason] || 0) + 1;
  for (const [reason, n] of Object.entries(reasons)) lines.push(`    skipped ${n}: ${reason}`);
  for (const w of result.warnings) lines.push(`  warning:  ${w.message}`);
  if (result.dryRun) {
    lines.push('  nothing was written; run again without --dry-run to restore');
  } else {
    lines.push(`  next:     aflt --space ${result.space} ls --all   |   aflt --space ${result.space} loop status`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse the words after "aflt space restore". Boolean flags never swallow the
 * next word, so "--overwrite lab.zip" and "lab.zip --dry-run" both work.
 */
function parseRestoreArgs(argv) {
  const out = { zip: null, as: null, overwrite: false, dryRun: false, noEngine: false, json: false };
  const words = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < words.length; i++) {
    const a = String(words[i]);
    if (a === '--overwrite') out.overwrite = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--no-engine') out.noEngine = true;
    else if (a === '--json') out.json = true;
    else if (a === '--as') {
      const next = words[i + 1];
      if (next == null || String(next).startsWith('-')) return { ...out, error: '--as needs a space name' };
      out.as = String(next);
      i += 1;
    } else if (a.startsWith('--as=')) {
      out.as = a.slice(5);
      if (!out.as) return { ...out, error: '--as needs a space name' };
    } else if (a.startsWith('-')) {
      return { ...out, error: `unknown option for space restore: ${a}` };
    } else if (out.zip == null) out.zip = a;
    else return { ...out, error: `unexpected argument: ${a}` };
  }
  if (!out.zip) return { ...out, error: 'archive path required' };
  return out;
}

module.exports = {
  restoreSpace,
  formatRestoreSummary,
  parseRestoreArgs,
  validateManifest,
  listZipEntries,
  entryProblems,
  planEngineItem,
  engineChatCounts,
  engineChatsOf,
};
