'use strict';

// aflt sessions Herdr panel: aflt space picker.
// The mod is an ES module for Herdr (imports "herdr" / "gpui-kit"), so these
// tests load it through data: URLs with small stand-ins for the host modules.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const modDir = path.join(__dirname, '..', 'herdr', 'mods', 'af-sessions');
const afspaceSrc = fs.readFileSync(path.join(modDir, 'afspace.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(modDir, 'main.js'), 'utf8');
const modJson = JSON.parse(fs.readFileSync(path.join(modDir, 'mod.json'), 'utf8'));

function dataUrl(src) {
  return `data:text/javascript;base64,${Buffer.from(src).toString('base64')}`;
}

let importSeq = 0;
function importAfspace() {
  return import(dataUrl(`${afspaceSrc}\n// ${importSeq++}`));
}

/** Rewrite main.js imports: host modules → globalThis.__afHost, ./afspace.js → data URL. */
function importMain() {
  let src = mainSrc;
  const hostImport = /import\s*\{([^}]*)\}\s*from\s*"(gpui-kit|gpui-base|herdr)";/g;
  assert.ok(/from "herdr";/.test(src), 'main.js imports from "herdr"');
  src = src.replace(hostImport, (_m, names) => `const {${names}} = globalThis.__afHost;`);
  assert.ok(src.includes('"./afspace.js"'), 'main.js imports ./afspace.js');
  src = src.replace('"./afspace.js"', JSON.stringify(dataUrl(afspaceSrc)));
  return import(dataUrl(`${src}\n// ${importSeq++}`));
}

/** Chainable stand-in for gpui-kit elements; records ids, text, and click handlers. */
function el() {
  const node = { id: null, kids: [], click: null };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop === '__node') return target;
      if (prop === 'id') return (v) => ((target.id = v), proxy);
      if (prop === 'child') return (c) => (target.kids.push(c), proxy);
      if (prop === 'children') return (arr) => (target.kids.push(...arr), proxy);
      if (prop === 'when') return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (prop === 'on_click') return (fn) => ((target.click = fn), proxy);
      if (prop === 'then') return undefined;
      return () => proxy;
    },
  });
  return proxy;
}

function walk(n, fn) {
  if (n && n.__node) {
    fn(n.__node);
    for (const k of n.__node.kids) walk(k, fn);
  }
}
function findById(tree, id) {
  let hit = null;
  walk(tree, (n) => { if (n.id === id) hit = n; });
  return hit;
}
function textOf(tree) {
  const out = [];
  (function rec(n) {
    if (typeof n === 'string') out.push(n);
    else if (n && n.__node) for (const k of n.__node.kids) rec(k);
  })(tree);
  return out.join(' ');
}

function spaceListJson(names) {
  return JSON.stringify({
    current: null,
    spaces: names.map((name) => ({ name, path: `/h/.agentfleet/spaces/${name}`, current: false })),
  });
}

function makeHost(state) {
  return {
    View: class {},
    div: el,
    v_flex: el,
    h_flex: el,
    home: () => '/h',
    spaces: () => [],
    focused: () => ({}),
    run: () => {},
    theme: () => ({}),
    notify: (n) => state.notes.push(n),
    exec: async (bin, args) => {
      state.calls.push(args);
      if (args.includes('space') && args.includes('ls')) {
        return { code: 0, stdout: spaceListJson(state.spaceNames), stderr: '' };
      }
      if (args.includes('ls')) {
        const i = args.indexOf('--space');
        const sp = i >= 0 ? args[i + 1] : null;
        const sessions = (state.sessionsBySpace[sp || ''] || []).map((title, n) => ({
          id: `${sp || 'def'}-${n}`,
          title,
          herdr: { runtime: 'exited' },
        }));
        return { code: 0, stdout: JSON.stringify({ sessions, queryOk: true }), stderr: '' };
      }
      if (args.includes('loop') && args.includes('status')) {
        const out = state.loopStatusStdout || '';
        return { code: 0, stdout: out, stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
}

function makeCx(pending) {
  const cx = {
    notify() {},
    spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); },
    timer: { every() { return { cancel() {} }; } },
  };
  return cx;
}

async function settle(pending) {
  while (pending.length) await pending.shift();
}

function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    _map: m,
  };
}

