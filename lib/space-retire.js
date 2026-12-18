'use strict';

/**
 * Named-space archive (zip backup) and retire (checked delete).
 *
 * `aflt space archive` — read-only w.r.t. the space and engine data; stages under
 * a private temp dir, zips with system `zip -qry`, verifies, then removes staging.
 * `aflt space retire` — dry-run by default; refuses live LaunchAgent / dashboard /
 * loops / busy sessions / env overrides; with --apply purges sessions then
 * removeSpace(--force). Never stops processes itself.
 *
 * Soft-hide `aflt archive` is unrelated (registry flag only).
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const archiveLib = require('./archive');
const herdr = require('./herdr');
const loop = require('./loop');
const memory = require('./memory');
const orchestrate = require('./orchestrate');
const purge = require('./purge');
const registry = require('./registry');
const service = require('./service');
const spaceLib = require('./space');
const leftoversLib = require('./space-leftovers');
const spaceRehome = require('./space-rehome');
const homeInternal = require('./home-internal');
const {
  homeDir,
  nowIso,
  spaceHomeDir,
  validateSpaceName,
  which,
  envNonEmpty,
} = require('./util');

const FORBIDDEN_SEGMENTS = new Set(['mcp-oauth-config', 'session-token-keys']);
const FORBIDDEN_BASENAMES = new Set(['session-store.db', 'open-sessions-state.json']);
const ENV_OVERRIDE_KEYS = [
  'AGENTFLEET_HOME',
  'AGENTFLEET_REGISTRY',
  'COPILOT_HOME',
  'AGENTFLEET_COPILOT_HOME',
  'AGENTFLEET_CURSOR_HOME',
  'AFLT_MEMORY_REPO',
];

function packageVersion() {
  try {
    return require('../package.json').version || '0.0.0';
  } catch (_) {
    return '0.0.0';
  }
}

function ensureBinary(name, env = process.env) {
  const bin = which(name, env) || which(name);
  if (!bin) {
    const err = new Error(
      `"${name}" binary not found on PATH (required for aflt space archive/retire)`
    );
    err.code = 'SPACE_ARCHIVE_BIN_MISSING';
    throw err;
  }
  return bin;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatStamp(d = new Date()) {
  const yyyy = d.getFullYear();
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mi = pad2(d.getMinutes());
  const ss = pad2(d.getSeconds());
  return { date: `${yyyy}-${mm}-${dd}`, time: `${hh}${mi}${ss}` };
}

function chmodSafe(p, mode) {
  try {
    fs.chmodSync(p, mode);
  } catch (_) {
    /* best-effort on platforms that ignore mode */
  }
}

function writeFileMode(filePath, data, mode = 0o600) {
  fs.writeFileSync(filePath, data, { encoding: 'utf8', mode });
  chmodSafe(filePath, mode);
}

function pathHasForbiddenSegment(p) {
  const parts = String(p).split(/[/\\]+/);
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.has(part)) return part;
  }
  return null;
}

function isForbiddenBasename(name) {
  return FORBIDDEN_BASENAMES.has(String(name));
}

function relativeInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function pathInsideOrEqual(root, target) {
  const a = path.resolve(root);
  const b = path.resolve(target);
  return a === b || relativeInside(a, b);
}

/**
 * Copy a tree without following symlinks. Records skips for forbidden segments
 * and unreadable entries. Symlinks are recreated as symlinks when possible.
 */
function copyTreeNoFollow(src, dst, skipped, opts = {}) {
  let st;
  try {
    st = fs.lstatSync(src);
  } catch (err) {
    skipped.push({
      path: src,
      reason: `lstat failed: ${err && err.message ? err.message : err}`,
    });
    return;
  }

  const base = path.basename(src);
  if (isForbiddenBasename(base)) {
    skipped.push({ path: src, reason: `excluded basename ${base}` });
    return;
  }
  const forbidden = pathHasForbiddenSegment(src);
  if (forbidden) {
    skipped.push({ path: src, reason: `excluded segment ${forbidden}` });
    return;
  }

  if (st.isSymbolicLink()) {
    try {
      const target = fs.readlinkSync(src);
      fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
      fs.symlinkSync(target, dst);
    } catch (err) {
      skipped.push({
        path: src,
        reason: `symlink skip: ${err && err.message ? err.message : err}`,
      });
    }
    return;
  }

  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
    let entries;
    try {
      entries = fs.readdirSync(src);
    } catch (err) {
      skipped.push({
        path: src,
        reason: `readdir failed: ${err && err.message ? err.message : err}`,
      });
      return;
    }
    for (const name of entries) {
      if (name === '.' || name === '..') continue;
      if (FORBIDDEN_SEGMENTS.has(name)) {
        skipped.push({
          path: path.join(src, name),
          reason: `excluded segment ${name}`,
        });
        continue;
      }
      if (isForbiddenBasename(name)) {
        skipped.push({
          path: path.join(src, name),
          reason: `excluded basename ${name}`,
        });
        continue;
      }
      copyTreeNoFollow(path.join(src, name), path.join(dst, name), skipped, opts);
    }
    return;
  }

  if (st.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    fs.copyFileSync(src, dst);
    try {
      fs.chmodSync(dst, st.mode & 0o777);
    } catch (_) {
      /* ignore */
    }
    return;
  }

  skipped.push({ path: src, reason: `unsupported file type` });
}

