'use strict';

/**
 * Deprecated with `aflt dashboard --run-loops` (removed in the next release).
 *
 * Per-space loop-scheduler lease so only one live dashboard process drives
 * loops for a given fleet home. Format matches other aflt pid+host locks:
 *
 *   <pid>\n
 *   <host>\n
 *   <iso-at>\n
 *   {"kind":"loop-scheduler",...}\n
 *
 * Also respects live dashboard-serve.json from older per-space dashboards
 * (which never wrote scheduler.lease) so a new unbound dashboard does not
 * double-schedule their space.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const LEASE_FILE = 'scheduler.lease';
const DEFAULT_STALE_MS = 60_000;
const FLEET_SERVE_PROBE_TIMEOUT_MS = 400;
const FLEET_SERVE_CACHE_TTL_MS = 30_000;

/** @type {Map<number, { space: string|null, at: number, unknown?: boolean, probing?: boolean }>} */
const fleetServeSpaceCache = new Map();
/** @type {Set<number>} */
const fleetUnknownLogged = new Set();

function nowIso() {
  return new Date().toISOString();
}

function isPidAlive(pid) {
  if (pid == null || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function leasePath(home) {
  return path.join(path.resolve(String(home)), LEASE_FILE);
}

function parseLease(raw) {
  const lines = String(raw || '').split(/\n/);
  const pid = Number(String(lines[0] || '').trim());
  const host = String(lines[1] || '').trim() || null;
  const at = String(lines[2] || '').trim() || null;
  let meta = {};
  try {
    const m = JSON.parse(String(lines[3] || '').trim() || '{}');
    if (m && typeof m === 'object' && !Array.isArray(m)) meta = m;
  } catch (_) {
    meta = {};
  }
  return {
    pid: Number.isFinite(pid) && pid > 0 ? pid : null,
    host,
    at,
    meta,
  };
}

function serializeLease(data) {
  const meta = data.meta && typeof data.meta === 'object' ? data.meta : { kind: 'loop-scheduler' };
  if (!meta.kind) meta.kind = 'loop-scheduler';
  return `${data.pid || ''}\n${data.host || ''}\n${data.at || ''}\n${JSON.stringify(meta)}\n`;
}

function readLease(home) {
  const lp = leasePath(home);
  try {
    if (!fs.existsSync(lp)) return null;
    const parsed = parseLease(fs.readFileSync(lp, 'utf8'));
    const sameHost = !parsed.host || parsed.host === os.hostname();
    const alive =
      parsed.pid != null &&
      (sameHost ? isPidAlive(parsed.pid) : true);
    return {
      path: lp,
      ...parsed,
      alive,
      sameHost,
      ownedByUs: sameHost && parsed.pid === process.pid,
    };
  } catch (_) {
    return null;
  }
}

function tryBreakStaleLease(lp, opts = {}) {
  const staleMs =
    opts.staleMs != null && Number.isFinite(Number(opts.staleMs))
      ? Number(opts.staleMs)
      : DEFAULT_STALE_MS;
  let st;
  try {
    st = fs.statSync(lp);
  } catch (_) {
    return false;
  }
  let stale = Date.now() - st.mtimeMs > staleMs;
  let parsed = null;
  try {
    parsed = parseLease(fs.readFileSync(lp, 'utf8'));
  } catch (_) {
    parsed = null;
  }
  if (
    !stale &&
    parsed &&
    parsed.host === os.hostname() &&
    parsed.pid != null &&
    !isPidAlive(parsed.pid)
  ) {
    stale = true;
  }
  if (!stale) return false;
  try {
    fs.unlinkSync(lp);
    return true;
  } catch (_) {
    return false;
  }
}

function readDashboardServeFile(home) {
  try {
    const raw = fs.readFileSync(path.join(path.resolve(String(home)), 'dashboard-serve.json'), 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    return data;
  } catch (_) {
    return null;
  }
}

/**
 * Live foreign dashboard-serve.json in a space home → treat as held so we do
 * not double-schedule against an older per-space dashboard that never wrote
 * scheduler.lease.
 */
function isLocalServeHost(host) {
  if (host == null || host === '') return true;
  const h = String(host).trim().toLowerCase();
  if (!h) return true;
  if (h === os.hostname().toLowerCase()) return true;
  // Bind addresses recorded by dashboard --serve are local to this machine.
  if (h === '127.0.0.1' || h === 'localhost' || h === '0.0.0.0' || h === '::' || h === '::1') {
    return true;
  }
  return false;
}

function legacyDashboardHoldFromSpaceHome(home, opts = {}) {
  const data = readDashboardServeFile(home);
  if (!data) return null;
  const pid = data.pid != null && Number.isFinite(Number(data.pid)) ? Number(data.pid) : null;
  if (pid == null || pid === process.pid) return null;
  const host = data.host != null ? String(data.host) : null;
  if (!isLocalServeHost(host)) return null;
  if (!isPidAlive(pid)) return null;
  const multiSpace = Boolean(data.multiSpace);
  return {
    reason: multiSpace ? 'other-dashboard' : 'legacy-dashboard',
    holder: {
      pid,
      host: host || os.hostname(),
      at: data.startedAt || null,
      legacy: !multiSpace,
      multiSpace,
      port: data.port != null ? Number(data.port) : null,
      source: 'space-dashboard-serve',
    },
  };
}

/**
 * Kick an async HTTP probe of a fleet-root (legacy) dashboard for serveSpace.
 * Result is cached per pid; callers see it on a later scan tick.
 */
function probeFleetRootServeSpace(port, host, pid) {
  const nPort = Number(port);
  if (!Number.isInteger(nPort) || nPort < 1) return;
  const nPid = Number(pid);
  if (!Number.isFinite(nPid) || nPid <= 0) return;
  const existing = fleetServeSpaceCache.get(nPid);
  if (existing && (existing.probing || Date.now() - existing.at < FLEET_SERVE_CACHE_TTL_MS)) {
    return;
  }
  fleetServeSpaceCache.set(nPid, { space: null, at: Date.now(), probing: true, unknown: true });
  const reqHost = host && host !== '0.0.0.0' && host !== '::' ? host : '127.0.0.1';
  const req = http.get(
    {
      hostname: reqHost,
      port: nPort,
      path: '/api/state',
      timeout: FLEET_SERVE_PROBE_TIMEOUT_MS,
      headers: { Accept: 'application/json' },
    },
    (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let space = null;
        let unknown = true;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const dash = body && body.dashboard ? body.dashboard : body;
          const raw =
            (dash && (dash.serveSpace || dash.space)) ||
            (body && body.space) ||
            null;
          if (raw != null && String(raw).trim() && String(raw).trim() !== '(none)') {
            space = String(raw).trim();
            unknown = false;
          } else if (dash && dash.serveSpace === null) {
            // Explicit unbound multi-space serve.
            space = null;
            unknown = false;
          }
        } catch (_) {
          unknown = true;
        }
        fleetServeSpaceCache.set(nPid, { space, at: Date.now(), unknown, probing: false });
      });
    }
  );
  req.on('error', () => {
    fleetServeSpaceCache.set(nPid, { space: null, at: Date.now(), unknown: true, probing: false });
  });
  req.on('timeout', () => {
    try {
      req.destroy();
    } catch (_) {
      /* ignore */
    }
    fleetServeSpaceCache.set(nPid, { space: null, at: Date.now(), unknown: true, probing: false });
  });
}

