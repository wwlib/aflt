'use strict';

/**
 * Move fleet artifacts between the fleet root and named spaces (or space→space)
 * without changing session project cwds. Copy → verify → delete; manifest for undo.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  defaultFleetDir,
  spaceHomeDir,
  validateSpaceName,
  homeDir,
} = require('./util');
const spaceLib = require('./space');
const herdr = require('./herdr');

const MANIFEST_VERSION = 1;
const REHOME_DIR = 'rehome';
const TEST_JUNK_BASE = /^af-pn-repo-/;

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function parseRunnerLock(lp) {
  try {
    if (!fs.existsSync(lp)) return null;
    const lines = String(fs.readFileSync(lp, 'utf8') || '').split(/\n/);
    const pid = Number(String(lines[0] || '').trim());
    return {
      path: lp,
      pid: Number.isFinite(pid) && pid > 0 ? pid : null,
      alive: Number.isFinite(pid) && pid > 0 ? isPidAlive(pid) : false,
    };
  } catch (_) {
    return null;
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function fileDigest(filePath) {
  const st = fs.statSync(filePath);
  if (!st.isFile()) return null;
  return { size: st.size, sha256: sha256File(filePath) };
}

function copyTreeVerify(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const ent of entries) {
      copyTreeVerify(path.join(src, ent.name), path.join(dst, ent.name));
    }
    return;
  }
  if (st.isFile()) {
    fs.copyFileSync(src, dst);
    const a = fileDigest(src);
    const b = fileDigest(dst);
    if (!a || !b || a.size !== b.size || a.sha256 !== b.sha256) {
      const err = new Error(`verify failed after copy: ${src} → ${dst}`);
      err.code = 'REHOME_VERIFY';
      throw err;
    }
  }
}

function removeTree(target) {
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

function readRegistry(home) {
  const p = path.join(home, 'sessions.json');
  if (!fs.existsSync(p)) return { version: 1, sessions: [] };
  const raw = fs.readFileSync(p, 'utf8');
  if (!raw.trim()) return { version: 1, sessions: [] };
  const data = JSON.parse(raw);
  if (!data || !Array.isArray(data.sessions)) {
    throw new Error(`invalid sessions.json at ${p}`);
  }
  return data;
}

function writeRegistryAtomic(home, data) {
  const p = path.join(home, 'sessions.json');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = path.join(home, `.sessions.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, p);
}

/** `--from` values that mean the fleet root (not a space). */
const FLEET_ROOT_FROM = Object.freeze(['root', 'fleet-root', '(fleet root)']);
/** Hidden deprecated alias for the fleet root, kept for scripts. */
const DEPRECATED_FLEET_ROOT_FROM = 'default';

/**
 * Resolve `--from` to a fleet home: `root` (also `fleet-root`, `(fleet root)`)
 * is the fleet root, otherwise a named space. A named space with the same name
 * wins (a space called "default" or "root" is a normal space). The deprecated
 * `default` still means the fleet root when no such space exists. Omitted
 * means the fleet root.
 *
 * @param {string|null|undefined} fromArg
 * @param {{ fleetRoot?: string, defaultHome?: string }} [opts] `defaultHome` is the old name of `fleetRoot`
 */
function resolveFromHome(fromArg, opts = {}) {
  const fleetRoot = () => path.resolve(opts.fleetRoot || opts.defaultHome || defaultFleetDir());
  const raw = fromArg == null ? '' : String(fromArg).trim();
  if (!raw) return fleetRoot();
  const aliasOfRoot = FLEET_ROOT_FROM.includes(raw) || raw === DEPRECATED_FLEET_ROOT_FROM;
  let name = null;
  try {
    name = validateSpaceName(raw);
  } catch (err) {
    if (!aliasOfRoot) throw err;
  }
  const home = name ? path.resolve(spaceHomeDir(name, opts)) : null;
  if (aliasOfRoot && !(home && fs.existsSync(home))) return fleetRoot();
  return home;
}

function resolveToHome(toName, opts = {}) {
  const name = validateSpaceName(toName);
  const home = path.resolve(spaceHomeDir(name, opts));
  return { name, home, exists: fs.existsSync(home) };
}

function cwdExists(cwd) {
  if (!cwd) return false;
  try {
    return fs.existsSync(path.resolve(String(cwd)));
  } catch (_) {
    return false;
  }
}

