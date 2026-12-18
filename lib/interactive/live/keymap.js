'use strict';

/**
 * Keys of the live view. One table feeds both the footer and the key handler:
 * `keysFor(row, ctx)` lists every key valid for the selected row, the footer
 * shows exactly that list, and `resolveKey` only accepts keys from it.
 * Row actions carry the row's `ref` ({ name|id, space, home }), so every
 * action runs against the project the row belongs to.
 */

const LIVE_HERDR = new Set(['running', 'shell']);

/** Footer priority when the terminal is narrow: the lowest number is dropped first. */
const DEFAULT_PRIORITY = 5;

/** Help areas, in the order the help screen shows them. */
const HELP_AREAS = [
  { id: 'move', title: 'Move and select' },
  { id: 'loops', title: 'Loop actions (on a loop or one of its steps)' },
  { id: 'sessions', title: 'Chats (sessions not run by a loop)' },
  { id: 'space-rows', title: 'Space headers' },
  { id: 'projects', title: 'Archive and delete (a loop with its steps, or a chat)' },
  { id: 'spaces', title: 'Whole homes (zip, delete, restore)' },
  { id: 'views', title: 'Views and opening things' },
  { id: 'general', title: 'General' },
];

/**
 * One key. Besides what the footer shows (`display`, `label`), an entry says
 * which help `area` it belongs to, a one-line `help` (plain words, longer than
 * the footer label), how it is written in help (`helpDisplay`), and its footer
 * `priority`. The help screen is built from these same entries (helpSections).
 */
function entry(keys, label, action, opts = {}) {
  return {
    keys: Array.isArray(keys) ? keys : [keys],
    display: opts.display || (Array.isArray(keys) ? keys[0] : keys),
    label,
    action,
    confirm: opts.confirm || null,
    area: opts.area || 'general',
    help: opts.help || label,
    helpDisplay: opts.helpDisplay || null,
    priority: opts.priority == null ? DEFAULT_PRIORITY : opts.priority,
  };
}

/** Plain label for a loop-diagnose next-step action. */
function fixLabel(op, details = {}) {
  switch (op) {
    case 'approve':
      return 'approve and continue';
    case 'resume':
      return 'start it now';
    case 'resume-force':
      return 'start it again';
    case 'retry-phase':
      return details.phaseId ? `try ${details.phaseId} again` : 'try the step again';
    case 'budget-raise':
      return 'raise the limit';
    case 'budget-unlimited':
      return 'remove the limit';
    case 'making-of':
      return 'open the making-of page';
    default:
      return null;
  }
}

/** The first diagnosis next step as a fix, or null when nothing applies. */
function fixStep(loop) {
  const d = loop && loop.diagnosis;
  if (!d || !Array.isArray(d.nextSteps) || !d.nextSteps.length) return null;
  const first = d.nextSteps[0];
  const details = d.details || {};
  const label = fixLabel(first.action, details);
  if (!label) return null;
  return {
    op: first.action,
    label,
    kind: d.kind,
    confirm: Boolean(first.confirm),
    phaseId: details.phaseId || null,
    field: details.field || null,
  };
}

/**
 * Archive / Unarchive / Delete for a project row. `kind` is 'loop' (a loop row
 * or one of its steps) or 'session'. The store checks the project is not
 * running before it asks.
 */
function projectKeys(kind, name, ref, archived) {
  const action = (op) => ({ type: 'project', op, kind, name, ref });
  const keys = [];
  if (archived) {
    keys.push(entry('u', 'unarchive', action('unarchive'), { area: 'projects', priority: 6, help: 'Unarchive: bring an archived row back to the list (asks first)' }));
  } else {
    keys.push(entry('A', 'archive', action('archive'), { area: 'projects', priority: 1, help: 'Archive: hide it from the list; nothing is deleted (asks first)' }));
  }
  keys.push(entry('D', 'delete', action('delete'), { area: 'projects', priority: 1, help: "Delete for good: aflt's record, logs and agent chats; your project folder is kept (type the name)" }));
  return keys;
}

