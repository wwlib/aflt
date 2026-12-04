'use strict';

const orchestrate = require('./orchestrate');
const registry = require('./registry');
const agentDocs = require('./agent-docs');
const headlessRun = require('./headless-run');
const { applyResultHandoffFallback } = require('./session-control');
const { nowIso } = require('./util');

/**
 * Run a headless engine for an existing session (supervisor body for detach).
 * Mirrors `aflt _supervise-headless <sessionId>`.
 */
async function superviseHeadlessSession(sessionId, opts = {}) {
  let session;
  try {
    session = registry.find(sessionId);
  } catch (err) {
    const e = new Error(String(err.message || err));
    e.code = 'ENOENT';
    throw e;
  }
  if (!session) {
    const e = new Error(`session not found: ${sessionId}`);
    e.code = 'ENOENT';
    throw e;
  }
  const force = opts.force != null ? Boolean(opts.force) : Boolean(session.force);
  const trust = opts.trust !== false;
  const timeoutSec =
    opts.timeoutSec != null && Number.isFinite(Number(opts.timeoutSec))
      ? Number(opts.timeoutSec)
      : 0;
  const prompt = opts.prompt != null ? String(opts.prompt) : session.prompt || '';
  const resultPath = session.result || orchestrate.defaultResultPath(session.id);
  const envOverlay = agentDocs.sessionLaunchEnv(session, {
    ...(session.parent ? { AGENTFLEET_PARENT: session.parent } : {}),
    ...(resultPath ? { AGENTFLEET_RESULT: resultPath } : {}),
  });
  try {
    registry.update(session.id, {
      workerStatus: 'running',
      stopRequested: false,
      force,
      lastUsed: nowIso(),
    });
  } catch (_) {
    /* ignore */
  }
  const { code, timedOut, stopped, result, runId } = await headlessRun.executeHeadlessRun(session, {
    prompt,
    force,
    outputFormat: 'text',
    trust,
    timeoutSec: Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec : 0,
    silent: true,
    env: { ...(opts.env || process.env), ...envOverlay },
    quietCopilotHints: true,
    json: false,
    quietStderr: opts.quietStderr,
  });
  let workerStatus;
  if (stopped) workerStatus = 'stopped';
  else if (!timedOut && code === 0) workerStatus = 'done';
  else workerStatus = 'failed';
  applyResultHandoffFallback(session, {
    code,
    timedOut,
    stopped,
    stdout: result && result.stdout,
    resultPath,
    runId,
    workerStatus,
    clearRunPid: true,
  });
  return { code, timedOut, stopped, workerStatus, runId };
}

module.exports = {
  superviseHeadlessSession,
};