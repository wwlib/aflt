'use strict';

/**
 * Request-scoped fleet "view" for the live dashboard — read or write another named
 * space without mutating process.env.AGENTFLEET_HOME. The loop scheduler, SSE
 * registry watch, and recorded serve port stay on the process that was started.
 */

const fs = require('fs');
const path = require('path');
const {
  defaultFleetDir,
  validateSpaceName,
  currentSpaceName,
  fleetDir,
  expandUserPath,
} = require('./util');
const spaceLib = require('./space');
const loopVerify = require('./loop-verify');

const VIEW_SPACE_QUERY = 'space';
/** @deprecated Foreign-write rejection removed; kept for API compat in older clients. */
const FOREIGN_WRITE_CODE = 'DASHBOARD_VIEW_SPACE_WRITE';

/** Space the dashboard process was started in (immutable for server lifetime). */
function serveSpaceContext(opts = {}) {
  const name = opts.name !== undefined ? opts.name : currentSpaceName();
  const home = opts.home || fleetDir();
  return {
    name: name || null,
    label: name || '(none)',
    home,
  };
}

function homeForViewSpace(viewName, opts = {}) {
  if (!viewName) return opts.defaultHome || defaultFleetDir();
  return spaceLib.spaceHomeDir(viewName, opts);
}

/** True for empty / legacy default-home labels that must not appear as a viewed space. */
function isDefaultLikeSpaceName(raw) {
  if (raw == null) return true;
  const s = String(raw).trim();
  return s === '' || s === 'default' || s === '(default)';
}

/**
 * First named space under spaces/ (alphabetical), or null when none exist.
 * Does not invent a fake name for the fleet-root home.
 */
function firstNamedSpaceName(opts = {}) {
  return spaceLib.firstNamedSpaceName(opts);
}

/**
 * Resolve which named space to view when `?space=` is missing or default-like.
 *
 * Priority (opts.preferServe, used for absent URL):
 *   1. opts.serveName when it is still a listed named space
 *   2. preferred when it is still a listed named space (e.g. localStorage)
 *   3. first named space
 * Zero named spaces → null.
 */
function resolveViewSpaceName(preferred, opts = {}) {
  const dirs = spaceLib.listNamedSpaceDirs(opts);
  const names = dirs.map((d) => d.name);
  if (!names.length) return null;

  if (opts.preferServe) {
    const serveName = opts.serveName;
    if (serveName != null && !isDefaultLikeSpaceName(serveName)) {
      const sn = String(serveName).trim();
      if (names.includes(sn)) return sn;
    }
  }

  if (preferred != null && !isDefaultLikeSpaceName(preferred)) {
    const want = String(preferred).trim();
    if (names.includes(want)) return want;
  }
  return names[0];
}

/**
 * @param {string|null|undefined} raw query value; `undefined` when the param is absent
 * @returns {string|null|undefined} space name, null for default-like, undefined when absent
 */
function parseViewSpaceParam(raw) {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw).trim();
  if (s === '' || s === 'default' || s === '(default)') return null;
  return validateSpaceName(s);
}

/**
 * Request → viewed fleet.
 * Explicit `?space=NAME` wins. Missing / default-like `?space=` prefers the process
 * serve space when it is a named space, else the first named space (never the
 * fleet-root home as a fake space). Zero named spaces → empty view.
 */
function viewSpaceFromRequest(u, serveCtx, opts = {}) {
  const rawParam = u.searchParams.has(VIEW_SPACE_QUERY)
    ? u.searchParams.get(VIEW_SPACE_QUERY)
    : undefined;
  let parsed;
  if (rawParam === undefined) {
    parsed = undefined;
  } else {
    parsed = parseViewSpaceParam(rawParam);
  }

  // Explicit valid named space (even if the directory is missing — path still resolves).
  if (parsed !== undefined && parsed !== null) {
    return { name: parsed, home: homeForViewSpace(parsed, opts), empty: false };
  }

  // Absent or default-like: serve space (if named) → first named → empty.
  const picked = resolveViewSpaceName(null, {
    ...opts,
    preferServe: true,
    serveName: serveCtx && serveCtx.name,
  });
  if (!picked) {
    return { name: null, home: null, empty: true };
  }
  return { name: picked, home: homeForViewSpace(picked, opts), empty: false };
}

function viewMatchesServe(view, serveCtx) {
  // Empty (zero named spaces) is never the serve view for UI/API state.
  if (view && view.empty) return false;
  const vn = view && view.name != null ? view.name : null;
  const sn = serveCtx && serveCtx.name != null ? serveCtx.name : null;
  return vn === sn;
}

