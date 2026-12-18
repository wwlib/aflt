'use strict';

/**
 * What deleting a space can leave outside the space folder, and which of it
 * `retireSpace` cleans up.
 *
 * Removed with the space (aflt's own state about it, never your files):
 * - the wizard's saved progress (`<fleet root>/wizard-state/progress-<recipe>-<hash>.json`
 *   and its `.log`) when its recorded `space` matches, when its project folder's
 *   `.agentfleet.json` names the space, or (legacy, folder gone) when its `.log`
 *   unambiguously shows `--space` for this space;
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
 *
 * Cursor folders for a folder inside the space itself (for example
 * `~/.cursor/projects/<…>-spaces-<space>-results`, made when an agent runs in
 * the space's `results/` folder) are found by the `workspacePath` in their
 * `.workspace-trusted` file. The folder they belong to is deleted with the
 * space, so one that holds nothing but that trust note (and empty folders, or
 * this space's own transcripts, which the purge removes) is removed too. One
 * with anything else in it is kept and listed. Such a folder is not literally
 * empty (it holds the trust marker), so the messages say what it held
 * instead of calling it "empty" (#122).
 */

const fs = require('fs');
const path = require('path');

const PROJECT_FILE = '.agentfleet.json';
const WIZARD_STATE_DIR = 'wizard-state';
const PENDING_FILE = 'doc-bot-pending.json';
const TRUST_FILE = '.workspace-trusted';

function insideOrEqual(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * True when `dir` holds only Cursor's trust note, empty folders and paths in
 * `ignore` (folders that the session purge removes). Symlinks and any other
 * file make it "not empty".
 */
function onlyTrustNote(dir, ignore = new Set()) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return false;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    if (ignore.has(path.resolve(full))) continue;
    let st;
    try {
      st = fs.lstatSync(full);
    } catch (_) {
      continue;
    }
    if (st.isDirectory()) {
      if (!onlyTrustNote(full, ignore)) return false;
    } else if (!(st.isFile() && name === TRUST_FILE)) {
      return false;
    }
  }
  return true;
}

/**
 * Cursor project folders whose trust note points inside `spacePath`:
 * `[{ dir, workspacePath, empty }]`. `empty` uses `onlyTrustNote` with `ignore`.
 */
function spaceCursorFolders(cursorHome, spacePath, ignore = new Set()) {
  if (!cursorHome || !spacePath) return [];
  const root = path.join(cursorHome, 'projects');
  let names;
  try {
    names = fs.readdirSync(root);
  } catch (_) {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const dir = path.join(root, name);
    let st;
    try {
      st = fs.lstatSync(dir);
    } catch (_) {
      continue;
    }
    if (!st.isDirectory()) continue;
    const trust = readJson(path.join(dir, TRUST_FILE));
    const wp = trust && typeof trust.workspacePath === 'string' ? trust.workspacePath : '';
    if (!wp || !path.isAbsolute(wp) || !insideOrEqual(spacePath, wp)) continue;
    out.push({ dir, workspacePath: wp, empty: onlyTrustNote(dir, ignore) });
  }
  return out;
}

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
    const space =
      data.space != null && String(data.space).trim() ? String(data.space).trim() : null;
    out.push({ file, projectDir: path.resolve(data.projectDir), space });
  }
  return out;
}

