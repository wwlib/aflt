'use strict';

/**
 * Zip and delete a whole space from the live view. A space is a fleet home
 * under `~/.agentfleet/spaces/<name>` (every project in it), not one project.
 * Same shape as project-admin.js: results carry a plain sentence for the
 * screen. The work is lib/space-retire.js (`archiveSpace`, `retireSpace`),
 * called directly; nothing here shells out to the aflt CLI.
 *
 * The steps the store runs, in order: `precheck` (a dry run that writes
 * nothing), `zip`, `plan` (a dry run against that zip), `retire` (applied).
 *
 * This module never stops a process. A busy session, an active loop, a
 * per-space LaunchAgent or dashboard blocks the delete; `explainBlockers`
 * says what to stop, and the user does that themselves. No space is special:
 * `retireSpace`'s own checks decide.
 */

const prechecks = require('../../prechecks');

const KB = 1024;

/** `1234567` -> "1.2 MB". */
function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return 'unknown size';
  if (n < KB) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / KB;
  let i = 0;
  while (v >= KB && i < units.length - 1) {
    v /= KB;
    i += 1;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

function firstLine(s) {
  return String(s || '').split('\n')[0].trim();
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** What a busy-session blocker says about the session, in plain words. */
function busyWhy(blocker) {
  const m = /appears busy \((.*)\)/.exec(String(blocker.message || ''));
  const why = m ? m[1] : '';
  if (/live pane/.test(why)) return 'has a Herdr pane open';
  if (/waiting/.test(why)) return 'is waiting for you';
  return 'is still running';
}

/** One plain sentence (with what to do) for a single retire blocker. */
function explainBlocker(b, space) {
  const name = space || 'this space';
  const code = b && b.code;
  switch (code) {
    case 'env_override':
      if (b.key === 'AGENTFLEET_HOME') {
        const where = b.variant === 'points_at_space' ? 'pointing at this space' : 'pointing at another folder';
        return `aflt was started with AGENTFLEET_HOME ${where}${b.value ? ` (${b.value})` : ''}. aflt manages that variable internally, so a delete refuses while it is set in your shell. Quit, unset it in your shell (unset AGENTFLEET_HOME), open the live view again, then try again.`;
      }
      return `${b.key || 'An environment variable'} is set${b.value ? ` (${b.value})` : ''}, so a delete could hit a redirected folder. Quit, unset it in your shell (unset ${b.key || 'NAME'}), open the live view again, then try again.`;
    case 'launchagent':
      return `${name} has its own dashboard service installed (a LaunchAgent), which would bring the space back after it is deleted. Remove it yourself with: aflt --space ${name} service uninstall, then try again.`;
    case 'dashboard_live':
      return `A dashboard is serving ${name} on its own${b.port ? ` (port ${b.port})` : ''}. Stop it yourself (Ctrl-C in the terminal where it runs), then try again.`;
    case 'dashboard_stale':
      return `${name} has a leftover dashboard record that no longer matches a running dashboard. Close any dashboard started for ${name}, then try again.`;
    case 'dashboard_other_home':
      return `A dashboard that is not serving ${name} is using a port recorded in ${name}. Close any dashboard started for ${name}, then try again.`;
    case 'dashboard_pid_reuse':
      return `${name} has a dashboard record whose process is not listening any more. Close any dashboard started for ${name}, then try again.`;
    case 'dashboard_serve_invalid':
      return `${name} has a dashboard record that cannot be read. Close any dashboard started for ${name}, then try again.`;
    case 'loop_active':
      return `The loop ${b.loop || 'in this space'} is running. Select it in the list and press x to stop it, then try again.`;
    case 'session_busy': {
      const who = b.title || b.id || 'A session';
      return `The session ${who} ${busyWhy(b)}. Select it in the list and press x to stop it (or end it yourself), then try again.`;
    }
    case 'archive_required':
      return `There is no good zip of ${name} yet (${firstLine(b.message) || 'it is missing or unreadable'}). Press S and start again to make a new one.`;
    case 'archive_stale':
      return `The zip no longer matches ${name}, because something changed after it was made. Press S and start again to make a fresh zip.`;
    case 'memory_unpushed':
      return `The memory folder of ${name} has work that is not saved anywhere else (${firstLine(b.message)}). Commit and push it yourself, then try again.`;
    case 'purge_plan':
      return `${name} has sessions that cannot be removed cleanly yet (${firstLine(b.message)}). Look at the sessions in ${name}, then try again.`;
    case 'SPACE_NOT_FOUND':
      return `There is no space called ${name} any more. Close this and look at the list again.`;
    case 'SPACE_INVALID':
      return `${name} is not a valid space name, so nothing can be done with it.`;
    default: {
      const msg = firstLine((b && b.message) || 'Something is in the way');
      const hint = firstLine(b && b.hint);
      return hint ? `${msg}. ${hint}` : msg;
    }
  }
}

/**
 * Plain sentences for the blockers of a retire result (or a list of blockers).
 * @param {{ blockers?: object[], space?: string }|object[]} result
 * @param {string} [space]
 * @returns {string[]}
 */
function explainBlockers(result, space) {
  const list = Array.isArray(result) ? result : (result && result.blockers) || [];
  const name = space || (!Array.isArray(result) && result && result.space) || null;
  return list.filter(Boolean).map((b) => explainBlocker(b, name));
}

/**
 * @param {{ env?: object, baseEnv?: object, retireLib?: object,
 *   retireOpts?: object, out?: string, which?: Function }} [deps]
 *   `baseEnv` is the environment as it was before aflt changed it (the retire
 *   check refuses a redirecting variable that the user set). `retireOpts` is
 *   merged into every archive and retire call (a test seam).
 */
function createSpaceAdmin(deps = {}) {
  const env = deps.env || process.env;
  const baseEnv = deps.baseEnv || env;
  const retireLib = deps.retireLib || require('../../space-retire');
  const extra = deps.retireOpts || {};
  const out = deps.out || null;

  function retireCall(name, opts) {
    return retireLib.retireSpace(name, { env, originalEnv: baseEnv, ...extra, ...opts });
  }

  function blockersOf(r) {
    return explainBlockers(r, r && r.space ? r.space : undefined);
  }

  /** Are the zip and unzip programs installed? Runs first, before any space is picked. `{ ok, lines: string[] }`. */
  function tools() {
    const st = prechecks.archiveToolsStatus(env, { which: deps.which });
    return { ok: st.ok, lines: st.lines };
  }

  /** Dry run without a zip. Writes nothing. `{ ok, blockers: string[] }`. */
  function precheck(name) {
    const r = retireCall(name, { apply: false, noArchive: true });
    // No zip yet, so the zip checks are moot; an unpushed memory folder is waived by the zip too.
    const real = ((r && r.blockers) || []).filter((b) => b && !/^archive_/.test(String(b.code)) && b.code !== 'memory_unpushed');
    const blockers = explainBlockers(real, name);
    if (!blockers.length && r && r.ok === false && !(r.blockers || []).length) blockers.push(`${firstLine(r.error) || 'Something is in the way'}.`);
    return { ok: blockers.length === 0, blockers };
  }

  /** Zip the whole space. `{ ok, zip, bytes, size, message }`. */
  function zip(name) {
    const r = retireLib.archiveSpace(name, { env, ...(out ? { out } : {}), ...extra });
    if (!r || !r.ok) {
      return { ok: false, message: `Could not zip ${name}: ${firstLine(r && r.error) || 'unknown error'}. Nothing was deleted.` };
    }
    const size = formatSize(r.bytes);
    return { ok: true, zip: r.zip, bytes: r.bytes, size, message: `Zipped ${name} to ${r.zip} (${size}).` };
  }

  /** Dry run against the zip. `{ ok, blockers: string[], sessions, loops, removes: string[], keeps: string[] }`. `removes` and `keeps` say what else a delete takes and leaves outside the space. */
  function plan(name, zipPath) {
    const r = retireCall(name, { apply: false, archive: zipPath });
    const blockers = blockersOf(r);
    if (!blockers.length && r && r.ok === false && !(r.blockers || []).length) blockers.push(`${firstLine(r.error) || 'Something is in the way'}.`);
    return {
      ok: blockers.length === 0,
      blockers,
      sessions: Array.isArray(r && r.sessions) ? r.sessions.length : 0,
      loops: Array.isArray(r && r.loops) ? r.loops.length : 0,
      removes: (r && r.leftovers && r.leftovers.removes) || [],
      keeps: (r && r.leftovers && r.leftovers.keeps) || [],
    };
  }

  /** Delete the space for good (the zip is kept). `{ ok, message }`. */
  function retire(name, zipPath) {
    const r = retireCall(name, { apply: true, archive: zipPath });
    if (r && r.ok) {
      const n = Array.isArray(r.sessions) ? r.sessions.length : 0;
      const keeps = (r.leftovers && r.leftovers.keeps) || [];
      const kept = keeps.length ? ` Kept: ${keeps.join('; ')}.` : '';
      return { ok: true, message: `Deleted space ${name} (${plural(n, 'session')}). Its zip is kept at ${zipPath}.${kept}` };
    }
    const why = (r && r.blockers && r.blockers.length ? blockersOf(r)[0] : firstLine(r && r.error)) || 'unknown error';
    return { ok: false, message: `Could not delete ${name}: ${why.replace(/\.$/, '')}. Its zip is at ${zipPath}.` };
  }

  return { tools, precheck, zip, plan, retire, explainBlockers };
}

module.exports = {
  createSpaceAdmin,
  explainBlockers,
  formatSize,
};
