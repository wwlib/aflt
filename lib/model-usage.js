'use strict';

/**
 * Model usage across every fleet home (`aflt usage`, issue #68).
 *
 * Read-only: loads each home's sessions.json and runs/<id>/turns.jsonl, never
 * writes, takes no locks. One record per recorded turn that is not already
 * covered by a headless run's usage (usage.coveredTurnIndexes), so a headless
 * run plus the engine-log turns that describe the same work count once.
 *
 * Classification is an approximate name heuristic: only engine `cursor` runs
 * can count against Cursor's "Other Models" quota; a Cursor model whose name
 * matches a non-Cursor vendor/family pattern is `cursor-other`, Cursor's own
 * models (Composer, Auto) are `cursor-own`, and anything else (including an
 * unrecorded model) is `cursor-unclassified`. Copilot / OpenCode runs are
 * `other-backend` and never added to the Cursor Other Models subtotal.
 * Patterns can be extended or replaced with config.json `usage`.
 */

const fs = require('fs');
const path = require('path');
const util = require('./util');
const registry = require('./registry');
const turnsLib = require('./turns');
const usageLib = require('./usage');
const spaceLib = require('./space');

/** Report label for sessions that live directly in the fleet root (not a space). */
const FLEET_ROOT_LABEL = '(fleet root)';
/** Report label for a home set from outside (AGENTFLEET_HOME) that is neither. */
const EXTERNAL_HOME_LABEL = '(external home)';
/**
 * Hidden deprecated `--space` aliases, kept for scripts. A named space with the
 * same name always wins (a space called "default" is a normal space).
 */
const FLEET_ROOT_ALIASES = Object.freeze(['root', 'default', '(default)']);
const EXTERNAL_HOME_ALIASES = Object.freeze(['(AGENTFLEET_HOME)']);
const NO_PROJECT = '(no project)';
const UNRECORDED_MODEL = '(unrecorded)';

const DEFAULT_CURSOR_OWN_MODELS = Object.freeze(['composer', 'auto', 'cursor-small', 'cursor']);
const DEFAULT_OTHER_MODELS = Object.freeze([
  'claude',
  'anthropic',
  'opus',
  'sonnet',
  'haiku',
  'gpt',
  'codex',
  'openai',
  'o1',
  'o3',
  'o4',
  'gemini',
  'grok',
  'xai',
  'deepseek',
  'kimi',
  'llama',
  'qwen',
  'mistral',
  'glm',
  'minimax',
]);

const CLASSES = Object.freeze({
  cursorOther: 'cursor-other',
  cursorOwn: 'cursor-own',
  cursorUnclassified: 'cursor-unclassified',
  otherBackend: 'other-backend',
});

/** Report `classes` key per class id, in display order. */
const CLASS_KEYS = Object.freeze({
  'cursor-other': 'cursorOther',
  'cursor-own': 'cursorOwn',
  'cursor-unclassified': 'cursorUnclassified',
  'other-backend': 'otherBackends',
});

const GROUP_BY = Object.freeze(['project', 'bot', 'model']);

const HEURISTIC_NOTE =
  'Classes come from an approximate model-name heuristic (only engine cursor runs can count against ' +
  'Cursor Other Models); edit it with config.json "usage" {cursorOwnModels, otherModels, mode}. ' +
  'See docs/reference/model-usage.md.';

const RUN_NOTE =
  'A run is one recorded turn (runs/<id>/turns.jsonl) that is not already covered by a headless run ' +
  'on the same chat; tokens are summed over runs that recorded them (null = unknown, never 0).';

// ---------------------------------------------------------------------------
// Homes
// ---------------------------------------------------------------------------

function realOrResolved(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(p);
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (_) {
    return false;
  }
}

