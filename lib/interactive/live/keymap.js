'use strict';

/**
 * Keys of the live view. One table feeds both the footer and the key handler:
 * `keysFor(row, ctx)` lists every key valid for the selected row, the footer
 * shows exactly that list, and `resolveKey` only accepts keys from it.
 * Row actions carry the row's `ref` ({ name|id, space, home }), so every
 * action runs against the project the row belongs to.
 */

const LIVE_HERDR = new Set(['running', 'shell']);

function entry(keys, label, action, opts = {}) {
  return {
    keys: Array.isArray(keys) ? keys : [keys],
    display: opts.display || (Array.isArray(keys) ? keys[0] : keys),
    label,
    action,
    confirm: opts.confirm || null,
    optional: Boolean(opts.optional),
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

function loopKeys(row) {
  const kind = row.status.kind;
  const detail = row.status.detail;
  const name = row.name;
  const ref = row.ref || { name, space: null, home: null };
  const keys = [];
  if (row.hasPhases) keys.push(entry('enter', row.expanded ? 'fold' : 'unfold', { type: 'toggle-fold' }));
  if (kind === 'waiting' && detail === 'approval') {
    keys.push(entry('a', 'approve', { type: 'loop', op: 'approve', name, ref }));
  }
  const fix = fixStep(row.loop);
  if (fix && fix.op !== 'approve') {
    keys.push(
      entry('f', fix.label, { type: 'fix', name, ref, fix }, fix.confirm ? { confirm: `${capitalize(fix.label)} for ${name}?` } : {})
    );
  }
  if (kind === 'running' || kind === 'starting') keys.push(entry('p', 'pause', { type: 'loop', op: 'pause', name, ref }));
  if (kind === 'paused') keys.push(entry('r', 'resume', { type: 'loop', op: 'resume', name, ref }));
  if ((kind === 'stopped' || (kind === 'waiting' && detail === 'needs help')) && !(fix && fix.op === 'resume-force')) {
    keys.push(
      entry('r', 'resume', { type: 'loop', op: 'resume', name, ref, force: true }, { confirm: `Start ${name} again?` })
    );
  }
  if (!['finished', 'failed', 'stopped'].includes(kind)) {
    keys.push(entry('x', 'stop', { type: 'loop', op: 'stop', name, ref }, { confirm: `Stop ${name}?` }));
  }
  if (kind === 'finished') {
    keys.push(
      entry('c', 'continue', { type: 'loop', op: 'continue', name, ref }, { confirm: `Continue ${name} with the new steps in its loop file?` })
    );
  }
  keys.push(entry('m', 'model', { type: 'open-model', name, ref }));
  keys.push(entry('L', 'limits', { type: 'open-limits', name, ref }, { optional: true }));
  keys.push(entry('l', 'log', { type: 'open-log', target: 'loop', name, ref }));
  keys.push(entry('M', 'making-of', { type: 'making-of', name, ref }, { optional: true }));
  return keys;
}

function phaseKeys(row) {
  const keys = [];
  const p = row.phase;
  const kind = row.loopStatus.kind;
  const ref = row.loopRef || { name: row.loopName, space: null, home: null };
  if (p.status === 'waiting' && kind === 'waiting' && row.loopStatus.detail === 'approval') {
    keys.push(entry('a', 'approve', { type: 'loop', op: 'approve', name: row.loopName, ref }));
  }
  if (p.status === 'failed' && !['running', 'starting'].includes(kind)) {
    keys.push(
      entry('t', 'try again', { type: 'loop', op: 'retry', name: row.loopName, ref, phaseId: p.id }, { confirm: `Try ${p.id} again?` })
    );
  }
  if (p.sessionId) keys.push(entry('l', 'log', {
      type: 'open-log',
      target: 'session',
      id: p.sessionId,
      title: p.id,
      ref: { id: p.sessionId, title: p.id, space: ref.space, home: ref.home },
    }));
  return keys;
}

function sessionKeys(row) {
  const s = row.session;
  const keys = [];
  const herdrLive = Boolean(s.herdr && LIVE_HERDR.has(s.herdr.runtime));
  const busy = Boolean(s.headlessRunning) || row.stateKey === 'working';
  const title = s.title || s.id;
  const ref = row.ref || { id: s.id, title, space: null, home: null };
  if (herdrLive) keys.push(entry('o', 'open in Herdr', { type: 'session', op: 'open', id: s.id, title, ref }));
  if (!herdrLive && !s.headlessRunning) {
    keys.push(entry('r', 'resume in Herdr', { type: 'session', op: 'resume', id: s.id, title, ref }, { confirm: `Resume ${title} in Herdr?` }));
  }
  if (!s.headlessRunning) keys.push(entry('s', 'send message', { type: 'open-input', purpose: 'send', id: s.id, title, ref }));
  if (busy || herdrLive || row.stateKey === 'waiting') {
    keys.push(entry('x', 'stop', { type: 'session', op: 'stop', id: s.id, title, ref }, { confirm: `Stop ${title}?` }));
  }
  keys.push(entry('l', 'log', { type: 'open-log', target: 'session', id: s.id, title, ref }));
  return keys;
}

/** Keys for the selected row (empty when nothing is selected). */
function rowKeys(row) {
  if (!row) return [];
  if (row.type === 'loop') return loopKeys(row);
  if (row.type === 'phase') return phaseKeys(row);
  if (row.type === 'session') return sessionKeys(row);
  return [];
}

/** Keys valid anywhere in the list. */
function globalKeys(ctx = {}) {
  const keys = [];
  if (ctx.rowCount > 0) keys.push(entry(['up', 'down', 'j', 'k'], 'move', { type: 'move' }, { display: '↑↓' }));
  if (ctx.needsYou > 0) keys.push(entry('!', 'next needing you', { type: 'next-needs-you' }));
  if (ctx.collectError) keys.push(entry('l', 'details', { type: 'open-log', target: 'error' }));
  keys.push(entry('n', 'new', { type: 'new' }));
  if (ctx.projectCount > 1) keys.push(entry('P', 'projects', { type: 'open-projects' }, { optional: true }));
  if (ctx.dashboardUrl) keys.push(entry('d', 'dashboard', { type: 'dashboard' }, { optional: true }));
  keys.push(entry('?', 'help', { type: 'open-help' }));
  keys.push(entry('q', 'quit', { type: 'quit' }));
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

/** Overlay keys (help, log, model, confirm, input, projects, limits). */
function overlayKeys(overlay) {
  if (!overlay) return [];
  switch (overlay.type) {
    case 'help':
      return [
        entry('b', 'bell on/off', { type: 'toggle-pref', pref: 'bell' }),
        entry('h', 'highlight on/off', { type: 'toggle-pref', pref: 'highlight' }),
        entry(['escape', '?', 'q'], 'close', { type: 'close' }, { display: 'esc' }),
      ];
    case 'log':
      return [
        entry(['escape', 'q'], 'back', { type: 'close' }, { display: 'esc' }),
        entry('F', 'follow on/off', { type: 'toggle-follow' }),
        entry(['up', 'down', 'pageup', 'pagedown'], 'scroll', { type: 'scroll' }, { display: '↑↓ PgUp PgDn' }),
        entry(['g', 'G'], 'top/bottom', { type: 'scroll-end' }, { display: 'g/G' }),
      ];
    case 'model':
      return [
        entry([], 'filter', { type: 'type' }, { display: 'type to' }),
        entry(['up', 'down'], 'move', { type: 'pick-move' }, { display: '↑↓' }),
        entry('enter', 'use', { type: 'pick' }),
        entry('escape', 'cancel', { type: 'close' }, { display: 'esc' }),
      ];
    case 'projects':
    case 'limits':
      return [
        entry(['up', 'down', 'j', 'k'], 'move', { type: 'pick-move' }, { display: '↑↓' }),
        entry('enter', overlay.type === 'projects' ? 'show' : 'change', { type: 'pick' }),
        entry(['escape', 'q'], 'cancel', { type: 'close' }, { display: 'esc' }),
      ];
    case 'confirm':
      return [
        entry(['y', 'enter'], 'yes', { type: 'confirm-yes' }),
        entry(['n', 'escape'], 'no', { type: 'close' }),
      ];
    case 'input':
      return [
        entry([], overlay.hint || 'type', { type: 'type' }, { display: '' }),
        entry('enter', 'save', { type: 'submit' }),
        entry('escape', 'cancel', { type: 'close' }, { display: 'esc' }),
      ];
    default:
      return [entry('escape', 'close', { type: 'close' }, { display: 'esc' })];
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
  fixStep,
  fixLabel,
};