function isTestJunkCwd(cwd) {
  if (!cwd) return true;
  const base = path.basename(path.resolve(String(cwd)));
  if (TEST_JUNK_BASE.test(base)) return true;
  const tmp = os.tmpdir();
  const resolved = path.resolve(String(cwd));
  if (resolved.startsWith(tmp) && TEST_JUNK_BASE.test(base)) return true;
  return false;
}

function loadLoopState(home, loopName) {
  const p = path.join(home, 'loops', loopName, 'state.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return null;
  }
}

function loopSessionIds(state) {
  const ids = new Set();
  if (!state || typeof state !== 'object') return ids;
  if (state.loopRootSessionId) ids.add(String(state.loopRootSessionId));
  const phases = state.phases && typeof state.phases === 'object' ? state.phases : {};
  for (const ps of Object.values(phases)) {
    if (ps && ps.sessionId) ids.add(String(ps.sessionId));
  }
  return ids;
}

function loopWorkCwd(state) {
  if (!state || !state.definition || typeof state.definition !== 'object') return null;
  const c = state.definition.cwd;
  return c != null && String(c).trim() ? String(c).trim() : null;
}

function collectMessageFiles(home, sessionIds) {
  const msgDir = path.join(home, 'messages');
  if (!fs.existsSync(msgDir) || !sessionIds.size) return [];
  const out = [];
  for (const name of fs.readdirSync(msgDir)) {
    const full = path.join(msgDir, name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch (_) {
      continue;
    }
    if (!st.isFile()) continue;
    if (name.endsWith('.lock')) continue;
    const base = name.replace(/\.jsonl$/, '');
    if (sessionIds.has(base)) {
      out.push(path.relative(home, full));
      continue;
    }
    if (base.startsWith('dm__')) {
      const rest = base.slice('dm__'.length);
      const parts = rest.split('__');
      if (parts.some((id) => sessionIds.has(id))) {
        out.push(path.relative(home, full));
      }
    }
  }
  return out.sort();
}

/**
 * Decide whether a session warrants a herdr-live warning.
 * Uses live `hc ls` classification (when the query succeeded) plus a real
 * runPid check. Persisted `session.herdr.runtime` is never treated as proof
 * the tab is still live (stale after finished tabs / before sync).
 *
 * @param {object} session
 * @param {{ ok?: boolean, terminals?: object[] }|null} fetchResult from
 *   fetchHerdrTerminals (or injectable stub)
 */
function sessionHerdrLive(session, fetchResult) {
  if (session && session.runPid != null && isPidAlive(session.runPid)) return true;
  if (!fetchResult || !fetchResult.ok) return false;
  const c = herdr.classifySession(session, fetchResult.terminals || []);
  const rt = c && c.runtime != null ? String(c.runtime) : '';
  // running / shell = one live tab; unknown = several live same af_id (still live)
  return rt === 'running' || rt === 'shell' || rt === 'unknown';
}

function fetchHerdrForRehome(opts = {}) {
  const fetchFn =
    typeof opts.fetchHerdrTerminals === 'function'
      ? opts.fetchHerdrTerminals
      : (o) => herdr.fetchHerdrTerminals(o);
  try {
    const result = fetchFn({
      runHc: opts.runHc,
      env: opts.env,
      timeoutMs: opts.herdrTimeoutMs != null ? opts.herdrTimeoutMs : 3000,
    });
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'invalid fetch result', terminals: [] };
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      error: err && err.message ? err.message : String(err),
      terminals: [],
    };
  }
}