/**
 * If the fleet-root dashboard-serve.json is a live legacy (non-multiSpace)
 * process, learn which space it serves and hold that space.
 *
 * @returns {null|{ reason: string, holder: object, space: string|null, unknown: boolean }}
 */
function fleetRootLegacyHold(opts = {}) {
  const fleetRoot = opts.fleetRoot || null;
  if (!fleetRoot) return null;
  const data = readDashboardServeFile(fleetRoot);
  if (!data) return null;
  const pid = data.pid != null && Number.isFinite(Number(data.pid)) ? Number(data.pid) : null;
  if (pid == null || pid === process.pid) return null;
  const host = data.host != null ? String(data.host) : null;
  if (!isLocalServeHost(host)) return null;
  if (!isPidAlive(pid)) return null;
  if (data.multiSpace) {
    // Peer multi-space dashboard holds leases itself; do not blanket-block.
    return null;
  }
  const port = data.port != null ? Number(data.port) : null;
  const cached = fleetServeSpaceCache.get(pid);
  if (!cached || Date.now() - cached.at > FLEET_SERVE_CACHE_TTL_MS) {
    probeFleetRootServeSpace(port, host, pid);
  } else if (cached.probing) {
    /* wait for next scan */
  }
  const entry = fleetServeSpaceCache.get(pid);
  const holder = {
    pid,
    host: host || os.hostname(),
    at: data.startedAt || null,
    legacy: true,
    multiSpace: false,
    port,
    source: 'fleet-dashboard-serve',
  };
  if (!entry || entry.unknown || entry.probing) {
    return { reason: 'legacy-dashboard', holder, space: null, unknown: true };
  }
  return {
    reason: 'legacy-dashboard',
    holder,
    space: entry.space,
    unknown: false,
  };
}

