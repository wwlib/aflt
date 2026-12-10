'use strict';

// Issue #52: dashboard snapshots support the Loops view (phases, attempts,
// eval scores, needs_human reasons), with --view graph|history|loops and
// --loop <name>.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const dash = require('../lib/dashboard');

function af(args, env) {
  return spawnSync(process.execPath, [afJs, ...args], {
    encoding: 'utf8',
    cwd: env.HOME,
    env: { ...process.env, ...env },
  });
}

function at(minutesAgo) {
  return new Date(Date.parse('2026-12-09T12:00:00.000Z') - minutesAgo * 60 * 1000).toISOString();
}

function writeLoop(home, cwd, name, { status, phases, phaseStates, extra = {} }) {
  const state = {
    name,
    status,
    phaseIndex: 1,
    step: 'eval',
    attempt: 2,
    runsUsed: 3,
    startedAt: at(120),
    updatedAt: at(5),
    definition: {
      name,
      project: name,
      cwd,
      engine: 'cursor',
      phases,
    },
    phases: phaseStates,
    history: [],
    ...extra,
  };
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
}

function embeddedData(html) {
  const m = html.match(/<script type="application\/json" id="aflt-dashboard-data">([\s\S]*?)<\/script>/);
  assert.ok(m, 'embedded snapshot data');
  return JSON.parse(m[1].replace(/\\u003c/g, '<'));
}

function svgTexts(svg) {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
}

