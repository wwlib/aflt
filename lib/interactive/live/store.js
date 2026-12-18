'use strict';

/**
 * Live view controller: holds the screen state, turns key tokens into actions
 * (through keymap.js, the same table the footer shows), runs those actions
 * through injected services, and builds the render model. The Ink layer
 * (app.js) only renders `view()` and forwards keys.
 */

const { detectAlerts, acknowledgeAlert } = require('../alerts');
const { buildRows, selectableRows, needsYouCount } = require('./rows');
const keymap = require('./keymap');
const { detailFor, defaultFormatTime, engineName, modelName } = require('./detail');
const { LIMIT_FIELDS } = require('./loop-actions');
const { withSpace } = require('./services');

const MAX_FLASH_LINES = 3;
const NAME_MIN = 14;
const NAME_MAX = 28;
/** The list pane never takes more than this share of the width (the detail pane keeps the rest). */
const LIST_MAX_SHARE = 0.55;
/** Loop states in which archive and delete refuse (stop the loop with x first). */
const LIVE_PROJECT = new Set(['running', 'starting', 'waiting', 'waiting-on']);
const LIMIT_LABELS = { maxHours: 'Hours', maxRuns: 'Agent runs', maxTokens: 'Tokens', maxPhases: 'Steps' };

function busyText(name, verb) {
  return `${name} is running. Press x to stop it first, then ${verb} it.`;
}

function headerTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function wrapText(text, width) {
  const out = [];
  const w = Math.max(10, width);
  for (const raw of String(text).split('\n')) {
    let rest = raw;
    if (!rest.length) {
      out.push('');
      continue;
    }
    while (rest.length > w) {
      let cut = rest.lastIndexOf(' ', w);
      if (cut < w / 2) cut = w;
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut).replace(/^ /, '');
    }
    out.push(rest);
  }
  return out;
}

/** Flash text wrapped to `width` (at most three lines; "…" ends it only when it still does not fit). */
/**
 * The zip & delete question (#123): a short lead sentence, then what the delete
 * will remove and what it will keep, one item per line, like the notice shown
 * after the delete. Lines are separated by newlines.
 */
function retireQuestion(name, z, plan) {
  const removes = (plan && plan.removes) || [];
  const keeps = (plan && plan.keeps) || [];
  const lines = [
    `Zipped ${name} to ${z.zip} (${z.size}). Delete the space ${name} now?`,
    '',
    'Will remove:',
    '  • its sessions, run logs, loops, memory folder and its Cursor/Copilot chats',
    ...removes.map((l) => `  • ${l}`),
    '',
    'Will keep:',
    ...(keeps.length ? keeps.map((l) => `  • ${l}`) : ['  • your project folders']),
    '  • the zip, which is the only copy of the space afterwards',
    '',
    `Type ${name} to delete, or esc to cancel.`,
  ];
  return lines.join('\n');
}

/** Overlays that take the whole screen besides help and logs: notices, the restore preview, and the zip & delete question (#123). */
function isFullOverlay(o) {
  return Boolean(o && (o.type === 'notice' || o.type === 'restore-preview' || (o.type === 'input' && o.purpose === 'retire-space')));
}

function flashLinesFor(text, width) {
  const t = String(text || '');
  if (!t) return [''];
  const lines = wrapText(t, width);
  if (lines.length <= MAX_FLASH_LINES) return lines;
  const kept = lines.slice(0, MAX_FLASH_LINES);
  const last = kept[MAX_FLASH_LINES - 1];
  kept[MAX_FLASH_LINES - 1] = `${last.slice(0, Math.max(1, width - 1)).replace(/\s+$/, '')}…`;
  return kept;
}

/** The detail lines that fit; a "…" replaces the last visible line when more follow. */
function fitDetail(lines, room) {
  const n = Math.max(1, room);
  if (lines.length <= n) return lines;
  return [...lines.slice(0, n - 1), { text: '…', style: 'muted' }];
}

  /** Width of the name column: the longest name shown, between NAME_MIN and NAME_MAX. */
  function nameWidthFor(list) {
    let longest = 0;
    for (const r of list) {
      const name =
        r.type === 'space'
          ? r.name
          : r.type === 'loop'
            ? r.name
            : r.type === 'phase'
              ? r.phase.id
              : r.type === 'session'
                ? r.session.title || r.session.id
                : '';
      longest = Math.max(longest, String(name).length);
    }
    return Math.max(NAME_MIN, Math.min(NAME_MAX, longest));
  }

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function pad(s, n) {
  const t = String(s || '');
  return t.length > n ? `${t.slice(0, Math.max(1, n - 1))}…`.slice(0, n) : t.padEnd(n);
}

/** The loop a ref points at in the snapshot (same space and name). */
function findLoop(snapshot, ref) {
  const loops = (snapshot && snapshot.loops && snapshot.loops.loops) || [];
  const r = typeof ref === 'string' ? { name: ref } : ref || {};
  return loops.find((l) => l && l.name === r.name && (r.space == null || (l.space || null) === r.space)) || null;
}

/**
 * @param {{
 *   select?: string|null (loop name or project/loop), filter?: string|null
 *   (show only this project), noProjects?: boolean,
 *   services?: object, loopActions?: object, sessionActions?: object,
 *   projectAdmin?: object (check / archive / unarchive / remove, see project-admin.js),
 *   spaceAdmin?: object (tools / precheck / zip / plan / retire / archives / restorePlan / restore, see space-admin.js),
 *   onRequest?: (req: object) => void, formatTime?: Function, headerTime?: Function,
 *   now?: () => number
 * }} opts
 */
