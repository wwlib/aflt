'use strict';

const { createKeyDispatcher } = require('./keys');

const HELP_TEXT = [
  'Keys: Tab cycles Fleet → Loops → Alerts → Wizard',
  '1–4 jump view · w = Wizard',
  'j/k or arrows move · Enter detail · Esc / Backspace back',
  'f follow log · o Herdr focus · n new run (n/N = confirm no when prompted)',
  'm send · r resume · x stop · y/Y confirm yes',
  'R refresh · a ack alert · A clear alerts',
  'b bell toggle · h highlight alerts · H alert count in status',
  'Wizard: see ? in Wizard view',
  '? help · q quit · Ctrl-C quit',
].join('\n');

/**
 * Thin blessed layer — receives render models and emits key actions only.
 */
function createUi(blessed, opts = {}) {
  const screen = blessed.screen({
    smartCSR: true,
    title: 'aflt interactive',
    fullUnicode: true,
    ...(opts.screenOptions || {}),
  });

  const header = blessed.box({
    parent: screen,
    top: 0,
    left: 0,
    width: '100%',
    height: 3,
    tags: true,
    style: { fg: 'white', bg: 'blue' },
  });

  const list = blessed.list({
    parent: screen,
    top: 3,
    left: 0,
    width: '100%',
    height: '100%-6',
    keys: false,
    vi: false,
    mouse: true,
    style: { selected: { bg: 'blue', fg: 'white' } },
  });

  const detail = blessed.box({
    parent: screen,
    top: 3,
    left: 0,
    width: '100%',
    height: '100%-6',
    hidden: true,
    scrollable: true,
    alwaysScroll: true,
    keys: false,
    vi: false,
    content: '',
    style: { fg: 'white', bg: 'black' },
  });

  const wizardStepsPane = blessed.box({
    parent: screen,
    top: 3,
    left: 0,
    width: '50%',
    height: '45%',
    hidden: true,
    border: 'line',
    label: ' Steps ',
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'white' },
  });

  const wizardDetailPane = blessed.box({
    parent: screen,
    top: 3,
    left: '50%',
    width: '50%',
    height: '45%',
    hidden: true,
    border: 'line',
    label: ' Detail ',
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'white' },
  });

  const wizardOutput = blessed.box({
    parent: screen,
    top: '48%',
    left: 0,
    width: '100%',
    height: '100%-9',
    hidden: true,
    border: 'line',
    label: ' Output ',
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'cyan' },
  });

  const wizardVarsMain = blessed.box({
    parent: screen,
    top: 3,
    left: 0,
    width: '42%',
    height: '42%',
    hidden: true,
    border: 'line',
    label: ' Variables ',
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'white' },
  });

  const wizardVarsPick = blessed.box({
    parent: screen,
    top: 3,
    left: '50%',
    width: '50%',
    height: '42%',
    hidden: true,
    border: 'line',
    label: ' Pick ',
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'white' },
  });

  const wizardVarsPreview = blessed.box({
    parent: screen,
    top: '45%',
    left: 0,
    width: '100%',
    height: '100%-9',
    hidden: true,
    border: 'line',
    label: ' Resolved preview ',
    scrollable: true,
    alwaysScroll: true,
    content: '',
    style: { fg: 'gray' },
  });

  const status = blessed.box({
    parent: screen,
    bottom: 0,
    left: 0,
    width: '100%',
    height: 3,
    tags: true,
    style: { fg: 'black', bg: 'white' },
  });

  const help = blessed.box({
    parent: screen,
    top: 'center',
    left: 'center',
    width: '80%',
    height: '80%',
    hidden: true,
    border: 'line',
    label: ' Help ',
    scrollable: true,
    content: HELP_TEXT,
    keys: false,
  });

  const toast = blessed.message({
    parent: screen,
    top: 'center',
    left: 'center',
    width: '70%',
    height: 7,
    hidden: true,
    border: 'line',
    tags: true,
  });

  function showToast(text, ms = 2500) {
    toast.display(String(text || ''), ms, () => {});
  }

  let renderContext = {
    view: 'fleet',
    mode: 'list',
    wizardPhase: null,
    textCapture: false,
    pendingConfirm: false,
    helpOpen: false,
  };

  const emit = (name, data) => {
    if (name === 'toggle-help') {
      if (help.hidden) help.show();
      else help.hide();
      renderContext.helpOpen = !help.hidden;
      screen.render();
      return;
    }
    if (name === 'close-help') {
      help.hide();
      renderContext.helpOpen = false;
      screen.render();
      return;
    }
    if (opts.onAction) opts.onAction(name, data);
    else if (name === 'quit' && opts.onQuit) opts.onQuit();
  };

  const dispatcher = createKeyDispatcher({
    getContext: () => ({
      ...renderContext,
      helpOpen: !help.hidden,
    }),
    emit,
  });

  function render(model) {
    renderContext = {
      view: model.view || 'fleet',
      mode: model.mode,
      wizardPhase: model.wizardPhase,
      textCapture: Boolean(model.wizardCaptureText),
      pendingConfirm: Boolean(model.pendingConfirm),
      helpOpen: !help.hidden,
    };
    help.setContent(
      model.wizardHelp ? model.wizardHelp + '\n\n---\n' + HELP_TEXT : HELP_TEXT
    );
    header.setContent(` {bold}aflt{/bold} interactive ${model.headerRight || ''}`);
    status.setContent(` ${model.statusBar || ''} `);
    wizardStepsPane.hide();
    wizardDetailPane.hide();
    wizardOutput.hide();
    wizardVarsMain.hide();
    wizardVarsPick.hide();
    wizardVarsPreview.hide();
    if (model.mode === 'wizard-vars') {
      list.hide();
      detail.hide();
      wizardVarsMain.show();
      wizardVarsPick.show();
      wizardVarsPreview.show();
      wizardVarsMain.setContent(model.wizardVarsMain || '');
      const pickLabel = model.wizardVarsPickLabel ? ` ${model.wizardVarsPickLabel} ` : ' Field ';
      wizardVarsPick.setLabel(pickLabel);
      wizardVarsPick.setContent(model.wizardVarsPick || '(select a field)');
      wizardVarsPreview.setContent(model.wizardVarsPreview || '');
      if (model.wizardSubMode === 'fields' || model.wizardSubMode === 'edit') {
        wizardVarsMain.width = '100%';
        wizardVarsMain.height = '58%';
        wizardVarsPreview.top = '61%';
        wizardVarsPick.hide();
      } else {
        wizardVarsMain.width = '50%';
        wizardVarsMain.height = '42%';
        wizardVarsPreview.top = '45%';
        wizardVarsPick.show();
      }
    } else if (model.mode === 'wizard-steps') {
      list.hide();
      detail.hide();
      wizardStepsPane.show();
      wizardDetailPane.show();
      wizardOutput.show();
      const bandRows = /^\d+$/.test(String(model.wizardBandHeight || ''))
        ? parseInt(model.wizardBandHeight, 10)
        : null;
      const bandH = bandRows != null ? bandRows : '45%';
      wizardStepsPane.height = bandH;
      wizardDetailPane.height = bandH;
      wizardStepsPane.width = model.wizardStepsWidth || '50%';
      wizardDetailPane.width = model.wizardDetailWidth || '50%';
      wizardDetailPane.left = model.wizardStepsWidth || '50%';
      if (bandRows != null) {
        // blessed has no calc(): place Output directly under the numeric band (header is 3 rows).
        wizardOutput.top = 3 + bandRows;
        wizardOutput.height = Math.max(4, (screen.height || 40) - 6 - bandRows);
      } else {
        wizardOutput.top = '48%';
        wizardOutput.height = '100%-9';
      }
      wizardStepsPane.setContent((model.listItems || []).join('\n'));
      wizardDetailPane.setLabel(model.wizardDetailLabel || ' Detail ');
      wizardDetailPane.setContent(model.detailContent || '');
      wizardOutput.setContent(model.outputContent || '');
      wizardOutput.setScrollPerc(model.outputFollow ? 0 : 0);
      wizardOutput.setLabel(` Output ${model.outputMeta || ''} `);
    } else if (model.mode === 'detail') {
      list.hide();
      detail.show();
      detail.setContent(model.detailContent || '');
      detail.setScrollPerc(model.detailScroll || 0);
    } else {
      detail.hide();
      list.show();
      list.setItems(model.listItems || []);
      if (model.selectedIndex != null && model.selectedIndex >= 0) {
        list.select(model.selectedIndex);
      }
    }
    screen.render();
    if (model.ringBell && model.prefs && model.prefs.bell) {
      try {
        screen.terminalBell();
      } catch (_) {
        /* ignore */
      }
    }
  }

  screen.on('keypress', (ch, key) => {
    dispatcher.dispatch(ch, key);
  });

  let destroyed = false;

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    try {
      screen.destroy();
    } catch (_) {
      /* ignore */
    }
  }

  function dispatchKey(ch, key) {
    dispatcher.dispatch(ch, key);
  }

  return {
    screen,
    render,
    showToast,
    destroy,
    dispatchKey,
    list,
    detail,
    dispatcher,
    wizardOutput,
    wizardDetailPane,
    wizardStepsPane,
  };
}

module.exports = {
  createUi,
  HELP_TEXT,
};