function buildFleetEnv(home, spaceName) {
  const env = { ...process.env, AGENTFLEET_HOME: home };
  if (spaceName) env.AFLT_SPACE = spaceName;
  else delete env.AFLT_SPACE;
  return env;
}

function loadRegistrySessions(home) {
  const p = path.join(home, 'sessions.json');
  try {
    if (!fs.existsSync(p)) return [];
    const raw = fs.readFileSync(p, 'utf8');
    if (!raw.trim()) return [];
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.sessions)) return [];
    return data.sessions.slice();
  } catch (_) {
    return [];
  }
}

function configFromHome(home) {
  return spaceLib.readJsonSafe(path.join(home, 'config.json')) || {};
}

function definitionsDirForHome(home) {
  const data = configFromHome(home);
  const loopCfg =
    data && data.loop && typeof data.loop === 'object' && !Array.isArray(data.loop) ? data.loop : {};
  const configured =
    (loopCfg.definitionsDir != null && String(loopCfg.definitionsDir).trim()) ||
    (loopCfg.dir != null && String(loopCfg.dir).trim()) ||
    (data && data.loopsDir != null && String(data.loopsDir).trim()) ||
    null;
  if (configured) return path.resolve(expandUserPath(String(configured).trim()));
  return path.join(home, 'loops', 'definitions');
}

function loopsPayloadForHome(home) {
  const loopLib = require('./loop');
  try {
    const report = loopLib.statusReportForHome(home, null);
    return {
      ok: report.ok !== false,
      loops: report.loops || [],
      definitionsDir: definitionsDirForHome(home),
      error: report.error || null,
    };
  } catch (err) {
    return {
      ok: false,
      loops: [],
      definitionsDir: definitionsDirForHome(home),
      error: String(err && err.message ? err.message : err),
    };
  }
}

function hostForDashboardLink(opts = {}) {
  const reqHost = opts.requestHost != null ? String(opts.requestHost).trim() : '';
  const reqNorm = reqHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (reqNorm && reqNorm !== '0.0.0.0' && reqNorm !== '::' && reqNorm !== '::0') {
    return reqHost.includes(':') && !reqHost.startsWith('[') ? `[${reqHost}]` : reqHost;
  }
  const bind = opts.bindHost != null ? String(opts.bindHost) : '127.0.0.1';
  const bindNorm = bind.replace(/^\[|\]$/g, '').toLowerCase();
  if (bindNorm && bindNorm !== '0.0.0.0' && bindNorm !== '::' && bindNorm !== '::0') {
    return bind.includes(':') && !bind.startsWith('[') ? `[${bind}]` : bind;
  }
  return '127.0.0.1';
}

function portIsDashboardBlocked(port) {
  return loopVerify.isPortBlocked(port);
}

/** Only 8787 / 8792 — never refuse to advertise a live bind in the 8800–8820 game band. */
function isReservedAdvertisePort(port) {
  const p = Number(port);
  return spaceLib.RESERVED_DASHBOARD_PORTS.has(p);
}

/**
 * Resolve a usable dashboard URL for a space. Prefer same-server `?space=` links
 * when this process serves that fleet; never advertise reserved (8787/8792) or
 * non-listening ports. Live bind ports (including 8800–8820) are always
 * advertised — loop-verify's game-port band must not hide a real serve.
 */
function resolveSpaceDashboardLink(spaceName, opts = {}) {
  const home = homeForViewSpace(spaceName, opts);
  const cfg = configFromHome(home);
  const recorded = spaceLib.portFromConfig(cfg);
  const servedInfo = spaceLib.servedInfoFromHome(home, opts);
  const served = servedInfo ? servedInfo.port : null;
  const servePort = opts.servePort != null ? Number(opts.servePort) : null;
  const defaultPort = spaceLib.DEFAULT_DASHBOARD_PORT;
  const servePid =
    opts.servePid != null && Number.isFinite(Number(opts.servePid))
      ? Number(opts.servePid)
      : null;

  // A live dashboard process can read/write any view via ?space= on its own
  // bind port. Prefer that over a recorded space port (often 8788+) that is
  // not listening, including when --port differs from config.json.
  // Do not apply loop-verify's 8800–8820 band here — that is for game ports.
  if (
    servePort != null &&
    Number.isInteger(servePort) &&
    servePort >= 1 &&
    !isReservedAdvertisePort(servePort)
  ) {
    const host = hostForDashboardLink(opts);
    let url = `http://${host}:${servePort}/`;
    if (spaceName) url += `?${VIEW_SPACE_QUERY}=${encodeURIComponent(spaceName)}`;
    return {
      url,
      port: servePort,
      host,
      live: true,
      sameServer: true,
      pid: servePid || (servedInfo && servedInfo.pid) || null,
      configuredPort: recorded,
    };
  }

  const port = served != null ? served : recorded != null ? recorded : defaultPort;
  if (isReservedAdvertisePort(port) && served == null) {
    return {
      url: null,
      port,
      host: null,
      live: false,
      sameServer: false,
      pid: null,
      configuredPort: recorded,
    };
  }

  if (served != null && !isReservedAdvertisePort(served)) {
    const host = hostForDashboardLink(opts);
    let url = `http://${host}:${served}/`;
    if (spaceName) url += `?${VIEW_SPACE_QUERY}=${encodeURIComponent(spaceName)}`;
    return {
      url,
      port: served,
      host,
      live: true,
      sameServer: false,
      pid: servedInfo.pid || null,
      configuredPort: recorded,
    };
  }

  return {
    url: null,
    port,
    host: null,
    live: false,
    sameServer: false,
    pid: null,
    configuredPort: recorded,
  };
}

