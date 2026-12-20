'use strict';

/**
 * Issue #151: per-phase active time on loop progress lines (distinct from loop-cumulative).
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

function clearLoopMod() {
  try {
    delete require.cache[require.resolve('../lib/loop')];
  } catch (_) {
    /* ignore */
  }
}

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

describe('loop phase progress timing (#151)', () => {
  it('tracks per-phase and loop-cumulative active ms across phases', () => {
    clearLoopMod();
    const loop = require('../lib/loop');
    const t = loop._test;

    const state = {
      name: 'book',
      status: 'running',
      phaseId: 'k3-review',
      startedAt: iso(T0),
      activeMs: 10 * MIN,
      runSegmentStartedAt: iso(T0 + 28 * MIN),
      history: [
        { at: iso(T0), event: 'loop.started', phaseId: 'k1-draft' },
        { at: iso(T0), event: 'loop.phase.started', phaseId: 'k1-draft' },
        { at: iso(T0 + 10 * MIN), event: 'loop.phase.passed', phaseId: 'k1-draft' },
        { at: iso(T0 + 10 * MIN), event: 'loop.phase.started', phaseId: 'k3-review' },
      ],
      phases: {
        'k1-draft': {
          id: 'k1-draft',
          status: 'passed',
          activeMs: 10 * MIN,
          runSegmentStartedAt: null,
        },
        'k3-review': {
          id: 'k3-review',
          status: 'running',
          activeMs: 0,
          runSegmentStartedAt: iso(T0 + 28 * MIN),
        },
      },
      definition: { budget: {} },
    };

    const at = T0 + 42 * MIN + 41 * 1000;
    assert.equal(t.phaseActiveElapsedMs(state, 'k1-draft', at), 10 * MIN);
    assert.equal(t.phaseActiveElapsedMs(state, 'k3-review', at), 14 * MIN + 41 * 1000);
    assert.equal(t.activeElapsedMs(state, at), 10 * MIN + 14 * MIN + 41 * 1000);

    const lines = [];
    const orig = process.stderr.write;
    process.stderr.write = (chunk) => {
      lines.push(String(chunk));
      return true;
    };
    try {
      t.printLoopPhaseProgress(state, { id: 'k3-review' }, 'passed', { nowMs: at });
    } finally {
      process.stderr.write = orig;
    }
    const line = lines.join('');
    assert.match(line, /\[loop book\] k3-review passed \(1 attempt\) · phase 14m41s · loop 24m41s/);
  });

  it('pause/resume does not inflate per-phase or loop active time', () => {
    clearLoopMod();
    const loop = require('../lib/loop');
    const t = loop._test;

    const s = {
      status: 'running',
      phaseId: 'm1',
      startedAt: iso(T0),
      activeMs: 5 * MIN,
      runSegmentStartedAt: iso(T0 + 3 * 60 * MIN),
      history: [
        { at: iso(T0), event: 'loop.started', phaseId: 'm1' },
        { at: iso(T0), event: 'loop.phase.started', phaseId: 'm1' },
        { at: iso(T0 + 5 * MIN), event: 'loop.paused', phaseId: 'm1' },
        { at: iso(T0 + 3 * 60 * MIN), event: 'loop.resumed', phaseId: 'm1' },
      ],
      phases: {
        m1: {
          id: 'm1',
          status: 'running',
          activeMs: 5 * MIN,
          runSegmentStartedAt: iso(T0 + 3 * 60 * MIN),
        },
      },
      definition: { budget: {} },
    };

    const at = T0 + 3 * 60 * MIN + 4 * MIN;
    assert.equal(t.activeElapsedMs(s, at), 9 * MIN);
    assert.equal(t.phaseActiveElapsedMs(s, 'm1', at), 9 * MIN);
  });

  it('legacy state without per-phase fields reconstructs from history', () => {
    clearLoopMod();
    const loop = require('../lib/loop');
    const t = loop._test;

    const state = {
      name: 'legacy',
      status: 'completed',
      phaseId: 'p2',
      startedAt: iso(T0),
      completedAt: iso(T0 + 30 * MIN),
      activeMs: 18 * MIN,
      history: [
        { at: iso(T0), event: 'loop.started', phaseId: 'p1' },
        { at: iso(T0), event: 'loop.phase.started', phaseId: 'p1' },
        { at: iso(T0 + 8 * MIN), event: 'loop.phase.passed', phaseId: 'p1' },
        { at: iso(T0 + 8 * MIN), event: 'loop.phase.started', phaseId: 'p2' },
        { at: iso(T0 + 18 * MIN), event: 'loop.phase.passed', phaseId: 'p2' },
        { at: iso(T0 + 30 * MIN), event: 'loop.completed', phaseId: 'p2' },
      ],
      phases: {
        p1: { id: 'p1', status: 'passed', attempts: 1 },
        p2: { id: 'p2', status: 'passed', attempts: 1 },
      },
      definition: { budget: {} },
    };

    assert.equal(t.phaseActiveElapsedMs(state, 'p1', T0 + 60 * MIN), 8 * MIN);
    assert.equal(t.phaseActiveElapsedMs(state, 'p2', T0 + 60 * MIN), 10 * MIN);
    assert.equal(t.activeElapsedMs(state, T0 + 60 * MIN), 18 * MIN);

    const lines = [];
    const orig = process.stderr.write;
    process.stderr.write = (chunk) => {
      lines.push(String(chunk));
      return true;
    };
    try {
      t.printLoopPhaseProgress(state, { id: 'p2' }, 'passed', { nowMs: T0 + 18 * MIN });
    } finally {
      process.stderr.write = orig;
    }
    assert.match(lines.join(''), /phase 10m · loop 18m/);
    assert.doesNotMatch(lines.join(''), /NaN/);
  });

  it('close/open phase segments accumulate separate totals per phase', () => {
    clearLoopMod();
    const loop = require('../lib/loop');
    const t = loop._test;

    const state = {
      name: 'dual',
      status: 'running',
      phaseId: 'p2',
      startedAt: iso(T0),
      activeMs: 3 * MIN,
      runSegmentStartedAt: iso(T0 + 8 * MIN),
      phases: {
        p1: { id: 'p1', status: 'passed', activeMs: 3 * MIN, runSegmentStartedAt: null },
        p2: { id: 'p2', status: 'running', activeMs: 0, runSegmentStartedAt: iso(T0 + 8 * MIN) },
      },
      definition: {},
    };
    const at = T0 + 11 * MIN;
    t.closePhaseRunSegment(state.phases.p2, state, iso(at));
    state.phases.p2.status = 'passed';

    assert.equal(t.phaseActiveElapsedMs(state, 'p1', at), 3 * MIN);
    assert.equal(t.phaseActiveElapsedMs(state, 'p2', at), 3 * MIN);
    assert.equal(t.activeElapsedMs(state, at), 6 * MIN);
  });
});