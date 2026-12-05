'use strict';

const fs = require('fs');
const os = require('os');
const registry = require('./registry');
const orchestrate = require('./orchestrate');
const herdr = require('./herdr');
const agentDocs = require('./agent-docs');
const runlib = require('./run');
const headlessRun = require('./headless-run');
const loopContainer = require('./loop-container');
const { nowIso, sleep } = require('./util');

class SessionControlError extends Error {
  constructor(message) {
    super(message);
    this.code = 'AFLT_FAIL';
  }
}

function fail(msg) {
  throw new SessionControlError(msg);
}

function resolveLiveHerdrForSession(session, fetchResult) {
  if (!fetchResult || !fetchResult.ok) return null;
  const enriched = herdr.enrichSessions([session], fetchResult)[0];
  if (!enriched || enriched.runtime !== 'running') return null;
  const key = enriched.address || enriched.name;
  if (!key) return null;
  return { key, address: enriched.address, name: enriched.name, enriched };
}

function runHcCli(argv, { timeoutMs } = {}) {
  return herdr.defaultRunHc(argv, { timeoutMs });
}

function signalProcessGroup(pgid, signal) {
  if (pgid == null) return false;
  try {
    process.kill(-Number(pgid), signal);
    return true;
  } catch (_) {
    return false;
  }
}

function applyResultHandoffFallback(
  session,
  { code, timedOut, stopped, stdout, resultPath, runId, workerStatus, clearRunPid } = {}
) {
  const patch = {};
  if (workerStatus != null) patch.workerStatus = workerStatus;
  if (clearRunPid) {
    patch.runPid = null;
    patch.runPgid = null;
  }
  if (!stopped && !timedOut && code === 0) {
    const dest = resultPath || session.result;
    const source = orchestrate.ensureResultHandoff(session, {
      code,
      timedOut,
      stdout,
      resultPath: dest,
      runId: runId || session.runId,
    });
    if (source) {
      patch.resultSource = source;
      if (source === 'worker' || source === 'af-fallback') {
        patch.resultRunId = runId || session.runId || null;
      }
    }
  }
  if (!Object.keys(patch).length) return session;
  const wr = registry.criticalUpdate(session.id, patch, { phase: 'after-exit' });
  return wr.ok && wr.session ? wr.session : session;
}