/**
 * Every fleet home to report on: the fleet root (`(fleet root)`), each named
 * space under its `spaces/`, and a home set from outside (AGENTFLEET_HOME) that
 * is neither (`(external home)`). De-duplicated by resolved path; missing dirs
 * skipped.
 *
 * @param {{ env?: object, fleetRoot?: string }} [opts]
 * @returns {{ space: string, home: string }[]}
 */
function listUsageHomes(opts = {}) {
  const env = opts.env || process.env;
  const homeDir = util.envNonEmpty(env, 'HOME') || util.homeDir();
  const root = opts.fleetRoot || path.join(homeDir, '.agentfleet');
  const out = [];
  const seen = new Set();
  const add = (space, home) => {
    if (!isDir(home)) return;
    const key = realOrResolved(home);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ space, home });
  };
  add(FLEET_ROOT_LABEL, root);
  for (const s of spaceLib.listNamedSpaceDirs({ spacesRoot: path.join(root, 'spaces') })) {
    add(s.name, s.path);
  }
  const explicit = util.envNonEmpty(env, 'AGENTFLEET_HOME');
  if (explicit) add(EXTERNAL_HOME_LABEL, path.resolve(util.expandUserPath(explicit)));
  return out;
}

/**
 * Narrow homes to one `--space` value. `(fleet root)` and `root` are the fleet
 * root; `(external home)` is a home set from outside. A named space always wins
 * its own name. Hidden deprecated aliases for scripts: `default` and `(default)`
 * (fleet root, only when no named space has that name) and `(AGENTFLEET_HOME)`
 * (external home). Throws on an unknown space.
 *
 * @param {{ space: string, home: string }[]} homes
 * @param {string|null} value
 */
function filterHomesBySpace(homes, value) {
  if (value == null) return homes;
  const want = String(value).trim();
  if (!want) {
    const err = new Error('--space needs a value (a space name, or "(fleet root)" for the fleet root)');
    err.code = 'USAGE_BAD_SPACE';
    throw err;
  }
  let hit = homes.filter((h) => h.space === want);
  if (!hit.length && FLEET_ROOT_ALIASES.includes(want)) {
    hit = homes.filter((h) => h.space === FLEET_ROOT_LABEL);
  }
  if (!hit.length && EXTERNAL_HOME_ALIASES.includes(want)) {
    hit = homes.filter((h) => h.space === EXTERNAL_HOME_LABEL);
  }
  if (!hit.length) {
    const known = homes.map((h) => h.space);
    const err = new Error(
      `unknown space: ${want} (known: ${known.length ? known.join(', ') : 'none'})`
    );
    err.code = 'USAGE_UNKNOWN_SPACE';
    err.spaces = known;
    throw err;
  }
  return hit;
}

// ---------------------------------------------------------------------------
// --since
// ---------------------------------------------------------------------------

const DURATION_UNITS_MS = Object.freeze({
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
});

/**
 * Parse `--since`: a relative duration (30m, 12h, 7d, 2w) back from `now`, a
 * plain YYYY-MM-DD (local midnight), or an ISO timestamp.
 *
 * @param {string} value
 * @param {Date|number} [now]
 * @returns {Date}
 */
function parseSince(value, now = Date.now()) {
  const s = value == null ? '' : String(value).trim();
  const bad = () =>
    new Error(
      `invalid --since value: ${JSON.stringify(s)} ` +
        '(want a duration like 30m, 12h, 7d, 2w, a date YYYY-MM-DD, or an ISO timestamp)'
    );
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const rel = /^(\d+(?:\.\d+)?)\s*([mhdw])$/i.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    if (!Number.isFinite(n) || !Number.isFinite(nowMs)) throw bad();
    return new Date(nowMs - n * DURATION_UNITS_MS[rel[2].toLowerCase()]);
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (day) {
    const [y, m, d] = [Number(day[1]), Number(day[2]), Number(day[3])];
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) throw bad();
    return dt;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return new Date(ms);
  }
  throw bad();
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** Lowercase, non-alphanumerics → '-', split into tokens. */
function modelTokens(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .split('-')
    .filter(Boolean);
}

