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

const fs = require('fs');
const path = require('path');

const prechecks = require('../../prechecks');
const { homeDir } = require('../../util');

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

const MAX_ZIPS = 30;

/** Shorten a path under the home folder to ~/…, for the screen. */
function tilde(p, home) {
  const h = home ? path.resolve(home) : null;
  const full = path.resolve(String(p));
  if (h && (full === h || full.startsWith(h + path.sep))) return '~' + full.slice(h.length);
  return full;
}

/** Plain wording for a skipped engine item (Cursor / Copilot chat). */
function skipWhy(reason) {
  const r = String(reason || '');
  if (/already exists/.test(r)) return 'already on this computer';
  if (/--no-engine|turned off/.test(r)) return 'chats were switched off';
  if (/workspace hash/.test(r)) return 'the project is in a different place on this computer';
  if (/lock files/.test(r)) return 'lock files are not restored';
  return r;
}

/** Plain sentence for one note (warning) of a restore. */
function explainRestoreWarning(w) {
  const m = String((w && w.message) || '');
  switch (w && w.code) {
    case 'redacted':
      return 'A secret (such as the notify key) was blanked out when the zip was made. Set it again if you need it.';
    case 'no_engine_data':
      return 'This zip has no Cursor or Copilot chats in it.';
    case 'loop_was_active':
      return m.replace(/; it is restored as it was and not resumed/, '. It comes back as it was and does not start by itself') + '.';
    case 'memory_outside_space':
      return 'The memory folder was kept outside the space, so it is not in the zip.';
    case 'symlinks_skipped':
      return m.replace('symlink(s)', 'shortcut(s) (symlinks)');
    case 'renamed':
      return 'Folder paths inside the restored space are updated to the new name. If it sets a dashboard port, change it so the two spaces do not clash.';
    default:
      return m;
  }
}

/** Plain sentences for the blockers of a restore result. */
function explainRestoreBlockers(r) {
  const list = ((r && r.blockers) || []).filter(Boolean);
  if (!list.length) {
    const why = firstLine(r && r.error) || 'Something is in the way';
    if (r && r.code === 'SPACE_INVALID') return [why.replace(/\.$/, '') + '.'];
    return ['That zip cannot be restored: ' + why.replace(/\.$/, '') + '.'];
  }
  return list.map((b) => {
    const msg = firstLine(b.message).replace(/\.$/, '');
    switch (b.code) {
      case 'target_active':
        return msg + '. Stop it yourself (select it in the list and press x), then try again.';
      case 'archive_run_active':
        return msg + '. Stop it first, then try again.';
      case 'zip_inside_target':
        return msg + '. Move the zip out of that folder first, then try again.';
      case 'env_override':
        return (b.key || 'An environment variable') + ' is set in your shell' + (b.value ? ' (' + b.value + ')' : '') + ', so aflt will not replace a space. Quit, unset it (unset ' + (b.key || 'NAME') + '), open the live view again, then try again.';
      default:
        return b.hint ? msg + '. ' + firstLine(b.hint) : msg + '.';
    }
  });
}

/** The dry-run (or result) of a restore as plain lines for the screen. */
function restoreLines(r, o = {}) {
  const m = r.manifest || {};
  const done = !r.dryRun;
  const lines = [];
  const was = r.renamed ? ' (it was zipped as ' + r.originalSpace + ')' : '';
  lines.push(done ? 'Restored the space ' + r.space + was + '.' : 'This will bring back the space ' + r.space + was + ' from the zip:');
  lines.push('Zip: ' + (o.zipShown || r.zip) + ' (' + formatSize(r.bytes) + '), made by aflt ' + (m.version || '?') + ' on ' + String(m.createdAt || '').slice(0, 16).replace('T', ' ') + ' UTC.');
  lines.push((done ? 'It is now at ' : 'It will be created at ') + (o.spaceShown || r.spacePath) + ', with ' + plural(r.files, 'file') + ', ' + plural(m.sessions || 0, 'session') + ' and ' + plural(m.loops || 0, 'loop') + '.');
  const chats = Array.isArray(r.engine && r.engine.chats) ? r.engine.chats : require('../../space-restore').engineChatsOf(r);
  for (const c of chats) {
    const why = Object.entries(c.reasons || {}).map(([k, n]) => n + ' ' + skipWhy(k)).join('; ');
    const with_ = c.transcripts ? ' (with ' + (c.transcripts === c.put ? 'their transcripts' : plural(c.transcripts, 'transcript')) + ')' : '';
    lines.push(c.label + ' chats: ' + c.put + (done ? ' put back' : ' will be put back') + with_ + ', ' + c.left + ' left alone' + (why ? ' (' + why + ')' : '') + '.');
  }
  if (chats.length) lines.push('Chats that are already on this computer are never replaced.');
  if (r.overwritten) lines.push('The space that was there before was moved to ' + o.backupShown + ' (not deleted). Remove that folder yourself when you are sure.');
  for (const w of r.warnings || []) {
    if (w.code === 'renamed' && done) continue;
    lines.push('Note: ' + explainRestoreWarning(w));
  }
  return lines;
}

