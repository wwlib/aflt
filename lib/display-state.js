'use strict';

/**
 * Shared display-state derivation for live dashboard + memory DASHBOARD.md counts.
 * Registry `status` is unchanged; this is read-only presentation / counting.
 */

const orchestrate = require('./orchestrate');

/**
 * @param {unknown} pid
 * @param {(pid: number) => boolean} [isAlive]
 * @returns {boolean}
 */
function isPidAlive(pid, isAlive) {
  const probe = typeof isAlive === 'function' ? isAlive : orchestrate.defaultIsAlive;
  return probe(pid);
}

/**
 * Derive visual / count state from lifecycle + optional Herdr enrichment + pid liveness.
 * Pure: no I/O.
 *
 * - running — agent is actually working: Herdr OSC 7501 `status` is `working`, or
 *   a live `runPid` (headless). `herdr.runtime` alone means the pane/process is
 *   alive (Herdr Agents panel "idle"), not that the agent is working.
 * - idle — registry `paused`, or `active` but not working (including a live pane
 *   with OSC idle/done/null and no live runPid)
 * - done / failed — from registry `done` (+ lastExit / lastError)
 *
 * @param {object|null|undefined} session
 * @param {object|null|undefined} enrichment  Herdr enrichment or session.herdr
 * @param {{ isAlive?: (pid: number) => boolean }} [opts]
 * @returns {'running'|'idle'|'done'|'failed'}
 */
function deriveDisplayState(session, enrichment, opts = {}) {
  const status = session && session.status ? String(session.status) : 'done';
  const lastExit = session && session.lastExit != null ? Number(session.lastExit) : null;
  const lastError =
    session && session.lastError != null && String(session.lastError).trim() !== ''
      ? String(session.lastError).trim()
      : null;

  if (status === 'done') {
    if (lastError) return 'failed';
    if (lastExit != null && Number.isFinite(lastExit) && lastExit !== 0) return 'failed';
    return 'done';
  }

  if (status === 'paused') return 'idle';

  // active — pane liveness (runtime running/shell) is not the same as working.
  const agentState = orchestrate.agentStateFromHerdr(enrichment);
  if (agentState === 'working') return 'running';
  if (isPidAlive(session && session.runPid, opts.isAlive)) return 'running';
  return 'idle';
}

/**
 * Resolve enrichment for a session: explicit map entry, else persisted session.herdr.
 * @param {object} session
 * @param {Record<string, object>|null|undefined} enrichmentById
 * @returns {object|null}
 */
function enrichmentForSession(session, enrichmentById) {
  if (session && session.id && enrichmentById && enrichmentById[session.id]) {
    return enrichmentById[session.id];
  }
  if (session && session.herdr && typeof session.herdr === 'object') {
    return session.herdr;
  }
  return null;
}

/**
 * Pure mapping of loop lifecycle → display/activity for a loop-root master.
 * Prefer `lib/loop.mapLoopStatusToRootActivity` when lock liveness is known;
 * this helper covers status-only cases (no I/O). Without `runnerLive: true` a
 * running/pending loop is never `running`; phase sessions show their own state.
 *
 * @param {string|null|undefined} loopStatus
 * @param {{ runnerLive?: boolean, waitingGate?: boolean }} [opts]
 * @returns {{ displayState: string, activityState: string }|null}
 */
function deriveLoopRootDisplayState(loopStatus, opts = {}) {
  const status = loopStatus != null ? String(loopStatus) : '';
  if (status === 'completed') return { displayState: 'done', activityState: 'completed' };
  if (status === 'failed') return { displayState: 'failed', activityState: 'failed' };
  if (status === 'stopped') return { displayState: 'idle', activityState: 'idle' };
  if (
    status === 'paused' ||
    status === 'needs_human' ||
    status === 'waiting' ||
    opts.waitingGate
  ) {
    return { displayState: 'idle', activityState: 'waiting' };
  }
  // The loop container is never an agent: it only shows as working while a live
  // runner process holds the loop. Active/pending with no runner is "not running".
  if (opts.runnerLive) return { displayState: 'running', activityState: 'working' };
  if (status === 'running' || status === 'pending') {
    return { displayState: 'idle', activityState: 'idle', notRunning: true };
  }
  return null;
}

/**
 * Pipeline phase status (`loop.buildPhasePipeline`) → display/activity for a
 * phase that has no agent session of its own (History / Graph step nodes).
 * A `running` phase only shows as working while the loop's runner is live.
 *
 * @param {string|null|undefined} phaseStatus
 * @param {{ runnerLive?: boolean }} [opts]
 * @returns {{ displayState: string, activityState: string }}
 */
function deriveLoopPhaseDisplayState(phaseStatus, opts = {}) {
  const status = phaseStatus != null ? String(phaseStatus) : '';
  if (status === 'passed') return { displayState: 'done', activityState: 'completed' };
  if (status === 'failed' || status === 'refused') {
    return { displayState: 'failed', activityState: 'failed' };
  }
  if (status === 'waiting') return { displayState: 'idle', activityState: 'waiting' };
  if (status === 'running' && opts.runnerLive) {
    return { displayState: 'running', activityState: 'working' };
  }
  return { displayState: 'idle', activityState: 'idle' };
}

module.exports = {
  deriveDisplayState,
  deriveLoopRootDisplayState,
  deriveLoopPhaseDisplayState,
  enrichmentForSession,
  isPidAlive,
};