/**
 * True when `pattern` matches the model tokens: its tokens appear in a row,
 * each equal to a model token except the last, which may be a prefix
 * ("gpt" matches gpt-5.1-codex and gpt5; "o3" matches o3-mini, not foo3).
 */
function patternMatches(tokens, pattern) {
  const pat = modelTokens(pattern);
  if (!pat.length || pat.length > tokens.length) return false;
  for (let i = 0; i + pat.length <= tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < pat.length; j++) {
      const t = tokens[i + j];
      const p = pat[j];
      if (j === pat.length - 1 ? !t.startsWith(p) : t !== p) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function cleanPatternList(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const s = v.trim().toLowerCase();
    if (s && modelTokens(s).length && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Read the raw `usage` object from `<home>/config.json` (default fleetDir()).
 * Missing, unreadable or malformed config yields null; never throws.
 *
 * @param {{ home?: string }} [opts]
 * @returns {object|null}
 */
function loadUsageConfig(opts = {}) {
  const home = opts.home || util.fleetDir();
  try {
    const raw = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    const data = JSON.parse(raw);
    const u = data && typeof data === 'object' && !Array.isArray(data) ? data.usage : null;
    return u && typeof u === 'object' && !Array.isArray(u) ? u : null;
  } catch (_) {
    return null;
  }
}

/**
 * Effective classifier lists. `mode: "extend"` (default) adds config lists to
 * the built-in defaults; `"replace"` swaps each list the config provides.
 * Non-string / empty entries are ignored.
 *
 * @param {object|null} [raw] config.json `usage` value
 * @returns {{ cursorOwnModels: string[], otherModels: string[], mode: 'extend'|'replace' }}
 */
function resolveClassifierConfig(raw) {
  const cfg = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mode = cfg.mode === 'replace' ? 'replace' : 'extend';
  const merge = (defaults, extra) => {
    const list = cleanPatternList(extra);
    if (!list) return defaults.slice();
    if (mode === 'replace') return list;
    return defaults.concat(list.filter((p) => !defaults.includes(p)));
  };
  return {
    cursorOwnModels: merge(DEFAULT_CURSOR_OWN_MODELS, cfg.cursorOwnModels),
    otherModels: merge(DEFAULT_OTHER_MODELS, cfg.otherModels),
    mode,
  };
}

/**
 * Classify one run's model. Cursor's own patterns are checked first.
 *
 * @param {{ engine?: string|null, model?: string|null }} input
 * @param {{ cursorOwnModels: string[], otherModels: string[] }} [cfg]
 * @returns {{ class: string, marker: string }}
 */
function classifyModel(input, cfg = resolveClassifierConfig(null)) {
  const engine = String((input && input.engine) || 'cursor').trim().toLowerCase() || 'cursor';
  if (engine !== 'cursor') return { class: CLASSES.otherBackend, marker: engine };
  const tokens = modelTokens(input && input.model);
  if (!tokens.length) return { class: CLASSES.cursorUnclassified, marker: '?' };
  if ((cfg.cursorOwnModels || []).some((p) => patternMatches(tokens, p))) {
    return { class: CLASSES.cursorOwn, marker: 'own' };
  }
  if ((cfg.otherModels || []).some((p) => patternMatches(tokens, p))) {
    return { class: CLASSES.cursorOther, marker: 'OTHER' };
  }
  return { class: CLASSES.cursorUnclassified, marker: '?' };
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

function numOrNull(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Token fields of one turn's usage; every field null when nothing was recorded. */
function tokensOfUsage(u) {
  if (!u || typeof u !== 'object') return { prompt: null, response: null, total: null, accuracy: null };
  const prompt = numOrNull(u.totalInput);
  const response = numOrNull(u.outputTokens);
  let total = numOrNull(u.totalTokens);
  if (total == null && (prompt != null || response != null)) total = (prompt || 0) + (response || 0);
  return { prompt, response, total, accuracy: total == null ? null : u.accuracy || null };
}

function stringOrNull(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

/**
 * Flat usage records across homes (one per non-covered turn), filtered by
 * space / project / since. Never writes.
 *
 * @param {{
 *   env?: object, fleetRoot?: string, homes?: {space:string,home:string}[],
 *   space?: string|null, project?: string|null, since?: Date|null,
 *   classifier?: object, warnings?: object[], spaceStats?: object[]
 * }} [opts]
 * @returns {object[]}
 */
function collectUsageRecords(opts = {}) {
  const cfg = opts.classifier || resolveClassifierConfig(null);
  const warnings = Array.isArray(opts.warnings) ? opts.warnings : [];
  const homes = filterHomesBySpace(opts.homes || listUsageHomes(opts), opts.space == null ? null : opts.space);
  const projectWant = opts.project != null ? String(opts.project).trim().toLowerCase() : null;
  const sinceMs = opts.since instanceof Date ? opts.since.getTime() : null;
  const records = [];
  for (const { space, home } of homes) {
    let sessions;
    try {
      sessions = registry.loadFromHome(home).sessions;
    } catch (err) {
      warnings.push({ space, home, message: `skipped: ${err.message || err}` });
      continue;
    }
    const stat = { space, home, sessions: sessions.length, runs: 0 };
    if (Array.isArray(opts.spaceStats)) opts.spaceStats.push(stat);
    for (const s of sessions) {
      if (!s || !s.id) continue;
      const project = stringOrNull(s.project) || NO_PROJECT;
      if (projectWant != null && project.toLowerCase() !== projectWant) continue;
      let list;
      try {
        list = turnsLib.readTurns(s.id, { home });
      } catch (err) {
        warnings.push({ space, home, sessionId: s.id, message: `turns unreadable: ${err.message || err}` });
        continue;
      }
      if (!list.length) continue;
      const covered = usageLib.coveredTurnIndexes(list);
      list.forEach((t, i) => {
        if (!t || covered.has(i)) return;
        const atMs = Date.parse(t.at);
        if (sinceMs != null && !(Number.isFinite(atMs) && atMs >= sinceMs)) return;
        const u = t.usage && typeof t.usage === 'object' ? t.usage : null;
        const turnModel = stringOrNull(u && u.model);
        const sessionModel = stringOrNull(s.model);
        const model = turnModel || sessionModel;
        const engine = stringOrNull(t.engine) || stringOrNull(s.engine) || 'cursor';
        const cls = classifyModel({ engine, model }, cfg);
        records.push({
          space,
          project,
          bot: stringOrNull(s.title) || s.id,
          sessionId: s.id,
          engine,
          model,
          modelSource: turnModel ? 'turn' : sessionModel ? 'session' : null,
          class: cls.class,
          marker: cls.marker,
          at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : stringOrNull(t.at),
          source: stringOrNull(t.source),
          tokens: tokensOfUsage(u),
          durationMs: numOrNull(u && u.durationMs),
        });
        stat.runs++;
      });
    }
  }
  return unifyModelNames(records, cfg);
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function newStats() {
  return {
    runs: 0,
    knownRuns: 0,
    unknownRuns: 0,
    estimatedRuns: 0,
    tokens: { prompt: null, response: null, total: null },
    durationMs: null,
    durationKnownRuns: 0,
    firstAt: null,
    lastAt: null,
  };
}

function addNullable(a, b) {
  if (b == null) return a;
  return (a || 0) + b;
}

function addRecord(stats, r) {
  stats.runs++;
  const t = r.tokens || {};
  if (t.total != null) {
    stats.knownRuns++;
    if (t.accuracy === 'estimated') stats.estimatedRuns++;
    stats.tokens.prompt = addNullable(stats.tokens.prompt, t.prompt);
    stats.tokens.response = addNullable(stats.tokens.response, t.response);
    stats.tokens.total = addNullable(stats.tokens.total, t.total);
  } else {
    stats.unknownRuns++;
  }
  if (r.durationMs != null) {
    stats.durationMs = addNullable(stats.durationMs, r.durationMs);
    stats.durationKnownRuns++;
  }
  const ms = Date.parse(r.at);
  if (Number.isFinite(ms)) {
    if (!stats.firstAt || ms < Date.parse(stats.firstAt)) stats.firstAt = r.at;
    if (!stats.lastAt || ms > Date.parse(stats.lastAt)) stats.lastAt = r.at;
  }
  return stats;
}

function uniq(list) {
  return [...new Set(list)];
}

/** Cursor display names add a context-window size (300K, 1M) that the slug lacks. */
const CONTEXT_SIZE_TOKEN = /^\d+(?:\.\d+)?[km]$/;

/**
 * Canonical key for a model name, so a slug (claude-opus-5-5-high,
 * claude-opus-5.5-300k-high) and its display name (Claude Opus 5.5 300K High)
 * give the same key: lowercase, split on non-alphanumerics, drop context-size
 * tokens (digits followed by k or m). Null when the model is unrecorded.
 *
 * @param {string|null} model
 * @returns {string|null}
 */
function canonicalModelKey(model) {
  if (model == null) return null;
  const tokens = modelTokens(model).filter((t) => !CONTEXT_SIZE_TOKEN.test(t));
  return tokens.length ? tokens.join('-') : null;
}

/** A display name has whitespace between words; a slug does not. */
function isDisplayName(model) {
  return /\S\s+\S/.test(String(model || '').trim());
}

/**
 * Merge slug / display-name variants of the same model across all records (in
 * place). Groups are per engine and canonical key; the label is a display name
 * when one was recorded (most frequent, then lexicographic), else the most
 * frequent recorded name. Cursor runs are classified again from that label so
 * slug and display-name records get one class. Unrecorded models are left alone
 * (they stay '?').
 *
 * @param {object[]} records
 * @param {object} [cfg] classifier config
 * @returns {object[]} records
 */
function unifyModelNames(records, cfg) {
  const groups = new Map();
  for (const r of records) {
    const key = canonicalModelKey(r.model);
    if (key == null) continue;
    const gk = r.engine + '\0' + key;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(r);
  }
  for (const list of groups.values()) {
    const counts = new Map();
    for (const r of list) counts.set(r.model, (counts.get(r.model) || 0) + 1);
    const names = Array.from(counts.keys());
    const display = names.filter(isDisplayName);
    const pool = display.length ? display : names;
    pool.sort((a, b) => counts.get(b) - counts.get(a) || String(a).localeCompare(String(b)));
    const label = pool[0];
    const aliases = names.slice().sort();
    for (const r of list) {
      r.modelNames = aliases;
      r.model = label;
      if (r.engine === 'cursor') {
        const cls = classifyModel({ engine: r.engine, model: label }, cfg);
        r.class = cls.class;
        r.marker = cls.marker;
      }
    }
  }
  return records;
}

/** Marker for a group of records: OTHER when any cursor-other run, else the shared marker(s). */
function groupMarker(records) {
  const markers = uniq(records.map((r) => r.marker));
  if (markers.includes('OTHER')) return 'OTHER';
  return markers.join('/');
}

function modelLabel(model) {
  return model == null ? UNRECORDED_MODEL : model;
}

function statsOf(records) {
  return records.reduce(addRecord, newStats());
}

function groupRecords(records, keyOf) {
  const map = new Map();
  for (const r of records) {
    const k = keyOf(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

function byTokensThenRuns(a, b) {
  return (b.tokens.total || 0) - (a.tokens.total || 0) || b.runs - a.runs || String(a.key).localeCompare(String(b.key));
}

function modelRows(records) {
  const rows = [];
  for (const [key, list] of groupRecords(records, (r) => `${r.class}\0${modelLabel(r.model)}`)) {
    rows.push({
      key,
      model: list[0].model,
      modelNames: uniq(list.flatMap((r) => r.modelNames || (r.model ? [r.model] : []))).sort(),
      engines: uniq(list.map((r) => r.engine)).sort(),
      class: list[0].class,
      marker: list[0].marker,
      ...statsOf(list),
    });
  }
  return rows.sort(byTokensThenRuns).map(({ key, ...row }) => row);
}

function classSummary(records) {
  const out = {};
  for (const [cls, key] of Object.entries(CLASS_KEYS)) {
    const list = records.filter((r) => r.class === cls);
    out[key] = { class: cls, ...statsOf(list), models: uniq(list.map((r) => modelLabel(r.model))).sort() };
    if (cls === CLASSES.otherBackend) {
      const engines = {};
      for (const [engine, l] of groupRecords(list, (r) => r.engine)) engines[engine] = statsOf(l);
      out[key].engines = engines;
    }
  }
  return out;
}

/**
 * Group records into report rows plus overall totals and per-class subtotals.
 * `by` null = project rows, each with nested `models` rows.
 *
 * @param {object[]} records
 * @param {{ by?: 'project'|'bot'|'model'|null }} [opts]
 */
function aggregateUsage(records, opts = {}) {
  const by = opts.by || null;
  if (by != null && !GROUP_BY.includes(by)) {
    throw new Error(`invalid --by value: ${by} (want ${GROUP_BY.join(', ')})`);
  }
  const list = Array.isArray(records) ? records : [];
  let rows = [];
  if (by === 'model') {
    rows = modelRows(list);
  } else if (by === 'bot') {
    for (const [key, l] of groupRecords(list, (r) => r.bot)) {
      rows.push({
        key,
        bot: key,
        projects: uniq(l.map((r) => r.project)).sort(),
        spaces: uniq(l.map((r) => r.space)).sort(),
        sessions: uniq(l.map((r) => `${r.space}\0${r.sessionId}`)).length,
        models: uniq(l.map((r) => modelLabel(r.model))).sort(),
        marker: groupMarker(l),
        ...statsOf(l),
      });
    }
  } else {
    for (const [key, l] of groupRecords(list, (r) => r.project)) {
      const row = {
        key,
        project: key,
        spaces: uniq(l.map((r) => r.space)).sort(),
        modelCount: uniq(l.map((r) => `${r.class}\0${modelLabel(r.model)}`)).length,
        marker: groupMarker(l),
        ...statsOf(l),
      };
      if (by == null) row.models = modelRows(l);
      rows.push(row);
    }
  }
  if (by !== 'model') rows = rows.sort(byTokensThenRuns).map(({ key, ...row }) => row);
  return { by, rows, totals: statsOf(list), classes: classSummary(list) };
}

/**
 * Full report: homes → records → aggregate, with filters, classifier, spaces,
 * notes and warnings. Throws on a bad --space / --by.
 *
 * @param {{ env?: object, fleetRoot?: string, homes?: object[], space?: string|null,
 *   project?: string|null, since?: Date|null, sinceRaw?: string|null,
 *   by?: string|null, classifier?: object, now?: Date|number }} [opts]
 */
function buildUsageReport(opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date(opts.now != null ? opts.now : Date.now());
  const by = opts.by || null;
  if (by != null && !GROUP_BY.includes(by)) {
    throw new Error(`invalid --by value: ${by} (want ${GROUP_BY.join(', ')})`);
  }
  const classifier = opts.classifier || resolveClassifierConfig(loadUsageConfig({ home: opts.configHome }));
  const warnings = [];
  const spaces = [];
  const records = collectUsageRecords({ ...opts, classifier, warnings, spaceStats: spaces });
  const agg = aggregateUsage(records, { by });
  return {
    generatedAt: now.toISOString(),
    filters: {
      space: opts.space != null ? String(opts.space) : null,
      project: opts.project != null ? String(opts.project) : null,
      since: opts.since instanceof Date ? opts.since.toISOString() : null,
      by,
    },
    spaces,
    rows: agg.rows,
    totals: agg.totals,
    classes: agg.classes,
    classifier,
    notes: [RUN_NOTE, HEURISTIC_NOTE],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** 1234 → 1.2K, 1250000 → 1.3M. */
function compactNumber(n) {
  const v = Number(n) || 0;
  if (v < 1000) return String(Math.round(v));
  if (v < 1e6) return `${(v / 1e3).toFixed(1)}K`;
  if (v < 1e9) return `${(v / 1e6).toFixed(1)}M`;
  return `${(v / 1e9).toFixed(1)}B`;
}

/**
 * Token cell: "unknown" when no run recorded tokens; "~" prefix when estimates
 * are in the sum; "+" suffix when some runs have no tokens.
 *
 * @param {object} stats
 * @param {'prompt'|'response'|'total'} field
 */
function formatTokens(stats, field) {
  const v = stats && stats.tokens ? stats.tokens[field] : null;
  if (!stats || stats.knownRuns === 0 || v == null) return 'unknown';
  return `${stats.estimatedRuns > 0 ? '~' : ''}${compactNumber(v)}${stats.unknownRuns > 0 ? '+' : ''}`;
}

/** 257000 → 4m17s; "unknown" when no run reported a duration; "+" when some did not. */
function formatDuration(stats) {
  if (!stats || !stats.durationKnownRuns || stats.durationMs == null) return 'unknown';
  const sec = Math.round(stats.durationMs / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const text = h ? `${h}h${String(m).padStart(2, '0')}m` : m ? `${m}m${String(s).padStart(2, '0')}s` : `${s}s`;
  return text + (stats.durationKnownRuns < stats.runs ? '+' : '');
}

function filterLine(filters) {
  const f = filters || {};
  return (
    `space: ${f.space || 'all'} · project: ${f.project || 'all'} · ` +
    `since: ${f.since || 'all time'} · by: ${f.by || 'project, model'}`
  );
}

function tokenSummary(stats) {
  if (!stats.knownRuns) return 'tokens unknown';
  return (
    `tokens ${formatTokens(stats, 'total')} ` +
    `(prompt ${formatTokens(stats, 'prompt')}, response ${formatTokens(stats, 'response')})`
  );
}

function subtotalLine(label, stats, extra) {
  const runs = `${stats.runs} run${stats.runs === 1 ? '' : 's'}`;
  if (!stats.runs) return `${label}: ${runs}`;
  const tail = extra ? ` — ${extra}` : '';
  return `${label}: ${runs}, ${tokenSummary(stats)}, duration ${formatDuration(stats)}${tail}`;
}

function rowCells(marker, group, model, stats, where) {
  return [
    marker || '',
    group,
    model,
    String(stats.runs),
    formatTokens(stats, 'prompt'),
    formatTokens(stats, 'response'),
    formatTokens(stats, 'total'),
    formatDuration(stats),
    where || '',
  ];
}

function countLabel(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function renderTable(headerIn, linesIn) {
  const dropLast = !headerIn[headerIn.length - 1] && linesIn.every((l) => !l || !l[l.length - 1]);
  const header = dropLast ? headerIn.slice(0, -1) : headerIn;
  const lines = dropLast ? linesIn.map((l) => l && l.slice(0, -1)) : linesIn;
  const widths = header.map((h, i) => Math.max(h.length, ...lines.map((l) => (l ? l[i].length : 0))));
  const numeric = new Set([3, 4, 5, 6, 7]);
  const fmt = (cells) =>
    cells
      .map((c, i) => (numeric.has(i) ? c.padStart(widths[i]) : c.padEnd(widths[i])))
      .join('  ')
      .trimEnd();
  const rule = widths.map((w) => '-'.repeat(w)).join('  ').trimEnd();
  return [fmt(header), rule, ...lines.map((l) => (l ? fmt(l) : rule))].join('\n');
}

/**
 * Human-readable report.
 *
 * @param {object} report buildUsageReport result
 * @returns {string}
 */
function formatUsageText(report) {
  const out = [`aflt usage — ${filterLine(report.filters)}`];
  if (!report.totals || report.totals.runs === 0) {
    out.push('', 'no recorded runs for these filters.');
    for (const w of report.warnings || []) out.push(`warning: ${w.space}: ${w.message}`);
    return out.join('\n') + '\n';
  }
  const by = report.filters ? report.filters.by : null;
  const groupHead = by === 'bot' ? 'bot' : by === 'model' ? 'model' : 'project';
  const modelHead = by === 'model' ? 'engine' : 'model';
  const whereHead = by === 'bot' ? 'project @ space' : by === 'model' ? '' : 'spaces';
  const header = ['', groupHead, modelHead, 'runs', 'prompt tok', 'response tok', 'total tok', 'duration', whereHead];
  const lines = [];
  for (const row of report.rows) {
    if (by === 'model') {
      lines.push(rowCells(row.marker, modelLabel(row.model), row.engines.join(','), row, ''));
    } else if (by === 'bot') {
      const model = row.models.length === 1 ? row.models[0] : countLabel(row.models.length, 'model');
      const where = `${row.projects.join(', ')} @ ${row.spaces.join(', ')}`;
      lines.push(rowCells(row.marker, row.bot, model, row, where));
    } else {
      lines.push(rowCells(row.marker, row.project, countLabel(row.modelCount, 'model'), row, row.spaces.join(', ')));
      for (const m of row.models || []) {
        lines.push(rowCells(m.marker, '', `  ${modelLabel(m.model)}`, m, ''));
      }
    }
  }
  lines.push(null);
  lines.push(rowCells('', 'total', '', report.totals, ''));
  out.push('', renderTable(header, lines));

  const c = report.classes;
  const backendEngines = Object.entries(c.otherBackends.engines || {})
    .map(([e, s]) => `${e} ${s.runs}`)
    .join(', ');
  out.push(
    '',
    subtotalLine('Cursor Other Models (non-Cursor models run through Cursor) [OTHER]', c.cursorOther),
    subtotalLine(
      'Unclassified Cursor models [?]',
      c.cursorUnclassified,
      c.cursorUnclassified.runs ? `models: ${c.cursorUnclassified.models.join(', ')}` : ''
    ),
    subtotalLine("Cursor's own models [own]", c.cursorOwn),
    subtotalLine(
      'Other backends (Copilot/OpenCode), not counted against Cursor Other Models',
      c.otherBackends,
      backendEngines
    ),
    '',
    'Note: ' + HEURISTIC_NOTE,
    'Tokens: "unknown" = not recorded; "~" = includes estimates; "+" = some runs have no token count.'
  );
  for (const w of report.warnings || []) out.push(`warning: ${w.space}: ${w.message}`);
  return out.join('\n') + '\n';
}

module.exports = {
  FLEET_ROOT_LABEL,
  EXTERNAL_HOME_LABEL,
  FLEET_ROOT_ALIASES,
  EXTERNAL_HOME_ALIASES,
  NO_PROJECT,
  UNRECORDED_MODEL,
  DEFAULT_CURSOR_OWN_MODELS,
  DEFAULT_OTHER_MODELS,
  CLASSES,
  GROUP_BY,
  listUsageHomes,
  filterHomesBySpace,
  parseSince,
  modelTokens,
  patternMatches,
  loadUsageConfig,
  resolveClassifierConfig,
  classifyModel,
  canonicalModelKey,
  unifyModelNames,
  collectUsageRecords,
  aggregateUsage,
  buildUsageReport,
  compactNumber,
  formatTokens,
  formatDuration,
  formatUsageText,
};
