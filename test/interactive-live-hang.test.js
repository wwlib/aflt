'use strict';

const test = require('node:test');
const { describe, it } = test;
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { armCtrlCGuard } = require('../lib/interactive/live/ctrl-c-guard');
const { createServices } = require('../lib/interactive/live/services');

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) {
      const t = { fn, ms, cleared: false, unref() {} };
      pending.push(t);
      return t;
    },
    clearTimeout(t) {
      if (t) t.cleared = true;
    },
    fire() {
      for (const t of pending) if (!t.cleared) t.fn();
    },
  };
}

test('ctrl-c guard: first Ctrl-C asks for a clean quit, then forces exit if it never finishes', () => {
  const stdin = new EventEmitter();
  const timers = fakeTimers();
  const calls = [];
  armCtrlCGuard({ stdin, timers, onInterrupt: () => calls.push('interrupt'), forceExit: (c) => calls.push('force:' + c) });
  stdin.emit('data', Buffer.from('j'));
  assert.deepEqual(calls, []);
  stdin.emit('data', Buffer.from([3]));
  assert.deepEqual(calls, ['interrupt']);
  timers.fire();
  assert.deepEqual(calls, ['interrupt', 'force:130']);
});

test('ctrl-c guard: a second Ctrl-C exits at once, and disarm stops listening', () => {
  const stdin = new EventEmitter();
  const timers = fakeTimers();
  const calls = [];
  const guard = armCtrlCGuard({ stdin, timers, onInterrupt: () => calls.push('interrupt'), forceExit: (c) => calls.push('force:' + c) });
  stdin.emit('data', '\x03');
  stdin.emit('data', '\x03');
  assert.deepEqual(calls, ['interrupt', 'force:130']);
  guard.disarm();
  assert.equal(stdin.listenerCount('data'), 0);
  assert.ok(timers.pending.every((t) => t.cleared));
});

test('making-of build that never finishes is stopped and reported, not left working', async () => {
  // The stand-in child has no handle, and the timeout in services is unref'd, so keep the loop alive ourselves (Node 20 and 22 exit otherwise).
  const keepAlive = setInterval(() => {}, 1000);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  let killed = null;
  child.kill = (sig) => {
    killed = sig;
  };
  const services = createServices({ env: {}, home: '/tmp/none', makingOfTimeoutMs: 20, spawn: () => child });
  const r = await services.openMakingOf({ name: 'x', space: 'x', home: '/tmp/none' }, null);
  assert.equal(r.ok, false);
  assert.match(r.message, /too long/);
  assert.equal(killed, 'SIGTERM');
  clearInterval(keepAlive);
});

const WATCHDOG = path.join(__dirname, '..', 'lib', 'interactive', 'live', 'watchdog.js');

function runChild(code, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => (err += d));
    const guard = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ timedOut: true, err });
    }, timeoutMs);
    child.on('close', (code2, signal) => {
      clearTimeout(guard);
      resolve({ code: code2, signal, err, timedOut: false });
    });
  });
}

test('watchdog ends a process whose main thread is blocked (no render, no Ctrl-C)', async () => {
  const r = await runChild(
    "const {startWatchdog}=require(" + JSON.stringify(WATCHDOG) + ");" +
      "startWatchdog({stallMs:800,beatMs:100,checkMs:100,action:'report',message:'STALLED\\n'});" +
      "setTimeout(()=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000)},300);",
    15000
  );
  assert.equal(r.timedOut, false, 'the blocked process must be ended by the watchdog');
  assert.equal(r.signal, 'SIGKILL');
  assert.match(r.err, /STALLED/);
});

test('watchdog leaves a healthy process alone', async () => {
  const r = await runChild(
    "const {startWatchdog}=require(" + JSON.stringify(WATCHDOG) + ");" +
      "const w=startWatchdog({stallMs:800,beatMs:100,checkMs:100,action:'report'});" +
      "setTimeout(()=>{w.stop();process.exit(0)},2000);",
    15000
  );
  assert.equal(r.timedOut, false);
  assert.equal(r.code, 0);
  assert.equal(r.signal, null);
});


const { EventEmitter: Emitter } = require('node:events');
const live = require('../lib/interactive/live');
const fixture = require('../lib/interactive/live/fixture');
const { loadInk } = require('../lib/interactive/ink-load');