function redactConfigNotifyKey(spaceCopyRoot, redacted) {
  const cfgPath = path.join(spaceCopyRoot, 'config.json');
  if (!fs.existsSync(cfgPath)) return;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (_) {
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const notify = data.notify;
  if (notify && typeof notify === 'object' && !Array.isArray(notify) && notify.key != null) {
    const before = notify.key;
    if (before !== '[REDACTED]') {
      notify.key = '[REDACTED]';
      writeFileMode(cfgPath, JSON.stringify(data, null, 2) + '\n', 0o600);
      redacted.push({
        path: 'space/config.json',
        field: 'notify.key',
        reason: 'secret redacted',
      });
    }
  }
}

function engineArchiveRel(session, enginePaths) {
  const engine = enginePaths.engine || (session && session.engine) || 'cursor';
  const chatId = session && session.chatId != null ? String(session.chatId) : '';
  const copied = [];
  if (engine === 'copilot') {
    if (enginePaths.chat && enginePaths.chat.status === 'found' && enginePaths.chat.path) {
      copied.push({
        kind: 'chat',
        src: enginePaths.chat.path,
        dest: path.join('engine', 'copilot', 'session-state', chatId),
      });
    }
    for (const lock of enginePaths.locks || []) {
      if (!lock) continue;
      copied.push({
        kind: 'lock',
        src: lock,
        dest: path.join(
          'engine',
          'copilot',
          'session-state',
          '.session-operation-locks',
          path.basename(lock)
        ),
      });
    }
  } else if (engine === 'cursor' || !engine || engine === 'unknown') {
    if (enginePaths.chat && enginePaths.chat.status === 'found' && enginePaths.chat.path) {
      const chatPath = enginePaths.chat.path;
      const hash = path.basename(path.dirname(chatPath));
      copied.push({
        kind: 'chat',
        src: chatPath,
        dest: path.join('engine', 'cursor', 'chats', hash, chatId),
      });
    }
    if (
      enginePaths.transcript &&
      enginePaths.transcript.status === 'found' &&
      enginePaths.transcript.path
    ) {
      copied.push({
        kind: 'transcript',
        src: enginePaths.transcript.path,
        dest: path.join('engine', 'cursor', 'agent-transcripts', chatId),
      });
    }
  }
  return copied;
}

function inspectGitRepo(repoPath) {
  const out = {
    isRepo: false,
    dirtyCount: null,
    branch: null,
    upstream: null,
    ahead: null,
    hasCommits: false,
  };
  if (!repoPath || !fs.existsSync(repoPath)) return out;
  if (!memory.isGitRepo(repoPath)) return out;
  out.isRepo = true;

  const dirty = spawnSync('git', ['-C', repoPath, 'status', '--porcelain'], {
    encoding: 'utf8',
    timeout: 10000,
  });
  if (dirty.status === 0) {
    out.dirtyCount = String(dirty.stdout || '')
      .split(/\r?\n/)
      .filter((l) => l.length > 0).length;
  }

  const branch = spawnSync('git', ['-C', repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
    encoding: 'utf8',
    timeout: 10000,
  });
  if (branch.status === 0) out.branch = String(branch.stdout || '').trim() || null;

  const upstream = spawnSync(
    'git',
    ['-C', repoPath, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
    { encoding: 'utf8', timeout: 10000 }
  );
  if (upstream.status === 0) {
    out.upstream = String(upstream.stdout || '').trim() || null;
  }

  if (out.upstream) {
    const ahead = spawnSync('git', ['-C', repoPath, 'rev-list', '--count', '@{u}..HEAD'], {
      encoding: 'utf8',
      timeout: 10000,
    });
    if (ahead.status === 0) {
      const n = parseInt(String(ahead.stdout || '').trim(), 10);
      out.ahead = Number.isFinite(n) ? n : null;
    }
  }

  const count = spawnSync('git', ['-C', repoPath, 'rev-list', '--count', 'HEAD'], {
    encoding: 'utf8',
    timeout: 10000,
  });
  if (count.status === 0) {
    const n = parseInt(String(count.stdout || '').trim(), 10);
    out.hasCommits = Number.isFinite(n) && n > 0;
  }

  return out;
}

function resolveSpaceMemoryRepo(spacePath) {
  const cfg = spaceLib.readJsonSafe(path.join(spacePath, 'config.json'));
  if (cfg && typeof cfg.memoryRepo === 'string' && cfg.memoryRepo.trim()) {
    return path.resolve(String(cfg.memoryRepo).trim());
  }
  const fallback = path.join(spacePath, 'memory');
  return fs.existsSync(fallback) ? fallback : null;
}

function listLoopSummaries(spacePath) {
  const report = loop.statusReportForHome(spacePath);
  if (!report || !report.ok || !Array.isArray(report.loops)) {
    // Fall back to directory names if status fails.
    const root = path.join(spacePath, 'loops');
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => ({ name: d.name, status: 'unknown', active: false, runnerPid: null }));
  }
  return report.loops.map((l) => ({
    name: l.name,
    status: l.status || null,
    active: Boolean(l.active),
    runnerPid: l.runnerPid != null ? l.runnerPid : null,
  }));
}

function defaultReadCmdline(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return '';
  try {
    if (process.platform === 'linux' && fs.existsSync(`/proc/${n}/cmdline`)) {
      const raw = fs.readFileSync(`/proc/${n}/cmdline`);
      return String(raw).replace(/\0/g, ' ').trim();
    }
  } catch (_) {
    /* fall through */
  }
  try {
    const r = spawnSync('ps', ['-o', 'command=', '-p', String(n)], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (r.status === 0) return String(r.stdout || '').trim();
  } catch (_) {
    /* ignore */
  }
  return '';
}

function defaultIsPortListening(host, port, opts = {}) {
  const h = host && host !== '0.0.0.0' && host !== '::' ? String(host) : '127.0.0.1';
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1) return false;
  const timeoutMs = opts.timeoutMs != null ? opts.timeoutMs : 400;
  try {
    const script = [
      'const net=require("net");',
      `const s=net.connect({host:${JSON.stringify(h)},port:${p}});`,
      `const t=setTimeout(()=>{try{s.destroy();}catch(_){} process.exit(2);},${timeoutMs});`,
      's.once("connect",()=>{clearTimeout(t);s.end();process.exit(0);});',
      's.once("error",()=>{clearTimeout(t);process.exit(1);});',
    ].join('');
    const r = spawnSync(process.execPath, ['-e', script], {
      encoding: 'utf8',
      timeout: timeoutMs + 1000,
    });
    return r.status === 0;
  } catch (_) {
    return false;
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True when argv/cmdline binds this named space via --space NAME or --space=NAME. */
function cmdlineHasSpaceFlag(cmdline, spaceName) {
  if (!cmdline || !spaceName) return false;
  const re = new RegExp(
    `(?:^|\\s)--space(?:=|\\s+)${escapeRegExp(spaceName)}(?=$|\\s)`
  );
  return re.test(String(cmdline));
}

/**
 * Parse KEY=value map from /proc environ (NUL-separated) or a ps eww command line.
 */
function parseEnvironBlob(raw) {
  const map = {};
  if (raw == null) return map;
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
  const parts = text.includes('\0')
    ? text.split('\0')
    : text.split(/\s+/);
  for (const part of parts) {
    if (!part) continue;
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const key = part.slice(0, i);
    // Avoid treating random path= fragments; only well-known / uppercase-ish keys.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    map[key] = part.slice(i + 1);
  }
  return map;
}

function defaultReadEnviron(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return {};
  try {
    if (process.platform === 'linux' && fs.existsSync(`/proc/${n}/environ`)) {
      return parseEnvironBlob(fs.readFileSync(`/proc/${n}/environ`));
    }
  } catch (_) {
    /* fall through */
  }
  try {
    // macOS: ps eww includes the process environment in the command field.
    const r = spawnSync('ps', ['eww', '-o', 'command=', '-p', String(n)], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (r.status === 0) return parseEnvironBlob(r.stdout || '');
  } catch (_) {
    /* ignore */
  }
  return {};
}

/**
 * True when the process is clearly serving THIS space (not the shared/default dashboard).
 * Shared dashboards view spaces via ?space= without binding AGENTFLEET_HOME / --space.
 */
function processServesThisSpace(spaceName, spacePath, cmdline, environMap) {
  if (cmdlineHasSpaceFlag(cmdline, spaceName)) return true;
  const env = environMap && typeof environMap === 'object' ? environMap : {};
  const afHome = env.AGENTFLEET_HOME != null ? String(env.AGENTFLEET_HOME).trim() : '';
  const spaceAbs = path.resolve(spacePath);
  return Boolean(afHome && path.resolve(afHome) === spaceAbs);
}

/** Best-effort: on Linux, confirm a listening TCP socket for port is owned by pid. */
function linuxPidOwnsListenPort(pid, port) {
  const n = Number(pid);
  const p = Number(port);
  if (!Number.isInteger(n) || n <= 0 || !Number.isInteger(p) || p < 1) return null;
  if (process.platform !== 'linux') return null;
  try {
    const hexPort = p.toString(16).toUpperCase().padStart(4, '0');
    const inodes = new Set();
    for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
      if (!fs.existsSync(table)) continue;
      const lines = fs.readFileSync(table, 'utf8').split(/\n/).slice(1);
      for (const line of lines) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 10) continue;
        // local_address is ip:port; state 0A = LISTEN
        const loc = cols[1] || '';
        const state = (cols[3] || '').toUpperCase();
        if (state !== '0A') continue;
        const portPart = loc.split(':')[1];
        if (!portPart || portPart.toUpperCase() !== hexPort) continue;
        inodes.add(String(cols[9]));
      }
    }
    if (!inodes.size) return false;
    const fdDir = `/proc/${n}/fd`;
    const fds = fs.readdirSync(fdDir);
    for (const fd of fds) {
      let target;
      try {
        target = fs.readlinkSync(path.join(fdDir, fd));
      } catch (_) {
        continue;
      }
      const m = /^socket:\[(\d+)\]$/.exec(target);
      if (m && inodes.has(m[1])) return true;
    }
    return false;
  } catch (_) {
    return null;
  }
}

/**
 * Inspect <space>/dashboard-serve.json for a live *per-space* (stray) dashboard.
 * A shared/default dashboard that can view this space via the switcher must never
 * count as a blocker — recordServedPort only writes into the process's launch home.
 * Returns { blocker?, warning?, info? }.
 */
function probeDashboardServe(spacePath, opts = {}) {
  const file = path.join(spacePath, spaceLib.DASHBOARD_SERVE_FILE);
  if (!fs.existsSync(file)) return { info: null, warning: null, blocker: null };
  const data = spaceLib.readJsonSafe(file);
  if (!data || typeof data !== 'object') {
    return {
      info: {
        code: 'dashboard_serve_invalid',
        message: `${spaceLib.DASHBOARD_SERVE_FILE} is unreadable`,
      },
      warning: null,
      blocker: null,
    };
  }
  const spaceName =
    opts.spaceName != null && String(opts.spaceName).trim()
      ? String(opts.spaceName).trim()
      : path.basename(path.resolve(spacePath));
  const pid = data.pid != null ? Number(data.pid) : null;
  const port = data.port != null ? Number(data.port) : null;
  const host = data.host || '127.0.0.1';
  const aliveFn =
    opts.pidAlive ||
    spaceLib.pidAlive ||
    ((p) => {
      try {
        process.kill(Number(p), 0);
        return true;
      } catch (err) {
        return Boolean(err && err.code === 'EPERM');
      }
    });
  const readCmd = opts.readCmdline || defaultReadCmdline;
  const readEnv = opts.readEnviron || defaultReadEnviron;
  const isListening = opts.isPortListening || defaultIsPortListening;

  if (pid == null || !Number.isInteger(pid) || pid <= 0 || !aliveFn(pid)) {
    return {
      info: {
        code: 'dashboard_stale',
        message: `stale ${spaceLib.DASHBOARD_SERVE_FILE} (pid ${pid == null ? 'missing' : pid} not alive)`,
      },
      warning: null,
      blocker: null,
    };
  }

  let listening = Number.isInteger(port) && port > 0 ? Boolean(isListening(host, port, opts)) : false;
  if (listening && Number.isInteger(port) && port > 0) {
    const owned = linuxPidOwnsListenPort(pid, port);
    // When the cheap Linux check can run and says "not this pid", treat as not listening for us.
    if (owned === false) listening = false;
  }

  const cmdline = readCmd(pid);
  const environMap = readEnv(pid);
  const servesThis = processServesThisSpace(spaceName, spacePath, cmdline, environMap);

  if (listening && servesThis) {
    return {
      info: null,
      warning: null,
      blocker: {
        code: 'dashboard_live',
        message: `per-space dashboard appears live for "${spaceName}" (pid ${pid} listening on ${host}:${port})`,
        hint:
          `A per-space dashboard is unexpected (use the shared dashboard's space switcher). ` +
          `Confirm with ps -o pid=,command= -p ${pid}, then kill -TERM ${pid} (exact pid only). ` +
          `If a LaunchAgent is installed, uninstall it first.`,
        pid,
        port,
        host,
        cmdline,
      },
    };
  }

  if (listening && !servesThis) {
    return {
      info: null,
      warning: {
        code: 'dashboard_other_home',
        message:
          `pid ${pid} from ${spaceLib.DASHBOARD_SERVE_FILE} is alive and listening on ${host}:${port} ` +
          `but is not bound to space "${spaceName}" (likely stale file + pid reuse, or a shared/default dashboard)`,
        pid,
        port,
        host,
        cmdline,
      },
      blocker: null,
    };
  }

  return {
    info: null,
    warning: {
      code: 'dashboard_pid_reuse',
      message: `pid ${pid} from ${spaceLib.DASHBOARD_SERVE_FILE} is alive but not listening on the recorded port (possible pid reuse)`,
      pid,
      port,
      host,
      cmdline,
    },
    blocker: null,
  };
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function resolveArchiveOutDir(opts = {}) {
  if (opts.out != null && opts.out !== true && String(opts.out).trim()) {
    return path.resolve(String(opts.out).trim());
  }
  const env = opts.env || process.env;
  const home =
    (env && typeof env.HOME === 'string' && env.HOME.trim() && env.HOME.trim()) ||
    homeDir();
  return path.join(home, 'aflt-archives');
}

/**
 * Create a zip archive of a named space (+ engine chat data by default).
 * Read-only w.r.t. the space and engine trees (only deletes its private staging dir).
 */
function archiveSpace(name, opts = {}) {
  const env = opts.env || process.env;
  let validated;
  try {
    validated = validateSpaceName(name);
  } catch (err) {
    return { ok: false, error: err.message, code: err.code || 'SPACE_INVALID' };
  }

  const spacePath = path.resolve(spaceHomeDir(validated, opts));
  if (!fs.existsSync(spacePath) || !fs.statSync(spacePath).isDirectory()) {
    return {
      ok: false,
      error: `space not found: ${validated}`,
      code: 'SPACE_NOT_FOUND',
      space: validated,
      spacePath,
    };
  }

  let zipBin;
  let unzipBin;
  try {
    zipBin = ensureBinary('zip', env);
    unzipBin = ensureBinary('unzip', env);
  } catch (err) {
    return { ok: false, error: err.message, code: err.code || 'SPACE_ARCHIVE_BIN_MISSING' };
  }

  const engineIncluded = opts.noEngine ? false : opts.includeEngine !== false;
  const stamp = opts.stamp || formatStamp(opts.now ? new Date(opts.now) : new Date());
  const zipName = `${validated}-${stamp.date}-${stamp.time}.zip`;
  const outDir = resolveArchiveOutDir({ ...opts, env });
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSafe(outDir, 0o700);
  const zipPath = path.join(outDir, zipName);
  if (fs.existsSync(zipPath)) {
    return {
      ok: false,
      error: `refusing to overwrite existing archive: ${zipPath}`,
      code: 'SPACE_ARCHIVE_EXISTS',
      zip: zipPath,
    };
  }

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), `aflt-space-archive-${validated}-`), {
    encoding: 'utf8',
  });
  chmodSafe(staging, 0o700);

  const skipped = [];
  const redacted = [];
  const sessionRows = [];

  try {
    const spaceDest = path.join(staging, 'space');
    copyTreeNoFollow(spacePath, spaceDest, skipped);
    redactConfigNotifyKey(spaceDest, redacted);

    const data = registry.loadFromHome(spacePath);
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];

    if (engineIncluded) {
      for (const session of sessions) {
        const enginePaths = purge.resolveEnginePaths(session, { env, home: spacePath });
        const planned = engineArchiveRel(session, enginePaths);
        const copied = [];
        for (const item of planned) {
          if (pathHasForbiddenSegment(item.src)) {
            skipped.push({
              path: item.src,
              reason: `excluded segment ${pathHasForbiddenSegment(item.src)}`,
            });
            continue;
          }
          if (!fs.existsSync(item.src)) {
            skipped.push({ path: item.src, reason: 'missing at archive time' });
            continue;
          }
          const destAbs = path.join(staging, item.dest);
          try {
            const st = fs.lstatSync(item.src);
            if (st.isDirectory()) {
              copyTreeNoFollow(item.src, destAbs, skipped);
            } else if (st.isFile()) {
              fs.mkdirSync(path.dirname(destAbs), { recursive: true, mode: 0o700 });
              fs.copyFileSync(item.src, destAbs);
              chmodSafe(destAbs, 0o600);
            } else if (st.isSymbolicLink()) {
              skipped.push({ path: item.src, reason: 'engine symlink skipped' });
              continue;
            }
            copied.push({ kind: item.kind, src: item.src, dest: item.dest });
          } catch (err) {
            skipped.push({
              path: item.src,
              reason: `copy failed: ${err && err.message ? err.message : err}`,
            });
          }
        }
        if (enginePaths.chat && enginePaths.chat.status === 'ambiguous') {
          skipped.push({
            path: (enginePaths.chat.hits || []).join(', '),
            reason: 'engine chat ambiguous',
            sessionId: session.id,
          });
        } else if (enginePaths.chat && enginePaths.chat.status === 'missing') {
          skipped.push({
            path: null,
            reason: 'engine chat missing',
            sessionId: session.id,
          });
        } else if (enginePaths.chat && enginePaths.chat.status === 'invalid') {
          skipped.push({
            path: null,
            reason: 'engine chat id invalid',
            sessionId: session.id,
          });
        } else if (enginePaths.chat && enginePaths.chat.status === 'skipped') {
          skipped.push({
            path: null,
            reason: enginePaths.chat.reason || 'engine skipped',
            sessionId: session.id,
          });
        }
        sessionRows.push({
          id: session.id,
          title: session.title || null,
          engine: session.engine || null,
          chatId: session.chatId || null,
          cwd: session.cwd || null,
          project: session.project || null,
          parent: session.parent || null,
          role: session.role || null,
          status: session.status || null,
          archived: Boolean(session.archived),
          enginePaths: copied,
        });
      }
    } else {
      for (const session of sessions) {
        sessionRows.push({
          id: session.id,
          title: session.title || null,
          engine: session.engine || null,
          chatId: session.chatId || null,
          cwd: session.cwd || null,
          project: session.project || null,
          parent: session.parent || null,
          role: session.role || null,
          status: session.status || null,
          archived: Boolean(session.archived),
          enginePaths: [],
        });
      }
    }

    const memoryRepoPath = resolveSpaceMemoryRepo(spacePath);
    const memoryInfo = {
      path: memoryRepoPath,
      insideSpace: memoryRepoPath ? pathInsideOrEqual(spacePath, memoryRepoPath) : false,
      git: memoryRepoPath
        ? inspectGitRepo(memoryRepoPath)
        : { isRepo: false, dirtyCount: null, branch: null, upstream: null, ahead: null },
    };

    const loops = listLoopSummaries(spacePath);
    const createdAt = nowIso();
    const manifest = {
      tool: 'aflt space archive',
      version: packageVersion(),
      createdAt,
      space: validated,
      spacePath,
      engineIncluded,
      sessions: sessionRows,
      loops,
      memoryRepo: memoryInfo,
      redacted,
      skipped,
    };
    writeFileMode(
      path.join(staging, 'MANIFEST.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      0o600
    );

    const zipRes = spawnSync(zipBin, ['-qry', zipPath, '.'], {
      cwd: staging,
      encoding: 'utf8',
      env,
      timeout: opts.zipTimeoutMs || 120000,
    });
    if (zipRes.status !== 0 || !fs.existsSync(zipPath)) {
      const errMsg =
        (zipRes.stderr || zipRes.stdout || '').trim() ||
        `zip exited ${zipRes.status != null ? zipRes.status : 'null'}`;
      return {
        ok: false,
        error: `zip failed: ${errMsg}`,
        code: 'SPACE_ARCHIVE_ZIP_FAILED',
        space: validated,
      };
    }
    chmodSafe(zipPath, 0o600);

    const tq = spawnSync(unzipBin, ['-tq', zipPath], {
      encoding: 'utf8',
      env,
      timeout: 60000,
    });
    if (tq.status !== 0) {
      try {
        fs.unlinkSync(zipPath);
      } catch (_) {
        /* ignore */
      }
      return {
        ok: false,
        error: `archive failed unzip -tq verification: ${(tq.stderr || tq.stdout || '').trim()}`,
        code: 'SPACE_ARCHIVE_VERIFY',
        space: validated,
      };
    }

    const list = spawnSync(unzipBin, ['-Z1', zipPath], {
      encoding: 'utf8',
      env,
      timeout: 60000,
    });
    if (list.status !== 0) {
      try {
        fs.unlinkSync(zipPath);
      } catch (_) {
        /* ignore */
      }
      return {
        ok: false,
        error: `archive failed unzip -Z1 listing: ${(list.stderr || list.stdout || '').trim()}`,
        code: 'SPACE_ARCHIVE_VERIFY',
        space: validated,
      };
    }
    const entries = String(list.stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const entry of entries) {
      const bad = pathHasForbiddenSegment(entry);
      if (bad) {
        try {
          fs.unlinkSync(zipPath);
        } catch (_) {
          /* ignore */
        }
        return {
          ok: false,
          error: `archive contains forbidden path segment "${bad}": ${entry}`,
          code: 'SPACE_ARCHIVE_FORBIDDEN',
          space: validated,
        };
      }
    }

    const sha256 = sha256File(zipPath);
    const bytes = fs.statSync(zipPath).size;

    return {
      ok: true,
      space: validated,
      spacePath,
      zip: zipPath,
      sha256,
      bytes,
      entries: entries.length,
      entryList: entries,
      engineIncluded,
      manifest: {
        tool: manifest.tool,
        version: manifest.version,
        createdAt: manifest.createdAt,
        space: manifest.space,
        sessions: sessionRows.length,
        loops: loops.length,
        engineIncluded,
        redacted: redacted.length,
        skipped: skipped.length,
      },
      skipped,
      redacted,
    };
  } finally {
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  }
}