describe('aflt sessions afspace helpers', () => {
  it('mod.json title is aflt sessions', () => {
    assert.equal(modJson.title, 'aflt sessions');
  });

  it('normalizes names: default → null, invalid → null', async () => {
    const a = await importAfspace();
    assert.equal(a.normalizeAfltSpace(null), null);
    assert.equal(a.normalizeAfltSpace(''), null);
    assert.equal(a.normalizeAfltSpace('default'), null);
    assert.equal(a.normalizeAfltSpace('(default)'), null);
    assert.equal(a.normalizeAfltSpace('../x'), null);
    assert.equal(a.normalizeAfltSpace('a/b'), null);
    assert.equal(a.normalizeAfltSpace(' scratch-composer '), 'scratch-composer');
    assert.equal(a.afltSpaceLabel(null), '(none)');
    assert.equal(a.afltSpaceLabel('lab'), 'lab');
  });

  it('builds --space args only for named spaces', async () => {
    const a = await importAfspace();
    assert.deepEqual(a.afltSpaceArgs(null), []);
    assert.deepEqual(a.withAfltSpace(['ls', '--json', '--all'], null), ['ls', '--json', '--all']);
    assert.deepEqual(a.withAfltSpace(['resume', 't', '--no-open'], 'lab'), ['--space', 'lab', 'resume', 't', '--no-open']);
  });

  it('parses aflt space ls --json as named spaces only', async () => {
    const a = await importAfspace();
    const p = a.parseAfltSpaceList(spaceListJson(['zeta', 'alpha', 'bad/name']));
    assert.equal(p.error, null);
    assert.deepEqual(p.names, ['alpha', 'zeta']);
    assert.deepEqual(a.afltSpaceOptions(p.names), ['alpha', 'zeta']);
    assert.equal(a.parseAfltSpaceList('nope').error, 'parse failed');
    assert.equal(a.parseAfltSpaceList('{}').error, 'bad json');
  });

  it('resolves a vanished space to null with missing=true', async () => {
    const a = await importAfspace();
    assert.deepEqual(a.resolveAfltSpace('lab', ['lab']), { space: 'lab', missing: false });
    assert.deepEqual(a.resolveAfltSpace('gone', ['lab']), { space: null, missing: true });
    assert.deepEqual(a.resolveAfltSpace(null, []), { space: null, missing: false });
  });

  it('chooseAfltSpace: remembered if valid, else alphabetical first (re-sorts input)', async () => {
    const a = await importAfspace();
    assert.equal(a.chooseAfltSpace('lab', ['scratch-composer', 'lab']), 'lab');
    assert.equal(a.chooseAfltSpace('gone', ['scratch-composer', 'lab']), 'lab');
    assert.equal(a.chooseAfltSpace(null, ['scratch-composer', 'lab']), 'lab');
    // Out-of-order input must still pick alphabetical first.
    assert.equal(a.chooseAfltSpace(null, ['zeta', 'mid', 'alpha']), 'alpha');
    assert.equal(a.chooseAfltSpace('default', ['zeta', 'alpha']), 'alpha');
    assert.deepEqual(a.parseAfltSpaceList(spaceListJson(['zeta', 'mid', 'alpha'])).names, [
      'alpha',
      'mid',
      'zeta',
    ]);
    assert.equal(a.chooseAfltSpace(null, []), null);
    assert.equal(a.chooseAfltSpace('lab', []), null);
  });

  it('loads and saves through Web Storage, tolerating missing/broken storage', async () => {
    const a = await importAfspace();
    const st = memoryStorage();
    assert.equal(a.loadAfltSpace(st), null);
    assert.equal(a.saveAfltSpace(st, 'lab'), true);
    assert.equal(st.getItem(a.SPACE_STORAGE_KEY), 'lab');
    assert.equal(a.loadAfltSpace(st), 'lab');
    a.saveAfltSpace(st, null);
    assert.equal(st.getItem(a.SPACE_STORAGE_KEY), '');
    assert.equal(a.loadAfltSpace(st), null);
    assert.equal(a.loadAfltSpace(null), null);
    assert.equal(a.saveAfltSpace(undefined, 'lab'), false);
    const broken = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
    assert.equal(a.loadAfltSpace(broken), null);
    assert.equal(a.saveAfltSpace(broken, 'lab'), false);
  });
});

