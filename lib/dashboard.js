'use strict';

/**
 * Live activity dashboard — history-first by default (tree + Gantt), optional
 * star graph view, optional completion-note capture.
 * Separate from `aflt memory dashboard` (memory-repo DASHBOARD.md).
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const herdr = require('./herdr');
const memory = require('./memory');
const orchestrate = require('./orchestrate');
const projectLib = require('./project');
const registry = require('./registry');
const agentDocs = require('./agent-docs');
const archiveLib = require('./archive');
const loopLib = require('./loop');
const { createLoopScheduler } = require('./loop-scheduler');
const loopSpaceRunner = require('./loop-space-runner');
const runnerEnsure = require('./loop-runner-ensure');
const viewSpaceLib = require('./dashboard-view-space');
const dashboardUsage = require('./dashboard-usage');
const schedulerLease = require('./scheduler-lease');
const spaceLib = require('./space');
const { registryPath, nowIso, expandUserPath, defaultFleetDir } = require('./util');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;
const SSE_INTERVAL_MS = 3000;
const REGISTRY_POLL_MS = 2000;
const ASSET_DIR = path.join(__dirname, '..', 'templates', 'dashboard');

const {
  DASHBOARD_TZ,
  RECENT_MS,
  ACTIVE_PROJECT_MS,
  HISTORY_SORTS,
  MESSAGES_HOOK,
  DISPLAY_STATES,
  SESSION_NODE_LABEL_LINE,
  SESSION_NODE_LABEL_LINES,
  SESSION_NODE_LABEL_MAX,
  ellipsizeAtWord,
  wrapSessionNodeLabel,
  sessionNodeLabel,
  formatSnapshotStamp,
  parseTimeMs,
  deriveDisplayState,
  enrichmentForSession,
  mergeSimPreserve,
  aggregateDashboard,
  LIVE_STATES,
  STATE_LABELS,
  FILTER_PRIORITY,
  sessionFilterState,
  rollupProjectFilterState,
  stateLabel,
  isSessionlessProject,
  isDormantProject,
  loopPhaseNode,
  buildHistoryTree,
  collectHistoryDetail,
  loadMemoryRecords,
  loadMemoryProjects,
  collectState,
} = require('./fleet-snapshot');
const { focusHerdrSession } = herdr;


function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function stateColor(displayState) {
  // Canonical: Working green, Waiting orange, Idle gray, Completed blue, Failed red.
  switch (displayState) {
    case 'working':
    case 'running':
      return '#16a34a';
    case 'waiting':
      return '#f59e0b';
    case 'idle':
      return '#919191';
    case 'completed':
    case 'done':
      return '#0078d4';
    case 'failed':
      return '#dc2626';
    default:
      return '#919191';
  }
}

function layoutGraph(state, width, height, opts = {}) {
  const cx = width * 0.42;
  const cy = height * 0.5;
  const projects = state.projects || [];
  const sessions = state.sessions || [];
  const nodes = [];
  const edges = [];
  const hideDormant = opts.hideDormant !== false;
  const nowMs = parseTimeMs(state.generatedAt) != null ? parseTimeMs(state.generatedAt) : Date.now();
  const dormantAfterMs =
    state.dormantAfterMs != null ? Number(state.dormantAfterMs) : ACTIVE_PROJECT_MS;

  const hubR = Math.min(width, height) * 0.28;
  const projectPos = new Map();

  // Sessionless memory-only projects stay out of the Graph (History group only).
  // Dormant hubs (idle/done + stale lastActivity) are hidden by default.
  const graphProjects = projects.filter((p) => {
    if (isSessionlessProject(p)) return false;
    if (hideDormant && isDormantProject(p, nowMs, dormantAfterMs)) return false;
    return true;
  });
  const graphN = Math.max(graphProjects.length, 1);
  graphProjects.forEach((p, i) => {
    const angle = (i / graphN) * Math.PI * 2 - Math.PI / 2;
    const x = cx + Math.cos(angle) * hubR;
    const y = cy + Math.sin(angle) * hubR;
    projectPos.set(p.name, { x, y, angle });
    nodes.push({
      id: p.id,
      kind: 'project',
      label: p.name,
      displayState: p.displayState,
      x,
      y,
      r: 22,
    });
  });

  const visibleProjectNames = new Set(graphProjects.map((p) => p.name));
  const includeArchived = opts.includeArchived === true;
  const byProject = new Map();
  for (const s of sessions) {
    if (s.archived && !includeArchived) continue;
    const key = s.project || projectLib.ADHOC_NAME;
    if (!visibleProjectNames.has(key)) continue;
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(s);
  }

  for (const [pname, sessionList] of byProject) {
    const hub = projectPos.get(pname) || { x: cx, y: cy, angle: 0 };
    const list = graphOrderWithLoopPhases(sessionList);
    const m = list.length;
    const orbit = 58 + Math.min(m, 8) * 4;
    list.forEach((s, i) => {
      const base = hub.angle != null ? hub.angle : 0;
      const a = base + ((i - (m - 1) / 2) * (Math.PI / Math.max(m + 1, 4)));
      const x = hub.x + Math.cos(a) * orbit;
      const y = hub.y + Math.sin(a) * orbit;
      if (s.kind === 'loop-phase') {
        nodes.push({ ...s, kind: 'phase', x, y, r: 6 });
        return;
      }
      nodes.push({
        id: s.id,
        kind: 'session',
        label: s.nodeLabel || sessionNodeLabel(s),
        displayState: s.displayState,
        activityState: s.activityState,
        completion: s.completion,
        awaitingInput: s.awaitingInput,
        recent: Boolean(s.recent),
        x,
        y,
        r: 9,
      });
    });
  }

  const visibleIds = new Set(nodes.map((n) => n.id));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  for (const link of state.links || []) {
    if (!visibleIds.has(link.from) || !visibleIds.has(link.to)) continue;
    edges.push({ ...link, recent: Boolean(sessionById.get(link.to)?.recent) });
  }

  return { nodes, edges, cx, cy };
}

/**
 * One project's graph items: each loop root is followed by its phases in
 * order (command-only phases as step nodes, prompt phases as their sessions).
 */
function graphOrderWithLoopPhases(list) {
  const byId = new Map(list.map((s) => [s.id, s]));
  const emitted = new Set();
  const out = [];
  function emit(s) {
    emitted.add(s.id);
    out.push(s);
    for (const phase of s.loopPhases || []) {
      if (phase.noAgent) {
        out.push(loopPhaseNode(s, phase));
      } else if (phase.sessionId && byId.has(phase.sessionId) && !emitted.has(phase.sessionId)) {
        emit(byId.get(phase.sessionId));
      }
    }
  }
  for (const s of list) {
    if (emitted.has(s.id)) continue;
    const waitsForRoot = s.loopPhaseId && s.parent && byId.has(s.parent) && !emitted.has(s.parent);
    if (!waitsForRoot) emit(s);
  }
  for (const s of list) if (!emitted.has(s.id)) emit(s);
  return out;
}

function sparklinePath(series, x, y, w, h) {
  const vals = Array.isArray(series) ? series : [];
  if (vals.length === 0) return '';
  const max = Math.max(1, ...vals);
  const step = w / Math.max(vals.length - 1, 1);
  const pts = vals.map((v, i) => {
    const px = x + i * step;
    const py = y + h - (v / max) * h;
    return `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`;
  });
  return pts.join(' ');
}

/**
 * Standalone SVG snapshot of graph + stats + short timeline.
 */
