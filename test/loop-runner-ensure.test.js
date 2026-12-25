'use strict';

/**
 * aflt starts its own loop runners (spec section 3c / PR 2).
 * Every spawn here is an injected fake: no real process, no engine, no dashboard.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const loop = require('../lib/loop');
const registry = require('../lib/registry');
const runnerEnsure = require('../lib/loop-runner-ensure');
const spaceRunner = require('../lib/loop-space-runner');

const DEAD_PID = 2147483646;

let home;
let cwd;
let prev;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-ensure-home-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-ensure-cwd-'));
  prev = { home: process.env.AGENTFLEET_HOME, hhome: process.env.HOME };
  process.env.AGENTFLEET_HOME = home;
  process.env.HOME = home;
});

afterEach(() => {
  for (const [k, v] of [
    ['AGENTFLEET_HOME', prev.home],
    ['HOME', prev.hhome],
  ]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(cwd, { recursive: true, force: true });
});

function def(overrides = {}) {
  return {
    name: 'ensure-loop',
    cwd,
    allow: { commit: false, merge: false, push: false },
    phases: [
      { id: 'm1', type: 'script', eval: { command: ['true'], exitCode: 0 } },
      { id: 'm2', type: 'script', gate: 'approve', eval: { command: ['true'], exitCode: 0 } },
    ],
    ...overrides,
  };
}

function writeDef(body = def(), file = 'loop.json') {
  const p = path.join(cwd, file);
  fs.writeFileSync(p, JSON.stringify(body, null, 2) + '\n');
  return p;
}

/** Fake `child_process.spawn`: records calls, returns an alive-looking child. */
function fakeSpawn(pid = process.pid) {
  const calls = [];
  const spawn = (cmd, argv, options) => {
    const child = new EventEmitter();
    child.pid = pid;
    child.unrefCalled = false;
    child.unref = () => {
      child.unrefCalled = true;
    };
    calls.push({ cmd, argv, options, child });
    return child;
  };
  spawn.calls = calls;
  return spawn;
}

function startOpts(extra = {}) {
  return { home, spawn: fakeSpawn(), ...extra };
}

function writeLock(name, pid) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'runner.lock'),
    `${pid}\n${os.hostname()}\n${Date.now()}\n`
  );
}

function updateState(name, fn) {
  const state = loop.loadState(name);
  fn(state);
  loop.saveState(state);
}

