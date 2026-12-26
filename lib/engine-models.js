'use strict';

/**
 * Model lists and model checks per engine (spec section 6).
 *
 * listModels(engine) -> { source: 'live'|'cache'|'builtin', models: [{ id, name, note }], message? }
 * checkModel(engine, id) -> { ok, message, checked, suggestion?, warning? }
 *
 * Lists come from the engine (`cursor-agent models`, `opencode models`), cached
 * for 24 h at the machine level (`~/.agentfleet/cache/models-<engine>.json`).
 * Copilot has no list command: a short curated list plus one cheap probe run;
 * a passing probe is kept for 7 days in `~/.agentfleet/cache/model-checks.json`.
 * Recipes never supply the list.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn: defaultSpawn } = require('child_process');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CURSOR_LIST_TIMEOUT_MS = 8000;
const COPILOT_PROBE_TIMEOUT_MS = 60000;
// Each Copilot probe costs a premium request, so a passing one is remembered for a week.
const MODEL_CHECK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MODEL_CHECKS_FILE = 'model-checks.json';

/**
 * Built-in lists when the engine cannot be asked. Cursor and OpenCode list
 * their own models, so offline only `auto` is known to work there. Copilot
 * ids are dotted (`claude-opus-5.5`); Cursor ids are dashed
 * (`claude-opus-5-5-high`) and only come from `cursor-agent models`.
 */
const BUILTIN_MODELS = Object.freeze({
  cursor: Object.freeze(['auto']),
  copilot: Object.freeze(['auto', 'claude-opus-5.5', 'claude-sonnet-5.5', 'claude-opus-4.6', 'gpt-5.2']),
  opencode: Object.freeze(['auto']),
});

/** Engines that can print their own model list. */
const LISTING_ENGINES = new Set(['cursor', 'opencode']);

const FRIENDLY_NAMES = Object.freeze({
  auto: 'Auto',
  'claude-opus-5.5': 'Claude Opus 5.5',
  'claude-sonnet-5.5': 'Claude Sonnet 5.5',
  'claude-opus-4.6': 'Claude Opus 4.6',
  'gpt-5.2': 'GPT-5.2',
});

const ENGINE_LABELS = Object.freeze({ cursor: 'Cursor', copilot: 'Copilot', opencode: 'OpenCode' });

const probeCache = new Map();

function friendlyNameFor(id) {
  return FRIENDLY_NAMES[id] || id;
}

function engineLabel(engine) {
  return ENGINE_LABELS[engine] || engine;
}

function normEngine(engine) {
  return String(engine || 'cursor').trim().toLowerCase();
}

/**
 * Machine-level cache dir. A space home (`…/.agentfleet/spaces/<name>`) maps
 * back to its fleet root so every space shares one model list.
 */
function cacheHome(env = process.env) {
  const explicit = env.AGENTFLEET_HOME && String(env.AGENTFLEET_HOME).trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (path.basename(path.dirname(resolved)) === 'spaces') return path.dirname(path.dirname(resolved));
    return resolved;
  }
  const home = (env.HOME && String(env.HOME).trim()) || os.homedir();
  return path.join(home, '.agentfleet');
}

function cachePath(engine, env = process.env) {
  return path.join(cacheHome(env), 'cache', `models-${normEngine(engine)}.json`);
}

function readCache(engine, env = process.env) {
  try {
    const p = cachePath(engine, env);
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || !Array.isArray(raw.models) || !raw.models.length) return null;
    const age = Date.now() - Number(raw.fetchedAt || 0);
    return { ...raw, stale: !(age >= 0 && age <= CACHE_TTL_MS) };
  } catch (_) {
    return null;
  }
}

function writeCache(engine, models, env = process.env) {
  try {
    const p = cachePath(engine, env);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    fs.writeFileSync(p, JSON.stringify({ fetchedAt: Date.now(), models }, null, 2) + '\n', 'utf8');
  } catch (_) {
    /* best-effort */
  }
}

function modelChecksPath(env = process.env) {
  return path.join(cacheHome(env), 'cache', MODEL_CHECKS_FILE);
}