/**
 * @param {{ env?: object, baseEnv?: object, retireLib?: object,
 *   retireOpts?: object, restoreLib?: object, restoreOpts?: object,
 *   out?: string, which?: Function }} [deps]
 *   `baseEnv` is the environment as it was before aflt changed it (the retire
 *   check refuses a redirecting variable that the user set). `retireOpts` and
 *   `restoreOpts` are merged into every archive, retire and restore call (test seams).
 */
function createSpaceAdmin(deps = {}) {
  const env = deps.env || process.env;
  const baseEnv = deps.baseEnv || env;
  const retireLib = deps.retireLib || require('../../space-retire');
  const extra = deps.retireOpts || {};
  const restoreLib = deps.restoreLib || require('../../space-restore');
  const restoreExtra = deps.restoreOpts || {};
  const out = deps.out || null;

  function retireCall(name, opts) {
    return retireLib.retireSpace(name, { env, originalEnv: baseEnv, ...extra, ...opts });
  }

  function blockersOf(r) {
    return explainBlockers(r, r && r.space ? r.space : undefined);
  }

  /** Are the zip and unzip programs installed? Runs first, before any space is picked. `{ ok, lines: string[] }`. */
  function tools(purpose) {
    const st = prechecks.archiveToolsStatus(env, { which: deps.which });
    if (purpose === 'restore') {
      const lines = st.lines.map((l) => l.replace('cannot be zipped without', 'cannot be restored without').replace('Nothing was zipped or deleted. Install them, then press S again.', 'Nothing was written. Install them, then press R again.'));
      return { ok: st.ok, lines };
    }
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

  /**
   * Delete the space for good (the zip is kept). `{ ok, message, title?, lines? }`.
   * `message` is one short sentence for the bottom bar. When the delete also
   * removed or kept something outside the space, `lines` says all of it, one
   * item per line, for a notice the user closes themselves (#114).
   */
  function retire(name, zipPath) {
    const r = retireCall(name, { apply: true, archive: zipPath });
    if (r && r.ok) {
      const n = Array.isArray(r.sessions) ? r.sessions.length : 0;
      const lo = r.leftovers || {};
      const keeps = lo.keeps || [];
      const cleaned = lo.cleaned || {};
      const stillThere = new Set(cleaned.cursorFoldersKept || []);
      // A Cursor folder planned for removal that gained files meanwhile is kept, and said so.
      const removes = (lo.removes || []).filter((l) => ![...stillThere].some((d) => l.includes(d)));
      const lateKeeps = [...stillThere].map((d) => `Cursor's folder ${d} (files appeared in it, so it was kept)`);
      const message = `Deleted space ${name} (${plural(n, 'session')}). Its zip is kept at ${zipPath}.`;
      const allKeeps = [...keeps, ...lateKeeps];
      if (!removes.length && !allKeeps.length) return { ok: true, message };
      const lines = [message, ''];
      if (removes.length) {
        lines.push('Also removed:');
        for (const l of removes) lines.push(`  • ${l}`);
      }
      if (allKeeps.length) {
        if (removes.length) lines.push('');
        lines.push('Kept:');
        for (const l of allKeeps) lines.push(`  • ${l}`);
      }
      return { ok: true, message, title: `Deleted ${name}`, lines };
    }
    const why = (r && r.blockers && r.blockers.length ? blockersOf(r)[0] : firstLine(r && r.error)) || 'unknown error';
    return { ok: false, message: `Could not delete ${name}: ${why.replace(/\.$/, '')}. Its zip is at ${zipPath}.` };
  }

  /** Where zips are looked for: the out folder when given, else ~/aflt-archives. */
  function archiveDir() {
    if (out) return path.resolve(out);
    const home = (env && typeof env.HOME === 'string' && env.HOME.trim()) || homeDir();
    return path.join(home, 'aflt-archives');
  }

  function homeForDisplay() {
    return (env && typeof env.HOME === 'string' && env.HOME.trim()) || homeDir();
  }

  /** The zips in the archive folder, newest first: { dir, shownDir, items: [{ path, file, size, label }], more }. */
  function archives() {
    const dir = archiveDir();
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.zip'));
    } catch (_) {
      names = [];
    }
    const rows = [];
    for (const file of names) {
      try {
        const st = fs.statSync(path.join(dir, file));
        if (st.isFile()) rows.push({ file, size: st.size, mtime: st.mtimeMs });
      } catch (_) {
        /* vanished */
      }
    }
    rows.sort((a, b) => b.mtime - a.mtime || (a.file < b.file ? 1 : -1));
    const items = rows.slice(0, MAX_ZIPS).map((r) => ({
      path: path.join(dir, r.file),
      file: r.file,
      size: formatSize(r.size),
      label: r.file + '  ·  ' + formatSize(r.size),
    }));
    return { dir, shownDir: tilde(dir, homeForDisplay()), items, more: Math.max(0, rows.length - items.length) };
  }

  function restoreCall(zipPath, opts) {
    return restoreLib.restoreSpace(zipPath, { env, originalEnv: baseEnv, ...restoreExtra, ...opts });
  }

  function shown(r) {
    const home = homeForDisplay();
    return { zipShown: tilde(r.zip, home), spaceShown: tilde(r.spacePath, home), backupShown: r.backupPath ? tilde(r.backupPath, home) : null };
  }

  /**
   * What restoring a zip would do, writing nothing:
   * { ok, exists, space, blockers: string[], lines: string[], backupDir }.
   * exists is true when the only thing in the way is a space with that name.
   */
  function restorePlan(zipPath, opts = {}) {
    const r = restoreCall(zipPath, { as: opts.as || undefined, overwrite: Boolean(opts.overwrite), dryRun: true });
    const raw = (r && r.blockers) || [];
    const exists = raw.length === 1 && raw[0].code === 'space_exists';
    const backupDir = r && r.backupDir ? tilde(r.backupDir, homeForDisplay()) : null;
    if (r && r.ok) {
      const base = restoreLines(r, { ...shown(r), backupShown: backupDir });
      if (opts.overwrite) {
        base.splice(1, 0, 'The space ' + r.space + ' that is there now is moved to ' + backupDir + ' first (not deleted), and replaced by the one in the zip.');
      }
      return { ok: true, exists: false, space: r.space, blockers: [], lines: base, backupDir };
    }
    const others = raw.filter((b) => b.code !== 'space_exists');
    return {
      ok: false,
      exists,
      space: (r && r.space) || null,
      blockers: exists ? [] : explainRestoreBlockers({ ...r, blockers: others.length ? others : raw }),
      lines: [],
      backupDir,
    };
  }

  /** Restore for real (the same checks as the dry run): { ok, message, title, lines }. */
  function restore(zipPath, opts = {}) {
    const r = restoreCall(zipPath, { as: opts.as || undefined, overwrite: Boolean(opts.overwrite) });
    if (r && r.ok) {
      const lines = restoreLines(r, shown(r));
      lines.push('Open it with P (show projects), or press S to zip a space again.');
      return { ok: true, space: r.space, title: 'Restored ' + r.space, message: 'Restored space ' + r.space + ' (' + plural((r.manifest && r.manifest.sessions) || 0, 'session') + ').', lines };
    }
    const lines = [...explainRestoreBlockers(r), '', 'Nothing was changed.'];
    return { ok: false, title: 'Could not restore', message: 'Could not restore the zip: ' + (lines[0] || '').replace(/\.$/, '') + '. Nothing was changed.', lines };
  }

  return { tools, precheck, zip, plan, retire, explainBlockers, archives, restorePlan, restore };
}

module.exports = {
  createSpaceAdmin,
  explainRestoreBlockers,
  explainRestoreWarning,
  restoreLines,
  explainBlockers,
  formatSize,
};
