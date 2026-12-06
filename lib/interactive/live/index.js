'use strict';

/**
 * `aflt --interactive`: the live view. Mounts Ink over the collector worker's
 * snapshots. `n` unmounts Ink, runs the clack start flow in this terminal,
 * then mounts again with the new loop selected. `P` and a start flow that
 * made a loop in another project reopen the live view in that project.
 */

const path = require('path');
const { spawnSync } = require('child_process');
const { loadInk, missingInkMessage } = require('../ink-load');
const { SnapshotCollector } = require('../collector');
const { createLiveStore } = require('./store');
const { createLiveApp } = require('./app');
const { createServices } = require('./services');
const { createLoopActions } = require('./loop-actions');
const { noColor } = require('./styles');

const REFRESH_MS = 3000;
const LOG_FOLLOW_MS = 1000;
const AF_JS = path.join(__dirname, '..', '..', '..', 'bin', 'af.js');

const ALT_SCREEN_ON = '\x1b[?1049h';
const ALT_SCREEN_OFF = '\x1b[?1049l';

function requireTty(io = process) {
  return Boolean(io.stdin && io.stdin.isTTY && io.stdout && io.stdout.isTTY);
}

function ttyErrorMessage() {
  return 'aflt --interactive requires a TTY (stdin and stdout)\n';
}

function sessionActionsFrom(actions) {
  return {
    focusHerdr: (id) => actions.focusHerdrAsync(id),
    resume: (id) => actions.resumeSessionAsync(id),
    stop: (id) => actions.stopSession(id),
    sendMessage: (id, text) => actions.sendMessage(id, text),
  };
}

/** Argv to reopen the live view in another project. */
function liveArgv(project, select, afJs = AF_JS) {
  const argv = [afJs, '--space', project, '--interactive'];
  if (select) argv.push('--select', select);
  return argv;
}

/**
 * @param {{ select?: string|null, initialView?: string, baseEnv?: object }} opts
 */
async function run(opts = {}) {
  if (!requireTty()) {
    process.stderr.write(ttyErrorMessage());
    process.exitCode = 1;
    return;
  }
  const loaded = await loadInk();
  if (!loaded) {
    process.stderr.write(missingInkMessage());
    process.exitCode = 1;
    return;
  }
  const { ink, React } = loaded;
  const util = require('../../util');
  const project = util.currentSpaceName() || null;
  const baseEnv = opts.baseEnv || process.env;
  const services = createServices({ env: process.env });
  const actions = require('../actions');
  const { LiveApp } = createLiveApp({ React, ink });

  let instance = null;
  let collector = null;
  let refreshTimer = null;
  let followTimer = null;
  let quitting = false;

  let projects = [];
  try {
    projects = services.listProjects();
  } catch (_) {
    projects = [];
  }

  const view = String(opts.initialView || '').toLowerCase();
  const store = createLiveStore({
    select: opts.select || null,
    selectFirst: view === 'loops' ? 'loops' : view === 'alerts' ? 'needs-you' : null,
    project,
    noProjects: !project && projects.length === 0,
    services: {
      ...services,
      bell: () => process.stdout.write('\x07'),
      requestRefresh: () => collector && collector.requestCollect(),
    },
    loopActions: createLoopActions({ env: process.env }),
    sessionActions: sessionActionsFrom(actions),
    onRequest: (req) => void onRequest(req),
  });

  function startCollector() {
    collector = new SnapshotCollector({
      env: process.env,
      onUpdate: (snap, err) => store.setSnapshot(snap, err),
    });
    collector.requestCollect();
    refreshTimer = setInterval(() => collector && collector.requestCollect(), REFRESH_MS);
    followTimer = setInterval(() => store.tick(), LOG_FOLLOW_MS);
  }

  function stopCollector() {
    clearInterval(refreshTimer);
    clearInterval(followTimer);
    if (collector) collector.terminate();
    collector = null;
  }

  function mount() {
    process.stdout.write(ALT_SCREEN_ON);
    instance = ink.render(React.createElement(LiveApp, { store, noColor: noColor() }), { exitOnCtrlC: false });
  }

  async function unmount() {
    if (!instance) return;
    const i = instance;
    instance = null;
    i.unmount();
    try {
      await i.waitUntilExit();
    } catch (_) {
      /* ignore */
    }
    process.stdout.write(ALT_SCREEN_OFF);
  }

  async function shutdown(code) {
    if (quitting) return;
    quitting = true;
    stopCollector();
    await unmount();
    process.exit(code);
  }

  function reopenIn(projectName, select) {
    const r = spawnSync(process.execPath, liveArgv(projectName, select), { stdio: 'inherit', env: { ...baseEnv } });
    process.exit(r && typeof r.status === 'number' ? r.status : 0);
  }

  async function startSomethingNew() {
    stopCollector();
    await unmount();
    let result = null;
    try {
      const { runStartFlow } = require('../wizard/start');
      result = await runStartFlow({ fromLive: true, env: process.env, baseEnv });
    } catch (err) {
      process.stderr.write(`Could not start: ${err.message || err}\n`);
    }
    if (result && result.handoff && result.handoff.space && result.handoff.space !== project) {
      quitting = true;
      reopenIn(result.handoff.space, result.handoff.loop);
      return;
    }
    let flash = '';
    if (result && result.task && result.task.prompt) {
      const title = `task-${Date.now().toString(36)}`;
      try {
        await actions.startHeadlessRun({ title, prompt: result.task.prompt, cwd: process.cwd(), force: true });
        flash = `Started ${title}.`;
      } catch (err) {
        flash = String(err.message || err);
      }
    }
    if (result && result.handoff && result.handoff.loop) store.state.pendingSelect = result.handoff.loop;
    store.state.flash = flash;
    startCollector();
    mount();
  }

  async function onRequest(req) {
    if (req.type === 'quit') await shutdown(0);
    else if (req.type === 'new') await startSomethingNew();
    else if (req.type === 'switch-project') {
      quitting = true;
      stopCollector();
      await unmount();
      reopenIn(req.name, null);
    }
  }

  process.on('SIGINT', () => void shutdown(130));
  process.on('SIGTERM', () => void shutdown(143));

  startCollector();
  if (view === 'wizard') {
    await startSomethingNew();
    return;
  }
  mount();
}

module.exports = {
  run,
  requireTty,
  ttyErrorMessage,
  liveArgv,
  sessionActionsFrom,
};