/** @deprecated use resolveSpaceDashboardLink */
function dashboardUrlForSpace(spaceName, opts = {}) {
  const link = resolveSpaceDashboardLink(spaceName, opts);
  return { url: link.url || `http://127.0.0.1:${link.port}/`, port: link.port, host: link.host, home: homeForViewSpace(spaceName, opts) };
}

function foreignWriteError(view, serveCtx) {
  const viewName = view && view.name != null ? view.name : null;
  const serveName = serveCtx && serveCtx.name != null ? serveCtx.name : null;
  const target = resolveSpaceDashboardLink(viewName, { serveCtx });
  const viewLabel = viewName || 'this view';
  const serveLabel = serveName || 'serve home';
  return {
    ok: false,
    code: FOREIGN_WRITE_CODE,
    error:
      `This dashboard is serving the ${serveLabel} fleet. ` +
      `Actions only apply to that space, not ${viewLabel}.`,
    viewSpace: viewName,
    serveSpace: serveName,
    dashboardUrl: target.url,
    dashboardPort: target.port,
  };
}

/** Writes are allowed in any view; kept for callers that still check the return value. */
function assertWriteOnServeSpace(view, serveCtx) {
  return null;
}

function writeMetaForView(view, serveCtx, opts = {}) {
  const onServe = viewMatchesServe(view, serveCtx);
  const linkOpts = {
    ...opts,
    servePort: opts.servePort,
    bindHost: opts.bindHost,
    requestHost: opts.requestHost,
  };
  const dashboard = view && view.name
    ? resolveSpaceDashboardLink(view.name, linkOpts)
    : { url: null, port: null, live: false, sameServer: false };
  const schedulerHere = Boolean(opts.schedulerAttached);
  return {
    viewSpace: view.name,
    serveSpace: serveCtx.name,
    schedulerHere,
    crossSpaceView: !onServe,
    dashboardUrl: dashboard.live ? dashboard.url : null,
    dashboardPort: dashboard.port,
    sameServer: dashboard.sameServer,
    schedulerNotice: schedulerHere
      ? null
      : 'Saved in the viewed space. Loop scheduler is not running for this space in this process (it stays on the serve home).',
  };
}

function appendViewSpaceQuery(pathname, spaceName) {
  if (!spaceName) return pathname;
  const u = new URL(pathname, 'http://aflt.invalid/');
  u.searchParams.set(VIEW_SPACE_QUERY, spaceName);
  return u.pathname + u.search;
}

function listSpacesForApi(serveCtx, opts = {}) {
  const listed = spaceLib.listSpaces({ current: serveCtx.name });
  const spaces = [];
  // Named spaces only — never expose the fleet-root home as a "(default)" row.
  for (const row of listed.spaces || []) {
    if (!row || !row.name) continue;
    const isServe = Boolean(serveCtx.name) && serveCtx.name === row.name;
    const target = resolveSpaceDashboardLink(row.name, {
      ...opts,
      serveCtx,
      // Only the process's own bind is "same server"; still pass servePort so
      // every space can use ?space= on this listener when it is live.
      servePid: isServe ? opts.servePid || process.pid : opts.servePid,
    });
    const configuredPort = row.port != null ? row.port : target.configuredPort != null ? target.configuredPort : null;
    spaces.push({
      name: row.name,
      label: row.name,
      path: row.path,
      current: Boolean(row.current),
      // · serving when this process is bound to that named space (--space /
      // AFLT_SPACE / project space / alphabetical auto-pick for --serve).
      serve: isServe,
      // Live bind wins; keep config.json port as configuredPort.
      port: target.live ? target.port : configuredPort != null ? configuredPort : target.port,
      configuredPort,
      pid: target.live ? target.pid || null : null,
      dashboardUrl: target.live ? target.url : null,
      dashboardLive: Boolean(target.live),
    });
  }
  spaces.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return {
    serveSpace: serveCtx.name,
    serveHome: serveCtx.home,
    spaces,
  };
}

