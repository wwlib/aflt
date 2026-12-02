'use strict';

/** Loops detail: Stop is red only while a loop can be stopped. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const ui = require('../templates/dashboard/dashboard.js');

function stopButton(html) {
  const m = html.match(/<button[^>]*data-loop-action="stop"[^>]*>Stop<\/button>/);
  assert.ok(m, 'stop button rendered');
  return m[0];
}
function pauseButton(html) {
  const m = html.match(/<button[^>]*data-loop-action="pause"[^>]*>Pause<\/button>/);
  assert.ok(m, 'pause button rendered');
  return m[0];
}

function resumeButton(html) {
  const m = html.match(/<button[^>]*data-loop-action="resume"[^>]*>/);
  assert.ok(m, 'resume button rendered');
  return m[0];
}

describe('Loops detail Stop button state', () => {
  it('disables Resume on completed; enables Resume on failed/stopped', () => {
    const completed = ui.renderLoopDetailHtml({ name: 'demo', status: 'completed', pipeline: [] });
    assert.match(resumeButton(completed), /\sdisabled\b/);
    for (const status of ['failed', 'stopped']) {
      const html = ui.renderLoopDetailHtml({ name: 'demo', status, pipeline: [] });
      assert.doesNotMatch(resumeButton(html), /disabled/);
      assert.equal(ui.loopCanResume({ status }), true);
    }
    assert.equal(ui.loopCanResume({ status: 'completed' }), false);
  });

  for (const status of ['completed', 'failed', 'stopped']) {
    it(`is neutral and disabled for a ${status} loop`, () => {
      const html = ui.renderLoopDetailHtml({ name: 'demo', status, pipeline: [] });
      const stop = stopButton(html);
      assert.doesNotMatch(stop, /\bdanger\b/);
      assert.match(stop, /class="loops-btn subtle"/);
      assert.match(stop, /\sdisabled\b/);
      assert.match(stop, new RegExp('title="Loop is ' + status + '; nothing to stop"'));
      assert.match(pauseButton(html), /\sdisabled\b/);
    });
  }

  for (const status of ['running', 'pending', 'waiting', 'paused', 'needs_human']) {
    it(`stays the red, enabled action for a ${status} loop`, () => {
      const html = ui.renderLoopDetailHtml({ name: 'demo', status, pipeline: [] });
      const stop = stopButton(html);
      assert.match(stop, /class="loops-btn danger"/);
      assert.doesNotMatch(stop, /disabled/);
      assert.doesNotMatch(pauseButton(html), /disabled/);
      // Resume only when paused / needs_human (not while running/pending/waiting).
      if (status === 'paused' || status === 'needs_human') {
        assert.doesNotMatch(resumeButton(html), /disabled/);
      } else {
        assert.match(resumeButton(html), /\sdisabled\b/);
      }
    });
  }

  it('stays enabled while a runner is still live on a finished-looking state', () => {
    assert.equal(ui.loopIsFinished({ status: 'completed', runnerPid: 1234 }), false);
    assert.equal(ui.loopIsFinished({ status: 'stopped', schedulerRunning: true }), false);
    assert.equal(ui.loopIsFinished({ status: 'completed' }), true);
    assert.equal(ui.loopIsFinished(null), false);
  });

  it('a status change re-renders the detail pane (sync signature changes)', () => {
    const running = ui.loopSyncSignature({ name: 'demo', status: 'running', updatedAt: 'a' });
    const done = ui.loopSyncSignature({ name: 'demo', status: 'completed', updatedAt: 'a' });
    assert.notEqual(running, done);
  });

  it('terminal Phase: completed is —; failed/stopped show lastPhaseId (last)', () => {
    assert.equal(ui.formatLoopPhaseLabel({ status: 'completed', lastPhaseId: 'plan-next' }), null);
    assert.equal(
      ui.formatLoopPhaseLabel({ status: 'failed', lastPhaseId: 'plan-next', phaseId: null }),
      'plan-next (last)'
    );
    assert.equal(
      ui.formatLoopPhaseLabel({ status: 'stopped', lastPhaseId: 'm3' }),
      'm3 (last)'
    );
    assert.equal(ui.formatLoopPhaseLabel({ status: 'running', phaseId: 'm1' }), 'm1');

    const completed = ui.renderLoopDetailHtml({
      name: 'demo',
      status: 'completed',
      phaseId: null,
      lastPhaseId: 'plan-next',
      pipeline: [],
    });
    assert.match(completed, /<span class="k">Phase<\/span><span class="v">—<\/span>/);
    assert.doesNotMatch(completed, /plan-next/);

    const failed = ui.renderLoopDetailHtml({
      name: 'demo',
      status: 'failed',
      phaseId: null,
      lastPhaseId: 'plan-next',
      pipeline: [],
    });
    assert.match(
      failed,
      /<span class="k">Phase<\/span><span class="v">plan-next \(last\)<\/span>/
    );

    const list = ui.renderLoopsListHtml([
      { name: 'done', status: 'completed', lastPhaseId: 'plan-next', phaseId: null },
      { name: 'bad', status: 'failed', lastPhaseId: 'm2', phaseId: null },
    ]);
    assert.doesNotMatch(list, /data-loop-name="done"[^>]*>[\s\S]*?phase plan-next/);
    assert.match(list, /data-loop-name="bad"[^>]*>[\s\S]*?phase m2 \(last\)/);
  });
});
