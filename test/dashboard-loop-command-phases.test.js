'use strict';

// Issue #48: History and Graph show a loop's command-only phases (no agent
// session) as step nodes, in the Loops tab's phase order, and fold earlier
// runner nodes of the same loop under the current one.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const NOW = '2026-12-08T12:00:00.000Z';
const LOOP = 'cmdphases';
const SPACE = 'cmdphases';
const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: NOW };
const PHASE_ORDER = ['sync', 'm0', 'm1', 'publish', 'm2', 'publish2', 'm3', 'plan-next'];
const COMMAND_ONLY = ['sync', 'm1', 'publish', 'm2', 'publish2', 'm3'];

function at(minutesAgo) {
  return new Date(Date.parse(NOW) - minutesAgo * 60 * 1000).toISOString();
}

function script(id, extra = {}) {
  return { id, type: 'script', eval: { command: `node scripts/${id}.js`, exitCode: 0 }, ...extra };
}

/** Fleet home with the 8-phase loop (only m0 and plan-next have prompts) and one earlier stopped runner. */
function writeFixture(home, cwd) {
  const base = { cwd, engine: 'cursor', project: LOOP, status: 'active' };
  const sessions = [
    { ...base, id: 'root-old', title: `loop-${LOOP}`, kind: 'loop', loopName: LOOP, role: 'master',
      chatId: 'loop-old', created: at(600), lastUsed: at(540) },
    { ...base, id: 'ph-old-m0', title: `${LOOP}-m0`, parent: 'root-old', role: 'worker', chatId: 'chat-old-m0',
      created: at(590), lastUsed: at(550), workerStatus: 'done' },
    { ...base, id: 'root-new', title: `loop-${LOOP}`, kind: 'loop', loopName: LOOP, role: 'master',
      chatId: 'loop-new', created: at(300), lastUsed: at(10) },
    { ...base, id: 'ph-m0', title: `${LOOP}-m0`, parent: 'root-new', role: 'worker', chatId: 'chat-m0',
      created: at(290), lastUsed: at(250), workerStatus: 'done' },
    { ...base, id: 'ph-plan', title: `${LOOP}-plan-next`, parent: 'root-new', role: 'worker', chatId: 'chat-plan',
      created: at(240), lastUsed: at(200), workerStatus: 'done' },
  ];
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions }, null, 2));

  const state = {
    name: LOOP,
    status: 'failed',
    phaseIndex: 6,
    step: 'eval',
    attempt: 1,
    runsUsed: 2,
    startedAt: at(300),
    updatedAt: at(10),
    failedAt: at(10),
    loopRootSessionId: 'root-new',
    loopRootSessionTitle: `loop-${LOOP}`,
    definition: {
      name: LOOP,
      project: LOOP,
      cwd,
      engine: 'cursor',
      phases: [
        script('sync'),
        { id: 'm0', title: 'First build', prompt: 'Build M0', session: `${LOOP}-m0`, eval: { command: 'npm test', exitCode: 0 } },
        script('m1', { planned: true }),
        script('publish', { planned: true }),
        script('m2', { planned: true }),
        script('publish2', { planned: true }),
        script('m3', { planned: true }),
        { id: 'plan-next', type: 'plan-next', session: `${LOOP}-plan-next` },
      ],
    },
    phases: {
      sync: { status: 'passed', attempts: 1 },
      m0: { status: 'passed', attempts: 1, sessionId: 'ph-m0', sessionTitle: `${LOOP}-m0`, evalScore: 72 },
      m1: { status: 'passed', attempts: 1, evalScore: 81 },
      publish: { status: 'passed', attempts: 1 },
      m2: { status: 'passed', attempts: 1, evalScore: 88 },
      publish2: { status: 'passed', attempts: 1 },
      m3: { status: 'failed', attempts: 1, evalScore: 64, lastError: 'overall 64 is below 80' },
      'plan-next': { status: 'passed', attempts: 1, sessionId: 'ph-plan', sessionTitle: `${LOOP}-plan-next` },
    },
    history: [],
  };
  const loopDir = path.join(home, 'loops', LOOP);
  fs.mkdirSync(loopDir, { recursive: true });
  fs.writeFileSync(path.join(loopDir, 'state.json'), JSON.stringify(state, null, 2));
}

function collect(home) {
  return require('../lib/fleet-snapshot').collectStateForHome(home, {
    space: SPACE,
    herdrFetch: NO_HERDR,
    isAlive: () => false,
    now: NOW,
  });
}

