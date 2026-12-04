'use strict';

const HELP_TEXT = [
  'Keys: Tab/1 Fleet · 2 Loops · 3 Alerts · 4/w Wizard',
  'j/k or arrows move · Enter detail · Esc back',
  'f follow log · o Herdr focus · n new run',
  'm send · r resume · x stop · y/n confirm',
  'R refresh · a ack alert · A clear alerts',
  'b bell toggle · h highlight toggle',
  'Wizard picker: j/k Enter · q quit',
  'Wizard vars: j/k Space/t bool · / e model text · r continue',
  'Wizard steps: j/k r run · s skip · e edit cmd · f output follow · x cancel',
  'Wizard review: Space checklist · v file · y override · choice: j/k Enter',
  '? help shows wizard keys in Wizard view · q / Ctrl-C quit',
].join('\n');

/**
 * Thin blessed layer — receives render models and emits key actions only.
 */
function createUi(blessed, opts = {}) {
  const screen = blessed.screen({
    smartCSR: true,
    title: 'aflt interactive',
    fullUnicode: true,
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
    keys: true,
    vi: true,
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
    keys: true,
    vi: true,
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
    left: '42%',
    width: '58%',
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
    keys: true,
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

  let wizardCaptureText = false;

  function render(model) {
    wizardCaptureText = Boolean(model.wizardCaptureText);
    header.setContent(` {bold}aflt{/bold} interactive ${model.headerRight || ''}`);
  if (model.wizardHelp && help.hidden === false) {
    help.setContent(model.wizardHelp + '\n\n---\n' + HELP_TEXT);
  } else if (model.wizardHelp) {
    help.setContent(model.wizardHelp + '\n\n---\n' + HELP_TEXT);
  }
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
        wizardVarsMain.width = '42%';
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
      wizardStepsPane.setContent((model.listItems || []).join('\n'));
      wizardDetailPane.setContent(model.detailContent || '');
      wizardOutput.setContent(model.outputContent || '');
      if (model.outputFollow) wizardOutput.setScrollPerc(100);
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
      if (model.highlightIndex != null && model.prefs && model.prefs.highlightAlerts) {
        // Blessed list style per-row is limited; prefix markers carry highlight.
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

  screen.key(['C-c'], () => {
    if (opts.onAction) emit('quit', { sig: 'SIGINT' });
    else if (opts.onQuit) opts.onQuit();
  });
  screen.key(['q'], () => {
    if (opts.onAction) emit('quit', {});
    else if (opts.onQuit) opts.onQuit();
  });

  screen.key(['?', 'f1'], () => {
    help.toggle();
    screen.render();
  });
  help.key(['escape', 'q', '?'], () => {
    help.hide();
    screen.render();
  });

  const emit = (name, data) => {
    if (opts.onAction) opts.onAction(name, data);
  };

  list.on('select', (item, index) => emit('select', { index, text: item.getText() }));
  screen.key(['enter'], () => {
    if (detail.visible) return;
    emit('enter', { index: list.selected });
  });
  screen.key(['escape', 'backspace'], () => emit('back', {}));
  screen.key(['tab', '1'], () => emit('view', { view: 'fleet' }));
  screen.key(['2'], () => emit('view', { view: 'loops' }));
  screen.key(['3'], () => emit('view', { view: 'alerts' }));
  screen.key(['4', 'w'], () => emit('view', { view: 'wizard' }));
  screen.key(['j', 'down'], () => emit('move', { delta: 1 }));
  screen.key(['k', 'up'], () => emit('move', { delta: -1 }));
  screen.key(['f'], () => emit('toggle-follow', {}));
  screen.key(['a'], () => emit('ack-alert', {}));
  screen.key(['A'], () => emit('clear-alerts', {}));
  screen.key(['b'], () => emit('toggle-pref', { key: 'bell' }));
  screen.key(['h'], () => emit('toggle-pref', { key: 'highlightAlerts' }));
  screen.key(['H'], () => emit('toggle-pref', { key: 'showAlertCount' }));
  screen.key(['o'], () => emit('open-herdr', {}));
  screen.key(['n'], () => emit('new-run', {}));
  screen.key(['N'], () => emit('confirm', { yes: false }));
  screen.key(['m'], () => emit('send', {}));
  screen.key(['r'], () => emit('resume', {}));
  screen.key(['x'], () => emit('stop', {}));
  screen.key(['y'], () => emit('confirm', { yes: true }));
  screen.key(['Y'], () => emit('confirm', { yes: true }));
  screen.key(['R'], () => emit('refresh', {}));
  screen.key(['slash'], () => emit('wizard-char', { ch: '/' }));
  screen.key(['space'], () => emit('wizard-char', { ch: ' ', space: true }));
  screen.on('keypress', (ch, key) => {
    if (!wizardCaptureText || !opts.onAction) return;
    if (key.ctrl || key.meta || key.name === 'enter' || key.name === 'escape') return;
    if (key.name === 'backspace') {
      emit('wizard-char', { ch: 'backspace' });
      return;
    }
    if (ch && ch.length === 1) emit('wizard-char', { ch });
  });

  function destroy() {
    try {
      screen.destroy();
    } catch (_) {
      /* ignore */
    }
  }

  return { screen, render, showToast, destroy, list, detail };
}

module.exports = {
  createUi,
  HELP_TEXT,
};