function envOverrideBlockers(spaceName, spacePath, originalEnv) {
  const blockers = [];
  const env = originalEnv && typeof originalEnv === 'object' ? originalEnv : {};
  for (const key of ENV_OVERRIDE_KEYS) {
    const raw = env[key];
    if (raw == null) continue;
    const val = String(raw).trim();
    if (!val) continue;

    if (key === 'AGENTFLEET_HOME') {
      // aflt sets AGENTFLEET_HOME itself (marker present): not the user's value.
      if (!homeInternal.isUserSetHome(env)) continue;
      const atSpace = path.resolve(val) === path.resolve(spacePath);
      blockers.push({
        code: 'env_override',
        message: atSpace
          ? `AGENTFLEET_HOME=${val} is set in your shell and points at space ${spaceName}; refuse retire so the space cannot be removed from under the variable`
          : `AGENTFLEET_HOME=${val} is set in your shell and points away from space ${spaceName} (${spacePath})`,
        hint: atSpace
          ? `AGENTFLEET_HOME is internal to aflt and wins over --space. Unset it (unset AGENTFLEET_HOME) and use --space ${spaceName}.`
          : 'AGENTFLEET_HOME is internal to aflt and wins over --space. Unset it (unset AGENTFLEET_HOME) and use --space NAME.',
        variant: atSpace ? 'points_at_space' : 'points_away',
        key,
        value: val,
      });
      continue;
    }
    blockers.push({
      code: 'env_override',
      message: `${key} is set (${val}); refuse retire so purge/remove cannot hit a redirected tree`,
      hint: `Unset with: env -u ${key} … before retiring. See docs/how-to/retire-a-space.md.`,
      key,
      value: val,
    });
  }
  return blockers;
}

