'use strict';

/**
 * Default-fleet vs named-space policy and mixed-fleet detection for the
 * fleet root (`$HOME/.agentfleet`, which holds `spaces/`).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  envNonEmpty,
  homeDir,
  defaultFleetDir,
  currentSpaceName,
} = require('./util');

/**
 * True when the effective fleet directory is the unnamed fleet root (not a named
 * space path under `spaces/` and not an arbitrary explicit override).
 */
function isDefaultFleetHome(env = process.env) {
  if (currentSpaceName()) return false;
  const explicit = envNonEmpty(env, 'AGENTFLEET_HOME');
  const home = explicit || defaultFleetDir(env);
  const def = defaultFleetDir(env);
  return path.resolve(home) === path.resolve(def);
}

function hasNamedSpaceSelection(env = process.env) {
  return Boolean(currentSpaceName() || envNonEmpty(env, 'AFLT_SPACE'));
}

function readProjectSpace(cwd) {
  if (!cwd) return null;
  try {
    const loopInit = require('./loop-init');
    const pc = loopInit.readProjectConfig(path.resolve(cwd));
    const s = pc && pc.space != null ? String(pc.space).trim() : '';
    return s || null;
  } catch (_) {
    return null;
  }
}

function fleetSpaceRefusalMessage(kind = 'mutate') {
  const lead =
    kind === 'serve'
      ? 'refusing to serve the dashboard from the fleet root (~/.agentfleet). '
      : 'refusing to create fleet state in the fleet root (~/.agentfleet). ';
  return (
    lead +
    'Pick a named space: aflt --space <name> …, export AFLT_SPACE=<name>, or run from a project ' +
    'with "space" in .agentfleet.json. Start a project with aflt init <name> (creates a space).'
  );
}

/** Named space names under spaces/ (alphabetical), for read-side refusals. */
function listNamedSpaceNames(opts = {}) {
  try {
    const spaceLib = require('./space');
    return spaceLib.listNamedSpaceDirs(opts).map((s) => s.name);
  } catch (_) {
    return [];
  }
}

/**
 * Text refusal when a read command hits the unnamed fleet root.
 * Lists available spaces (one per line) or a create hint when empty.
 */
function fleetSpaceReadRefusalMessage(spaces = []) {
  const lead =
    'a space must be specified (`--space NAME` or `AFLT_SPACE=NAME`, or a project .agentfleet.json "space")';
  if (!spaces.length) {
    return `${lead}\nno spaces yet — create one with: aflt space create <name>`;
  }
  return `${lead}\n${spaces.join('\n')}`;
}

/**
 * Reject removed `--no-space` / `--no-space=…` anywhere in argv.
 * @returns {string[]} argv unchanged when the flag is absent
 */
function rejectNoSpaceFlag(argv) {
  for (const a of Array.isArray(argv) ? argv : []) {
    if (a === '--no-space' || (typeof a === 'string' && a.startsWith('--no-space='))) {
      const err = new Error(
        'unknown flag: --no-space\n' +
          'Named spaces are required. Use --space <name>, export AFLT_SPACE=<name>, or set "space" in .agentfleet.json.'
      );
      err.code = 'UNKNOWN_FLAG';
      throw err;
    }
  }
  return Array.isArray(argv) ? argv : [];
}

/**
 * @returns {{ ok: true, reason: string } | { ok: false, message: string }}
 */
function assessFleetSpaceForMutation(opts = {}) {
  const env = opts.env || process.env;
  if (env.AGENTFLEET_TEST_HERMETIC === '1' && envNonEmpty(env, 'AGENTFLEET_HOME')) {
    return { ok: true, reason: 'hermetic-explicit-home' };
  }
  if (!isDefaultFleetHome(env)) return { ok: true, reason: 'non-default-home' };
  if (hasNamedSpaceSelection(env)) return { ok: true, reason: 'named-space' };
  const projectSpace = readProjectSpace(opts.cwd);
  if (projectSpace) return { ok: true, reason: 'project-space', space: projectSpace };
  return { ok: false, message: fleetSpaceRefusalMessage(opts.kind || 'mutate') };
}

function assertFleetSpaceForMutation(opts = {}) {
  const r = assessFleetSpaceForMutation(opts);
  if (!r.ok) {
    const err = new Error(r.message);
    err.code = 'FLEET_SPACE_REQUIRED';
    throw err;
  }
  return r;
}

/**
 * Same hermetic / named-space / project-space rules as mutation, for read
 * commands that would otherwise show an empty or misleading fleet root.
 * @returns {{ ok: true, reason: string, spaces: string[] }
 *   | { ok: false, message: string, code: string, spaces: string[], current: null }}
 */
