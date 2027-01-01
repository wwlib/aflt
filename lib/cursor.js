'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { homeDir, which, escapeShellArg, fleetDirFromEnv } = require('./util');

const GROK_UNIFIED_RESULTS_TRUST_MARKER = '.aflt-grok-unified-results-trusted';

const PROFILE_PROBE_MS = 4000;
/** @type {Map<string, { isCursor: boolean, unified: boolean, versionText: string }>} */
const binaryProfileCache = new Map();

function runProbe(bin, args, env) {
  let out = '';
  try {
    const r = spawnSync(bin, args, {
      encoding: 'utf8',
      timeout: PROFILE_PROBE_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env || process.env,
      windowsHide: true,
    });
    out = `${r.stdout || ''}\n${r.stderr || ''}`;
  } catch (_) {
    out = '';
  }
  return out;
}

function versionTextIsUnified(text) {
  const t = String(text || '');
  return /\[unified\]/i.test(t) || /^grok\s+2\./im.test(t);
}

/**
 * Inspect a Cursor/Grok CLI binary (--version + identity heuristics).
 * @returns {{ isCursor: boolean, unified: boolean, versionText: string }}
 */
function probeCursorBinary(bin, env = process.env) {
  if (!bin) return { isCursor: false, unified: false, versionText: '' };
  const cacheKey = `${bin}\0${env.AGENTFLEET_CURSOR_BIN || ''}`;
  const hit = binaryProfileCache.get(cacheKey);
  if (hit) return hit;

  let real = String(bin);
  try {
    real = fs.realpathSync(bin);
  } catch (_) {
    /* keep path */
  }

  const versionText = runProbe(bin, ['--version'], env);
  let unified = versionTextIsUnified(versionText);
  let isCursor =
    unified || /cursor|grok|agent-host/i.test(real) || /\[unified\]/i.test(versionText);

  if (!isCursor) {
    for (const args of [['--version'], ['--help']]) {
      const out = args[0] === '--version' && versionText ? versionText : runProbe(bin, args, env);
      if (/cursor/i.test(out)) {
        isCursor = true;
        if (!unified) unified = versionTextIsUnified(out);
        break;
      }
    }
  }

  const profile = { isCursor, unified, versionText };
  binaryProfileCache.set(cacheKey, profile);
  return profile;
}

function clearCursorBinaryProfileCache() {
  binaryProfileCache.clear();
}

/**
 * True when the resolved Cursor engine CLI is Grok 2.x [unified] (no create-chat).
 */
function isUnifiedCursorCli(env = process.env) {
  if (env && env.AGENTFLEET_TEST_HERMETIC === '1' && !env.AGENTFLEET_CURSOR_BIN) {
    return false;
  }
  if (env && env.AGENTFLEET_CURSOR_BIN) {
    return probeCursorBinary(env.AGENTFLEET_CURSOR_BIN, env).unified;
  }
  const info = describeCursorBin(env);
  if (!info.bin) return false;
  return probeCursorBinary(info.bin, env).unified;
}

/**
 * True when the launch binary for this run is Grok 2.x [unified].
 * Prefer `bin` (the argv[0] about to run) over PATH discovery.
 */
function launchIsUnifiedCursor(opts = {}) {
  const env = opts.env || process.env;
  if (typeof opts.isUnified === 'boolean') return opts.isUnified;
  const bin = opts.bin != null ? String(opts.bin).trim() : '';
  if (bin) return probeCursorBinary(bin, env).unified;
  return isUnifiedCursorCli(env);
}

function resolveLaunchCursorBin(opts = {}) {
  const env = opts.env || process.env;
  const explicit = opts.bin != null ? String(opts.bin).trim() : '';
  if (explicit) return explicit;
  return resolveCursorBin(env);
}

/**
 * True when a bare `agent` / `grok` binary is Cursor's or Grok unified CLI.
 */
function agentBinaryIsCursor(bin, env = process.env) {
  return probeCursorBinary(bin, env).isCursor;
}