function projectRow(state) {
  return state.historyTree.projects.find((p) => p.name === LOOP);
}

function rootRow(state) {
  return projectRow(state).children.find((n) => n.id === 'root-new');
}

describe('dashboard: command-only loop phases in History and Graph (#48)', () => {
  let tmp;
  let home;
  let state;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-cmd-phases-'));
    home = path.join(tmp, 'spaces', SPACE);
    const cwd = path.join(tmp, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    writeFixture(home, cwd);
    state = collect(home);
  });

  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('gives the loop root every phase from the Loops tab pipeline', () => {
    const root = state.sessions.find((s) => s.id === 'root-new');
    assert.deepEqual(root.loopPhases.map((p) => p.id), PHASE_ORDER);
    assert.deepEqual(root.loopPhases.filter((p) => p.noAgent).map((p) => p.id), COMMAND_ONLY);
    assert.equal(root.stepCount, 8);

    const loop = require('../lib/loop');
    const report = loop.statusReportForHome(home, LOOP, { space: SPACE });
    for (const p of report.pipeline) {
      const view = root.loopPhases.find((v) => v.id === p.id);
      assert.equal(view.status, p.status, p.id);
      assert.equal(view.evalScore, p.evalScore, p.id);
    }
  });

  it('History lists all 8 phases in order with statuses and scores', () => {
    const kids = rootRow(state).children;
    const phaseKids = kids.slice(0, 8);
    assert.deepEqual(
      phaseKids.map((n) => (n.kind === 'loop-phase' ? n.phaseId : n.id)),
      ['sync', 'ph-m0', 'm1', 'publish', 'm2', 'publish2', 'm3', 'ph-plan']
    );
    assert.deepEqual(kids.map((n) => n.phaseOrder), kids.map((_, i) => i));

    const steps = Object.fromEntries(phaseKids.filter((n) => n.kind === 'loop-phase').map((n) => [n.phaseId, n]));
    assert.deepEqual(Object.keys(steps), COMMAND_ONLY);
    for (const n of Object.values(steps)) {
      assert.equal(n.noAgent, true);
      assert.equal(n.loopRootId, 'root-new');
      assert.equal(n.id, `loop-phase:root-new:${n.phaseId}`);
      assert.deepEqual(n.children, []);
      assert.deepEqual(n.markers, []);
    }
    assert.equal(steps.sync.status, 'passed');
    assert.equal(steps.sync.filterState, 'completed');
    assert.equal(steps.m1.evalScore, 81);
    assert.equal(steps.m2.evalScore, 88);
    assert.equal(steps.m3.status, 'failed');
    assert.equal(steps.m3.filterState, 'failed');
    assert.equal(steps.m3.evalScore, 64);
    assert.equal(steps.m3.lastError, 'overall 64 is below 80');
    assert.equal(steps.publish.evalScore, null);
  });

  it('keeps prompt phase session rows as before', () => {
    const plain = require('../lib/fleet-snapshot').buildHistoryTree({
      projects: state.projects,
      sessions: state.sessions.map((s) => ({ ...s, loopPhases: null })),
      nowMs: Date.parse(NOW),
      home,
    });
    const plainRoot = plain.projects.find((p) => p.name === LOOP).children.find((n) => n.id === 'root-new');
    for (const id of ['ph-m0', 'ph-plan']) {
      const withSteps = rootRow(state).children.find((n) => n.id === id);
      const without = plainRoot.children.find((n) => n.id === id);
      const { phaseOrder, ...rest } = withSteps;
      assert.equal(typeof phaseOrder, 'number');
      assert.deepEqual(rest, without, id);
      assert.equal(withSteps.kind, 'session');
      assert.equal(withSteps.noAgent, undefined);
    }
    assert.equal(rootRow(state).children.find((n) => n.id === 'ph-m0').phaseIndex, 1);
  });

  it('folds the earlier runner under the current one, labeled, with its history kept', () => {
    const roots = projectRow(state).children.map((n) => n.id);
    assert.deepEqual(roots, ['root-new'], 'one runner root per loop');

    const kids = rootRow(state).children;
    const old = kids[kids.length - 1];
    assert.equal(old.id, 'root-old');
    assert.equal(old.previousRun, true);
    assert.equal(old.runLabel, 'previous run (stopped)');
    assert.equal(old.filterState, 'completed');
    assert.deepEqual(old.children.map((c) => c.id), ['ph-old-m0']);

    const view = state.sessions.find((s) => s.id === 'root-old');
    assert.equal(view.parent, 'root-new');
    assert.equal(view.registryParent, null);
    assert.match(view.nodeLabel, /previous run \(stopped\)$/);
    assert.equal(state.sessions.find((s) => s.id === 'root-new').previousRun, false);
    assert.equal(state.sessions.find((s) => s.id === 'root-new').phaseCount, 2, 'previous run is not a step');
    assert.ok(state.links.some((l) => l.from === 'root-new' && l.to === 'root-old' && l.kind === 'previous-run'));
    const { sessionFilterState } = require('../lib/fleet-snapshot');
    const runnerStates = state.sessions.filter((s) => s.loopName).map((s) => [s.id, sessionFilterState(s)]);
    assert.deepEqual(runnerStates, [['root-old', 'completed'], ['root-new', 'failed']], 'no stray idle runner');
  });

  it('Graph layout places all 8 phases in order after the root, step nodes flagged no-agent', () => {
    const dashboard = require('../lib/dashboard');
    const layout = dashboard.layoutGraph(state, 1200, 800, { hideDormant: false });
    const ids = layout.nodes.map((n) => n.id);
    const start = ids.indexOf('root-new');
    assert.ok(start >= 0);
    const seq = layout.nodes.slice(start + 1, start + 9).map((n) => (n.kind === 'phase' ? n.phaseId : n.id));
    assert.deepEqual(seq, ['sync', 'ph-m0', 'm1', 'publish', 'm2', 'publish2', 'm3', 'ph-plan']);

    const steps = layout.nodes.filter((n) => n.kind === 'phase');
    assert.deepEqual(steps.map((n) => n.phaseId), COMMAND_ONLY);
    for (const n of steps) {
      assert.equal(n.noAgent, true);
      assert.match(n.label, /\nno agent$/);
      assert.ok(layout.edges.some((e) => e.from === 'root-new' && e.to === n.id && e.kind === 'loop-phase'), n.id);
    }
    assert.equal(steps.find((n) => n.phaseId === 'm3').filterState, 'failed');
    assert.equal(steps.find((n) => n.phaseId === 'm1').label, 'm1 · 81\nno agent');
    assert.ok(layout.nodes.some((n) => n.id === 'root-old' && n.kind === 'session'));
  });

  it('SVG snapshot draws step nodes as dashed squares', () => {
    const svg = require('../lib/dashboard').renderSvg(state);
    assert.equal((svg.match(/<g class="phase no-agent">/g) || []).length, 6);
    assert.match(svg, /Step: m3 · no agent \(command only\)/);
    assert.match(svg, /stroke-dasharray="2 2"/);
  });

  it('browser helpers build the same step nodes and keep phase order', () => {
    const ui = require('../templates/dashboard/dashboard.js');
    const nodes = ui.graphLoopPhaseNodes(state.sessions);
    assert.deepEqual(nodes.map((n) => n.phaseId), COMMAND_ONLY);
    assert.ok(nodes.every((n) => n.kind === 'phase' && n.loopRootId === 'root-new' && n.noAgent));
    assert.match(ui.renderLoopPhaseHint(nodes[0]), /no agent/);

    const kids = rootRow(state).children;
    const shuffled = kids.slice().reverse();
    const sorted = ui.sortHistoryChildren(shuffled, () => 0);
    assert.deepEqual(sorted.map((n) => n.id), kids.map((n) => n.id));
    const plain = ui.sortHistoryChildren([{ id: 'b', t: 2 }, { id: 'a', t: 1 }], (a, b) => a.t - b.t);
    assert.deepEqual(plain.map((n) => n.id), ['a', 'b']);
  });

  it('live dashboard renders step rows and square graph nodes', async () => {
    const { historyHtml: html, graphNodes, graphEdges } = await renderInBrowser(state);
    const rowIds = [...html.matchAll(/class="history-row[^"]*" role="treeitem" tabindex="0" data-id="([^"]+)"/g)]
      .map((m) => m[1]);
    const start = rowIds.indexOf('root-new');
    assert.deepEqual(rowIds.slice(start + 1, start + 10), [
      'loop-phase:root-new:sync', 'ph-m0', 'loop-phase:root-new:m1', 'loop-phase:root-new:publish',
      'loop-phase:root-new:m2', 'loop-phase:root-new:publish2', 'loop-phase:root-new:m3', 'ph-plan', 'root-old',
    ]);
    assert.equal((html.match(/<span class="no-agent-badge">no agent<\/span>/g) || []).length, 6);
    assert.match(html, /<span class="previous-run-badge">previous run \(stopped\)<\/span>/);
    assert.match(html, /loop · 8 steps/);

    const steps = graphNodes.filter((g) => String(g.getAttribute('data-id')).startsWith('loop-phase:'));
    assert.equal(steps.length, 6);
    for (const g of steps) {
      const shape = g.children[0];
      assert.equal(shape.tagName, 'rect');
      assert.match(shape.getAttribute('class'), /^leaf phase no-agent (completed|failed)$/);
      assert.match(g.getAttribute('aria-label'), / — no agent — (passed|failed)$/);
    }
    const m3 = steps.find((g) => g.getAttribute('data-id') === 'loop-phase:root-new:m3');
    assert.equal(m3.children[0].getAttribute('class'), 'leaf phase no-agent failed');
    assert.equal(graphEdges.filter((e) => e.getAttribute('class') === 'edge loop-phase').length, 6);
    assert.equal(graphEdges.filter((e) => e.getAttribute('class') === 'edge previous-run').length, 1);
  });
});

