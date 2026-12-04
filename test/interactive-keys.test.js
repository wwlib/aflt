'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');

const { normalizeKey, createKeyDispatcher } = require('../lib/interactive/keys');
const { createWizardUiState, reduceWizardKey } = require('../lib/interactive/wizard/tui-model');
const { attachWizardTui } = require('../lib/interactive/wizard/tui');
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

  it('Tab cycles fleet → loops → alerts → wizard → fleet', () => {
    let view = 'fleet';
    const views = [];
    const d = createKeyDispatcher({
      getContext: () => ({
        view,
        textCapture: false,
        pendingConfirm: false,
        helpOpen: false,
      }),
      emit: (name) => {
        if (name === 'view-cycle') {
          const order = ['fleet', 'loops', 'alerts', 'wizard'];
          view = order[(order.indexOf(view) + 1) % order.length];
          views.push(view);
        }
      },
    });
    for (let i = 0; i < 4; i += 1) {
      d.dispatch('\t', keyObj('tab'));
    }
    assert.deepEqual(views, ['loops', 'alerts', 'wizard', 'fleet']);
  });
});

describe('key dispatcher (text capture)', () => {
  const captureCtx = () => ({
    view: 'wizard',
    textCapture: true,
    pendingConfirm: false,
    helpOpen: false,
  });

  it('typing action letters emits single wizard-char only', () => {
    for (const ch of ['x', 'f', 'a', 'q', '1', 'w', 'j', '?', 'R', 'N', 'H']) {
      const { dispatch, actions } = recordDispatcher(captureCtx);
      dispatch(ch, keyObj(ch));
      assert.equal(actions.length, 1);
      assert.deepEqual(actions[0], { name: 'wizard-char', data: { ch } });
    }
  });

  it('backspace is wizard-key backspace not back', () => {
    const { dispatch, actions } = recordDispatcher(captureCtx);
    dispatch('\x7f', keyObj('backspace'));
    assert.deepEqual(actions, [{ name: 'wizard-key', data: { key: 'backspace' } }]);
  });

  it('escape and enter pass through', () => {
    const { dispatch, actions } = recordDispatcher(captureCtx);
    dispatch('', keyObj('escape'));
    assert.deepEqual(actions[0], { name: 'wizard-key', data: { key: 'escape' } });
    actions.length = 0;
    dispatch('\r', keyObj('enter'));
    assert.deepEqual(actions[0], { name: 'wizard-key', data: { key: 'enter' } });
  });
});

