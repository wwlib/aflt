'use strict';

/**
 * Named spaces — isolated aflt homes under `$HOME/.agentfleet/spaces/<name>`.
 *
 * Resolution (--space flag / project space / AGENTFLEET_HOME) lives in lib/util.js.
 * This module owns `aflt space` create/list/current/remove and helpers for
 * legacy per-space dashboard ports, service labels, and isolated memory/notify.
 */

const fs = require('fs');
const path = require('path');
const {
  homeDir,
  envNonEmpty,
  defaultFleetDir,
  spacesRootDir,
  spaceHomeDir,
  validateSpaceName,
  currentSpaceName,
  serviceLabelForSpace,
  plistBasenameForSpace,
  DEFAULT_DASHBOARD_PORT,
} = require('./util');

const DEFAULT_SERVICE_LABEL = serviceLabelForSpace(null);

/**
 * Dashboard ports that must never be allocated to a new space.
 * 8787 = default serve port; 8792 = reserved (hello-aflt / blocked elsewhere).
 * Keep in sync with lib/loop-verify.js BLOCKED_PORTS.
 */
const RESERVED_DASHBOARD_PORTS = new Set([DEFAULT_DASHBOARD_PORT, 8792]);

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.config.${process.pid}.${Date.now()}.tmp`);
  const payload = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

/**
 * Extract a recorded dashboard port from a space (or fleet root) config object.
 * @returns {number|null}
 */
function portFromConfig(data) {
  if (!data || typeof data !== 'object') return null;
  const dash = data.dashboard;
  if (dash && typeof dash === 'object' && !Array.isArray(dash) && dash.port != null) {
    const n = Number(dash.port);
    if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  }
  if (data.port != null) {
    const n = Number(data.port);
    if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  }
  return null;
}

const DASHBOARD_SERVE_FILE = 'dashboard-serve.json';

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * Live dashboard-serve.json info for a fleet home, or null when none is
 * recorded or its process is gone.
 * @returns {{ port: number, pid: number|null, host: string|null, multiSpace: boolean, space: string|null }|null}
 */
function servedInfoFromHome(home, opts = {}) {
  const data = readJsonSafe(path.join(home, DASHBOARD_SERVE_FILE));
  if (!data || typeof data !== 'object') return null;
  const n = Number(data.port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  const alive = opts.pidAlive || pidAlive;
  if (data.pid != null && !alive(data.pid)) return null;
  const pid = data.pid != null && Number.isFinite(Number(data.pid)) ? Number(data.pid) : null;
  const host = data.host != null ? String(data.host) : null;
  const multiSpace = Boolean(data.multiSpace);
  const space =
    data.space != null && String(data.space).trim() ? String(data.space).trim() : null;
  return { port: n, pid, host, multiSpace, space };
}

/**
 * Port of a dashboard currently served for a fleet home (written by
 * `dashboard --serve`), or null when none is recorded or its process is gone.
 * Covers spaces with no config.json, whose port is not recorded anywhere else.
 */
function servedPortFromHome(home, opts = {}) {
  const info = servedInfoFromHome(home, opts);
  return info ? info.port : null;
}

/**
 * Record the port a dashboard is serving on for this fleet home (best effort).
 * New unbound / multi-space dashboards set multiSpace:true so peers know they
 * hold per-space scheduler.lease files instead of binding one space.
 */
function recordServedPort(home, info = {}) {
  try {
    const port = Number(info.port);
    if (!home || !Number.isInteger(port) || port < 1) return false;
    fs.mkdirSync(home, { recursive: true });
    const data = {
      port,
      host: info.host || null,
      pid: info.pid || process.pid,
      startedAt: new Date().toISOString(),
    };
    if (info.multiSpace != null) data.multiSpace = Boolean(info.multiSpace);
    if (info.space != null && String(info.space).trim()) {
      data.space = String(info.space).trim();
    }
    fs.writeFileSync(path.join(home, DASHBOARD_SERVE_FILE), JSON.stringify(data, null, 2) + '\n');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Remove dashboard-serve.json when it still names our pid. Does not restore a
 * previous record — only clears the live marker for this process.
 */
function clearServedPortIfOurs(home, opts = {}) {
  if (!home) return false;
  const file = path.join(path.resolve(String(home)), DASHBOARD_SERVE_FILE);
  const wantPid = opts.pid != null ? Number(opts.pid) : process.pid;
  try {
    if (!fs.existsSync(file)) return false;
    const data = readJsonSafe(file);
    if (!data || typeof data !== 'object') return false;
    const recorded = data.pid != null ? Number(data.pid) : null;
    if (recorded == null || recorded !== wantPid) return false;
    fs.unlinkSync(file);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Clear fleet-root and every named-space dashboard-serve.json that still names
 * this process (best effort). Used when an unbound / multi-space serve exits.
 */
function clearOurServedPortRecords(opts = {}) {
  const pid = opts.pid != null ? Number(opts.pid) : process.pid;
  const fleetRoot = opts.fleetRoot || defaultFleetDir();
  const cleared = [];
  if (clearServedPortIfOurs(fleetRoot, { pid })) cleared.push(path.resolve(String(fleetRoot)));
  let dirs = [];
  try {
    dirs = listNamedSpaceDirs(opts);
  } catch (_) {
    dirs = [];
  }
  for (const row of dirs) {
    if (!row || !row.path) continue;
    if (clearServedPortIfOurs(row.path, { pid })) cleared.push(path.resolve(row.path));
  }
  return cleared;
}

/**
 * If `home` is `$…/.agentfleet/spaces/<name>`, return `<name>`; else null.
 */
function namedSpaceFromHome(home) {
  if (!home) return null;
  const parts = path.resolve(String(home)).split(path.sep);
  const ix = parts.lastIndexOf('spaces');
  if (ix < 1 || !parts[ix + 1]) return null;
  if (parts[ix - 1] !== '.agentfleet') return null;
  const name = parts[ix + 1];
  if (!name || name === '.' || name === '..') return null;
  try {
    return validateSpaceName(name);
  } catch (_) {
    return null;
  }
}

const PROBE_SCRIPT = [
  "const net=require('net');",
  'const ports=JSON.parse(process.argv[1]);',
  'function busy(p){return new Promise((r)=>{let done=false;const fin=(v)=>{if(!done){done=true;r(v);}};',
  "const s=net.connect({port:p,host:'127.0.0.1'});s.setTimeout(250);",
  "s.once('connect',()=>{s.destroy();fin(true);});",
  "const tryListen=()=>{const srv=net.createServer();srv.once('error',()=>fin(true));srv.listen(p,'127.0.0.1',()=>srv.close(()=>fin(false)));};",
  "s.once('timeout',()=>{s.destroy();tryListen();});s.once('error',()=>tryListen());});}",
  '(async()=>{const out=[];for(const p of ports){if(await busy(p))out.push(p);}process.stdout.write(JSON.stringify(out));})();',
].join('');

/**
 * Synchronously probe which ports are in use on this machine (something accepts
 * connections, or the port cannot be bound on 127.0.0.1). Runs a short node
 * child so space creation stays synchronous. Returns a Set of busy ports.
 */
function probeBusyPorts(ports, opts = {}) {
  const list = (ports || []).filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);
  if (!list.length) return new Set();
  try {
    const { spawnSync } = require('child_process');
    const res = spawnSync(process.execPath, ['-e', PROBE_SCRIPT, JSON.stringify(list)], {
      encoding: 'utf8',
      timeout: opts.timeoutMs || 10000,
    });
    const arr = JSON.parse(String(res.stdout || '[]'));
    return new Set(Array.isArray(arr) ? arr.map(Number) : []);
  } catch (_) {
    return new Set();
  }
}

/**
 * Ports already claimed: reserved 8787 + 8792, plus any recorded in the fleet root or
 * named-space configs, plus ports of dashboards currently served for any space
 * (including spaces without a config.json).
 */
function collectRecordedPorts(opts = {}) {
  const used = new Set(RESERVED_DASHBOARD_PORTS);
  const root = opts.spacesRoot || spacesRootDir();
  const defaultHome = opts.defaultHome || defaultFleetDir();

  const defaultCfg = readJsonSafe(path.join(defaultHome, 'config.json'));
  const defaultPort = portFromConfig(defaultCfg);
  if (defaultPort != null) used.add(defaultPort);
  const defaultServed = servedPortFromHome(defaultHome, opts);
  if (defaultServed != null) used.add(defaultServed);

  if (fs.existsSync(root)) {
    let names;
    try {
      names = fs.readdirSync(root);
    } catch (_) {
      names = [];
    }
    for (const name of names) {
      const full = path.join(root, name);
      if (!isNamedSpaceDirEntry(full)) continue;
      const cfg = readJsonSafe(path.join(full, 'config.json'));
      const p = portFromConfig(cfg);
      if (p != null) used.add(p);
      const served = servedPortFromHome(full, opts);
      if (served != null) used.add(served);
    }
  }
  return used;
}

/**
 * Next free port starting at 8787 (default reserved), then 8788, 8789, …
 * Always skips reserved ports (8787, 8792) even when callers pass `opts.used`.
 * Also skips ports recorded for any space and ports something is listening on
 * now (pass `probe: false` to skip the live check, or `isPortBusy(port)` to
 * inject one; AFLT_NO_PORT_PROBE=1 disables it).
 */
function allocateDashboardPort(opts = {}) {
  const used = new Set(opts.used || collectRecordedPorts(opts));
  for (const p of RESERVED_DASHBOARD_PORTS) used.add(p);
  const probeOn = opts.probe !== false && process.env.AFLT_NO_PORT_PROBE !== '1';
  const probeBusy = opts.isPortBusy
    ? (ports) => new Set(ports.filter((p) => opts.isPortBusy(p)))
    : probeBusyPorts;
  let port = DEFAULT_DASHBOARD_PORT;
  while (port <= 65535) {
    const batch = [];
    while (port <= 65535 && batch.length < 16) {
      if (!used.has(port)) batch.push(port);
      port += 1;
    }
    if (!batch.length) break;
    const busy = probeOn ? probeBusy(batch) : new Set();
    const free = batch.find((p) => !busy.has(p));
    if (free != null) return free;
  }
  const err = new Error('no free dashboard port available (scanned recorded and listening ports)');
  err.code = 'SPACE_PORT_EXHAUSTED';
  throw err;
}

/**
 * Resolve dashboard port for the current fleet home: flag > config > default 8787.
 */
function resolveDashboardPort(opts = {}) {
  if (opts.port != null && opts.port !== true && opts.port !== '') {
    const n = Number(opts.port);
    if (!Number.isInteger(n) || n < 0 || n > 65535) {
      const err = new Error('--port must be an integer 0–65535');
      err.code = 'SPACE_BAD_PORT';
      throw err;
    }
    return n;
  }
  const data = opts.config != null ? opts.config : readJsonSafe(path.join(opts.home || require('./util').fleetDir(), 'config.json'));
  const fromCfg = portFromConfig(data);
  if (fromCfg != null) return fromCfg;
  return DEFAULT_DASHBOARD_PORT;
}

/**
 * Whether a space's own config has notify enabled (has a url, and not explicitly disabled).
 */
function spaceNotifyEnabled(configData) {
  const data = configData && typeof configData === 'object' ? configData : {};
  const raw = data.notify && typeof data.notify === 'object' && !Array.isArray(data.notify) ? data.notify : {};
  if (raw.enabled === false) return false;
  const url = typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : null;
  return Boolean(url);
}

/**
 * True when `full` is a named-space directory entry: a real directory, or a
 * symlink whose target is a directory. Broken links and non-dirs are false.
 * Uses lstat first so callers can still distinguish links (e.g. remove).
 */
function isNamedSpaceDirEntry(full) {
  let st;
  try {
    st = fs.lstatSync(full);
  } catch (_) {
    return false;
  }
  if (st.isDirectory()) return true;
  if (!st.isSymbolicLink()) return false;
  try {
    return fs.statSync(full).isDirectory();
  } catch (_) {
    return false;
  }
}

function listNamedSpaceDirs(opts = {}) {
  const root = opts.spacesRoot || spacesRootDir();
  if (!fs.existsSync(root)) return [];
  let names;
  try {
    names = fs.readdirSync(root);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      validateSpaceName(name);
    } catch (_) {
      continue;
    }
    const full = path.join(root, name);
    if (!isNamedSpaceDirEntry(full)) continue;
    // Keep the spaces/<name> path (symlink or dir); do not resolve away.
    out.push({ name, path: full });
  }
  // Alphabetical by name — dashboard auto-pick, Herdr panel, and Space switcher
  // all treat "first" as this order.
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Alphabetically first named space under spaces/, or null when none exist. */
function firstNamedSpaceName(opts = {}) {
  const dirs = listNamedSpaceDirs(opts);
  return dirs.length ? dirs[0].name : null;
}

function hasAnyFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(cur);
    } catch (_) {
      continue;
    }
    for (const name of entries) {
      if (name === '.' || name === '..') continue;
      const full = path.join(cur, name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch (_) {
        continue;
      }
      if (st.isDirectory()) stack.push(full);
      else return true;
    }
  }
  return false;
}

/** Root files `seedMemoryRepo` may write during `space create` (plus `.git/`). */
const CREATE_MEMORY_ROOT_FILES = new Set([
  'README.md',
  'DOC-AGENT.md',
  'DOCUMENTATION-PROCESS.md',
  '.gitignore',
  '.aflt-memory.json',
]);

const REMOVE_DATA_DIRS = ['runs', 'loops', 'results', 'plans', 'messages', 'tasks'];

/**
 * True when `memoryRepo` exists and holds only the template repo from `space create`
 * (seed templates and optional git metadata — no project folders or notes).
 */
function isCreateOnlyMemoryRepo(memoryRepo) {
  if (!memoryRepo || !fs.existsSync(memoryRepo)) return true;
  let entries;
  try {
    entries = fs.readdirSync(memoryRepo);
  } catch (_) {
    return false;
  }
  for (const name of entries) {
    if (name === '.git') {
      try {
        if (!fs.lstatSync(path.join(memoryRepo, name)).isDirectory()) return false;
      } catch (_) {
        return false;
      }
      continue;
    }
    if (CREATE_MEMORY_ROOT_FILES.has(name)) {
      try {
        if (!fs.lstatSync(path.join(memoryRepo, name)).isFile()) return false;
      } catch (_) {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
}

function launchAgentPlistForSpace(spaceName, env = process.env) {
  const userHome =
    envNonEmpty(env, 'HOME') || envNonEmpty(env, 'USERPROFILE') || homeDir();
  return path.join(userHome, 'Library', 'LaunchAgents', plistBasenameForSpace(spaceName));
}

/**
 * Reasons `space remove` without --force should refuse. Empty array = safe to remove.
 * @returns {string[]}
 */
function spaceRemoveBlockers(home, spaceName, opts = {}) {
  const env = opts.env || process.env;
  const blockers = [];

  let linkStat = null;
  try {
    linkStat = fs.lstatSync(home);
  } catch (_) {
    linkStat = null;
  }
  if (linkStat && linkStat.isSymbolicLink()) {
    blockers.push('symlink (only the spaces/ link would be removed with --force)');
    return blockers;
  }

  const alivePid = opts.pidAlive || pidAlive;

  if (servedInfoFromHome(home, { pidAlive: alivePid })) {
    blockers.push('live dashboard (dashboard-serve.json)');
  }

  const plist = launchAgentPlistForSpace(spaceName, env);
  try {
    if (fs.existsSync(plist)) blockers.push('per-space LaunchAgent plist');
  } catch (_) {
    /* ignore */
  }

  let sessions = [];
  try {
    const registry = require('./registry');
    const data = registry.loadFromHome(home);
    sessions = Array.isArray(data.sessions) ? data.sessions : [];
  } catch (_) {
    blockers.push('sessions registry (unreadable sessions.json)');
    sessions = null;
  }
  if (sessions && sessions.length) {
    blockers.push(
      sessions.length === 1 ? '1 session' : `${sessions.length} sessions`
    );
  }

  for (const dir of [...REMOVE_DATA_DIRS, 'logs']) {
    const full = path.join(home, dir);
    if (hasAnyFiles(full)) blockers.push(`${dir}/`);
  }

  const cfg = readJsonSafe(path.join(home, 'config.json'));
  const memoryRepo =
    (cfg && typeof cfg.memoryRepo === 'string' && cfg.memoryRepo.trim()) ||
    path.join(home, 'memory');
  if (!isCreateOnlyMemoryRepo(memoryRepo)) {
    blockers.push('memory repo with project data or extra files');
  }

  const allowedRoot = new Set([
    'config.json',
    'memory',
    'dashboard-serve.json',
    ...REMOVE_DATA_DIRS,
    'sessions.json',
    'sessions.json.lock',
    'logs',
    'cache',
    'wizard-state',
    'doc-bot-pending.json',
    'loops',
    'definitions',
  ]);
  let rootNames;
  try {
    rootNames = fs.readdirSync(home);
  } catch (_) {
    rootNames = [];
  }
  for (const name of rootNames) {
    if (name === '.' || name === '..') continue;
    if (allowedRoot.has(name)) continue;
    const full = path.join(home, name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch (_) {
      continue;
    }
    if (st.isDirectory()) {
      if (hasAnyFiles(full)) blockers.push(`directory ${name}/`);
    } else {
      blockers.push(`file ${name}`);
    }
  }

  return blockers;
}

function formatSpaceRemoveRefusal(spaceName, blockers) {
  const list =
    blockers.length === 1 ? blockers[0] : blockers.slice(0, 6).join(', ') + (blockers.length > 6 ? ', …' : '');
  return (
    `space "${spaceName}" is not empty (${list}); ` +
    `use aflt space retire ${spaceName} for a checked archive and delete, or pass --force to remove`
  );
}

function listSpaces(opts = {}) {
  const current = opts.current !== undefined ? opts.current : currentSpaceName();
  const named = listNamedSpaceDirs(opts).map((s) => {
    const cfg = readJsonSafe(path.join(s.path, 'config.json'));
    return {
      name: s.name,
      path: s.path,
      current: current === s.name,
      port: portFromConfig(cfg),
      serviceLabel: (cfg && cfg.service && cfg.service.label) || serviceLabelForSpace(s.name),
      memoryRepo: cfg && typeof cfg.memoryRepo === 'string' ? cfg.memoryRepo : null,
      notifyEnabled: spaceNotifyEnabled(cfg),
    };
  });
  // Named spaces only — the fleet root (~/.agentfleet) is not a selectable space.
  return {
    current: current || null,
    spaces: named,
  };
}

/**
 * Best-effort local memory repo seed for a new space.
 * @param {string} memoryRepo
 * @returns {{ initialized: boolean, committed?: boolean, commit?: object|null, reason?: string }}
 *   `committed`: the seeded files became the repo's first commit (needs a git name and email).
 */
function seedSpaceMemory(memoryRepo) {
  try {
    const seeded = require('./memory').seedMemoryRepo(memoryRepo);
    const commit = seeded.initialCommit || null;
    return { initialized: true, committed: Boolean(commit && commit.committed), commit };
  } catch (err) {
    return { initialized: false, reason: (err && err.message) || String(err) };
  }
}

function createSpace(name, opts = {}) {
  const validated = validateSpaceName(name);
  const home = spaceHomeDir(validated, opts);
  if (fs.existsSync(home)) {
    const err = new Error(`space already exists: ${validated} (${home})`);
    err.code = 'SPACE_EXISTS';
    throw err;
  }

  // One dashboard serves every space, so a port is recorded only on request.
  const port = opts.port != null && opts.port !== '' ? Number(opts.port) : null;
  if (port != null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    const err = new Error(`invalid dashboard port: ${opts.port}`);
    err.code = 'SPACE_BAD_PORT';
    throw err;
  }

  const memoryRepo = opts.memoryRepo || path.join(home, 'memory');
  const label = serviceLabelForSpace(validated);
  const configData = {
    space: { name: validated },
    ...(port != null ? { dashboard: { port } } : {}),
    notify: { enabled: false },
    memoryRepo,
    service: {
      label,
      plist: plistBasenameForSpace(validated),
    },
  };

  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(memoryRepo, { recursive: true, mode: 0o700 });
  writeJsonAtomic(path.join(home, 'config.json'), configData);

  // Best-effort: make the space memory folder a local aflt memory repo (git init,
  // no remote; marker + templates; the seeded files are its first commit when git
  // has an identity). Never registers it in config
  // (the space config above already names it) and never fails space creation:
  // no git, a git error, or a foreign non-empty custom folder leaves it as it was.
  const memory = seedSpaceMemory(memoryRepo);

  return {
    ok: true,
    name: validated,
    path: home,
    port,
    memoryRepo,
    memory,
    serviceLabel: label,
    plist: plistBasenameForSpace(validated),
    notifyEnabled: false,
    config: configData,
  };
}

function currentSpaceInfo(opts = {}) {
  const name = opts.current !== undefined ? opts.current : currentSpaceName();
  const homeExplicit = Boolean(
    opts.homeExplicit != null
      ? opts.homeExplicit
      : require('./util').envNonEmpty(process.env, 'AGENTFLEET_HOME')
  );
  return {
    space: name || null,
    home: opts.home || require('./util').fleetDir(),
    homeExplicit,
    label: name || null,
  };
}

function removeSpace(name, opts = {}) {
  const force = Boolean(opts.force);
  let validated;
  try {
    validated = validateSpaceName(name);
  } catch (err) {
    throw err;
  }

  // Never remove the fleet root — only names under spaces/.
  const root = path.resolve(opts.spacesRoot || spacesRootDir());
  const home = path.resolve(spaceHomeDir(validated, opts));
  const rel = path.relative(root, home);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    const err = new Error(
      `refusing to remove: "${validated}" is not a named space under ${root}`
    );
    err.code = 'SPACE_NOT_NAMED';
    throw err;
  }

  if (!fs.existsSync(home)) {
    const err = new Error(`space not found: ${validated}`);
    err.code = 'SPACE_NOT_FOUND';
    throw err;
  }

  let linkStat = null;
  try {
    linkStat = fs.lstatSync(home);
  } catch (_) {
    linkStat = null;
  }
  const isSymlink = Boolean(linkStat && linkStat.isSymbolicLink());

  if (isSymlink && !force) {
    const err = new Error(
      `space "${validated}" is a symlink under spaces/; pass --force to remove the link only (the target directory is not deleted)`
    );
    err.code = 'SPACE_SYMLINK';
    throw err;
  }

  const blockers = spaceRemoveBlockers(home, validated, opts);
  const nonEmpty = blockers.length > 0;
  if (nonEmpty && !force) {
    const err = new Error(formatSpaceRemoveRefusal(validated, blockers));
    err.code = 'SPACE_NOT_EMPTY';
    err.blockers = blockers;
    throw err;
  }

  if (isSymlink) {
    // Never rm -rf through a spaces/<name> symlink into its target tree.
    fs.unlinkSync(home);
  } else {
    fs.rmSync(home, { recursive: true, force: true });
  }
  return {
    ok: true,
    name: validated,
    path: home,
    forced: Boolean(force && (nonEmpty || isSymlink)),
    symlink: isSymlink,
  };
}

module.exports = {
  DEFAULT_SERVICE_LABEL,
  DEFAULT_DASHBOARD_PORT,
  RESERVED_DASHBOARD_PORTS,
  readJsonSafe,
  writeJsonAtomic,
  portFromConfig,
  collectRecordedPorts,
  allocateDashboardPort,
  probeBusyPorts,
  servedPortFromHome,
  servedInfoFromHome,
  recordServedPort,
  clearServedPortIfOurs,
  clearOurServedPortRecords,
  namedSpaceFromHome,
  DASHBOARD_SERVE_FILE,
  resolveDashboardPort,
  spaceNotifyEnabled,
  isNamedSpaceDirEntry,
  listNamedSpaceDirs,
  firstNamedSpaceName,
  listSpaces,
  createSpace,
  currentSpaceInfo,
  removeSpace,
  spaceRemoveBlockers,
  formatSpaceRemoveRefusal,
  isCreateOnlyMemoryRepo,
  hasAnyFiles,
  serviceLabelForSpace,
  plistBasenameForSpace,
  validateSpaceName,
  spacesRootDir,
  spaceHomeDir,
  defaultFleetDir,
  homeDir,
};