describe('ensureLoopRunner', () => {
  it('refuses an unknown loop without spawning', () => {
    const spawn = fakeSpawn();
    const r = runnerEnsure.ensureLoopRunner('nope', { home, spawn });
    assert.equal(r.ok, false);
    assert.match(r.error, /no loop state/);
    assert.equal(spawn.calls.length, 0);
  });

  it('does nothing when the loop lock has a live pid', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    writeLock('ensure-loop', process.pid);
    const spawn = fakeSpawn();
    const r = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn });
    assert.equal(r.ok, true);
    assert.equal(r.started, false);
    assert.equal(r.alreadyRunning, true);
    assert.equal(r.pid, process.pid);
    assert.equal(spawn.calls.length, 0);
  });

  it('starts one detached `aflt loop resume <name>` logging to <home>/logs/loop-<name>.log', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const spawn = fakeSpawn(4242);
    const r = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn, space: 'lab' });
    assert.equal(r.ok, true);
    assert.equal(r.started, true);
    assert.equal(r.pid, 4242);
    const logPath = path.join(home, 'logs', 'loop-ensure-loop.log');
    assert.equal(r.logPath, logPath);
    assert.ok(fs.existsSync(logPath));

    assert.equal(spawn.calls.length, 1);
    const call = spawn.calls[0];
    assert.equal(call.cmd, process.execPath);
    assert.deepEqual(call.argv.slice(1), ['--space', 'lab', 'loop', 'resume', 'ensure-loop']);
    assert.equal(path.basename(call.argv[0]), 'af.js');
    assert.equal(call.options.detached, true);
    assert.equal(call.options.cwd, home);
    assert.equal(call.options.stdio[0], 'ignore');
    assert.equal(typeof call.options.stdio[1], 'number');
    assert.equal(call.options.env.AGENTFLEET_HOME, home);
    assert.equal(call.options.env.AFLT_LOOP_RUNNER_CHILD, '1');
    assert.equal(call.child.unrefCalled, true);
  });

  it('binds a runner of a named space home with --space even when no space is passed', () => {
    const spaceHome = path.join(home, '.agentfleet', 'spaces', 'proj-b');
    fs.mkdirSync(spaceHome, { recursive: true });
    const spawn = fakeSpawn(4343);
    const r = runnerEnsure.launchRunner('ensure-loop', { home: spaceHome, spawn, env: { PATH: process.env.PATH } });
    assert.equal(r.ok, true);
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['--space', 'proj-b', 'loop', 'resume', 'ensure-loop']);
    assert.equal(runnerEnsure.runnerSpaceName('/tmp/not-a-space', null), null);
  });

  it('adds --force only when asked', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const spawn = fakeSpawn();
    runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn, force: true });
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['loop', 'resume', 'ensure-loop', '--force']);
  });

  it('a second call right after a spawn does not start a second runner', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const spawn = fakeSpawn();
    const first = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn });
    const second = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn });
    assert.equal(first.started, true);
    assert.equal(second.started, false);
    assert.equal(second.alreadyRunning, true);
    assert.equal(second.starting, true);
    assert.equal(spawn.calls.length, 1);
  });

  it('spawns again when the earlier runner died, or its grace period passed', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const dead = fakeSpawn(DEAD_PID);
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn: dead }).started, true);
    const afterDeath = fakeSpawn();
    assert.equal(
      runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn: afterDeath }).started,
      true,
      'dead pid in the marker must not block a new runner'
    );
    const late = fakeSpawn();
    const r = runnerEnsure.ensureLoopRunner('ensure-loop', {
      home,
      spawn: late,
      now: Date.now() + runnerEnsure.SPAWN_GRACE_MS + 1000,
    });
    assert.equal(r.started, true, 'a runner that never took the lock is not trusted forever');
  });

  it('reports a launch failure and leaves no marker behind', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const throwing = () => {
      throw new Error('boom');
    };
    const r = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn: throwing });
    assert.equal(r.ok, false);
    assert.match(r.error, /boom/);
    const noPid = () => new EventEmitter();
    const r2 = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn: noPid });
    assert.equal(r2.ok, false);
    const spawn = fakeSpawn();
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).started, true);
  });

  it('does not start a runner for a finished loop, one waiting for approval, or a failed one', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    const spawn = fakeSpawn();

    updateState('ensure-loop', (s) => {
      s.status = 'completed';
    });
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).skipped, 'completed');

    updateState('ensure-loop', (s) => {
      s.status = 'waiting';
      s.gate = { phaseId: 'm2', waiting: true };
    });
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).skipped, 'waiting');

    updateState('ensure-loop', (s) => {
      s.status = 'failed';
      s.gate = { phaseId: 'm2', waiting: false };
    });
    const failed = runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn });
    assert.equal(failed.ok, false);
    assert.equal(failed.skipped, 'failed');
    assert.equal(spawn.calls.length, 0);
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn, force: true }).started, true);
  });

  it('hermetic suite: the default spawn refuses to start a real runner', () => {
    loop.startFromFile(writeDef(), { quiet: true });
    assert.equal(process.env.AGENTFLEET_TEST_HERMETIC, '1');
    const r = runnerEnsure.ensureLoopRunner('ensure-loop', { home });
    assert.equal(r.ok, false);
    assert.match(r.error, /disabled in hermetic tests/);
  });

  it('never talks to a dashboard', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'loop-runner-ensure.js'), 'utf8');
    assert.doesNotMatch(src, /require\(['"]\.\/dashboard|http\.|fetch\(|dashboard-serve/);
  });
});

describe('loop-space-runner compatibility shim', () => {
  it('re-exports the shared helpers and keeps the launch-and-wait contract', async () => {
    assert.equal(spaceRunner.spaceChildEnv, runnerEnsure.spaceChildEnv);
    assert.equal(spaceRunner.spaceLoopLogPath, runnerEnsure.spaceLoopLogPath);
    const spawn = fakeSpawn();
    const pending = spaceRunner.spawnLoopResume('x', { home, spawn });
    const child = spawn.calls[0].child;
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['loop', 'resume', 'x']);
    child.emit('exit', 3, null);
    const out = await pending;
    assert.equal(out.ok, true);
    assert.equal(out.waiting, true);
    assert.match(fs.readFileSync(out.logPath, 'utf8'), /dashboard: aflt loop resume x/);
  });
});

