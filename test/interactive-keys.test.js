'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');

const { normalizeKey, createKeyDispatcher, VIEW_ORDER } = require('../lib/interactive/keys');
const { composeStatusExtra, loopRowIndex } = require('../lib/interactive/index');
const { parseInteractiveArgv } = require('../lib/interactive/args');
const { loadBlessed } = require('../lib/interactive/blessed-load');
const { createUi } = require('../lib/interactive/ui');
const { statusBarText } = require('../lib/interactive/viewmodel');

function recordDispatcher(ctxFn) {
  const actions = [];
  const { dispatch } = createKeyDispatcher({
    getContext: ctxFn,
    emit: (name, data) => actions.push({ name, data }),
  });
  return { dispatch, actions };
}

function keyObj(name, extra = {}) {
  return { name, full: name, ...extra };
}

describe('normalizeKey', () => {
  it('preserves uppercase letters via shift', () => {
    assert.equal(normalizeKey('R', keyObj('r', { shift: true })), 'R');
    assert.equal(normalizeKey('A', keyObj('a', { shift: true })), 'A');
    assert.equal(normalizeKey('N', keyObj('n', { shift: true })), 'N');
  });

  it('maps navigation and control keys', () => {
    assert.equal(normalizeKey('', keyObj('enter')), 'enter');
    assert.equal(normalizeKey('\x7f', keyObj('backspace')), 'backspace');
    assert.equal(normalizeKey('', keyObj('C-c', { ctrl: true, name: 'c' })), 'C-c');
    assert.equal(normalizeKey('', keyObj('space')), ' ');
  });
});

describe('key dispatcher (fleet)', () => {
  it('uppercase action keys', () => {
    const base = {
      view: 'fleet',
      mode: 'list',
      textCapture: false,
      pendingConfirm: false,
      helpOpen: false,
    };
    let ctx = { ...base };
    const { dispatch, actions } = recordDispatcher(() => ctx);

    dispatch('R', keyObj('r', { shift: true }));
    assert.equal(actions.pop().name, 'refresh');

    actions.length = 0;
    dispatch('A', keyObj('a', { shift: true }));
    assert.equal(actions.pop().name, 'clear-alerts');

    actions.length = 0;
    dispatch('H', keyObj('h', { shift: true }));
    assert.deepEqual(actions.pop(), { name: 'toggle-pref', data: { key: 'showAlertCount' } });

    actions.length = 0;
    ctx = { ...base, pendingConfirm: true };
    dispatch('N', keyObj('n', { shift: true }));
    assert.deepEqual(actions.pop(), { name: 'confirm', data: { yes: false } });

    actions.length = 0;
    ctx = { ...base, pendingConfirm: true };
    dispatch('', keyObj('n'));
    assert.deepEqual(actions.pop(), { name: 'confirm', data: { yes: false } });
  });

  it('Tab cycles fleet → loops → alerts → fleet (no Wizard tab)', () => {
    assert.deepEqual(VIEW_ORDER, ['fleet', 'loops', 'alerts']);
    let view = 'fleet';
    const views = [];
    const d = createKeyDispatcher({
      getContext: () => ({ view, pendingConfirm: false, helpOpen: false }),
      emit: (name) => {
        if (name === 'view-cycle') {
          view = VIEW_ORDER[(VIEW_ORDER.indexOf(view) + 1) % VIEW_ORDER.length];
          views.push(view);
        }
      },
    });
    for (let i = 0; i < 3; i += 1) d.dispatch('\t', keyObj('tab'));
    assert.deepEqual(views, ['loops', 'alerts', 'fleet']);
  });

  it('n, w and 4 start something new; n still means no in a confirm', () => {
    let ctx = { view: 'fleet', mode: 'list', pendingConfirm: false, helpOpen: false };
    const { dispatch, actions } = recordDispatcher(() => ctx);
    for (const k of ['n', 'w', '4']) {
      actions.length = 0;
      dispatch(k, keyObj(k));
      assert.deepEqual(actions, [{ name: 'new-loop', data: {} }], k);
    }
    ctx = { ...ctx, view: 'loops' };
    actions.length = 0;
    dispatch('n', keyObj('n'));
    assert.deepEqual(actions, [{ name: 'new-loop', data: {} }]);
    ctx = { ...ctx, pendingConfirm: true };
    actions.length = 0;
    dispatch('n', keyObj('n'));
    assert.deepEqual(actions, [{ name: 'confirm', data: { yes: false } }]);
  });
});