function readModelChecks(env = process.env) {
  try {
    const raw = JSON.parse(fs.readFileSync(modelChecksPath(env), 'utf8'));
    return raw && typeof raw.checks === 'object' && raw.checks && !Array.isArray(raw.checks) ? raw.checks : {};
  } catch (_) {
    return {};
  }
}

/** A passing check saved within MODEL_CHECK_TTL_MS, else null. */
function readModelCheck(engine, id, env = process.env, now = Date.now()) {
  const hit = readModelChecks(env)[`${normEngine(engine)}:${id}`];
  if (!hit || !hit.ok) return null;
  const age = now - Number(hit.checkedAt || 0);
  return age >= 0 && age <= MODEL_CHECK_TTL_MS ? hit : null;
}

/** Save a passing check (only passes are saved); expired entries are dropped. */
function writeModelCheck(engine, id, env = process.env, now = Date.now()) {
  try {
    const checks = {};
    for (const [k, v] of Object.entries(readModelChecks(env))) {
      const age = now - Number((v && v.checkedAt) || 0);
      if (v && v.ok && age >= 0 && age <= MODEL_CHECK_TTL_MS) checks[k] = v;
    }
    checks[`${normEngine(engine)}:${id}`] = { ok: true, checkedAt: now };
    const p = modelChecksPath(env);
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ checks }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, p);
  } catch (_) {
    /* best-effort */
  }
}

function stripZw(s) {
  return String(s || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

// Some CLIs color their output; ids never contain escape codes.
function stripAnsi(s) {
  return String(s || '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
}

/**
 * Parse `cursor-agent models` / `--list-models` output.
 * Lines: `<id> - <Readable Name>` with optional `(current, default)` / `(default)`.
 */
function parseCursorModelsOutput(text) {
  const models = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = stripAnsi(stripZw(rawLine)).trim();
    if (!line) continue;
    if (/^available models/i.test(line)) continue;
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      let rest = bullet[1].trim();
      let isDefault = false;
      const marker = rest.match(/\s*\(([^)]*)\)\s*$/);
      if (marker) {
        const flags = marker[1].toLowerCase();
        if (/\bdefault\b/.test(flags)) isDefault = true;
        rest = rest.slice(0, marker.index).trim();
      }
      const id = rest.split(/\s+/)[0];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({
        id,
        name: friendlyNameFor(id),
        note: isDefault ? 'default' : undefined,
        isDefault,
        isCurrent: false,
      });
      continue;
    }
    const m = line.match(/^(\S+)\s+-\s+(.+)$/);
    if (!m) continue;
    const id = m[1].trim();
    let name = m[2].trim();
    let isDefault = false;
    let isCurrent = false;
    const marker = name.match(/\s*\(([^)]*)\)\s*$/);
    if (marker) {
      const flags = marker[1].toLowerCase();
      if (/\bdefault\b/.test(flags)) isDefault = true;
      if (/\bcurrent\b/.test(flags)) isCurrent = true;
      if (isDefault || isCurrent) name = name.slice(0, marker.index).trim();
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      name: name || friendlyNameFor(id),
      note: isDefault ? 'default' : isCurrent ? 'current' : undefined,
      isDefault,
      isCurrent,
    });
  }
  return models;
}

/** `opencode models`: one `provider/model` id per line (or Cursor-style lines). */
function parseOpencodeModelsOutput(text) {
  const dashed = parseCursorModelsOutput(text);
  if (dashed.length) return dashed;
  const models = [];
  const seen = new Set();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = stripAnsi(stripZw(rawLine)).trim();
    if (!/^[A-Za-z0-9._:@+-]+\/[A-Za-z0-9._:@+/-]+$/.test(line) || seen.has(line)) continue;
    seen.add(line);
    models.push({ id: line, name: line });
  }
  return models;
}

function builtinModels(engine) {
  const ids = BUILTIN_MODELS[normEngine(engine)] || ['auto'];
  return ids.map((id) => ({ id, name: friendlyNameFor(id), note: 'built-in' }));
}