function planRehome(opts) {
  const fromHome = resolveFromHome(opts.from, opts);
  const to = resolveToHome(opts.to, opts);
  const archivedOnly = Boolean(opts.archived);
  let group = String(opts.group || '').trim();
  if (archivedOnly) {
    group = 'archived';
  } else if (!['project', 'cwd', 'loop'].includes(group)) {
    const err = new Error('group must be project, cwd, or loop (or pass --archived)');
    err.code = 'REHOME_BAD_GROUP';
    throw err;
  }

  const registry = readRegistry(fromHome);
  const allSessions = registry.sessions || [];

  let selectedSessions = [];
  const loopNames = new Set();
  const skipped = { junk: [], missingCwd: [] };

  if (archivedOnly) {
    for (const s of allSessions) {
      if (!s || !s.archived) continue;
      const cwd = s.cwd != null ? String(s.cwd) : '';
      if (!cwdExists(cwd)) {
        skipped.missingCwd.push({ id: s.id, title: s.title, cwd });
        continue;
      }
      if (isTestJunkCwd(cwd)) {
        skipped.junk.push({ id: s.id, title: s.title, cwd, reason: 'test-junk-cwd' });
        continue;
      }
      selectedSessions.push(s);
    }
  } else if (group === 'project') {
    const project = opts.project != null ? String(opts.project).trim() : '';
    if (!project) {
      const err = new Error('group project requires --project NAME');
      err.code = 'REHOME_MISSING_FILTER';
      throw err;
    }
    for (const s of allSessions) {
      const proj = s.project != null ? String(s.project).trim() : '';
      if (proj !== project) continue;
      const cwd = s.cwd != null ? String(s.cwd) : '';
      if (!cwdExists(cwd)) {
        skipped.missingCwd.push({ id: s.id, title: s.title, cwd });
        continue;
      }
      if (isTestJunkCwd(cwd)) {
        skipped.junk.push({ id: s.id, title: s.title, cwd, reason: 'test-junk-cwd' });
        continue;
      }
      selectedSessions.push(s);
    }
  } else if (group === 'cwd') {
    const want = opts.cwd != null ? path.resolve(String(opts.cwd)) : '';
    if (!want) {
      const err = new Error('group cwd requires --cwd PATH');
      err.code = 'REHOME_MISSING_FILTER';
      throw err;
    }
    for (const s of allSessions) {
      const cwd = s.cwd != null ? path.resolve(String(s.cwd)) : '';
      if (cwd !== want) continue;
      if (!cwdExists(cwd)) {
        skipped.missingCwd.push({ id: s.id, title: s.title, cwd: s.cwd });
        continue;
      }
      if (isTestJunkCwd(cwd)) {
        skipped.junk.push({ id: s.id, title: s.title, cwd: s.cwd, reason: 'test-junk-cwd' });
        continue;
      }
      selectedSessions.push(s);
    }
  } else if (group === 'loop') {
    const loopName = opts.loop != null ? String(opts.loop).trim() : '';
    if (!loopName) {
      const err = new Error('group loop requires --loop NAME');
      err.code = 'REHOME_MISSING_FILTER';
      throw err;
    }
    const state = loadLoopState(fromHome, loopName);
    if (!state) {
      const err = new Error(`no loop state for "${loopName}" under ${fromHome}`);
      err.code = 'REHOME_NO_LOOP';
      throw err;
    }
    const lcwd = loopWorkCwd(state);
    if (!lcwd || !cwdExists(lcwd)) {
      skipped.missingCwd.push({ loop: loopName, cwd: lcwd || null, reason: 'loop-cwd-missing' });
    } else if (isTestJunkCwd(lcwd)) {
      skipped.junk.push({ loop: loopName, cwd: lcwd, reason: 'test-junk-loop-cwd' });
    } else {
      loopNames.add(loopName);
      const ids = loopSessionIds(state);
      const byId = new Map(allSessions.map((s) => [String(s.id), s]));
      for (const id of ids) {
        const s = byId.get(id);
        if (s) selectedSessions.push(s);
      }
    }
  }

  const sessionIds = new Set(selectedSessions.map((s) => String(s.id)));
  const destRegistry = fs.existsSync(path.join(to.home, 'sessions.json'))
    ? readRegistry(to.home)
    : { version: 1, sessions: [] };
  const destIds = new Set((destRegistry.sessions || []).map((s) => String(s.id)));
  const clobber = [];
  for (const id of sessionIds) {
    if (destIds.has(id)) clobber.push(id);
  }

  // Live Herdr query for warnings only — never persist (that is `aflt sync`).
  // hc failure must not false-positive from stale registry runtime; plan still succeeds.
  const herdrFetch = fetchHerdrForRehome(opts);

  const warnings = [];
  for (const s of selectedSessions) {
    if (sessionHerdrLive(s, herdrFetch)) {
      warnings.push({
        type: 'herdr-live',
        id: s.id,
        title: s.title,
        message: `session ${s.id} (${s.title || '-'}) may have a live Herdr tab or headless run`,
      });
    }
  }

  for (const name of loopNames) {
    const lock = parseRunnerLock(path.join(fromHome, 'loops', name, 'runner.lock'));
    if (lock && lock.alive) {
      warnings.push({
        type: 'loop-runner',
        loop: name,
        pid: lock.pid,
        message: `loop "${name}" has a live runner.lock (pid ${lock.pid})`,
      });
    }
    const state = loadLoopState(fromHome, name);
    const defPath = state && state.definitionPath ? String(state.definitionPath) : null;
    if (defPath && defPath.startsWith(fromHome)) {
      warnings.push({
        type: 'definition-in-fleet',
        loop: name,
        definitionPath: defPath,
        message: `loop "${name}" definitionPath is under the source fleet home; project definitions outside the fleet are left unchanged`,
      });
    }
  }

  if (clobber.length) {
    warnings.push({
      type: 'clobber',
      sessionIds: clobber,
      message: `destination already has ${clobber.length} matching session id(s); rehome refuses to overwrite`,
    });
  }

  const runDirs = [...sessionIds].map((id) => `runs/${id}`);
  const messageFiles = collectMessageFiles(fromHome, sessionIds);
  const loopDirs = [...loopNames].map((n) => `loops/${n}`);

  const paths = [...runDirs, ...messageFiles, ...loopDirs].sort();

  return {
    dryRun: Boolean(opts.dryRun),
    fromHome,
    toHome: to.home,
    toName: to.name,
    createSpace: !to.exists,
    group,
    filter: {
      archived: archivedOnly,
      project: opts.project || null,
      cwd: opts.cwd || null,
      loop: opts.loop || null,
    },
    sessions: selectedSessions.map((s) => ({
      id: s.id,
      title: s.title,
      project: s.project || null,
      cwd: s.cwd || null,
    })),
    sessionIds: [...sessionIds],
    loops: [...loopNames],
    paths,
    skipped,
    warnings,
    refused: clobber.length > 0,
  };
}

