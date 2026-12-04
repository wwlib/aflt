'use strict';

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const registry = require('../registry');
const engine = require('../engine');
const config = require('../config');
const messages = require('../messages');
const projectLib = require('../project');
const permissions = require('../permissions');
const loopContainer = require('../loop-container');
const orchestrate = require('../orchestrate');
const agentDocs = require('../agent-docs');
const dashboard = require('../dashboard');
const {
  stopOneSession,
  sendSessionMessage,
  SessionControlError,
} = require('../session-control');
const { createEngineChatId } = require('../engine-chat');
const { resolveCwd, gitBranch, gitHeadSha, nowIso } = require('../util');

function applyAllowAllField(entry, flags) {
  const v = permissions.allowAllFromFlags(flags || {});
  if (v !== null) entry.allowAll = v;
  return entry;
}

function applyProjectField(entry, flags) {
  const cache = projectLib.createLookupCache();
  const flag = flags && flags.project != null && flags.project !== true ? flags.project : null;
  entry.project = projectLib.resolveProjectForCreate({
    flag,
    parent: null,
    cwd: entry.cwd,
    cache,
  });
  return entry;
}

function spawnDetachedSupervisor(sessionId) {
  const script = path.join(__dirname, 'supervise-child.js');
  const child = fork(script, [sessionId], {
    detached: true,
    stdio: 'ignore',
    env: process.env,
  });
  child.unref();
  return child.pid;
}

async function startHeadlessRun(opts = {}) {
  const title = opts.title && String(opts.title).trim();
  const prompt = opts.prompt && String(opts.prompt).trim();
  if (!title || !prompt) {
    throw new Error('title and prompt are required');
  }
  const runCwd = resolveCwd(opts.cwd || process.cwd());
  let resolved;
  if (opts.engine) {
    config.validateEngine(String(opts.engine));
    resolved = engine.resolveEngine({ flag: String(opts.engine) });
  } else {
    resolved = engine.resolveEngine({});
  }
  const engineName = resolved.engine;
  const mode = opts.mode ? String(opts.mode) : null;
  if (mode && engineName !== 'cursor') {
    throw new Error('--mode ask|plan is Cursor-only');
  }
  let session = null;
  try {
    session = registry.find(title);
  } catch (_) {
    session = null;
  }
  if (session && loopContainer.isLoopContainer(session)) {
    throw new Error(loopContainer.containerMessage(session));
  }
  if (!session) {
    const chatId = await createEngineChatId(engineName, { cwd: runCwd, title, quiet: true });
    const entry = {
      title,
      chatId,
      cwd: runCwd,
      branch: gitBranch(runCwd),
      baseSha: gitHeadSha(runCwd),
      model: opts.model || null,
      prompt,
      tags: [],
      status: 'active',
      engine: engineName,
    };
    if (opts.messaging != null) entry.messaging = Boolean(opts.messaging);
    applyProjectField(entry, opts);
    applyAllowAllField(entry, { 'allow-all': opts.allowAll });
    if (opts.force) entry.force = true;
    session = registry.add(entry);
  } else {
    registry.update(session.id, {
      prompt,
      lastPrompt: prompt,
      lastUsed: nowIso(),
      ...(opts.force ? { force: true } : {}),
    });
    session = registry.find(session.id) || session;
  }
  const pid = spawnDetachedSupervisor(session.id);
  return { session, supervisorPid: pid };
}

async function sendMessage(sessionId, text, opts = {}) {
  const session = registry.find(sessionId);
  if (!session) throw new Error(`session not found: ${sessionId}`);
  try {
    return await sendSessionMessage(session, text, opts);
  } catch (e) {
    if (e instanceof SessionControlError) throw new Error(e.message);
    throw e;
  }
}

async function stopSession(sessionId, opts = {}) {
  const session = registry.find(sessionId);
  if (!session) throw new Error(`session not found: ${sessionId}`);
  if (loopContainer.isLoopContainer(session)) {
    throw new Error(loopContainer.containerMessage(session));
  }
  return stopOneSession(session, opts);
}

function resumeSessionAsync(sessionId, opts = {}) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const worker = new Worker(path.join(__dirname, 'resume-worker.js'), {
      workerData: {
        sessionId,
        force: Boolean(opts.force),
        env: { ...process.env },
      },
    });
    worker.on('message', (msg) => {
      worker.terminate().catch(() => {});
      if (msg && msg.ok) resolve(msg);
      else reject(new Error((msg && msg.error) || 'resume failed'));
    });
    worker.on('error', (err) => {
      worker.terminate().catch(() => {});
      reject(err);
    });
  });
}

function focusHerdrAsync(sessionId) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const worker = new Worker(
      `const { parentPort, workerData } = require('worker_threads');
const dashboard = require(workerData.dashboard);
const registry = require(workerData.registry);
(async () => {
  try {
    const session = registry.find(workerData.sessionId);
    await dashboard.focusHerdrSession(session);
    parentPort.postMessage({ ok: true });
  } catch (e) {
    parentPort.postMessage({ ok: false, error: String(e.message || e) });
  }
})();`,
      {
        eval: true,
        workerData: {
          sessionId,
          dashboard: require.resolve('../dashboard'),
          registry: require.resolve('../registry'),
        },
      }
    );
    worker.on('message', (msg) => {
      worker.terminate().catch(() => {});
      if (msg && msg.ok) resolve(msg);
      else reject(new Error((msg && msg.error) || 'focus failed'));
    });
    worker.on('error', (err) => {
      worker.terminate().catch(() => {});
      reject(err);
    });
  });
}

module.exports = {
  startHeadlessRun,
  sendMessage,
  stopSession,
  resumeSessionAsync,
  focusHerdrAsync,
  spawnDetachedSupervisor,
};