function runCapture(spawnImpl, cmdline, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || CURSOR_LIST_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      child = spawnImpl(cmdline, args, { stdio: ['ignore', 'pipe', 'pipe'], env: opts.env || process.env });
    } catch (err) {
      finish({ ok: false, code: null, stdout: '', stderr: err.message, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    if (child.stdout) child.stdout.on('data', (d) => (stdout += String(d)));
    if (child.stderr) child.stderr.on('data', (d) => (stderr += String(d)));
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch (_) {
        /* ignore */
      }
      const hard = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch (_) {
          /* ignore */
        }
      }, 500);
      if (hard.unref) hard.unref();
      finish({ ok: false, code: null, stdout, stderr, timedOut: true });
    }, timeoutMs);
    if (timer.unref) timer.unref();
    child.on('error', (err) => {
      clearTimeout(timer);
      finish({ ok: false, code: null, stdout, stderr: err.message, timedOut: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, code, stdout, stderr, timedOut: false });
    });
  });
}

function isHermetic(env = process.env) {
  return env.AGENTFLEET_TEST_HERMETIC === '1' || env.AGENTFLEET_TEST === '1';
}

/** Never start a real engine from a test run unless the test injected spawn. */
function liveAllowed(opts, env) {
  return typeof opts.spawn === 'function' || !isHermetic(env);
}

function modelCheckDisabled(env = process.env) {
  return env.AFLT_NO_MODEL_CHECK === '1' || env.AFLT_WIZARD_NO_MODEL_CHECK === '1';
}

const UNREACHABLE = {
  cursor: "Couldn't reach cursor-agent; only Auto is known to work.",
  opencode: "Couldn't reach opencode; only Auto is known to work.",
};

async function listFromEngine(engine, opts = {}) {
  const env = opts.env || process.env;
  const fresh = !opts.refresh ? readCache(engine, env) : null;
  if (fresh && !fresh.stale) return { source: 'cache', models: fresh.models, fetchedAt: fresh.fetchedAt };

  if (liveAllowed(opts, env)) {
    const spawnImpl = opts.spawn || defaultSpawn;
    const timeoutMs = opts.timeoutMs || CURSOR_LIST_TIMEOUT_MS;
    let parsed = [];
    if (engine === 'cursor') {
      const bin = env.AGENTFLEET_CURSOR_BIN || 'cursor-agent';
      let res = await runCapture(spawnImpl, bin, ['models'], { timeoutMs, env });
      parsed = parseCursorModelsOutput(res.stdout);
      if (!parsed.length) {
        res = await runCapture(spawnImpl, bin, ['--list-models'], { timeoutMs, env });
        parsed = parseCursorModelsOutput(res.stdout);
      }
    } else {
      const bin = env.AGENTFLEET_OPENCODE_BIN || 'opencode';
      const res = await runCapture(spawnImpl, bin, ['models'], { timeoutMs, env });
      parsed = parseOpencodeModelsOutput(res.stdout);
    }
    if (parsed.length) {
      writeCache(engine, parsed, env);
      return { source: 'live', models: parsed };
    }
  }

  const cached = readCache(engine, env);
  if (cached) return { source: 'cache', models: cached.models, fetchedAt: cached.fetchedAt, stale: cached.stale };
  return { source: 'builtin', models: builtinModels(engine), message: UNREACHABLE[engine] };
}

/**
 * listModels(engine, opts) -> { source, models: [{ id, name, note }], message? }
 * opts: spawn (test seam), env, timeoutMs, refresh (skip a fresh cache).
 */
async function listModels(engine, opts = {}) {
  const eng = normEngine(engine);
  if (LISTING_ENGINES.has(eng)) return listFromEngine(eng, opts);
  return { source: 'builtin', models: builtinModels(eng) };
}

/**
 * Where a model list came from, in plain words, for the model pickers.
 * `builtin` is aflt's own short list, used when the engine could not be asked
 * (Copilot has no list command, so its known list is not a failure).
 * @param {string} engine
 * @param {{ source?: string, stale?: boolean }|null|undefined} list a listModels result
 */
