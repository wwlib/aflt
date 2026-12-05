'use strict';

/**
 * Request-scoped fleet "view" for the live dashboard — read or write any named
 * space via ?space= without mutating process.env.AGENTFLEET_HOME. The dashboard
 * process itself may start with no space bound; the chosen space lives in the
 * URL. Loop scheduling is per-space (lease-guarded) across all named homes.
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
const schedulerLease = require('./scheduler-lease');

const VIEW_SPACE_QUERY = 'space';
/** @deprecated Foreign-write rejection removed; kept for API compat in older clients. */
const FOREIGN_WRITE_CODE = 'DASHBOARD_VIEW_SPACE_WRITE';

/**
 * Space context for the dashboard process.
 * name is null when the process was started with no space bound (the normal case).
 * preselectedSpace is an optional UI default from --space / AFLT_SPACE / project space.
 */
function serveSpaceContext(opts = {}) {
  const name = opts.name !== undefined ? opts.name : null;
  const home = opts.home || defaultFleetDir();
  const preselected =
    opts.preselectedSpace !== undefined
      ? opts.preselectedSpace
      : currentSpaceName() || null;
  return {
    name: name || null,
    label: name || '(none)',
    home,
    preselectedSpace: preselected && !isDefaultLikeSpaceName(preselected) ? String(preselected) : null,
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
 * Resolve which named space to view when a client supplies a preferred name
 * (e.g. localStorage or preselectedSpace). Never silently falls back to the
 * first named space unless opts.fallbackFirst is true (legacy callers only).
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
  if (opts.fallbackFirst) return names[0];
  return null;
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
 * Explicit `?space=NAME` wins. Missing / default-like `?space=` does NOT fall
 * back to a default or first space — returns needsSpace so the UI shows a picker.
 * Zero named spaces → empty view.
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
    return { name: parsed, home: homeForViewSpace(parsed, opts), empty: false, needsSpace: false };
  }

  const dirs = spaceLib.listNamedSpaceDirs(opts);
  if (!dirs.length) {
    return { name: null, home: null, empty: true, needsSpace: false };
  }

  // Absent or default-like: require an explicit choice (picker). Optional
  // preselect is surfaced in the payload for the UI; it is not applied here
  // unless opts.applyPreselect is set (e.g. HTML redirect helpers).
  if (opts.applyPreselect) {
    const pre =
      (opts.preselectedSpace != null && opts.preselectedSpace) ||
      (serveCtx && serveCtx.preselectedSpace) ||
      null;
    const picked = resolveViewSpaceName(pre, { ...opts, preferServe: false });
    if (picked) {
      return { name: picked, home: homeForViewSpace(picked, opts), empty: false, needsSpace: false };
    }
  }

  return {
    name: null,
    home: null,
    empty: false,
    needsSpace: true,
  };
}