function archivedLoopKeys(row) {
  const ref = row.ref || { name: row.name, space: null, home: null };
  const keys = [];
  if (row.hasPhases) {
    keys.push(entry('enter', row.expanded ? 'fold' : 'unfold', { type: 'toggle-fold' }, { area: 'move', priority: 7, help: "fold or unfold the loop's steps" }));
  }
  keys.push(...projectKeys('loop', row.name, ref, true));
  keys.push(entry('l', 'log', { type: 'open-log', target: 'loop', name: row.name, ref }, { area: 'views', priority: 4, help: 'read the log of the selected loop, step or session' }));
  return keys;
}

function loopKeys(row) {
  if (row.archived) return archivedLoopKeys(row);
  const kind = row.status.kind;
  const detail = row.status.detail;
  const name = row.name;
  const ref = row.ref || { name, space: null, home: null };
  const keys = [];
  if (row.hasPhases) {
    keys.push(
      entry('enter', row.expanded ? 'fold' : 'unfold', { type: 'toggle-fold' }, {
        area: 'move',
        priority: 7,
        help: "fold or unfold the loop's steps",
      })
    );
  }
  if (kind === 'waiting' && detail === 'approval') {
    keys.push(entry('a', 'approve', { type: 'loop', op: 'approve', name, ref }, { area: 'loops', priority: 9, help: 'approve: let the loop go on to its next step' }));
  }
  const fix = fixStep(row.loop);
  if (fix && fix.op !== 'approve') {
    keys.push(
      entry('f', fix.label, { type: 'fix', name, ref, fix }, {
        area: 'loops',
        priority: 9,
        help: 'do the suggested fix (the detail pane says what it is)',
        ...(fix.confirm ? { confirm: `${capitalize(fix.label)} for ${name}?` } : {}),
      })
    );
  }
  if (kind === 'running' || kind === 'starting' || kind === 'waiting-on') {
    keys.push(entry('p', 'pause', { type: 'loop', op: 'pause', name, ref }, { area: 'loops', priority: 8, help: 'pause after the current step' }));
  }
  if (kind === 'paused') {
    keys.push(entry('r', 'resume', { type: 'loop', op: 'resume', name, ref }, { area: 'loops', priority: 8, help: 'resume a paused loop, or start a stopped one again' }));
  }
  if ((kind === 'stopped' || (kind === 'waiting' && detail === 'needs help')) && !(fix && fix.op === 'resume-force')) {
    keys.push(
      entry('r', 'resume', { type: 'loop', op: 'resume', name, ref, force: true }, {
        area: 'loops',
        priority: 8,
        help: 'resume a paused loop, or start a stopped one again',
        confirm: `Start ${name} again?`,
      })
    );
  }
  if (!['finished', 'failed', 'stopped'].includes(kind)) {
    keys.push(entry('x', 'stop', { type: 'loop', op: 'stop', name, ref }, { area: 'loops', priority: 7, help: 'stop the loop (asks first)', confirm: `Stop ${name}?` }));
  }
  if (kind === 'finished') {
    keys.push(
      entry('c', 'continue', { type: 'loop', op: 'continue', name, ref }, {
        area: 'loops',
        priority: 7,
        help: 'continue a finished loop with the new steps in its loop file',
        confirm: `Continue ${name} with the new steps in its loop file?`,
      })
    );
  }
  keys.push(entry('m', 'model', { type: 'open-model', name, ref }, { area: 'loops', priority: 6, help: 'choose the AI model; it applies from the next step' }));
  keys.push(entry('L', 'limits', { type: 'open-limits', name, ref }, { area: 'loops', priority: 2, help: 'change the limits (hours, agent runs, tokens, steps)' }));
  keys.push(entry('l', 'log', { type: 'open-log', target: 'loop', name, ref }, { area: 'views', priority: 4, help: 'read the log of the selected loop, step or session' }));
  keys.push(entry('M', 'making-of', { type: 'making-of', name, ref }, { area: 'views', priority: 1, help: 'open the making-of page: every AI call and change, in your browser' }));
  keys.push(...projectKeys('loop', name, ref, false));
  return keys;
}

