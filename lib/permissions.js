'use strict';

/**
 * Pre-approved ("allow-all") launches.
 *
 * A session with allowAll=true starts its engine with every permission
 * granted, on every launch (new, run, resume, Herdr panel, spawn, loop):
 *   Copilot: --allow-all (tools + paths + URLs; no approval prompts)
 *   Cursor:  --force (tools/shell); --trust is already on by default
 *   OpenCode: no stable flag yet (ignored)
 *
 * Precedence: session.allowAll (true/false, set by --allow-all /
 * --no-allow-all) > AFLT_ALLOW_ALL env > config.json "allowAll" > off.
 */

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on', 'y']);
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off', 'n', '']);

function parseBool(raw) {
  if (raw === true || raw === false) return raw;
  if (raw == null) return null;
  const v = String(raw).trim().toLowerCase();
  if (TRUE_WORDS.has(v)) return true;
  if (FALSE_WORDS.has(v)) return false;
  return null;
}

/** true / false from --allow-all|--yolo / --no-allow-all, else null. */
function allowAllFromFlags(flags = {}) {
  if (flags['no-allow-all']) return false;
  if (flags['allow-all'] != null || flags.yolo != null) {
    const v = parseBool(flags['allow-all'] != null ? flags['allow-all'] : flags.yolo);
    return v == null ? true : v;
  }
  return null;
}

function loadConfigFor(env) {
  const fs = require('fs');
  const path = require('path');
  const { fleetDirFromEnv } = require('./util');
  try {
    const raw = fs.readFileSync(path.join(fleetDirFromEnv(env || process.env), 'config.json'), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (_) {
    return {};
  }
}

/** Space/fleet default: AFLT_ALLOW_ALL, else config.json allowAll. */
function allowAllDefault({ env = process.env, cfg } = {}) {
  const fromEnv = parseBool(env && env.AFLT_ALLOW_ALL);
  if (fromEnv != null) return { value: fromEnv, source: 'env' };
  const data = cfg || loadConfigFor(env);
  if (data && data.allowAll === true) return { value: true, source: 'config' };
  return { value: false, source: 'default' };
}

/** Effective pre-approval for a session's launch. */
function sessionAllowAll(session, opts = {}) {
  if (session && (session.allowAll === true || session.allowAll === false)) {
    return session.allowAll;
  }
  return allowAllDefault(opts).value;
}

module.exports = {
  parseBool,
  allowAllFromFlags,
  allowAllDefault,
  sessionAllowAll,
};