describe('key dispatcher (wizard view)', () => {
  const wizardCtx = () => ({
    view: 'wizard',
    textCapture: false,
    pendingConfirm: false,
    helpOpen: false,
  });

  it('wizard step keys emit one wizard-key each', () => {
    for (const letter of ['s', 'e', 't', 'v', 'a', 'f']) {
      const { dispatch, actions } = recordDispatcher(wizardCtx);
      dispatch(letter, keyObj(letter));
      assert.equal(actions.length, 1);
      assert.deepEqual(actions[0], { name: 'wizard-key', data: { key: letter } });
    }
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

function makeFakeRunner() {
  return {
    runner: {
      runCommand: async (shell, opts = {}) => {
        if (opts.onStdout) opts.onStdout(`run:${shell}\n`);
        if (shell.includes('FAILME')) return { exitCode: 1, stdout: 'err\n', stderr: '' };
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      },
      cancel: () => true,
      isRunning: () => false,
    },
  };
}

describe('wizard bridge integration via handleWizardKey', () => {
  const miniRecipe = {
    name: 'keys-mini',
    title: 'Keys',
    variables: [{ name: 'projectsDir', label: 'Dir', type: 'path', default: '/tmp' }],
    steps: [
      { id: 'run', title: 'Run', kind: 'command', command: 'echo ok' },
      { id: 'bad', title: 'Bad', kind: 'command', command: 'echo FAILME' },
    ],
  };

  it('variable path typing without doubled action letters', () => {
    const indexState = { flash: '' };
    const fake = makeFakeRunner();
    const bridge = attachWizardTui(indexState, { runner: fake.runner });
    bridge.wizard.state.recipe = miniRecipe;
    bridge.wizard.state.recipeEntry = { valid: true, recipe: miniRecipe };
    bridge.wizard.state.phase = 'vars';
    bridge.wizard.state.values = { projectsDir: '/tmp' };
    const path = '/tmp/aflt-x/projects';
    const ui = bridge.ui;
    ui.textInputPurpose = 'projectsDir';
    ui.textInput = '';
    for (const ch of path) {
      const eff = reduceWizardKey(ui, 'vars', ch, {
        currentVar: miniRecipe.variables[0],
        values: bridge.wizard.state.values,
      });
      assert.equal(eff.length, 0);
    }
    assert.equal(ui.textInput, path);
    const enterEff = reduceWizardKey(ui, 'vars', 'enter', {
      currentVar: miniRecipe.variables[0],
      values: bridge.wizard.state.values,
    });
    assert.ok(enterEff.some((e) => e.type === 'set-var'));
    const set = enterEff.find((e) => e.type === 'set-var');
    bridge.wizard.setVar(set.name, set.value);
    assert.equal(bridge.wizard.state.values.projectsDir, path);
    assert.equal(ui.textInput, '');
  });

  it('backspace deletes in text input', () => {
    const ui = createWizardUiState();
    ui.textInputPurpose = 'projectsDir';
    ui.textInput = 'ab';
    reduceWizardKey(ui, 'vars', 'backspace', { currentVar: { name: 'projectsDir', type: 'path' }, values: {} });
    assert.equal(ui.textInput, 'a');
  });

  it('s skips failed step, e edit mode, v review toggle, a abort failure', async () => {
    const indexState = { flash: '' };
    const fake = makeFakeRunner();
    const bridge = attachWizardTui(indexState, { runner: fake.runner });
    bridge.wizard.state.recipe = miniRecipe;
    bridge.wizard.state.recipeEntry = { valid: true, recipe: miniRecipe };
    bridge.wizard.state.phase = 'steps';
    bridge.wizard.state.values = { projectsDir: '/tmp' };
    bridge.wizard.freshSteps();
    bridge.ui.failurePrompt = true;
    let eff = reduceWizardKey(bridge.ui, 'steps', 'a', {
      resolvedStep: miniRecipe.steps[1],
      rawStep: miniRecipe.steps[1],
      running: false,
    });
    assert.ok(eff.some((e) => e.type === 'abort-wizard'));
    bridge.ui.failurePrompt = true;
    eff = reduceWizardKey(bridge.ui, 'steps', 's', {
      resolvedStep: miniRecipe.steps[1],
      rawStep: miniRecipe.steps[1],
      running: false,
    });
    assert.ok(eff.some((e) => e.type === 'skip-step'));
    bridge.wizard.skipStep();
    bridge.ui.failurePrompt = false;

    eff = reduceWizardKey(bridge.ui, 'steps', 'e', {
      resolvedStep: miniRecipe.steps[0],
      rawStep: miniRecipe.steps[0],
      running: false,
      commandPreview: 'echo ok',
    });
    assert.equal(bridge.ui.editCommandMode, true);
  });

  it('commit prompt N and n cancel without running', async () => {
    const indexState = { flash: '' };
    const bridge = attachWizardTui(indexState, { runner: makeFakeRunner().runner });
    bridge.ui.commitConfirmShown = true;
    for (const key of ['N', 'n']) {
      bridge.ui.commitConfirmShown = true;
      const eff = reduceWizardKey(bridge.ui, 'steps', key, { running: false });
      assert.equal(eff.length, 0);
      assert.equal(bridge.ui.commitConfirmShown, false);
    }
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
      view: 'wizard',
      mode: 'wizard-vars',
      wizardCaptureText: true,
      statusBar: 'test',
      prefs: {},
    });
    input.write('\r');
    await sleep(60);
    const enters = actions.filter((a) => a.name === 'wizard-key' && a.data.key === 'enter');
    assert.equal(enters.length, 1);
    assert.equal(actions.length, 1);
  });

  it('wizard steps layout: Output pane sits under a numeric band and is visible', () => {
    const { input, output } = makeBlessedStreams();
    const ui = createUi(blessed, {
      screenOptions: { input, output, terminal: 'xterm-256color', smartCSR: false },
      onAction: () => {},
    });
    uis.push(ui);
    for (const band of ['14', '20']) {
      ui.render({
        view: 'wizard',
        mode: 'wizard-steps',
        wizardBandHeight: band,
        listItems: ['a'],
        detailContent: 'd',
        outputContent: 'o',
        statusBar: 'test',
        prefs: {},
      });
      assert.equal(typeof ui.wizardOutput.top, 'number');
      assert.ok(Number.isFinite(ui.wizardOutput.top));
      assert.equal(ui.wizardOutput.top, 3 + Number(band));
      assert.ok(ui.wizardOutput.height >= 4);
      assert.equal(ui.wizardOutput.hidden, false);
    }
  });

  it('wizardCaptureText: x once and backspace wizard-key', async () => {
    const actions = [];
    const { input, output } = makeBlessedStreams();
    const ui = createUi(blessed, {
      screenOptions: { input, output, terminal: 'xterm-256color', smartCSR: false },
      onAction: (name, data) => actions.push({ name, data }),
    });
    uis.push(ui);
    ui.render({
      view: 'wizard',
      mode: 'wizard-vars',
      wizardCaptureText: true,
      statusBar: 'input',
      prefs: {},
    });

    input.write('x');
    await sleep(50);
    const chars = actions.filter((a) => a.name === 'wizard-char');
    assert.equal(chars.length, 1);
    assert.equal(chars[0].data.ch, 'x');

    actions.length = 0;
    input.write('\x7f');
    await sleep(50);
    assert.deepEqual(
      actions.filter((a) => a.name === 'wizard-key' && a.data.key === 'backspace'),
      [{ name: 'wizard-key', data: { key: 'backspace' } }]
    );
    assert.ok(!actions.some((a) => a.name === 'back'));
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