async function stopOneSession(session, { asJson } = {}) {
  const fresh = registry.find(session.id) || session;
  const fetchResult = herdr.fetchHerdrTerminals();
  const live = resolveLiveHerdrForSession(fresh, fetchResult);

  const derived = orchestrate.deriveWorkerStatus(fresh, live ? { runtime: 'running' } : null, {
    isAlive: orchestrate.defaultIsAlive,
    hostname: os.hostname(),
  });

  if (
    derived === 'done' ||
    derived === 'failed' ||
    derived === 'stopped' ||
    (derived !== 'running' && derived !== 'queued' && derived !== 'waiting' && !live && !fresh.runPid)
  ) {
    const msg = `already terminal: ${fresh.title} (${derived || fresh.workerStatus || 'unknown'})`;
    if (asJson) {
      return { id: fresh.id, title: fresh.title, workerStatus: derived || fresh.workerStatus, noop: true, message: msg };
    }
    process.stderr.write(msg + '\n');
    return { id: fresh.id, title: fresh.title, workerStatus: derived || fresh.workerStatus, noop: true };
  }

  if (live) {
    runHcCli(['interrupt', live.key], { timeoutMs: 15000 });
    const kill = runHcCli(['kill', live.key], { timeoutMs: 15000 });
    if (kill.status !== 0) {
      process.stderr.write(
        `hc kill warning: ${(kill.stderr || kill.stdout || '').trim() || kill.status}\n`
      );
    }
    const updated = registry.update(fresh.id, {
      workerStatus: 'stopped',
      stopRequested: true,
      lastUsed: nowIso(),
    });
    return {
      id: updated.id,
      title: updated.title,
      workerStatus: 'stopped',
      mode: 'herdr',
      terminal: live.key,
      noop: false,
    };
  }

  // Headless
  if (fresh.runHost && fresh.runHost !== os.hostname()) {
    fail(
      `cannot stop "${fresh.title}": runHost ${fresh.runHost} ≠ this host ${os.hostname()}`
    );
  }

  registry.update(fresh.id, { stopRequested: true });

  const pgid = fresh.runPgid != null ? fresh.runPgid : fresh.runPid;
  const pid = fresh.runPid;
  if (pid != null && orchestrate.defaultIsAlive(pid)) {
    signalProcessGroup(pgid, 'SIGTERM');
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && orchestrate.defaultIsAlive(pid)) {
      await sleep(100);
    }
    if (orchestrate.defaultIsAlive(pid)) {
      signalProcessGroup(pgid, 'SIGKILL');
      try {
        process.kill(pid, 'SIGKILL');
      } catch (_) {
        /* ignore */
      }
    }
  }

  const updated = registry.update(fresh.id, {
    workerStatus: 'stopped',
    stopRequested: true,
    runPid: null,
    runPgid: null,
    lastUsed: nowIso(),
  });
  return {
    id: updated.id,
    title: updated.title,
    workerStatus: 'stopped',
    mode: 'headless',
    noop: false,
  };
}
async function sendSessionMessage(session, text, opts = {}) {
  if (!session || !session.id) fail('session required');
  if (loopContainer.isLoopContainer(session)) fail(loopContainer.containerMessage(session));
  if (!text || !String(text).trim()) fail('message text required');
  const forceFlag = opts.force != null ? Boolean(opts.force) : null;
  const timeoutSec = opts.timeoutSec != null ? Number(opts.timeoutSec) : 0;

  const fetchResult = opts.herdrFetch != null ? opts.herdrFetch : herdr.fetchHerdrTerminals();
  const live = resolveLiveHerdrForSession(session, fetchResult);
  if (live) {
    const r = runHcCli(['send', live.key, text], { timeoutMs: 15000 });
    if (r.status !== 0) {
      fail(`hc send failed: ${(r.stderr || r.stdout || '').trim() || r.status}`);
    }
    const runId = require('crypto').randomUUID();
    const runStartedAt = nowIso();
    let resultMtimeAtStart = null;
    const rp = session.result || orchestrate.defaultResultPath(session.id);
    try {
      if (fs.existsSync(rp)) resultMtimeAtStart = fs.statSync(rp).mtimeMs;
    } catch (_) {}
    const wr = registry.criticalUpdate(
      session.id,
      {
        workerStatus: 'running',
        lastSendAt: nowIso(),
        runId,
        runStartedAt,
        resultMtimeAtStart,
        resultRunId: null,
      },
      { phase: 'before-launch' }
    );
    registry.bestEffortUpdate(session.id, { lastUsed: nowIso() });
    if (!wr.ok) fail(`critical registry write failed before send: ${wr.error}`);
    return { mode: 'herdr', sessionId: session.id, terminal: live.key };
  }

  const alive =
    session.runPid != null &&
    (!session.runHost || session.runHost === os.hostname()) &&
    orchestrate.defaultIsAlive(session.runPid);
  const status = orchestrate.deriveWorkerStatus(session, null, {
    isAlive: orchestrate.defaultIsAlive,
    hostname: opts.hostname || os.hostname(),
  });
  if (alive || status === 'running') {
    fail(
      `worker "${session.title}" is still running (pid ${session.runPid}); refuse send. Use stop first or wait.`
    );
  }

  const force = forceFlag != null ? forceFlag : Boolean(session.force);
  const trust = opts.trust !== false;
  const resultPath = session.result || orchestrate.defaultResultPath(session.id);
  const prompt =
    session.role === 'worker'
      ? orchestrate.continueWorkerPrompt(resultPath, text)
      : text;

  const envOverlay = agentDocs.sessionLaunchEnv(session, {
    ...(resultPath ? { AGENTFLEET_RESULT: resultPath } : {}),
  });

  registry.update(session.id, {
    workerStatus: session.role === 'worker' ? 'running' : session.workerStatus,
    lastUsed: nowIso(),
    stopRequested: false,
    force,
  });

  const { code, timedOut, outPath, stopped, result, runId, registryWriteError } =
    await headlessRun.executeHeadlessRun(session, {
      prompt,
      force,
      outputFormat: 'text',
      trust,
      timeoutSec,
      silent: true,
      env: { ...(opts.env || process.env), ...envOverlay },
      quietCopilotHints: session.engine === 'copilot',
      json: Boolean(opts.json),
    });

  let workerStatus = null;
  if (session.role === 'worker' || session.role === 'master') {
    if (stopped) workerStatus = 'stopped';
    else if (!timedOut && code === 0) workerStatus = 'done';
    else workerStatus = 'failed';
    session = applyResultHandoffFallback(session, {
      code,
      timedOut,
      stopped,
      stdout: result && result.stdout,
      resultPath,
      runId,
      workerStatus,
      clearRunPid: true,
    });
    workerStatus = session.workerStatus || workerStatus;
  }
  return {
    ok: code === 0 && !timedOut,
    mode: 'headless',
    sessionId: session.id,
    lastExit: timedOut ? 124 : code,
    outputPath: outPath,
    workerStatus,
    registryWriteError,
    outputExcerpt: runlib.outputExcerpt((result && result.stdout) || ''),
  };
}

module.exports = {
  SessionControlError,
  resolveLiveHerdrForSession,
  runHcCli,
  applyResultHandoffFallback,
  stopOneSession,
  sendSessionMessage,
  signalProcessGroup,
};
