'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function startCaptureServer() {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch (_) {
        body = raw;
      }
      hits.push(body);
      res.writeHead(204);
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        hits,
        url: `http://127.0.0.1:${addr.port}/hook`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

describe('loop coordination', () => {
  let home;
  let project;
  let prevHome;
  let prevAf;
  let prevNotify;
  let prevMem;
  let prevCoord;
  let prevCursor;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAf = process.env.AGENTFLEET_HOME;
    prevNotify = process.env.AFLT_NOTIFY_URL;
    prevMem = process.env.AFLT_MEMORY_REPO;
    prevCoord = process.env.AFLT_LOOP_COORDINATION;
    prevCursor = process.env.AGENTFLEET_CURSOR_BIN;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-coord-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-coord-proj-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    delete process.env.AFLT_NOTIFY_URL;
    delete process.env.AFLT_MEMORY_REPO;
    delete process.env.AFLT_LOOP_COORDINATION;
    delete process.env.AGENTFLEET_CURSOR_BIN;
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAf === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAf;
    if (prevNotify === undefined) delete process.env.AFLT_NOTIFY_URL;
    else process.env.AFLT_NOTIFY_URL = prevNotify;
    if (prevMem === undefined) delete process.env.AFLT_MEMORY_REPO;
    else process.env.AFLT_MEMORY_REPO = prevMem;
    if (prevCoord === undefined) delete process.env.AFLT_LOOP_COORDINATION;
    else process.env.AFLT_LOOP_COORDINATION = prevCoord;
    if (prevCursor === undefined) delete process.env.AGENTFLEET_CURSOR_BIN;
    else process.env.AGENTFLEET_CURSOR_BIN = prevCursor;
  });

  function mods() {
    delete require.cache[require.resolve('../lib/util')];
    delete require.cache[require.resolve('../lib/config')];
    delete require.cache[require.resolve('../lib/registry')];
    delete require.cache[require.resolve('../lib/tasks')];
    delete require.cache[require.resolve('../lib/messages')];
    delete require.cache[require.resolve('../lib/loop-inbox')];
    delete require.cache[require.resolve('../lib/notify')];
    delete require.cache[require.resolve('../lib/loop')];
    return {
      registry: require('../lib/registry'),
      tasks: require('../lib/tasks'),
      messages: require('../lib/messages'),
      inbox: require('../lib/loop-inbox'),
      loop: require('../lib/loop'),
      notify: require('../lib/notify'),
    };
  }

  function seedLoop(registry) {
    const root = registry.add({
      title: 'loop-coord',
      chatId: 'loop-coord-container',
      kind: 'loop',
      loopName: 'coord',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      project: 'demo',
      messaging: true,
      tags: ['loop', 'coord', 'loop-root'],
    });
    const phase = registry.add({
      title: 'coord-phase',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee3333',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: root.id,
      project: 'demo',
      messaging: true,
      tags: ['loop', 'coord', 'loop-phase'],
    });
    const other = registry.add({
      title: 'coord-other',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee3334',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      project: 'demo',
      messaging: true,
    });
    return { root, phase, other };
  }

  function saveRunning(loop, rootId, extra = {}) {
    loop.saveState({
      version: 1,
      name: 'coord',
      status: 'running',
      active: true,
      definition: {
        name: 'coord',
        project: 'demo',
        cwd: project,
        engine: 'cursor',
        phases: [],
        ...(extra.coordination != null ? { coordination: extra.coordination } : {}),
      },
      phaseIndex: 0,
      phaseId: null,
      attempt: 0,
      step: 'run',
      runsUsed: 0,
      phases: {},
      history: [],
      loopRootSessionId: rootId,
      needsHumanMessageIds: [],
    });
  }

  it('coordination is off unless the loop, config, or env opts in', () => {
    const { inbox } = mods();
    assert.equal(inbox.coordinationEnabled({}), false);
    assert.equal(inbox.coordinationEnabled({ coordination: true }), true);
    assert.equal(inbox.coordinationEnabled({ coordination: false }), false);
    assert.equal(
      inbox.coordinationEnabled({ coordination: true }, { AFLT_LOOP_COORDINATION: '0' }),
      false
    );
    assert.equal(inbox.coordinationEnabled({}, { AFLT_LOOP_COORDINATION: '1' }), true);
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ loop: { coordination: true } }) + '\n'
    );
    assert.equal(inbox.coordinationEnabled({}), true);
    assert.equal(inbox.coordinationEnabled({ coordination: false }), false);
  });

  it('plan digest includes unread messages and open tasks, then marks them read', () => {
    const { registry, tasks, messages, inbox } = mods();
    const { root, phase, other } = seedLoop(registry);
    const added = tasks.addTask({ title: 'Ship the gate', scope: 'demo', createdBy: other.id });
    messages.postMessage({
      fromSession: other,
      to: phase.id,
      text: 'the gate is red',
      type: 'note',
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    const state = {
      name: 'coord',
      loopRootSessionId: root.id,
      definition: { name: 'coord', project: 'demo', cwd: project, coordination: true },
    };
    const prompt = inbox.appendCoordinationDigest(state, 'PLAN', { env: process.env });
    assert.match(prompt, /## Unread messages for this loop/);
    assert.match(prompt, /the gate is red/);
    assert.match(prompt, /Open tasks:/);
    assert.match(prompt, /Ship the gate/);
    assert.match(prompt, new RegExp(added.task.id));
    const unread = messages.inboxForSession(phase, { unreadOnly: true });
    assert.equal(unread.length, 0);

    const again = inbox.appendCoordinationDigest(state, 'PLAN', { env: process.env });
    assert.doesNotMatch(again, /the gate is red/);
    assert.match(again, /Ship the gate/);

    const off = inbox.appendCoordinationDigest(
      { ...state, definition: { ...state.definition, coordination: false } },
      'PLAN',
      { env: { ...process.env, AFLT_LOOP_COORDINATION: '0' } }
    );
    assert.equal(off, 'PLAN');
  });

  it('marks only the first digest message cap as read when many unread exist', () => {
    const prevRate = process.env.AGENTFLEET_MSG_RATE;
    process.env.AGENTFLEET_MSG_RATE = '200';
    try {
    const { registry, messages, inbox } = mods();
    const { root, phase, other } = seedLoop(registry);
    const sessions = registry.list({ includeDone: true, includeArchived: true });
    const cap = inbox.DIGEST_MSG_CAP;
    for (let i = 0; i < cap + 5; i++) {
      messages.postMessage({
        fromSession: other,
        to: phase.id,
        text: `bulk-${i}`,
        type: 'note',
        sessions,
      });
    }
    const state = {
      name: 'coord',
      loopRootSessionId: root.id,
      definition: { name: 'coord', project: 'demo', cwd: project, coordination: true },
    };
    inbox.appendCoordinationDigest(state, 'PLAN', { env: process.env });
    const unread = messages.inboxForSession(phase, { unreadOnly: true });
    assert.equal(unread.length, 5);
    const again = inbox.appendCoordinationDigest(state, 'PLAN', { env: process.env });
    assert.match(again, /bulk-24/);
    assert.equal(messages.inboxForSession(phase, { unreadOnly: true }).length, 0);
    } finally {
      if (prevRate === undefined) delete process.env.AGENTFLEET_MSG_RATE;
      else process.env.AGENTFLEET_MSG_RATE = prevRate;
    }
  });

  it('outside blocked to a loop agent is delivered but does not stop the loop', async () => {
    const { registry, messages, loop } = mods();
    const { root, phase, other } = seedLoop(registry);
    saveRunning(loop, root.id);
    const sent = messages.postMessage({
      fromSession: other,
      to: phase.id,
      text: 'external halt',
      type: 'blocked',
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    assert.equal(sent.ok, true);
    const noted = await sent.needsHuman;
    assert.deepEqual(noted.loops, [{ loop: 'coord', skipped: 'sender-not-in-loop' }]);
    assert.equal(loop.loadState('coord').status, 'running');
    const inbox = messages.inboxForSession(phase, { unreadOnly: true });
    assert.ok(inbox.some((m) => m.text === 'external halt'));
  });

  it('stale needs-human-request from a dead runner is ignored', async () => {
    const { registry, loop } = mods();
    const { root } = seedLoop(registry);
    saveRunning(loop, root.id);
    const reqFile = path.join(loop.loopDir('coord'), 'needs-human-request.json');
    fs.mkdirSync(path.dirname(reqFile), { recursive: true });
    fs.writeFileSync(
      reqFile,
      JSON.stringify({
        messageId: 'm-stale',
        reason: 'old runner',
        at: '2020-01-01T00:00:00.000Z',
      }) + '\n'
    );
    const lock = loop.lockPath('coord');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n{}\n`);
    const state = loop.loadState('coord');
    const out = await loop.finishIfNeedsHumanRequested(state, 'coord', process.env);
    assert.equal(out, null);
    assert.equal(fs.existsSync(reqFile), false);
    assert.equal(loop.loadState('coord').status, 'running');
  });

  it('a blocked message to or from a loop agent sets needs_human and notifies', async () => {
    const capture = await startCaptureServer();
    process.env.AFLT_NOTIFY_URL = capture.url;
    try {
      const { registry, messages, loop, notify } = mods();
      const { root, phase, other } = seedLoop(registry);
      saveRunning(loop, root.id);
      const sessions = registry.list({ includeDone: true, includeArchived: true });
      const sent = messages.postMessage({
        fromSession: phase,
        to: other.id,
        text: 'cannot continue',
        type: 'blocked',
        sessions,
      });
      const noted = await sent.needsHuman;
      assert.equal(noted.loops.length, 1);
      assert.equal(noted.loops[0].status, 'needs_human');
      const state = loop.loadState('coord');
      assert.equal(state.status, 'needs_human');
      assert.equal(state.active, false);
      assert.match(state.lastError, /cannot continue/);
      assert.equal(loop.loopCommandExitCode({ ok: false, status: 'needs_human', state }), 3);
      assert.equal(loop.loopCommandExitCode({ ok: false, status: 'failed', state: { status: 'failed' } }), 1);
      assert.equal(
        loop.loopCommandExitCode({
          ok: false,
          status: 'refused',
          state: { status: 'waiting', gate: { waiting: true } },
        }),
        1
      );
      assert.equal(
        loop.loopCommandExitCode({ ok: true, state: { status: 'waiting', gate: { waiting: true } } }),
        3
      );

      const fromAgent = messages.postMessage({
        fromSession: phase,
        to: other.id,
        text: 'still blocked',
        type: 'blocked',
        sessions: registry.list({ includeDone: true, includeArchived: true }),
      });
      await fromAgent.needsHuman;
      assert.equal(loop.loadState('coord').status, 'needs_human');

      for (let i = 0; i < 40 && capture.hits.length < 1; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      await notify.flushPendingNotifies();
      const blocked = capture.hits.filter((h) => h && h.event === 'message.blocked');
      assert.ok(blocked.length >= 1, JSON.stringify(capture.hits));
      assert.match(String(blocked[0].summary || ''), /coord/);
      assert.equal(blocked[0].exitStatus, 3);
    } finally {
      delete process.env.AFLT_NOTIFY_URL;
      await capture.close();
    }
  });

  it('a live runner is asked to stop, and a non-loop blocked message does not', async () => {
    const { registry, messages, loop } = mods();
    const { root, phase, other } = seedLoop(registry);
    saveRunning(loop, root.id);
    const lock = loop.lockPath('coord');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n{}\n`);
    const sent = messages.postMessage({
      fromSession: phase,
      to: other.id,
      text: 'runner is busy',
      type: 'blocked',
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    const noted = await sent.needsHuman;
    assert.equal(noted.loops[0].pending, true);
    assert.equal(loop.loadState('coord').status, 'running');
    assert.ok(fs.existsSync(path.join(loop.loopDir('coord'), 'needs-human-request.json')));
    const stopped = await loop.finishIfNeedsHumanRequested(loop.loadState('coord'), 'coord', process.env);
    assert.equal(stopped.status, 'needs_human');
    assert.equal(fs.existsSync(path.join(loop.loopDir('coord'), 'needs-human-request.json')), false);

    saveRunning(loop, root.id);
    const lone = registry.add({
      title: 'coord-lone',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee3335',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      project: 'demo',
      messaging: true,
    });
    const outside = messages.postMessage({
      fromSession: other,
      to: lone.id,
      text: 'not a loop',
      type: 'blocked',
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    const none = await outside.needsHuman;
    assert.deepEqual(none.loops, []);
    assert.equal(loop.loadState('coord').status, 'running');
  });

  it('plan-next and revise prompts include the digest only when coordination is on', async () => {
    const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-coord-stub-'));
    const stub = path.join(stubDir, 'cursor-agent');
    fs.writeFileSync(
      stub,
      '#!/bin/sh\nif [ "$1" = "create-chat" ]; then\n  node -e \'process.stdout.write(require("crypto").randomUUID()+"\\n")\'\n  exit 0\nfi\nexit 0\n',
      { mode: 0o755 }
    );
    process.env.AGENTFLEET_CURSOR_BIN = stub;
    try {
      const { tasks, loop } = mods();
      tasks.addTask({ title: 'Open follow-up', scope: 'demo', createdBy: 'cli' });
      const def = {
        name: 'coord-plan',
        project: 'demo',
        cwd: project,
        engine: 'cursor',
        coordination: true,
        allow: { commit: false, merge: false, push: false },
        budget: { maxRuns: 5, maxHours: 1 },
        phases: [
          {
            id: 'plan',
            type: 'plan-next',
            engine: 'cursor',
            session: 'coord-planner',
            prompt: 'Propose the next step.',
            maxFixAttempts: 0,
          },
        ],
      };
      const file = path.join(project, 'loop.json');
      fs.writeFileSync(file, JSON.stringify(def));
      let seen = '';
      const result = await loop.runFromFile(file, {
        env: process.env,
        runPrompt: async (_session, prompt) => {
          seen = prompt;
          const out = loop.planNextOutputPath('coord-plan');
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, `${JSON.stringify({ done: true })}\n`);
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: '1' };
        },
      });
      assert.equal(result.ok, true, result.error || JSON.stringify(result));
      assert.match(seen, /Propose the next step/);
      assert.match(seen, /## Unread messages for this loop/);
      assert.match(seen, /Open follow-up/);

      const fixDef = {
        ...def,
        name: 'coord-fix',
        phases: [
          {
            id: 'build',
            engine: 'cursor',
            session: 'coord-builder',
            prompt: 'ORIGINAL PROMPT',
            eval: { command: ['true'], exitCode: 0 },
            maxFixAttempts: 1,
          },
        ],
      };
      const fixFile = path.join(project, 'fix.json');
      fs.writeFileSync(fixFile, JSON.stringify(fixDef));
      const prompts = [];
      let evals = 0;
      const fixed = await loop.runFromFile(fixFile, {
        env: process.env,
        runPrompt: async (_session, prompt) => {
          prompts.push(prompt);
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: '2' };
        },
        runEval: async () => {
          evals += 1;
          if (evals === 1) return { code: 1, timedOut: false, stdout: 'eval-failed-marker', stderr: '' };
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '' };
        },
      });
      assert.equal(fixed.ok, true, fixed.error || JSON.stringify(fixed));
      assert.equal(prompts.length, 2);
      assert.match(prompts[0], /ORIGINAL PROMPT/);
      assert.doesNotMatch(prompts[0], /## Unread messages/);
      assert.match(prompts[1], /eval-failed-marker/);
      assert.match(prompts[1], /Open tasks:/);
      assert.match(prompts[1], /Open follow-up/);

      const quiet = { ...def, name: 'coord-quiet', coordination: false };
      const quietFile = path.join(project, 'quiet.json');
      fs.writeFileSync(quietFile, JSON.stringify(quiet));
      let quietPrompt = '';
      const quietRun = await loop.runFromFile(quietFile, {
        env: { ...process.env, AFLT_LOOP_COORDINATION: '0' },
        runPrompt: async (_session, prompt) => {
          quietPrompt = prompt;
          const out = loop.planNextOutputPath('coord-quiet');
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out, `${JSON.stringify({ done: true })}\n`);
          return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: '3' };
        },
      });
      assert.equal(quietRun.ok, true, quietRun.error || JSON.stringify(quietRun));
      assert.doesNotMatch(quietPrompt, /## Open tasks/);
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  });

  it('loop status prints the needs-human banner', () => {
    const { registry, loop } = mods();
    const { root } = seedLoop(registry);
    saveRunning(loop, root.id);
    const state = loop.loadState('coord');
    state.status = 'needs_human';
    state.active = false;
    state.lastError = 'blocked message m-1 from coord-phase: halt';
    state.needsHumanAt = new Date().toISOString();
    loop.saveState(state);
    const r = spawnSync(process.execPath, [afJs, 'loop', 'status', 'coord'], {
      encoding: 'utf8',
      env: { ...process.env, AGENTFLEET_HOME: home, HOME: home },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /NEEDS HUMAN: loop coord/);
    assert.match(r.stdout, /aflt loop resume coord/);
  });
});
