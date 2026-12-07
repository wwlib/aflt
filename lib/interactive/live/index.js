'use strict';

/**
 * `aflt --interactive`: the live view of every project (named space). Mounts
 * Ink over the collector worker's snapshots; each loop and session row carries
 * its own space and home. `n` unmounts Ink, runs the clack start flow in this
 * terminal, then mounts again with the new loop selected. `P` shows one
 * project or all of them, in this process.
 */

const { loadInk, missingInkMessage } = require('../ink-load');
const { SnapshotCollector } = require('../collector');
const { createLiveStore } = require('./store');
const { createLiveApp } = require('./app');
const { createServices } = require('./services');
const { createLoopActions } = require('./loop-actions');
const { noColor } = require('./styles');

const REFRESH_MS = 3000;
const LOG_FOLLOW_MS = 1000;

const ALT_SCREEN_ON = '\x1b[?1049h';
const ALT_SCREEN_OFF = '\x1b[?1049l';

function requireTty(io = process) {
  return Boolean(io.stdin && io.stdin.isTTY && io.stdout && io.stdout.isTTY);
}

function ttyErrorMessage() {
  return 'aflt --interactive requires a TTY (stdin and stdout)\n';
}

/** Session actions on a row ref `{ id, home }` (or a bare id, in the process home). */
function sessionActionsFrom(actions) {
  const idOf = (ref) => (typeof ref === 'string' ? ref : ref.id);
  const homeOf = (ref) => (typeof ref === 'string' ? {} : { home: ref.home || null });
  return {
    focusHerdr: (ref) => actions.focusHerdrAsync(idOf(ref), homeOf(ref)),
    resume: (ref) => actions.resumeSessionAsync(idOf(ref), homeOf(ref)),
    stop: (ref) => actions.stopSessionAsync(idOf(ref), homeOf(ref)),
    sendMessage: (ref, text) => actions.sendMessageAsync(idOf(ref), text, homeOf(ref)),
  };
}

/**
 * After the start flow: select the new loop in this live view (showing all
 * projects when the filter would hide it), or start the one-off task in the
 * shown project, else the project of the current folder.
 * @returns {string} flash text
 */
function applyStartResult(store, result, deps = {}) {
  if (!result) return '';
  const st = store.state;
  if (result.handoff && result.handoff.loop) {
    const { space, loop } = result.handoff;
    if (st.filter && space && st.filter !== space) st.filter = null;
    st.pendingSelect = space ? `${space}/${loop}` : loop;
    st.selectedKey = null;
    return '';
  }
  if (result.task && result.task.prompt) {
    const cwd = deps.cwd || process.cwd();
    const space = st.filter || (deps.projectSpace || require('../../fleet-home-policy').readProjectSpace)(cwd);
    if (!space) return 'Pick a project with P first (or start from a project folder) to run a task.';
    const title = `task-${(deps.now || Date.now)().toString(36)}`;
    const r = (deps.startTask || require('../actions').startTask)({ space, title, prompt: result.task.prompt, cwd });
    return r && r.ok ? `Started ${title} in ${space}.` : `Could not start the task: ${(r && r.error) || 'unknown error'}`;
  }
  return '';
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
    noProjects: projects.length === 0,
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
    store.state.flash = applyStartResult(store, result);
    startCollector();
    mount();
  }

  async function onRequest(req) {
    if (req.type === 'quit') await shutdown(0);
    else if (req.type === 'new') await startSomethingNew();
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
  sessionActionsFrom,
  applyStartResult,
};
