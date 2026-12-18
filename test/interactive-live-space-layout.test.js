'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { buildRows, spaceExpandKey, locationForRow } = require('../lib/interactive/live/rows');
const { detailFor } = require('../lib/interactive/live/detail');
const { createLiveStore } = require('../lib/interactive/live/store');
const fixture = require('../lib/interactive/live/fixture');

function snapTwoSpaces() {
  const base = fixture.fixtureSnapshot();
  const alpha = JSON.parse(JSON.stringify(base));
  alpha.spaces = [
    { name: 'alpha', home: '/h/alpha', loops: 1, sessions: 0 },
    { name: 'beta', home: '/h/beta', loops: 1, sessions: 0 },
  ];
  const quietLoop = {
    ...base.loops.loops[3],
    name: 'done',
    space: 'alpha',
    home: '/h/alpha',
    status: 'completed',
    phases: [{ id: 'm0', type: 'run', status: 'passed' }],
  };
  const needyLoop = {
    ...base.loops.loops[1],
    name: 'needs',
    space: 'beta',
    home: '/h/beta',
    status: 'waiting',
    gate: { waiting: true, phaseId: 'm2' },
    phases: [{ id: 'm2', type: 'run', status: 'waiting', gate: 'approve' }],
  };
  alpha.loops.loops = [quietLoop, needyLoop];
  alpha.sessions = [];
  return alpha;
}

describe('live view space layout', () => {
  it('sorts spaces that need you first and collapses quiet spaces by default', () => {
    const rows = buildRows(snapTwoSpaces());
    assert.equal(rows[0].type, 'space');
    assert.equal(rows[0].name, 'beta');
    assert.ok(rows[0].needsYou);
    assert.ok(rows[0].expanded);
    const alpha = rows.find((r) => r.type === 'space' && r.name === 'alpha');
    assert.ok(alpha);
    assert.equal(alpha.expanded, false);
    assert.ok(!rows.some((r) => r.key === 'loop:alpha/done'));
  });

  it('expands a collapsed space when expanded state is set', () => {
    const rows = buildRows(snapTwoSpaces(), { expanded: { [spaceExpandKey('alpha')]: true } });
    assert.ok(rows.some((r) => r.key === 'loop:alpha/done'));
  });

  it('shows space and folder at the top of the detail pane', () => {
    const rows = buildRows(fixture.fixtureSnapshot());
    const loop = rows.find((r) => r.key === 'loop:quick-cli/quick-cli');
    const detail = detailFor(loop, {}, { snapshot: fixture.fixtureSnapshot() });
    assert.ok(detail.lines.some((l) => l.text.startsWith('Home: quick-cli')));
    assert.ok(detail.lines.some((l) => l.text.includes('Folder:')));
  });

  it('toggles space fold from the store', async () => {
    const store = createLiveStore({ services: fixture.fixtureServices(), loopActions: {}, sessionActions: {} });
    store.setSnapshot(fixture.fixtureSnapshot(), null);
    const spaceKey = 'space:quick-cli';
    store.state.selectedKey = spaceKey;
    await store.handleToken('enter');
    assert.ok(!store.rows().some((r) => r.type === 'loop'));
    await store.handleToken('enter');
    assert.ok(store.rows().some((r) => r.type === 'loop'));
  });

  it('distinguishes duplicate names with space in keys and location', () => {
    const snap = snapTwoSpaces();
    const rows = buildRows(snap, { expanded: { [spaceExpandKey('alpha')]: true } });
    const a = rows.find((r) => r.key === 'loop:alpha/done');
    const b = rows.find((r) => r.key === 'loop:beta/needs');
    assert.notEqual(a.key, b.key);
    const locA = locationForRow(a, snap);
    const locB = locationForRow(b, snap);
    assert.equal(locA.space, 'alpha');
    assert.equal(locB.space, 'beta');
  });
});