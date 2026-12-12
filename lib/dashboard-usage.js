'use strict';

/**
 * Dashboard Usage view (#85): the data of `aflt usage` behind a read-only
 * `GET /api/usage`. Aggregation, classification, unknown-token rules and the
 * token / duration formatting all come from lib/model-usage.js (the CLI's own
 * code), so the CLI and the dashboard cannot disagree. This file only adds
 * query parsing, a short-lived cache, redaction and an HTML fragment.
 *
 * The viewed space (`?space=`) is not used here: usage is read across every
 * space, and `?usageSpace=` filters it, as `aflt usage --space` does.
 */

const fs = require('fs');
const path = require('path');
const modelUsage = require('./model-usage');
const memory = require('./memory');
const registry = require('./registry');
const util = require('./util');

/** A bad query value: the HTTP layer answers 400 with this message. */
class UsageQueryError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'UsageQueryError';
    this.code = extra.code || 'USAGE_BAD_QUERY';
    this.spaces = extra.spaces;
  }
}

/** Cache: reuse a report for this long without even looking at the files. */
const FRESH_MS = 2000;
/** Cache: never reuse a report older than this (relative --since windows move). */
const MAX_AGE_MS = 60 * 1000;
const MAX_ENTRIES = 32;

const UNFILTERED = Object.freeze({ space: null, project: null, sinceRaw: null, by: null });

/**
 * `?usageSpace=`, `project`, `since` (30m, 12h, 7d, 2w, a date or an ISO time) and
 * `by=project|bot|model`; the same values as the `aflt usage` flags.
 *
 * @param {URLSearchParams} params
 */
function parseUsageQuery(params) {
  const get = (key) => {
    const v = params.get(key);
    return v == null || v.trim() === '' ? null : v.trim();
  };
  const by = get('by');
  if (by != null && !modelUsage.GROUP_BY.includes(by)) {
    throw new UsageQueryError('invalid by value: ' + by + ' (want ' + modelUsage.GROUP_BY.join(', ') + ')');
  }
  const sinceRaw = get('since');
  if (sinceRaw != null) {
    try {
      modelUsage.parseSince(sinceRaw);
    } catch (err) {
      throw new UsageQueryError(err.message || String(err));
    }
  }
  return { space: get('usageSpace'), project: get('project'), sinceRaw, by };
}

function statKey(file) {
  try {
    const st = fs.statSync(file);
    return st.size + ':' + Math.round(st.mtimeMs);
  } catch (_) {
    return '-';
  }
}

/**
 * Cheap fingerprint of everything a report reads: each home's sessions.json
 * and config.json, each run's turns.jsonl, and the fleet config. Stats only.
 */
function dataSignature(env) {
  const parts = [statKey(path.join(util.fleetDir(), 'config.json'))];
  for (const { space, home } of modelUsage.listUsageHomes({ env })) {
    parts.push(space, home, statKey(registry.registryPathForHome(home)), statKey(path.join(home, 'config.json')));
    let ids = [];
    try {
      ids = fs.readdirSync(path.join(home, 'runs'));
    } catch (_) {
      /* no runs yet */
    }
    for (const id of ids) parts.push(id + '=' + statKey(path.join(home, 'runs', id, 'turns.jsonl')));
  }
  return parts.join('|');
}

/**
 * Reports by query, reused while no session or turns file changed (and for a
 * couple of seconds with no file check at all), so polling does not rescan
 * every home.
 *
 * @param {{ env?: object, now?: () => number, build?: Function }} [opts]
 */
function createUsageCache(opts = {}) {
  const env = opts.env || process.env;
  const now = opts.now || Date.now;
  const build = opts.build || modelUsage.buildUsageReport;
  const entries = new Map();
  const stats = { builds: 0, hits: 0 };

  function get(query) {
    const key = JSON.stringify([query.space, query.project, query.sinceRaw, query.by]);
    const t = now();
    const hit = entries.get(key);
    if (hit && t - hit.at < MAX_AGE_MS) {
      if (t - hit.checkedAt < FRESH_MS) {
        stats.hits++;
        return hit.report;
      }
      const sig = dataSignature(env);
      if (sig === hit.sig) {
        hit.checkedAt = t;
        stats.hits++;
        return hit.report;
      }
    }
    const sig = dataSignature(env);
    const report = build({
      env,
      space: query.space,
      project: query.project,
      since: query.sinceRaw == null ? null : modelUsage.parseSince(query.sinceRaw, t),
      by: query.by,
      now: t,
    });
    stats.builds++;
    entries.delete(key);
    entries.set(key, { sig, at: t, checkedAt: t, report });
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
    return report;
  }

  return { get, stats };
}

