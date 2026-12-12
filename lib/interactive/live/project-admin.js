'use strict';

/**
 * Archive, unarchive and delete a project from the live view. A project is a
 * loop row (its loop root session with every descendant, the loop's phase and
 * worker sessions, earlier roots of the same loop, and the `loop-init-*`
 * planning session that wrote the loop) or a session row (that session with
 * its descendants). Every call runs against the row's own home, like
 * loop-actions.js. Results are `{ ok, message }` with a plain sentence.
 *
 * Archive and unarchive are `aflt archive` / `aflt unarchive --with-children`
 * (lib/archive.js). Delete is `aflt purge --with-children` (lib/purge.js) on
 * every top-level session of the project, then the loop's own state folder
 * `<home>/loops/<name>/`. The project folder (the loop's cwd) is never touched.
 */

const fs = require('fs');
const path = require('path');

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/**
 * @param {{ env?: object, home?: string, registry?: object, archiveLib?: object,
 *   purgeLib?: object, loop?: object, isAlive?: Function, hostname?: string }} [deps]
 */
function createProjectAdmin(deps = {}) {
  const env = deps.env || process.env;
  const util = require('../../util');
  const registry = deps.registry || require('../../registry');
  const archiveLib = deps.archiveLib || require('../../archive');
  const purgeLib = deps.purgeLib || require('../../purge');
  const loop = deps.loop || require('../../loop');
  const probe = {
    ...(deps.isAlive ? { isAlive: deps.isAlive } : {}),
    ...(deps.hostname ? { hostname: deps.hostname } : {}),
  };

  function homeOf(r) {
    return path.resolve(r.home || (r.space ? util.spaceHomeDir(r.space) : deps.home || util.fleetDirFromEnv(env)));
  }

  function sessionsIn(home) {
    return (registry.loadFromHome(home).sessions || []).filter(Boolean);
  }

  function isLoopInit(s) {
    const tagged = Array.isArray(s.tags) && s.tags.some((t) => /^loop-init-/.test(String(t)));
    return tagged || /^loop-init-/.test(String(s.title || ''));
  }

  /**
   * The project behind a row ref: `{ kind, name, home, cwd, tops, members, state }`.
   * `tops` are the sessions to act on with children; `members` is every session
   * those reach (used for the busy check).
   */
  function projectOf(ref, kind) {
    const r = typeof ref === 'string' ? { name: ref } : ref || {};
    const home = homeOf(r);
    const all = sessionsIn(home);
    const byId = new Map(all.map((s) => [s.id, s]));
    const tops = [];
    let state = null;
    let name;
    let cwd = null;
    if (kind === 'session') {
      const s = byId.get(r.id);
      name = r.title || (s && s.title) || r.id;
      if (s) {
        tops.push(s);
        cwd = s.cwd || null;
      }
    } else {
      name = r.name;
      state = SAFE_NAME.test(String(name || '')) ? loop.loadStateFromHome(home, name) : null;
      const def = (state && state.definition) || {};
      cwd = def.cwd || null;
      const root = state && state.loopRootSessionId ? byId.get(state.loopRootSessionId) : null;
      if (root) tops.push(root);
      for (const s of all) {
        if (s === root || s.parent) continue;
        if (s.kind === 'loop' && s.loopName === name) tops.push(s);
      }
      const phaseIds = Object.values((state && state.phases) || {}).map((p) => p && p.sessionId).filter(Boolean);
      for (const id of phaseIds) if (byId.has(id)) tops.push(byId.get(id));
      if (state) {
        for (const w of loop.loopWorkerSessions(state, { home })) if (byId.has(w.id)) tops.push(byId.get(w.id));
      }
      const project = (root && root.project) || def.project || null;
      const rootCwd = (root && root.cwd) || cwd;
      for (const s of all) {
        if (s.parent || s === root || !isLoopInit(s)) continue;
        const sameProject = project && s.project === project;
        const sameCwd = rootCwd && s.cwd && path.resolve(s.cwd) === path.resolve(rootCwd);
        if (sameProject || sameCwd) tops.push(s);
      }
    }
    const members = [];
    const seen = new Set();
    const reach = new Map();
    for (const t of tops) {
      if (reach.has(t.id)) continue;
      const set = archiveLib.collectWithDescendants(t, all);
      reach.set(t.id, set);
      for (const s of set) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        members.push(s);
      }
    }
    // Keep only tops no other top already reaches, so nothing is acted on twice.
    const uniqueTops = [...reach.keys()]
      .filter((id) => ![...reach.entries()].some(([other, set]) => other !== id && set.some((s) => s.id === id)))
      .map((id) => byId.get(id));
    return { kind: kind === 'session' ? 'session' : 'loop', name, home, cwd, tops: uniqueTops, members, state, all };
  }

  /** The member that blocks a change (a live runner, a loop waiting, a busy session), or null. */
  function busyIn(p) {
    if (p.kind === 'loop' && p.state) {
      const lock = loop.readLockInfoFromHome(p.home, p.name);
      if (lock && lock.alive) return p.name;
      const st = String(p.state.status || '');
      if (st === 'waiting' || st === 'needs_human' || (p.state.gate && p.state.gate.waiting)) return p.name;
    }
    for (const s of p.members) {
      if (archiveLib.sessionBusyForMutation(s, probe).busy) return s.title || s.id;
    }
    return null;
  }

  function busyMessage(name, verb) {
    return `${name} is running. Press x to stop it first, then ${verb} it.`;
  }

  /**
   * What a confirm needs to say, or why it must not be asked:
   * `{ ok, name, cwd, message? }`.
   */
  function check(ref, kind, verb) {
    const p = projectOf(ref, kind);
    if (busyIn(p)) return { ok: false, name: p.name, message: busyMessage(p.name, verb) };
    return { ok: true, name: p.name, cwd: p.cwd };
  }

  function archive(ref, kind) {
    const p = projectOf(ref, kind);
    if (busyIn(p)) return { ok: false, message: busyMessage(p.name, 'archive') };
    if (!p.tops.length) return { ok: false, message: `${p.name} has nothing to archive yet.` };
    for (const t of p.tops) {
      const r = archiveLib.archiveSessions(t, { withChildren: true, home: p.home, sessions: p.all, ...probe });
      if (!r.ok) return { ok: false, message: busyMessage(p.name, 'archive') };
    }
    return { ok: true, message: `Archived ${p.name}. Press v to see archived projects.` };
  }

  function unarchive(ref, kind) {
    const p = projectOf(ref, kind);
    if (!p.tops.length) return { ok: false, message: `${p.name} can't be brought back.` };
    for (const t of p.tops) {
      const r = archiveLib.unarchiveSessions(t, { withChildren: true, home: p.home, sessions: p.all });
      if (!r.ok) return { ok: false, message: `Could not bring ${p.name} back.` };
    }
    return { ok: true, message: `${p.name} is back in the list.` };
  }

  /**
   * `<home>/loops/<name>/` when it is safe to delete: the name is a plain loop
   * name, the home is the fleet root or a named space under it, and neither the
   * loops folder nor the loop folder is a symlink. Otherwise null.
   */
  function loopStateDir(home, name) {
    if (!SAFE_NAME.test(String(name || '')) || name === '.' || name === '..') return null;
    const fleetRoot = path.resolve(util.defaultFleetDir());
    const spacesRoot = path.resolve(util.spacesRootDir());
    const h = path.resolve(home);
    if (h !== fleetRoot && path.dirname(h) !== spacesRoot) return null;
    const loopsDir = path.join(h, 'loops');
    const dir = path.join(loopsDir, name);
    if (path.dirname(dir) !== loopsDir) return null;
    try {
      if (fs.lstatSync(loopsDir).isSymbolicLink()) return null;
      const st = fs.lstatSync(dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    } catch (_) {
      return null;
    }
    return dir;
  }

  function remove(ref, kind) {
    const p = projectOf(ref, kind);
    if (busyIn(p)) return { ok: false, message: busyMessage(p.name, 'delete') };
    const engineEnv = require('../../home-internal').internalHomeEnv(env, p.home);
    for (const t of p.tops) {
      const r = purgeLib.purgeSession(t, { apply: true, withChildren: true, home: p.home, env: engineEnv, sessions: p.all, ...probe });
      if (!r.ok) return { ok: false, message: `Could not delete ${p.name}: ${firstLine(r.error || 'unknown error')}` };
    }
    let kept = '';
    if (p.kind === 'loop' && p.state) {
      const dir = loopStateDir(p.home, p.name);
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
      else kept = ` Its saved loop state was kept (${path.join(p.home, 'loops', String(p.name))}).`;
    }
    return { ok: true, message: `Deleted ${p.name}. Your project folder is kept.${kept}` };
  }

  return { projectOf, check, archive, unarchive, remove, loopStateDir };
}

function firstLine(s) {
  return String(s || '').split('\n')[0];
}

module.exports = {
  createProjectAdmin,
};