function describeModelList(engine, list) {
  if (!list) return 'listing models…';
  const eng = normEngine(engine);
  const label = engineLabel(eng);
  if (list.source === 'live') return `live list from ${label}`;
  if (list.source === 'cache') return list.stale ? `saved ${label} list (couldn't refresh it)` : `saved ${label} list (refreshed daily)`;
  if (!LISTING_ENGINES.has(eng)) return `known ${label} models`;
  return `built-in list (couldn't ask ${label} for its models)`;
}

/** Lower case, letters and digits only: "Opus 5.5 high" -> "opus55high". */
function normalizeLoose(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/** Loose filter across id and name. Empty query -> all models. */
function filterModelsLoose(models, query) {
  const q = normalizeLoose(query);
  if (!q) return [...(models || [])];
  return (models || []).filter((m) => normalizeLoose(m.id).includes(q) || normalizeLoose(m.name).includes(q));
}

/** Closest listed model for a typed id (e.g. a Copilot id typed for Cursor), else null. */
function suggestModel(models, id) {
  const q = normalizeLoose(id);
  if (!q) return null;
  const list = (models || []).filter((m) => m && m.id && m.id !== 'auto');
  const exact = list.find((m) => normalizeLoose(m.id) === q || normalizeLoose(m.name) === q);
  if (exact) return exact;
  const hits = filterModelsLoose(list, id);
  if (!hits.length) return null;
  return hits.slice().sort((a, b) => {
    if (Boolean(b.isDefault) !== Boolean(a.isDefault)) return b.isDefault ? 1 : -1;
    return normalizeLoose(a.id).length - normalizeLoose(b.id).length;
  })[0];
}

function notListedResult(engine, id, models) {
  const hit = suggestModel(models, id);
  const base = `${id} isn't a ${engineLabel(engine)} model.`;
  return {
    ok: false,
    checked: true,
    message: hit ? `${base} Did you mean ${hit.id}?` : `${base} See: aflt models --engine ${engine}`,
    suggestion: hit ? hit.id : null,
  };
}

/**
 * Synchronous check from what is already known (the cached list, earlier
 * probes in this process). Never starts a process. Used by recipe/wizard
 * validation; `checkModel` is the full check before saving.
 */
function checkModelSync(engine, id, opts = {}) {
  const eng = normEngine(engine);
  const modelId = String(id || '').trim();
  if (!modelId) return { ok: false, message: 'model is required', checked: false };
  if (modelId === 'auto') return { ok: true, message: 'default', checked: false };
  const env = opts.env || process.env;
  if (opts.skipCheck || modelCheckDisabled(env)) return { ok: true, message: 'check skipped', checked: false };
  if (LISTING_ENGINES.has(eng)) {
    const cached = readCache(eng, env);
    if (!cached) return { ok: true, message: 'not checked yet', checked: false };
    if (cached.models.some((m) => m.id === modelId)) return { ok: true, message: 'listed', checked: true };
    return notListedResult(eng, modelId, cached.models);
  }
  const probed = probeCache.get(`${eng}:${modelId}`);
  if (probed) return { ...probed, checked: true };
  if (eng === 'copilot' && readModelCheck(eng, modelId, env)) return { ok: true, message: 'ok', checked: true, cached: true };
  return { ok: true, message: 'not checked yet', checked: false };
}

async function probeCopilot(modelId, opts, env) {
  const spawnImpl = opts.spawn || defaultSpawn;
  const bin = env.AGENTFLEET_COPILOT_BIN || 'copilot';
  const timeoutMs = opts.timeoutMs || COPILOT_PROBE_TIMEOUT_MS;
  const help = await runCapture(spawnImpl, bin, ['--help'], { timeoutMs: 5000, env });
  const helpText = `${help.stdout || ''}\n${help.stderr || ''}`;
  const args = ['--model', modelId, '-p', 'ping'];
  if (/--max-turns\b/.test(helpText)) args.push('--max-turns', '1');
  if (/--silent\b/.test(helpText)) args.push('--silent');
  const res = await runCapture(spawnImpl, bin, args, { timeoutMs, env });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const unavailable = combined.match(/Model\s+\\?"([^"\\]+)\\?"\s+is not available/i);
  if (unavailable) {
    return {
      ok: false,
      checked: true,
      message: `Copilot says ${unavailable[1]} isn't available on your plan. Pick another.`,
    };
  }
  // A slow answer says nothing about the model (a cold Copilot often needs a retry).
  if (res.timedOut) {
    return {
      ok: true,
      checked: false,
      warning: true,
      timedOut: true,
      message: `Copilot was slow to answer; continuing with ${modelId} unchecked.`,
    };
  }
  if (!res.ok) {
    const last = combined.trim().split('\n').pop() || 'model check failed';
    return { ok: false, checked: true, message: `Couldn't check ${modelId} with Copilot: ${last.slice(0, 200)}` };
  }
  return { ok: true, checked: true, message: 'ok' };
}