/** Boot templates/dashboard/dashboard.js in a fake DOM; return History HTML and one drawn Graph frame. */
async function renderInBrowser(state) {
  const elements = new Map();
  function makeElement(_ns, tagName) {
    return {
      html: '', handlers: {}, attributes: {}, style: {}, hidden: false, children: [],
      checked: tagName === 'input' ? false : undefined, tagName, value: '', className: '', textContent: '',
      get innerHTML() { return this.html; },
      set innerHTML(v) { this.html = String(v); },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name] || null; },
      appendChild(child) { this.children.push(child); return child; },
      removeChild(child) { this.children.splice(this.children.indexOf(child), 1); return child; },
      addEventListener(type, listener) { this.handlers[type] = listener; },
      removeEventListener() {},
      showModal() {}, close() {},
      getBoundingClientRect() { return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 }; },
      querySelectorAll() { return []; },
      querySelector() { return null; },
      contains() { return false; },
      focus() {},
      closest() { return null; },
    };
  }
  function element(id) {
    if (id === 'aflt-dashboard-data') return null;
    if (!elements.has(id)) {
      const tag = id === 'hide-dormant' || id === 'show-archived' ? 'input' : id.includes('dialog') ? 'dialog' : 'div';
      elements.set(id, makeElement(null, tag));
    }
    return elements.get(id);
  }
  element('graph').parent = element('graph-view');
  element('graph-view').parent = element('stage');
  const storage = { 'aflt.dashboard.hideDormant': '0' };
  const frames = [];
  let resolveBoot;
  const booted = new Promise((r) => { resolveBoot = r; });
  const browser = vm.createContext({
    document: { getElementById: element, createElementNS: makeElement, createElement: (t) => makeElement(null, t), activeElement: null },
    window: { addEventListener() {}, confirm: () => true },
    location: { hostname: '127.0.0.1' },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
    },
    URL,
    matchMedia: () => ({ matches: true }),
    setInterval() {},
    setTimeout(fn) { if (typeof fn === 'function') setImmediate(fn); return 1; },
    clearTimeout() {},
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    cancelAnimationFrame() {},
    fetch(url) {
      if (String(url) === '/api/state') {
        return Promise.resolve({ ok: true, json: async () => state }).then((r) => {
          setImmediate(() => resolveBoot());
          return r;
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    },
    EventSource: function EventSource() { this.close = () => {}; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'templates', 'dashboard', 'dashboard.js'), 'utf8'), browser);
  await booted;
  await new Promise((r) => setImmediate(r));
  const tree = element('history-tree');
  // The project starts collapsed (nothing working); expand it like a click on its twist.
  tree.handlers.click({
    target: {
      closest: (sel) => (sel === 'button[data-twist]' ? { disabled: false, getAttribute: () => `project:${LOOP}` } : null),
    },
    stopPropagation() {},
    preventDefault() {},
  });
  const historyHtml = tree.innerHTML;
  element('view-graph').handlers.click();
  frames.shift()();
  const graphWorld = element('graph').children[0];
  return { historyHtml, graphNodes: graphWorld.children[2].children, graphEdges: graphWorld.children[1].children };
}
