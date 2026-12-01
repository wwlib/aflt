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
    label: name || '(default)',
    home,
  };
}

function homeForViewSpace(viewName, opts = {}) {
  if (!viewName) return opts.defaultHome || defaultFleetDir();
  return spaceLib.spaceHomeDir(viewName, opts);
}

/**
 * @param {string|null|undefined} raw query value; `undefined` when the param is absent
 * @returns {string|null|undefined} space name, null for default home, undefined when absent
 */
function parseViewSpaceParam(raw) {
  if (raw === null || raw === undefined) return undefined;
  const s = String(raw).trim();
  if (s === '' || s === 'default' || s === '(default)') return null;
  return validateSpaceName(s);
}

function viewSpaceFromRequest(u, serveCtx) {
  const parsed = parseViewSpaceParam(u.searchParams.get(VIEW_SPACE_QUERY));
  if (parsed === undefined) {
    return { name: serveCtx.name, home: serveCtx.home };
  }
  return { name: parsed, home: homeForViewSpace(parsed) };
}

function viewMatchesServe(view, serveCtx) {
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

/**
 * Resolve a usable dashboard URL for a space. Prefer same-server `?space=` links
 * when this process serves that fleet; never advertise blocked or non-listening ports.
 */
function resolveSpaceDashboardLink(spaceName, opts = {}) {
  const home = homeForViewSpace(spaceName, opts);
  const cfg = configFromHome(home);
  const recorded = spaceLib.portFromConfig(cfg);
  const served = spaceLib.servedPortFromHome(home, opts);
  const servePort = opts.servePort != null ? Number(opts.servePort) : null;
  const defaultPort = spaceLib.DEFAULT_DASHBOARD_PORT;

  // A live dashboard process can read/write any view via ?space= on its own
  // bind port. Prefer that over a recorded space port (often 8788+) that is
  // not listening, including when --port differs from config.json.
  if (servePort != null && Number.isInteger(servePort) && servePort >= 1 && !portIsDashboardBlocked(servePort)) {
    const host = hostForDashboardLink(opts);
    let url = `http://${host}:${servePort}/`;
    if (spaceName) url += `?${VIEW_SPACE_QUERY}=${encodeURIComponent(spaceName)}`;
    return { url, port: servePort, host, live: true, sameServer: true };
  }

  const port = served != null ? served : recorded != null ? recorded : defaultPort;
  if (portIsDashboardBlocked(port)) {
    return { url: null, port, host: null, live: false, sameServer: false };
  }

  if (served != null && !portIsDashboardBlocked(served)) {
    const host = hostForDashboardLink(opts);
    let url = `http://${host}:${served}/`;
    if (spaceName) url += `?${VIEW_SPACE_QUERY}=${encodeURIComponent(spaceName)}`;
    return { url, port: served, host, live: true, sameServer: false };
  }

  return { url: null, port, host: null, live: false, sameServer: false };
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
  const viewLabel = viewName || '(default)';
  const serveLabel = serveName || '(default)';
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
  const dashboard = resolveSpaceDashboardLink(view.name, linkOpts);
  return {
    viewSpace: view.name,
    serveSpace: serveCtx.name,
    schedulerHere: onServe,
    crossSpaceView: !onServe,
    dashboardUrl: dashboard.live ? dashboard.url : null,
    dashboardPort: dashboard.port,
    sameServer: dashboard.sameServer,
    schedulerNotice: onServe
      ? null
      : 'Saved in the viewed space. This dashboard process does not run that space’s loop scheduler — open that space’s dashboard or LaunchAgent (when running) to execute active loops.',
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
  const def = listed.default;
  const defLink = resolveSpaceDashboardLink(null, { ...opts, serveCtx });
  spaces.push({
    name: null,
    label: def.label || '(default)',
    path: def.path,
    current: Boolean(def.current),
    serve: !serveCtx.name,
    port: def.port,
    dashboardUrl: defLink.live ? defLink.url : null,
    dashboardLive: defLink.live,
  });
  for (const row of listed.spaces || []) {
    const target = resolveSpaceDashboardLink(row.name, { ...opts, serveCtx });
    spaces.push({
      name: row.name,
      label: row.name,
      path: row.path,
      current: Boolean(row.current),
      serve: serveCtx.name === row.name,
      port: row.port != null ? row.port : target.port,
      dashboardUrl: target.live ? target.url : null,
      dashboardLive: target.live,
    });
  }
  return {
    serveSpace: serveCtx.name,
    serveHome: serveCtx.home,
    spaces,
  };
}

/**
 * Collect dashboard state for a view space without changing process.env.
 */
function collectStateForView(view, serveCtx, collectStateFn, baseOpts = {}) {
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
  });
  const meta = writeMetaForView(view, serveCtx, {
    servePort: baseOpts.servePort,
    bindHost: baseOpts.dashboardHost,
    requestHost: baseOpts.requestHost,
  });
  return {
    ...state,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: view.name,
      viewOnly: !onServe,
      schedulerHere: onServe,
      crossSpaceView: !onServe,
      schedulerNotice: meta.schedulerNotice,
      spaces: listSpacesForApi(serveCtx, {
        host: baseOpts.dashboardHost,
        servePort: baseOpts.servePort,
        requestHost: baseOpts.requestHost,
        bindHost: baseOpts.dashboardHost,
      }).spaces,
    },
  };
}

module.exports = {
  VIEW_SPACE_QUERY,
  FOREIGN_WRITE_CODE,
  serveSpaceContext,
  homeForViewSpace,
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
  collectStateForView,
  hostForDashboardLink,
};