/** Redact every string the way the rest of the dashboard does; drop home paths. */
function sanitize(value) {
  if (typeof value === 'string') return memory.redactSensitive(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'home') continue;
      out[k] = sanitize(v);
    }
    return out;
  }
  return value;
}

function isStats(v) {
  return !!v && typeof v === 'object' && typeof v.runs === 'number' && v.tokens && 'knownRuns' in v;
}

/** Add `display` (the CLI's token and duration strings) to every stats object. */
function addDisplay(value) {
  if (Array.isArray(value)) {
    value.forEach(addDisplay);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (isStats(value)) {
    value.display = {
      prompt: modelUsage.formatTokens(value, 'prompt'),
      response: modelUsage.formatTokens(value, 'response'),
      total: modelUsage.formatTokens(value, 'total'),
      duration: modelUsage.formatDuration(value),
    };
  }
  for (const v of Object.values(value)) addDisplay(v);
}

/**
 * The `/api/usage` body: the `aflt usage --json` report (redacted, no home
 * paths), a `display` block of CLI-formatted strings on every stats object,
 * `choices` for the filter menus, and optionally an HTML fragment.
 *
 * @param {{ space: string|null, project: string|null, sinceRaw: string|null, by: string|null }} query
 * @param {{ cache: ReturnType<typeof createUsageCache>, env?: object, html?: boolean }} opts
 */
function usagePayload(query, opts) {
  const report = opts.cache.get(query);
  const unfiltered = opts.cache.get(UNFILTERED);
  const body = sanitize(report);
  addDisplay(body);
  body.query = { space: query.space, project: query.project, since: query.sinceRaw, by: query.by };
  body.choices = sanitize({
    spaces: modelUsage.listUsageHomes({ env: opts.env }).map((h) => h.space),
    projects: [...new Set((unfiltered.rows || []).map((r) => r.project))].sort(),
  });
  if (opts.html) body.html = renderUsageHtml(body);
  return body;
}

// ---------------------------------------------------------------------------
// HTML fragment
// ---------------------------------------------------------------------------

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plural(n, word) {
  return n + ' ' + word + (n === 1 ? '' : 's');
}

function markerHtml(marker) {
  if (!marker) return '';
  const cls = marker
    .split('/')
    .map((m) => 'm-' + (m === '?' ? 'unknown' : m))
    .join(' ');
  return '<span class="usage-marker ' + esc(cls) + '">' + esc(marker) + '</span>';
}

function modelLabel(model) {
  return model == null ? modelUsage.UNRECORDED_MODEL : model;
}

function cells(marker, group, model, s, where, extraClass) {
  const d = s.display;
  return (
    '<tr class="' + (extraClass || 'usage-group-row') + '">' +
    '<td class="usage-c-marker">' + markerHtml(marker) + '</td>' +
    '<td class="usage-c-name">' + esc(group) + '</td>' +
    '<td class="usage-c-model">' + esc(model) + '</td>' +
    '<td class="num">' + esc(s.runs) + '</td>' +
    '<td class="num">' + esc(d.prompt) + '</td>' +
    '<td class="num">' + esc(d.response) + '</td>' +
    '<td class="num">' + esc(d.total) + '</td>' +
    '<td class="num">' + esc(d.duration) + '</td>' +
    '<td class="usage-c-where">' + esc(where) + '</td>' +
    '</tr>'
  );
}

function tokenSummary(s) {
  if (!s.knownRuns) return 'tokens unknown';
  return 'tokens ' + s.display.total + ' (prompt ' + s.display.prompt + ', response ' + s.display.response + ')';
}

function subtotal(label, s, extra) {
  const head = '<span class="usage-sub-label">' + esc(label) + '</span> ';
  if (!s.runs) return '<li>' + head + '<span class="usage-sub-val">' + plural(0, 'run') + '</span></li>';
  const tail = extra ? ' — ' + esc(extra) : '';
  return (
    '<li>' + head + '<span class="usage-sub-val">' + plural(s.runs, 'run') + ', ' + esc(tokenSummary(s)) +
    ', duration ' + esc(s.display.duration) + tail + '</span></li>'
  );
}

/**
 * Report body for the Usage view. Same columns, markers and subtotals as the
 * CLI table (`formatUsageText`); every dynamic string is escaped.
 */
function renderUsageHtml(payload) {
  const warnings = (payload.warnings || [])
    .map((w) => '<li>' + esc(w.space) + ': ' + esc(w.message) + '</li>')
    .join('');
  const warnHtml = warnings ? '<ul class="usage-warnings">' + warnings + '</ul>' : '';
  if (!payload.totals || payload.totals.runs === 0) {
    return '<div class="empty usage-empty">No recorded runs for these filters.</div>' + warnHtml;
  }
  const by = payload.filters ? payload.filters.by : null;
  const groupHead = by === 'bot' ? 'bot' : by === 'model' ? 'model' : 'project';
  const modelHead = by === 'model' ? 'engine' : 'model';
  const whereHead = by === 'bot' ? 'project @ space' : by === 'model' ? '' : 'spaces';
  const rows = [];
  for (const row of payload.rows) {
    if (by === 'model') {
      rows.push(cells(row.marker, modelLabel(row.model), row.engines.join(','), row, ''));
    } else if (by === 'bot') {
      const model = row.models.length === 1 ? row.models[0] : plural(row.models.length, 'model');
      rows.push(cells(row.marker, row.bot, model, row, row.projects.join(', ') + ' @ ' + row.spaces.join(', ')));
    } else {
      rows.push(cells(row.marker, row.project, plural(row.modelCount, 'model'), row, row.spaces.join(', ')));
      for (const m of row.models || []) {
        rows.push(cells(m.marker, '', modelLabel(m.model), m, '', 'usage-model-row'));
      }
    }
  }
  const t = payload.totals;
  const c = payload.classes;
  const backendEngines = Object.entries(c.otherBackends.engines || {})
    .map(([e, s]) => e + ' ' + s.runs)
    .join(', ');
  const tiles = [
    ['Runs', String(t.runs), ''],
    ['Total tokens', t.display.total, 'prompt ' + t.display.prompt + ' · response ' + t.display.response],
    ['Duration', t.display.duration, ''],
    [
      'Cursor Other Models',
      c.cursorOther.runs ? c.cursorOther.display.total : '0 runs',
      c.cursorOther.runs ? plural(c.cursorOther.runs, 'run') : 'none',
    ],
  ]
    .map(
      (x) =>
        '<div class="loops-stat usage-tile"><span class="k">' + esc(x[0]) + '</span><span class="v">' +
        esc(x[1]) + '</span>' + (x[2] ? '<span class="usage-tile-sub">' + esc(x[2]) + '</span>' : '') + '</div>'
    )
    .join('');
  const head = ['', groupHead, modelHead, 'runs', 'prompt tok', 'response tok', 'total tok', 'duration', whereHead]
    .map((h, i) => '<th' + (i >= 3 && i <= 7 ? ' class="num"' : '') + '>' + esc(h) + '</th>')
    .join('');
  const notes = (payload.notes || []).map((n) => '<p class="usage-note">' + esc(n) + '</p>').join('');
  return (
    '<div class="loops-stats usage-tiles">' + tiles + '</div>' +
    '<div class="usage-table-wrap"><table class="usage-table"><thead><tr>' + head + '</tr></thead><tbody>' +
    rows.join('') +
    '</tbody><tfoot>' + cells('', 'total', '', t, '', 'usage-total-row') + '</tfoot></table></div>' +
    '<ul class="usage-subtotals">' +
    subtotal('Cursor Other Models (non-Cursor models run through Cursor) [OTHER]', c.cursorOther) +
    subtotal(
      'Unclassified Cursor models [?]',
      c.cursorUnclassified,
      c.cursorUnclassified.runs ? 'models: ' + c.cursorUnclassified.models.join(', ') : ''
    ) +
    subtotal("Cursor's own models [own]", c.cursorOwn) +
    subtotal('Other backends (Copilot/OpenCode), not counted against Cursor Other Models', c.otherBackends, backendEngines) +
    '</ul>' +
    '<p class="usage-note usage-legend">Tokens: "unknown" = not recorded; "~" = includes estimates; "+" = some runs have no token count.</p>' +
    notes +
    warnHtml
  );
}

module.exports = {
  UsageQueryError,
  FRESH_MS,
  MAX_AGE_MS,
  parseUsageQuery,
  createUsageCache,
  usagePayload,
  renderUsageHtml,
};