function renderSvg(state, opts = {}) {
  const width = opts.width || 1200;
  const height = opts.height || 720;
  const panelW = 320;
  const graphW = width - panelW;
  const layout = layoutGraph(state, graphW, height);
  const nodeById = new Map(layout.nodes.map((n) => [n.id, n]));
  const stats = state.stats || {};
  const engines = stats.engines || {};

  const edgeEls = layout.edges
    .map((e) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      if (!a || !b) return '';
      const stroke = e.recent ? 'rgba(45,212,191,0.55)' : 'rgba(100,116,139,0.35)';
      const dash = e.kind === 'loop-phase' || e.kind === 'previous-run' ? ' stroke-dasharray="3 3"' : '';
      return `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${stroke}" stroke-width="1.4"${dash}/>`;
    })
    .join('\n');

  function svgNodeLabel(n, y0, fill, fontSize, fontFamily, letterSpacing) {
    const lines = String(n.label || '').split('\n').filter(Boolean);
    if (!lines.length) return '';
    const ls = letterSpacing ? ` letter-spacing="${letterSpacing}"` : '';
    if (lines.length === 1) {
      return `<text x="${n.x.toFixed(1)}" y="${y0.toFixed(1)}" text-anchor="middle" fill="${fill}" font-size="${fontSize}" font-family="${fontFamily}"${ls}>${escapeXml(lines[0])}</text>`;
    }
    const tspans = lines
      .map((line, i) => {
        const dy = i === 0 ? 0 : 12;
        return `<tspan x="${n.x.toFixed(1)}" dy="${dy}">${escapeXml(line)}</tspan>`;
      })
      .join('');
    return `<text x="${n.x.toFixed(1)}" y="${y0.toFixed(1)}" text-anchor="middle" fill="${fill}" font-size="${fontSize}" font-family="${fontFamily}"${ls}>${tspans}</text>`;
  }

  const sessionById = new Map((state.sessions || []).map((s) => [s.id, s]));
  const nodeEls = layout.nodes
    .map((n) => {
      const fill = stateColor(n.activityState || (n.awaitingInput ? 'waiting' : n.displayState));
      if (n.kind === 'project') {
        const context = (state.projects || []).find((p) => p.id === n.id);
        const info = context && context.memory;
        const description = 'Doc Bot summary\n' +
          (info?.summary ? info.summary.moved : 'No Doc Bot summary recorded for this project.');
        const label = svgNodeLabel(
          n,
          n.y + n.r + 14,
          '#e2e8f0',
          11,
          'ui-sans-serif, system-ui, sans-serif',
          '0.04em'
        );
        return `<g>
  <title>${escapeXml(description)}</title>
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="rgba(15,23,42,0.9)" stroke="${fill}" stroke-width="2"/>
  ${label}
</g>`;
      }
      if (n.kind === 'phase') {
        const phaseFill = stateColor(n.filterState);
        const description = [
          `Step: ${n.title} · no agent (command only)`,
          `Loop: ${n.loopName || 'unknown'}`,
          `Status: ${n.status}`,
          n.evalScore != null ? `Eval score: ${n.evalScore}` : null,
        ].filter(Boolean).join('\n');
        const label = svgNodeLabel(
          n,
          n.y + n.r + 14,
          '#64748b',
          10,
          "Consolas, 'Courier New', Courier, monospace",
          ''
        );
        const side = n.r * 2;
        return `<g class="phase no-agent">
  <title>${escapeXml(description)}</title>
  <rect x="${(n.x - n.r).toFixed(1)}" y="${(n.y - n.r).toFixed(1)}" width="${side}" height="${side}" rx="2" fill="${phaseFill}" fill-opacity="0.35" stroke="${phaseFill}" stroke-width="1.2" stroke-dasharray="2 2"/>${label}</g>`;
      }
      const session = sessionById.get(n.id);
      const liveKey = session
        ? sessionFilterState(session)
        : (n.awaitingInput ? 'waiting' : n.activityState || n.displayState || 'idle');
      const description = [
        `State: ${stateLabel(liveKey)}`,
        `Session ID: ${n.id}`,
        `Engine: ${session?.engine || 'unknown'}`,
        `Status: ${session?.status || 'unknown'}`,
        `Herdr status: ${session?.herdr?.runtime || 'unknown'}`,
      ].join('\n');
      const label = svgNodeLabel(
        n,
        n.y + n.r + 14,
        '#94a3b8',
        10,
        "Consolas, 'Courier New', Courier, monospace",
        ''
      );
      const title = `<title>${escapeXml(description)}</title>`;
      if (n.awaitingInput) {
        return `<g>${title}
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="${fill}"/>
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r + 4}" fill="none" stroke="${fill}" stroke-dasharray="3 3"/>
  <text x="${(n.x + n.r + 6).toFixed(1)}" y="${(n.y - n.r + 2).toFixed(1)}" fill="${fill}" font-size="13" font-weight="bold">?</text>${label}</g>`;
      }
      if (n.activityState === 'working') {
        return `<g>${title}
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="${fill}"/>
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r + 4}" fill="none" stroke="${fill}" stroke-width="2" pathLength="100" stroke-dasharray="25 75"/>${label}</g>`;
      }
      if (n.activityState === 'completed') {
        return `<g>${title}
  <circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="${fill}"/>${label}</g>`;
      }
      const circle = `<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="${fill}" opacity="0.9"/>`;
      return `<g>${title}${circle}${label}</g>`;
    })
    .join('\n');

  const spark24 = sparklinePath(state.sparkline24h, width - panelW + 24, 210, panelW - 48, 36);
  const spark7 = sparklinePath(state.sparkline7d, width - panelW + 24, 280, panelW - 48, 36);

  const eventLines = (state.events || [])
    .slice(0, 10)
    .map((ev, i) => {
      const yy = 360 + i * 22;
      return `<text x="${width - panelW + 24}" y="${yy}" fill="#94a3b8" font-size="10" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml((ev.text || '').slice(0, 42))}</text>`;
    })
    .join('\n');

  const stars = [];
  for (let i = 0; i < 60; i++) {
    const sx = (i * 97) % graphW;
    const sy = (i * 53) % height;
    const o = 0.15 + (i % 5) * 0.05;
    stars.push(`<circle cx="${sx}" cy="${sy}" r="1" fill="#94a3b8" opacity="${o}"/>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <radialGradient id="bg" cx="40%" cy="45%" r="65%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#020617"/>
    </radialGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="rgba(148,163,184,0.06)" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect width="${graphW}" height="${height}" fill="url(#grid)"/>
  ${stars.join('\n')}
  <g>${edgeEls}</g>
  <g>${nodeEls}</g>
  <rect x="${graphW}" y="0" width="${panelW}" height="${height}" fill="rgba(2,6,23,0.82)" stroke="rgba(45,212,191,0.15)"/>
  <text x="${graphW + 24}" y="42" fill="#f8fafc" font-size="22" font-family="ui-sans-serif, system-ui, sans-serif" font-weight="600" letter-spacing="0.12em">${escapeXml(state.space ? `aflt live · ${state.space}` : 'aflt live')}</text>
  <text x="${graphW + 24}" y="64" fill="#64748b" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(state.space ? `space ${state.space} · ` : '')}local · snapshot ${escapeXml(formatSnapshotStamp(state.generatedAt))}</text>
  <text x="${graphW + 24}" y="110" fill="#94a3b8" font-size="10" letter-spacing="0.08em" font-family="ui-sans-serif, system-ui, sans-serif">ACTIVE PROJECTS</text>
  <text x="${graphW + 24}" y="132" fill="#f8fafc" font-size="28" font-variant-numeric="tabular-nums" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${stats.activeProjects || 0}</text>
  <text x="${graphW + 140}" y="110" fill="#94a3b8" font-size="10" letter-spacing="0.08em" font-family="ui-sans-serif, system-ui, sans-serif">WORKING</text>
  <text x="${graphW + 140}" y="132" fill="#16a34a" font-size="28" font-variant-numeric="tabular-nums" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${stats.workingSessions != null ? stats.workingSessions : (stats.runningSessions || 0)}</text>
  <text x="${graphW + 24}" y="168" fill="#94a3b8" font-size="10" font-family="ui-sans-serif, system-ui, sans-serif">cursor ${engines.cursor || 0} · copilot ${engines.copilot || 0} · opencode ${engines.opencode || 0} · Working ${stats.open || 0} · Waiting ${stats.waiting || 0} · Idle ${stats.idle || 0} · Completed ${stats.completed != null ? stats.completed : (stats.done || 0)} · Failed ${stats.failed || 0}</text>
  <text x="${graphW + 24}" y="200" fill="#94a3b8" font-size="10" letter-spacing="0.08em" font-family="ui-sans-serif, system-ui, sans-serif">LAST 24H</text>
  <path d="${spark24}" fill="none" stroke="#2dd4bf" stroke-width="1.5"/>
  <text x="${graphW + 24}" y="270" fill="#94a3b8" font-size="10" letter-spacing="0.08em" font-family="ui-sans-serif, system-ui, sans-serif">LAST 7D</text>
  <path d="${spark7}" fill="none" stroke="#38bdf8" stroke-width="1.5"/>
  <text x="${graphW + 24}" y="340" fill="#94a3b8" font-size="10" letter-spacing="0.08em" font-family="ui-sans-serif, system-ui, sans-serif">RECENT</text>
  ${eventLines}
</svg>
`;
}

function renderHtmlDocument(state) {
  const css = readAsset('dashboard.css');
  const dataJson = JSON.stringify(state).replace(/</g, '\\u003c');
  const title = state && state.space ? `aflt live · ${state.space}` : 'aflt live';
  return readAsset('index.html')
    .replace('<title>aflt live</title>', `<title>${escapeXml(title)}</title>`)
    .replace('<div class="brand">aflt live</div>', `<div class="brand">${escapeXml(title)}</div>`)
    .replace('<link rel="stylesheet" href="/dashboard.css"/>', () => `<style>${css}</style>`)
    .replace('<script src="/marked.min.js"></script>', () =>
      `<script>${readAsset('marked.min.js')}</script>`)
    .replace('<script src="/dashboard.js"></script>', () =>
      `<script type="application/json" id="aflt-dashboard-data">${dataJson}</script>\n` +
      `<script>${readAsset('dashboard.js')}</script>`);
}


const SNAPSHOT_VIEWS = ['graph', 'history', 'loops'];

/**
 * aflt dashboard --snapshot extras (issue #52): --view graph|history|loops
 * picks the view a snapshot shows; --loop <name> scopes it to one loop.
 * Both only apply to a snapshot.
 * @returns {{ view: string|null, loop: string|null } | { error: string }}
 */
function parseSnapshotOptions(flags = {}, { snapshot = null } = {}) {
  const viewGiven = flags.view != null && flags.view !== false;
  const loopGiven = flags.loop != null && flags.loop !== false;
  if ((viewGiven || loopGiven) && !snapshot) {
    return { error: 'aflt dashboard: --view and --loop only apply to --snapshot <file.svg|html>' };
  }
  let view = null;
  if (viewGiven) {
    if (flags.view === true) return { error: '--view requires graph, history, or loops' };
    view = String(flags.view).trim().toLowerCase();
    if (!SNAPSHOT_VIEWS.includes(view)) {
      return { error: '--view must be graph, history, or loops (got "' + flags.view + '")' };
    }
  }
  let loop = null;
  if (loopGiven) {
    if (flags.loop === true || !String(flags.loop).trim()) return { error: '--loop requires a loop name' };
    loop = String(flags.loop).trim();
  }
  return { view, loop };
}

/**
 * Add the Loops view data to a snapshot state: the full Loops detail (phases,
 * attempts, eval scores, needs_human reason) for each loop, so an offline HTML
 * snapshot can show the Loops tab without calling /api/loops/:name.
 * --loop keeps only that loop (and opens the Loops view); --view sets the
 * view the HTML snapshot opens on.
 */
function prepareSnapshotState(state, opts = {}) {
  const wanted = opts.loop ? String(opts.loop) : null;
  const view = opts.view || (wanted ? 'loops' : null);
  const base = state && typeof state === 'object' ? state : {};
  const rows = base.loops && Array.isArray(base.loops.loops) ? base.loops.loops : [];
  const selected = wanted ? rows.filter((r) => r && r.name === wanted) : rows;
  if (wanted && !selected.length) {
    const known = rows.map((r) => r && r.name).filter(Boolean);
    const err = new Error(
      'no loop "' + wanted + '" in this space' + (known.length ? ' (loops: ' + known.join(', ') + ')' : '')
    );
    err.code = 'DASHBOARD_SNAPSHOT_LOOP';
    throw err;
  }
  const details = {};
  for (const row of selected) {
    if (!row || !row.name) continue;
    try {
      const detail = loopLib.statusReport(row.name);
      details[row.name] = detail && detail.ok !== false && detail.name ? detail : row;
    } catch (_) {
      details[row.name] = row;
    }
  }
  const next = {
    ...base,
    loops: { ...(base.loops || { ok: true }), loops: selected },
    loopDetails: details,
  };
  if (view) next.defaultView = view;
  if (wanted) next.snapshotLoop = wanted;
  return next;
}

function loopStatusSvgColor(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'passed' || s === 'completed' || s === 'done') return stateColor('completed');
  if (s === 'running') return stateColor('working');
  if (s === 'waiting' || s === 'needs_human') return stateColor('waiting');
  if (s === 'failed' || s === 'stopped' || s === 'error') return stateColor('failed');
  return stateColor('idle');
}