/**
 * Resolve the Cursor CLI.
 * Prefer AGENTFLEET_CURSOR_BIN, then `cursor-agent`, then `agent`, then `grok`
 * when the binary identifies as Cursor/Grok unified.
 * @returns {{ bin: string|null, ignoredAgent: string|null, via: string }}
 */
function describeCursorBin(env = process.env) {
  if (env && env.AGENTFLEET_CURSOR_BIN) {
    return { bin: env.AGENTFLEET_CURSOR_BIN, ignoredAgent: null, via: 'env' };
  }
  if (env && env.AGENTFLEET_TEST_HERMETIC === '1') {
    return { bin: null, ignoredAgent: null, via: 'hermetic-no-cursor-bin' };
  }
  const named = which('cursor-agent', env);
  if (named) return { bin: named, ignoredAgent: null, via: 'cursor-agent' };
  const agent = which('agent', env);
  if (agent) {
    if (agentBinaryIsCursor(agent, env)) return { bin: agent, ignoredAgent: null, via: 'agent' };
    return { bin: null, ignoredAgent: agent, via: 'rejected-agent' };
  }
  const grok = which('grok', env);
  if (grok) {
    if (agentBinaryIsCursor(grok, env)) return { bin: grok, ignoredAgent: null, via: 'grok' };
    return { bin: null, ignoredAgent: grok, via: 'rejected-grok' };
  }
  return { bin: null, ignoredAgent: null, via: 'missing' };
}

/**
 * Prefer `cursor-agent`. Fall back to `agent` / `grok` when they identify as Cursor.
 * Override with AGENTFLEET_CURSOR_BIN.
 */
function resolveCursorBin(env = process.env) {
  const info = describeCursorBin(env);
  return info.bin || 'cursor-agent';
}

function grokAgentHostHome(env = process.env) {
  if (env.AGENTFLEET_GROK_AGENT_HOME) {
    return path.resolve(String(env.AGENTFLEET_GROK_AGENT_HOME));
  }
  const home = (env.HOME && String(env.HOME).trim()) || homeDir();
  return path.join(home, '.grok', 'agent-host');
}

function cursorHome(env = process.env) {
  if (env.AGENTFLEET_CURSOR_HOME) return path.resolve(String(env.AGENTFLEET_CURSOR_HOME));
  return path.join(homeDir(), '.cursor');
}

/**
 * Roots that hold Cursor/Grok `projects/<slug>/agent-transcripts/` trees.
 */
function cursorProjectRoots(env = process.env) {
  const roots = [];
  const seen = new Set();
  const add = (home) => {
    if (!home) return;
    const p = path.join(path.resolve(home), 'projects');
    if (seen.has(p)) return;
    seen.add(p);
    roots.push(p);
  };
  add(cursorHome(env));
  add(grokAgentHostHome(env));
  return roots;
}

/**
 * Roots for legacy `chats/<hash>/<id>/` discovery (Cursor + Grok agent-host).
 */
function cursorChatsRoots(env = process.env) {
  const roots = [];
  const seen = new Set();
  const add = (home) => {
    if (!home) return;
    const p = path.join(path.resolve(home), 'chats');
    if (seen.has(p)) return;
    seen.add(p);
    roots.push(p);
  };
  add(cursorHome(env));
  add(grokAgentHostHome(env));
  return roots;
}

function sessionNeedsCursorStart(session, _env = process.env) {
  if (!session || !session.chatId) return false;
  // Legacy cursor-agent never sets cursorSessionStart; unified mints do until cleared.
  return session.cursorSessionStart === true;
}

function appendCursorChatIdArgs(args, session, env = process.env) {
  if (!session || !session.chatId) return;
  if (sessionNeedsCursorStart(session, env)) {
    args.push('-s', session.chatId);
  } else {
    args.push('--resume', session.chatId);
  }
}

/**
 * Create an empty chat and return its UUID.
 * Legacy: `cursor-agent create-chat` prints a UUID on stdout.
 * Grok 2.x [unified]: mint a local UUID (first engine turn uses `-s <uuid>`).
 */