function phaseKeys(row) {
  const keys = [];
  const p = row.phase;
  const kind = row.loopStatus.kind;
  const ref = row.loopRef || { name: row.loopName, space: null, home: null };
  const archived = Boolean(row.loopArchived);
  if (!archived && p.status === 'waiting' && kind === 'waiting' && row.loopStatus.detail === 'approval') {
    keys.push(entry('a', 'approve', { type: 'loop', op: 'approve', name: row.loopName, ref }, { area: 'loops', priority: 9, help: 'approve: let the loop go on to its next step' }));
  }
  if (!archived && p.status === 'failed' && !['running', 'starting'].includes(kind)) {
    keys.push(
      entry('t', 'try again', { type: 'loop', op: 'retry', name: row.loopName, ref, phaseId: p.id }, {
        area: 'loops',
        priority: 8,
        help: 'try a failed step again (on the step row)',
        confirm: `Try ${p.id} again?`,
      })
    );
  }
  if (p.sessionId) {
    keys.push(
      entry('l', 'log', {
        type: 'open-log',
        target: 'session',
        id: p.sessionId,
        title: p.id,
        ref: { id: p.sessionId, title: p.id, space: ref.space, home: ref.home },
      }, { area: 'views', priority: 4, help: 'read the log of the selected loop, step or session' })
    );
  }
  keys.push(...projectKeys('loop', row.loopName, ref, archived));
  return keys;
}

function sessionKeys(row) {
  const s = row.session;
  const keys = [];
  const herdrLive = Boolean(s.herdr && LIVE_HERDR.has(s.herdr.runtime));
  const busy = Boolean(s.headlessRunning) || row.stateKey === 'working';
  const title = s.title || s.id;
  const ref = row.ref || { id: s.id, title, space: null, home: null };
  if (row.archived) {
    return [
      ...projectKeys('session', title, ref, true),
      entry('l', 'log', { type: 'open-log', target: 'session', id: s.id, title, ref }, { area: 'views', priority: 4, help: 'read the log of the selected loop, step or session' }),
    ];
  }
  if (herdrLive) {
    keys.push(entry('o', 'open in Herdr', { type: 'session', op: 'open', id: s.id, title, ref }, { area: 'sessions', priority: 8, help: 'open the session in Herdr' }));
  }
  if (!herdrLive && !s.headlessRunning) {
    keys.push(
      entry('r', 'resume in Herdr', { type: 'session', op: 'resume', id: s.id, title, ref }, {
        area: 'sessions',
        priority: 8,
        help: 'resume the session in Herdr (asks first)',
        confirm: `Resume ${title} in Herdr?`,
      })
    );
  }
  if (!s.headlessRunning) {
    keys.push(entry('s', 'send message', { type: 'open-input', purpose: 'send', id: s.id, title, ref }, { area: 'sessions', priority: 7, help: 'send the session a message' }));
  }
  if (busy || herdrLive || row.stateKey === 'waiting') {
    keys.push(entry('x', 'stop', { type: 'session', op: 'stop', id: s.id, title, ref }, { area: 'sessions', priority: 6, help: 'stop the session (asks first)', confirm: `Stop ${title}?` }));
  }
  keys.push(entry('l', 'log', { type: 'open-log', target: 'session', id: s.id, title, ref }, { area: 'views', priority: 4, help: 'read the log of the selected loop, step or session' }));
  keys.push(...projectKeys('session', title, ref, false));
  return keys;
}

