'use strict';

const { createKeyDispatcher } = require('./keys');

const HELP_TEXT = [
  'Keys: Tab cycles Fleet → Loops → Alerts · 1–3 jump view',
  'j/k or arrows move · Enter detail · Esc / Backspace back',
  'n start something new (a loop from a recipe, or a one-off task)',
  'f follow log · o Herdr focus · m send · r resume · x stop',
  'y/Y confirm yes · n/N confirm no when asked',
  'R refresh · a ack alert · A clear alerts',
  'b bell toggle · h highlight alerts · H alert count in status',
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
      pendingConfirm: Boolean(model.pendingConfirm),
      helpOpen: !help.hidden,
    };
    header.setContent(` {bold}aflt{/bold} interactive ${model.headerRight || ''}`);
    status.setContent(` ${model.statusBar || ''} `);
    if (model.mode === 'detail') {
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
  };
}

module.exports = {
  createUi,
  HELP_TEXT,
};