function wrapSvgText(value, maxChars) {
  const words = String(value || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function svgPhaseLabel(p) {
  const id = String(p.id || '');
  const title = p.title ? String(p.title) : '';
  return title && title !== id ? id + ' · ' + title : id;
}

function svgClip(value, maxChars) {
  const s = String(value == null ? '' : value);
  return s.length > maxChars ? s.slice(0, Math.max(0, maxChars - 1)) + '…' : s;
}

function svgText(x, yy, str, o = {}) {
  return (
    '<text x="' + x + '" y="' + yy + '" fill="' + (o.fill || '#e2e8f0') + '" font-size="' + (o.size || 13) +
    '" font-family="' + (o.font || 'ui-sans-serif, system-ui, sans-serif') + '"' +
    (o.weight ? ' font-weight="' + o.weight + '"' : '') +
    (o.anchor ? ' text-anchor="' + o.anchor + '"' : '') +
    '>' + escapeXml(str) + '</text>'
  );
}

/**
 * Standalone SVG snapshot of the Loops view (issue #52): one block per loop
 * with status, attempt and the needs_human / diagnosis reason, then a table of
 * its phases with status, attempts and eval score.
 */
function renderLoopsSvg(state, opts = {}) {
  const width = opts.width || 1200;
  const left = 40;
  const right = width - 40;
  const cols = { phase: left + 16, status: left + 520, attempts: left + 700, score: left + 860 };
  const mono = "Consolas, 'Courier New', Courier, monospace";
  const rows = state && state.loops && Array.isArray(state.loops.loops) ? state.loops.loops : [];
  const details = (state && state.loopDetails) || {};
  const out = [];
  let y = 118;

  if (!rows.length) {
    out.push(svgText(left, y, 'No loops in this space.', { fill: '#94a3b8', size: 16 }));
    y += 40;
  }

  for (const row of rows) {
    if (!row || !row.name) continue;
    const d = details[row.name] && typeof details[row.name] === 'object' ? details[row.name] : row;
    const status = String(d.status || row.status || 'unknown');
    const top = y - 26;
    const block = [];
    let by = y;
    block.push(svgText(left + 16, by, row.name, { fill: '#f8fafc', size: 20, weight: '600' }));
    block.push(svgText(right - 16, by, status, { fill: loopStatusSvgColor(status), size: 18, weight: '600', anchor: 'end' }));
    by += 24;

    const phaseLabel = d.phaseTitle && d.phaseId && d.phaseTitle !== d.phaseId
      ? d.phaseId + ' · ' + d.phaseTitle
      : d.phaseId || d.lastPhaseId || null;
    const meta = [
      d.engine ? d.engine + (d.model ? '/' + d.model : '') : null,
      phaseLabel && status !== 'completed' ? 'phase ' + phaseLabel : null,
      d.attempt != null ? 'attempt ' + d.attempt : null,
      d.runsUsed != null ? 'runs ' + d.runsUsed : null,
      d.phaseCount != null ? d.phaseCount + ' phase' + (d.phaseCount === 1 ? '' : 's') : null,
    ].filter(Boolean);
    if (meta.length) {
      block.push(svgText(left + 16, by, meta.join(' · '), { fill: '#94a3b8', size: 12 }));
      by += 22;
    }

    const diag = d.diagnosis || row.diagnosis || null;
    const reason = diag && diag.reason ? String(diag.reason) : d.lastError ? String(d.lastError) : null;
    if (reason) {
      const color = status === 'needs_human' || (diag && diag.severity === 'warning')
        ? stateColor('waiting')
        : diag && diag.severity === 'error'
          ? stateColor('failed')
          : '#cbd5e1';
      for (const line of wrapSvgText(reason, 140).slice(0, 4)) {
        block.push(svgText(left + 16, by, line, { fill: color, size: 13 }));
        by += 18;
      }
      by += 4;
    }

    const pipeline = Array.isArray(d.pipeline) ? d.pipeline : [];
    by += 6;
    block.push(svgText(cols.phase, by, 'PHASE', { fill: '#64748b', size: 10 }));
    block.push(svgText(cols.status, by, 'STATUS', { fill: '#64748b', size: 10 }));
    block.push(svgText(cols.attempts, by, 'ATTEMPTS', { fill: '#64748b', size: 10 }));
    block.push(svgText(cols.score, by, 'EVAL SCORE', { fill: '#64748b', size: 10 }));
    by += 8;
    block.push('<line x1="' + (left + 16) + '" y1="' + by + '" x2="' + (right - 16) + '" y2="' + by + '" stroke="rgba(148,163,184,0.25)"/>');
    by += 20;
    if (!pipeline.length) {
      block.push(svgText(cols.phase, by, 'No phases', { fill: '#64748b', size: 12 }));
      by += 24;
    }
    for (const p of pipeline) {
      if (!p) continue;
      const label = svgClip(svgPhaseLabel(p) + (p.current ? '  (current)' : ''), 70);
      block.push(svgText(cols.phase, by, label, { fill: p.current ? '#f8fafc' : '#cbd5e1', size: 13, font: mono }));
      const ps = String(p.status || 'pending');
      block.push(svgText(cols.status, by, ps, { fill: loopStatusSvgColor(ps), size: 13 }));
      block.push(svgText(cols.attempts, by, p.attempts != null ? String(p.attempts) : '—', { fill: '#cbd5e1', size: 13 }));
      block.push(
        svgText(cols.score, by, p.evalScore != null && Number.isFinite(Number(p.evalScore)) ? String(p.evalScore) : '—', {
          fill: '#cbd5e1',
          size: 13,
        })
      );
      by += 22;
      const note = p.lastError ? String(p.lastError).split('\n')[0] : null;
      if (note) {
        block.push(svgText(cols.phase + 16, by - 4, svgClip(note, 120), { fill: stateColor('failed'), size: 11 }));
        by += 16;
      }
    }
    const bottom = by + 4;
    block.unshift(
      '<rect x="' + left + '" y="' + top + '" width="' + (right - left) + '" height="' + (bottom - top) +
      '" rx="8" fill="rgba(15,23,42,0.75)" stroke="rgba(45,212,191,0.18)"/>'
    );
    out.push(...block);
    y = bottom + 40;
  }

  const height = Math.max(320, y - 8);
  const space = state && state.space ? String(state.space) : '';
  const stamp = formatSnapshotStamp(state && state.generatedAt);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">',
    '  <defs>',
    '    <linearGradient id="loops-bg" x1="0" y1="0" x2="0" y2="1">',
    '      <stop offset="0%" stop-color="#0f172a"/>',
    '      <stop offset="100%" stop-color="#020617"/>',
    '    </linearGradient>',
    '  </defs>',
    '  <rect width="' + width + '" height="' + height + '" fill="url(#loops-bg)"/>',
    '  ' + svgText(left, 52, space ? 'aflt loops · ' + space : 'aflt loops', { fill: '#f8fafc', size: 24, weight: '600' }),
    '  ' + svgText(left, 76, (space ? 'space ' + space + ' · ' : '') + 'local · snapshot ' + stamp, { fill: '#64748b', size: 11 }),
    '  ' + out.join('\n  '),
    '</svg>',
    '',
  ].join('\n');
}

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="7" fill="#1f6feb"/>' +
  '<path d="M9 22l7-12 7 12" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M12 18h8" stroke="#fff" stroke-width="3" stroke-linecap="round"/></svg>';

function readAsset(name) {
  return fs.readFileSync(path.join(ASSET_DIR, name), 'utf8');
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.js') return 'application/javascript; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  return 'application/octet-stream';
}

function writeSnapshot(filePath, state, opts = {}) {
  const abs = path.resolve(expandUserPath(filePath));
  const ext = path.extname(abs).toLowerCase();
  const prepared = prepareSnapshotState(state, opts);
  const loopsView = (opts.view || (opts.loop ? 'loops' : null)) === 'loops';
  let body;
  if (ext === '.svg') {
    body = loopsView ? renderLoopsSvg(prepared) : renderSvg(prepared);
  } else if (ext === '.html' || ext === '.htm') {
    body = renderHtmlDocument(prepared);
  } else {
    const err = new Error(
      `unsupported snapshot extension "${ext || '(none)'}"; use .svg or .html`
    );
    err.code = 'DASHBOARD_SNAPSHOT_EXT';
    throw err;
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, 'utf8');
  return abs;
}

/**
 * Create the HTTP server (does not listen yet).
 * @returns {{ server: http.Server, close: () => Promise<void>, getState: () => object }}
 */
function createDashboardServer(opts = {}) {
  // Dashboard serves from the fleet root with no space bound by default.
  // --space / project space only preselects the UI; it does not
  // restrict reads or writes.
  const serveCtx = viewSpaceLib.serveSpaceContext({
    name: opts.serveSpaceName !== undefined ? opts.serveSpaceName : null,
    home: opts.serveHome || defaultFleetDir(),
    preselectedSpace:
      opts.preselectedSpace !== undefined
        ? opts.preselectedSpace
        : null,
  });
  const schedulerDryRun = Boolean(
    opts.schedulerDryRun != null
      ? opts.schedulerDryRun
      : process.env.AFLT_SCHEDULER_DRY_RUN === '1' ||
          String(process.env.AFLT_SCHEDULER_DRY_RUN || '').toLowerCase() === 'true'
  );
  let boundServePort = opts.port != null && Number(opts.port) > 0 ? Number(opts.port) : null;
  const herdrFocusToken = crypto.randomBytes(32).toString('hex');
  const actionToken = herdrFocusToken;
  let focusingHerdr = false;
  let mutating = false;
  const waitingState = new Map();
  const completionCache = new Map();
  const collect = typeof opts.collect === 'function' ? opts.collect : () => collectState({ ...opts, waitingState, completionCache });
  function spacesApiOpts(extra = {}) {
    return {
      host: opts.host,
      bindHost: opts.host,
      servePort: boundServePort,
      requestHost: extra.requestHost,
      fleetRoot: serveCtx.home || defaultFleetDir(),
      ...extra,
    };
  }

  function collectForView(view, extra = {}) {
    const base = {
      ...opts,
      // Capture / waiting caches apply to whichever space is being viewed —
      // there is no serve-home-only path anymore.
      waitingState,
      completionCache,
      captureCompletions: Boolean(opts.captureCompletions),
      dashboardHost: opts.host,
      servePort: boundServePort,
      fleetRoot: serveCtx.home || defaultFleetDir(),
      ...extra,
    };
    if (typeof opts.collect === 'function') {
      return viewSpaceLib.collectStateForView(view, serveCtx, () => opts.collect(), base);
    }
    return viewSpaceLib.collectStateForView(
      view,
      serveCtx,
      (o) => collectState({ ...base, ...o }),
      base
    );
  }
  const sseClients = new Set();
  let lastPayload = null;
  const usageCache = dashboardUsage.createUsageCache();
  let lastRegistryMtime = null;
  let closed = false;
  let watchHandle = null;
  let pollTimer = null;
  let sseTimer = null;
  let spaceScanTimer = null;
  // Deprecated: the dashboard used to start and restart loop runners itself.
  // aflt now starts its own runners (ensureLoopRunner); this in-process loop
  // starter is off unless `--run-loops` (opts.loopScheduler === true) asks for
  // it, and goes away in the next release.
  const loopSchedulerEnabled = opts.loopScheduler === true || (opts.loopScheduler !== false && schedulerDryRun);
  // Legacy single-home handle (tests may inject). Production uses spaceSchedulers only.
  const loopScheduler =
    opts.loopSchedulerHandle !== undefined
      ? opts.loopSchedulerHandle
      : null;
  // Per-space schedulers keyed by resolved space home. Acquired under a
  // scheduler.lease so a live per-space dashboard keeps ownership.
  const spaceSchedulers = new Map();

  function attachedHomesSnapshot() {
    const out = {};
    for (const home of spaceSchedulers.keys()) out[home] = true;
    if (loopScheduler && serveCtx.name && serveCtx.home) {
      out[path.resolve(serveCtx.home)] = true;
    }
    return out;
  }

  function schedulerForView(view) {
    if (!loopSchedulerEnabled && !loopScheduler) return null;
    if (!view || view.empty || view.needsSpace || !view.home) return null;
    const home = path.resolve(view.home);
    if (spaceSchedulers.has(home)) return spaceSchedulers.get(home);
    // Injected single-home scheduler for hermetic tests that still pass a handle.
    if (loopScheduler && viewSpaceLib.viewMatchesServe(view, serveCtx)) return loopScheduler;
    return null;
  }

  function createSchedulerForSpace(spaceName, home) {
    const resolved = path.resolve(home);
    const env = loopSpaceRunner.spaceChildEnv(resolved);
    const runFn =
      typeof opts.spawnLoopResume === 'function' ? opts.spawnLoopResume : loopSpaceRunner.spawnLoopResume;
    // In-process resume only when this process's AGENTFLEET_HOME is that space
    // (legacy per-space dashboard / tests). Otherwise always spawn a child.
    const sameHome =
      path.resolve(String(process.env.AGENTFLEET_HOME || defaultFleetDir())) === resolved &&
      Boolean(spaceName);
    const inProcessResume =
      sameHome && typeof opts.resumeLoop === 'function'
        ? opts.resumeLoop
        : sameHome
          ? (name, runOpts) => loopLib.resumeLoop(name, { ...runOpts, env })
          : null;
    return createLoopScheduler({
      pollMs: opts.loopSchedulerPollMs,
      dryRun: schedulerDryRun,
      listCandidates:
        typeof opts.listSchedulerCandidates === 'function' && sameHome
          ? opts.listSchedulerCandidates
          : () => loopLib.listSchedulerCandidates({ env, dryRun: schedulerDryRun }),
      statusReport: (name) => loopLib.statusReportForHome(resolved, name),
      resumeLoop: inProcessResume
        ? (name) => inProcessResume(name, { resume: true })
        : (name) => runFn(name, { home: resolved, space: spaceName, env }),
      onError: opts.onLoopSchedulerError,
    });
  }

  function leaseOptsForSpace(spaceName, home) {
    return {
      space: spaceName,
      fleetRoot: serveCtx.home || defaultFleetDir(),
      logUnknownFleet: true,
    };
  }

  function ensureSchedulerForView(view) {
    if (!loopSchedulerEnabled && !loopScheduler) return null;
    if (!view || view.empty || view.needsSpace || !view.home || !view.name) return null;
    const existing = schedulerForView(view);
    if (existing) return existing;
    const home = path.resolve(view.home);
    const lease = schedulerLease.tryAcquireSchedulerLease(home, leaseOptsForSpace(view.name, home));
    if (!lease.ok) return null;
    const sched = createSchedulerForSpace(view.name, home);
    spaceSchedulers.set(home, sched);
    sched.start();
    return sched;
  }

  function kickSchedulerForView(view) {
    const sched = ensureSchedulerForView(view);
    if (!sched) return;
    Promise.resolve()
      .then(() => sched.tick())
      .catch(() => {});
  }

  /**
   * After a loop signal that should keep the loop moving, make sure a runner
   * exists: the same `ensureLoopRunner` call `aflt loop approve|retry|start`
   * makes. Returns its result (null when the deprecated in-process loop
   * starter handles the view instead).
   */
  function ensureRunnerForView(view, name, extra = {}) {
    if (loopSchedulerEnabled || loopScheduler) {
      kickSchedulerForView(view);
      if (schedulerForView(view)) return null;
    }
    if (!view || !view.home || !name) return null;
    try {
      return (opts.ensureLoopRunner || runnerEnsure.ensureLoopRunner)(name, {
        home: view.home,
        space: view.name || null,
        source: 'aflt dashboard',
        ...(typeof opts.spawnLoopRunner === 'function' ? { spawn: opts.spawnLoopRunner } : {}),
        ...extra,
      });
    } catch (err) {
      return { ok: false, started: false, error: String(err && err.message ? err.message : err) };
    }
  }

  /**
   * Discover named spaces and attach a scheduler for each home whose lease we
   * can hold. Skips spaces already owned by another live dashboard process.
   */
  function scanAndAttachSpaceSchedulers() {
    if (closed || (!loopSchedulerEnabled && !loopScheduler)) return { attached: [], skipped: [] };
    const attached = [];
    const skipped = [];
    let dirs = [];
    try {
      dirs = spaceLib.listNamedSpaceDirs();
    } catch (_) {
      return { attached, skipped };
    }
    // Kick fleet-root legacy serveSpace probe early so later ticks can hold.
    try {
      schedulerLease.fleetRootLegacyHold({ fleetRoot: serveCtx.home || defaultFleetDir() });
    } catch (_) {
      /* ignore */
    }
    for (const row of dirs) {
      if (!row || !row.name || !row.path) continue;
      const home = path.resolve(row.path);
      const lOpts = leaseOptsForSpace(row.name, home);
      if (spaceSchedulers.has(home)) {
        // Refresh lease ownership.
        schedulerLease.tryAcquireSchedulerLease(home, lOpts);
        continue;
      }
      const lease = schedulerLease.tryAcquireSchedulerLease(home, lOpts);
      if (!lease.ok) {
        skipped.push({
          space: row.name,
          reason: lease.reason,
          holder: lease.holder || null,
          legacy: Boolean(lease.legacy),
        });
        continue;
      }
      const sched = createSchedulerForSpace(row.name, home);
      spaceSchedulers.set(home, sched);
      sched.start();
      attached.push(row.name);
    }
    return { attached, skipped };
  }

  function schedulerStatusSnapshot() {
    const spaces = {};
    let dirs = [];
    try {
      dirs = spaceLib.listNamedSpaceDirs();
    } catch (_) {
      dirs = [];
    }
    for (const row of dirs) {
      if (!row || !row.name || !row.path) continue;
      const home = path.resolve(row.path);
      const lease = schedulerLease.leaseStatusForHome(home, leaseOptsForSpace(row.name, home));
      const sched = spaceSchedulers.get(home) || null;
      const attachedHere = Boolean(sched);
      let status = 'not-attached';
      if (attachedHere) status = 'attached';
      else if (lease.held && lease.holder) {
        status =
          lease.reason === 'legacy-dashboard' || lease.legacy
            ? 'legacy-dashboard'
            : lease.reason === 'other-dashboard'
              ? 'other-dashboard'
              : 'held-other';
      }
      spaces[row.name] = {
        ...lease,
        attachedHere,
        status,
        dryRun: schedulerDryRun,
        wouldResume: sched && typeof sched.wouldResume !== 'undefined' ? sched.wouldResume : [],
      };
    }
    return {
      dryRun: schedulerDryRun,
      attachedHomes: Object.keys(attachedHomesSnapshot()),
      spaces,
    };
  }

  function registryMtime() {
    try {
      return fs.statSync(registryPath()).mtimeMs;
    } catch (_) {
      return null;
    }
  }

  function refresh(reason) {
    if (closed) return lastPayload;
    try {
      // SSE carries the picker / needs-space shell when no space is bound;
      // named views poll /api/state?space= themselves.
      const view = serveCtx.name
        ? { name: serveCtx.name, home: spaceLib.spaceHomeDir(serveCtx.name), empty: false, needsSpace: false }
        : { name: null, home: null, empty: false, needsSpace: true };
      // If there are zero spaces, use the empty sentinel.
      try {
        if (!spaceLib.listNamedSpaceDirs().length) {
          view.empty = true;
          view.needsSpace = false;
        }
      } catch (_) {
        /* ignore */
      }
      lastPayload = {
        ...collectForView(view),
        actions: { herdrFocusToken, actionToken },
      };
    } catch (err) {
      lastPayload = {
        generatedAt: nowIso(),
        error: String(err && err.message ? err.message : err),
        defaultView: 'history',
        views: ['history', 'graph'],
        historySort: 'recent',
        historyTree: { sort: 'recent', range: { start: nowIso(), end: nowIso() }, projects: [] },
        messages: { ...MESSAGES_HOOK },
        checkpoints: {
          projects: [],
          missing: 0,
          overdue: 0,
          retryDue: 0,
          docBotQueue: { pending: 0, batches: 0, batchesAcked: 0 },
          docBotNotify: agentDocs.DOC_BOT_NOTIFY_DEFERRED,
        },
        stats: {
          activeProjects: 0,
          runningSessions: 0,
          engines: { cursor: 0, copilot: 0 },
          open: 0,
          idle: 0,
          done: 0,
          failed: 0,
          sessions: 0,
          projects: 0,
        },
        projects: [],
        sessions: [],
        links: [],
        sparkline24h: new Array(24).fill(0),
        sparkline7d: new Array(7).fill(0),
        events: [],
        memory: { present: false, recordCount: 0 },
      };
    }
    const data = `data: ${JSON.stringify(lastPayload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(data);
      } catch (_) {
        sseClients.delete(res);
      }
    }
    return lastPayload;
  }

  function checkRegistryChange() {
    const mt = registryMtime();
    if (mt != null && mt !== lastRegistryMtime) {
      lastRegistryMtime = mt;
      refresh('registry');
    }
  }

  function readJsonBody(req, limit = 64 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (!chunks.length) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (err) {
          reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
        }
      });
      req.on('error', reject);
    });
  }

  function dashboardHostAllowed(req) {
    const raw = req.headers && req.headers.host;
    if (!raw || typeof raw !== 'string') return false;
    let hostname = '';
    try {
      hostname = new URL(`http://${raw}`).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch (_) {
      return false;
    }
    if (!hostname) return false;
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
    const bind = String(opts.host != null ? opts.host : DEFAULT_HOST)
      .replace(/^\[|\]$/g, '')
      .toLowerCase();
    if (bind === '0.0.0.0' || bind === '::' || bind === '::0') return true;
    return hostname === bind;
  }

  function isLocalActionRequest(req, u) {
    const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    const hostname = u.hostname.replace(/^\[|\]$/g, '');
    const token = req.headers['x-aflt-action-token'];
    return (
      loopback.has(req.socket.remoteAddress) &&
      ['localhost', '127.0.0.1', '::1'].includes(hostname) &&
      !(req.headers.origin && req.headers.origin !== u.origin) &&
      (token === herdrFocusToken || token === actionToken)
    );
  }

  function enrichmentForId(sessionId) {
    try {
      const state = lastPayload || collect();
      const row = (state.sessions || []).find((s) => s && s.id === sessionId);
      return row && row.herdr ? row.herdr : null;
    } catch (_) {
      return null;
    }
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = u.pathname;

    const jsonReply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };

    // Same Host allowlist as loopback actions, including read endpoints, so a
    // DNS-rebinding page cannot read the dashboard by pointing a hostile name
    // at this process.
    if (!dashboardHostAllowed(req)) {
      jsonReply(403, { error: 'Host is not allowed for this dashboard.' });
      return;
    }

    const viewCtx = viewSpaceLib.viewSpaceFromRequest(u, serveCtx);

    function requestHostname() {
      try {
        return new URL(`http://${req.headers.host || '127.0.0.1'}`).hostname;
      } catch (_) {
        return '127.0.0.1';
      }
    }

    function viewOnServe() {
      return viewSpaceLib.viewMatchesServe(viewCtx, serveCtx);
    }

    function viewWriteEnv() {
      return viewSpaceLib.buildFleetEnv(viewCtx.home, viewCtx.name);
    }

    function rejectEmptyView() {
      if (!viewCtx || !viewCtx.empty) return false;
      jsonReply(404, {
        ok: false,
        error: 'No named spaces yet. Create one with: aflt space create <name>',
        noSpaces: true,
        dashboard: {
          serveSpace: serveCtx.name,
          viewSpace: null,
          preselectedSpace: serveCtx.preselectedSpace || null,
          noSpaces: true,
          needsSpace: false,
          spaces: viewSpaceLib.listSpacesForApi(serveCtx, {
            host: opts.host,
            bindHost: opts.host,
            servePort: boundServePort,
            requestHost: requestHostname(),
          }).spaces,
        },
      });
      return true;
    }

    function rejectNeedsSpace() {
      if (!viewCtx || !viewCtx.needsSpace) return false;
      jsonReply(400, {
        ok: false,
        error: 'Choose a space to continue.',
        code: 'CHOOSE_SPACE',
        needsSpace: true,
        chooseSpace: true,
        preselectedSpace: serveCtx.preselectedSpace || null,
        spaces: viewSpaceLib.listSpacesForApi(serveCtx, {
          host: opts.host,
          bindHost: opts.host,
          servePort: boundServePort,
          requestHost: requestHostname(),
        }).spaces,
        dashboard: {
          serveSpace: serveCtx.name,
          viewSpace: null,
          preselectedSpace: serveCtx.preselectedSpace || null,
          needsSpace: true,
          noSpaces: false,
        },
      });
      return true;
    }

    function appendWriteMeta(body) {
      return {
        ...body,
        viewWrite: viewSpaceLib.writeMetaForView(viewCtx, serveCtx, {
          servePort: boundServePort,
          bindHost: opts.host,
          requestHost: requestHostname(),
        }),
      };
    }

    function stateAfterMutation() {
      if (viewOnServe()) {
        lastRegistryMtime = registryMtime();
        return refresh('mutation');
      }
      return {
        ...collectForView(viewCtx, {
          requestHost: requestHostname(),
        }),
        actions: { herdrFocusToken, actionToken },
      };
    }

    // Making-of viewer for loops (read-only; respects ?space= view).
    if (pathname === '/making-of' || pathname.startsWith('/making-of/')) {
      if (viewCtx.empty) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(
          '<!doctype html><meta charset="utf-8"/><title>aflt · no spaces</title>' +
            '<body style="font:14px/1.4 system-ui;padding:2rem">' +
            '<h1>No spaces yet</h1>' +
            '<p>Create one with <code>aflt space create &lt;name&gt;</code>, then reload.</p>' +
            '<p><a href="/">← dashboard</a></p></body>'
        );
        return;
      }
      if (viewCtx.needsSpace) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(
          '<!doctype html><meta charset="utf-8"/><title>aflt · choose a space</title>' +
            '<body style="font:14px/1.4 system-ui;padding:2rem">' +
            '<h1>Choose a space</h1>' +
            '<p>Open the dashboard and pick a space, or add <code>?space=NAME</code> to this URL.</p>' +
            '<p><a href="/">← dashboard</a></p></body>'
        );
        return;
      }
      (opts.handleMakingOf || require('./making-of').handleMakingOfRequest)(req, res, pathname, {
        back: viewSpaceLib.appendViewSpaceQuery('/', viewCtx.name),
        backLabel: '← dashboard',
        fleetHome: viewCtx.home,
        space: viewCtx.name || null,
        env: viewSpaceLib.buildFleetEnv(viewCtx.home, viewCtx.name),
      });
      return;
    }

    if (pathname === '/api/spaces') {
      if (req.method === 'GET') {
        const payload = viewSpaceLib.listSpacesForApi(serveCtx, {
          host: opts.host,
          bindHost: opts.host,
          servePort: boundServePort,
          requestHost: requestHostname(),
          fleetRoot: serveCtx.home || defaultFleetDir(),
        });
        jsonReply(200, payload);
        return;
      }
      if (req.method === 'POST') {
        if (!isLocalActionRequest(req, u)) {
          jsonReply(403, { error: 'Creating a space requires a request from the local dashboard.' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          jsonReply(err.statusCode || 400, { ok: false, error: err.message || String(err) });
          return;
        }
        const name = body && (body.name || body.space);
        try {
          const created = spaceLib.createSpace(name);
          if (loopSchedulerEnabled) {
            try {
              scanAndAttachSpaceSchedulers();
            } catch (_) {
              /* ignore */
            }
          }
          jsonReply(200, {
            ok: true,
            space: created,
            spaces: viewSpaceLib.listSpacesForApi(serveCtx, {
              host: opts.host,
              bindHost: opts.host,
              servePort: boundServePort,
              requestHost: requestHostname(),
            }).spaces,
          });
        } catch (err) {
          const code = err && err.code === 'SPACE_EXISTS' ? 409 : 400;
          jsonReply(code, {
            ok: false,
            error: err && err.message ? err.message : String(err),
            code: err && err.code ? err.code : 'SPACE_CREATE_FAILED',
          });
        }
        return;
      }
      res.setHeader('Allow', 'GET, POST');
      jsonReply(405, { error: 'Use GET or POST for /api/spaces.' });
      return;
    }

    // Read-only model usage across every space (the data of `aflt usage`, #85). It never
    // uses the viewed space: `?space=` picks the dashboard's space, `?usageSpace=` filters usage.
    if (pathname === '/api/usage') {
      if (req.method !== 'GET') {
        jsonReply(405, { error: 'Use GET for /api/usage.' });
        return;
      }
      try {
        const query = dashboardUsage.parseUsageQuery(u.searchParams);
        jsonReply(
          200,
          dashboardUsage.usagePayload(query, { cache: usageCache, html: u.searchParams.get('html') === '1' })
        );
      } catch (err) {
        const bad = err instanceof dashboardUsage.UsageQueryError || err.code === 'USAGE_UNKNOWN_SPACE';
        jsonReply(bad ? 400 : 500, {
          error: String(err && err.message ? err.message : err),
          code: err.code,
          spaces: Array.isArray(err.spaces) ? err.spaces : undefined,
        });
      }
      return;
    }

    // Read-only empty-space replies (no fleet-root fallback). Mutations still 404 below.
    if (viewCtx.empty && req.method === 'GET' && pathname === '/api/loops') {
      jsonReply(200, {
        ok: true,
        loops: [],
        definitionsDir: null,
        noSpaces: true,
        ...(loopSchedulerEnabled
          ? { scheduler: { enabled: true, closed: true, pollMs: null, runners: [] } }
          : {}),
      });
      return;
    }
    if (viewCtx.empty && req.method === 'GET' && pathname === '/api/loops/definitions') {
      jsonReply(200, { definitions: [], noSpaces: true });
      return;
    }
    if (viewCtx.needsSpace && req.method === 'GET' && pathname === '/api/loops') {
      jsonReply(200, {
        ok: true,
        loops: [],
        definitionsDir: null,
        needsSpace: true,
        chooseSpace: true,
        spaces: viewSpaceLib.listSpacesForApi(serveCtx, {
          host: opts.host,
          bindHost: opts.host,
          servePort: boundServePort,
          requestHost: requestHostname(),
        }).spaces,
        ...(loopSchedulerEnabled
          ? { scheduler: { enabled: true, closed: true, pollMs: null, runners: [] } }
          : {}),
      });
      return;
    }
    // /api/history without session/project still returns 400 (eval contract); with args → 404 empty.
    if (viewCtx.empty && req.method === 'GET' && pathname === '/api/history') {
      const sessionId = u.searchParams.get('session') || u.searchParams.get('sessionId');
      const project = u.searchParams.get('project');
      if (!sessionId && !project) {
        jsonReply(400, { error: 'Provide ?session=<id> or ?project=<name>' });
        return;
      }
      if (rejectEmptyView()) return;
    }

    // State/dashboard GETs tolerate empty / needs-space; other APIs need a named view.
    if (
      (viewCtx.empty || viewCtx.needsSpace) &&
      pathname.startsWith('/api/') &&
      pathname !== '/api/state' &&
      pathname !== '/api/dashboard' &&
      pathname !== '/api/spaces'
    ) {
      if (rejectEmptyView()) return;
      if (rejectNeedsSpace()) return;
    }

    if (pathname.startsWith('/api/herdr/focus/')) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        jsonReply(405, { error: 'Use POST to focus a Herdr terminal.' });
        return;
      }
      if (!isLocalActionRequest(req, u)) {
        jsonReply(403, { error: 'Herdr focus requires a request from the local dashboard. Refresh the page and try again.' });
        return;
      }
      let session;
      try {
        const id = decodeURIComponent(pathname.slice('/api/herdr/focus/'.length));
        const viewSessions = viewSpaceLib.loadRegistrySessions(viewCtx.home);
        session = registry.findExactInSessions(viewSessions, id);
        if (session && session.id !== id) session = null;
      } catch (err) {
        jsonReply(400, { error: `Invalid session: ${err.message}` });
        return;
      }
      if (!session) {
        jsonReply(404, { error: 'This session is no longer registered.' });
        return;
      }
      if (focusingHerdr) {
        jsonReply(409, { error: 'Another Herdr terminal is being opened. Try again shortly.' });
        return;
      }
      focusingHerdr = true;
      try {
        const result = await (opts.focusHerdrSession || focusHerdrSession)(session);
        jsonReply(200, { ok: true, ...result });
      } catch (err) {
        jsonReply(502, { error: String(err.message || err) });
      } finally {
        focusingHerdr = false;
      }
      return;
    }

    // --- loop scheduler / UI API (milestone 2–3) ---
    if (pathname === '/api/loops') {
      if (req.method === 'GET') {
        try {
          const report = viewSpaceLib.viewMatchesServe(viewCtx, serveCtx)
            ? (opts.loopStatusReport || loopLib.statusReport)(null, {
                space: viewCtx.name,
                home: viewCtx.home,
              })
            : loopLib.statusReportForHome(viewCtx.home, null, { space: viewCtx.name });
          const viewSched = schedulerForView(viewCtx);
          const sched = viewSched
            ? { ...viewSched.getStatus(), pollMs: viewSched.pollMs }
            : { runners: [], closed: true };
          const snap = loopSchedulerEnabled ? schedulerStatusSnapshot() : { spaces: {} };
          const spaceSnap =
            viewCtx.name && snap.spaces && snap.spaces[viewCtx.name]
              ? snap.spaces[viewCtx.name]
              : null;
          const attached =
            Boolean(viewSched) ||
            Boolean(spaceSnap && (spaceSnap.attachedHere || spaceSnap.heldHere));
          const status =
            (spaceSnap && spaceSnap.status) ||
            (attached ? 'attached' : 'not-attached');
          const holder =
            (spaceSnap && spaceSnap.holder) ||
            (attached
              ? { pid: process.pid, host: require('os').hostname() }
              : null);
          const payload = {
            ok: true,
            loops: report.loops || [],
            definitionsDir: viewSpaceLib.definitionsDirForHome(viewCtx.home),
          };
          if (loopSchedulerEnabled) {
            payload.scheduler = {
              enabled: attached,
              attached,
              dryRun: Boolean(schedulerDryRun || (spaceSnap && spaceSnap.dryRun)),
              status,
              holder,
              closed: Boolean(sched.closed),
              pollMs: sched.pollMs != null ? sched.pollMs : null,
              runners: sched.runners || [],
              wouldResume: Array.isArray(spaceSnap && spaceSnap.wouldResume)
                ? spaceSnap.wouldResume
                : [],
            };
          }
          jsonReply(200, payload);
        } catch (err) {
          jsonReply(500, { error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      if (req.method === 'POST') {
        // Save a new/updated loop definition (validated; allowed dirs only).
        if (!isLocalActionRequest(req, u)) {
          jsonReply(403, {
            error:
              'Saving a loop requires a request from the local dashboard. Refresh the page and try again.',
          });
          return;
        }
        let body = {};
        try {
          body = await readJsonBody(req, 256 * 1024);
        } catch (err) {
          jsonReply(err.statusCode || 400, { error: String(err.message || err) });
          return;
        }
        const raw = body.definition != null ? body.definition : body;
        const defDir = viewSpaceLib.definitionsDirForHome(viewCtx.home);
        try {
          const result = (opts.loopSave || loopLib.saveDefinition)(raw, {
            checkCwd: body.checkCwd !== false,
            checkPromptFiles: body.checkPromptFiles !== false,
            definitionsDir: body.definitionsDir || defDir,
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (!result.ok) {
            jsonReply(400, {
              ok: false,
              errors: result.errors || [result.error || 'validation failed'],
              warnings: result.warnings || [],
            });
            return;
          }
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              path: result.path,
              name: result.definition && result.definition.name,
              warnings: result.warnings || [],
              definition: result.writable || null,
            })
          );
        } catch (err) {
          jsonReply(500, { error: String(err && err.message ? err.message : err) });
        }
        return;
      }
      res.setHeader('Allow', 'GET, POST');
      jsonReply(405, { error: 'Use GET or POST for /api/loops.' });
      return;
    }

    if (pathname === '/api/loops/definitions') {
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET');
        jsonReply(405, { error: 'Use GET for /api/loops/definitions.' });
        return;
      }
      try {
        const defDir = viewSpaceLib.definitionsDirForHome(viewCtx.home);
        const listed = (opts.loopListDefinitions || loopLib.listSavedDefinitions)({
          definitionsDir: defDir,
          home: viewCtx.home,
        });
        jsonReply(200, listed);
      } catch (err) {
        jsonReply(500, { error: String(err && err.message ? err.message : err) });
      }
      return;
    }

    if (pathname === '/api/loops/start') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        jsonReply(405, { error: 'Use POST for /api/loops/start.' });
        return;
      }
      if (!isLocalActionRequest(req, u)) {
        jsonReply(403, {
          error:
            'Starting a loop requires a request from the local dashboard. Refresh the page and try again.',
        });
        return;
      }
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        jsonReply(err.statusCode || 400, { error: String(err.message || err) });
        return;
      }
      try {
        let result;
        const startOpts = {
          fresh: Boolean(body.fresh),
          home: viewCtx.home,
          env: viewWriteEnv(),
        };
        if (body.path != null && String(body.path).trim()) {
          result = (opts.loopStart || loopLib.startFromPath)(String(body.path).trim(), {
            ...startOpts,
            requireAllowedPath: body.requireAllowedPath === false ? false : true,
          });
        } else if (body.name != null && String(body.name).trim()) {
          const loaded = (opts.loopLoadDefinition || loopLib.loadSavedDefinition)(
            String(body.name).trim(),
            {
              definitionsDir: viewSpaceLib.definitionsDirForHome(viewCtx.home),
              home: viewCtx.home,
            }
          );
          if (!loaded.ok) {
            jsonReply(404, { error: loaded.error || 'definition not found' });
            return;
          }
          result = (opts.loopStart || loopLib.startFromPath)(loaded.path, {
            ...startOpts,
            requireAllowedPath: true,
          });
        } else {
          jsonReply(400, { error: 'Provide { path } or { name }.' });
          return;
        }
        if (!result.ok) {
          const status = result.code === 'LOOP_PATH' ? 403 : result.errors ? 400 : 409;
          jsonReply(status, {
            ok: false,
            error: result.error || 'loop start failed',
            errors: result.errors,
            warnings: result.warnings || [],
          });
          return;
        }
        const startedName = result.state && result.state.name;
        const runner =
          result.state && result.state.status === 'needs_human'
            ? { ok: true, started: false, skipped: 'needs-help' }
            : ensureRunnerForView(viewCtx, startedName);
        jsonReply(
          200,
          appendWriteMeta({
            ok: true,
            name: startedName,
            status: result.status,
            active: result.state ? Boolean(result.state.active) : true,
            path: result.path,
            message: result.message,
            warnings: result.warnings || [],
            runner,
          })
        );
      } catch (err) {
        jsonReply(500, { error: String(err && err.message ? err.message : err) });
      }
      return;
    }

    const loopActionMatch = pathname.match(
      /^\/api\/loops\/([^/]+)(?:\/(pause|resume|stop|approve|definition|budget|retry|model))?$/
    );
    if (loopActionMatch) {
      let loopName;
      try {
        loopName = decodeURIComponent(loopActionMatch[1]);
      } catch (_) {
        jsonReply(400, { error: 'Invalid loop name.' });
        return;
      }
      if (loopLib.RESERVED_LOOP_ROUTE_NAMES.has(loopName)) {
        jsonReply(404, { error: `Unknown loop route: ${loopName}` });
        return;
      }
      const action = loopActionMatch[2] || null;

      if (!action) {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET');
          jsonReply(405, { error: 'Use GET for /api/loops/:name.' });
          return;
        }
        try {
          const report = viewSpaceLib.viewMatchesServe(viewCtx, serveCtx)
            ? (opts.loopStatusReport || loopLib.statusReport)(loopName, {
                space: viewCtx.name,
                home: viewCtx.home,
                env: viewWriteEnv(),
              })
            : loopLib.statusReportForHome(viewCtx.home, loopName, {
                space: viewCtx.name,
              });
          if (!report.ok) {
            jsonReply(404, { error: report.error || 'loop not found' });
            return;
          }
          jsonReply(200, {
            ...report,
            space: viewCtx.name,
            schedulerRunning: Boolean(schedulerForView(viewCtx) && schedulerForView(viewCtx).isRunning(loopName)),
          });
        } catch (err) {
          jsonReply(500, { error: String(err && err.message ? err.message : err) });
        }
        return;
      }

      if (action === 'definition') {
        if (req.method === 'GET') {
          try {
            const defDir = viewSpaceLib.definitionsDirForHome(viewCtx.home);
            const loaded = (opts.loopLoadDefinition || loopLib.loadSavedDefinition)(loopName, {
              definitionsDir: defDir,
              home: viewCtx.home,
            });
            if (!loaded.ok) {
              jsonReply(404, { error: loaded.error || 'definition not found' });
              return;
            }
            jsonReply(200, {
              ok: true,
              name: loopName,
              path: loaded.path,
              source: loaded.source,
              definition: loaded.definition,
            });
          } catch (err) {
            jsonReply(500, { error: String(err && err.message ? err.message : err) });
          }
          return;
        }
        if (req.method === 'POST' || req.method === 'PUT') {
          if (!isLocalActionRequest(req, u)) {
            jsonReply(403, {
              error:
                'Saving a loop requires a request from the local dashboard. Refresh the page and try again.',
            });
            return;
          }
          let body = {};
          try {
            body = await readJsonBody(req, 256 * 1024);
          } catch (err) {
            jsonReply(err.statusCode || 400, { error: String(err.message || err) });
            return;
          }
          const raw = body.definition != null ? body.definition : body;
          if (!raw.name) raw.name = loopName;
          try {
            const result = (opts.loopSave || loopLib.saveDefinition)(raw, {
              checkCwd: body.checkCwd !== false,
              checkPromptFiles: body.checkPromptFiles !== false,
              definitionsDir: viewSpaceLib.definitionsDirForHome(viewCtx.home),
              home: viewCtx.home,
              env: viewWriteEnv(),
            });
            if (!result.ok) {
              jsonReply(400, {
                ok: false,
                errors: result.errors || [result.error || 'validation failed'],
                warnings: result.warnings || [],
              });
              return;
            }
            jsonReply(
              200,
              appendWriteMeta({
                ok: true,
                path: result.path,
                name: result.definition && result.definition.name,
                warnings: result.warnings || [],
                definition: result.writable || null,
              })
            );
          } catch (err) {
            jsonReply(500, { error: String(err && err.message ? err.message : err) });
          }
          return;
        }
        res.setHeader('Allow', 'GET, POST, PUT');
        jsonReply(405, { error: 'Use GET or POST for /api/loops/:name/definition.' });
        return;
      }

      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        jsonReply(405, { error: `Use POST for /api/loops/:name/${action}.` });
        return;
      }
      if (!isLocalActionRequest(req, u)) {
        jsonReply(403, {
          error:
            'Loop control requires a request from the local dashboard. Refresh the page and try again.',
        });
        return;
      }
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch (err) {
        jsonReply(err.statusCode || 400, { error: String(err.message || err) });
        return;
      }
      const loopOpts = { ...body, home: viewCtx.home, env: viewWriteEnv() };
      try {
        let result;
        let runner;
        if (action === 'pause') {
          result = (opts.loopPause || loopLib.requestPause)(loopName, loopOpts);
        } else if (action === 'resume') {
          result = (opts.loopResume || loopLib.requestResume)(loopName, {
            force: Boolean(body.force),
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (result && result.ok && result.status !== 'completed') {
            runner = ensureRunnerForView(viewCtx, loopName, body.force ? { force: true } : {});
          }
        } else if (action === 'stop') {
          result = (opts.loopStop || loopLib.requestStop)(loopName, loopOpts);
        } else if (action === 'approve') {
          result = (opts.loopApprove || loopLib.requestApprove)(loopName, {
            phaseId: body.phaseId,
            force: Boolean(body.force),
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (result && result.notify && typeof result.notify.then === 'function') {
            result.notify.catch(() => {});
          }
          if (result && result.ok) runner = ensureRunnerForView(viewCtx, loopName);
        } else if (action === 'budget') {
          const patch = {};
          if (Object.prototype.hasOwnProperty.call(body, 'maxTokens')) patch.maxTokens = body.maxTokens;
          if (Object.prototype.hasOwnProperty.call(body, 'maxRuns')) patch.maxRuns = body.maxRuns;
          if (Object.prototype.hasOwnProperty.call(body, 'maxHours')) patch.maxHours = body.maxHours;
          if (Object.prototype.hasOwnProperty.call(body, 'maxPhases')) patch.maxPhases = body.maxPhases;
          result = (opts.loopBudget || loopLib.updateLoopBudget)(loopName, patch, {
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (result && result.notify && typeof result.notify.then === 'function') {
            result.notify.catch(() => {});
          }
          if (result && result.ok && body.resume) {
            const resumed = (opts.loopResume || loopLib.requestResume)(loopName, {
              force: true,
              home: viewCtx.home,
              env: viewWriteEnv(),
            });
            result.resume = resumed;
            if (resumed && resumed.ok) runner = ensureRunnerForView(viewCtx, loopName);
          }
        } else if (action === 'retry') {
          result = (opts.loopRetry || loopLib.retryPhase)(loopName, {
            phaseId: body.phaseId,
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (result && result.ok) {
            if (body.resume !== false) {
              const resumed = (opts.loopResume || loopLib.requestResume)(loopName, {
                force: true,
                home: viewCtx.home,
                env: viewWriteEnv(),
              });
              result.resume = resumed;
            }
            runner = ensureRunnerForView(viewCtx, loopName);
          }
        } else if (action === 'model') {
          const patch = { model: body.model };
          if (body.engine) patch.engine = body.engine;
          if (body.phaseId) patch.phaseId = body.phaseId;
          if (!patch.model || !String(patch.model).trim()) {
            jsonReply(400, { error: 'Provide { model }.' });
            return;
          }
          result = await (opts.loopModel || loopLib.setLoopModel)(loopName, patch, {
            noCheck: Boolean(body.noCheck),
            home: viewCtx.home,
            env: viewWriteEnv(),
          });
          if (result && !result.ok && result.check) {
            jsonReply(400, {
              error: result.error || 'model not accepted',
              suggestion: result.suggestion || null,
            });
            return;
          }
        }
        if (!result || !result.ok) {
          const conflict =
            result &&
            (result.status === 'failed' ||
              result.status === 'waiting' ||
              result.status === 'stopped' ||
              result.status === 'completed');
          jsonReply(conflict ? 409 : 404, {
            error: (result && result.error) || `loop ${action} failed`,
            status: result && result.status,
          });
          return;
        }
        jsonReply(
          200,
          appendWriteMeta({
            ok: true,
            action,
            name: loopName,
            status: result.status,
            active: result.state ? Boolean(result.state.active) : undefined,
            pauseRequested: result.pauseRequested,
            stopRequested: result.stopRequested,
            phaseId: result.phaseId,
            changed: result.changed,
            budget: result.budget,
            copies: result.copies,
            resume: result.resume,
            model: action === 'model' ? result.model : undefined,
            runner,
            gate: result.state && result.state.gate ? result.state.gate : undefined,
          })
        );
      } catch (err) {
        jsonReply(500, { error: String(err && err.message ? err.message : err) });
      }
      return;
    }

    const mutationRoutes = new Set([
      '/api/session/archive',
      '/api/session/unarchive',
      '/api/session/delete',
      '/api/session/purge',
      '/api/project/archive-idle',
    ]);
    if (mutationRoutes.has(pathname)) {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        jsonReply(405, { error: 'Use POST for dashboard mutations.' });
        return;
      }
      if (!isLocalActionRequest(req, u)) {
        jsonReply(403, {
          error:
            'Archive/delete only works on the Mini — open this dashboard at 127.0.0.1 locally.',
        });
        return;
      }
      if (mutating) {
        jsonReply(409, { error: 'Another archive/delete is in progress. Try again shortly.' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        jsonReply(err.statusCode || 400, { error: String(err.message || err) });
        return;
      }
      mutating = true;
      const viewSessions = viewSpaceLib.loadRegistrySessions(viewCtx.home);
      const viewEnv = viewWriteEnv();
      try {
        if (pathname === '/api/project/archive-idle') {
          const project = body.project != null ? String(body.project).trim() : '';
          if (!project) {
            jsonReply(400, { error: 'Provide { project }.' });
            return;
          }
          const state = viewOnServe() ? lastPayload || collect() : collectForView(viewCtx);
          const byId = new Map((state.sessions || []).map((s) => [s.id, s]));
          const result = archiveLib.archiveIdleDoneInProject(project, {
            force: Boolean(body.force),
            sessions: viewSessions,
            home: viewCtx.home,
            enrichmentById: Object.fromEntries(
              [...byId.entries()].map(([id, s]) => [id, s.herdr ? { status: s.herdr.status, runtime: s.herdr.runtime } : null])
            ),
            filterStateOf: (s) => {
              const view = byId.get(s.id);
              if (!view) return s.status || 'idle';
              return sessionFilterState(view);
            },
            isAlive: opts.isAlive || orchestrate.defaultIsAlive,
          });
          if (!result.ok) {
            jsonReply(409, { error: result.error || 'Unable to archive idle sessions.', skipped: result.skipped });
            return;
          }
          const next = stateAfterMutation();
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              archived: (result.sessions || []).map((s) => ({ id: s.id, title: s.title })),
              skipped: result.skipped || [],
              state: next,
            })
          );
          return;
        }

        const id = body.id != null ? String(body.id).trim() : '';
        if (!id) {
          jsonReply(400, { error: 'Provide { id }.' });
          return;
        }
        const session = registry.findExactInSessions(viewSessions, id);
        if (!session || session.id !== id) {
          jsonReply(404, { error: 'This session is no longer registered.' });
          return;
        }
        const withChildren = Boolean(body.withChildren || body.with_children);
        const force = Boolean(body.force);
        const enrichment = enrichmentForId(id);

        if (pathname === '/api/session/archive') {
          const result = archiveLib.archiveSessions(session, {
            withChildren,
            force,
            home: viewCtx.home,
            sessions: viewSessions,
            enrichmentById: enrichment ? { [id]: enrichment } : {},
            isAlive: opts.isAlive || orchestrate.defaultIsAlive,
          });
          if (!result.ok) {
            jsonReply(409, { error: result.error || 'Unable to archive session.' });
            return;
          }
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              archived: (result.sessions || []).map((s) => ({ id: s.id, title: s.title, archivedAt: s.archivedAt })),
              skipped: result.skipped || [],
              state: stateAfterMutation(),
            })
          );
          return;
        }

        if (pathname === '/api/session/unarchive') {
          const result = archiveLib.unarchiveSessions(session, {
            withChildren,
            home: viewCtx.home,
            sessions: viewSessions,
          });
          if (!result.ok) {
            jsonReply(409, { error: result.error || 'Unable to unarchive session.' });
            return;
          }
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              unarchived: (result.sessions || []).map((s) => ({ id: s.id, title: s.title })),
              skipped: result.skipped || [],
              state: stateAfterMutation(),
            })
          );
          return;
        }

        if (pathname === '/api/session/delete') {
          // Dashboard Delete: registry row only; never touch runs/<id>/ (or results/plans).
          const result = archiveLib.removeSession(session, {
            keepFiles: true,
            force,
            enrichment,
            isAlive: opts.isAlive || orchestrate.defaultIsAlive,
            home: viewCtx.home,
          });
          if (!result.ok) {
            jsonReply(409, { error: result.error || 'Unable to delete session.' });
            return;
          }
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              deleted: { id: result.session.id, title: result.session.title },
              state: stateAfterMutation(),
            })
          );
          return;
        }

        if (pathname === '/api/session/purge') {
          // Full purge: registry + runs/ + engine chat. Requires typed confirmId === session.id.
          const confirmId = body.confirmId != null ? String(body.confirmId).trim() : '';
          if (!confirmId || confirmId !== session.id) {
            jsonReply(400, {
              error: 'Full purge requires confirmId matching the session id.',
            });
            return;
          }
          const purgeLib = require('./purge');
          const result = purgeLib.purgeSession(session, {
            apply: true,
            force,
            withChildren: withChildren,
            enrichment,
            isAlive: opts.isAlive || orchestrate.defaultIsAlive,
            home: viewCtx.home,
            env: viewEnv,
            sessions: viewSessions,
          });
          if (!result.ok) {
            jsonReply(409, {
              error: result.error || 'Unable to purge session.',
              busy: result.busy || null,
            });
            return;
          }
          jsonReply(
            200,
            appendWriteMeta({
              ok: true,
              purged: (result.results || []).map((r) => r.session),
              state: stateAfterMutation(),
            })
          );
          return;
        }
      } catch (err) {
        jsonReply(500, { error: String(err && err.message ? err.message : err) });
      } finally {
        mutating = false;
      }
      return;
    }

    if (pathname === '/api/state' || pathname === '/api/dashboard') {
      const state = viewSpaceLib.viewMatchesServe(viewCtx, serveCtx)
        ? lastPayload || refresh('api')
        : {
            ...collectForView(viewCtx, { requestHost: requestHostname() }),
            actions: { herdrFocusToken, actionToken },
          };
      const body = JSON.stringify(state);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
      return;
    }

    if (pathname === '/api/history') {
      const sessionId = u.searchParams.get('session') || u.searchParams.get('sessionId');
      const project = u.searchParams.get('project');
      const includeArchived =
        u.searchParams.get('includeArchived') === '1' ||
        u.searchParams.get('archived') === '1';
      if (!sessionId && !project) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'Provide ?session=<id> or ?project=<name>' }));
        return;
      }
      try {
        if (sessionId && !includeArchived) {
          const row = viewSpaceLib.loadRegistrySessions(viewCtx.home).find((s) => s && s.id === sessionId);
          if (row && row.archived) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: 'Session is archived. Enable Show archived to view history.' }));
            return;
          }
        }
        const viewEnv = viewSpaceLib.buildFleetEnv(viewCtx.home, viewCtx.name);
        const detail = (opts.collectHistory || collectHistoryDetail)({
          ...opts,
          env: viewEnv,
          home: viewCtx.home,
          fleetHome: viewCtx.home,
          sessions: viewSpaceLib.loadRegistrySessions(viewCtx.home),
          sessionId: sessionId || null,
          project: project || null,
          includeArchived,
          captureTurns: false,
        });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(detail));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: String(err && err.message ? err.message : err) }));
      }
      return;
    }

    if (pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const state = lastPayload || refresh('sse');
      res.write(`data: ${JSON.stringify(state)}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      try {
        // Back-compat preselect: redirect bare / to /?space=X when --space /
        // project space was given at serve time and the URL has no
        // ?space= yet. Does not restrict other spaces.
        if (
          !u.searchParams.has(viewSpaceLib.VIEW_SPACE_QUERY) &&
          serveCtx.preselectedSpace
        ) {
          const dest =
            '/?' +
            viewSpaceLib.VIEW_SPACE_QUERY +
            '=' +
            encodeURIComponent(serveCtx.preselectedSpace);
          res.writeHead(302, { Location: dest, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        let html = readAsset('index.html');
        const brandSpace = viewCtx.name || serveCtx.preselectedSpace || null;
        if (brandSpace) {
          const title = `aflt live · ${brandSpace}`;
          html = html
            .replace('<title>aflt live</title>', `<title>${escapeXml(title)}</title>`)
            .replace('<div class="brand">aflt live</div>', `<div class="brand">${escapeXml(title)}</div>`);
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(err.message || err));
      }
      return;
    }

    if (pathname === '/favicon.ico' || pathname === '/favicon.svg') {
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(FAVICON_SVG);
      return;
    }

    if (pathname === '/dashboard.css' || pathname === '/dashboard.js' || pathname === '/marked.min.js') {
      const file = path.join(ASSET_DIR, path.basename(pathname));
      try {
        const body = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': contentTypeFor(file),
          'Cache-Control': 'no-store',
        });
        res.end(body);
      } catch (_) {
        res.writeHead(404).end('not found');
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
  });

  function startWatchers() {
    // Attach schedulers for every named space we can lease (and rescan periodically).
    const autoAttach = opts.autoAttachSpaceSchedulers !== false;
    if (autoAttach) {
      try {
        scanAndAttachSpaceSchedulers();
      } catch (_) {
        /* ignore */
      }
      if (!spaceScanTimer && loopSchedulerEnabled) {
        const scanMs =
          opts.spaceSchedulerScanMs != null && Number(opts.spaceSchedulerScanMs) > 0
            ? Math.floor(Number(opts.spaceSchedulerScanMs))
            : 5000;
        spaceScanTimer = setInterval(() => {
          try {
            scanAndAttachSpaceSchedulers();
          } catch (_) {
            /* ignore */
          }
        }, scanMs);
        if (typeof spaceScanTimer.unref === 'function') spaceScanTimer.unref();
      }
    }
    lastRegistryMtime = registryMtime();
    refresh('start');
    try {
      const rp = registryPath();
      const dir = path.dirname(rp);
      if (fs.existsSync(dir)) {
        watchHandle = fs.watch(dir, { persistent: true }, (_evt, filename) => {
          if (!filename || String(filename).includes('sessions')) {
            checkRegistryChange();
          }
        });
        if (typeof watchHandle.unref === 'function') watchHandle.unref();
      }
    } catch (_) {
      /* poll fallback only */
    }
    pollTimer = setInterval(checkRegistryChange, opts.registryPollMs || REGISTRY_POLL_MS);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
    sseTimer = setInterval(() => refresh('tick'), opts.sseIntervalMs || SSE_INTERVAL_MS);
    if (typeof sseTimer.unref === 'function') sseTimer.unref();
    if (loopScheduler) {
      try {
        loopScheduler.start();
      } catch (_) {
        /* ignore */
      }
    }
  }

  function close() {
    return new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      if (watchHandle) {
        try {
          watchHandle.close();
        } catch (_) {
          /* ignore */
        }
        watchHandle = null;
      }
      if (pollTimer) clearInterval(pollTimer);
      if (sseTimer) clearInterval(sseTimer);
      if (spaceScanTimer) {
        clearInterval(spaceScanTimer);
        spaceScanTimer = null;
      }
      for (const res of sseClients) {
        try {
          res.end();
        } catch (_) {
          /* ignore */
        }
      }
      sseClients.clear();
      const finish = () => {
        server.close(() => resolve());
      };
      // Release every scheduler.lease this process still owns (only if the
      // lease names our pid), including homes no longer in the attach map.
      try {
        const homes = new Set(spaceSchedulers.keys());
        for (const row of spaceLib.listNamedSpaceDirs()) {
          if (row && row.path) homes.add(path.resolve(row.path));
        }
        schedulerLease.releaseOwnedLeases([...homes]);
      } catch (_) {
        /* ignore */
      }
      // Drop dashboard-serve.json we wrote (fleet root + any space) when it
      // still names our pid. Restoring a prior record is not required.
      try {
        spaceLib.clearOurServedPortRecords({
          fleetRoot: serveCtx.home || defaultFleetDir(),
          pid: process.pid,
        });
      } catch (_) {
        /* ignore */
      }
      // Cross-space runners are detached children; do not wait for them.
      for (const sched of spaceSchedulers.values()) sched.stop().catch(() => {});
      spaceSchedulers.clear();
      if (loopScheduler) {
        Promise.resolve()
          .then(() => loopScheduler.stop())
          .catch(() => {})
          .then(finish);
      } else {
        finish();
      }
    });
  }

  server.on('listening', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object' && addr.port) {
      boundServePort = addr.port;
    }
    startWatchers();
  });

  return {
    server,
    close,
    getState: () => lastPayload || refresh('get'),
    refresh,
    loopScheduler,
    spaceSchedulers,
    scanAndAttachSpaceSchedulers,
    ensureSchedulerForView,
    kickSchedulerForView,
    schedulerStatusSnapshot,
    get schedulerDryRun() {
      return schedulerDryRun;
    },
  };
}

/**
 * Listen until SIGINT/SIGTERM. Resolves when closed.
 */
/**
 * `aflt dashboard` argv → { serve, snapshot } or { error }. Serving is the
 * default; `--serve` is an accepted alias. `--snapshot <file>` or a bare file
 * argument writes a snapshot instead.
 */
function parseDashboardMode(args = [], flags = {}) {
  const serveFlag = Boolean(flags.serve);
  const snapshotFlag = flags.snapshot != null && flags.snapshot !== false;
  const snapshot =
    snapshotFlag && flags.snapshot !== true
      ? String(flags.snapshot)
      : args[0] && (!serveFlag || snapshotFlag)
        ? String(args[0])
        : null;
  if (snapshotFlag && !snapshot) return { error: '--snapshot requires a file path' };
  if (serveFlag && snapshot) {
    return { error: 'aflt dashboard: use either --serve or --snapshot, not both' };
  }
  return { serve: !snapshot, snapshot };
}

function serveDashboard(opts = {}) {
  const host = opts.host != null ? String(opts.host) : DEFAULT_HOST;
  const port = opts.port != null ? Number(opts.port) : DEFAULT_PORT;
  const asJson = Boolean(opts.json);
  const handle = createDashboardServer(opts);
  const { server, close } = handle;

  return new Promise((resolve, reject) => {
    const onSignal = () => {
      close().then(() => resolve({ ok: true, stopped: true }));
    };

    server.once('error', (err) => {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      reject(err);
    });

    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = addr && typeof addr === 'object' ? addr.port : port;
      const url = `http://${host}:${boundPort}/`;
      if (port !== 0 && opts.recordPort !== false) {
        // Record on the fleet root so `d` in the live view / space create can
        // find any running multi-space dashboard. Also record on the preselected
        // space home when set (back-compat with per-space discoverability).
        try {
          const recordHome = opts.serveHome || defaultFleetDir();
          require('./space').recordServedPort(recordHome, {
            port: boundPort,
            host,
            pid: process.pid,
            multiSpace: true,
            space: null,
          });
          if (opts.preselectedSpace) {
            require('./space').recordServedPort(
              require('./util').spaceHomeDir(opts.preselectedSpace),
              {
                port: boundPort,
                host,
                pid: process.pid,
                multiSpace: true,
                space: opts.preselectedSpace,
              }
            );
          }
        } catch (_) {
          /* best effort */
        }
      }
      if (asJson) {
        const payload = {
          ok: true,
          url,
          host,
          port: boundPort,
          space: null,
          preselectedSpace: opts.preselectedSpace || null,
          captureCompletions: Boolean(opts.captureCompletions),
          runLoops: opts.loopScheduler === true,
          schedulerDryRun: Boolean(opts.schedulerDryRun),
        };
        process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
      } else {
        process.stdout.write(`${url}\n`);
        if (opts.preselectedSpace) {
          process.stdout.write(`preselected space: ${opts.preselectedSpace}\n`);
        }
        if (opts.captureCompletions) process.stdout.write('Task Complete capture enabled (project status notes; no commits).\n');
        if (opts.loopScheduler === true && opts.schedulerDryRun) {
          process.stdout.write('--run-loops dry run: reports which loops it would start; starts none\n');
        } else if (opts.loopScheduler !== true) {
          process.stdout.write('Loops run on their own (aflt loop start); this dashboard only shows them.\n');
        }
      }
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);
    });
  });
}

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DASHBOARD_TZ,
  RECENT_MS,
  ACTIVE_PROJECT_MS,
  DISPLAY_STATES,
  LIVE_STATES,
  STATE_LABELS,
  FILTER_PRIORITY,
  ASSET_DIR,
  HISTORY_SORTS,
  MESSAGES_HOOK,
  SESSION_NODE_LABEL_MAX,
  SESSION_NODE_LABEL_LINE,
  SESSION_NODE_LABEL_LINES,
  formatSnapshotStamp,
  deriveDisplayState,
  enrichmentForSession,
  mergeSimPreserve,
  aggregateDashboard,
  ellipsizeAtWord,
  wrapSessionNodeLabel,
  sessionNodeLabel,
  sessionFilterState,
  rollupProjectFilterState,
  stateLabel,
  isSessionlessProject,
  isDormantProject,
  buildHistoryTree,
  collectHistoryDetail,
  loadMemoryRecords,
  loadMemoryProjects,
  collectState,
  viewSpaceLib,
  createDashboardServer,
  parseDashboardMode,
  serveDashboard,
  writeSnapshot,
  renderSvg,
  renderLoopsSvg,
  renderHtmlDocument,
  parseSnapshotOptions,
  prepareSnapshotState,
  layoutGraph,
  stateColor,
  focusHerdrSession,
  sessionBusyForMutation: archiveLib.sessionBusyForMutation,
  createLoopScheduler,
};