function spaceKeys(row) {
  const name = row.name;
  const keys = [];
  keys.push(
    entry('enter', row.expanded ? 'fold' : 'unfold', { type: 'toggle-fold' }, {
      area: 'space-rows',
      priority: 7,
      help: 'fold or unfold this space',
    })
  );
  keys.push(
    entry('S', 'zip & delete', { type: 'space-retire', name }, {
      area: 'space-rows',
      priority: 5,
      help: 'zip this whole space and delete it (asks first; you type its name)',
    })
  );
  keys.push(entry('d', 'dashboard', { type: 'dashboard' }, { area: 'views', priority: 5, help: 'open the dashboard for this space' }));
  return keys;
}

/** Keys for the selected row (empty when nothing is selected). */
function rowKeys(row) {
  if (!row) return [];
  if (row.type === 'space') return spaceKeys(row);
  if (row.type === 'loop') return loopKeys(row);
  if (row.type === 'phase') return phaseKeys(row);
  if (row.type === 'session') return sessionKeys(row);
  return [];
}

/** Keys valid anywhere in the list. */
function globalKeys(ctx = {}) {
  const keys = [];
  if (ctx.rowCount > 0) {
    keys.push(
      entry(['up', 'down', 'j', 'k'], 'move', { type: 'move' }, {
        display: '↑↓',
        helpDisplay: '↑ ↓  j k',
        area: 'move',
        priority: 9,
        help: 'move up and down the list',
      })
    );
  }
  if (ctx.needsYou > 0) {
    keys.push(entry('!', 'next needing you', { type: 'next-needs-you' }, { area: 'move', priority: 3, help: 'jump to the next row that needs you' }));
  }
  if (ctx.collectError) {
    keys.push(entry('l', 'details', { type: 'open-log', target: 'error' }, { area: 'views', priority: 8, help: "when status can't be read, see why" }));
  }
  keys.push(entry('n', 'new', { type: 'new' }, { area: 'general', priority: 9, help: 'start something new: a loop from a recipe, or a one-off task' }));
  if (ctx.projectCount > 1) {
    keys.push(entry('P', 'projects', { type: 'open-projects' }, { area: 'views', priority: 5, help: 'show one project or all of them' }));
  }
  if (ctx.rowCount > 0 || ctx.showArchived || ctx.archivedCount > 0) {
    keys.push(
      entry('v', ctx.showArchived ? 'hide archived' : 'show archived', { type: 'toggle-archived' }, {
        area: 'views',
        priority: 1,
        help: 'show or hide archived projects (u on one brings it back)',
      })
    );
  }
  keys.push(entry('d', 'dashboard', { type: 'dashboard' }, { area: 'views', priority: 5, help: 'open the dashboard for this project (starts it when it is not running)' }));
  keys.push(entry('?', 'help', { type: 'open-help' }, { area: 'general', priority: 10, help: 'show this key reference' }));
  keys.push(entry('q', 'quit', { type: 'quit' }, { area: 'general', priority: 10, help: 'leave the live view (loops keep running); Ctrl-C does the same' }));
  // Listed last so a narrow footer drops it before `P projects` and `d dashboard` (same priority, later goes first).
  keys.push(entry('R', 'restore', { type: 'open-restore' }, { area: 'spaces', priority: 5, help: 'bring back a zipped space (you see what it does first)' }));
  if (ctx.projectCount > 0 && (!ctx.row || ctx.row.type !== 'space')) {
    keys.push(entry('S', 'spaces', { type: 'open-spaces' }, { area: 'spaces', priority: 5, help: 'zip a whole space and delete it (asks first; you type its name)' }));
  }
  return keys;
}

/** Every key valid for the row, in footer order (move, row keys, the rest). */
function keysFor(row, ctx = {}) {
  const globals = globalKeys(ctx);
  const move = globals.filter((k) => k.action.type === 'move');
  const rest = globals.filter((k) => k.action.type !== 'move');
  const own = rowKeys(row);
  const taken = new Set(own.flatMap((k) => k.keys));
  return [...move, ...own, ...rest.filter((k) => !k.keys.some((x) => taken.has(x)))];
}