function ensureDestSpace(plan, opts) {
  if (!plan.createSpace) return null;
  return spaceLib.createSpace(plan.toName, {
    ...opts,
    defaultHome: opts.defaultHome,
    spacesRoot: opts.spacesRoot,
  });
}

function manifestPathFor(plan, stamp) {
  return path.join(plan.fromHome, REHOME_DIR, `${stamp}.manifest.json`);
}

function backupRootFor(plan, stamp) {
  return path.join(plan.fromHome, REHOME_DIR, `${stamp}.backup`);
}

function executeRehome(opts) {
  const plan = planRehome(opts);
  if (plan.refused) {
    const err = new Error(plan.warnings.find((w) => w.type === 'clobber')?.message || 'rehome refused');
    err.code = 'REHOME_CLOBBER';
    err.plan = plan;
    throw err;
  }
  if (!plan.sessionIds.length && !plan.loops.length) {
    const err = new Error('nothing to rehome (no matching sessions or loops after skips)');
    err.code = 'REHOME_EMPTY';
    err.plan = plan;
    throw err;
  }

  if (plan.dryRun) {
    return { ok: true, dryRun: true, plan };
  }

  if (plan.createSpace) ensureDestSpace(plan, opts);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRoot = backupRootFor(plan, stamp);
  const manifestPath = manifestPathFor(plan, stamp);
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true, mode: 0o700 });

  const copied = [];
  const deleted = [];

  const copyPair = (rel) => {
    const src = path.join(plan.fromHome, rel);
    if (!fs.existsSync(src)) return;
    const dst = path.join(plan.toHome, rel);
    const bak = path.join(backupRoot, rel);
    copyTreeVerify(src, bak);
    copyTreeVerify(bak, dst);
    copied.push({ rel, backup: path.relative(plan.fromHome, bak) });
  };

  for (const rel of plan.paths) copyPair(rel);

  const srcReg = readRegistry(plan.fromHome);
  const dstReg = readRegistry(plan.toHome);
  const moveSet = new Set(plan.sessionIds);
  const moving = [];
  const kept = [];
  for (const s of srcReg.sessions || []) {
    if (moveSet.has(String(s.id))) moving.push(s);
    else kept.push(s);
  }

  const sessionBackup = path.join(backupRoot, 'sessions.moved.json');
  fs.writeFileSync(sessionBackup, JSON.stringify(moving, null, 2) + '\n', 'utf8', { mode: 0o600 });
  copied.push({ rel: 'sessions.json (rows)', backup: path.relative(plan.fromHome, sessionBackup) });

  for (const row of moving) {
    const cwdBefore = row.cwd;
    dstReg.sessions = dstReg.sessions || [];
    dstReg.sessions.push(row);
    if (row.cwd !== cwdBefore) {
      const err = new Error('internal error: session cwd changed during rehome');
      err.code = 'REHOME_CWD';
      throw err;
    }
  }
  srcReg.sessions = kept;

  writeRegistryAtomic(plan.toHome, dstReg);
  writeRegistryAtomic(plan.fromHome, srcReg);

  for (const rel of plan.paths) {
    const src = path.join(plan.fromHome, rel);
    if (fs.existsSync(src)) {
      removeTree(src);
      deleted.push(rel);
    }
  }

  const manifest = {
    version: MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    fromHome: plan.fromHome,
    toHome: plan.toHome,
    toName: plan.toName,
    group: plan.group,
    filter: plan.filter,
    sessionIds: plan.sessionIds,
    loops: plan.loops,
    paths: plan.paths,
    copied,
    deleted,
    backupRoot: path.relative(plan.fromHome, backupRoot),
    backupRootAbs: backupRoot,
    manifestPath,
    skipped: plan.skipped,
    warnings: plan.warnings,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });

  return { ok: true, dryRun: false, plan, manifestPath, manifest };
}

