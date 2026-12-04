'use strict';

const { parentPort, workerData } = require('worker_threads');

if (workerData && workerData.env) {
  for (const [k, v] of Object.entries(workerData.env)) {
    if (v != null) process.env[k] = String(v);
  }
}

(async () => {
  try {
    const registry = require('../registry');
    const loopContainer = require('../loop-container');
    const orchestrate = require('../orchestrate');
    const engine = require('../engine');
    const agentDocs = require('../agent-docs');
    const { launchViaHerdr } = require('../herdr-launch');
    const session = registry.find(workerData.sessionId);
    if (!session) throw new Error(`session not found: ${workerData.sessionId}`);
    if (loopContainer.isLoopContainer(session)) {
      throw new Error(loopContainer.containerMessage(session));
    }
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
  const failed = (() => {
      if (!plan || !plan.results) return null;
      for (const r of plan.results) {
        if (r.busy) return r.error || 'busy';
        if (!r.skipped && r.status != null && r.status !== 0) {
          return (r.stderr && String(r.stderr).trim()) || `hc run failed (${r.status})`;
        }
      }
      return null;
    })();
    if (failed) throw new Error(failed);
    parentPort.postMessage({ ok: true });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) });
  }
})();