describe('aflt loop start is idempotent', () => {
  it('two starts: one registration, one runner spawn, no new sessions, one coded warning (nothing printed)', () => {
    // onPass commit without allow.commit produces a validation warning, so we can prove it prints once.
    const body = def();
    body.phases[0].onPass = 'commit';
    const file = writeDef(body);
    const loopInit = registry.add({
      title: 'loop-init-ensure-loop',
      chatId: '11111111-2222-4333-8444-555555555555',
      cwd,
      engine: 'cursor',
      status: 'active',
    });
    const sessionsBefore = registry.load().sessions.map((s) => s.id);
    assert.deepEqual(sessionsBefore, [loopInit.id]);

    const spawn = fakeSpawn();
    const written = [];
    const realWrite = process.stderr.write;
    process.stderr.write = (chunk, ...rest) => {
      written.push(String(chunk));
      return true;
    };
    let first;
    let second;
    try {
      first = runnerEnsure.startLoopDetached(file, { home, spawn });
      second = runnerEnsure.startLoopDetached(file, { home, spawn });
    } finally {
      process.stderr.write = realWrite;
    }

    assert.equal(first.ok, true);
    assert.equal(first.alreadyRegistered, undefined);
    assert.equal(first.runner.started, true);
    assert.equal(second.ok, true);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(second.runner.started, false);
    assert.equal(second.runner.alreadyRunning, true);
    assert.equal(spawn.calls.length, 1, 'exactly one runner spawn');

    const sessionsAfter = registry.load().sessions.map((s) => s.id);
    assert.deepEqual(sessionsAfter, sessionsBefore, 'start creates no loop-init or root session');
    assert.equal(
      registry.load().sessions.filter((s) => s.title === 'loop-init-ensure-loop').length,
      1
    );

    const state = loop.loadState('ensure-loop');
    assert.equal(
      state.history.filter((h) => h.event === 'loop.activated').length,
      1,
      'registered once'
    );
    // The library never prints (spec 7.3): the warning comes back once, coded,
    // on the first start and not at all on the repeat.
    assert.deepEqual(
      written.filter((w) => w.startsWith('WARNING:')),
      [],
      `library printed: ${written.join('')}`
    );
    assert.deepEqual(first.warnings.map((w) => w.code), ['on-pass-not-allowed']);
    assert.deepEqual(second.warnings, []);
  });

  it('start on a live runner (lock held) spawns nothing and changes nothing', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'running';
    });
    writeLock('ensure-loop', process.pid);
    const before = fs.readFileSync(loop.statePath('ensure-loop'), 'utf8');
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(file, { home, spawn });
    assert.equal(r.ok, true);
    assert.equal(r.alreadyRegistered, true);
    assert.equal(r.runner.alreadyRunning, true);
    assert.equal(spawn.calls.length, 0);
    assert.equal(fs.readFileSync(loop.statePath('ensure-loop'), 'utf8'), before);
  });

  it('start on a registered loop whose runner died launches a runner without re-registering', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'running';
    });
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(file, { home, spawn });
    assert.equal(r.alreadyRegistered, true);
    assert.equal(r.runner.started, true);
    assert.equal(spawn.calls.length, 1);
    assert.equal(
      loop.loadState('ensure-loop').history.filter((h) => h.event === 'loop.activated').length,
      1
    );
  });

  it('start on a loop waiting for approval says so and starts nothing', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'waiting';
      s.gate = { phaseId: 'm2', waiting: true };
    });
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(file, { home, spawn });
    assert.equal(r.runner.skipped, 'waiting');
    assert.equal(spawn.calls.length, 0);
  });

  it('a paused loop is registered again as queued and gets a runner', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'paused';
    });
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(file, { home, spawn, quiet: true });
    assert.equal(r.alreadyRegistered, undefined);
    assert.equal(r.status, 'pending');
    assert.equal(r.runner.started, true);
  });

  it('run: false only registers', () => {
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(writeDef(def()), { home, spawn, run: false, quiet: true });
    assert.equal(r.ok, true);
    assert.equal(r.runner, null);
    assert.equal(spawn.calls.length, 0);
  });

  it('a refused start (completed loop) starts no runner', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'completed';
    });
    const spawn = fakeSpawn();
    const r = runnerEnsure.startLoopDetached(file, { home, spawn });
    assert.equal(r.ok, false);
    assert.equal(r.runner, null);
    assert.equal(spawn.calls.length, 0);
  });
});