function viewMatchesServe(view, serveCtx) {
  // Empty / needs-space views never match a serve home.
  if (view && (view.empty || view.needsSpace)) return false;
  const vn = view && view.name != null ? view.name : null;
  const sn = serveCtx && serveCtx.name != null ? serveCtx.name : null;
  // No-space serve: never "on serve" for a named view (capture stays off until
  // the process itself was started with a named space — rare / back-compat).
  if (sn == null) return false;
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

function loopsPayloadForHome(home, opts = {}) {
  const loopLib = require('./loop');
  let space = opts.space || null;
  if (!space && home) {
    const parts = path.resolve(String(home)).split(path.sep);
    const ix = parts.lastIndexOf('spaces');
    if (ix >= 0 && parts[ix + 1]) space = parts[ix + 1];
  }
  try {
    const report = loopLib.statusReportForHome(home, null, { space });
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
  const schedulerStatus = opts.schedulerStatus || null;
  return {
    viewSpace: view.name,
    serveSpace: serveCtx.name,
    preselectedSpace: serveCtx.preselectedSpace || null,
    schedulerHere,
    schedulerStatus,
    crossSpaceView: !onServe,
    dashboardUrl: dashboard.live ? dashboard.url : null,
    dashboardPort: dashboard.port,
    sameServer: dashboard.sameServer,
    // Retained for older clients; new UI uses schedulerStatus instead.
    schedulerNotice: null,
  };
}

function appendViewSpaceQuery(pathname, spaceName) {
  if (!spaceName) return pathname;
  const u = new URL(pathname, 'http://aflt.invalid/');
  u.searchParams.set(VIEW_SPACE_QUERY, spaceName);
  return u.pathname + u.search;
}

function schedulerStatusMap(serveCtx, opts = {}) {
  const out = {};
  const attached = opts.attachedHomes && typeof opts.attachedHomes === 'object'
    ? opts.attachedHomes
    : {};
  const bySpace =
    opts.schedulerBySpace && typeof opts.schedulerBySpace === 'object'
      ? opts.schedulerBySpace
      : null;
  const fleetRoot = opts.fleetRoot || (serveCtx && serveCtx.home) || null;
  for (const row of spaceLib.listNamedSpaceDirs(opts)) {
    const homeKey = path.resolve(row.path);
    if (bySpace && bySpace[row.name]) {
      out[row.name] = { ...bySpace[row.name] };
      continue;
    }
    const lease = schedulerLease.leaseStatusForHome(row.path, {
      space: row.name,
      fleetRoot,
    });
    const attachedHere = Boolean(attached[homeKey] || lease.heldHere);
    let status = 'not-attached';
    if (attachedHere || lease.heldHere) status = 'attached';
    else if (lease.held && lease.holder) {
      status =
        lease.reason === 'legacy-dashboard' || lease.legacy
          ? 'legacy-dashboard'
          : lease.reason === 'other-dashboard'
            ? 'other-dashboard'
            : 'held-other';
    }
    out[row.name] = {
      ...lease,
      attachedHere,
      status,
      dryRun: Boolean(opts.schedulerDryRun),
    };
  }
  return out;
}

function listSpacesForApi(serveCtx, opts = {}) {
  const listed = spaceLib.listSpaces({ current: serveCtx.name });
  const spaces = [];
  const schedulers = schedulerStatusMap(serveCtx, opts);
  // Named spaces only — never expose the fleet-root home as a "(default)" row.
  for (const row of listed.spaces || []) {
    if (!row || !row.name) continue;
    const isServe = Boolean(serveCtx.name) && serveCtx.name === row.name;
    const target = resolveSpaceDashboardLink(row.name, {
      ...opts,
      serveCtx,
      servePid: opts.servePid || process.pid,
    });
    const configuredPort = row.port != null ? row.port : target.configuredPort != null ? target.configuredPort : null;
    const sched = schedulers[row.name] || null;
    spaces.push({
      name: row.name,
      label: row.name,
      path: row.path,
      current: Boolean(row.current),
      // · serving only when this process was started bound to that named space
      // (legacy per-space dashboard). No-space dashboards leave serve false.
      serve: isServe,
      // Live bind wins; keep config.json port as configuredPort.
      port: target.live ? target.port : configuredPort != null ? configuredPort : target.port,
      configuredPort,
      pid: target.live ? target.pid || null : null,
      dashboardUrl: target.live ? target.url : null,
      dashboardLive: Boolean(target.live),
      scheduler: sched
        ? {
            status: sched.status || (sched.attachedHere ? 'attached' : sched.held ? 'held-other' : 'not-attached'),
            heldHere: Boolean(sched.heldHere),
            attachedHere: Boolean(sched.attachedHere),
            held: Boolean(sched.held),
            holder: sched.holder || null,
            reason: sched.reason || null,
            legacy: Boolean(sched.legacy),
            dryRun: Boolean(sched.dryRun || opts.schedulerDryRun),
            wouldResume: Array.isArray(sched.wouldResume) ? sched.wouldResume : [],
          }
        : {
            status: 'not-attached',
            heldHere: false,
            attachedHere: false,
            held: false,
            holder: null,
            reason: null,
            legacy: false,
            dryRun: Boolean(opts.schedulerDryRun),
            wouldResume: [],
          },
    });
  }
  spaces.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return {
    serveSpace: serveCtx.name,
    serveHome: serveCtx.home,
    preselectedSpace: serveCtx.preselectedSpace || null,
    schedulerDryRun: Boolean(opts.schedulerDryRun),
    spaces,
  };
}

function emptyShellState(now) {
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
  };
}

function emptyNoSpacesState(serveCtx, opts = {}) {
  const now = new Date().toISOString();
  const spacesPayload = listSpacesForApi(serveCtx, opts);
  return {
    ...emptyShellState(now),
    noSpaces: true,
    needsSpace: false,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: null,
      preselectedSpace: serveCtx.preselectedSpace || null,
      viewOnly: true,
      schedulerHere: false,
      schedulerStatus: null,
      crossSpaceView: true,
      schedulerNotice: null,
      noSpaces: true,
      needsSpace: false,
      spaces: spacesPayload.spaces,
    },
  };
}