describe('aflt sessions panel: aflt space picker', () => {
  let state;
  let prevStorage;

  beforeEach(() => {
    prevStorage = globalThis.localStorage;
    state = {
      calls: [],
      notes: [],
      spaceNames: ['lab', 'scratch-composer'],
      sessionsBySpace: { lab: ['lab-one', 'lab-two'], 'scratch-composer': ['scratch-one'] },
    };
    globalThis.__afHost = makeHost(state);
  });

  afterEach(() => {
    delete globalThis.__afHost;
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  });

  async function start(storage) {
    globalThis.localStorage = storage;
    const { default: AfSessions } = await importMain();
    const pending = [];
    const cx = makeCx(pending);
    const view = new AfSessions();
    view.init({}, cx);
    await settle(pending);
    return { view, cx, pending };
  }

  it('every aflt call goes through the space-aware wrapper (static check)', () => {
    const direct = mainSrc.match(/execAf\(\s*\[[^\]]*\]/g) || [];
    // Only `aflt space ls` (space-independent) may call execAf directly.
    assert.deepEqual(direct, ['execAf(["space", "ls", "--json"]']);
    assert.match(mainSrc, /this\.af\(\["ls", "--json", "--all"\]/);
    assert.match(mainSrc, /this\.af\(\["adopt", title\][^)]*row\.afltSpace\)/);
    assert.match(mainSrc, /this\.af\(\["resume", row\.title, "--no-open"\][^)]*row\.afltSpace\)/);
  });

  it('space picker scroll container matches af-list pattern (static + render ids)', async () => {
    assert.match(mainSrc, /id\("af-space-picker-scroll"\)/);
    assert.match(mainSrc, /id\("af-space-picker-scroll"\)[\s\S]*?\.overflow_y_scrollbar\(\)\s*\.mode\("always"\)/);
    assert.match(mainSrc, /afltSpacePicker[\s\S]*?\.h\(220\)[\s\S]*?\.min_h\(0\)/);
    assert.match(mainSrc, /child\("aflt sessions"\)/);
    assert.doesNotMatch(mainSrc, /child\("af sessions"\)/);
    const { view, cx } = await start(memoryStorage());
    findById(view.render(cx), 'af-space-chip').click({}, cx);
    const tree = view.render(cx);
    assert.ok(findById(tree, 'af-space-picker'));
    assert.ok(findById(tree, 'af-space-picker-scroll'));
  });

  it('auto-selects the first named space when nothing is remembered', async () => {
    const storage = memoryStorage();
    const { view, cx } = await start(storage);
    assert.equal(view.afltSpace, 'lab');
    assert.equal(storage.getItem('afltSpace'), 'lab');
    assert.deepEqual(state.calls.find((a) => a.includes('--all')), ['--space', 'lab', 'ls', '--json', '--all']);
    assert.deepEqual(view.sessions.map((s) => s.title).sort(), ['lab-one', 'lab-two']);
    const chip = findById(view.render(cx), 'af-space-chip');
    assert.ok(chip);
    assert.match(textOf({ __node: chip }), /lab/);
    assert.doesNotMatch(textOf(view.render(cx)), /\bdefault\b/i);
  });

  it('picking a space persists it, passes --space to ls, and tags rows', async () => {
    const storage = memoryStorage();
    const { view, cx, pending } = await start(storage);
    // Open picker via the chip, then click the "scratch-composer" option.
    findById(view.render(cx), 'af-space-chip').click({}, cx);
    assert.equal(view.afltSpacePickerOpen, true);
    const tree = view.render(cx);
    assert.equal(findById(tree, 'af-space-opt-(default)'), null);
    assert.equal(findById(tree, 'af-space-opt-default'), null);
    assert.ok(findById(tree, 'af-space-opt-scratch-composer'));
    findById(tree, 'af-space-opt-scratch-composer').click({}, cx);
    await settle(pending);
    assert.equal(view.afltSpace, 'scratch-composer');
    assert.equal(view.afltSpacePickerOpen, false);
    assert.equal(storage.getItem('afltSpace'), 'scratch-composer');
    const lsCalls = state.calls.filter((a) => a.includes('--all'));
    assert.deepEqual(lsCalls.pop(), ['--space', 'scratch-composer', 'ls', '--json', '--all']);
    assert.deepEqual(view.sessions.map((s) => s.title), ['scratch-one']);
    assert.ok(view.sessions.every((s) => s.afltSpace === 'scratch-composer'));
    assert.match(textOf({ __node: findById(view.render(cx), 'af-space-chip') }), /scratch-composer/);
  });

  it('restores the saved space on start', async () => {
    const { view } = await start(memoryStorage({ afltSpace: 'scratch-composer' }));
    assert.equal(view.afltSpace, 'scratch-composer');
    assert.deepEqual(state.calls.find((a) => a.includes('--all')), [
      '--space',
      'scratch-composer',
      'ls',
      '--json',
      '--all',
    ]);
  });

  it('resume and adopt run in the row\'s space', async () => {
    const { view, cx, pending } = await start(memoryStorage({ afltSpace: 'lab' }));
    const row = view.sessions[0];
    view.onRowClick(row, cx);
    await settle(pending);
    assert.ok(state.calls.some((a) => a.join(' ') === `--space lab resume ${row.title} --no-open`), JSON.stringify(state.calls));
    await view.adoptAndFocus(row, cx);
    await settle(pending);
    assert.ok(state.calls.some((a) => a.join(' ') === `--space lab adopt ${row.title}`));
  });

  it('loop container rows show loop status instead of resuming', async () => {
    const { view, cx, pending } = await start(memoryStorage({ afltSpace: 'lab' }));
    const row = { ...view.sessions[0], title: 'loop-demo', kind: 'loop', loopName: 'demo' };
    view.onRowClick(row, cx);
    await settle(pending);
    const joined = state.calls.map((a) => a.join(' '));
    assert.ok(joined.includes('--space lab loop status demo'), JSON.stringify(state.calls));
    assert.ok(!joined.some((c) => c.includes('resume loop-demo')));
    assert.equal(state.notes.at(-1).title, 'aflt loop demo');
  });

  it('loop container notification includes approval gate banner and approve command', async () => {
    state.loopStatusStdout = [
      '================================================================',
      'WAITING FOR APPROVAL: loop gated',
      '  Next phase: m1 (gate: approve)',
      '  Passed: 1/3 phases',
      '  Approve and continue:  aflt loop approve gated && aflt loop resume gated',
      '================================================================',
    ].join('\n');
    const { view, cx, pending } = await start(memoryStorage({ afltSpace: 'lab' }));
    const row = { ...view.sessions[0], title: 'loop-gated', kind: 'loop', loopName: 'gated' };
    view.onRowClick(row, cx);
    await settle(pending);
    const body = state.notes.at(-1).body;
    assert.match(body, /WAITING FOR APPROVAL/);
    assert.match(body, /Next phase: m1/);
    assert.match(body, /aflt loop approve gated/);
  });

  it('live headless rows are not resumed', async () => {
    const { view, cx, pending } = await start(memoryStorage({ afltSpace: 'lab' }));
    const row = { ...view.sessions[0], headlessRunning: true, herdr: { runtime: 'exited' } };
    view.onRowClick(row, cx);
    await settle(pending);
    assert.ok(!state.calls.some((a) => a.includes('resume')), JSON.stringify(state.calls));
    assert.match(state.notes.at(-1).title, /running headless/);
  });

  it('falls to the first remaining space with a toast when the saved space disappears', async () => {
    state.spaceNames = ['scratch-composer'];
    const storage = memoryStorage({ afltSpace: 'lab' });
    const { view } = await start(storage);
    assert.equal(view.afltSpace, 'scratch-composer');
    assert.equal(storage.getItem('afltSpace'), 'scratch-composer');
    assert.equal(state.notes.length, 1);
    assert.equal(state.notes[0].level, 'warning');
    assert.equal(state.notes[0].title, 'aflt sessions');
    assert.match(state.notes[0].body, /"lab" no longer exists/);
    assert.match(state.notes[0].body, /scratch-composer/);
    assert.deepEqual(state.calls.find((a) => a.includes('--all')), [
      '--space',
      'scratch-composer',
      'ls',
      '--json',
      '--all',
    ]);
    assert.deepEqual(view.sessions.map((s) => s.title), ['scratch-one']);
  });

  it('with zero spaces: no pick, no bare ls, empty-state create hint', async () => {
    state.spaceNames = [];
    const { view, cx } = await start(memoryStorage());
    assert.equal(view.afltSpace, null);
    assert.equal(view.afltSpacesLoaded, true);
    assert.equal(state.calls.some((a) => a.includes('--all')), false);
    assert.match(textOf(view.render(cx)), /No spaces yet — create one with: aflt space create <name>/);
    assert.match(textOf({ __node: findById(view.render(cx), 'af-space-chip') }), /\(none\)/);
  });

  it('works without localStorage (selection lives for the session only)', async () => {
    const { view, cx, pending } = await start(undefined);
    assert.equal(view.afltSpace, 'lab');
    view.pickAfltSpace('scratch-composer', cx);
    await settle(pending);
    assert.equal(view.afltSpace, 'scratch-composer');
  });
});