describe('signals start a runner through the same helper', () => {
  it('approve, retry, and budget resume each leave a state that ensureLoopRunner launches', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });

    updateState('ensure-loop', (s) => {
      s.status = 'waiting';
      s.gate = { phaseId: 'm2', waiting: true };
    });
    assert.equal(loop.requestApprove('ensure-loop').ok, true);
    let spawn = fakeSpawn(DEAD_PID);
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).started, true);

    updateState('ensure-loop', (s) => {
      s.status = 'failed';
      s.phases.m1.status = 'failed';
    });
    assert.equal(loop.retryPhase('ensure-loop', { phaseId: 'm1' }).ok, true);
    spawn = fakeSpawn(DEAD_PID);
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).started, true);

    updateState('ensure-loop', (s) => {
      s.status = 'failed';
    });
    assert.equal(loop.updateLoopBudget('ensure-loop', { maxRuns: 9 }).ok, true);
    assert.equal(loop.requestResume('ensure-loop', { force: true }).ok, true);
    spawn = fakeSpawn(DEAD_PID);
    assert.equal(runnerEnsure.ensureLoopRunner('ensure-loop', { home, spawn }).started, true);
  });
});

describe('continueLoopDetached', () => {
  it('starts one detached `aflt loop continue <name>` when there is new work', async () => {
    const body = def({
      phases: [{ id: 'm1', type: 'script', eval: { command: ['true'], exitCode: 0 } }],
    });
    const file = writeDef(body);
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'completed';
      s.phases.m1.status = 'passed';
    });
    body.phases.push({ id: 'm2', type: 'script', eval: { command: ['true'], exitCode: 0 } });
    writeDef(body, 'loop.json');
    const spawn = fakeSpawn(5151);
    const r = await runnerEnsure.continueLoopDetached('ensure-loop', { home, spawn });
    assert.equal(r.ok, true);
    assert.equal(r.started, true);
    assert.equal(r.pid, 5151);
    assert.deepEqual(r.pending, ['m2']);
    const logPath = path.join(home, 'logs', 'loop-ensure-loop.log');
    assert.equal(r.logPath, logPath);
    assert.equal(spawn.calls.length, 1);
    assert.deepEqual(spawn.calls[0].argv.slice(1), ['loop', 'continue', 'ensure-loop']);
    assert.equal(spawn.calls[0].options.env.AFLT_LOOP_RUNNER_CHILD, '1');
  });
});

