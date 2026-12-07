'use strict';

/**
 * One live-view snapshot across every named space under the fleet root's
 * spaces/ dir (plus an explicit AGENTFLEET_HOME that is not a named space).
 * Each loop and session row carries its own `{ space, home }`, so status,
 * runner liveness and actions always use the loop's own home.
 *
 * Runs in the collector worker. Refresh cost stays bounded: a space with no
 * loops and no sessions file is skipped after a few stats, and a space whose
 * files have not changed and that has nothing live reuses its last result for
 * up to REUSE_MS.
 */

const fs = require('fs');
const path = require('path');

const REUSE_MS = 30 * 1000;
const LIVE_LOOP = new Set(['running', 'pending']);
const LIVE_SESSION = new Set(['working', 'running', 'waiting']);

function statKey(p) {
  try {
    const st = fs.statSync(p);
    return `${st.size}:${st.mtimeMs}`;
  } catch (_) {
    return '-';
  }
}

/** Cheap change signature of a home: registry plus each loop's state and runner lock. */
function homeFingerprint(home) {
  const parts = [`s=${statKey(path.join(home, 'sessions.json'))}`];
  let loops = 0;
  let names = [];
  try {
    names = fs.readdirSync(path.join(home, 'loops')).sort();
  } catch (_) {
    names = [];
  }
  for (const n of names) {
    const dir = path.join(home, 'loops', n);
    const state = statKey(path.join(dir, 'state.json'));
    if (state === '-') continue;
    loops += 1;
    parts.push(`${n}=${state}/${statKey(path.join(dir, 'runner.lock'))}`);
  }
  return { key: parts.join('|'), loops, hasSessions: parts[0] !== 's=-' };
}

function hasLiveWork(state) {
  const loops = (state && state.loops && state.loops.loops) || [];
  if (loops.some((l) => l && ((l.lock && l.lock.alive) || l.lockAlive || LIVE_LOOP.has(l.status)))) return true;
  const sessions = (state && state.sessions) || [];
  return sessions.some(
    (s) => s && (s.headlessRunning || LIVE_SESSION.has(s.activityState) || LIVE_SESSION.has(s.displayState))
  );
}

/**
 * Homes to read: every named space, plus `extraHome` when it is an explicit
 * home that is neither the fleet root nor a named space.
 * @returns {{ space: string|null, home: string }[]}
 */
function listHomes(opts = {}) {
  const spaceLib = require('../../space');
  const util = require('../../util');
  const out = spaceLib
    .listNamedSpaceDirs(opts.spacesRoot ? { spacesRoot: opts.spacesRoot } : {})
    .map((d) => ({ space: d.name, home: path.resolve(d.path) }));
  if (opts.extraHome) {
    const extra = path.resolve(String(opts.extraHome));
    const root = path.resolve(opts.fleetRoot || util.defaultFleetDir());
    const known = out.some((h) => h.home === extra);
    if (!known && extra !== root) {
      out.push({ space: spaceLib.namedSpaceFromHome(extra) || null, home: extra });
    }
  }
  return out;
}

/**
 * @param {{ spacesRoot?: string, fleetRoot?: string, extraHome?: string|null,
 *   herdrFetch?: object, isAlive?: Function, now?: number, cache?: Map,
 *   collectHome?: Function, loopLib?: object }} [opts]
 */
function collectAllSpaces(opts = {}) {
  const now = opts.now != null ? opts.now : Date.now();
  const cache = opts.cache || new Map();
  const collectHome =
    opts.collectHome ||
    ((home, space) =>
      require('../../fleet-snapshot').collectStateForHome(home, {
        space,
        herdrFetch: opts.herdrFetch,
        isAlive: opts.isAlive,
      }));
  const { attachLoopDetails } = require('./snapshot');
  const loopLib = opts.loopLib || require('../../loop');

  const sessions = [];
  const loops = [];
  const spaces = [];
  const errors = [];
  const seen = new Set();
  for (const { space, home } of listHomes(opts)) {
    seen.add(home);
    const fp = homeFingerprint(home);
    const info = { name: space, home, loops: 0, sessions: 0 };
    if (!fp.loops && !fp.hasSessions) {
      cache.delete(home);
      spaces.push({ ...info, empty: true });
      continue;
    }
    let state;
    const hit = cache.get(home);
    if (hit && hit.key === fp.key && !hit.live && now - hit.at < REUSE_MS) {
      state = hit.state;
    } else {
      try {
        state = attachLoopDetails(collectHome(home, space), loopLib, { home, space });
        cache.set(home, { key: fp.key, at: now, live: hasLiveWork(state), state });
      } catch (err) {
        cache.delete(home);
        const message = String(err && err.message ? err.message : err);
        errors.push(`${space || home}: ${message}`);
        spaces.push({ ...info, error: message });
        continue;
      }
    }
    const spaceLoops = (state.loops && state.loops.loops) || [];
    const spaceSessions = state.sessions || [];
    loops.push(...spaceLoops);
    sessions.push(...spaceSessions);
    spaces.push({ ...info, loops: spaceLoops.length, sessions: spaceSessions.length });
  }
  for (const k of cache.keys()) if (!seen.has(k)) cache.delete(k);
  return {
    generatedAt: new Date(now).toISOString(),
    sessions,
    loops: { ok: true, loops },
    spaces,
    errors,
  };
}

module.exports = {
  collectAllSpaces,
  listHomes,
  homeFingerprint,
  hasLiveWork,
  REUSE_MS,
};
