'use strict';

/**
 * Live view polish: the help screen is generated from the key table, long
 * status text wraps instead of being cut, the model picker names its list
 * honestly, and the footer keeps P and d and drops the lowest-priority hints
 * first. Frames come from real Ink on fake terminal streams of a chosen width.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');

const { createLiveStore, flashLinesFor } = require('../lib/interactive/live/store');
const { createLiveApp } = require('../lib/interactive/live/app');
const { selectableRows } = require('../lib/interactive/live/rows');
const keymap = require('../lib/interactive/live/keymap');
const fixture = require('../lib/interactive/live/fixture');
const engineModels = require('../lib/engine-models');
const { diagnoseLoop } = require('../lib/loop-diagnose');
const { loadInk } = require('../lib/interactive/ink-load');
const { jargonHits } = require('../lib/interactive/wizard/plain');

const DASHBOARD = 'http://127.0.0.1:8790/';

function makeStore(opts = {}) {
  const store = createLiveStore({
    services: fixture.fixtureServices(opts.services || {}),
    loopActions: {},
    sessionActions: {},
    onRequest: () => {},
    formatTime: (iso) => fixture.utcTime(iso),
    headerTime: (iso) => fixture.utcTime(iso, true),
  });
  store.setSnapshot(opts.snapshot || fixture.fixtureSnapshot(), null);
  return store;
}

function variantSnapshot(mutate) {
  const snap = fixture.fixtureSnapshot();
  mutate(snap);
  return snap;
}

/** A snapshot whose first loop is in another state, with a real diagnosis. */
function loopVariant(fields) {
  return variantSnapshot((s) => {
    const l = s.loops.loops[0];
    Object.assign(l, { runnerPid: null, lock: null, lockAlive: false }, fields);
    l.diagnosis = diagnoseLoop(l, { space: 'quick-cli' });
  });
}

const STATES = [
  fixture.fixtureSnapshot(),
  loopVariant({ status: 'paused' }),
  loopVariant({ status: 'stopped' }),
  loopVariant({ status: 'needs_human', lastError: 'blocked' }),
  loopVariant({ status: 'failed', lastError: 'budget maxRuns exceeded (5/5)' }),
  loopVariant({ status: 'failed', lastError: 'phase m1-count: tests failed' }),
  loopVariant({ status: 'completed' }),
];

const OVERLAYS = [{ type: 'help' }, { type: 'log' }, { type: 'model' }, { type: 'confirm' }, { type: 'projects', items: [] }, { type: 'limits', items: [] }, { type: 'input', hint: 'a number' }];

