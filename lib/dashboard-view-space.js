'use strict';

/**
 * Request-scoped fleet "view" for the live dashboard — read another named space
 * without mutating process.env.AGENTFLEET_HOME. Writes stay on the server's
 * launched space only (see assertWriteOnServeSpace).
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

const VIEW_SPACE_QUERY = 'space';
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

function dashboardUrlForSpace(spaceName, opts = {}) {
  const home = homeForViewSpace(spaceName, opts);
  const cfg = configFromHome(home);
  const recorded = spaceLib.portFromConfig(cfg);
  const served = spaceLib.servedPortFromHome(home, opts);
  const port = served != null ? served : recorded != null ? recorded : spaceLib.DEFAULT_DASHBOARD_PORT;
  const host = opts.host != null ? String(opts.host) : '127.0.0.1';
  let url = `http://${host}:${port}/`;
  if (spaceName) {
    url += `?${VIEW_SPACE_QUERY}=${encodeURIComponent(spaceName)}`;
  }
  return { url, port, host, home };
}

function foreignWriteError(view, serveCtx) {
  const viewName = view && view.name != null ? view.name : null;
  const serveName = serveCtx && serveCtx.name != null ? serveCtx.name : null;
  const target = dashboardUrlForSpace(viewName);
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

function assertWriteOnServeSpace(view, serveCtx) {
  if (viewMatchesServe(view, serveCtx)) return null;
  return foreignWriteError(view, serveCtx);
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
  spaces.push({
    name: null,
    label: def.label || '(default)',
    path: def.path,
    current: Boolean(def.current),
    serve: !serveCtx.name,
    port: def.port,
    dashboardUrl: dashboardUrlForSpace(null, opts).url,
  });
  for (const row of listed.spaces || []) {
    const target = dashboardUrlForSpace(row.name, opts);
    spaces.push({
      name: row.name,
      label: row.name,
      path: row.path,
      current: Boolean(row.current),
      serve: serveCtx.name === row.name,
      port: row.port != null ? row.port : target.port,
      dashboardUrl: target.url,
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
  const state = collectStateFn({
    ...baseOpts,
    env,
    sessions,
    space: view.name,
    memoryRepo,
    loops,
    captureTurns: onServe && baseOpts.captureTurns !== false,
    captureCompletions: onServe && Boolean(baseOpts.captureCompletions),
    loopStatusReport: (name) => require('./loop').statusReportForHome(view.home, name),
    loopSessionOutcomes: null,
  });
  return {
    ...state,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: view.name,
      viewOnly: !onServe,
      spaces: listSpacesForApi(serveCtx, { host: baseOpts.dashboardHost }).spaces,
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
  foreignWriteError,
  assertWriteOnServeSpace,
  appendViewSpaceQuery,
  listSpacesForApi,
  collectStateForView,
};