describe('status bar messages stay visible', () => {
  it('a flash is never hidden by other status text', () => {
    assert.equal(composeStatusExtra({ flash: 'model: bad id' }), 'model: bad id');
    const both = composeStatusExtra({ extra: 'step 2', flash: 'model: bad id' });
    assert.match(both, /step 2/);
    assert.match(both, /model: bad id/);
    const confirm = composeStatusExtra({ flash: 'Stopped x', pendingConfirm: { preview: 'Stop "y"' } });
    assert.match(confirm, /Stopped x/);
    assert.match(confirm, /Stop "y" — y confirm/);
    assert.equal(composeStatusExtra({}), '');
  });
});

describe('--view loops --select NAME', () => {
  it('parses --select only for the terminal UI', () => {
    const a = parseInteractiveArgv(['--interactive', '--view', 'loops', '--select', 'demo']);
    assert.equal(a.interactive, true);
    assert.equal(a.view, 'loops');
    assert.equal(a.select, 'demo');
    assert.deepEqual(a.argv, []);
    const b = parseInteractiveArgv(['--select=demo', '--interactive']);
    assert.equal(b.select, 'demo');
    const c = parseInteractiveArgv(['loop', 'status', '--select', 'demo']);
    assert.equal(c.select, null);
    assert.deepEqual(c.argv, ['loop', 'status', '--select', 'demo']);
  });

  it('finds the loop row by name', () => {
    const rows = [{ name: 'a' }, { name: 'demo' }];
    assert.equal(loopRowIndex(rows, 'demo'), 1);
    assert.equal(loopRowIndex(rows, 'nope'), -1);
    assert.equal(loopRowIndex(rows, null), -1);
  });
});

describe('showAlertCount hides alerts in status bar', () => {
  it('omits alerts:N when showAlertCount is false', () => {
    const on = statusBarText({ prefs: { showAlertCount: true }, alertCount: 3, view: 'fleet' });
    assert.match(on, /alerts:3/);
    const off = statusBarText({ prefs: { showAlertCount: false }, alertCount: 3, view: 'fleet' });
    assert.doesNotMatch(off, /alerts:/);
  });
});

const blessed = loadBlessed();
const blessedDescribe = blessed ? describe : describe.skip;

function makeBlessedStreams() {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = true;
  output.isTTY = true;
  output.columns = 120;
  output.rows = 40;
  input.setRawMode = () => {};
  return { input, output };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

blessedDescribe('blessed UI keypress integration', () => {
  /** @type {ReturnType<typeof createUi>[]} */
  const uis = [];

  after(() => {
    for (const ui of uis) ui.destroy();
  });

  it('R refresh and Tab view-cycle', async () => {
    const actions = [];
    const { input, output } = makeBlessedStreams();
    const ui = createUi(blessed, {
      screenOptions: { input, output, terminal: 'xterm-256color', smartCSR: false },
      onAction: (name, data) => actions.push({ name, data }),
    });
    uis.push(ui);
    ui.render({
      view: 'fleet',
      mode: 'list',
      listItems: ['a'],
      statusBar: 'test',
      prefs: {},
    });

    input.write('R');
    await sleep(50);
    const refreshes = actions.filter((a) => a.name === 'refresh');
    assert.equal(refreshes.length, 1);

    actions.length = 0;
    input.write('\t');
    await sleep(50);
    assert.ok(actions.some((a) => a.name === 'view-cycle'));
  });

  it('a physical Enter (CR) dispatches exactly one enter action', async () => {
    const actions = [];
    const { input, output } = makeBlessedStreams();
    const ui = createUi(blessed, {
      screenOptions: { input, output, terminal: 'xterm-256color', smartCSR: false },
      onAction: (name, data) => actions.push({ name, data }),
    });
    uis.push(ui);
    ui.render({
      view: 'fleet',
      mode: 'list',
      listItems: ['a'],
      statusBar: 'test',
      prefs: {},
    });
    input.write('\r');
    await sleep(60);
    const enters = actions.filter((a) => a.name === 'enter');
    assert.equal(enters.length, 1);
    assert.equal(actions.length, 1);
  });

  it('pending confirm N via shift+n', async () => {
    const actions = [];
    const { input, output } = makeBlessedStreams();
    const ui = createUi(blessed, {
      screenOptions: { input, output, terminal: 'xterm-256color', smartCSR: false },
      onAction: (name, data) => actions.push({ name, data }),
    });
    uis.push(ui);
    ui.render({
      view: 'fleet',
      mode: 'list',
      pendingConfirm: true,
      listItems: ['a'],
      statusBar: 'confirm',
      prefs: {},
    });

    input.write('N');
    await sleep(50);
    assert.ok(actions.some((a) => a.name === 'confirm' && a.data.yes === false));
  });
});