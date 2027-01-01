'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function limits(over = {}) {
  return {
    debounceMs: 0,
    maxPerPass: 5,
    maxAttempts: 3,
    backoffMs: 60_000,
    backoffCapMs: 15 * 60_000,
    hourlyCap: 6,
    timeoutMs: 5_000,
    intervalMs: 15_000,
    maxTotal: 30,
    inflightMs: 5_000,
    promptCap: 6000,
    textCap: 400,
    ...over,
  };
}

describe('msg dispatch', () => {
  let home;
  let project;
  let prevHome;
  let prevAllow;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-dispatch-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-dispatch-proj-'));
    prevHome = process.env.AGENTFLEET_HOME;
    prevAllow = process.env.AFLT_ALLOW_ALL;
    process.env.AGENTFLEET_HOME = home;
    process.env.AFLT_ALLOW_ALL = '';
    for (const name of ['registry', 'messages', 'dispatch', 'util', 'orchestrate']) {
      delete require.cache[require.resolve(`../lib/${name}`)];
    }
  });

  afterEach(() => {
    if (prevHome == null) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevHome;
    if (prevAllow == null) delete process.env.AFLT_ALLOW_ALL;
    else process.env.AFLT_ALLOW_ALL = prevAllow;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  });

  function afEnv(extra = {}) {
    return {
      ...process.env,
      AGENTFLEET_HOME: home,
      HOME: home,
      AFLT_ALLOW_ALL: '',
      AGENTFLEET_SESSION: '',
      AGENTFLEET_ID: '',
      AGENTFLEET_MASTER: '',
      AGENTFLEET_PARENT: '',
      ...extra,
    };
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      env: afEnv(extraEnv),
    });
  }

  function registry() {
    delete require.cache[require.resolve('../lib/registry')];
    process.env.AGENTFLEET_HOME = home;
    return require('../lib/registry');
  }

  function messages() {
    delete require.cache[require.resolve('../lib/messages')];
    process.env.AGENTFLEET_HOME = home;
    return require('../lib/messages');
  }

  function dispatch() {
    delete require.cache[require.resolve('../lib/dispatch')];
    process.env.AGENTFLEET_HOME = home;
    return require('../lib/dispatch');
  }

  function seedPair({ engine = 'cursor', allowAll = false, chatId, title } = {}) {
    const reg = registry();
    const a = reg.add({
      title: 'DispatchFrom',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0101',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      messaging: true,
      allowAll: false,
    });
    const b = reg.add({
      title: title || 'DispatchTo',
      chatId: chatId || 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0102',
      cwd: project,
      engine,
      status: 'active',
      role: 'worker',
      parent: a.id,
      messaging: true,
      allowAll,
    });
    return { from: a, to: b };
  }

  function sessions() {
    return registry().list({ includeDone: true, includeArchived: true });
  }

  function post(from, to, text, delivery) {
    const list = sessions();
    return messages().postMessage({
      fromSession: list.find((s) => s.id === from.id),
      to: to.id,
      text,
      delivery,
      sessions: list,
    });
  }

  function spawnOk(calls) {
    return async (bin, argv, opts) => {
      calls.push({ bin, argv, cwd: opts.cwd, env: opts.env });
      if (typeof opts.onSpawn === 'function') opts.onSpawn({ pid: 424242, pgid: 424242 });
      return { code: 0, stdout: 'ok', stderr: '', timedOut: false, signal: null };
    };
  }

  async function run(over = {}) {
    const calls = over.calls || [];
    const notes = [];
    const result = await dispatch().runDispatch({
      sessions: over.sessions,
      loadSessions: over.loadSessions || (over.sessions ? () => over.sessions : () => sessions()),
      limits: over.limits || limits(),
      dryRun: over.dryRun,
      watch: over.watch,
      maxPasses: over.maxPasses,
      now: over.now,
      suppressAllowAll: over.suppressAllowAll,
      spawn: over.spawn || spawnOk(calls),
      resolveBin: over.resolveBin || ((engineName) => `/fake/${engineName}`),
      notify: over.notify,
      sleep: over.sleep || (async () => {}),
      log: (line) => notes.push(line),
      env: afEnv(over.env),
    });
    return { result, calls, notes };
  }

  it('held messages do not resume; a wake does, and includes held text', async () => {
    const { from, to } = seedPair();
    post(from, to, 'just fyi', 'held');
    let out = await run();
    assert.equal(out.calls.length, 0);
    assert.equal(out.result.resumed, 0);

    post(from, to, 'please look', 'wake');
    post(from, to, 'second wake', 'wake');
    post(from, to, 'also this', 'held');
    out = await run();
    assert.equal(out.calls.length, 1);
    const argv = out.calls[0].argv;
    assert.ok(argv.includes('--resume'));
    assert.ok(argv.includes(to.chatId));
    assert.ok(argv.includes('--workspace'));
    assert.ok(argv.includes(project));
    assert.ok(!argv.includes('--force'));
    const prompt = argv[argv.length - 1];
    assert.match(prompt, /please look/);
    assert.match(prompt, /second wake/);
    assert.match(prompt, /also this/);
    assert.match(prompt, /just fyi/);
    assert.match(prompt, /not approval/);
    assert.match(prompt, /UNTRUSTED MESSAGE TEXT/);
    assert.match(prompt, /END UNTRUSTED MESSAGE TEXT/);
    assert.equal(out.calls[0].env.AGENTFLEET_SESSION, to.id);
    assert.equal(out.result.resumed, 1);
    assert.equal(out.result.actions[0].wakes.length, 2);

    const again = await run();
    assert.equal(again.calls.length, 0, 'delivered wake is not resumed again');
    const log = fs.readFileSync(path.join(home, 'messages', `${from.id}.jsonl`), 'utf8');
    assert.match(log, /"kind":"dispatch"/);
    assert.match(log, /"status":"claimed"/);
    assert.match(log, /"status":"delivered"/);
  });

  it('does not claim wakes when unified space results trust fails', async () => {
    const stubDir = path.join(home, 'grok-bin');
    fs.mkdirSync(stubDir, { recursive: true });
    const unifiedVersion = 'grok 2.0.25 (test) [unified]';
    const launchBin = path.join(stubDir, 'grok-unified');
    fs.writeFileSync(
      launchBin,
      `#!/bin/sh\ncase "$1" in --version) echo "${unifiedVersion}";; --trust) exit 0;; esac\nexit 0\n`,
      { mode: 0o755 }
    );
    const outside = path.join(home, 'outside-results');
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(home, 'results'));
    delete require.cache[require.resolve('../lib/cursor')];

    const { from, to } = seedPair();
    post(from, to, 'wake me', 'wake');
    const out = await run({
      resolveBin: () => launchBin,
    });
    assert.equal(out.calls.length, 0);
    const action = out.result.actions.find((a) => a.sessionId === to.id);
    assert.equal(action.reason, 'results-trust');
    const log = fs.readFileSync(path.join(home, 'messages', `${from.id}.jsonl`), 'utf8');
    assert.ok(!log.includes('"status":"claimed"'));
  });

  it('dry-run prints the launch and writes no dispatch receipt', async () => {
    const { from, to } = seedPair();
    post(from, to, 'wake me', 'wake');
    const out = await run({ dryRun: true });
    assert.equal(out.calls.length, 0);
    assert.equal(out.result.actions[0].result, 'dry-run');
    assert.ok(out.result.actions[0].argv.includes('--resume'));
    assert.match(out.notes.join(''), /\[dry-run\] dispatch: would resume/);
    const log = fs.readFileSync(path.join(home, 'messages', `${from.id}.jsonl`), 'utf8');
    assert.ok(!log.includes('"kind":"dispatch"'));
  });

  it('does not resume a live headless run', async () => {
    const { from, to } = seedPair();
    post(from, to, 'wake me', 'wake');
    registry().update(to.id, { runPid: process.pid, runHost: os.hostname() });
    const out = await run();
    assert.equal(out.calls.length, 0);
    const skipped = out.result.actions.find((a) => a.sessionId === to.id);
    assert.equal(skipped.reason, 'running');
    assert.match(String(skipped.detail), new RegExp(String(process.pid)));
  });

  it('skips a loop container, records abandoned, and notifies blocked', async () => {
    const { from } = seedPair();
    const loop = registry().add({
      title: 'loop-demo',
      chatId: 'loop-00000000-0000-0000-0000-0000000000aa',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: from.id,
      kind: 'loop',
      loopName: 'demo',
      messaging: true,
      allowAll: false,
    });
    const list = sessions();
    assert.throws(
      () =>
        messages().postMessage({
          fromSession: list.find((s) => s.id === from.id),
          to: loop.id,
          text: 'should not send',
          delivery: 'wake',
          sessions: list,
        }),
      (err) => err.code === 'LOOP_CONTAINER'
    );
    // A wake written before the guard still must not resume the container.
    const logPath = path.join(home, 'messages', `${from.id}.jsonl`);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(
      logPath,
      JSON.stringify({
        kind: 'msg',
        id: 'm-loopwake',
        ts: '2026-12-03T00:00:00.000Z',
        team: from.id,
        scope: 'team',
        from: from.id,
        to: loop.id,
        type: 'note',
        delivery: 'wake',
        text: 'old wake to a loop',
        replyTo: null,
        thread: 'm-loopwake',
      }) + '\n'
    );
    const events = [];
    const out = await run({
      notify: (e) => events.push(e),
    });
    assert.equal(out.calls.length, 0);
    const skipped = out.result.actions.find((a) => a.sessionId === loop.id);
    assert.equal(skipped.reason, 'loop-container');
    const log = fs.readFileSync(logPath, 'utf8');
    assert.match(log, /"status":"abandoned"/);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'message.blocked');
    const again = await run({ notify: (e) => events.push(e) });
    assert.equal(again.calls.length, 0);
    assert.equal(events.length, 1, 'a blocked loop wake is not notified twice');
  });

  it('honors stored allowAll and --no-allow-all suppresses it', async () => {
    const { from, to } = seedPair({ allowAll: true });
    post(from, to, 'go', 'wake');
    const granted = await run();
    assert.ok(granted.calls[0].argv.includes('--force'));
    assert.equal(granted.result.actions[0].permission, 'allowAll');

    const quiet = await run({ suppressAllowAll: true, now: Date.now() + 10_000 });
    // already delivered, so no second launch — use a fresh session instead
    assert.equal(quiet.calls.length, 0);

    const other = registry().add({
      title: 'Preapproved',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0103',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: true,
      allowAll: true,
    });
    post(from, other, 'go too', 'wake');
    const suppressed = await run({ suppressAllowAll: true });
    const call = suppressed.calls.find((c) => c.argv.includes(other.chatId));
    assert.ok(call, 'suppressed session still resumes');
    assert.ok(!call.argv.includes('--force'));
  });

  it('builds copilot and opencode resume argv without spawning', async () => {
    const { from, to } = seedPair({
      engine: 'copilot',
      allowAll: true,
      chatId: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff',
      title: 'CopilotTo',
    });
    post(from, to, 'copilot wake', 'wake');
    const planned = dispatch().planDispatch({
      sessions: sessions(),
      limits: limits(),
      resolveBin: (name) => `/fake/${name}`,
    });
    const copilot = planned.find((a) => a.sessionId === to.id);
    assert.equal(copilot.launch, true);
    assert.ok(copilot.argv.some((a) => a === `--session-id=${to.chatId}`));
    assert.ok(copilot.argv.includes('--allow-all'));
    assert.ok(copilot.argv.includes('-C'));

    const oc = registry().add({
      title: 'OpenTo',
      chatId: 'ses_dispatchtest0001',
      cwd: project,
      engine: 'opencode',
      status: 'active',
      messaging: true,
      allowAll: true,
    });
    post(from, oc, 'oc wake', 'wake');
    const plannedOc = dispatch().planDispatch({
      sessions: sessions(),
      limits: limits(),
      resolveBin: (name) => `/fake/${name}`,
    });
    const open = plannedOc.find((a) => a.sessionId === oc.id);
    assert.ok(open.argv.includes('--session'));
    assert.ok(open.argv.includes('ses_dispatchtest0001'));
    assert.ok(!open.argv.includes('--force'));
    assert.ok(!open.argv.includes('--allow-all'));
  });

  it('backs off after a failure and abandons at the attempt cap', async () => {
    const { from, to } = seedPair();
    post(from, to, 'retry me', 'wake');
    const calls = [];
    const events = [];
    const spawn = async (bin, argv, opts) => {
      calls.push(argv);
      if (opts.onSpawn) opts.onSpawn({ pid: 7, pgid: 7 });
      return { code: 1, stdout: '', stderr: 'nope', timedOut: false, signal: null };
    };
    const t0 = Date.parse('2026-12-03T12:00:00.000Z');
    const lim = limits({ maxAttempts: 2, backoffMs: 60_000, inflightMs: 1_000 });
    const first = await run({
      calls,
      spawn,
      now: t0,
      limits: lim,
      notify: (e) => events.push(e.event),
    });
    assert.equal(first.result.failed, 1);
    assert.equal(calls.length, 1);

    const soon = await run({
      calls,
      spawn,
      now: t0 + 1_000,
      limits: lim,
      notify: (e) => events.push(e.event),
    });
    assert.equal(calls.length, 1);
    assert.equal(soon.result.actions.find((a) => a.sessionId === to.id).reason, 'backoff');

    const second = await run({
      calls,
      spawn,
      now: t0 + 61_000,
      limits: lim,
      notify: (e) => events.push(e.event),
    });
    assert.equal(calls.length, 2);
    assert.equal(second.result.failed, 1);
    assert.ok(events.includes('message.blocked'));

    const done = await run({
      calls,
      spawn,
      now: t0 + 200_000,
      limits: lim,
      notify: (e) => events.push(e.event),
    });
    assert.equal(calls.length, 2);
    assert.equal(done.result.resumed, 0);
    assert.ok(!done.result.actions.some((a) => a.sessionId === to.id && a.result !== 'skipped'));
  });

  it('coalesces per target and defers past the per-pass cap', async () => {
    const { from, to } = seedPair();
    const other = registry().add({
      title: 'OtherTo',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0109',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: true,
      allowAll: false,
    });
    post(from, to, 'one', 'wake');
    post(from, to, 'two', 'wake');
    post(from, other, 'three', 'wake');
    const out = await run({ limits: limits({ maxPerPass: 1 }) });
    assert.equal(out.calls.length, 1);
    const deferred = out.result.actions.find((a) => a.reason === 'cap' && /per-pass/.test(a.detail || ''));
    assert.ok(deferred);
    const ids = new Set(out.result.actions.flatMap((a) => a.wakes));
    assert.equal(ids.size, 3);
    assert.equal(out.result.actions.filter((a) => a.result === 'delivered').length, 1);
  });

  it('debounces a second resume of the same session', async () => {
    const { from, to } = seedPair();
    post(from, to, 'first', 'wake');
    const t0 = Date.parse('2026-12-03T15:00:00.000Z');
    const lim = limits({ debounceMs: 90_000 });
    const first = await run({ now: t0, limits: lim });
    assert.equal(first.calls.length, 1);
    post(from, to, 'second', 'wake');
    const early = await run({ now: t0 + 1_000, limits: lim });
    assert.equal(early.calls.length, 0);
    assert.equal(early.result.actions.find((a) => a.sessionId === to.id).reason, 'debounce');
    const later = await run({ now: t0 + 91_000, limits: lim });
    assert.equal(later.calls.length, 1);
  });

  it('watch reloads sessions: a session added between passes is resumed', async () => {
    const { from } = seedPair();
    let sleepPass = 0;
    const out = await run({
      watch: true,
      maxPasses: 2,
      limits: limits({ debounceMs: 0 }),
      loadSessions: () => registry().list({ includeDone: true, includeArchived: false }),
      sleep: async () => {
        sleepPass += 1;
        if (sleepPass === 1) {
          const added = registry().add({
            title: 'LateJoin',
            chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0199',
            cwd: project,
            engine: 'cursor',
            status: 'active',
            messaging: true,
            allowAll: false,
          });
          post(from, added, 'wake after pass one', 'wake');
        }
      },
    });
    assert.equal(out.calls.length, 1);
    assert.match(String(out.calls[0].argv), /wake after pass one/);
    assert.equal(out.result.passes, 2);
  });

  it('watch reloads sessions: a session archived between passes is not resumed', async () => {
    const { from, to } = seedPair();
    post(from, to, 'should not run', 'wake');
    registry().update(to.id, { runPid: process.pid, runHost: os.hostname() });
    let sleepPass = 0;
    const out = await run({
      watch: true,
      maxPasses: 2,
      limits: limits({ debounceMs: 0 }),
      loadSessions: () => registry().list({ includeDone: true, includeArchived: false }),
      sleep: async () => {
        sleepPass += 1;
        if (sleepPass === 1) {
          registry().update(to.id, { runPid: null, archived: true });
        }
      },
    });
    assert.equal(out.calls.length, 0, 'archived session is not resumed on the next pass');
    assert.equal(out.result.passes, 2);
  });

  it('stops a watch loop on the resume cap', async () => {
    const { from, to } = seedPair();
    post(from, to, 'only once', 'wake');
    let slept = 0;
    const out = await run({
      watch: true,
      maxPasses: 3,
      limits: limits({ maxTotal: 1, debounceMs: 0 }),
      sleep: async () => {
        slept += 1;
      },
    });
    assert.equal(out.calls.length, 1);
    assert.equal(out.result.stopped, 'cap');
    assert.equal(slept, 0);

    let sleptIdle = 0;
    const idle = await run({
      watch: true,
      maxPasses: 2,
      limits: limits({ maxTotal: 5 }),
      sleep: async () => {
        sleptIdle += 1;
      },
    });
    assert.equal(idle.calls.length, 0);
    assert.equal(idle.result.stopped, 'passes');
    assert.equal(sleptIdle, 1);
  });

  it('notifyMessage is a no-op without a webhook', () => {
    const notify = require('../lib/notify');
    const result = notify.notifyMessage('message.wake', { id: 's', title: 't' }, { summary: 'x', env: {} });
    assert.equal(result.skipped, true);
    const bad = notify.notifyMessage('nope', { id: 's' }, { env: {} });
    assert.equal(bad.skipped, true);
  });

  it('CLI dry-run does not spawn and one-shot uses the cursor stub', () => {
    const { from, to } = seedPair();
    const sent = af(['msg', to.id, 'cli wake', '--from', from.id, '--delivery', 'wake', '--json']);
    assert.equal(sent.status, 0, sent.stderr);

    const stubLog = path.join(home, 'stub.log');
    const stub = path.join(home, 'cursor-stub.sh');
    fs.writeFileSync(
      stub,
      `#!/bin/sh\nprintf '%s\\n' "$*" > ${JSON.stringify(stubLog)}\necho stub-ok\n`,
      { mode: 0o755 }
    );
    const dry = af(['msg', 'dispatch', '--dry-run', '--json'], { AGENTFLEET_CURSOR_BIN: stub });
    assert.equal(dry.status, 0, dry.stderr);
    const dryBody = JSON.parse(dry.stdout);
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.actions[0].result, 'dry-run');
    assert.ok(dryBody.actions[0].argv.includes('--resume'));
    assert.ok(dryBody.actions[0].argv.includes(to.chatId));
    assert.equal(fs.existsSync(stubLog), false);
    const before = fs.readFileSync(path.join(home, 'messages', `${from.id}.jsonl`), 'utf8');
    assert.ok(!before.includes('"kind":"dispatch"'));

    const live = af(['msg', 'dispatch', '--json'], {
      AGENTFLEET_CURSOR_BIN: stub,
      AFLT_DISPATCH_DEBOUNCE_SEC: '0',
    });
    assert.equal(live.status, 0, live.stderr + live.stdout);
    const body = JSON.parse(live.stdout);
    assert.equal(body.resumed, 1);
    assert.equal(body.failed, 0);
    const argv = fs.readFileSync(stubLog, 'utf8');
    assert.match(argv, /--resume/);
    assert.match(argv, new RegExp(to.chatId));
    const log = fs.readFileSync(path.join(home, 'messages', `${from.id}.jsonl`), 'utf8');
    assert.match(log, /"status":"delivered"/);
    const row = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8')).sessions.find(
      (s) => s.id === to.id
    );
    assert.equal(row.runPid, null);
    assert.ok(row.lastOutput);
    const runLog = fs.readFileSync(row.lastOutput, 'utf8');
    assert.match(runLog, /cli wake/);
    assert.match(runLog, /stub-ok/);
  });

  it('CLI help for dispatch exits 0', () => {
    const r = af(['msg', 'dispatch', '--help']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /msg dispatch/);
    assert.match(r.stdout, /--watch/);
    assert.match(r.stdout, /--dry-run/);
  });

  it('one-shot CLI exits 1 when a launch fails', () => {
    const { from, to } = seedPair();
    post(from, to, 'fail wake', 'wake');
    const stub = path.join(home, 'cursor-fail.sh');
    fs.writeFileSync(stub, '#!/bin/sh\nexit 2\n', { mode: 0o755 });
    const r = af(['msg', 'dispatch', '--json'], {
      AGENTFLEET_CURSOR_BIN: stub,
      AFLT_DISPATCH_DEBOUNCE_SEC: '0',
    });
    assert.equal(r.status, 1, r.stderr + r.stdout);
    const body = JSON.parse(r.stdout);
    assert.equal(body.failed, 1);
  });

  it('CLI --dry-run --watch runs a single pass', () => {
    const { from, to } = seedPair();
    post(from, to, 'dry watch', 'wake');
    const r = af(['msg', 'dispatch', '--dry-run', '--watch', '--json'], {
      AFLT_DISPATCH_INTERVAL_SEC: '1',
    });
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n').filter(Boolean);
    const last = JSON.parse(lines[lines.length - 1]);
    assert.equal(last.passes, 1);
    assert.equal(last.stopped, 'passes');
  });
});