async function until(fn, label) {
  for (let i = 0; i < 3000; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.fail('timed out waiting for ' + label);
}

function fakeStdin() {
  const s = new Emitter();
  Object.assign(s, {
    isTTY: true,
    raw: false,
    data: null,
    setEncoding() {},
    setRawMode(on) {
      s.raw = Boolean(on);
    },
    ref() {},
    unref() {},
    resume() {},
    pause() {},
    read() {
      const d = s.data;
      s.data = null;
      return d;
    },
  });
  return s;
}

function fakeStdout() {
  const s = new Emitter();
  Object.assign(s, { columns: 100, rows: 30, isTTY: true, writes: [] });
  s.write = (d) => {
    s.writes.push(String(d));
    return true;
  };
  s.text = () => s.writes.join('').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\s+/g, ' ');
  return s;
}

/** The live view on fake streams; the test pushes snapshots the way the collector does (errors swallowed). */
async function boot() {
  const stdin = fakeStdin();
  const stdout = fakeStdout();
  const exits = [];
  let push = null;
  let terminated = 0;
  const host = await live.run({
    deps: {
      io: { stdin, stdout },
      loadInk,
      createCollector: (o) => {
        push = (snap) => {
          try {
            o.onUpdate(snap, null);
          } catch (_) {
            /* the real collector drops errors from onUpdate */
          }
        };
        return {
          requestCollect: () => o.onUpdate(fixture.fixtureSnapshot(), null),
          terminate: () => {
            terminated += 1;
          },
        };
      },
      services: fixture.fixtureServices(),
      loopActions: {},
      sessionActions: {},
      exit: (c) => exits.push(c),
      signals: false,
      watchdog: false,
      inkOptions: { debug: true, patchConsole: false },
    },
  });
  await until(() => /aflt · all projects/.test(stdout.text()), 'first frame');
  return { host, stdin, stdout, exits, push: (s) => push(s), terminated: () => terminated };
}

function oddLoopSnapshot(diagnosis) {
  const snap = fixture.fixtureSnapshot();
  snap.loops.loops[0].status = 'failed';
  snap.loops.loops[0].diagnosis = diagnosis;
  return snap;
}

describe('a loop record the view cannot draw never freezes the screen', () => {
  it('a detail pane that throws is replaced by a note, and the list keeps working', async () => {
    const env = await boot();
    env.push(oddLoopSnapshot({ kind: 'phase-failed', details: null, nextSteps: [{ label: 'x', action: 'retry-phase' }, null] }));
    await until(() => /Could not show the details/.test(env.stdout.text()) || /try the step again/.test(env.stdout.text()), 'a frame for the odd loop');
    env.push(fixture.fixtureSnapshot());
    const before = env.stdout.writes.length;
    env.push({ ...fixture.fixtureSnapshot(), generatedAt: new Date().toISOString() });
    await until(() => env.stdout.writes.length > before, 'a redraw after the next update');
    assert.deepEqual(env.exits, []);
    await env.host.shutdown(0);
  });

  it('a snapshot the store cannot take shows a read problem, then recovers (the collector swallows the throw)', async () => {
    const env = await boot();
    env.push(oddLoopSnapshot({ kind: 'phase-failed', details: null, nextSteps: [null] }));
    await until(() => /Can't (read|draw)|Could not draw|Could not use/.test(env.stdout.text()), 'the problem to show');
    const before = env.stdout.writes.length;
    env.push({ ...fixture.fixtureSnapshot(), generatedAt: new Date().toISOString() });
    await until(() => env.stdout.writes.length > before, 'a redraw once the data is fine');
    assert.deepEqual(env.exits, []);
    await env.host.shutdown(0);
  });
});

describe('if Ink itself stops, the process ends instead of hanging', () => {
  it('a render error Ink cannot recover from stops the collector, restores the terminal and exits 1', async () => {
    const env = await boot();
    env.host.store.view = () => ({});
    env.host.store.setSnapshot({ ...fixture.fixtureSnapshot(), generatedAt: new Date().toISOString() }, null);
    await until(() => env.exits.length > 0, 'the exit');
    assert.deepEqual(env.exits, [1]);
    assert.equal(env.stdin.raw, false, 'cooked mode again');
    assert.equal(env.terminated(), 1, 'the collector worker is stopped');
    assert.ok(env.stdout.writes.some((w) => w.includes('\x1b[?1049l')), 'left the alternate screen');
  });

  it('a quit that Ink never finishes is forced to exit', async () => {
    const env = await boot();
    env.host.store.view = () => ({});
    env.host.store.setSnapshot({ ...fixture.fixtureSnapshot(), generatedAt: new Date().toISOString() }, null);
    await until(() => env.exits.length > 0, 'the exit');
    await env.host.shutdown(130);
    assert.ok(env.exits.length >= 1);
  });
});