/** Whitespace-collapsed text, so wrapping does not matter when looking for a phrase. */
function squash(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function fakeStdout(columns, rows) {
  const s = new EventEmitter();
  Object.assign(s, { columns, rows, isTTY: true, frames: [] });
  s.write = (d) => {
    s.frames.push(String(d));
    return true;
  };
  return s;
}

function fakeStdin() {
  const s = new EventEmitter();
  Object.assign(s, { isTTY: true, setEncoding() {}, setRawMode() {}, ref() {}, unref() {}, resume() {}, pause() {}, read: () => null });
  return s;
}

describe('help: generated from the key table', () => {
  it('lists every key the handler accepts, grouped by area, with a short description', () => {
    const { sections } = keymap.helpSections();
    assert.deepEqual(
      sections.map((s) => s.id),
      ['move', 'loops', 'sessions', 'space-rows', 'projects', 'spaces', 'views', 'general', 'overlay']
    );
    const textOf = (id) => sections.find((s) => s.id === id).items.map((i) => `${i.key}:${i.text}`).join('\n');
    assert.match(textOf('move'), /enter:.*fold/);
    assert.match(textOf('move'), /!:.*needs you/);
    assert.match(textOf('loops'), /a:.*approve/);
    assert.match(textOf('loops'), /m:.*model/);
    assert.match(textOf('loops'), /L:.*limits/);
    assert.match(textOf('sessions'), /o:.*Herdr/);
    assert.match(textOf('sessions'), /s:.*message/);
    assert.match(textOf('views'), /l:.*log/);
    assert.match(textOf('views'), /P:.*project/);
    assert.match(textOf('views'), /d:.*dashboard/);
    assert.match(textOf('views'), /M:.*making-of/);
    assert.match(textOf('general'), /n:.*new/);
    assert.match(textOf('general'), /q:.*leave/);
    assert.match(textOf('general'), /b:.*bell/);
    assert.match(textOf('general'), /h:.*highlight/);
    for (const s of sections) for (const i of s.items) assert.ok(i.text.length > 3 && i.text.length < 110, `${i.key}: ${i.text}`);
  });

  it('every key bound anywhere (every row type, state and overlay) appears in help', () => {
    const { sections } = keymap.helpSections();
    const helpKeys = sections.flatMap((s) => s.items.map((i) => i.key));
    const helpText = sections.flatMap((s) => s.items.map((i) => `${i.key}:${i.text}`)).join('\n');
    const NAMED = { up: '↑', down: '↓', enter: 'enter', escape: 'esc', pageup: 'PgUp', pagedown: 'PgDn' };
    const check = (entries, where) => {
      for (const e of entries) {
        const key = e.helpDisplay || e.display;
        if (key) {
          assert.ok(helpKeys.includes(key), `${where}: "${key}" (${e.label}) is missing from help`);
          assert.ok(helpText.includes(e.help), `${where}: the help for "${key}" is missing`);
        }
        for (const t of e.keys) {
          const shown = NAMED[t] || t;
          assert.ok(helpKeys.some((k) => k.includes(shown)), `${where}: token ${t} is not shown in help`);
        }
      }
    };
    let rowsChecked = 0;
    for (const snap of STATES) {
      for (const dashboardUrl of [null, DASHBOARD]) {
        const store = makeStore({ snapshot: snap, services: { findDashboard: () => dashboardUrl } });
        for (const row of selectableRows(store.rows())) {
          store.state.selectedKey = row.key;
          check(store.keysForSelected(), row.key);
          rowsChecked += 1;
        }
      }
    }
    assert.ok(rowsChecked > 30);
    for (const o of OVERLAYS) check(keymap.overlayKeys(o), `overlay ${o.type}`);
    check(keymap.keysFor(null, { rowCount: 0, collectError: 'x' }), 'no rows, status error');
  });

  it('the help screen shows the legend and every area, scrolls, and fits the width (no jargon)', async () => {
    const { sections, legend } = keymap.helpSections();
    for (const word of ['running', 'not running', 'waiting for you', 'paused', 'stopped', 'finished', 'failed', 'idle', 'not started']) {
      assert.ok(legend.split(' · ').includes(word), `legend has ${word}`);
    }
    for (const columns of [60, 100, 200]) {
      const store = makeStore();
      await store.handleToken('?');
      const seen = [];
      for (let guard = 0; guard < 40; guard++) {
        const v = store.view({ columns, rows: 24 });
        assert.ok(v.full, 'help takes the whole body');
        assert.match(v.full.title, /^Keys/);
        for (const l of v.full.lines) {
          assert.ok(l.text.length <= columns - 4, `${columns} columns: "${l.text}"`);
          seen.push(l.text);
        }
        if (store.state.overlay.scroll >= store.state.overlay.scrollMax) break;
        await store.handleToken('pagedown');
      }
      const all = squash(seen.join('\n'));
      assert.ok(all.startsWith('Status words:'), 'the legend comes first');
      assert.ok(all.includes(squash(legend)), `${columns}: legend in full`);
      for (const s of sections) {
        assert.ok(all.includes(s.title), `${columns}: ${s.title}`);
        for (const i of s.items) assert.ok(all.includes(squash(`${i.key} ${i.text}`)), `${columns}: ${i.key} ${i.text}`);
      }
      // "space" is the product's own word for the one key that zips and deletes a whole space.
      const spacePhrase = ['spaces', 'space-rows']
        .flatMap((id) => (sections.find((x) => x.id === id) || { items: [] }).items.map((i) => squash(`${i.key} ${i.text}`)));
      const spaceTitles = sections.filter((s) => s.id === 'spaces' || s.id === 'space-rows').map((s) => squash(s.title));
      // Help pages can split an item across two screens, so judge each screen line and skip lines that are part of a space-key item or its section title.
      const outside = seen
        .map(squash)
        .filter((l) => l && !spacePhrase.some((k) => k.includes(l)) && !spaceTitles.includes(l));
      const spaceWordOk = (l) => /whole space|this space|zipped space|fleet home/i.test(l);
      const jargonOutside = outside.filter((l) => !spaceWordOk(l) && jargonHits(l).length);
      assert.deepEqual(jargonOutside, []);
      await store.handleToken('escape');
      assert.equal(store.state.overlay, null);
    }
  });

  it('↑↓, PgUp and PgDn scroll the help and stop at both ends', async () => {
    const store = makeStore();
    await store.handleToken('?');
    const size = { columns: 100, rows: 24 };
    let v = store.view(size);
    const max = store.state.overlay.scrollMax;
    assert.ok(max > 0, 'help is longer than 24 rows');
    assert.equal(store.state.overlay.scroll, 0);
    assert.match(v.footerText, /↑↓ PgUp PgDn scroll {2}b bell on\/off {2}h highlight on\/off {2}esc close/);
    await store.handleToken('down');
    assert.equal(store.state.overlay.scroll, 1);
    await store.handleToken('up');
    await store.handleToken('up');
    assert.equal(store.state.overlay.scroll, 0);
    await store.handleToken('pagedown');
    assert.equal(store.state.overlay.scroll, Math.min(10, max));
    for (let i = 0; i < 20; i++) await store.handleToken('pagedown');
    v = store.view(size);
    assert.equal(store.state.overlay.scroll, max);
    assert.ok(v.full.lines.some((l) => /bell/.test(l.text)), 'the end of the help shows the settings');
    await store.handleToken('b');
    assert.equal(store.state.prefs.bell, false);
    assert.match(squash(store.view({ columns: 100, rows: 24 }).full.lines.map((l) => l.text).join(' ')), /bell off/);
  });
});

describe('status text wraps to the width instead of being cut', () => {
  let loaded;
  before(async () => {
    loaded = await loadInk();
  });

  /** One real Ink frame at `columns` x `rows` (debug mode: the last write is the whole frame). */
  function frameAt(store, columns, rows) {
    const { LiveApp } = createLiveApp(loaded);
    const stdout = fakeStdout(columns, rows);
    const instance = loaded.ink.render(loaded.React.createElement(LiveApp, { store, noColor: true, size: { columns, rows } }), {
      stdout,
      stdin: fakeStdin(),
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
    });
    try {
      return stdout.frames[stdout.frames.length - 1];
    } finally {
      instance.unmount();
    }
  }

  const LONG_REASON =
    'phase m1-count: the test run reported 14 failures in test/count.test.js, mostly because the count command ' +
    'prints the total before the per-file lines and ignores the --json flag; see the log for the full output and ' +
    'the three stack traces that follow. The engine also warned that the working folder had uncommitted changes.';

  function longSnapshot() {
    return loopVariant({ status: 'failed', lastError: LONG_REASON });
  }

  for (const columns of [120, 200]) {
    it(`a long reason is shown in full at ${columns} columns (no cut at a fixed width)`, () => {
      const store = makeStore({ snapshot: longSnapshot() });
      const v = store.view({ columns, rows: 40 });
      const rightWidth = columns - v.leftWidth - 4;
      const text = v.detail.lines.map((l) => l.text);
      for (const t of text) assert.ok(t.length <= rightWidth, `"${t}" is wider than the pane (${rightWidth})`);
      assert.ok(squash(text.join(' ')).includes(`Reason: ${squash(LONG_REASON)}`), 'the whole reason is there');
      assert.ok(!text.some((t) => t.includes('…')));
      const frame = frameAt(store, columns, 40);
      assert.match(frame, /Reason: phase m1-count: the test run/);
      assert.match(frame, /uncommitted/);
      assert.match(frame, /changes\./);
      assert.ok(!text.some((t) => t.includes('…')), 'detail lines are not cut with an ellipsis when the pane is wide enough');
    });

    it(`every loop and step status reads in full in the list at ${columns} columns`, () => {
      const store = makeStore();
      const v = store.view({ columns, rows: 30 });
      const lines = v.list.map((l) => l.segs.map((s) => s.text).join(''));
      assert.ok(lines.some((t) => /loop · waiting for you \(approval\)$/.test(t.trimEnd())), lines.join('\n'));
      assert.ok(lines.some((t) => /plan-next\s+not started/.test(t.trimEnd())));
      const frame = frameAt(store, columns, 30);
      assert.match(frame, /loop · waiting for you \(approval\)/);
      assert.match(frame, /plan-next\s+not started/);
      for (const line of frame.split('\n')) assert.ok(line.length <= columns, `${columns}: "${line}"`);
    });
  }

  it('a note and an acceptance text are wrapped too, not cut at 160 or 300 characters', () => {
    const longNote = `${'The engine could not use the chosen model, so it switched to Auto for this step. '.repeat(4)}End of note.`;
    const snap = variantSnapshot((s) => {
      s.loops.loops[0].warnings = [{ code: 'model-fallback', message: longNote }];
      s.loops.loops[0].phases[1].acceptance = `${'It counts every line. '.repeat(25)}Done.`;
    });
    const store = makeStore({ snapshot: snap });
    const note = squash(store.view({ columns: 200, rows: 60 }).detail.lines.map((l) => l.text).join(' '));
    assert.ok(note.includes(squash(longNote)));
    store.state.selectedKey = 'phase:quick-cli/quick-cli:m1-count';
    const phase = squash(store.view({ columns: 200, rows: 60 }).detail.lines.map((l) => l.text).join(' '));
    assert.ok(phase.includes(squash(`Done when: ${'It counts every line. '.repeat(25)}Done.`)));
  });

  it('only a terminal that is genuinely too narrow cuts the text, with an ellipsis', () => {
    const store = makeStore();
    const frame = frameAt(store, 70, 30);
    assert.match(frame, /…/, 'the loop row is cut with an ellipsis at 70 columns');
    for (const line of frame.split('\n')) assert.ok(line.length <= 70, `"${line}"`);
    const wide = frameAt(store, 200, 30);
    assert.doesNotMatch(wide, /…/, 'at 200 columns loop status and the reason fit without an ellipsis');
  });

  it('a long message under the list wraps to the width (three lines at most, then an ellipsis)', () => {
    const message = 'Could not approve quick-cli-2: the loop file changed on disk since it was started, so run `aflt loop status` and check which steps it still has before approving it again.';
    assert.deepEqual(flashLinesFor('', 100), ['']);
    for (const columns of [120, 200]) {
      const store = makeStore();
      store.state.flash = message;
      const v = store.view({ columns, rows: 30 });
      assert.equal(squash(v.flashLines.join(' ')), message, `${columns}: shown in full`);
      assert.ok(v.flashLines.every((t) => t.length <= columns - 2));
      assert.equal(v.flashLines.length, columns === 120 ? 2 : 1);
      assert.equal(v.bodyHeight, 30 - 2 - 1 - v.flashLines.length, 'the body gives the lines their room (legend row)');
      const frame = frameAt(store, columns, 30);
      assert.ok(squash(frame).includes(message.slice(0, 50)));
      assert.ok(squash(frame).includes(message.slice(-40)));
      assert.ok(!v.flashLines.some((t) => t.includes('…')), 'flash text is shown in full at this width');
    }
    const store = makeStore();
    store.state.flash = message.repeat(4);
    const narrow = store.view({ columns: 60, rows: 30 });
    assert.equal(narrow.flashLines.length, 3);
    assert.ok(narrow.flashLines[2].endsWith('…'));
  });

  it('detail text that does not fit the height ends with an ellipsis line', () => {
    const store = makeStore({ snapshot: longSnapshot() });
    const v = store.view({ columns: 100, rows: 14 });
    assert.equal(v.detail.lines[v.detail.lines.length - 1].text, '…');
    assert.equal(v.detail.lines.length, v.bodyHeight - 2 - 1);
  });
});

describe('model picker names its list honestly', () => {
  async function pickerText(engineLoopKey, list) {
    const store = makeStore({ services: { listModels: async () => list } });
    store.state.selectedKey = engineLoopKey;
    await store.handleToken('m');
    const o = store.state.overlay;
    await until(() => o.models);
    return store.view({ columns: 140, rows: 30 }).detail.lines.map((l) => l.text).join('\n');
  }

  async function until(fn) {
    for (let i = 0; i < 2000 && !fn(); i++) await new Promise((r) => setTimeout(r, 1));
    assert.ok(fn(), 'timed out');
  }

  const CURSOR = 'loop:quick-cli/quick-cli';
  const COPILOT = 'loop:quick-cli/quick-cli-2';
  const AUTO = [{ id: 'auto', name: 'Auto' }];

  it("the built-in fallback says it is aflt's own list and that the engine could not be asked", async () => {
    const text = await pickerText(CURSOR, { source: 'builtin', models: AUTO, message: "Couldn't reach cursor-agent; only Auto is known to work." });
    assert.match(text, /Cursor · built-in list \(couldn't ask Cursor for its models\) \(1\)/);
    assert.doesNotMatch(text, /saved list/);
    assert.match(text, /Couldn't reach cursor-agent/);
  });

  it('a live list, a saved list and a stale saved list are each named as what they are', async () => {
    assert.match(await pickerText(CURSOR, { source: 'live', models: AUTO }), /Cursor · live list from Cursor \(1\)/);
    assert.match(await pickerText(CURSOR, { source: 'cache', models: AUTO }), /Cursor · saved Cursor list \(refreshed daily\) \(1\)/);
    assert.match(await pickerText(CURSOR, { source: 'cache', stale: true, models: AUTO }), /saved Cursor list \(couldn't refresh it\)/);
  });

  it("Copilot has no list command, so its known list is not called a failure", async () => {
    const text = await pickerText(COPILOT, { source: 'builtin', models: AUTO });
    assert.match(text, /Copilot · known Copilot models/);
    assert.doesNotMatch(text, /couldn't ask/);
  });

  it('describeModelList is the one wording the live view and the wizard share', () => {
    assert.equal(engineModels.describeModelList('cursor', null), 'listing models…');
    assert.equal(engineModels.describeModelList('cursor', { source: 'builtin' }), "built-in list (couldn't ask Cursor for its models)");
    assert.equal(engineModels.describeModelList('opencode', { source: 'builtin' }), "built-in list (couldn't ask OpenCode for its models)");
    assert.equal(engineModels.describeModelList('copilot', { source: 'builtin' }), 'known Copilot models');
    assert.equal(engineModels.describeModelList('opencode', { source: 'live' }), 'live list from OpenCode');
    for (const text of ['live', 'cache', 'builtin'].map((source) => engineModels.describeModelList('cursor', { source }))) {
      assert.deepEqual(jargonHits(text), []);
    }
  });
});

describe('footer hints: P and d, priority, fit', () => {
  const COLUMNS = [60, 80, 100, 120, 200];

  function footerFor(store, rowKey, columns) {
    store.state.selectedKey = rowKey;
    return store.view({ columns, rows: 30 });
  }

  it('P and d are in the footer at 100 columns for the row types where the keys work', () => {
    const store = makeStore({ services: { findDashboard: () => DASHBOARD } });
    for (const key of ['loop:quick-cli/quick-cli', 'phase:quick-cli/quick-cli:m1-count', 'session:quick-cli/doc', 'session:quick-cli/fix']) {
      const v = footerFor(store, key, 100);
      assert.match(v.footerText, /P projects/, key);
      assert.match(v.footerText, /d dashboard/, key);
      assert.ok(v.footerText.length + 1 <= 100, `${key}: ${v.footerText.length + 1} columns`);
      assert.match(v.footerText, /q quit( {2}R restore)?( {2}S spaces)?$/);
    }
  });

  it('they use the same short words as help; P shows only with two projects, d always', async () => {
    const withBoth = makeStore({ services: { findDashboard: () => DASHBOARD } });
    const entries = withBoth.keysForSelected();
    const help = keymap.helpSections().sections.flatMap((s) => s.items);
    for (const [key, label] of [['P', 'projects'], ['d', 'dashboard']]) {
      assert.equal(entries.find((e) => e.display === key).label, label);
      assert.ok(help.some((i) => i.key === key && new RegExp(label === 'projects' ? 'project' : 'dashboard').test(i.text)));
    }
    const none = makeStore({ services: { findDashboard: () => null, listProjects: () => ['quick-cli'] }, snapshot: variantSnapshot((s) => delete s.spaces) });
    const footer = none.view({ columns: 200, rows: 30 }).footerText;
    assert.doesNotMatch(footer, /P projects/);
    assert.match(footer, /d dashboard/);
    assert.equal(await none.handleToken('P'), false);
  });

  it('the footer fits every width, and a narrower one only loses hints of lower or equal priority', () => {
    for (const snap of STATES) {
      const store = makeStore({ snapshot: snap, services: { findDashboard: () => DASHBOARD } });
      for (const row of selectableRows(store.rows())) {
        store.state.selectedKey = row.key;
        const all = store.keysForSelected();
        for (const columns of COLUMNS) {
          const v = store.view({ columns, rows: 30 });
          const shown = v.footer.map((k) => k.key);
          assert.ok(v.footerText.length + 1 <= columns || shown.length === 1, `${row.key} at ${columns}: "${v.footerText}"`);
          const kept = all.filter((k) => shown.includes(k.display));
          const dropped = all.filter((k) => !shown.includes(k.display));
          for (const d of dropped) for (const k of kept) assert.ok(k.priority >= d.priority, `${row.key} at ${columns}: dropped ${d.display} (${d.priority}) but kept ${k.display} (${k.priority})`);
          assert.ok(shown.includes('q') && shown.includes('?'), `q and ? stay at ${columns}`);
        }
      }
    }
  });

  it('the least useful hints go first: making-of, limits, then jump-to-alert, log, before P and d', () => {
    const store = makeStore({ services: { findDashboard: () => DASHBOARD } });
    store.state.selectedKey = 'loop:quick-cli/quick-cli';
    const order = [];
    let previous = new Set(store.keysForSelected().map((k) => k.display));
    for (let columns = 200; columns >= 40; columns -= 2) {
      const now = new Set(store.view({ columns, rows: 30 }).footer.map((k) => k.key));
      for (const k of previous) if (!now.has(k)) order.push(k);
      previous = now;
    }
    assert.deepEqual(order.slice(0, 3), ['v', 'D', 'A'], 'show archived, delete and archive go first');
    assert.deepEqual(order.slice(3, 7), ['M', 'L', '!', 'l']);
    assert.ok(order.indexOf('P') > order.indexOf('l'));
    assert.ok(order.indexOf('d') > order.indexOf('l'));
    assert.ok(order.indexOf('q') === -1 || order.indexOf('q') > order.indexOf('P'));
  });
});