function needsSpaceState(serveCtx, opts = {}) {
  const now = new Date().toISOString();
  const spacesPayload = listSpacesForApi(serveCtx, opts);
  return {
    ...emptyShellState(now),
    noSpaces: false,
    needsSpace: true,
    chooseSpace: true,
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: null,
      preselectedSpace: serveCtx.preselectedSpace || null,
      viewOnly: true,
      schedulerHere: false,
      schedulerStatus: null,
      crossSpaceView: true,
      schedulerNotice: null,
      noSpaces: false,
      needsSpace: true,
      spaces: spacesPayload.spaces,
      message: 'Choose a space to continue.',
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
    attachedHomes: baseOpts.attachedHomes,
    fleetRoot: baseOpts.fleetRoot,
    schedulerDryRun: baseOpts.schedulerDryRun,
    schedulerBySpace: baseOpts.schedulerBySpace,
  };
  if (view && view.empty) {
    return emptyNoSpacesState(serveCtx, linkOpts);
  }
  if (view && view.needsSpace) {
    return needsSpaceState(serveCtx, linkOpts);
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
    baseOpts.loops != null
      ? baseOpts.loops
      : loopsPayloadForHome(view.home, { space: view.name });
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
    // Turns / Task Complete capture follow the viewed space (no serve-home gate).
    captureTurns: baseOpts.captureTurns !== false,
    captureCompletions: Boolean(baseOpts.captureCompletions),
    loopStatusReport: (name) => require('./loop').statusReportForHome(view.home, name),
    loopSessionOutcomes,
    loopRootActivityById,
  });
  const schedStatus =
    view && view.name
      ? schedulerLease.leaseStatusForHome(view.home, {
          space: view.name,
          fleetRoot: baseOpts.fleetRoot,
        })
      : null;
  if (schedStatus) {
    schedStatus.attachedHere = Boolean(baseOpts.schedulerAttached);
    if (schedStatus.attachedHere) schedStatus.status = 'attached';
    else if (schedStatus.held && schedStatus.holder) {
      schedStatus.status =
        schedStatus.reason === 'legacy-dashboard' || schedStatus.legacy
          ? 'legacy-dashboard'
          : schedStatus.reason === 'other-dashboard'
            ? 'other-dashboard'
            : 'held-other';
    } else {
      schedStatus.status = 'not-attached';
    }
    schedStatus.dryRun = Boolean(baseOpts.schedulerDryRun);
  }
  const meta = writeMetaForView(view, serveCtx, {
    schedulerAttached: baseOpts.schedulerAttached,
    schedulerStatus: schedStatus,
    servePort: baseOpts.servePort,
    bindHost: baseOpts.dashboardHost,
    requestHost: baseOpts.requestHost,
  });
  const spacesPayload = listSpacesForApi(serveCtx, linkOpts);
  return {
    ...state,
    noSpaces: false,
    needsSpace: false,
    schedulerDryRun: Boolean(baseOpts.schedulerDryRun),
    dashboard: {
      serveSpace: serveCtx.name,
      viewSpace: view.name,
      preselectedSpace: serveCtx.preselectedSpace || null,
      viewOnly: !onServe,
      schedulerHere: meta.schedulerHere,
      schedulerStatus: meta.schedulerStatus,
      schedulerDryRun: Boolean(baseOpts.schedulerDryRun),
      crossSpaceView: !onServe,
      schedulerNotice: null,
      noSpaces: false,
      needsSpace: false,
      spaces: spacesPayload.spaces,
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
  needsSpaceState,
  collectStateForView,
  hostForDashboardLink,
  schedulerStatusMap,
};
