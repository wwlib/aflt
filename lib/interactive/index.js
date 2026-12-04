'use strict';

const fs = require('fs');
const { execSync } = require('child_process');
const os = require('os');
const registry = require('../registry');
const runHistory = require('../run-history');
const { currentSpaceName } = require('../util');
const { loadBlessed, missingBlessedMessage } = require('./blessed-load');
const { SnapshotCollector } = require('./collector');
const {
  detectAlerts,
  acknowledgeAlert,
  clearAllAlerts,
} = require('./alerts');
const {
  fleetRows,
  loopRows,
  statusBarText,
  sessionDetailModel,
} = require('./viewmodel');
const { tailForSession } = require('./logtail');
const { createUi } = require('./ui');
const { VIEW_ORDER } = require('./keys');
const actions = require('./actions');

const REFRESH_MS = 3000;

function requireTty() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }
  return true;
}

function ttyErrorMessage() {
  return 'aflt --interactive requires a TTY (stdin and stdout)\n';
}

function promptFromEditor(initial) {
  const ed = process.env.EDITOR || process.env.VISUAL || 'vi';
  const tmp = require('path').join(os.tmpdir(), `aflt-prompt-${process.pid}.txt`);
  fs.writeFileSync(tmp, initial || '', 'utf8');
  try {
    execSync(`${ed} ${JSON.stringify(tmp)}`, { stdio: 'inherit' });
    return fs.readFileSync(tmp, 'utf8').trim();
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* ignore */
    }
  }
}