function emptyNoSpacesState(serveCtx, opts = {}) {
  const now = new Date().toISOString();
  const spacesPayload = listSpacesForApi(serveCtx, opts);
  return {
    generatedAt: now,
    space: null,
    defaultView: 'history',
    views: ['history', 'graph', 'loops'],
    historySort: 'recent',
    historyTree: { sort: 'recent', range: { start: now, end: now }, projects: [] },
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
    loops: { ok: true, loops: [], definitionsDir: null, error: null },
    noSpaces: true,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: null,
      viewOnly: true,
      schedulerHere: false,
      crossSpaceView: true,
      schedulerNotice: null,
      noSpaces: true,
      spaces: spacesPayload.spaces,
    },
  };
}

/**
 * Collect dashboard state for a view space without changing process.env.
 */
function collectStateForView(view, serveCtx, collectStateFn, baseOpts = {}) {
  const linkOpts = {
    host: baseOpts.dashboardHost,
    servePort: baseOpts.servePort,
    requestHost: baseOpts.requestHost,
    bindHost: baseOpts.dashboardHost,
  };
  // Only the explicit empty sentinel (zero named spaces). Serve-home refresh may
  // still pass name:null + fleet-root home for SSE/scheduler without exposing it
  // as a selectable space.
  if (view && view.empty) {
    return emptyNoSpacesState(serveCtx, linkOpts);
  }
  const onServe = viewMatchesServe(view, serveCtx);
  const env = buildFleetEnv(view.home, view.name);
  const sessions =
    baseOpts.sessions != null ? baseOpts.sessions : loadRegistrySessions(view.home);
  const cfg = configFromHome(view.home);
  const memoryRepo =
    baseOpts.memoryRepo != null
      ? baseOpts.memoryRepo
      : cfg && typeof cfg.memoryRepo === 'string' && cfg.memoryRepo.trim()
        ? expandUserPath(cfg.memoryRepo.trim())
        : null;
  const loops =
    baseOpts.loops != null ? baseOpts.loops : loopsPayloadForHome(view.home);
  const homeOpts = { home: view.home, fleetHome: view.home, env };
  let loopSessionOutcomes = baseOpts.loopSessionOutcomes;
  if (loopSessionOutcomes == null) {
    try {
      loopSessionOutcomes = require('./loop').collectSessionOutcomes(null, homeOpts);
    } catch (_) {
      loopSessionOutcomes = null;
    }
  }
  let loopRootActivityById = baseOpts.loopRootActivityById;
  if (loopRootActivityById == null) {
    try {
      loopRootActivityById = require('./loop').collectLoopRootActivity(null, homeOpts);
    } catch (_) {
      loopRootActivityById = null;
    }
  }
  const state = collectStateFn({
    ...baseOpts,
    env,
    home: view.home,
    fleetHome: view.home,
    sessions,
    space: view.name,
    memoryRepo,
    loops,
    captureTurns: onServe && baseOpts.captureTurns !== false,
    captureCompletions: onServe && Boolean(baseOpts.captureCompletions),
    loopStatusReport: (name) => require('./loop').statusReportForHome(view.home, name),
    loopSessionOutcomes,
    loopRootActivityById,
  });
  const meta = writeMetaForView(view, serveCtx, {
    schedulerAttached: baseOpts.schedulerAttached,
    servePort: baseOpts.servePort,
    bindHost: baseOpts.dashboardHost,
    requestHost: baseOpts.requestHost,
  });
  return {
    ...state,
    noSpaces: false,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: view.name,
      viewOnly: !onServe,
      schedulerHere: meta.schedulerHere,
      crossSpaceView: !onServe,
      schedulerNotice: meta.schedulerNotice,
      noSpaces: false,
      spaces: listSpacesForApi(serveCtx, linkOpts).spaces,
    },
  };
}

module.exports = {
  VIEW_SPACE_QUERY,
  FOREIGN_WRITE_CODE,
  serveSpaceContext,
  homeForViewSpace,
  isDefaultLikeSpaceName,
  firstNamedSpaceName,
  resolveViewSpaceName,
  parseViewSpaceParam,
  viewSpaceFromRequest,
  viewMatchesServe,
  buildFleetEnv,
  loadRegistrySessions,
  loopsPayloadForHome,
  definitionsDirForHome,
  dashboardUrlForSpace,
  resolveSpaceDashboardLink,
  foreignWriteError,
  assertWriteOnServeSpace,
  writeMetaForView,
  appendViewSpaceQuery,
  listSpacesForApi,
  emptyNoSpacesState,
  collectStateForView,
  hostForDashboardLink,
};