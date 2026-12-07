'use strict';

/**
 * One session action from the live view (resume, open in Herdr, stop, send),
 * run off the UI thread with the session's own fleet home in this worker's
 * process.env (workers get their own copy, so the live view is unaffected).
 */

const { parentPort, workerData } = require('worker_threads');

if (workerData && workerData.env) {
  for (const [k, v] of Object.entries(workerData.env)) {
    if (v != null) process.env[k] = String(v);
  }
}

async function resume(session) {
  const registry = require('../registry');
  const orchestrate = require('../orchestrate');
  const engine = require('../engine');
  const agentDocs = require('../agent-docs');
  const { launchViaHerdr } = require('../herdr-launch');
  if (orchestrate.isHeadlessRunLive(session)) {
    throw new Error('live headless run; stop or wait first');
  }
  engine.assertEngineAvailable(session);
  const resumeOpts = { prompt: null, force: Boolean(workerData.force) };
  const prepared = agentDocs.prepareLaunch(session, {
    prompt: resumeOpts.prompt,
    requestReason: 'aflt-resume',
  });
  resumeOpts.prompt = prepared.prompt;
  registry.bestEffortTouch(session.id);
  const plan = launchViaHerdr([session], {
    dryRun: false,
    resumeOpts,
    flags: { 'no-open': true },
    json: false,
  });
  for (const r of (plan && plan.results) || []) {
    if (r.busy) throw new Error(r.error || 'busy');
    if (!r.skipped && r.status != null && r.status !== 0) {
      throw new Error((r.stderr && String(r.stderr).trim()) || `hc run failed (${r.status})`);
    }
  }
}

(async () => {
  try {
    const registry = require('../registry');
    const loopContainer = require('../loop-container');
    const session = registry.find(workerData.sessionId);
    if (!session) throw new Error(`session not found: ${workerData.sessionId}`);
    const op = workerData.op || 'resume';
    if (op !== 'focus' && loopContainer.isLoopContainer(session)) {
      throw new Error(loopContainer.containerMessage(session));
    }
    if (op === 'resume') await resume(session);
    else if (op === 'focus') await require('../herdr').focusHerdrSession(session);
    else if (op === 'stop') await require('../session-control').stopOneSession(session, {});
    else if (op === 'send') await require('../session-control').sendSessionMessage(session, workerData.text, {});
    else throw new Error(`unknown session action: ${op}`);
    parentPort.postMessage({ ok: true });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) });
  }
})();