function assessFleetSpaceForRead(opts = {}) {
  const env = opts.env || process.env;
  const spaces = listNamedSpaceNames(opts);
  if (env.AGENTFLEET_TEST_HERMETIC === '1' && envNonEmpty(env, 'AGENTFLEET_HOME')) {
    return { ok: true, reason: 'hermetic-explicit-home', spaces };
  }
  if (!isDefaultFleetHome(env)) return { ok: true, reason: 'non-default-home', spaces };
  if (hasNamedSpaceSelection(env)) return { ok: true, reason: 'named-space', spaces };
  const projectSpace = readProjectSpace(opts.cwd);
  if (projectSpace) return { ok: true, reason: 'project-space', space: projectSpace, spaces };
  return {
    ok: false,
    message: fleetSpaceReadRefusalMessage(spaces),
    code: 'FLEET_SPACE_REQUIRED',
    spaces,
    current: null,
  };
}

function assertFleetSpaceForRead(opts = {}) {
  const r = assessFleetSpaceForRead(opts);
  if (!r.ok) {
    const err = new Error(r.message);
    err.code = r.code || 'FLEET_SPACE_REQUIRED';
    err.spaces = r.spaces || [];
    err.current = r.current != null ? r.current : null;
    throw err;
  }
  return r;
}

function gitRootDir(cwd) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status === 0) {
    const t = String(r.stdout || '').trim();
    if (t) {
      try {
        return fs.realpathSync.native(t);
      } catch (_) {
        return path.resolve(t);
      }
    }
  }
  try {
    return fs.realpathSync.native(path.resolve(cwd));
  } catch (_) {
    return path.resolve(cwd);
  }
}

/** Stable family key for a session cwd or loop workdir. */
function cwdFamilyKey(cwd) {
  if (!cwd || !String(cwd).trim()) return 'unknown';
  return `cwd:${gitRootDir(String(cwd).trim())}`;
}

function sessionFamilyKey(session) {
  if (!session || typeof session !== 'object') return 'unknown';
  const project = session.project != null ? String(session.project).trim() : '';
  if (project) return `project:${project}`;
  return cwdFamilyKey(session.cwd);
}

function loopFamilyKey(loopDir, state, definition) {
  const def =
    definition ||
  (state && state.definition) ||
    null;
  if (def && def.project != null && String(def.project).trim()) {
    return `project:${String(def.project).trim()}`;
  }
  const cwd = (def && def.cwd) || (state && state.cwd) || null;
  if (cwd) {
    const base = state && state.definitionPath ? path.dirname(state.definitionPath) : loopDir;
    const resolved = path.isAbsolute(cwd) ? cwd : path.resolve(base, cwd);
    return cwdFamilyKey(resolved);
  }
  return `loop:${loopDir}`;
}

/**
 * Inspect the fleet root for more than one project/cwd family.
 * @param {string} [home] fleet dir (default from env)
 * @returns {{
 *   mixed: boolean,
 *   families: string[],
 *   sessions: number,
 *   loops: number,
 *   detail: string,
 * }}
 */
function analyzeMixedDefaultFleet(home, opts = {}) {
  const fleetHome = home || defaultFleetDir(opts.env || process.env);
  const families = new Set();
  let sessionCount = 0;
  let loopCount = 0;

  const sessionsPath = path.join(fleetHome, 'sessions.json');
  try {
    const raw = fs.readFileSync(sessionsPath, 'utf8');
    const data = JSON.parse(raw);
    for (const s of data.sessions || []) {
      sessionCount++;
      families.add(sessionFamilyKey(s));
    }
  } catch (_) {
    /* missing or invalid */
  }

  const loopsRoot = path.join(fleetHome, 'loops');
  try {
    for (const name of fs.readdirSync(loopsRoot)) {
      const loopDir = path.join(loopsRoot, name);
      if (!fs.statSync(loopDir).isDirectory()) continue;
      const statePath = path.join(loopDir, 'state.json');
      if (!fs.existsSync(statePath)) continue;
      loopCount++;
      let state = null;
      let definition = null;
      try {
        state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      } catch (_) {
        /* ignore */
      }
      const defPath = path.join(loopDir, 'definition.json');
      if (fs.existsSync(defPath)) {
        try {
          definition = JSON.parse(fs.readFileSync(defPath, 'utf8'));
        } catch (_) {
          /* ignore */
        }
      }
      families.add(loopFamilyKey(loopDir, state, definition));
    }
  } catch (_) {
    /* no loops dir */
  }

  const list = [...families].sort();
  const mixed = list.length > 1;
  const detail = mixed
    ? `fleet root mixes ${list.length} project/cwd families (${list.join(', ')}); use named spaces`
    : list.length === 1
      ? `single family in fleet root (${list[0]})`
      : 'fleet root has no sessions or loops yet';
  return { mixed, families: list, sessions: sessionCount, loops: loopCount, detail };
}

module.exports = {
  isDefaultFleetHome,
  hasNamedSpaceSelection,
  readProjectSpace,
  fleetSpaceRefusalMessage,
  fleetSpaceReadRefusalMessage,
  listNamedSpaceNames,
  assessFleetSpaceForMutation,
  assertFleetSpaceForMutation,
  assessFleetSpaceForRead,
  assertFleetSpaceForRead,
  rejectNoSpaceFlag,
  analyzeMixedDefaultFleet,
  sessionFamilyKey,
  cwdFamilyKey,
  loopFamilyKey,
  gitRootDir,
};
