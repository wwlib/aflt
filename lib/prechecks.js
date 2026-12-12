'use strict';

/**
 * Two cheap checks that run before aflt needs the thing, so the user hears
 * about a missing tool up front instead of from a failure halfway through:
 *
 * - the `zip` and `unzip` programs behind "zip and delete a space"
 *   (lib/space-retire.js needs both);
 * - the git identity (user.name and user.email) behind the wizard's commits.
 *
 * Nothing here changes anything. In particular, aflt never sets a git
 * identity: it only says how. Each check also has an advisory `aflt doctor`
 * row (status "ok" or "warn", never "fail").
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const util = require('./util');

const ARCHIVE_TOOLS = Object.freeze(['zip', 'unzip']);

const ARCHIVE_TOOLS_INSTALL =
  'Install them with: sudo apt install zip unzip (Debian, Ubuntu), sudo dnf install zip unzip (Fedora), or brew install zip unzip (macOS).';

/**
 * The archive tools that are not on PATH, in the order zip, unzip. Looks the
 * same way lib/space-retire.js does, so a pass here means the archive can run.
 * @param {object} [env]
 * @param {(cmd: string, env?: object) => string|null} [whichFn] test seam
 * @returns {string[]}
 */
function missingArchiveTools(env = process.env, whichFn = util.which) {
  return ARCHIVE_TOOLS.filter((name) => !(whichFn(name, env) || whichFn(name)));
}

/** Plain sentences for a non-empty list from missingArchiveTools. */
function archiveToolsLines(missing) {
  const list = missing.map((n) => `\`${n}\``).join(' and ');
  const verb = missing.length === 1 ? 'is' : 'are';
  return [
    `${list} ${verb} not installed (or not on your PATH), and a space cannot be zipped without ${missing.length === 1 ? 'it' : 'them'}.`,
    ARCHIVE_TOOLS_INSTALL,
    'Nothing was zipped or deleted. Install them, then press S again.',
  ];
}

/**
 * @param {object} [env]
 * @param {{ which?: Function }} [deps]
 * @returns {{ ok: boolean, missing: string[], lines: string[] }}
 */
function archiveToolsStatus(env = process.env, deps = {}) {
  const missing = missingArchiveTools(env, deps.which);
  return { ok: missing.length === 0, missing, lines: missing.length ? archiveToolsLines(missing) : [] };
}

/** `aflt doctor` row: advisory (a warning), because only archiving needs these. */
function archiveToolsCheck(env = process.env, deps = {}) {
  const st = archiveToolsStatus(env, deps);
  if (st.ok) return { name: 'archive_tools', ok: true, status: 'ok', detail: 'zip and unzip found' };
  return {
    name: 'archive_tools',
    ok: false,
    status: 'warn',
    detail: `${st.missing.join(' and ')} not found (needed to zip and delete a space). ${ARCHIVE_TOOLS_INSTALL}`,
  };
}

// ---------------------------------------------------------------------------
// Git identity

function nearestExistingDir(dir) {
  let cur = path.resolve(dir || process.cwd());
  for (let i = 0; i < 64; i++) {
    try {
      if (fs.statSync(cur).isDirectory()) return cur;
    } catch (_) {
      /* keep walking up */
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return process.cwd();
}

function defaultGitConfig(key, cwd, env) {
  const r = spawnSync('git', ['config', '--get', key], { cwd, env, encoding: 'utf8', timeout: 5000 });
  if (r.error) return { error: r.error.code || r.error.message };
  return { value: r.status === 0 ? String(r.stdout || '').trim() : '' };
}

/**
 * Whether `git commit` would know who is committing, from the folder's point
 * of view (its own config, then the user's, then the environment). A folder
 * that does not exist yet is judged from its nearest existing parent. Reads
 * only; never sets anything. When git cannot be run at all the answer is
 * "ok": a missing git is a different problem with its own message.
 *
 * @param {{ cwd?: string, env?: object, gitConfig?: (key: string, cwd: string, env: object) => { value?: string, error?: string } }} [opts]
 * @returns {{ ok: boolean, missing: ('user.name'|'user.email')[], name: string, email: string }}
 */
function gitIdentityStatus(opts = {}) {
  const env = opts.env || process.env;
  const cwd = nearestExistingDir(opts.cwd);
  const read = opts.gitConfig || defaultGitConfig;
  const cfgName = read('user.name', cwd, env);
  const cfgEmail = read('user.email', cwd, env);
  if (cfgName.error || cfgEmail.error) return { ok: true, missing: [], name: '', email: '' };
  const authorName = env.GIT_AUTHOR_NAME || cfgName.value;
  const committerName = env.GIT_COMMITTER_NAME || cfgName.value;
  const authorEmail = env.GIT_AUTHOR_EMAIL || cfgEmail.value || env.EMAIL || '';
  const committerEmail = env.GIT_COMMITTER_EMAIL || cfgEmail.value || env.EMAIL || '';
  const missing = [];
  if (!authorName || !committerName) missing.push('user.name');
  if (!authorEmail || !committerEmail) missing.push('user.email');
  return { ok: missing.length === 0, missing, name: authorName || '', email: authorEmail || '' };
}

/** The exact commands to run for the missing keys (a list of lines). */
function gitIdentityHowTo(missing) {
  const lines = [];
  if (missing.includes('user.name')) lines.push('  git config --global user.name "Your Name"');
  if (missing.includes('user.email')) lines.push('  git config --global user.email "you@example.com"');
  return lines;
}

/** Plain sentences for a failed gitIdentityStatus (the wizard shows this as one message). */
function gitIdentityLines(status) {
  const what = status.missing.join(' and ');
  return [
    `Git doesn't know who you are yet (${what} ${status.missing.length === 1 ? 'is' : 'are'} not set), so the first save (a local commit) would fail.`,
    'Run this once in a terminal, with your own details:',
    ...gitIdentityHowTo(status.missing),
    'Leave out --global to set it for one project folder only. aflt never sets this for you.',
  ];
}

/** `aflt doctor` row: advisory, since only commits need it. */
function gitIdentityCheck(opts = {}) {
  const st = gitIdentityStatus(opts);
  if (st.ok) return { name: 'git_identity', ok: true, status: 'ok', detail: st.name ? `${st.name} <${st.email}>` : 'ok' };
  const cmds = gitIdentityHowTo(st.missing).map((l) => l.trim()).join('; ');
  return {
    name: 'git_identity',
    ok: false,
    status: 'warn',
    detail: `${st.missing.join(' and ')} not set; the wizard's commits would fail. Run: ${cmds}`,
  };
}

module.exports = {
  ARCHIVE_TOOLS,
  missingArchiveTools,
  archiveToolsStatus,
  archiveToolsCheck,
  gitIdentityStatus,
  gitIdentityLines,
  gitIdentityHowTo,
  gitIdentityCheck,
};
