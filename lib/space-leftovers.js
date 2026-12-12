'use strict';

/**
 * What deleting a space can leave outside the space folder, and which of it
 * `retireSpace` cleans up.
 *
 * Removed with the space (aflt's own state about it, never your files):
 * - the wizard's saved progress (`<fleet root>/wizard-state/progress-<recipe>-<hash>.json`
 *   and its `.log`) for a project folder whose `.agentfleet.json` names the space;
 * - the space's Doc Bot queue entries in the fleet root's `doc-bot-pending.json`
 *   (a run started from the unnamed fleet root queues there, outside the space).
 *
 * Kept, and reported so the screen and `aflt space retire` can say so:
 * - the project folder and its `.agentfleet.json` (it is your project file; aflt
 *   never edits or deletes it, and a later aflt run from that folder says the
 *   space it names is gone, see `projectSpaceMissingNotice`);
 * - Cursor's own `~/.cursor/projects/<slug>` folder for the project (Cursor owns
 *   it, it can hold Cursor sign-in files, and the project folder it belongs to
 *   stays). The chats and transcripts inside it that belong to the space's
 *   sessions are in the zip and are removed by the normal session purge.
 */

const fs = require('fs');
const path = require('path');

const PROJECT_FILE = '.agentfleet.json';
const WIZARD_STATE_DIR = 'wizard-state';
const PENDING_FILE = 'doc-bot-pending.json';

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/** The `space` a project folder's `.agentfleet.json` names, or null. */
function projectSpaceOf(dir) {
  if (!dir) return null;
  const cfg = readJson(path.join(dir, PROJECT_FILE));
  const s = cfg && typeof cfg === 'object' && cfg.space != null ? String(cfg.space).trim() : '';
  return s || null;
}

/** First folder from `cwd` upwards that has a `.agentfleet.json`; stops at a git root. */
function projectFolderFor(cwd) {
  if (!cwd) return null;
  let dir = path.resolve(String(cwd));
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(path.join(dir, PROJECT_FILE))) return dir;
    if (fs.existsSync(path.join(dir, '.git'))) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function listWizardProgress(fleetRoot) {
  const dir = path.join(fleetRoot, WIZARD_STATE_DIR);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!/^progress-.+\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    const data = readJson(file);
    if (!data || typeof data.projectDir !== 'string' || !data.projectDir) continue;
    out.push({ file, projectDir: path.resolve(data.projectDir) });
  }
  return out;
}

/**
 * What a retire of `spaceName` would clean up and what it leaves. Reads only.
 * @param {string} spaceName
 * @param {{ sessions?: object[], fleetRoot: string, transcriptDirs?: string[] }} input
 *   `transcriptDirs`: the Cursor `agent-transcripts/<chat>` folders of the space's sessions
 * @returns {{
 *   projects: { dir: string, configPath: string }[],
 *   wizardProgress: { projectDir: string, files: string[] }[],
 *   docBotPending: null | { file: string, count: number },
 *   cursorProjectFolders: string[],
 * }}
 */
function planLeftovers(spaceName, input = {}) {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const fleetRoot = input.fleetRoot;
  const dirs = new Map();
  const add = (dir) => {
    if (dir && projectSpaceOf(dir) === spaceName) dirs.set(dir, path.join(dir, PROJECT_FILE));
  };
  for (const s of sessions) add(projectFolderFor(s && s.cwd));

  const wizardProgress = [];
  if (fleetRoot) {
    const progress = listWizardProgress(fleetRoot);
    for (const p of progress) add(p.projectDir);
    for (const p of progress) {
      if (!dirs.has(p.projectDir)) continue;
      const files = [p.file];
      const log = p.file.replace(/\.json$/, '.log');
      if (fs.existsSync(log)) files.push(log);
      wizardProgress.push({ projectDir: p.projectDir, files });
    }
  }

  let docBotPending = null;
  const ids = new Set(sessions.map((s) => s && s.id).filter(Boolean).map(String));
  if (fleetRoot && ids.size) {
    const file = path.join(fleetRoot, PENDING_FILE);
    const data = readJson(file);
    const count =
      data && Array.isArray(data.pending)
        ? data.pending.filter((e) => e && ids.has(String(e.sessionId))).length
        : 0;
    if (count) docBotPending = { file, count };
  }

  const cursorProjectFolders = [
    ...new Set((input.transcriptDirs || []).map((d) => path.dirname(path.dirname(d)))),
  ].filter((d) => fs.existsSync(d));

  return {
    projects: [...dirs].map(([dir, configPath]) => ({ dir, configPath })),
    wizardProgress,
    docBotPending,
    cursorProjectFolders,
  };
}