/** Overlay keys (help, log, model, confirm, input, projects, spaces, restore pickers and preview, notice, limits). */
function overlayKeys(overlay) {
  if (!overlay) return [];
  const close = (label) => entry(['escape', 'q'], label, { type: 'close' }, { display: 'esc', area: 'overlay', help: 'close or cancel' });
  switch (overlay.type) {
    case 'help':
      return [
        entry(['up', 'down', 'pageup', 'pagedown'], 'scroll', { type: 'help-scroll' }, { display: '↑↓ PgUp PgDn', area: 'overlay', help: 'scroll this help' }),
        entry('b', 'bell on/off', { type: 'toggle-pref', pref: 'bell' }, { area: 'general', help: 'turn the bell on or off (it rings when more rows need you)' }),
        entry('h', 'highlight on/off', { type: 'toggle-pref', pref: 'highlight' }, { area: 'general', help: 'turn the ! highlight on rows needing you on or off' }),
        entry(['escape', '?', 'q'], 'close', { type: 'close' }, { display: 'esc', area: 'general', help: 'close this help' }),
      ];
    case 'log':
      return [
        close('back'),
        entry('F', 'follow on/off', { type: 'toggle-follow' }, { area: 'overlay', help: 'follow the log as it grows, on or off' }),
        entry(['up', 'down', 'pageup', 'pagedown'], 'scroll', { type: 'scroll' }, { display: '↑↓ PgUp PgDn', area: 'overlay', help: 'scroll the log' }),
        entry(['g', 'G'], 'top/bottom', { type: 'scroll-end' }, { display: 'g/G', area: 'overlay', help: 'jump to the top (g) or the bottom (G) of the log' }),
      ];
    case 'model':
      return [
        entry([], 'filter', { type: 'type' }, { display: 'type to', area: 'overlay', helpDisplay: 'type', help: 'filter the list; enter on no match tries what you typed' }),
        entry(['up', 'down'], 'move', { type: 'pick-move' }, { display: '↑↓', area: 'overlay', helpDisplay: '↑ ↓', help: 'move through the list' }),
        entry('enter', 'use', { type: 'pick' }, { area: 'overlay', help: 'choose the highlighted row' }),
        entry('escape', 'cancel', { type: 'close' }, { display: 'esc', area: 'overlay', help: 'close or cancel' }),
      ];
    case 'notice':
      return [close('close')];
    case 'restore-zips':
    case 'restore-exists':
      return [
        entry(['up', 'down', 'j', 'k'], 'move', { type: 'pick-move' }, { display: '↑↓', area: 'overlay', helpDisplay: '↑ ↓', help: 'move through the list' }),
        entry('enter', 'choose', { type: 'pick' }, { area: 'overlay', help: 'choose the highlighted row' }),
        close('cancel'),
      ];
    case 'restore-preview':
      return [
        entry('enter', 'restore', { type: 'restore-confirm' }, { area: 'overlay', help: 'restore it, once you have read what it will do' }),
        entry(['escape', 'q'], 'cancel', { type: 'close' }, { display: 'esc', area: 'overlay', help: 'close or cancel' }),
      ];
    case 'spaces':
    case 'projects':
    case 'limits':
      return [
        entry(['up', 'down', 'j', 'k'], 'move', { type: 'pick-move' }, { display: '↑↓', area: 'overlay', helpDisplay: '↑ ↓', help: 'move through the list' }),
        entry('enter', overlay.type === 'projects' ? 'show' : overlay.type === 'spaces' ? 'zip & delete' : 'change', { type: 'pick' }, { area: 'overlay', help: 'choose the highlighted row' }),
        close('cancel'),
      ];
    case 'confirm':
      return [
        entry(['y', 'enter'], 'yes', { type: 'confirm-yes' }, { area: 'overlay', help: 'answer yes to a question' }),
        entry(['n', 'escape'], 'no', { type: 'close' }, { area: 'overlay', help: 'answer no to a question' }),
      ];
    case 'input':
      return [
        entry([], overlay.hint || 'type', { type: 'type' }, { display: '', area: 'overlay', help: 'type your text' }),
        entry('enter', overlay.purpose === 'delete' || overlay.purpose === 'retire-space' ? 'delete' : /^restore-/.test(String(overlay.purpose || '')) ? 'continue' : 'save', { type: 'submit' }, { area: 'overlay', help: 'save what you typed' }),
        entry('escape', 'cancel', { type: 'close' }, { display: 'esc', area: 'overlay', help: 'close or cancel' }),
      ];
    default:
      return [entry('escape', 'close', { type: 'close' }, { display: 'esc', area: 'overlay', help: 'close or cancel' })];
  }
}