function sessionBusyForRetire(session, opts = {}) {
  const busy = archiveLib.sessionBusyForMutation(session, {
    enrichment: opts.enrichment,
    isAlive: opts.isAlive || orchestrate.defaultIsAlive,
    hostname: opts.hostname || os.hostname(),
  });
  if (busy.busy) return busy;

  const enrichment = opts.enrichment || null;
  const runtime =
    enrichment && enrichment.runtime != null
      ? String(enrichment.runtime)
      : session.herdr && session.herdr.runtime != null
        ? String(session.herdr.runtime)
        : null;
  // Live Herdr panes (running/idle) block retire — purge would delete the chat dir.
  if (runtime === 'running' || runtime === 'idle' || runtime === 'shell') {
    return { busy: true, via: 'herdr', reason: `live pane (${runtime})` };
  }
  return { busy: false, via: null, reason: null };
}

function verifyArchiveZip(zipPath, spaceName, opts = {}) {
  const env = opts.env || process.env;
  const out = {
    path: zipPath,
    ok: false,
    exists: false,
    tested: false,
    spaceMatch: false,
    error: null,
    manifest: null,
  };
  if (!zipPath) {
    out.error = 'archive path required';
    return out;
  }
  const abs = path.resolve(String(zipPath));
  out.path = abs;
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    out.error = `archive not found: ${abs}`;
    return out;
  }
  out.exists = true;

  let unzipBin;
  try {
    unzipBin = ensureBinary('unzip', env);
  } catch (err) {
    out.error = err.message;
    return out;
  }

  const tq = spawnSync(unzipBin, ['-tq', abs], { encoding: 'utf8', env, timeout: 60000 });
  if (tq.status !== 0) {
    out.error = `unzip -tq failed: ${(tq.stderr || tq.stdout || '').trim()}`;
    return out;
  }
  out.tested = true;

  const extracted = spawnSync(unzipBin, ['-p', abs, 'MANIFEST.json'], {
    encoding: 'utf8',
    env,
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (extracted.status !== 0) {
    out.error = 'archive missing MANIFEST.json';
    return out;
  }
  let manifest;
  try {
    manifest = JSON.parse(String(extracted.stdout || ''));
  } catch (err) {
    out.error = `MANIFEST.json invalid JSON: ${err.message}`;
    return out;
  }
  out.manifest = {
    space: manifest && manifest.space,
    createdAt: manifest && manifest.createdAt,
    engineIncluded: manifest && manifest.engineIncluded,
    sessions: Array.isArray(manifest && manifest.sessions) ? manifest.sessions : [],
  };
  if (!manifest || String(manifest.space) !== String(spaceName)) {
    out.error = `MANIFEST.json space "${manifest && manifest.space}" does not match "${spaceName}"`;
    out.spaceMatch = false;
    return out;
  }
  out.spaceMatch = true;
  out.ok = true;
  return out;
}

/**
 * Dry-run (default) or apply retirement of a named space.
 */
function retireSpace(name, opts = {}) {
  const env = opts.env || process.env;
  const originalEnv =
    opts.originalEnv && typeof opts.originalEnv === 'object' ? opts.originalEnv : env;
  const apply = Boolean(opts.apply);
  const noArchive = Boolean(opts.noArchive);
  const archivePath = opts.archive != null && opts.archive !== true ? String(opts.archive) : null;

  const blockers = [];
  const warnings = [];
  const info = [];

  let validated;
  try {
    validated = validateSpaceName(name);
  } catch (err) {
    return {
      ok: false,
      apply,
      dryRun: !apply,
      space: name,
      spacePath: null,
      blockers: [{ code: 'SPACE_INVALID', message: err.message }],
      warnings,
      info,
      sessions: [],
      enginePaths: [],
      memoryRepo: null,
      archive: null,
      purge: [],
      removed: null,
      verify: null,
      error: err.message,
    };
  }

  const spacePath = path.resolve(spaceHomeDir(validated, opts));
  if (!fs.existsSync(spacePath) || !fs.statSync(spacePath).isDirectory()) {
    return {
      ok: false,
      apply,
      dryRun: !apply,
      space: validated,
      spacePath,
      blockers: [
        {
          code: 'SPACE_NOT_FOUND',
          message: `space not found: ${validated}`,
          hint: 'Create it with aflt space create, or pick an existing name from aflt space ls',
        },
      ],
      warnings,
      info,
      sessions: [],
      enginePaths: [],
      memoryRepo: null,
      archive: null,
      purge: [],
      removed: null,
      verify: null,
      error: `space not found: ${validated}`,
    };
  }

  // --- env overrides (use original env, not values aflt set via --space) ---
  const allowTestHooks =
    envNonEmpty(env, 'AGENTFLEET_ALLOW_TEST_HOOKS') === '1' ||
    envNonEmpty(originalEnv, 'AGENTFLEET_ALLOW_TEST_HOOKS') === '1';
  if (!(allowTestHooks && opts.skipEnvOverrideCheck)) {
    blockers.push(...envOverrideBlockers(validated, spacePath, originalEnv));
  }

  // --- LaunchAgent plist present (per-space LaunchAgent is a stray) ---
  const plist = service.plistPath(env, { space: validated });
  if (fs.existsSync(plist)) {
    blockers.push({
      code: 'launchagent',
      message: `per-space LaunchAgent plist exists (stray): ${plist}`,
      hint:
        `A per-space LaunchAgent is a stray; uninstall it with: aflt --space ${validated} service uninstall --json. ` +
        `KeepAlive would restart a killed dashboard and recreate the space folder after remove.`,
      path: plist,
    });
  }

  // --- dashboard live (only per-space strays; shared switcher dashboard never blocks) ---
  const dash =
    typeof opts.dashboardProbe === 'function'
      ? opts.dashboardProbe(spacePath, { ...opts, spaceName: validated })
      : probeDashboardServe(spacePath, { ...opts, spaceName: validated });
  if (dash.info) info.push(dash.info);
  if (dash.warning) warnings.push(dash.warning);
  if (dash.blocker) blockers.push(dash.blocker);

  // --- active loops ---
  const loops = listLoopSummaries(spacePath);
  for (const l of loops) {
    if (l.active || (l.runnerPid != null && Number(l.runnerPid) > 0)) {
      blockers.push({
        code: 'loop_active',
        message: `loop "${l.name}" is active${l.runnerPid ? ` (runnerPid ${l.runnerPid})` : ''}`,
        hint: `Run: aflt --space ${validated} loop stop ${l.name}`,
        loop: l.name,
        runnerPid: l.runnerPid,
        status: l.status,
      });
    }
  }

  // --- sessions / herdr ---
  const data = registry.loadFromHome(spacePath);
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  let herdrOk = false;
  let enrichmentById = {};
  if (typeof opts.herdrFetch === 'function') {
    const fetchResult = opts.herdrFetch();
    if (fetchResult && fetchResult.ok) {
      herdrOk = true;
      const enriched = herdr.enrichSessions(sessions, fetchResult);
      for (const e of enriched) {
        if (e && e.session && e.session.id) enrichmentById[e.session.id] = e;
      }
    }
  } else {
    try {
      const fetchResult = herdr.fetchHerdrTerminals();
      if (fetchResult && fetchResult.ok) {
        herdrOk = true;
        const enriched = herdr.enrichSessions(sessions, fetchResult);
        for (const e of enriched) {
          if (e && e.session && e.session.id) enrichmentById[e.session.id] = e;
        }
      } else {
        info.push({
          code: 'herdr_unavailable',
          message:
            'hc unavailable or returned an error; session_busy check uses runPid only',
        });
      }
    } catch (_) {
      info.push({
        code: 'herdr_unavailable',
        message:
          'hc unavailable or returned an error; session_busy check uses runPid only',
      });
    }
  }

  const sessionSummaries = [];
  for (const s of sessions) {
    const enrichment = enrichmentById[s.id] || null;
    const busy = sessionBusyForRetire(s, {
      enrichment,
      isAlive: opts.isAlive || orchestrate.defaultIsAlive,
      hostname: opts.hostname || os.hostname(),
    });
    sessionSummaries.push({
      id: s.id,
      title: s.title || null,
      engine: s.engine || null,
      chatId: s.chatId || null,
      cwd: s.cwd || null,
      project: s.project || null,
      parent: s.parent || null,
      role: s.role || null,
      status: s.status || null,
      archived: Boolean(s.archived),
      runPid: s.runPid != null ? s.runPid : null,
      busy: Boolean(busy.busy),
      busyReason: busy.reason || null,
      busyVia: busy.via || null,
    });
    if (busy.busy) {
      blockers.push({
        code: 'session_busy',
        message: `session "${s.title || s.id}" appears busy (${busy.reason}${
          busy.via ? ` via ${busy.via}` : ''
        })`,
        hint: `Run: aflt --space ${validated} stop ${s.id} --json`,
        id: s.id,
        title: s.title || null,
      });
    }
  }

  // --- memory repo ---
  const memoryRepoPath = resolveSpaceMemoryRepo(spacePath);
  let memoryRepo = {
    path: memoryRepoPath,
    insideSpace: memoryRepoPath ? pathInsideOrEqual(spacePath, memoryRepoPath) : false,
    kept: false,
    git: null,
  };
  if (memoryRepoPath && !memoryRepo.insideSpace) {
    memoryRepo.kept = true;
    memoryRepo.git = inspectGitRepo(memoryRepoPath);
    info.push({
      code: 'memory_outside',
      message: `memoryRepo is outside the space and will not be deleted: ${memoryRepoPath}`,
    });
  } else if (memoryRepoPath && memoryRepo.insideSpace) {
    memoryRepo.git = inspectGitRepo(memoryRepoPath);
  }

  // --- archive requirement + freshness ---
  let archiveInfo = null;
  if (noArchive) {
    archiveInfo = { required: false, ok: true, path: null };
  } else {
    archiveInfo = verifyArchiveZip(archivePath, validated, { env });
    archiveInfo.required = true;
    if (!archiveInfo.exists) {
      blockers.push({
        code: 'archive_required',
        message: archiveInfo.error || 'valid --archive ZIP required (or pass --no-archive)',
        hint: `Create one with: aflt space archive ${validated} --json (make the archive right before retire)`,
      });
    } else if (!archiveInfo.tested || !archiveInfo.manifest) {
      blockers.push({
        code: 'archive_required',
        message: archiveInfo.error || 'archive failed verification',
        hint: `Recreate with: aflt space archive ${validated} --json`,
      });
    } else if (!archiveInfo.spaceMatch) {
      archiveInfo.ok = false;
      blockers.push({
        code: 'archive_stale',
        message:
          archiveInfo.error ||
          `MANIFEST.json space does not match "${validated}"`,
        hint: `Archive right before retire: aflt space archive ${validated} --json`,
      });
    } else {
      const manIds = new Set(
        (archiveInfo.manifest.sessions || [])
          .map((s) => (s && s.id != null ? String(s.id) : null))
          .filter(Boolean)
      );
      const missing = sessions.filter((s) => s && s.id && !manIds.has(String(s.id)));
      if (missing.length) {
        archiveInfo.ok = false;
        blockers.push({
          code: 'archive_stale',
          message: `archive is missing ${missing.length} current session id(s) (e.g. ${missing
            .slice(0, 3)
            .map((s) => s.id)
            .join(', ')}); re-run space archive before retire`,
          hint: `Archive right before retire: aflt space archive ${validated} --json`,
          missingSessionIds: missing.map((s) => s.id),
        });
      } else if (!archiveInfo.ok) {
        blockers.push({
          code: 'archive_required',
          message: archiveInfo.error || 'valid --archive ZIP required (or pass --no-archive)',
          hint: `Create one with: aflt space archive ${validated} --json`,
        });
      }
    }
  }

  // memory_unpushed — waived when a valid archive is provided (it contains the repo)
  if (memoryRepo.insideSpace && memoryRepo.git && memoryRepo.git.isRepo) {
    const g = memoryRepo.git;
    const archiveWaives = Boolean(archiveInfo && archiveInfo.ok && !noArchive);
    if (!archiveWaives) {
      if (g.dirtyCount != null && g.dirtyCount > 0) {
        blockers.push({
          code: 'memory_unpushed',
          message: `memory repo has ${g.dirtyCount} uncommitted change(s): ${memoryRepoPath}`,
          hint: 'Commit/push, or pass a valid --archive (the zip includes the memory tree)',
        });
      } else if (g.ahead != null && g.ahead > 0) {
        blockers.push({
          code: 'memory_unpushed',
          message: `memory repo is ${g.ahead} commit(s) ahead of upstream: ${memoryRepoPath}`,
          hint: 'Push upstream, or pass a valid --archive',
        });
      } else if (!g.upstream && g.hasCommits) {
        blockers.push({
          code: 'memory_unpushed',
          message: `memory repo has commits that are not pushed anywhere: ${memoryRepoPath}`,
          hint: 'Set an upstream and push, or pass a valid --archive (the zip includes the memory tree)',
        });
      }
    }
  }

  // Collect engine paths + purge dry-runs (always, for the plan)
  const enginePaths = [];
  const transcriptDirs = [];
  const purgeResults = [];
  let purgeAllOk = true;
  for (const s of sessions) {
    const eng = purge.resolveEnginePaths(s, { env, home: spacePath });
    if (eng.chat && eng.chat.status === 'found' && eng.chat.path) {
      enginePaths.push({ id: s.id, kind: 'chat', path: eng.chat.path });
    }
    if (eng.transcript && eng.transcript.status === 'found' && eng.transcript.path) {
      enginePaths.push({ id: s.id, kind: 'transcript', path: eng.transcript.path });
      transcriptDirs.push(eng.transcript.path);
    }
    for (const lock of eng.locks || []) {
      if (lock) enginePaths.push({ id: s.id, kind: 'lock', path: lock });
    }

    const dry = purge.purgeSession(s, {
      apply: false,
      withChildren: false,
      home: spacePath,
      env,
      sessions,
      enrichment: enrichmentById[s.id] || null,
      isAlive: opts.isAlive || orchestrate.defaultIsAlive,
      hostname: opts.hostname || os.hostname(),
      force: true, // plan listing should not stop on busy (busy already in blockers)
    });
    purgeResults.push(dry);
    if (!dry.ok) purgeAllOk = false;
  }

  if (!purgeAllOk && blockers.length === 0) {
    blockers.push({
      code: 'purge_plan',
      message: 'one or more purge dry-runs reported ok:false',
      hint: 'Inspect purge results; resolve ambiguous engine chats or other purge errors before --apply',
    });
  }

  // What this delete cleans up outside the space, and what it leaves (see space-leftovers.js).
  const fleetRoot = path.dirname(path.dirname(spacePath));
  const leftovers = leftoversLib.planLeftovers(validated, {
    sessions,
    fleetRoot,
    transcriptDirs,
    spacePath,
    cursorHome: require('./turns').cursorHome(env),
  });
  const leftoversText = leftoversLib.describeLeftovers(leftovers, validated);

  const base = {
    ok: blockers.length === 0,
    apply,
    dryRun: !apply,
    space: validated,
    spacePath,
    blockers,
    warnings,
    info,
    sessions: sessionSummaries,
    enginePaths,
    memoryRepo,
    archive: archiveInfo,
    purge: purgeResults,
    loops,
    leftovers: { ...leftovers, ...leftoversText },
    removed: null,
    verify: null,
    herdrOk,
  };

  if (blockers.length) {
    base.error = blockers.map((b) => b.message).join('; ');
    return base;
  }

  if (!apply) {
    base.plan = {
      wouldPurgeSessions: sessions.length,
      wouldDeleteEnginePaths: enginePaths.map((e) => e.path),
      wouldRemoveSpace: spacePath,
      wouldAlsoRemove: leftoversText.removes,
      wouldKeep: leftoversText.keeps,
    };
    return base;
  }

  // --- apply ---
  const appliedPurge = [];
  for (const s of sessions) {
    // Re-load may shrink; use current snapshot ids still present
    const current = registry.loadFromHome(spacePath);
    const still = (current.sessions || []).find((x) => x && x.id === s.id);
    if (!still) {
      appliedPurge.push({
        ok: true,
        skipped: true,
        reason: 'already removed',
        session: { id: s.id },
      });
      continue;
    }
    const result = purge.purgeSession(still, {
      apply: true,
      force: false, // second guard against a race; busy sessions must be stopped first
      withChildren: false,
      home: spacePath,
      env,
      sessions: current.sessions,
      enrichment: enrichmentById[s.id] || null,
      isAlive: opts.isAlive || orchestrate.defaultIsAlive,
      hostname: opts.hostname || os.hostname(),
    });
    appliedPurge.push(result);
    if (!result.ok) {
      base.ok = false;
      base.purge = appliedPurge;
      base.error = result.error || `purge failed for ${s.id}`;
      base.removed = null;
      base.verify = null;
      return base;
    }
  }
  base.purge = appliedPurge;

  let removed;
  try {
    removed = spaceLib.removeSpace(validated, { force: true, spacesRoot: opts.spacesRoot });
  } catch (err) {
    base.ok = false;
    base.error = err.message || String(err);
    base.removed = null;
    return base;
  }
  base.removed = removed;

  base.leftovers.cleaned = leftoversLib.applyLeftovers(leftovers, sessions);
  for (const msg of base.leftovers.cleaned.errors) {
    warnings.push({ code: 'leftover_cleanup', message: `could not clean up ${msg}` });
  }

  const verifyEngine = [];
  let allGone = true;
  for (const ep of enginePaths) {
    const exists = fs.existsSync(ep.path);
    verifyEngine.push({ path: ep.path, gone: !exists });
    if (exists) allGone = false;
  }
  const spaceGone = !fs.existsSync(spacePath);
  if (!spaceGone) allGone = false;
  base.verify = {
    ok: allGone,
    spaceGone,
    engine: verifyEngine,
  };
  base.ok = allGone;
  if (!allGone) {
    base.error = 'verify failed: some paths still exist after retire';
  }
  return base;
}

function pickTempSpaceName(validated, project, opts) {
  const slug = require('./util').normalizeProjectName(project).slice(0, 32);
  const prefix = `${validated}-proj-${slug}`.slice(0, 48);
  let tempName = prefix;
  let n = 2;
  while (fs.existsSync(spaceHomeDir(tempName, opts))) {
    const suffix = `-${n}`;
    tempName = (prefix.slice(0, Math.max(1, 48 - suffix.length)) + suffix).replace(/-+$/, '');
    n += 1;
  }
  return tempName;
}

function rehomeRollbackFailurePayload(rehomeResult, tempName, opts, undoResult, sourceSpaceName) {
  const tempHome = spaceHomeDir(tempName, opts);
  const manifest = rehomeResult && rehomeResult.manifestPath ? rehomeResult.manifestPath : null;
  if (undoResult && undoResult.ok) {
    const from =
      sourceSpaceName != null && String(sourceSpaceName).trim() !== ''
        ? String(sourceSpaceName).trim()
        : 'the original space';
    return {
      tempSpace: tempName,
      tempHome,
      manifestPath: manifest,
      rollback: undoResult,
      recovery: `Automatic rollback succeeded. Project sessions are back in space "${from}".`,
    };
  }
  const undoMsg = undoResult && undoResult.error ? undoResult.error : 'unknown error';
  const recovery =
    `Sessions are in temp space "${tempName}" at ${tempHome}. ` +
    (manifest
      ? `Run \`aflt space rehome --undo ${manifest}\` to move them back. `
      : '') +
    `Automatic rollback failed: ${undoMsg}`;
  return {
    tempSpace: tempName,
    tempHome,
    manifestPath: manifest,
    rollback: undoResult,
    recovery,
  };
}

function attemptRehomeRollback(rehomeResult, opts) {
  const executeUndo = opts.undoRehome || spaceRehome.undoRehome;
  const manifestPath = rehomeResult && rehomeResult.manifestPath;
  if (!manifestPath) {
    return { ok: false, error: 'no rehome manifest to undo' };
  }
  try {
    const undone = executeUndo(manifestPath, opts);
    return { ok: true, undone };
  } catch (err) {
    return {
      ok: false,
      error: err.message || String(err),
      code: err.code || 'SPACE_ARCHIVE_ROLLBACK',
    };
  }
}

/**
 * Move every session for `project` out of `spaceName` into a throwaway space,
 * zip it, retire the temp space, and return the zip path. Source space keeps
 * only sessions that did not match the project.
 */
function archiveProjectInSpace(spaceName, projectName, opts = {}) {
  const project = projectName != null ? String(projectName).trim() : '';
  if (!project) {
    return { ok: false, error: 'project name required', code: 'SPACE_ARCHIVE_PROJECT' };
  }
  let validated;
  try {
    validated = validateSpaceName(spaceName);
  } catch (err) {
    return { ok: false, error: err.message, code: err.code || 'SPACE_INVALID' };
  }

  const tempName = pickTempSpaceName(validated, project, opts);
  const executeRehome = opts.executeRehome || spaceRehome.executeRehome;
  const archiveSpaceFn = opts.archiveSpace || archiveSpace;
  const retireSpaceFn = opts.retireSpace || retireSpace;

  let rehomeResult;
  try {
    rehomeResult = executeRehome({
      from: validated,
      group: 'project',
      project,
      to: tempName,
      dryRun: Boolean(opts.dryRun),
      ...opts,
    });
  } catch (err) {
    return {
      ok: false,
      error: err.message || String(err),
      code: err.code || 'SPACE_ARCHIVE_REHOME',
      plan: err.plan || null,
    };
  }

  if (opts.dryRun) {
    const env = opts.env || process.env;
    const stamp = formatStamp(opts.now ? new Date(opts.now) : new Date());
    const outDir = resolveArchiveOutDir({ ...opts, env });
    const zipName = `${tempName}-${stamp.date}-${stamp.time}.zip`;
    return {
      ok: true,
      dryRun: true,
      space: validated,
      project,
      tempSpace: tempName,
      rehome: rehomeResult.plan,
      archive: {
        wouldArchiveSpace: tempName,
        wouldWriteZip: path.join(outDir, zipName),
      },
      retire: {
        wouldRetireSpace: tempName,
        note: 'after a verified zip, retire the temp space and keep the zip',
      },
    };
  }

  const archived = archiveSpaceFn(tempName, opts);
  if (!archived.ok) {
    const rollback = attemptRehomeRollback(rehomeResult, opts);
    return {
      ok: false,
      error: archived.error || 'space archive failed after rehome',
      code: archived.code || 'SPACE_ARCHIVE_FAILED',
      rehome: rehomeResult,
      ...rehomeRollbackFailurePayload(rehomeResult, tempName, opts, rollback, validated),
    };
  }

  const retired = retireSpaceFn(tempName, {
    apply: true,
    archive: archived.zip,
    yes: true,
    env: opts.env,
    originalEnv: opts.originalEnv,
    isAlive: opts.isAlive,
    hostname: opts.hostname,
    herdrFetch: opts.herdrFetch,
  });
  if (!retired.ok) {
    const rollback = attemptRehomeRollback(rehomeResult, opts);
    return {
      ok: false,
      error: retired.error || 'temp space retire failed',
      code: 'SPACE_ARCHIVE_RETIRE',
      rehome: rehomeResult,
      archive: archived,
      zip: archived.zip,
      ...rehomeRollbackFailurePayload(rehomeResult, tempName, opts, rollback, validated),
      retire: retired,
    };
  }

  return {
    ok: true,
    space: validated,
    project,
    tempSpace: tempName,
    zip: archived.zip,
    sha256: archived.sha256,
    rehome: rehomeResult,
    retire: retired,
  };
}

module.exports = {
  ENV_OVERRIDE_KEYS,
  FORBIDDEN_SEGMENTS,
  archiveSpace,
  archiveProjectInSpace,
  retireSpace,
  probeDashboardServe,
  verifyArchiveZip,
  envOverrideBlockers,
  inspectGitRepo,
  cmdlineHasSpaceFlag,
  processServesThisSpace,
  defaultReadCmdline,
  defaultReadEnviron,
  defaultIsPortListening,
  formatStamp,
  packageVersion,
};