/**
 * Do the cleanup a plan describes. Only aflt's own files: the wizard progress
 * files in the plan and this space's entries in the Doc Bot queue. Never throws.
 * @returns {{ wizardProgressRemoved: string[], docBotPendingPruned: number, errors: string[] }}
 */
function applyLeftovers(plan, sessions) {
  const out = { wizardProgressRemoved: [], docBotPendingPruned: 0, errors: [] };
  for (const item of (plan && plan.wizardProgress) || []) {
    for (const file of item.files) {
      try {
        fs.rmSync(file, { force: true });
        out.wizardProgressRemoved.push(file);
      } catch (err) {
        out.errors.push(`${file}: ${(err && err.message) || err}`);
      }
    }
  }
  const pending = plan && plan.docBotPending;
  if (pending) {
    try {
      const ids = new Set((sessions || []).map((s) => s && s.id).filter(Boolean).map(String));
      const data = readJson(pending.file);
      if (data && Array.isArray(data.pending)) {
        const keep = data.pending.filter((e) => !(e && ids.has(String(e.sessionId))));
        out.docBotPendingPruned = data.pending.length - keep.length;
        if (out.docBotPendingPruned) {
          const tmp = `${pending.file}.${process.pid}.${Date.now()}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify({ ...data, pending: keep }, null, 2) + '\n', {
            encoding: 'utf8',
            mode: 0o600,
          });
          fs.renameSync(tmp, pending.file);
        }
      }
    } catch (err) {
      out.errors.push(`${pending.file}: ${(err && err.message) || err}`);
    }
  }
  return out;
}

/**
 * Plain sentences for a plan: what retire removes besides the space itself, and
 * what it leaves in place.
 * @returns {{ removes: string[], keeps: string[] }}
 */
function describeLeftovers(plan, spaceName) {
  const removes = [];
  const keeps = [];
  const p = plan || {};
  for (const w of p.wizardProgress || []) {
    removes.push(`the wizard's saved progress for ${w.projectDir}`);
  }
  if (p.docBotPending) {
    const n = p.docBotPending.count;
    removes.push(`${n} waiting Doc Bot ${n === 1 ? 'entry' : 'entries'} for this space's sessions (in ${p.docBotPending.file})`);
  }
  for (const pr of p.projects || []) {
    keeps.push(
      `your project folder ${pr.dir} and its ${PROJECT_FILE} (it still names ${spaceName}; aflt says the space is gone when you use it there)`
    );
  }
  for (const d of p.cursorProjectFolders || []) {
    keeps.push(`Cursor's own folder ${d} (Cursor manages it; this space's chats in it are in the zip and are removed)`);
  }
  return { removes, keeps };
}

/**
 * One plain sentence for a project folder whose `.agentfleet.json` names a space
 * that no longer exists (zipped and deleted, or never created); null when the
 * space exists or the folder names none.
 */
function projectSpaceMissingNotice(dir, spaceExists) {
  const space = projectSpaceOf(dir);
  if (!space || spaceExists(space)) return null;
  return (
    `note: ${path.join(dir, PROJECT_FILE)} names the space "${space}", which does not exist here (it may have been zipped and deleted). ` +
    `Commands that save state will start it empty. To stop using it, remove the "space" line from ${PROJECT_FILE}, or pass --space.`
  );
}

module.exports = {
  PROJECT_FILE,
  projectSpaceOf,
  projectFolderFor,
  planLeftovers,
  applyLeftovers,
  describeLeftovers,
  projectSpaceMissingNotice,
};