function loadManifest(manifestPath) {
  const abs = path.resolve(String(manifestPath));
  if (!fs.existsSync(abs)) {
    const err = new Error(`manifest not found: ${abs}`);
    err.code = 'REHOME_NO_MANIFEST';
    throw err;
  }
  const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  if (!data || data.version !== MANIFEST_VERSION) {
    const err = new Error(`unsupported manifest version at ${abs}`);
    err.code = 'REHOME_MANIFEST_VERSION';
    throw err;
  }
  if (!data.fromHome || !data.toHome || !data.backupRootAbs) {
    const err = new Error(`manifest missing required fields: ${abs}`);
    err.code = 'REHOME_MANIFEST';
    throw err;
  }
  return { ...data, manifestPath: abs };
}

function undoRehome(manifestPath, opts = {}) {
  const manifest = loadManifest(manifestPath);
  if (opts.dryRun) {
    return { ok: true, dryRun: true, manifest };
  }

  const fromHome = manifest.fromHome;
  const toHome = manifest.toHome;
  const backupRoot = manifest.backupRootAbs;
  if (!fs.existsSync(backupRoot)) {
    const err = new Error(`backup missing for undo: ${backupRoot}`);
    err.code = 'REHOME_NO_BACKUP';
    throw err;
  }

  const sessionBackup = path.join(backupRoot, 'sessions.moved.json');
  if (!fs.existsSync(sessionBackup)) {
    const err = new Error(`session backup missing: ${sessionBackup}`);
    err.code = 'REHOME_NO_BACKUP';
    throw err;
  }
  const moving = JSON.parse(fs.readFileSync(sessionBackup, 'utf8'));
  if (!Array.isArray(moving)) {
    const err = new Error('invalid sessions.moved.json in backup');
    err.code = 'REHOME_NO_BACKUP';
    throw err;
  }

  for (const rel of manifest.paths || []) {
    const bak = path.join(backupRoot, rel);
    const srcRestore = path.join(fromHome, rel);
    if (!fs.existsSync(bak)) continue;
    copyTreeVerify(bak, srcRestore);
    const toPath = path.join(toHome, rel);
    if (fs.existsSync(toPath)) removeTree(toPath);
  }

  const moveIds = new Set((manifest.sessionIds || []).map(String));
  const srcReg = readRegistry(fromHome);
  const dstReg = readRegistry(toHome);
  const dstKept = (dstReg.sessions || []).filter((s) => !moveIds.has(String(s.id)));
  const srcIds = new Set((srcReg.sessions || []).map((s) => String(s.id)));
  for (const row of moving) {
    if (!srcIds.has(String(row.id))) srcReg.sessions.push(row);
  }
  dstReg.sessions = dstKept;
  writeRegistryAtomic(fromHome, srcReg);
  writeRegistryAtomic(toHome, dstReg);

  return { ok: true, manifest, restoredSessions: moving.length };
}

module.exports = {
  planRehome,
  executeRehome,
  undoRehome,
  loadManifest,
  resolveFromHome,
  FLEET_ROOT_FROM,
  resolveToHome,
  isTestJunkCwd,
  cwdExists,
  MANIFEST_VERSION,
  REHOME_DIR,
  _test: {
    copyTreeVerify,
    collectMessageFiles,
    loopSessionIds,
    sessionHerdrLive,
    isPidAlive,
    fetchHerdrForRehome,
  },
};