async function run(opts = {}) {
  const initialView = opts.initialView || 'fleet';
  if (!requireTty()) {
    process.stderr.write(ttyErrorMessage());
    process.exitCode = 1;
    return;
  }
  const blessed = loadBlessed();
  if (!blessed) {
    process.stderr.write(missingBlessedMessage());
    process.exitCode = 1;
    return;
  }

  const state = {
    view: initialView === 'wizard' ? 'wizard' : 'fleet',
    selected: 0,
    mode: 'list',
    snapshot: null,
    prevSnapshot: null,
    acknowledged: new Set(),
    alerts: [],
    prefs: { bell: true, highlightAlerts: true, showAlertCount: true },
    tailState: {},
    lastExchange: null,
    pendingConfirm: null,
    form: null,
    flash: '',
    ringBell: false,
  };

  let quitting = false;
  const collector = new SnapshotCollector({
    env: process.env,
    onUpdate: () => schedulePaint(),
  });

  let paintTimer = null;
  function schedulePaint() {
    if (paintTimer) return;
    paintTimer = setImmediate(() => {
      paintTimer = null;
      if (!quitting) paint();
    });
  }

  const ui = createUi(blessed, {
    onQuit: () => shutdown(0),
    onAction: handleAction,
  });

  const { attachWizardTui } = require('./wizard/tui');
  const wizardBridge = attachWizardTui(state, {
    schedulePaint: () => schedulePaint(),
    suspendUi: async () => {
      try {
        ui.screen.leave();
      } catch (_) {
        /* ignore */
      }
    },
    resumeUi: async () => {
      try {
        ui.screen.resume();
      } catch (_) {
        /* ignore */
      }
    },
  });

  function shutdown(code = 0) {
    if (quitting) return;
    quitting = true;
    if (paintTimer) clearImmediate(paintTimer);
    try {
      wizardBridge.wizard.cancelRun();
    } catch (_) {
      /* ignore */
    }
    collector.terminate();
    ui.destroy();
    process.exit(code);
  }

  const refreshTimer = setInterval(() => {
    if (!quitting) collector.requestCollect();
  }, REFRESH_MS);

  collector.requestCollect();

  function routeWizardKey(key) {
    void Promise.resolve(wizardBridge.handleWizardKey(key)).then(() => schedulePaint());
  }

  function handleAction(name, data) {
    if (name === 'quit') {
      if (state.view === 'wizard' && wizardBridge.wizard.state.phase !== 'picker') {
        wizardBridge.handleWizardAction('wizard-quit', data);
        schedulePaint();
        return;
      }
      shutdown(data && data.sig === 'SIGINT' ? 130 : 0);
      return;
    }
    if (state.pendingConfirm && state.view !== 'wizard') {
      if (name === 'confirm') {
        if (data && data.yes) void runPendingConfirm();
        else state.pendingConfirm = null;
        schedulePaint();
        return;
      }
      if (name === 'back') {
        state.pendingConfirm = null;
        schedulePaint();
        return;
      }
    }
    if (name === 'confirm' && data && data.yes === false) {
      if (state.pendingConfirm) {
        state.pendingConfirm = null;
        schedulePaint();
      }
      return;
    }
    if (name === 'view-cycle') {
      const i = VIEW_ORDER.indexOf(state.view);
      const next = VIEW_ORDER[(i + 1 + VIEW_ORDER.length) % VIEW_ORDER.length];
      state.view = next;
      state.selected = 0;
      state.mode = 'list';
      if (next === 'wizard') wizardBridge.wizard.state.phase = 'picker';
      schedulePaint();
      return;
    }
    if (name === 'view') {
      state.view = data.view;
      state.selected = 0;
      state.mode = 'list';
      if (data.view === 'wizard') wizardBridge.wizard.state.phase = 'picker';
      schedulePaint();
      return;
    }
    if (name === 'wizard-key' || name === 'wizard-char') {
      if (state.view === 'wizard') {
        routeWizardKey(name === 'wizard-char' ? data.ch : data.key);
      }
      return;
    }
    if (name === 'confirm' && state.view === 'wizard') {
      routeWizardKey(data && data.yes ? 'y' : 'n');
      return;
    }
    if (name === 'move') {
      const rows = currentRows();
      const n = rows.length;
      if (n) state.selected = Math.max(0, Math.min(n - 1, state.selected + (data.delta || 0)));
      schedulePaint();
      return;
    }
    if (name === 'back') {
      state.mode = 'list';
      schedulePaint();
      return;
    }
    if (name === 'enter' && state.mode === 'list') {
      const row = currentRows()[state.selected];
      if (!row) return;
      if (state.view === 'fleet') {
        state.mode = 'detail';
        state.tailState = { follow: false, maxLines: 120 };
        updateDetailExchange(row);
        schedulePaint();
      }
      return;
    }
    if (name === 'refresh') {
      collector.requestCollect();
      return;
    }
    if (name === 'toggle-follow' && state.mode === 'detail') {
      state.tailState.follow = !state.tailState.follow;
      schedulePaint();
      return;
    }
    if (name === 'toggle-pref') {
      if (data && data.key) {
        state.prefs[data.key] = !state.prefs[data.key];
        const labels = {
          bell: 'bell',
          highlightAlerts: 'highlight alerts',
          showAlertCount: 'alert count',
        };
        const label = labels[data.key] || data.key;
        state.flash = `${label}: ${state.prefs[data.key] ? 'on' : 'off'}`;
      }
      schedulePaint();
      return;
    }
    if (name === 'ack-alert' && state.view === 'alerts') {
      const a = state.alerts[state.selected];
      if (a) state.acknowledged = acknowledgeAlert(state.acknowledged, a.id);
      recomputeAlerts();
      schedulePaint();
      return;
    }
    if (name === 'clear-alerts') {
      state.acknowledged = clearAllAlerts(
        state.acknowledged,
        state.alerts.map((a) => a.id)
      );
      recomputeAlerts();
      schedulePaint();
      return;
    }
    if (name === 'open-herdr') {
      const row = selectedSession();
      if (!row) return;
      actions
        .focusHerdrAsync(row.id)
        .then(() => {
          state.flash = 'Focused in Herdr';
          schedulePaint();
        })
        .catch((err) => {
          state.flash = String(err.message || err);
          schedulePaint();
        });
      return;
    }
    if (name === 'new-run') {
      startNewRunForm();
      return;
    }
    if (name === 'send') {
      const row = selectedSession();
      if (!row) return;
      state.pendingConfirm = {
        kind: 'send',
        sessionId: row.id,
        title: row.title,
        preview: `Send follow-up to "${row.title}" (opens editor)`,
      };
      schedulePaint();
      return;
    }
    if (name === 'resume') {
      const row = selectedSession();
      if (!row) return;
      state.pendingConfirm = {
        kind: 'resume',
        sessionId: row.id,
        title: row.title,
        preview: `Resume "${row.title}" in Herdr`,
      };
      schedulePaint();
      return;
    }
    if (name === 'stop') {
      const row = selectedSession();
      if (!row) return;
      state.pendingConfirm = {
        kind: 'stop',
        sessionId: row.id,
        title: row.title,
        preview: `Stop "${row.title}"`,
      };
      schedulePaint();
      return;
    }
    if (state.pendingConfirm && name === 'confirm' && data && data.yes) {
      void runPendingConfirm();
    }
  }

  async function runPendingConfirm() {
    const p = state.pendingConfirm;
    state.pendingConfirm = null;
    if (!p) return;
    try {
      if (p.kind === 'stop') {
        await actions.stopSession(p.sessionId);
        state.flash = `Stopped ${p.title}`;
      } else if (p.kind === 'resume') {
        await actions.resumeSessionAsync(p.sessionId);
        state.flash = `Resumed ${p.title}`;
      } else if (p.kind === 'send') {
        const text = promptFromEditor('');
        if (text) {
          await actions.sendMessage(p.sessionId, text);
          state.flash = `Sent to ${p.title}`;
        }
      } else if (p.kind === 'new-run') {
        await actions.startHeadlessRun(p.form);
        state.flash = `Started ${p.form.title}`;
      }
    } catch (err) {
      state.flash = String(err.message || err);
    }
    collector.requestCollect();
    schedulePaint();
  }

  function startNewRunForm() {
    const title = `tui-${Date.now().toString(36)}`;
    const prompt = promptFromEditor('Describe the task…');
    if (!prompt) return;
    state.pendingConfirm = {
      kind: 'new-run',
      preview: `Headless run "${title}" with prompt (${prompt.length} chars)`,
      form: { title, prompt, cwd: process.cwd(), force: true },
    };
    schedulePaint();
  }

  function selectedSession() {
    const rows = fleetRows(state.snapshot);
    const r = rows[state.selected];
    return r || null;
  }

  function currentRows() {
    if (state.view === 'loops') return loopRows(state.snapshot);
    if (state.view === 'alerts') return state.alerts;
    return fleetRows(state.snapshot);
  }

  function recomputeAlerts() {
    const prev = state.prevSnapshot;
    const next = state.snapshot;
    if (!next) {
      state.alerts = [];
      return;
    }
    const { items, counts } = detectAlerts(prev, next, { acknowledged: state.acknowledged });
    const prevCount = state.alertCount || 0;
    state.alerts = items;
    state.alertCount = counts.unacked;
    if (counts.unacked > prevCount && state.prefs.bell) state.ringBell = true;
  }

  function updateDetailExchange(row) {
    const s = row.raw || registry.find(row.id);
    if (!s) return;
    try {
      const events = runHistory.historyEventsFromRunLogs(s, { redact: true });
      const turns = runHistory.historyEventsFromTurns(s, { redact: true });
      const merged = runHistory.mergeHistoryEvents(events, turns);
      state.lastExchange = runHistory.pickLastExchange(merged);
    } catch (_) {
      state.lastExchange = null;
    }
  }

  function paint() {
    if (quitting) return;
    if (state.view === 'wizard') {
      const wPaint = wizardBridge.paintWizard();
      const extra = wPaint.statusExtra || state.flash || '';
      const vm = {
        view: 'wizard',
        pendingConfirm: false,
        wizardPhase: wizardBridge.wizard.state.phase,
        mode: wPaint.mode || 'list',
        headerRight: currentSpaceName() ? `space: ${currentSpaceName()} · wizard` : 'wizard',
        statusBar: `view:wizard | ${extra || 'Tab: other views'}`,
        listItems: wPaint.listItems || [],
        selectedIndex: wizardBridge.wizard.state.pickerIndex,
        detailContent: wPaint.detailContent,
        outputContent: wPaint.outputContent,
        outputMeta: wPaint.outputMeta,
        outputFollow: wPaint.outputFollow,
        wizardStepsWidth: wPaint.wizardStepsWidth,
        wizardDetailWidth: wPaint.wizardDetailWidth,
        wizardBandHeight: wPaint.wizardBandHeight,
        wizardDetailLabel: wPaint.wizardDetailLabel,
        wizardVarsMain: wPaint.wizardVarsMain,
        wizardVarsPick: wPaint.wizardVarsPick,
        wizardVarsPickLabel: wPaint.wizardVarsPickLabel,
        wizardVarsPreview: wPaint.wizardVarsPreview,
        wizardSubMode: wPaint.wizardSubMode,
        wizardHelp: wPaint.wizardHelp,
        wizardCaptureText: Boolean(
          wizardBridge.ui.textInputPurpose || wizardBridge.ui.editCommandMode
        ),
        prefs: state.prefs,
        ringBell: false,
      };
      ui.render(vm);
      return;
    }
    const snap = collector.lastSnapshot;
    if (snap && snap !== state.snapshot) {
      const old = state.snapshot;
      state.snapshot = snap;
      state.prevSnapshot = old;
      recomputeAlerts();
    }

    const rows = currentRows();
    const hi = new Set();
    if (state.prefs.highlightAlerts && state.view === 'fleet') {
      for (const a of state.alerts) {
        if (a.kind === 'session') hi.add(a.sessionId);
      }
    }

    let listItems = rows.map((r, i) => {
      let prefix = '';
      if (state.view === 'fleet' && hi.has(r.id)) prefix = '{red-fg}!{/} ';
      if (state.view === 'loops') {
        return `${prefix}${r.name}  ${r.status}  ${r.phase || ''}`;
      }
      if (state.view === 'alerts') {
        return `${prefix}${r.kind}: ${r.title} → ${r.state}`;
      }
      return `${prefix}${r.state.padEnd(10)} ${r.title}  ${r.engine}  ${r.project}`;
    });
    if (!listItems.length) {
      if (state.view === 'fleet') listItems = ['No sessions in this space'];
      else if (state.view === 'loops') listItems = ['No loops'];
      else if (state.view === 'alerts') listItems = ['No alerts'];
    }

    let detailContent = '';
    if (state.mode === 'detail') {
      const row = fleetRows(state.snapshot)[state.selected];
      if (row) {
        const tail = tailForSession(row.raw, state.tailState);
        state.tailState = tail;
        const model = sessionDetailModel(row, {
          tail,
          lastExchange: state.lastExchange,
        });
        detailContent = [
          model.title,
          `State: ${model.state}  Engine: ${model.engine}  Exit: ${model.lastExit ?? '-'}`,
          `Cwd: ${model.cwd}`,
          `Created: ${model.created || '-'}  Last used: ${model.lastUsed || '-'}`,
          '',
          'Prompt:',
          model.prompt || '(none)',
          '',
          'Last reply:',
          model.lastReply || '(none)',
          '',
          `Log: ${model.logPath || '(none)'}  follow:${model.follow ? 'on' : 'off'}`,
          '---',
          model.logTail,
        ].join('\n');
      }
    }

    let statusExtra = state.flash;
    if (state.pendingConfirm) {
      statusExtra = `${state.pendingConfirm.preview} — y confirm · n/N/Esc cancel`;
    }

    const vm = {
      view: state.view,
      pendingConfirm: Boolean(state.pendingConfirm),
      mode: state.mode,
      headerRight: currentSpaceName() ? `space: ${currentSpaceName()}` : '',
      statusBar: statusBarText({
        space: (state.snapshot && state.snapshot.space) || currentSpaceName(),
        generatedAt: state.snapshot && state.snapshot.generatedAt,
        stats: state.snapshot && state.snapshot.stats,
        collecting: collector.inFlight,
        collectError: collector.lastError,
        alertCount: state.alertCount,
        view: state.view,
        prefs: state.prefs,
      }),
      listItems,
      selectedIndex: state.selected,
      detailContent,
      prefs: state.prefs,
      ringBell: state.ringBell,
    };
    state.ringBell = false;
    if (statusExtra) vm.statusBar += ` | ${statusExtra}`;

    ui.render(vm);
  }

  process.on('SIGINT', () => shutdown(130));
  process.on('SIGTERM', () => shutdown(143));
}

module.exports = {
  run,
  requireTty,
  ttyErrorMessage,
};