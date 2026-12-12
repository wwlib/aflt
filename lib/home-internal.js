'use strict';

/**
 * AGENTFLEET_HOME is internal plumbing: aflt sets it for the processes it
 * starts (loop runner, workers, MCP server, interactive actions, making-of) and
 * tests use it for throwaway homes. Users select a space with `--space` or the
 * project's `.agentfleet.json`.
 *
 * Every place where aflt itself sets AGENTFLEET_HOME also sets the marker
 * AFLT_HOME_INTERNAL=1 in the same env. The marker lives in the environment, so
 * it reaches grandchildren. A non-empty AGENTFLEET_HOME without the marker is
 * "user-set" (exported in a shell), which earns a warning, a doctor warning and
 * blocks `space retire`. Behavior is otherwise unchanged: an explicit
 * AGENTFLEET_HOME still wins.
 */

const path = require('path');

/** Env var aflt sets next to every AGENTFLEET_HOME it sets itself. */
const HOME_INTERNAL_MARKER = 'AFLT_HOME_INTERNAL';

/** Trimmed env value; '' when empty or an unresolved `${env:NAME}` literal. */
function nonEmpty(env, key) {
  const v = env && env[key] != null ? String(env[key]).trim() : '';
  if (/^\$\{env:[^}]*\}$/.test(v)) return '';
  return v;
}

/**
 * Set AGENTFLEET_HOME (when `home` is given) and the aflt marker on `env`.
 * Mutates and returns `env`. Without `home` an existing value is kept and only
 * marked (aflt is passing its own value on).
 *
 * @param {NodeJS.ProcessEnv|object} env
 * @param {string} [home]
 * @returns {NodeJS.ProcessEnv|object}
 */
function markInternalHome(env, home) {
  if (home != null && String(home).trim() !== '') {
    env.AGENTFLEET_HOME = path.resolve(String(home));
  }
  if (nonEmpty(env, 'AGENTFLEET_HOME')) env[HOME_INTERNAL_MARKER] = '1';
  return env;
}

/**
 * Copy of `base` with AGENTFLEET_HOME set to `home` and the aflt marker.
 *
 * @param {NodeJS.ProcessEnv|object} base
 * @param {string} home
 */
function internalHomeEnv(base, home) {
  return markInternalHome({ ...(base || process.env) }, home);
}

/** True when `env` carries the aflt marker (aflt itself set AGENTFLEET_HOME). */
function hasInternalMarker(env) {
  return nonEmpty(env, HOME_INTERNAL_MARKER) === '1';
}

/**
 * True when AGENTFLEET_HOME is non-empty and aflt did not set it (no marker).
 * Pass the env as the user gave it, before `--space` rewrote it.
 */
function isUserSetHome(env) {
  return Boolean(nonEmpty(env, 'AGENTFLEET_HOME')) && !hasInternalMarker(env);
}

/**
 * The user-set AGENTFLEET_HOME value, or '' (aflt-set, absent or empty).
 */
function userSetHomeValue(env) {
  return isUserSetHome(env) ? nonEmpty(env, 'AGENTFLEET_HOME') : '';
}

/**
 * Test hook: the hermetic suite sets AGENTFLEET_HOME on purpose, so user-set
 * checks stay quiet there unless a test forces them.
 *
 * @param {NodeJS.ProcessEnv|object} env
 * @param {{ force?: boolean }} [opts]
 */
function homeCheckSuppressed(env, opts = {}) {
  if (opts.force) return false;
  return nonEmpty(env, 'AGENTFLEET_TEST_HERMETIC') === '1';
}

/**
 * Warning text for a user-set AGENTFLEET_HOME, or null when nothing should be
 * printed. Pure; the caller prints it once to stderr.
 *
 * Quiet when: not user-set (empty, or the aflt marker is present), not an
 * interactive shell, `--json` / `--quiet` is among argv, or under the hermetic
 * test env (unless `opts.force`).
 *
 * @param {NodeJS.ProcessEnv|object} env  env as the user gave it
 * @param {{ isTTY?: boolean, argv?: string[], force?: boolean }} [opts]
 * @returns {string|null}
 */
function userSetHomeWarning(env, opts = {}) {
  const value = userSetHomeValue(env);
  if (!value) return null;
  if (!opts.isTTY) return null;
  if (homeCheckSuppressed(env, opts)) return null;
  const argv = Array.isArray(opts.argv) ? opts.argv : [];
  if (argv.includes('--json') || argv.includes('--quiet')) return null;
  return (
    `aflt: AGENTFLEET_HOME is set in your shell (${value}). aflt manages it internally; ` +
    "pick a space with --space NAME or the project's .agentfleet.json instead. " +
    'Clear it with: unset AGENTFLEET_HOME'
  );
}

/**
 * Print the user-set warning once. Never throws; never changes the exit code.
 *
 * @param {NodeJS.ProcessEnv|object} env  env as the user gave it
 * @param {{ argv?: string[], force?: boolean, isTTY?: boolean, stderr?: { write: Function, isTTY?: boolean }, stdin?: { isTTY?: boolean } }} [opts]
 * @returns {string|null} the text printed, or null
 */
function warnIfUserSetHome(env, opts = {}) {
  try {
    const stderr = opts.stderr || process.stderr;
    const stdin = opts.stdin || process.stdin;
    const isTTY = opts.isTTY != null ? Boolean(opts.isTTY) : Boolean(stderr.isTTY && stdin.isTTY);
    const text = userSetHomeWarning(env, { isTTY, argv: opts.argv, force: opts.force });
    if (text) stderr.write(`${text}\n`);
    return text;
  } catch (_) {
    return null;
  }
}

module.exports = {
  HOME_INTERNAL_MARKER,
  markInternalHome,
  internalHomeEnv,
  hasInternalMarker,
  isUserSetHome,
  userSetHomeValue,
  homeCheckSuppressed,
  userSetHomeWarning,
  warnIfUserSetHome,
};