describe('CLI wiring (no real runner is ever started)', () => {
  function af(args) {
    const env = { ...process.env, AGENTFLEET_HOME: home, HOME: home, AGENTFLEET_TEST_HERMETIC: '1' };
    for (const k of ['AGENTFLEET_REGISTRY', 'AGENTFLEET_ID', 'AGENTFLEET_SESSION']) delete env[k];
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env, cwd, timeout: 60000 });
  }

  it('loop start rejects unknown flags before registering (#171)', () => {
    const file = writeDef(def());
    const dry = af(['loop', 'start', file, '--dry-run']);
    assert.notEqual(dry.status, 0, dry.stdout);
    assert.match(dry.stderr, /unknown flag: --dry-run/i);
    assert.match(dry.stderr, /aflt loop run .* --dry-run/i);
    assert.match(dry.stderr, /aflt loop validate/i);
    assert.equal(loop.loadState('ensure-loop'), null);

    const dryJson = af(['loop', 'start', file, '--dry-run', '--json']);
    assert.notEqual(dryJson.status, 0, dryJson.stderr);
    const j = JSON.parse(dryJson.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.code, 'UNKNOWN_FLAG');
    assert.match(j.error, /--dry-run/);
    assert.match(j.error, /loop run/i);
    assert.equal(loop.loadState('ensure-loop'), null);

    const bogus = af(['loop', 'start', file, '--force']);
    assert.notEqual(bogus.status, 0, bogus.stdout);
    assert.match(bogus.stderr, /unknown flag: --force/i);
    assert.equal(loop.loadState('ensure-loop'), null);
  });

  it('loop start --no-run registers and prints one line', () => {
    const file = writeDef(def());
    const out = af(['loop', 'start', file, '--no-run']);
    assert.equal(out.status, 0, out.stderr);
    const lines = out.stdout.trim().split('\n');
    assert.equal(lines.length, 1, out.stdout);
    assert.match(lines[0], /Loop ensure-loop is saved \(no runner started\)/);
    assert.equal(loop.loadState('ensure-loop').status, 'pending');
    assert.equal(fs.existsSync(path.join(home, 'logs', 'loop-ensure-loop.log')), false);
  });

  it('loop start tries the helper (hermetic guard stops the real spawn) and re-running does not re-register', () => {
    const file = writeDef(def());
    const first = af(['loop', 'start', file, '--json']);
    assert.equal(first.status, 1, first.stdout + first.stderr);
    const j1 = JSON.parse(first.stdout);
    assert.equal(j1.ok, false);
    assert.match(j1.error, /hermetic/);
    assert.equal(j1.state.name, 'ensure-loop');

    const second = af(['loop', 'start', file, '--json']);
    const j2 = JSON.parse(second.stdout);
    assert.equal(j2.alreadyRegistered, true);
    assert.equal(
      loop.loadState('ensure-loop').history.filter((h) => h.event === 'loop.activated').length,
      1
    );
  });

  it('loop approve, retry, budget --resume, and resume --detach go through the helper', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'waiting';
      s.gate = { phaseId: 'm2', waiting: true };
    });
    const approve = af(['loop', 'approve', 'ensure-loop', '--json']);
    assert.equal(approve.status, 1, approve.stdout + approve.stderr);
    const a = JSON.parse(approve.stdout);
    assert.equal(a.ok, true);
    assert.equal(a.runner.ok, false);
    assert.match(a.runner.error, /hermetic/);

    updateState('ensure-loop', (s) => {
      s.status = 'failed';
      s.phases.m1.status = 'failed';
    });
    const retry = af(['loop', 'retry', 'ensure-loop', '--phase', 'm1', '--json']);
    assert.equal(retry.status, 1, retry.stdout + retry.stderr);
    assert.match(JSON.parse(retry.stdout).runner.error, /hermetic/);

    const budget = af(['loop', 'budget', 'ensure-loop', '--max-runs', '7', '--resume', '--json']);
    const b = JSON.parse(budget.stdout);
    assert.equal(b.resume.ok, true);
    assert.match(b.runner.error, /hermetic/);

    const detach = af(['loop', 'resume', 'ensure-loop', '--detach', '--json']);
    assert.equal(detach.status, 1, detach.stdout + detach.stderr);
    assert.match(JSON.parse(detach.stdout).runner.error, /hermetic/);
  });

  it('--no-run on approve and retry only records the signal', () => {
    loop.startFromFile(writeDef(def()), { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'waiting';
      s.gate = { phaseId: 'm2', waiting: true };
    });
    const approve = af(['loop', 'approve', 'ensure-loop', '--no-run']);
    assert.equal(approve.status, 0, approve.stderr);
    assert.match(approve.stdout, /Approved m2\. Start it: aflt loop resume ensure-loop --detach/);
    assert.doesNotMatch(approve.stdout, /dashboard|scheduler/i);
  });

  it('resume --detach on a finished loop says so and exits 0', () => {
    loop.startFromFile(writeDef(def()), { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'completed';
    });
    const out = af(['loop', 'resume', 'ensure-loop', '--detach']);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /is finished/);
  });

  it('help describes background start, not a dashboard scheduler', () => {
    const help = af(['help']).stdout;
    const start = help.slice(help.indexOf('aflt loop start <file>'), help.indexOf('aflt loop pause'));
    assert.match(start, /background/);
    assert.match(start, /No dashboard needed/);
    assert.doesNotMatch(start, /scheduler/);
    assert.match(help, /aflt loop resume <name> \[--detach\]/);
    assert.match(help, /aflt loop continue <name\|file> \[--dry-run\] \[--detach\]/);
    assert.match(help, /aflt loop approve <name> \[--json\] \[--no-run\]/);
  });

  it('loop continue --detach goes through continueLoopDetached', () => {
    const file = writeDef(def());
    loop.startFromFile(file, { quiet: true });
    updateState('ensure-loop', (s) => {
      s.status = 'completed';
    });
    const detach = af(['loop', 'continue', 'ensure-loop', '--detach', '--json']);
    assert.equal(detach.status, 1, detach.stdout + detach.stderr);
    const j = JSON.parse(detach.stdout);
    assert.equal(j.detach, true);
    assert.equal(j.loopContinue, true);
    assert.equal(j.ok, false);
    assert.match(String(j.error || ''), /hermetic|nothing/i);
  });

  it('continue --detach refuses --dry-run', () => {
    const out = af(['loop', 'continue', 'ensure-loop', '--detach', '--dry-run']);
    assert.equal(out.status, 1);
    assert.match(out.stderr + out.stdout, /cannot combine --detach with --dry-run/i);
  });
});