describe('dashboard snapshot: Loops view (#52)', () => {
  let tmp;
  let home;
  let env;

  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-snap-loops-'));
    home = path.join(tmp, 'home');
    const cwd = path.join(tmp, 'project');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [] }));
    writeLoop(home, cwd, 'alpha', {
      status: 'needs_human',
      phases: [
        { id: 'build', prompt: 'Build it', eval: { command: 'npm test', exitCode: 0 } },
        { id: 'polish', prompt: 'Polish it', eval: { command: 'npm test', exitCode: 0 } },
        { id: 'ship', type: 'script', eval: { command: 'true', exitCode: 0 } },
      ],
      phaseStates: {
        build: { status: 'passed', attempts: 1, evalScore: 91 },
        polish: { status: 'needs_human', attempts: 3, evalScore: 62 },
        ship: { status: 'pending', attempts: 0 },
      },
      extra: { needsHumanAt: at(5), lastError: 'eval score 62 stayed below 80 after 3 attempts' },
    });
    writeLoop(home, cwd, 'beta', {
      status: 'completed',
      phases: [{ id: 'only', prompt: 'Do it', eval: { command: 'true', exitCode: 0 } }],
      phaseStates: { only: { status: 'passed', attempts: 1, evalScore: 100 } },
      extra: { attempt: null },
    });
    env = { HOME: tmp, AGENTFLEET_HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
  });

  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function run(args) {
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', cwd: tmp, env: { ...process.env, ...env } });
  }

  it('parseSnapshotOptions: views, --loop implies loops, errors', () => {
    assert.deepEqual(dash.parseSnapshotOptions({}, { snapshot: 'a.svg' }), { view: null, loop: null });
    assert.deepEqual(dash.parseSnapshotOptions({ view: 'loops' }, { snapshot: 'a.svg' }), { view: 'loops', loop: null });
    assert.deepEqual(dash.parseSnapshotOptions({ view: 'Graph' }, { snapshot: 'a.html' }), { view: 'graph', loop: null });
    assert.deepEqual(dash.parseSnapshotOptions({ loop: 'alpha' }, { snapshot: 'a.svg' }), { view: null, loop: 'alpha' });
    assert.match(dash.parseSnapshotOptions({ view: 'bogus' }, { snapshot: 'a.svg' }).error, /--view must be graph, history, or loops/);
    assert.match(dash.parseSnapshotOptions({ view: true }, { snapshot: 'a.svg' }).error, /--view requires/);
    assert.match(dash.parseSnapshotOptions({ loop: true }, { snapshot: 'a.svg' }).error, /--loop requires a loop name/);
    assert.match(dash.parseSnapshotOptions({ view: 'loops' }, { snapshot: null }).error, /only apply to --snapshot/);
  });

  it('SVG --view loops draws each loop with phases, status, attempts, scores and the needs_human reason', () => {
    const out = path.join(tmp, 'svg', 'loops.svg');
    const r = run(['dashboard', '--snapshot', out, '--view', 'loops']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const svg = fs.readFileSync(out, 'utf8');
    const texts = svgTexts(svg);
    assert.ok(svg.startsWith('<?xml'));
    assert.ok(texts.includes('aflt loops'));
    for (const name of ['alpha', 'beta']) assert.ok(texts.includes(name), 'loop ' + name);
    assert.ok(texts.includes('needs_human'));
    for (const phase of ['build', 'polish', 'ship', 'only']) assert.ok(texts.some((t) => t.trim().startsWith(phase)), 'phase ' + phase);
    assert.ok(texts.includes('ATTEMPTS'));
    assert.ok(texts.includes('EVAL SCORE'));
    assert.ok(texts.includes('91'));
    assert.ok(texts.includes('62'));
    assert.ok(texts.includes('3'), 'attempts 3');
    assert.ok(texts.some((t) => /Needs human attention: eval score 62/.test(t)), texts.join(' | '));
    // The block background is drawn before its text.
    assert.ok(svg.indexOf('<rect x="40"') < svg.indexOf('>alpha<'));
  });

  it('SVG without --view keeps the activity graph snapshot', () => {
    const out = path.join(tmp, 'svg', 'graph.svg');
    const r = run(['dashboard', '--snapshot', out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const svg = fs.readFileSync(out, 'utf8');
    assert.match(svg, /aflt live/);
    assert.doesNotMatch(svg, /aflt loops/);
  });

  it('--loop scopes the SVG Loops view to one loop and opens Loops', () => {
    const out = path.join(tmp, 'svg', 'one.svg');
    const r = run(['dashboard', '--snapshot', out, '--loop', 'beta']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const texts = svgTexts(fs.readFileSync(out, 'utf8'));
    assert.ok(texts.includes('beta'));
    assert.ok(!texts.includes('alpha'));
  });

  it('--loop with an unknown name fails and lists the loops', () => {
    const out = path.join(tmp, 'svg', 'missing.svg');
    const r = run(['dashboard', '--snapshot', out, '--loop', 'nope']);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /no loop "nope" in this space \(loops: alpha, beta\)/);
    assert.equal(fs.existsSync(out), false);
  });

  it('--view / --loop without --snapshot is a usage error', () => {
    const r = run(['dashboard', '--view', 'loops']);
    assert.equal(r.status, 1);
    assert.match(r.stderr + r.stdout, /--view and --loop only apply to --snapshot/);
  });

  it('HTML snapshot embeds each loop detail and opens on the requested view', () => {
    const out = path.join(tmp, 'html', 'loops.html');
    const r = run(['dashboard', '--snapshot', out, '--view', 'loops']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const data = embeddedData(fs.readFileSync(out, 'utf8'));
    assert.equal(data.defaultView, 'loops');
    assert.deepEqual(Object.keys(data.loopDetails).sort(), ['alpha', 'beta']);
    const alpha = data.loopDetails.alpha;
    assert.equal(alpha.status, 'needs_human');
    assert.deepEqual(alpha.pipeline.map((p) => [p.id, p.status, p.attempts, p.evalScore]), [
      ['build', 'passed', 1, 91],
      ['polish', 'needs_human', 3, 62],
      ['ship', 'pending', 0, null],
    ]);
    assert.match(alpha.diagnosis.reason, /Needs human attention/);

    const plain = path.join(tmp, 'html', 'plain.html');
    assert.equal(run(['dashboard', '--snapshot', plain]).status, 0);
    const plainData = embeddedData(fs.readFileSync(plain, 'utf8'));
    assert.equal(plainData.defaultView, 'history');
    assert.deepEqual(Object.keys(plainData.loopDetails).sort(), ['alpha', 'beta']);

    const scoped = path.join(tmp, 'html', 'scoped.html');
    assert.equal(run(['dashboard', '--snapshot', scoped, '--loop', 'alpha']).status, 0);
    const scopedData = embeddedData(fs.readFileSync(scoped, 'utf8'));
    assert.equal(scopedData.defaultView, 'loops');
    assert.equal(scopedData.snapshotLoop, 'alpha');
    assert.deepEqual(scopedData.loops.loops.map((l) => l.name), ['alpha']);
  });

  it('offline HTML snapshot renders the Loops detail without fetching', () => {
    const out = path.join(tmp, 'html', 'offline.html');
    assert.equal(run(['dashboard', '--snapshot', out, '--view', 'loops']).status, 0);
    const html = fs.readFileSync(out, 'utf8');
    const elements = new Map();
    function makeElement(tag) {
      return {
        tagName: tag || 'div',
        handlers: {},
        dataset: {},
        style: {},
        children: [],
        hidden: false,
        innerHTML: '',
        textContent: '',
        className: '',
        attributes: {},
        parent: null,
        scrollTop: 0,
        getBoundingClientRect() { return { width: 800, height: 600 }; },
        addEventListener(type, listener) { this.handlers[type] = listener; },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] != null ? this.attributes[k] : null; },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        closest() { return null; },
        appendChild(c) { this.children.push(c); },
        removeChild() {},
      };
    }
    function element(id) {
      if (!elements.has(id)) elements.set(id, makeElement());
      return elements.get(id);
    }
    const data = embeddedData(html);
    element('aflt-dashboard-data').textContent = JSON.stringify(data);
    const toolbar = makeElement();
    const browser = vm.createContext({
      document: {
        getElementById: element,
        createElementNS: () => makeElement(),
        createElement: (tag) => makeElement(tag),
        querySelector: (sel) => (sel === '.loops-toolbar' ? toolbar : null),
      },
      window: { addEventListener() {} },
      location: { hostname: '', search: '', hash: '' },
      URL,
      URLSearchParams,
      matchMedia: () => ({ matches: true }),
      setInterval() {},
      setTimeout() { return 0; },
      clearTimeout() {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      fetch() { assert.fail('offline snapshots must not fetch'); },
      EventSource() { assert.fail('offline snapshots must not open SSE'); },
    });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    scripts.slice(1).forEach((script) => vm.runInContext(script[1], browser));
    assert.equal(element('loops-view').hidden, false, 'opens on the Loops view');
    assert.equal(toolbar.hidden, true, 'write toolbar hidden in a snapshot');
    const detail = element('loops-detail').innerHTML;
    assert.match(detail, /alpha/);
    assert.match(detail, /Phase/);
    assert.match(detail, /polish/);
    assert.match(detail, /attempts 3/);
    assert.match(detail, />62</);
    assert.match(detail, /Needs human attention/);
    assert.doesNotMatch(detail, /data-loop-action="pause"/);
    assert.doesNotMatch(detail, /Making of/);
  });
});
