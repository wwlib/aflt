'use strict';

/**
 * Facts about project names the start flow needs: is a name already used by a
 * folder, a named space, or a loop in that space, which is the first free
 * name, and is a parent folder usable. This is the only start-flow module
 * (besides the executor) that reads the file system; the flow itself gets a
 * probe built here so it stays testable.
 */

const fs = require('fs');
const path = require('path');
const { normalizeProjectName, PROJECT_NAME_MAX } = require('../../util');
const vars = require('./vars');

const MAX_TRIES = 999;

function spacesRootFor(env) {
  return path.join(vars.homeFromEnv(env), '.agentfleet', 'spaces');
}

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Why `name` is not free under `parentDir`, or null when it is: 'folder'
 * (<parent>/<name> exists), 'space' (a named space <name> exists), 'loop' (a
 * loop <name> exists in that space).
 */
function takenReason(name, parentDir, env) {
  if (exists(path.join(parentDir, name))) return 'folder';
  const spaceHome = path.join(spacesRootFor(env), name);
  if (exists(spaceHome)) return 'space';
  if (exists(path.join(spaceHome, 'loops', name))) return 'loop';
  return null;
}

/** `${base}-${n}`, with the base shortened so the whole name stays within the limit. */
function withSuffix(base, n) {
  const suffix = `-${n}`;
  return normalizeProjectName(`${base.slice(0, PROJECT_NAME_MAX - suffix.length)}${suffix}`);
}

/**
 * First free name: base, base-2, base-3, ... (`startAt` is the first number
 * tried after base itself; with `skipBase` base is not tried). Null when none
 * of the first 999 is free.
 */
function firstFreeName(base, parentDir, env, opts = {}) {
  const b = normalizeProjectName(base) || 'project';
  if (!opts.skipBase && !takenReason(b, parentDir, env)) return b;
  for (let n = opts.startAt || 2; n <= MAX_TRIES; n++) {
    const name = withSuffix(b, n);
    if (!takenReason(name, parentDir, env)) return name;
  }
  return null;
}

/** An error sentence when `dir` cannot hold a new project folder, else null. */
function parentError(dir) {
  let st = null;
  try {
    st = fs.statSync(dir);
  } catch (_) {
    st = null;
  }
  if (!st) return `${dir} doesn't exist. Pick a folder inside one that does.`;
  if (!st.isDirectory()) return `${dir} is a file, not a folder. Pick a folder inside a real folder.`;
  return null;
}

/**
 * True when `<parent>/<name>` has a setup of this recipe that stopped part
 * way: rerunning the wizard on that name picks up where it stopped, so the
 * start flow suggests it instead of a new name.
 */
function resumable(name, parentDir, recipe, env) {
  try {
    const { progressFilePath } = require('./state');
    const { loadMachineFromState } = require('./machine');
    const dir = path.join(parentDir, name);
    if (!recipe || !exists(dir)) return false;
    const machine = loadMachineFromState(progressFilePath(recipe.name || (recipe._meta && recipe._meta.id), dir, env), recipe);
    const started = machine && Object.values(machine.steps).some((s) => s && s.status !== 'pending');
    return Boolean(machine && started && !machine.finished);
  } catch (_) {
    return false;
  }
}

/** The probe the start flow uses (tests inject their own). */
function createProbe(env) {
  return {
    resumable: (name, parentDir, recipe) => resumable(name, parentDir, recipe, env),
    firstFreeName: (base, parentDir, opts) => firstFreeName(base, parentDir, env, opts),
    takenReason: (name, parentDir) => takenReason(name, parentDir, env),
    parentError,
  };
}

module.exports = { spacesRootFor, takenReason, firstFreeName, parentError, resumable, createProbe };