/**
 * Action for a key token, or null when the key does nothing here.
 * @param {string} token from tokenFromInk
 */
function resolveKey(token, row, ctx = {}) {
  if (token == null) return null;
  if (token === 'C-c') return { type: 'quit' };
  const list = ctx.overlay ? overlayKeys(ctx.overlay) : keysFor(row, ctx);
  const hit = list.find((k) => k.keys.includes(token));
  if (hit) return { ...hit.action, token, confirm: hit.confirm };
  if (ctx.overlay && (ctx.overlay.type === 'model' || ctx.overlay.type === 'input')) {
    if (token === 'backspace') return { type: 'type-backspace' };
    if (token.length >= 1 && !['up', 'down', 'left', 'right', 'pageup', 'pagedown', 'tab', 'escape', 'enter'].includes(token)) {
      return { type: 'type-char', text: token };
    }
  }
  return null;
}

/** Ink useInput (input, key) -> one token. */
function tokenFromInk(input, key = {}) {
  if (key.ctrl && input === 'c') return 'C-c';
  if (key.upArrow) return 'up';
  if (key.downArrow) return 'down';
  if (key.leftArrow) return 'left';
  if (key.rightArrow) return 'right';
  if (key.pageUp) return 'pageup';
  if (key.pageDown) return 'pagedown';
  if (key.return) return 'enter';
  if (key.escape) return 'escape';
  if (key.backspace || key.delete) return 'backspace';
  if (key.tab) return 'tab';
  if (key.ctrl || key.meta) return null;
  if (input) return input;
  return null;
}

/** Footer entries that fit `columns`: the lowest-priority hints go first (later ones first on a tie). */
function fitFooter(list, columns) {
  const out = list.slice();
  const width = () => footerText(out).length + 1;
  while (width() > columns && out.length > 1) {
    let drop = 0;
    for (let i = 0; i < out.length; i++) if (out[i].priority <= out[drop].priority) drop = i;
    out.splice(drop, 1);
  }
  return out;
}

const PROBE_REF = { name: 'probe', space: null, home: null };

/**
 * One example row of every kind, so the help can list the keys of rows the
 * user is not on. The keys come from the same builders the footer uses.
 */