/**
 * checkModel(engine, id, opts) -> { ok, message, checked, suggestion?, warning? }
 * Cursor / OpenCode: the id must be in the engine's list. Copilot: one probe
 * run (cached per process; a pass is also saved on disk for MODEL_CHECK_TTL_MS).
 * A probe that times out is `{ ok: true, checked: false, warning: true }`:
 * callers continue and show `message` as a warning; it is never cached.
 * `auto` is always ok. Under a test run the check never starts a real engine
 * unless `opts.spawn` is injected; it then uses only the cache.
 */
async function checkModel(engine, id, opts = {}) {
  const eng = normEngine(engine);
  const modelId = String(id || '').trim();
  if (!modelId) return { ok: false, message: 'model is required', checked: false };
  if (modelId === 'auto') return { ok: true, message: 'default', checked: false };
  const env = opts.env || process.env;
  if (opts.skipCheck || modelCheckDisabled(env)) return { ok: true, message: 'check skipped', checked: false };

  if (LISTING_ENGINES.has(eng)) {
    const listed = await listModels(eng, opts);
    if (listed.source === 'builtin') {
      if (!liveAllowed(opts, env)) return { ok: true, message: 'check skipped', checked: false };
      return {
        ok: false,
        checked: false,
        message: `${listed.message} Use --no-check to save ${modelId} anyway.`,
      };
    }
    if (listed.models.some((m) => m.id === modelId)) return { ok: true, message: 'listed', checked: true };
    return notListedResult(eng, modelId, listed.models);
  }

  if (eng !== 'copilot') return { ok: true, message: 'not checked', checked: false };
  const cacheKey = `${eng}:${modelId}`;
  if (probeCache.has(cacheKey)) return { ...probeCache.get(cacheKey), checked: true };
  if (readModelCheck(eng, modelId, env)) {
    const saved = { ok: true, checked: true, message: 'ok' };
    probeCache.set(cacheKey, saved);
    return { ...saved, cached: true };
  }
  if (!liveAllowed(opts, env)) return { ok: true, message: 'check skipped', checked: false };
  const result = await probeCopilot(modelId, opts, env);
  if (result.timedOut) return result;
  probeCache.set(cacheKey, result);
  if (result.ok && result.checked) writeModelCheck(eng, modelId, env);
  return result;
}

function clearProbeCache() {
  probeCache.clear();
}

module.exports = {
  listModels,
  describeModelList,
  checkModel,
  checkModelSync,
  parseCursorModelsOutput,
  parseOpencodeModelsOutput,
  filterModelsLoose,
  suggestModel,
  normalizeLoose,
  builtinModels,
  readCache,
  writeCache,
  cachePath,
  cacheHome,
  modelChecksPath,
  readModelCheck,
  writeModelCheck,
  clearProbeCache,
  friendlyNameFor,
  engineLabel,
  BUILTIN_MODELS,
  FRIENDLY_NAMES,
  CACHE_TTL_MS,
  CURSOR_LIST_TIMEOUT_MS,
  COPILOT_PROBE_TIMEOUT_MS,
  MODEL_CHECK_TTL_MS,
};