/**
 * Detect a foreign live dashboard that should prevent acquiring the lease.
 * @returns {null|{ ok: false, reason: string, holder: object, legacy?: boolean }}
 */
function detectForeignDashboardHold(home, opts = {}) {
  const spaceHold = legacyDashboardHoldFromSpaceHome(home, opts);
  if (spaceHold) {
    return {
      ok: false,
      reason: spaceHold.reason,
      holder: spaceHold.holder,
      legacy: Boolean(spaceHold.holder && spaceHold.holder.legacy),
    };
  }

  const spaceName = opts.space != null ? String(opts.space) : null;
  const fleetHold = fleetRootLegacyHold(opts);
  if (fleetHold && fleetHold.unknown) {
    // Cannot determine which space — do not block other spaces; log once per pid.
    const pid = fleetHold.holder && fleetHold.holder.pid;
    if (opts.logUnknownFleet && pid && !fleetUnknownLogged.has(pid)) {
      fleetUnknownLogged.add(pid);
      try {
        process.stderr.write(
          `aflt dashboard: live fleet-root dashboard pid ${pid} ` +
            `(port ${fleetHold.holder.port || '?'}) has no multiSpace flag and serveSpace is unknown; ` +
            `not blocking other spaces\n`
        );
      } catch (_) {
        /* ignore */
      }
    }
    return null;
  }
  if (fleetHold && !fleetHold.unknown && fleetHold.space && spaceName && fleetHold.space === spaceName) {
    return {
      ok: false,
      reason: 'legacy-dashboard',
      holder: fleetHold.holder,
      legacy: true,
    };
  }
  return null;
}

/**
 * Try to acquire the scheduler lease for a space home.
 * @returns {{ ok: true, path: string, acquired: boolean } | { ok: false, reason: string, holder?: object }}
 */