function createChat({ timeoutMs = 25000, env = process.env } = {}) {
  if (isUnifiedCursorCli(env)) {
    return Promise.resolve(crypto.randomUUID().toLowerCase());
  }
  const bin = resolveCursorBin(env);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['create-chat'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: env || process.env,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill('SIGTERM');
      const id = firstLine(stdout);
      if (id) {
        settled = true;
        resolve(id);
      } else {
        settled = true;
        reject(
          new Error(
            `create-chat timed out after ${timeoutMs}ms with no ID. stderr: ${stderr.trim()}`
          )
        );
      }
    }, timeoutMs);

    child.stdout.on('data', (buf) => {
      stdout += buf.toString('utf8');
      const id = firstLine(stdout);
      if (id && !settled) {
        settled = true;
        clearTimeout(timer);
        try {
          child.kill('SIGTERM');
        } catch (_) {
          /* ignore */
        }
        resolve(id);
      }
    });
    child.stderr.on('data', (buf) => {
      stderr += buf.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const id = firstLine(stdout);
      if (id) resolve(id);
      else
        reject(
          new Error(
            `create-chat exited ${code} without an ID. stderr: ${stderr.trim() || '(empty)'}`
          )
        );
    });
  });
}

function firstLine(s) {
  const line = String(s)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(line)) {
    return line;
  }
  if (/^[A-Za-z0-9._:-]{8,}$/.test(line)) return line;
  return null;
}

/** Pre-approved session (lib/permissions.js); explicit opts.allowAll wins. */
function resolveAllowAll(session, allowAll) {
  if (allowAll === true || allowAll === false) return allowAll;
  return require('./permissions').sessionAllowAll(session);
}

function extraDirArgs(session) {
  const dirs = [];
  const seen = new Set();
  for (const p of [session && session.result, session && session.plan]) {
    if (!p) continue;
    const dir = path.dirname(path.resolve(String(p)));
    if (seen.has(dir)) continue;
    seen.add(dir);
    dirs.push('--add-dir', dir);
  }
  return dirs;
}

function pathWithinParent(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Grok CLI 2.x [unified] does not trust `--add-dir` folders; trust the space
 * `results/` folder via `grok --trust` with cwd set to that directory only.
 * Legacy cursor-agent is unchanged (callers no-op when not unified).
 */
function resolveTrustedSpaceResultsDir(spaceHome) {
  if (!spaceHome) throw new Error('space home is required');
  let spaceReal;
  try {
    spaceReal = fs.realpathSync(spaceHome);
  } catch (_) {
    throw new Error(`space home is not accessible: ${spaceHome}`);
  }
  const resultsPath = path.join(spaceReal, 'results');
  try {
    fs.mkdirSync(resultsPath, { recursive: true, mode: 0o700 });
  } catch (_) {
    /* ignore */
  }
  let resultsReal;
  try {
    resultsReal = fs.realpathSync(resultsPath);
  } catch (_) {
    throw new Error(`space results directory is not accessible: ${resultsPath}`);
  }
  let resultsStat;
  try {
    resultsStat = fs.lstatSync(resultsReal);
  } catch (_) {
    throw new Error(`space results directory is not accessible: ${resultsPath}`);
  }
  if (!resultsStat.isDirectory()) {
    throw new Error('refusing to trust: path must be a directory named results');
  }
  const expected = path.join(spaceReal, 'results');
  if (resultsReal !== expected) {
    throw new Error(
      `refusing to trust space results: ${resultsPath} resolves outside the space (symlink escape)`
    );
  }
  if (path.basename(resultsReal) !== 'results') {
    throw new Error('refusing to trust: path must be the space results directory');
  }
  if (!pathWithinParent(spaceReal, resultsReal)) {
    throw new Error('refusing to trust: results directory is outside the space');
  }
  return resultsReal;
}

function markerPathInResultsDir(resultsDir) {
  const marker = path.join(resultsDir, GROK_UNIFIED_RESULTS_TRUST_MARKER);
  if (path.basename(marker) !== GROK_UNIFIED_RESULTS_TRUST_MARKER) {
    throw new Error('refusing to write trust marker outside results directory');
  }
  const rel = path.relative(path.resolve(resultsDir), path.resolve(marker));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('refusing to write trust marker outside results directory');
  }
  return marker;
}