function probeRows() {
  const loop = (kind, detail, loopFields = {}) => ({
    type: 'loop',
    name: 'probe',
    ref: PROBE_REF,
    hasPhases: true,
    expanded: true,
    status: { kind, detail: detail || null },
    loop: loopFields,
  });
  const diagnosis = (kind, action, details = {}) => ({ diagnosis: { kind, details, nextSteps: [{ action, confirm: true }] } });
  const phase = (status, loopKind, loopDetail) => ({
    type: 'phase',
    loopName: 'probe',
    loopRef: PROBE_REF,
    loopStatus: { kind: loopKind, detail: loopDetail || null },
    phase: { id: 'step', status, sessionId: 'probe-session' },
  });
  const session = (fields, stateKey) => ({
    type: 'session',
    stateKey: stateKey || 'idle',
    ref: { id: 'probe', title: 'probe', space: null, home: null },
    session: { id: 'probe', title: 'probe', ...fields },
  });
  return [
    loop('running'),
    loop('paused'),
    loop('stopped'),
    loop('waiting', 'approval'),
    loop('waiting', 'needs help'),
    loop('finished'),
    loop('failed', null, diagnosis('phase-failed', 'retry-phase', { phaseId: 'step' })),
    loop('not-running', null, diagnosis('not-running', 'resume')),
    loop('stopped', null, diagnosis('budget-exceeded', 'budget-raise', { field: 'maxRuns' })),
    { ...loop('finished'), archived: true },
    phase('waiting', 'waiting', 'approval'),
    phase('failed', 'failed'),
    session({ herdr: { runtime: 'running' } }, 'waiting'),
    session({ herdr: { runtime: 'exited' } }),
    session({ headlessRunning: true }, 'working'),
    { ...session({ archived: true }), archived: true },
    { type: 'space', name: 'probe-space', expanded: true, rollup: '', folders: [], needsYou: false },
  ];
}

const HELP_CTX = { rowCount: 1, needsYou: 1, projectCount: 2, dashboardUrl: 'probe', collectError: 'probe' };

/**
 * Sections of the help screen, built from the key table itself (the entries
 * every row type can offer, plus the overlay keys), so it lists every key the
 * handler accepts. Items with the same key and area are merged.
 * @returns {{ sections: { id: string, title: string, items: { key: string, text: string, priority: number }[] }[], legend: string }}
 */
function helpSections() {
  const entries = [];
  for (const row of [...probeRows(), null]) entries.push(...keysFor(row, HELP_CTX));
  for (const type of ['help', 'log', 'model', 'projects', 'spaces', 'restore-zips', 'restore-preview', 'notice', 'confirm', 'input']) {
    entries.push(...overlayKeys({ type, items: [], hint: 'type' }));
  }
  const areas = [...HELP_AREAS, { id: 'overlay', title: 'Inside logs, pickers and questions' }];
  const sections = areas.map((a) => ({ id: a.id, title: a.title, items: [] }));
  for (const e of entries) {
    const section = sections.find((x) => x.id === e.area) || sections.find((x) => x.id === 'general');
    const key = e.helpDisplay || e.display || '';
    if (!key) continue;
    let item = section.items.find((i) => i.key === key);
    if (!item) {
      item = { key, texts: [], priority: e.priority };
      section.items.push(item);
    }
    if (!item.texts.includes(e.help)) item.texts.push(e.help);
    item.priority = Math.max(item.priority, e.priority);
  }
  for (const section of sections) {
    section.items = section.items
      .map((i) => ({ key: i.key, text: i.texts.join('; '), priority: i.priority }))
      .sort((a, b) => b.priority - a.priority);
  }
  return { sections: sections.filter((x) => x.items.length), legend: statusLegend() };
}

/** Every status word the list and detail panes can show, once each. */
function statusLegend() {
  const words = require('../../loop-status-words');
  const all = [
    ...Object.values(words.LOOP_WORDS),
    ...Object.values(words.PHASE_WORDS),
    'planning next steps',
    ...Object.values(words.SESSION_WORDS),
  ];
  return [...new Set(all)].join(' · ');
}

function footerText(list) {
  return list
    .filter((k) => k.display !== '' || k.label)
    .map((k) => (k.display ? `${k.display} ${k.label}` : k.label))
    .join('  ');
}

function capitalize(s) {
  const t = String(s || '');
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

module.exports = {
  rowKeys,
  globalKeys,
  keysFor,
  overlayKeys,
  resolveKey,
  tokenFromInk,
  footerText,
  fitFooter,
  helpSections,
  statusLegend,
  HELP_AREAS,
  fixStep,
  fixLabel,
};