function createLiveStore(opts = {}) {
  const services = opts.services || {};
  const loopActions = opts.loopActions || {};
  const sessionActions = opts.sessionActions || {};
  const projectAdmin = opts.projectAdmin || {};
  const spaceAdmin = opts.spaceAdmin || {};
  const onRequest = opts.onRequest || (() => {});
  const fmtTime = opts.formatTime || defaultFormatTime;
  const fmtHeaderTime = opts.headerTime || headerTime;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const listeners = new Set();

  const state = {
    snapshot: null,
    collectError: null,
    selectedKey: null,
    selectedIndex: 0,
    pendingSelect: opts.select || null,
    selectFirst: opts.selectFirst || null,
    expanded: {},
    acknowledged: new Set(),
    alerts: [],
    prefs: { bell: true, highlight: true },
    overlay: null,
    flash: opts.flash ? String(opts.flash) : '',
    flashError: false,
    busy: false,
    dashboardUrl: null,
    projects: [],
    filter: opts.filter || null,
    noProjects: Boolean(opts.noProjects),
    showArchived: false,
    extras: new Map(),
    lastNeedsYou: null,
  };

  function emit() {
    for (const fn of listeners) {
      try {
        fn();
      } catch (_) {
        /* ignore */
      }
    }
  }

  function rows() {
    return buildRows(state.snapshot, {
      expanded: state.expanded,
      alerts: state.alerts,
      space: state.filter,
      showArchived: state.showArchived,
      selectedKey: state.selectedKey,
    });
  }

  function currentSelection(list) {
    const sel = selectableRows(list);
    if (!sel.length) return { sel, index: -1, row: null };
    let index = state.selectedKey ? sel.findIndex((r) => r.key === state.selectedKey) : -1;
    if (index < 0) index = Math.max(0, Math.min(sel.length - 1, state.selectedIndex));
    return { sel, index, row: sel[index] };
  }

  function select(sel, index) {
    if (!sel.length) return;
    const i = Math.max(0, Math.min(sel.length - 1, index));
    state.selectedIndex = i;
    state.selectedKey = sel[i].key;
    const row = sel[i];
    if (row.alert) {
      state.acknowledged = acknowledgeAlert(state.acknowledged, row.alert.id);
      state.alerts = state.alerts.filter((a) => a.id !== row.alert.id);
    }
  }

  function ctxFor(list, row) {
    return {
      rowCount: selectableRows(list).length,
      needsYou: needsYouCount(list),
      projectCount: state.projects.length,
      dashboardUrl: state.dashboardUrl,
      collectError: state.collectError,
      showArchived: state.showArchived,
      archivedCount: ((state.snapshot && state.snapshot.sessions) || []).filter((s) => s && s.archived).length,
      overlay: state.overlay,
      formatTime: fmtTime,
      nowMs: now(),
      snapshot: state.snapshot,
      row: row || null,
    };
  }

  function setFlash(message, isError = false) {
    state.flash = message ? String(message) : '';
    state.flashError = Boolean(isError);
  }

  function applyPendingSelect() {
    const list = rows();
    const sel = selectableRows(list);
    if (state.selectedKey && !sel.some((r) => r.key === state.selectedKey)) {
      state.selectedKey = null;
    }
    if (state.pendingSelect) {
      const want = state.pendingSelect;
      let i = sel.findIndex((r) => r.type === 'loop' && r.id === want);
      if (i < 0 && want.includes('/')) {
        const slash = want.indexOf('/');
        const sp = want.slice(0, slash);
        const nm = want.slice(slash + 1);
        i = sel.findIndex((r) => r.type === 'loop' && r.space === sp && r.name === nm);
      }
      if (i < 0) i = sel.findIndex((r) => r.type === 'loop' && r.name === want);
      if (i >= 0) {
        select(sel, i);
        state.pendingSelect = null;
      }
      return;
    }
    if (state.selectFirst && sel.length) {
      const want = state.selectFirst;
      const i = sel.findIndex((r) => (want === 'loops' ? r.type === 'loop' : r.needsYou && r.type !== 'space'));
      if (i >= 0) select(sel, i);
      state.selectFirst = null;
      return;
    }
    if (!state.pendingSelect && !state.selectedKey && sel.length) {
      let list = rows();
      let pick = selectableRows(list);
      let i = pick.findIndex((r) => r.type === 'loop');
      if (i < 0) i = pick.findIndex((r) => r.type === 'session');
      if (i < 0 && state.snapshot) {
        const loops = ((state.snapshot.loops && state.snapshot.loops.loops) || []).filter((l) => l && l.name);
        if (loops.length) {
          const { spaceExpandKey } = require('./rows');
          state.expanded = { ...state.expanded, [spaceExpandKey(loops[0].space || '')]: true };
          list = rows();
          pick = selectableRows(list);
          i = pick.findIndex((r) => r.type === 'loop');
          if (i < 0) i = pick.findIndex((r) => r.type === 'session');
        }
      }
      if (i < 0) i = pick.findIndex((r) => r.type === 'space');
      select(pick, i >= 0 ? i : 0);
    }
  }

  function refreshOverlayLog() {
    const o = state.overlay;
    if (!o || o.type !== 'log' || !o.follow) return;
    loadLog(o);
  }

  function loadLog(o) {
    if (o.target === 'error') {
      o.lines = String(state.collectError || 'No problem reading status right now.').split('\n');
      o.path = null;
      return;
    }
    try {
      const res = (services.readLog && services.readLog(o)) || { lines: [], path: null };
      o.lines = res.lines || [];
      o.path = res.path || null;
      o.error = res.error || null;
    } catch (err) {
      o.lines = [];
      o.error = err.message;
    }
  }

  function extrasFor(row) {
    if (!row || (row.type !== 'session' && row.type !== 'phase')) return {};
    const id = row.type === 'session' ? row.session.id : row.phase.sessionId;
    if (!id || !services.sessionExtras) return {};
    const where = row.type === 'session' ? row.ref || {} : row.loopRef || {};
    const ref = { id, space: where.space || null, home: where.home || null };
    const k = `${ref.space || ''}/${id}:${(state.snapshot && state.snapshot.generatedAt) || ''}`;
    if (!state.extras.has(k)) {
      let v = {};
      try {
        v = services.sessionExtras(ref) || {};
      } catch (_) {
        v = {};
      }
      if (state.extras.size > 50) state.extras.clear();
      state.extras.set(k, v);
    }
    return state.extras.get(k);
  }

  async function perform(fn, okFallback) {
    state.busy = true;
    emit();
    try {
      const r = await fn();
      setFlash((r && r.message) || okFallback || '', r && r.ok === false);
      return r;
    } catch (err) {
      setFlash(String((err && err.message) || err).split('\n')[0], true);
      return { ok: false };
    } finally {
      state.busy = false;
      if (services.requestRefresh) services.requestRefresh();
      emit();
    }
  }

  /** Dashboard URL for one project, or null when no dashboard is serving. */
  function dashboardFor(space) {
    return state.dashboardUrl ? withSpace(state.dashboardUrl, space || null) : null;
  }

  async function runLoopOp(a) {
    const ref = a.ref || a.name;
    switch (a.op) {
      case 'approve':
        return perform(() => loopActions.approve(ref));
      case 'pause':
        return perform(() => loopActions.pause(ref));
      case 'resume':
        return perform(() => loopActions.resume(ref, { force: Boolean(a.force) }));
      case 'stop':
        return perform(() => loopActions.stop(ref));
      case 'retry':
        return perform(() => loopActions.retry(ref, a.phaseId));
      case 'continue':
        return perform(() => loopActions.continueLoop(ref));
      default:
        return null;
    }
  }

  function openLimits(ref, resume, onlyField) {
    const name = typeof ref === 'string' ? ref : ref.name;
    const loop = findLoop(state.snapshot, ref);
    const budget = (loop && loop.budget) || {};
    const fields = onlyField && LIMIT_FIELDS[onlyField] ? [onlyField] : ['maxHours', 'maxRuns', 'maxTokens', 'maxPhases'];
    const items = fields.map((field) => ({
      field,
      label: LIMIT_LABELS[field],
      value: budget[field] != null ? String(budget[field]) : 'none',
    }));
    if (items.length === 1) {
      openLimitInput(ref, items[0], resume);
      return;
    }
    state.overlay = { type: 'limits', name, ref, items, index: 0, resume: Boolean(resume) };
  }

  function openLimitInput(ref, item, resume) {
    const name = typeof ref === 'string' ? ref : ref.name;
    state.overlay = {
      type: 'input',
      purpose: 'limit',
      name,
      ref,
      field: item.field,
      resume: Boolean(resume),
      prompt: `New ${item.label.toLowerCase()} limit for ${name}`,
      hint: 'a number, or none',
      text: item.value === 'none' ? '' : item.value,
      message: '',
    };
  }

  async function runFix(a) {
    const fix = a.fix;
    const ref = a.ref || a.name;
    switch (fix.op) {
      case 'resume':
        return perform(() => loopActions.start(ref));
      case 'resume-force':
        return perform(() => loopActions.resume(ref, { force: true }));
      case 'retry-phase':
        return perform(() => loopActions.retry(ref, fix.phaseId));
      case 'budget-raise':
        openLimits(ref, true, fix.field);
        return null;
      case 'budget-unlimited':
        return perform(() => loopActions.setLimit(ref, fix.field, null, { resume: true }));
      case 'making-of':
        return perform(() => services.openMakingOf(ref, state.dashboardUrl));
      case 'approve':
        return perform(() => loopActions.approve(ref));
      default:
        return null;
    }
  }

  function openModel(ref) {
    const name = typeof ref === 'string' ? ref : ref.name;
    const loop = findLoop(state.snapshot, ref) || {};
    const engine = loop.engine || 'cursor';
    const phases = loop.phases || [];
    const cur = phases.find((p) => p.id === loop.phaseId);
    const next = cur && cur.status === 'running' ? phases[phases.indexOf(cur) + 1] : cur;
    const o = {
      type: 'model',
      name,
      ref,
      engine,
      current: loop.model || null,
      nextStep: next ? next.id : null,
      filter: '',
      index: 0,
      models: null,
      source: null,
      message: '',
    };
    state.overlay = o;
    if (!services.listModels) {
      o.models = [];
      return;
    }
    Promise.resolve()
      .then(() => services.listModels(engine))
      .then((list) => {
        o.models = (list && list.models) || [];
        o.source = (list && list.source) || null;
        o.stale = Boolean(list && list.stale);
        if (list && list.message) o.message = list.message;
      })
      .catch((err) => {
        o.models = [];
        o.message = `Couldn't list models: ${err.message}`;
      })
      .finally(emit);
  }

  function filteredModels(o) {
    const { filterModelsLoose } = require('../../engine-models');
    const words = String(o.filter || '').split(/\s+/).filter(Boolean);
    return words.reduce((list, w) => filterModelsLoose(list, w), o.models || []);
  }

  async function pickModel(o) {
    const list = filteredModels(o);
    const chosen = list[o.index] ? list[o.index].id : o.filter.trim();
    if (!chosen) {
      o.message = 'Type a model name or id.';
      return;
    }
    o.message = `Checking ${chosen} with ${engineName(o.engine)}…`;
    emit();
    let r;
    try {
      r = await loopActions.setModel(o.ref || o.name, chosen, { engine: o.engine });
    } catch (err) {
      r = { ok: false, message: err.message };
    }
    if (state.overlay !== o) return;
    if (r && r.ok) {
      state.overlay = null;
      setFlash(r.message);
      if (services.requestRefresh) services.requestRefresh();
    } else {
      o.message = (r && r.message) || 'That model was not accepted.';
    }
  }

  /** True while the row's loop (or session) is running or waiting: archive and delete refuse then. */
  function rowIsLive(row) {
    if (!row) return false;
    if (row.type === 'loop' || row.type === 'phase') {
      const st = row.type === 'loop' ? row.status : row.loopStatus;
      return LIVE_PROJECT.has(st && st.kind);
    }
    if (row.type === 'session') return Boolean(row.session.headlessRunning) || row.stateKey === 'working' || row.stateKey === 'waiting';
    return false;
  }

  /** A, D, u: refuse while running (no question), else ask (typed name for delete). */
  function startProjectOp(a, row) {
    const verb = a.op === 'delete' ? 'delete' : a.op;
    if (a.op !== 'unarchive') {
      if (rowIsLive(row)) {
        setFlash(busyText(a.name, verb), true);
        return;
      }
      let c = { ok: true, name: a.name, cwd: null };
      try {
        if (projectAdmin.check) c = projectAdmin.check(a.ref, a.kind, verb) || c;
      } catch (err) {
        setFlash(String((err && err.message) || err).split('\n')[0], true);
        return;
      }
      if (!c.ok) {
        setFlash(c.message || busyText(a.name, verb), true);
        return;
      }
      if (a.op === 'delete') {
        const where = c.cwd ? ` (${c.cwd})` : '';
        state.overlay = {
          type: 'input',
          purpose: 'delete',
          name: a.name,
          kind: a.kind,
          ref: a.ref,
          prompt: `Delete ${a.name} for good? This deletes aflt's record of it, its run logs, its results and plans, and its Cursor/Copilot agent chats. Your project folder${where} is kept. This can't be undone. Type ${a.name} to delete, or esc to cancel.`,
          hint: `type ${a.name}`,
          text: '',
          message: '',
        };
        return;
      }
    }
    const text =
      a.op === 'archive'
        ? `Archive ${a.name}? It will be hidden from this list. Nothing is deleted. Press v to see archived projects and bring it back.`
        : `Bring ${a.name} back to the list?`;
    state.overlay = { type: 'confirm', text, action: { type: 'project-do', op: a.op, kind: a.kind, name: a.name, ref: a.ref }, row };
  }

  function runProjectOp(a) {
    const fn = a.op === 'archive' ? projectAdmin.archive : a.op === 'unarchive' ? projectAdmin.unarchive : null;
    if (!fn) return null;
    return perform(() => fn(a.ref, a.kind));
  }

  /** Let the screen paint the current flash before synchronous work starts. */
  async function paint(text) {
    setFlash(text);
    emit();
    await new Promise((resolve) => setImmediate(resolve));
  }

  function openNotice(title, lines) {
    state.overlay = { type: 'notice', title, lines };
  }

  /** Spaces to pick from: every space of the snapshot, with its loop and session counts. */
  function spaceItems() {
    const spaces = state.snapshot && Array.isArray(state.snapshot.spaces) ? state.snapshot.spaces : null;
    const named = spaces ? spaces.filter((sp) => sp && sp.name) : state.projects.map((name) => ({ name, loops: 0, sessions: 0 }));
    return named.map((sp) => ({ name: sp.name, loops: sp.loops || 0, sessions: sp.sessions || 0 }));
  }

  function openSpaces() {
    const items = spaceItems();
    if (!items.length) {
      setFlash('There are no spaces yet.');
      return;
    }
    const tools = typeof spaceAdmin.tools === 'function' ? spaceAdmin.tools() : { ok: true };
    if (!tools.ok) {
      openNotice("Can't zip and delete a space yet", tools.lines);
      return;
    }
    state.overlay = { type: 'spaces', items, index: 0 };
  }

  /** R: look for the zip and unzip programs, then list the zips to restore from (newest first). */
  function openRestore() {
    const tools = typeof spaceAdmin.tools === 'function' ? spaceAdmin.tools('restore') : { ok: true };
    if (!tools.ok) {
      openNotice("Can't restore a space yet", tools.lines);
      return;
    }
    if (typeof spaceAdmin.archives !== 'function') return;
    const found = spaceAdmin.archives();
    const items = [...found.items.map((z) => ({ type: 'zip', path: z.path, label: z.label })), { type: 'path', label: 'Type the path to a zip…' }];
    state.overlay = { type: 'restore-zips', items, index: 0, dir: found.shownDir, found: found.items.length, more: found.more || 0 };
  }

  function openRestorePath(message) {
    state.overlay = {
      type: 'input',
      purpose: 'restore-path',
      prompt: 'Type the path to the zip you want to restore, or esc to cancel. Nothing is written yet.',
      hint: 'path to a .zip file',
      text: '',
      message: message || '',
    };
  }

  function openRestoreName(c, message) {
    state.overlay = {
      type: 'input',
      purpose: 'restore-name',
      zip: c.zip,
      space: c.space,
      prompt: `A space called ${c.space} already exists. Type a new name to restore the zip under, or esc to cancel. Nothing is written yet.`,
      hint: 'new space name',
      text: '',
      message: message || '',
    };
  }

  /** Dry run for a zip (writes nothing), then the question it leads to: a summary to confirm, a name clash to settle, or what is in the way. */
  async function previewRestore(c) {
    state.overlay = null;
    if (state.busy) return;
    await perform(async () => {
      await paint('Checking the zip…');
      const p = spaceAdmin.restorePlan(c.zip, { as: c.as, overwrite: c.overwrite });
      if (p.ok) {
        state.overlay = { type: 'restore-preview', zip: c.zip, as: c.as || null, overwrite: Boolean(c.overwrite), space: p.space, lines: p.lines };
        return { ok: true, message: '' };
      }
      if (p.exists && c.as) {
        openRestoreName({ zip: c.zip, space: c.as }, `A space called ${c.as} exists too. Try another name.`);
        return { ok: true, message: '' };
      }
      if (p.exists) {
        const name = p.space;
        state.overlay = {
          type: 'restore-exists',
          zip: c.zip,
          space: name,
          backupDir: p.backupDir,
          index: 0,
          items: [
            { type: 'rename', label: 'Restore it under a new name (the existing ' + name + ' stays as it is)' },
            { type: 'replace', label: 'Replace the existing ' + name + ' with the zip (the current ' + name + ' folder is moved to ' + (p.backupDir || 'a backup folder') + ', not deleted)' },
            { type: 'cancel', label: 'Cancel' },
          ],
        };
        return { ok: true, message: '' };
      }
      openNotice("Can't restore that zip yet", [...p.blockers, '', 'Nothing was written.']);
      return { ok: true, message: '' };
    });
  }

  /**
   * Zip a space, then ask for its name before deleting it. Nothing is stopped
   * here: anything running blocks the delete and the user ends it themselves.
   */
  async function startSpaceRetire(name) {
    state.overlay = null;
    if (state.busy) return;
    const tools = typeof spaceAdmin.tools === 'function' ? spaceAdmin.tools() : { ok: true };
    if (!tools.ok) {
      openNotice("Can't zip and delete a space yet", tools.lines);
      return;
    }
    await perform(async () => {
      await paint(`Checking ${name}…`);
      const pre = spaceAdmin.precheck(name);
      if (!pre.ok) {
        openNotice(`Can't delete ${name} yet`, [...pre.blockers, '', 'Nothing was zipped or deleted. Fix this, then press S again.']);
        return { ok: true, message: '' };
      }
      await paint(`Zipping ${name}…`);
      const z = spaceAdmin.zip(name);
      if (!z.ok) return { ok: false, message: z.message };
      const plan = spaceAdmin.plan(name, z.zip);
      if (!plan.ok) {
        openNotice(`Can't delete ${name} yet`, [...plan.blockers, '', `The zip is kept at ${z.zip}. Nothing was deleted.`]);
        return { ok: true, message: '' };
      }
      state.overlay = {
        type: 'input',
        purpose: 'retire-space',
        name,
        zip: z.zip,
        prompt: retireQuestion(name, z, plan),
        hint: `type ${name}`,
        text: '',
        message: '',
      };
      return { ok: true, message: '' };
    });
  }

  async function submitInput(o) {
    if (o.purpose === 'restore-path') {
      const raw = o.text.trim();
      if (!raw) {
        o.message = 'Type the path to a zip first.';
        return;
      }
      const home = (process.env.HOME || '').trim();
      const expanded = raw === '~' || raw.startsWith('~/') ? require('path').join(home, raw.slice(1)) : raw;
      const full = require('path').resolve(expanded);
      let isFile = false;
      try {
        isFile = require('fs').statSync(full).isFile();
      } catch (_) {
        isFile = false;
      }
      if (!isFile) {
        o.message = `There is no file at ${full}.`;
        return;
      }
      await previewRestore({ zip: full });
      return;
    }
    if (o.purpose === 'restore-name') {
      const name = o.text.trim();
      try {
        require('../../util').validateSpaceName(name);
      } catch (_) {
        o.message = `"${name}" is not a usable name. Use letters, numbers, dots, dashes and underscores, starting with a letter or number.`;
        return;
      }
      await previewRestore({ zip: o.zip, as: name });
      return;
    }
    if (o.purpose === 'retire-space') {
      if (o.text.trim() !== String(o.name)) {
        o.message = `That doesn't match ${o.name}. Nothing was deleted.`;
        return;
      }
      state.overlay = null;
      const r = await perform(() => spaceAdmin.retire(o.name, o.zip));
      if (r && r.ok && r.lines) openNotice(r.title, r.lines);
      return;
    }
    if (o.purpose === 'delete') {
      if (o.text.trim() !== String(o.name)) {
        o.message = `That doesn't match ${o.name}. Nothing was deleted.`;
        return;
      }
      state.overlay = null;
      await perform(() => projectAdmin.remove(o.ref, o.kind));
      return;
    }
    if (o.purpose === 'send') {
      const text = o.text.trim();
      if (!text) {
        o.message = 'Type a message first.';
        return;
      }
      state.overlay = null;
      await perform(async () => {
        await sessionActions.sendMessage(o.ref || o.id, text);
        return { ok: true, message: `Sent to ${o.title}.` };
      });
      return;
    }
    if (o.purpose === 'limit') {
      const r = await loopActions.setLimit(o.ref || o.name, o.field, o.text, { resume: o.resume });
      if (r && r.ok === false && /number/.test(r.message || '')) {
        o.message = r.message;
        return;
      }
      state.overlay = null;
      setFlash((r && r.message) || '', r && r.ok === false);
      if (services.requestRefresh) services.requestRefresh();
    }
  }

  async function runSessionOp(a) {
    const ref = a.ref || a.id;
    switch (a.op) {
      case 'open':
        return perform(async () => {
          await sessionActions.focusHerdr(ref);
          return { ok: true, message: `Opened ${a.title} in Herdr.` };
        });
      case 'resume':
        return perform(async () => {
          await sessionActions.resume(ref);
          return { ok: true, message: `Resumed ${a.title} in Herdr.` };
        });
      case 'stop':
        return perform(async () => {
          await sessionActions.stop(ref);
          return { ok: true, message: `Stopped ${a.title}.` };
        });
      default:
        return null;
    }
  }

  /** Run an action from keymap (confirm already handled). */
  async function dispatch(a, row, list) {
    const o = state.overlay;
    switch (a.type) {
      case 'quit':
        onRequest({ type: 'quit' });
        return;
      case 'move': {
        const { sel, index } = currentSelection(list);
        const delta = a.token === 'down' || a.token === 'j' ? 1 : -1;
        select(sel, index + delta);
        return;
      }
      case 'next-needs-you': {
        const { sel, index } = currentSelection(list);
        for (let step = 1; step <= sel.length; step++) {
          const i = (index + step) % sel.length;
          if (sel[i].needsYou && sel[i].type !== 'phase' && sel[i].type !== 'space') {
            select(sel, i);
            return;
          }
        }
        return;
      }
      case 'toggle-fold': {
        const { spaceExpandKey } = require('./rows');
        if (row.type === 'space') {
          state.expanded = { ...state.expanded, [spaceExpandKey(row.name)]: !row.expanded };
        } else {
          state.expanded = { ...state.expanded, [row.id || row.name]: !row.expanded };
        }
        return;
      }
      case 'space-retire':
        await startSpaceRetire(a.name);
        return;
      case 'loop':
        await runLoopOp(a);
        return;
      case 'fix':
        await runFix(a);
        return;
      case 'session':
        await runSessionOp(a);
        return;
      case 'open-model':
        openModel(a.ref || a.name);
        return;
      case 'open-limits':
        openLimits(a.ref || a.name, false);
        return;
      case 'open-input':
        state.overlay = { type: 'input', purpose: a.purpose, id: a.id, ref: a.ref || null, title: a.title, prompt: `Message to ${a.title}`, hint: 'type a message', text: '', message: '' };
        return;
      case 'open-log': {
        const lo = { type: 'log', target: a.target, name: a.name || null, id: a.id || null, ref: a.ref || null, title: a.title || a.name || 'status', follow: true, scroll: 0, lines: [], path: null };
        loadLog(lo);
        state.overlay = lo;
        return;
      }
      case 'open-spaces':
        openSpaces();
        return;
      case 'open-restore':
        openRestore();
        return;
      case 'restore-confirm': {
        state.overlay = null;
        if (state.busy) return;
        await paint(`Restoring ${o.space}…`);
        const r = await perform(() => spaceAdmin.restore(o.zip, { as: o.as, overwrite: o.overwrite }));
        if (r && r.lines) openNotice(r.title, r.lines);
        return;
      }
      case 'open-help':
        state.overlay = { type: 'help', scroll: 0, scrollMax: 0 };
        return;
      case 'open-projects':
        state.overlay = {
          type: 'projects',
          items: [{ label: 'All projects', value: null }, ...state.projects.map((p) => ({ label: p, value: p }))],
          index: Math.max(0, state.projects.indexOf(state.filter) + 1),
        };
        return;
      case 'making-of':
        await perform(() => services.openMakingOf(a.ref || a.name, state.dashboardUrl));
        return;
      case 'dashboard': {
        const space = (row && row.space) || state.filter || null;
        await perform(async () => {
          let url = dashboardFor(space);
          if (!url) {
            setFlash('Starting the dashboard…');
            emit();
            const r = services.ensureDashboard ? await services.ensureDashboard({ space }) : null;
            if (!r || !r.ok || !r.url) {
              return { ok: false, message: 'The dashboard is not running and could not be started. Start it with: aflt dashboard' };
            }
            url = r.url;
            state.dashboardUrl = r.baseUrl || null;
          }
          await services.openUrl(url);
          return { ok: true, message: `Opened the dashboard: ${url}` };
        });
        return;
      }
      case 'new':
        onRequest({ type: 'new' });
        return;
      case 'project':
        startProjectOp(a, row);
        return;
      case 'project-do':
        await runProjectOp(a);
        return;
      case 'toggle-archived':
        state.showArchived = !state.showArchived;
        setFlash(state.showArchived ? 'Showing archived projects. Press u on one to bring it back.' : 'Archived projects are hidden.');
        return;
      case 'close':
        if (o && (o.type === 'restore-preview' || o.type === 'restore-exists' || o.type === 'restore-zips' || (o.type === 'input' && /^restore-/.test(String(o.purpose))))) {
          setFlash('Cancelled. Nothing was written.');
        }
        if (o && o.type === 'input' && o.purpose === 'retire-space') setFlash(`Cancelled. Nothing was deleted. The zip is at ${o.zip}.`);
        state.overlay = null;
        return;
      case 'toggle-pref':
        state.prefs = { ...state.prefs, [a.pref]: !state.prefs[a.pref] };
        setFlash(`${a.pref === 'bell' ? 'Bell' : 'Highlight'} ${state.prefs[a.pref] ? 'on' : 'off'}`);
        return;
      case 'help-scroll': {
        const step = a.token === 'pageup' || a.token === 'pagedown' ? 10 : 1;
        const dir = a.token === 'up' || a.token === 'pageup' ? -1 : 1;
        o.scroll = Math.max(0, Math.min(o.scrollMax || 0, (o.scroll || 0) + dir * step));
        return;
      }
      case 'toggle-follow':
        o.follow = !o.follow;
        if (o.follow) {
          o.scroll = 0;
          loadLog(o);
        }
        return;
      case 'scroll': {
        const step = a.token === 'pageup' || a.token === 'pagedown' ? 10 : 1;
        const dir = a.token === 'up' || a.token === 'pageup' ? 1 : -1;
        o.scroll = Math.max(0, Math.min(Math.max(0, (o.lines || []).length - 1), o.scroll + dir * step));
        if (o.scroll > 0) o.follow = false;
        return;
      }
      case 'scroll-end':
        o.scroll = a.token === 'g' ? Math.max(0, (o.lines || []).length - 1) : 0;
        o.follow = a.token === 'G';
        return;
      case 'pick-move': {
        const n = o.type === 'model' ? filteredModels(o).length : (o.items || []).length;
        if (!n) return;
        const delta = a.token === 'down' || a.token === 'j' ? 1 : -1;
        o.index = Math.max(0, Math.min(n - 1, o.index + delta));
        return;
      }
      case 'pick':
        if (o.type === 'model') await pickModel(o);
        else if (o.type === 'limits') openLimitInput(o.ref || o.name, o.items[o.index], o.resume);
        else if (o.type === 'spaces') {
          const sp = o.items[o.index];
          if (sp) await startSpaceRetire(sp.name);
        } else if (o.type === 'restore-zips') {
          const it = o.items[o.index];
          if (it && it.type === 'path') openRestorePath();
          else if (it) await previewRestore({ zip: it.path });
        } else if (o.type === 'restore-exists') {
          const it = o.items[o.index];
          if (!it || it.type === 'cancel') {
            state.overlay = null;
            setFlash('Cancelled. Nothing was written.');
          } else if (it.type === 'rename') openRestoreName({ zip: o.zip, space: o.space });
          else await previewRestore({ zip: o.zip, overwrite: true });
        } else if (o.type === 'projects') {
          const p = o.items[o.index];
          state.overlay = null;
          if (p) showProject(p.value);
        }
        return;
      case 'type-char':
        if (o.type === 'model') {
          o.filter += a.text;
          o.index = 0;
        } else o.text += a.text;
        o.message = '';
        return;
      case 'type-backspace':
        if (o.type === 'model') {
          o.filter = o.filter.slice(0, -1);
          o.index = 0;
        } else o.text = o.text.slice(0, -1);
        return;
      case 'submit':
        await submitInput(o);
        return;
      case 'confirm-yes': {
        state.overlay = null;
        const pending = o.action;
        await dispatch(pending, o.row, list);
        return;
      }
      default:
        return;
    }
  }

  /** Handle one key token. Resolves after the action (and its effects) finish. */
  async function handleToken(token) {
    try {
      return await handleTokenUnsafe(token);
    } catch (err) {
      // A key must never end in an unhandled rejection; say what went wrong and carry on.
      if (token === 'C-c') onRequest({ type: 'quit' });
      setFlash(`Something went wrong: ${String((err && err.message) || err).split('\n')[0]}`, true);
      emit();
      return true;
    }
  }

  async function handleTokenUnsafe(token) {
    const list = rows();
    const { row } = currentSelection(list);
    const ctx = ctxFor(list, row);
    const a = keymap.resolveKey(token, row, ctx);
    if (!a) return false;
    if (!state.overlay && a.type !== 'quit') setFlash('');
    if (a.confirm && !state.overlay) {
      const { confirm, ...action } = a;
      state.overlay = { type: 'confirm', text: confirm, action, row };
      emit();
      return true;
    }
    await dispatch(a, row, list);
    emit();
    return true;
  }

  function handleInk(input, key) {
    return handleToken(keymap.tokenFromInk(input, key));
  }

  /** Show one project (space name) or every project (null) in the list. */
  function showProject(space) {
    const next = space || null;
    if (next === state.filter) return;
    state.filter = next;
    state.selectedKey = null;
    state.selectedIndex = 0;
    setFlash(next ? `Showing project ${next}.` : 'Showing all projects.');
  }

  /**
   * Take a new snapshot. The collector hands it over inside a try/catch that
   * drops errors, so a throw here would leave the screen frozen on the old frame
   * with no sign of why; any failure is shown as a read problem instead.
   */
  function setSnapshot(snapshot, error) {
    try {
      setSnapshotUnsafe(snapshot, error);
    } catch (err) {
      state.collectError = `Could not use the latest status: ${(err && err.message) || err}`;
      emit();
    }
  }

  function setSnapshotUnsafe(snapshot, error) {
    if (snapshot && snapshot !== state.snapshot) {
      const prev = state.snapshot;
      state.snapshot = snapshot;
      const { items } = detectAlerts(prev, snapshot, { acknowledged: state.acknowledged });
      const keep = state.alerts.filter((a) => !items.some((b) => b.id === a.id) && !state.acknowledged.has(a.id));
      state.alerts = [...keep, ...items];
    }
    state.collectError = error || null;
    try {
      if (services.findDashboard) state.dashboardUrl = services.findDashboard() || null;
    } catch (_) {
      state.dashboardUrl = null;
    }
    if (state.snapshot && Array.isArray(state.snapshot.spaces)) {
      state.projects = state.snapshot.spaces.map((sp) => sp && sp.name).filter(Boolean);
    } else {
      try {
        if (services.listProjects) state.projects = services.listProjects() || [];
      } catch (_) {
        /* keep */
      }
    }
    applyPendingSelect();
    const count = needsYouCount(rows());
    if (state.lastNeedsYou != null && count > state.lastNeedsYou && state.prefs.bell && services.bell) services.bell();
    state.lastNeedsYou = count;
    refreshOverlayLog();
    emit();
  }

  function indent(n) {
    return ' '.repeat(n || 0);
  }

  function listLine(row, selected, nameWidth = NAME_MIN) {
    const flagged = row.needsYou && state.prefs.highlight;
  if (row.type === 'space') {
      const fold = row.expanded ? '▾' : '▸';
      const folder = row.folders && row.folders.length ? `  ${row.folders[0]}` : '';
      return {
        key: row.key,
        selected,
        segs: [
          { text: `${fold} `, style: 'body' },
          { text: pad(row.name, Math.min(NAME_MAX, Math.max(NAME_MIN, String(row.name).length))), style: 'title' },
          { text: flagged ? ' !' : '  ', style: 'badge' },
          { text: folder, style: 'muted' },
          { text: `  ${row.rollup || ''}`, style: 'muted' },
        ],
      };
    }
    if (row.type === 'loop') {
      const fold = row.hasPhases ? (row.expanded ? '▾' : '▸') : ' ';
      const pre = indent(row.indent || 4);
      return {
        key: row.key,
        selected,
        segs: [
          { text: `${pre}${fold} ${pad(row.name, nameWidth)}`, style: 'body' },
          { text: flagged ? '! ' : '  ', style: 'badge' },
          { text: 'loop · ', style: 'muted' },
          { text: row.status.text, style: row.archived ? 'muted' : row.status.color },
          ...(row.archived ? [{ text: ' · archived', style: 'muted' }] : []),
        ],
      };
    }
    if (row.type === 'phase') {
      const pre = indent(row.indent || 6);
      return {
        key: row.key,
        selected,
        segs: [
          { text: pre, style: 'body' },
          { text: row.running ? '● ' : '  ', style: row.running ? 'green' : 'body' },
          { text: `${pad(row.phase.id, nameWidth)} `, style: 'body' },
          { text: row.word, style: row.color },
        ],
      };
    }
    const pre = indent(row.indent || 4);
    const dot = row.stateKey === 'working' ? { text: '● ', style: 'green' } : flagged ? { text: '! ', style: 'badge' } : { text: '  ', style: 'body' };
    return {
      key: row.key,
      selected,
      segs: [
        { text: pre, style: 'body' },
        dot,
        { text: `${pad(row.session.title || row.session.id, nameWidth)} `, style: 'body' },
        { text: 'chat · ', style: 'muted' },
        { text: row.word, style: row.archived ? 'muted' : row.color },
        ...(row.archived ? [{ text: ' · archived', style: 'muted' }] : []),
      ],
    };
  }

  function overlayView(o, width) {
    if (o.type === 'model') {
      const list = o.models ? filteredModels(o) : [];
      const lines = [
        { text: `Applies from the next step${o.nextStep ? ` (${o.nextStep})` : ''}. Current: ${modelName(o.current)}.`, style: 'body' },
        {
          text: `${engineName(o.engine)} · ${o.models ? `${require('../../engine-models').describeModelList(o.engine, { source: o.source, stale: o.stale })} (${(o.models || []).length})` : 'listing models…'} · filter: ${o.filter}_`,
          style: 'muted',
        },
      ];
      list.forEach((m, i) => {
        lines.push({ text: `${i === o.index ? '▸' : ' '} ${pad(m.name || m.id, 28)} ${m.id}`, style: i === o.index ? 'selected' : 'body' });
      });
      if (o.models && !list.length) lines.push({ text: o.filter ? `No listed model matches; enter tries "${o.filter}".` : 'No models listed.', style: 'muted' });
      if (o.message) lines.push({ text: o.message, style: 'flash' });
      return { title: `Model for ${o.name}`, lines, index: o.index + 2 };
    }
    if (o.type === 'limits') {
      const lines = [{ text: 'Pick a limit to change. "none" means no limit.', style: 'muted' }];
      o.items.forEach((it, i) => lines.push({ text: `${i === o.index ? '▸' : ' '} ${pad(it.label, 12)} ${it.value}`, style: i === o.index ? 'selected' : 'body' }));
      return { title: `Limits for ${o.name}`, lines };
    }
    if (o.type === 'projects') {
      const lines = [];
      o.items.forEach((it, i) =>
        lines.push({ text: `${i === o.index ? '▸' : ' '} ${it.label}${it.value === state.filter ? '  (showing)' : ''}`, style: i === o.index ? 'selected' : 'body' })
      );
      return { title: 'Show projects', lines };
    }
    if (o.type === 'spaces') {
      const lines = [{ text: 'Zips the whole space (every project in it) to a file, then deletes it. Your project folders are kept.', style: 'muted' }];
      o.items.forEach((it, i) =>
        lines.push({ text: `${i === o.index ? '▸' : ' '} ${it.name}  ·  ${plural(it.loops, 'loop')}, ${plural(it.sessions, 'session')}`, style: i === o.index ? 'selected' : 'body' })
      );
      return { title: 'Zip and delete a space', lines, index: o.index + 1 };
    }
    if (o.type === 'restore-zips') {
      const lines = [
        { text: 'Brings back a zipped space (made by S or by aflt space archive). You will see what it does before anything is written.', style: 'muted' },
        { text: o.found ? `Zips in ${o.dir}, newest first${o.more ? ` (${o.more} older ones are not listed; type a path for those)` : ''}:` : `No zips found in ${o.dir}. Type the path to one.`, style: 'muted' },
      ];
      o.items.forEach((it, i) => lines.push({ text: `${i === o.index ? '▸' : ' '} ${it.label}`, style: i === o.index ? 'selected' : 'body' }));
      return { title: 'Restore a space', lines, index: o.index + 2 };
    }
    if (o.type === 'restore-exists') {
      const lines = [{ text: `A space called ${o.space} already exists. What should happen?`, style: 'headline' }];
      o.items.forEach((it, i) => lines.push({ text: `${i === o.index ? '▸' : ' '} ${it.label}`, style: i === o.index ? 'selected' : 'body' }));
      return { title: 'Restore a space', lines, index: o.index + 1 };
    }
    if (o.type === 'restore-preview') {
      return { title: `Restore ${o.space}?`, lines: [...o.lines.map((text) => ({ text, style: 'body' })), { text: '' }, { text: 'Nothing has been written yet. Press enter to restore, or esc to cancel.', style: 'headline' }] };
    }
    if (o.type === 'notice') return { title: o.title, lines: o.lines.map((text) => ({ text, style: text ? 'body' : 'muted' })) };
    if (o.type === 'confirm') {
      return { title: 'Are you sure?', lines: [{ text: o.text, style: 'headline' }, { text: '' }, { text: 'y yes · n no', style: 'key' }] };
    }
    if (o.type === 'input') {
      const lines =
        o.purpose === 'retire-space'
          ? o.prompt.split('\n').map((text, i) => ({
              text,
              style: i === 0 || /^Will (remove|keep):$/.test(text) ? 'headline' : text ? 'body' : 'muted',
            }))
          : [{ text: o.prompt, style: 'headline' }];
      lines.push({ text: `(${o.hint})`, style: 'muted' }, { text: `> ${o.text}_`, style: 'body' });
      if (o.message) lines.push({ text: o.message, style: 'error' });
      const title = o.purpose === 'send' ? 'Send a message' : o.purpose === 'delete' ? 'Delete for good' : o.purpose === 'retire-space' ? 'Delete a space for good' : /^restore-/.test(String(o.purpose)) ? 'Restore a space' : 'Change a limit';
      return { title, lines };
    }
    return { title: '', lines: wrapText('', width).map((t) => ({ text: t })) };
  }

  /** Help screen lines for `width`: legend, then each area's keys, from the key table. */
  function helpLines(width) {
    const { sections, legend } = keymap.helpSections();
    const on = (v) => (v ? 'on' : 'off');
    const keyWidth = Math.min(14, Math.max(...sections.flatMap((x) => x.items.map((i) => i.key.length))));
    const out = [];
    const pushWrapped = (text, indent, style, first) => {
      const wrapped = wrapText(text, Math.max(10, width - indent));
      wrapped.forEach((t, i) => out.push({ text: `${' '.repeat(i === 0 ? 0 : indent)}${i === 0 && first != null ? first : ''}${t}`, style }));
    };
    pushWrapped(legend, 'Status words: '.length, 'muted', 'Status words: ');
    for (const sec of sections) {
      out.push({ text: '', style: 'body' });
      out.push({ text: sec.title, style: 'title' });
      for (const item of sec.items) {
        const lead = `  ${item.key.padEnd(keyWidth)}  `;
        pushWrapped(item.text, lead.length, 'body', lead);
      }
    }
    out.push({ text: '', style: 'body' });
    out.push({ text: `Now: bell ${on(state.prefs.bell)} · highlight rows needing you ${on(state.prefs.highlight)}`, style: 'muted' });
    return out;
  }

  /** Render model for the given terminal size. */
  /** The screen when drawing itself fails: Ink must never see a throw (it would stop for good). */
  function errorView(size, err) {
    const columns = Math.max(60, size.columns || 100);
    const height = Math.max(12, size.rows || 30);
    return {
      columns,
      height,
      header: { left: 'aflt', right: "Can't draw this screen " },
      leftTitle: '',
      list: [],
      empty: null,
      detail: { title: '', lines: [] },
      full: {
        title: 'Could not draw this screen',
        lines: [
          { text: String((err && err.message) || err), style: 'error' },
          { text: 'Your loops are not affected. Press q to quit, or wait for the next update.', style: 'muted' },
        ],
      },
      footer: [{ key: 'q', label: 'quit' }],
      footerText: 'q quit',
      flash: '',
      flashLines: [''],
      flashError: false,
      bodyHeight: Math.max(5, height - 3),
      leftWidth: 0,
      selected: null,
      rowCount: 0,
    };
  }

  function view(size = {}) {
    try {
      return viewUnsafe(size);
    } catch (err) {
      return errorView(size, err);
    }
  }

  function viewUnsafe(size = {}) {
    const columns = Math.max(60, size.columns || 100);
    const height = Math.max(12, size.rows || 30);
    const list = rows();
    const { sel, row } = currentSelection(list);
    const ctx = ctxFor(list, row);
    const needs = ctx.needsYou;
    const o = state.overlay;

    let right;
    if (state.collectError) right = "Can't read status right now (l for details)";
    else if (!state.snapshot) right = 'reading status…';
    else right = `${needs ? `${needs} needs you · ` : ''}updated ${fmtHeaderTime(state.snapshot.generatedAt)}`;
    const header = { left: `aflt · ${state.filter ? `project ${state.filter}` : 'all projects'}${state.showArchived ? ' · archived shown' : ''}`, right };

    const flashText = state.busy && !state.flash ? 'Working…' : state.flash;
    const flashLines = flashLinesFor(flashText, columns - 2);
    const legendRows = 1;
    const bodyHeight = height - 2 - legendRows - flashLines.length;
    const inner = Math.max(3, bodyHeight - 2);
    const nameWidth = nameWidthFor(list);
    const listLines = list.map((r) => listLine(r, row && r.key === row.key, nameWidth));
    // The list pane grows to show every status word in full; it is cut (with "…") only
    // when the terminal is too narrow for that.
    const naturalWidth = Math.max(0, ...listLines.map((l) => l.segs.reduce((n, sg) => n + sg.text.length, 0))) + 4;
    // A picker or question in the detail pane keeps the usual split so its rows stay on one line.
    const inDetailPane = Boolean(o && o.type !== 'help' && o.type !== 'log' && !isFullOverlay(o));
    const baseWidth = Math.max(32, Math.floor(columns * 0.4));
    const leftWidth = inDetailPane ? baseWidth : Math.min(Math.floor(columns * LIST_MAX_SHARE), Math.max(baseWidth, naturalWidth));
    const rightWidth = columns - leftWidth - 4;

    const actionable = selectableRows(list).filter((r) => r.type !== 'space');
    let empty = null;
    if (state.noProjects && !state.projects.length && !actionable.length) empty = 'No projects yet. Press n to start a loop from a recipe.';
    else if (state.snapshot && !actionable.length) {
      empty = state.filter
        ? `Nothing has run in ${state.filter} yet. Press n to start a loop, or P to show all projects.`
        : 'Nothing has run yet. Press n to start a loop.';
    }

    const selIdx = listLines.findIndex((l) => l.selected);
    let start = 0;
    if (selIdx >= inner) start = Math.min(selIdx - Math.floor(inner / 2), Math.max(0, listLines.length - inner));
    const visibleList = listLines.slice(start, start + inner);

    let detail;
    if (o && o.type !== 'help' && o.type !== 'log' && !isFullOverlay(o)) detail = overlayView(o, rightWidth);
    else {
      try {
        detail = detailFor(row, extrasFor(row), ctxFor(list, row)) || { title: '', lines: [] };
      } catch (err) {
        detail = { title: row ? row.name || '' : '', lines: [{ text: `Could not show the details: ${(err && err.message) || err}`, style: 'error' }] };
      }
    }
    const detailLines = [];
    for (const l of detail.lines) {
      for (const t of wrapText(l.text, rightWidth)) detailLines.push({ text: t, style: l.style || 'body' });
    }

    let full = null;
    if (o && o.type === 'help') {
      const all = helpLines(columns - 4);
      const room = Math.max(1, inner - 1);
      o.scrollMax = Math.max(0, all.length - room);
      o.scroll = Math.max(0, Math.min(o.scrollMax, o.scroll || 0));
      full = {
        title: o.scrollMax > 0 ? `Keys · ↑↓ scroll (${o.scroll + 1}-${Math.min(all.length, o.scroll + room)} of ${all.length})` : 'Keys',
        lines: all.slice(o.scroll, o.scroll + room),
      };
    } else if (isFullOverlay(o)) {
      const wrapped = [];
      const shownOverlay = overlayView(o, columns - 4);
      for (const l of shownOverlay.lines) {
        // A "  • item" line wraps under its text, not under the bullet.
        const bullet = /^(\s*• )/.exec(l.text || '');
        const pad = bullet ? ' '.repeat(bullet[1].length) : '';
        const parts = wrapText(bullet ? l.text.slice(pad.length) : l.text, columns - 4 - pad.length);
        parts.forEach((t, i) => wrapped.push({ text: bullet ? (i === 0 ? bullet[1] : pad) + t : t, style: l.style || 'body' }));
      }
      full = { title: shownOverlay.title, lines: fitDetail(wrapped, Math.max(1, inner - 1)) };
    } else if (o && o.type === 'log') {
      const all = o.lines || [];
      const h = inner - 1;
      const end = Math.max(0, all.length - o.scroll);
      const shown = all.slice(Math.max(0, end - h), end).map((t) => ({ text: t, style: 'body' }));
      const where = o.path ? `  ${o.path}` : '';
      full = {
        title: `Log · ${o.title}${o.follow ? ' · following' : ''}${where}`,
        lines: o.error && !all.length ? [{ text: o.error, style: 'muted' }] : shown.length ? shown : [{ text: '(empty)', style: 'muted' }],
      };
    }

    const footerList = keymap.fitFooter(o ? keymap.overlayKeys(o) : keymap.keysFor(row, ctx), columns);
    return {
      columns,
      height,
      header,
      legend: '▶ = has steps, Enter to unfold · ? = all keys and status words',
      leftTitle: 'Spaces',
      list: visibleList,
      empty,
      detail: { title: detail.title, lines: fitDetail(detailLines, inner - 1) },
      full,
      footer: footerList.map((k) => ({ key: k.display, label: k.label })),
      footerText: keymap.footerText(footerList),
      flash: flashText,
      flashLines,
      flashError: state.flashError,
      bodyHeight,
      leftWidth,
      selected: row ? row.key : null,
      rowCount: sel.length,
    };
  }

  return {
    state,
    view,
    rows,
    handleToken,
    handleInk,
    setSnapshot,
    /** Re-read a followed log (called on a timer while the log is open). */
    tick() {
      const o = state.overlay;
      if (o && o.type === 'log' && o.follow) {
        refreshOverlayLog();
        emit();
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    selectedRow() {
      return currentSelection(rows()).row;
    },
    showProject(space) {
      showProject(space);
      emit();
    },
    keysForSelected() {
      const list = rows();
      const { row: r } = currentSelection(list);
      return keymap.keysFor(r, ctxFor(list, r));
    },
  };
}

module.exports = {
  createLiveStore,
  wrapText,
  headerTime,
  flashLinesFor,
};