function tryAcquireSchedulerLease(home, opts = {}) {
  if (!home) return { ok: false, reason: 'no-home' };
  const lp = leasePath(home);

  const foreign = detectForeignDashboardHold(home, opts);
  if (foreign) return foreign;

  try {
    fs.mkdirSync(path.dirname(lp), { recursive: true, mode: 0o700 });
  } catch (_) {
    /* ignore */
  }

  const existing = readLease(home);
  if (existing && existing.ownedByUs) {
    // Refresh mtime / payload so peers see us as live.
    try {
      fs.writeFileSync(
        lp,
        serializeLease({
          pid: process.pid,
          host: os.hostname(),
          at: existing.at || nowIso(),
          meta: {
            kind: 'loop-scheduler',
            space: opts.space || null,
            refreshedAt: nowIso(),
          },
        })
      );
    } catch (_) {
      /* ignore */
    }
    return { ok: true, path: lp, acquired: true, refreshed: true };
  }
  if (existing && existing.alive && !existing.ownedByUs) {
    return {
      ok: false,
      reason: 'held',
      holder: {
        pid: existing.pid,
        host: existing.host,
        at: existing.at,
        legacy: false,
      },
    };
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lp, 'wx');
      try {
        fs.writeFileSync(
          fd,
          serializeLease({
            pid: process.pid,
            host: os.hostname(),
            at: nowIso(),
            meta: {
              kind: 'loop-scheduler',
              space: opts.space || null,
            },
          })
        );
      } finally {
        fs.closeSync(fd);
      }
      return { ok: true, path: lp, acquired: true };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        return { ok: false, reason: err && err.message ? err.message : String(err) };
      }
      if (tryBreakStaleLease(lp, opts)) continue;
      const holder = readLease(home);
      if (holder && holder.ownedByUs) {
        return { ok: true, path: lp, acquired: true, refreshed: true };
      }
      if (holder && holder.alive) {
        return {
          ok: false,
          reason: 'held',
          holder: { pid: holder.pid, host: holder.host, at: holder.at, legacy: false },
        };
      }
    }
  }
  return { ok: false, reason: 'busy' };
}

function releaseSchedulerLease(home, opts = {}) {
  const info = readLease(home);
  if (!info) return false;
  if (!info.ownedByUs && !opts.force) return false;
  try {
    fs.unlinkSync(info.path);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Release every scheduler.lease under the given homes that still names our pid.
 */
function releaseOwnedLeases(homes) {
  let n = 0;
  for (const home of homes || []) {
    if (!home) continue;
    if (releaseSchedulerLease(home)) n += 1;
  }
  return n;
}

/**
 * Status row for API payloads. Includes legacy dashboard-serve holders when
 * there is no lease file yet.
 */
function leaseStatusForHome(home, opts = {}) {
  const resolved = path.resolve(String(home));
  const info = readLease(home);
  if (info && info.alive) {
    return {
      home: resolved,
      space: opts.space || null,
      held: true,
      heldHere: Boolean(info.ownedByUs),
      holder: {
        pid: info.pid,
        host: info.host,
        at: info.at,
        legacy: false,
        reason: info.ownedByUs ? 'self' : 'held',
      },
      reason: info.ownedByUs ? 'self' : 'held',
    };
  }

  const foreign = detectForeignDashboardHold(home, opts);
  if (foreign) {
    return {
      home: resolved,
      space: opts.space || null,
      held: true,
      heldHere: false,
      holder: foreign.holder || null,
      reason: foreign.reason,
      legacy: Boolean(foreign.legacy),
    };
  }

  return {
    home: resolved,
    space: opts.space || null,
    held: false,
    heldHere: false,
    holder: null,
    reason: null,
  };
}

/** Test helper: clear the fleet-root serveSpace probe cache. */
function clearFleetServeSpaceCache() {
  fleetServeSpaceCache.clear();
  fleetUnknownLogged.clear();
}

/** Test helper: seed the probe cache. */
function setFleetServeSpaceCache(pid, entry) {
  fleetServeSpaceCache.set(Number(pid), { ...entry, at: Date.now(), probing: false });
}

module.exports = {
  LEASE_FILE,
  DEFAULT_STALE_MS,
  FLEET_SERVE_PROBE_TIMEOUT_MS,
  leasePath,
  parseLease,
  serializeLease,
  readLease,
  tryBreakStaleLease,
  tryAcquireSchedulerLease,
  releaseSchedulerLease,
  releaseOwnedLeases,
  leaseStatusForHome,
  isPidAlive,
  detectForeignDashboardHold,
  legacyDashboardHoldFromSpaceHome,
  fleetRootLegacyHold,
  probeFleetRootServeSpace,
  clearFleetServeSpaceCache,
  setFleetServeSpaceCache,
  readDashboardServeFile,
};