function readUnifiedResultsTrustMarker(resultsDir) {
  let marker;
  try {
    marker = markerPathInResultsDir(resultsDir);
  } catch (_) {
    return null;
  }
  try {
    const st = fs.lstatSync(marker);
    if (st.isSymbolicLink()) return null;
    if (!st.isFile()) return null;
    const data = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (!data || data.workspacePath !== resultsDir) return null;
    return data;
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return null;
  }
}

function writeUnifiedResultsTrustMarker(resultsDir) {
  const marker = markerPathInResultsDir(resultsDir);
  try {
    const st = fs.lstatSync(marker);
    if (st.isSymbolicLink()) {
      throw new Error('refusing to follow symlink trust marker');
    }
    if (st.isFile()) return;
    throw new Error('trust marker path is not a regular file');
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  const payload = JSON.stringify(
    {
      trustedAt: new Date().toISOString(),
      workspacePath: resultsDir,
      trustMethod: 'grok-unified-cli-flag',
    },
    null,
    2
  );
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(marker, flags, 0o600);
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      if (readUnifiedResultsTrustMarker(resultsDir)) return;
      throw new Error('trust marker exists but is not valid');
    }
    if (err && (err.code === 'ELOOP' || err.code === 'ENOENT')) {
      throw new Error('refusing to write trust marker through symlink');
    }
    throw err;
  }
  try {
    fs.writeSync(fd, payload, null, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function ensureUnifiedSpaceResultsTrusted(opts = {}) {
  const envIn = opts.env || process.env;
  if (!launchIsUnifiedCursor(opts)) {
    return { ok: true, skipped: true, reason: 'legacy-cli' };
  }
  const spaceHome = opts.spaceHome != null ? opts.spaceHome : fleetDirFromEnv(envIn);
  let resultsDir;
  try {
    resultsDir = resolveTrustedSpaceResultsDir(spaceHome);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (readUnifiedResultsTrustMarker(resultsDir)) {
    return { ok: true, skipped: true, reason: 'already-trusted', resultsDir };
  }
  if (opts.dryRun) {
    const binPreview = resolveLaunchCursorBin(opts);
    return {
      ok: true,
      dryRun: true,
      resultsDir,
      wouldRun: { cwd: resultsDir, argv: ['--trust'], bin: binPreview },
    };
  }
  const spawnFn = opts.spawnSync || spawnSync;
  const bin = resolveLaunchCursorBin(opts);
  const env = { ...envIn, AGENTFLEET_CURSOR_BIN: bin };
  const r = spawnFn(bin, ['--trust'], {
    cwd: resultsDir,
    encoding: 'utf8',
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true,
  });
  if (r.error) {
    return { ok: false, error: r.error.message, resultsDir };
  }
  if (r.status !== 0) {
    const detail = `${r.stderr || ''}${r.stdout || ''}`.trim();
    return {
      ok: false,
      error: detail
        ? `grok --trust failed in space results: ${detail}`
        : `grok --trust failed in space results (exit ${r.status})`,
      resultsDir,
    };
  }
  try {
    writeUnifiedResultsTrustMarker(resultsDir);
  } catch (err) {
    return {
      ok: false,
      error: `trusted via CLI but could not write marker: ${err.message}`,
      resultsDir,
    };
  }
  return { ok: true, trusted: true, resultsDir };
}

function buildResumeArgs(session, { prompt, trust = true, allowAll = null, env = process.env } = {}) {
  const args = [];
  appendCursorChatIdArgs(args, session, env);
  if (session.model) args.push('--model', session.model);
  if (session.cwd) args.push('--workspace', session.cwd);
  args.push(...extraDirArgs(session));
  args.push(...require('./mcp').cursorMcpLaunchArgs(session));
  if (trust) args.push('--trust');
  if (resolveAllowAll(session, allowAll)) args.push('--force');
  if (typeof prompt === 'string' && prompt) args.push(prompt);
  return args;
}

function buildResumeCommand(session, opts = {}) {
  const bin = resolveCursorBin(opts.env);
  const args = buildResumeArgs(session, opts);
  return [bin, ...args];
}

function buildResumeCommandString(session, opts = {}) {
  return buildResumeCommand(session, opts).map(escapeShellArg).join(' ');
}

function buildPrintArgs(
  session,
  { prompt, mode, force = false, allowAll = null, outputFormat = 'text', trust = true, env = process.env } = {}
) {
  if (!prompt) throw new Error('prompt is required for a headless cursor run');
  const fmt = outputFormat || 'text';
  if (fmt !== 'text' && fmt !== 'json' && fmt !== 'stream-json') {
    throw new Error(`unsupported --output-format: ${fmt}`);
  }
  if (mode && mode !== 'ask' && mode !== 'plan') {
    throw new Error(`unsupported --mode: ${mode} (want ask or plan)`);
  }
  const args = ['-p', '--output-format', fmt];
  appendCursorChatIdArgs(args, session, env);
  if (session && session.model) args.push('--model', session.model);
  if (session && session.cwd) args.push('--workspace', session.cwd);
  args.push(...extraDirArgs(session));
  args.push(...require('./mcp').cursorMcpLaunchArgs(session));
  if (mode) args.push('--mode', mode);
  if (force || resolveAllowAll(session, allowAll)) args.push('--force');
  if (trust) args.push('--trust');
  args.push(String(prompt));
  return args;
}

function buildPrintCommand(session, opts = {}) {
  return [resolveCursorBin(opts.env), ...buildPrintArgs(session, opts)];
}

function buildPrintCommandString(session, opts = {}) {
  return buildPrintCommand(session, opts).map(escapeShellArg).join(' ');
}

function listLocalChats({ limit = 50, env = process.env } = {}) {
  const out = [];
  for (const root of cursorChatsRoots(env)) {
    if (!fs.existsSync(root)) continue;
    let hashes;
    try {
      hashes = fs.readdirSync(root);
    } catch (_) {
      continue;
    }
    for (const hash of hashes) {
      const hashDir = path.join(root, hash);
      let chatIds;
      try {
        if (!fs.statSync(hashDir).isDirectory()) continue;
        chatIds = fs.readdirSync(hashDir);
      } catch (_) {
        continue;
      }
      for (const chatId of chatIds) {
        const chatDir = path.join(hashDir, chatId);
        const metaPath = path.join(chatDir, 'meta.json');
        let meta = {};
        let mtime = 0;
        try {
          const st = fs.statSync(chatDir);
          mtime = st.mtimeMs;
          if (fs.existsSync(metaPath)) {
            meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          }
        } catch (_) {
          continue;
        }
        out.push({
          chatId,
          cwd: meta.cwd || meta.workspacePath || null,
          workspaceHash: hash,
          meta,
          mtime,
          path: chatDir,
        });
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

function workspaceHash(cwd) {
  return crypto.createHash('md5').update(path.resolve(cwd)).digest('hex');
}

function lsIsInteractiveOnly() {
  return true;
}

function spawnCursorInteractive(argv, { cwd, env = process.env } = {}) {
  const bin = resolveCursorBin(env);
  const child = spawn(bin, argv, {
    cwd: cwd || process.cwd(),
    stdio: 'inherit',
    env: env || process.env,
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ code, signal });
    });
  });
}

function cursorAvailable(env = process.env) {
  return Boolean(describeCursorBin(env).bin);
}

function parseCursorPrintOutput(stdout, opts = {}) {
  const usageLib = require('./usage');
  const format = String(opts.format || 'text').toLowerCase();
  const text = String(stdout == null ? '' : stdout);
  const out = {
    result: text,
    usage: null,
    model: opts.model != null ? String(opts.model) : null,
    sessionId: null,
    requestId: null,
    durationMs: null,
    raw: null,
    format,
  };
  if (format !== 'json' && format !== 'stream-json') {
    return out;
  }

  const events = [];
  const trimmed = text.trim();
  if (!trimmed) return out;

  if (format === 'json' || (trimmed.startsWith('{') && !trimmed.includes('\n{'))) {
    try {
      events.push(JSON.parse(trimmed));
    } catch (_) {
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t[0] !== '{') continue;
        try {
          events.push(JSON.parse(t));
        } catch (__) {
          /* skip */
        }
      }
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t[0] !== '{') continue;
      try {
        events.push(JSON.parse(t));
      } catch (_) {
        /* skip */
      }
    }
  }

  let resultText = null;
  let resultObj = null;
  let assistantPieces = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const type = String(ev.type || '').toLowerCase();
    const subtype = String(ev.subtype || '').toLowerCase();
    if (type === 'system' && (subtype === 'init' || subtype === 'initialized')) {
      if (ev.model) out.model = String(ev.model);
      if (ev.session_id) out.sessionId = String(ev.session_id);
      if (ev.sessionId) out.sessionId = String(ev.sessionId);
    }
    if (type === 'result' || ev.subtype === 'success' || ev.result != null) {
      if (type === 'result' || resultObj == null) {
        resultObj = ev;
        if (typeof ev.result === 'string') resultText = ev.result;
        else if (ev.result != null) resultText = String(ev.result);
        else if (typeof ev.message === 'string') resultText = ev.message;
      }
    }
    if (type === 'assistant') {
      const piece =
        typeof ev.message === 'string'
          ? ev.message
          : ev.message && typeof ev.message.content === 'string'
            ? ev.message.content
            : typeof ev.delta === 'string'
              ? ev.delta
              : null;
      if (piece) assistantPieces.push(piece);
    }
    if ((type === 'thinking' && subtype === 'delta') || type === 'text') {
      if (typeof ev.delta === 'string') assistantPieces.push(ev.delta);
    }
  }

  if (!resultText && assistantPieces.length) {
    resultText = assistantPieces.join('');
  }

  if (resultObj) {
    out.raw = resultObj;
    if (resultObj.session_id) out.sessionId = String(resultObj.session_id);
    if (resultObj.sessionId) out.sessionId = String(resultObj.sessionId);
    if (resultObj.request_id) out.requestId = String(resultObj.request_id);
    if (resultObj.requestId) out.requestId = String(resultObj.requestId);
    if (resultObj.duration_ms != null) out.durationMs = Number(resultObj.duration_ms);
    if (resultObj.durationMs != null) out.durationMs = Number(resultObj.durationMs);
    if (resultObj.model) out.model = String(resultObj.model);
    if (!out.model && resultObj.usage && resultObj.usage.model) {
      out.model = String(resultObj.usage.model);
    }
    if (!out.model && resultObj.message && resultObj.message.model) {
      out.model = String(resultObj.message.model);
    }
    if (resultObj.usage && typeof resultObj.usage === 'object') {
      out.usage = usageLib.normalizeCursorUsage(resultObj.usage, {
        source: 'cursor-result',
        model: out.model,
        durationMs: out.durationMs,
        requestId: out.requestId,
      });
    }
  }

  if (resultText != null) out.result = resultText;
  else if (events.length && format !== 'text') {
    out.result = text;
  }
  return out;
}

function clearCursorSessionStartPatch(session, exitCode) {
  if (!session || session.cursorSessionStart !== true) return null;
  if (exitCode !== 0 && exitCode != null) return null;
  return { cursorSessionStart: false };
}

module.exports = {
  resolveCursorBin,
  describeCursorBin,
  agentBinaryIsCursor,
  probeCursorBinary,
  clearCursorBinaryProfileCache,
  isUnifiedCursorCli,
  cursorHome,
  grokAgentHostHome,
  cursorProjectRoots,
  cursorChatsRoots,
  sessionNeedsCursorStart,
  appendCursorChatIdArgs,
  createChat,
  extraDirArgs,
  GROK_UNIFIED_RESULTS_TRUST_MARKER,
  resolveTrustedSpaceResultsDir,
  ensureUnifiedSpaceResultsTrusted,
  buildResumeArgs,
  buildResumeCommand,
  buildResumeCommandString,
  buildPrintArgs,
  buildPrintCommand,
  buildPrintCommandString,
  listLocalChats,
  workspaceHash,
  lsIsInteractiveOnly,
  spawnCursorInteractive,
  cursorAvailable,
  firstLine,
  parseCursorPrintOutput,
  clearCursorSessionStartPatch,
};