/** Every `--space` in a wizard log must agree; otherwise null (ambiguous). */
function spaceFromWizardLog(logPath) {
  if (!logPath || !fs.existsSync(logPath)) return null;
  let text;
  try {
    text = fs.readFileSync(logPath, 'utf8');
  } catch (_) {
    return null;
  }
  const spaces = new Set();
  const re = /\s--space(?:=|\s+)([^\s"'\\]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    spaces.add(m[1].replace(/^['"]|['"]$/g, ''));
  }
  if (spaces.size !== 1) return null;
  return [...spaces][0];
}

/**
 * Whether this wizard progress file should be removed when retiring `spaceName`.
 * Never matches another space's progress.
 */
function wizardProgressForSpace(entry, spaceName) {
  const dir = entry.projectDir;
  if (dir && fs.existsSync(dir)) {
    const fromProject = projectSpaceOf(dir);
    if (fromProject) return fromProject === spaceName;
  }
  if (entry.space) return entry.space === spaceName;
  if (dir && !fs.existsSync(dir)) {
    const log = entry.file.replace(/\.json$/, '.log');
    const fromLog = spaceFromWizardLog(log);
    if (fromLog) return fromLog === spaceName;
  }
  return false;
}

/**
 * What a retire of `spaceName` would clean up and what it leaves. Reads only.
 * @param {string} spaceName
 * @param {{ sessions?: object[], fleetRoot: string, transcriptDirs?: string[], spacePath?: string, cursorHome?: string }} input
 *   `transcriptDirs`: the Cursor `agent-transcripts/<chat>` folders of the space's sessions;
 *   `spacePath` and `cursorHome` find Cursor folders made for folders inside the space
 * @returns {{
 *   projects: { dir: string, configPath: string }[],
 *   wizardProgress: { projectDir: string, files: string[] }[],
 *   docBotPending: null | { file: string, count: number },
 *   cursorProjectFolders: string[],
 *   spaceCursorFolders: { dir: string, workspacePath: string, empty: boolean }[],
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
    for (const p of progress) {
      if (p.projectDir && fs.existsSync(p.projectDir)) add(p.projectDir);
    }
    for (const p of progress) {
      if (!wizardProgressForSpace(p, spaceName)) continue;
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

  const purged = new Set((input.transcriptDirs || []).map((d) => path.resolve(d)));
  const spaceFolders = spaceCursorFolders(input.cursorHome, input.spacePath, purged).filter(
    (f) => !cursorProjectFolders.includes(f.dir)
  );

  return {
    projects: [...dirs].map(([dir, configPath]) => ({ dir, configPath })),
    wizardProgress,
    docBotPending,
    cursorProjectFolders,
    spaceCursorFolders: spaceFolders,
  };
}

/**
 * Do the cleanup a plan describes. Only aflt's own files: the wizard progress
 * files in the plan and this space's entries in the Doc Bot queue. Never throws.
 * Also removes the plan's empty Cursor folders for folders inside the space,
 * checking again that each still holds only the trust note.
 * @returns {{ wizardProgressRemoved: string[], docBotPendingPruned: number, cursorFoldersRemoved: string[], cursorFoldersKept: string[], errors: string[] }}
 */
function applyLeftovers(plan, sessions) {
  const out = { wizardProgressRemoved: [], docBotPendingPruned: 0, cursorFoldersRemoved: [], cursorFoldersKept: [], errors: [] };
  for (const f of (plan && plan.spaceCursorFolders) || []) {
    if (!f.empty) continue;
    if (!fs.existsSync(f.dir)) continue;
    if (!onlyTrustNote(f.dir)) {
      out.cursorFoldersKept.push(f.dir);
      continue;
    }
    try {
      fs.rmSync(f.dir, { recursive: true, force: true });
      out.cursorFoldersRemoved.push(f.dir);
    } catch (err) {
      out.errors.push(`${f.dir}: ${(err && err.message) || err}`);
    }
  }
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
  for (const f of p.spaceCursorFolders || []) {
    if (f.empty)
      removes.push(
        `Cursor's folder ${f.dir} (it held only Cursor's .workspace-trusted trust marker, apart from this space's own transcripts, which are removed too; it was only for ${f.workspacePath}, inside this space)`
      );
  }
  for (const pr of p.projects || []) {
    keeps.push(
      `your project folder ${pr.dir} and its ${PROJECT_FILE} (it still names ${spaceName}; aflt says the space is gone when you use it there)`
    );
  }
  for (const d of p.cursorProjectFolders || []) {
    keeps.push(`Cursor's own folder ${d} (Cursor manages it; this space's chats in it are in the zip and are removed)`);
  }
  for (const f of p.spaceCursorFolders || []) {
    if (!f.empty) keeps.push(`Cursor's folder ${f.dir} for ${f.workspacePath} (it has other files in it, so it is kept; delete it yourself if you do not need it)`);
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
  spaceCursorFolders,
  spaceFromWizardLog,
  wizardProgressForSpace,
};
