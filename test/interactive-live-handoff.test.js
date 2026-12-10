'use strict';

/**
 * Live view -> start flow -> live view (`n`). Ink gives the terminal up on
 * unmount (raw mode off, stdin unref'd); with the collector stopped nothing
 * else keeps node alive, so the process used to exit before the prompts read
 * a key. These tests cover the hold (a real child process with an unref'd
 * stdin), and the whole handoff in `run()` with fake terminal streams, a fake
 * collector and an injected start flow (no engines, no runners, no clack).
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const path = require('path');
const { spawn } = require('child_process');

const live = require('../lib/interactive/live');
const fixture = require('../lib/interactive/live/fixture');
const { holdTerminal, KEEP_ALIVE_MS } = require('../lib/interactive/live/terminal-handoff');
const { loadInk } = require('../lib/interactive/ink-load');

const HANDOFF_FILE = path.join(__dirname, '..', 'lib', 'interactive', 'live', 'terminal-handoff.js');
const ALT_ON = '\x1b[?1049h';
const ALT_OFF = '\x1b[?1049l';

async function until(fn, label) {
  for (let i = 0; i < 5000; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.fail(`timed out waiting for ${label}`);
}

function fakeTimers() {
  let next = 1;
  const active = new Set();
  return {
    setInterval: (fn, ms) => {
      const id = next++;
      active.add(id);
      fakeTimers.last = { id, ms };
      return id;
    },
    clearInterval: (id) => active.delete(id),
    active: () => active.size,
  };
}

function fakeStdin() {
  const s = new EventEmitter();
  Object.assign(s, {
    isTTY: true,
    refd: true,
    raw: false,
    paused: false,
    log: [],
    data: null,
    setEncoding() {},
    setRawMode(on) {
      s.raw = Boolean(on);
      s.log.push(`raw:${on ? 'on' : 'off'}`);
    },
    ref() {
      s.refd = true;
      s.log.push('ref');
    },
    unref() {
      s.refd = false;
      s.log.push('unref');
    },
    resume() {
      s.paused = false;
      s.log.push('resume');
    },
    pause() {
      s.paused = true;
      s.log.push('pause');
    },
    read() {
      const d = s.data;
      s.data = null;
      return d;
    },
    write(d) {
      s.data = d;
      s.emit('readable');
    },
  });
  return s;
}

function fakeStdout(columns = 100, rows = 30) {
  const s = new EventEmitter();
  Object.assign(s, { columns, rows, isTTY: true, writes: [] });
  s.write = (d) => {
    s.writes.push(String(d));
    return true;
  };
  s.count = (text) => s.writes.filter((w) => w === text).length;
  s.lastFrame = () => [...s.writes].reverse().find((w) => w !== ALT_ON && w !== ALT_OFF && w !== '\x07') || '';
  return s;
}

describe('holdTerminal', () => {
  it('references and resumes stdin, leaves raw mode off, keeps one idle timer, and lets go on release', () => {
    const stdin = fakeStdin();
    stdin.unref();
    stdin.raw = true;
    stdin.log.length = 0;
    const timers = fakeTimers();
    const hold = holdTerminal({ stdin }, timers);
    assert.equal(stdin.refd, true, 'stdin keeps the process alive');
    assert.equal(stdin.raw, false, 'the prompts turn raw mode on themselves');
    assert.equal(stdin.paused, false);
    assert.equal(timers.active(), 1);
    assert.equal(fakeTimers.last.ms, KEEP_ALIVE_MS);
    stdin.pause();
    stdin.log.length = 0;
    hold.release();
    hold.release();
    assert.equal(timers.active(), 0);
    assert.equal(stdin.raw, false);
    assert.ok(!stdin.log.includes('pause'), 'release never pauses stdin (#74)');
    assert.deepEqual(stdin.log.filter((e) => e === 'resume'), ['resume'], 'release resumes stdin once, restarting the TTY handle');
    assert.equal(stdin.paused, false, 'flowing again even after a prompt (clack spinner) paused it');
    assert.equal(stdin.refd, false, 'unreferenced, the state Ink leaves it in; Ink references it again on mount');
  });

  it('works without a terminal (no stdin)', () => {
    const timers = fakeTimers();
    holdTerminal({}, timers).release();
    assert.equal(timers.active(), 0);
  });
});

describe('the process stays alive while the prompts run (real child process)', () => {
  // The child does what Ink does on unmount (stdin unref'd), then waits for one line.
  const CHILD = `
    const readline = require('readline');
    const { holdTerminal } = require(${JSON.stringify(HANDOFF_FILE)});
    process.stdin.unref();
    const hold = process.argv[1] === 'hold' ? holdTerminal(process) : null;
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    process.stdout.write('READY\\n');
    rl.question('', (answer) => {
      process.stdout.write('GOT ' + answer + '\\n');
      if (hold) hold.release();
      rl.close();
    });
  `;

  function runChild(mode, feed) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', CHILD, mode], { stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      let fed = false;
      child.stdin.on('error', () => {});
      child.stdout.on('data', (d) => {
        out += d;
        if (feed && !fed && out.includes('READY')) {
          fed = true;
          child.stdin.write('hello\n');
        }
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out }));
    });
  }

  it('without the hold, node exits before the prompt gets a key (the bug)', async () => {
    const r = await runChild('plain', false);
    assert.equal(r.code, 0);
    assert.match(r.out, /READY/);
    assert.doesNotMatch(r.out, /GOT/);
  });

  it('with the hold, the prompt reads its answer and the process ends after release', async () => {
    const r = await runChild('hold', true);
    assert.equal(r.code, 0);
    assert.match(r.out, /GOT hello/);
  });
});

describe('live view -> n -> start flow -> live view', () => {
  let loaded;
  before(async () => {
    loaded = await loadInk();
  });

  /** Start the live view on fake streams; `startFlow(opts)` is the injected flow. */
  async function boot(startFlow, extra = {}) {
    const stdin = fakeStdin();
    const stdout = fakeStdout(extra.columns || 100, extra.rows || 30);
    const timers = fakeTimers();
    const collectors = { created: 0, alive: 0, terminated: 0 };
    const exits = [];
    const host = await live.run({
      select: extra.select || null,
      deps: {
        io: { stdin, stdout },
        loadInk: async () => loaded,
        createCollector: (o) => {
          collectors.created += 1;
          collectors.alive += 1;
          let stopped = false;
          return {
            requestCollect: () => {
              if (!stopped) o.onUpdate(fixture.fixtureSnapshot(), null);
            },
            terminate: () => {
              stopped = true;
              collectors.alive -= 1;
              collectors.terminated += 1;
            },
          };
        },
        services: fixture.fixtureServices(),
        loopActions: {},
        sessionActions: {},
        runStartFlow: startFlow,
        exit: (code) => exits.push(code),
        signals: false,
        timers,
        inkOptions: { debug: true, patchConsole: false },
      },
    });
    return { host, stdin, stdout, timers, collectors, exits };
  }

  it('Ink lets go, the terminal is held for the prompts, the live view mounts again with the new loop selected', async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    let atFlow = null;
    let env;
    const startFlow = async (o) => {
      atFlow = {
        fromLive: o.fromLive,
        refd: env.stdin.refd,
        raw: env.stdin.raw,
        timers: env.timers.active(),
        collectorsAlive: env.collectors.alive,
        leftAltScreen: env.stdout.count(ALT_OFF),
        unrefBeforeFlow: env.stdin.log.includes('unref'),
      };
      await gate;
      return { ok: true, handoff: { space: 'quick-cli', loop: 'quick-cli-2' } };
    };
    env = await boot(startFlow);
    try {
      await until(() => /aflt · all projects/.test(env.stdout.lastFrame()), 'first frame');
      assert.equal(env.host.store.selectedRow().key, 'loop:quick-cli/quick-cli');
      assert.equal(env.stdout.count(ALT_ON), 1);
      await until(() => env.stdin.raw, 'Ink to turn raw mode on');
      assert.equal(env.stdin.refd, true);

      await env.host.store.handleToken('n');
      await until(() => atFlow, 'the start flow to begin');
      assert.equal(atFlow.fromLive, true);
      assert.equal(atFlow.unrefBeforeFlow, true, 'Ink gave stdin up first (the cause of the exit)');
      assert.equal(atFlow.refd, true, 'stdin is referenced again for the prompts');
      assert.equal(atFlow.raw, false);
      assert.equal(atFlow.timers, 1, 'one idle timer keeps the process alive');
      assert.equal(atFlow.collectorsAlive, 0, 'the collector is stopped while the prompts run');
      assert.equal(atFlow.leftAltScreen, 1, 'the live screen is gone before the prompts draw');
      assert.deepEqual(env.exits, []);

      release();
      await until(() => env.collectors.created === 2, 'the collector to start again');
      await until(() => env.stdout.count(ALT_ON) === 2, 'the live view to mount again');
      await until(() => env.host.store.selectedRow() && env.host.store.selectedRow().key === 'loop:quick-cli/quick-cli-2', 'the new loop to be selected');
      assert.equal(env.timers.active(), 0, 'the hold ended');
      assert.equal(env.stdin.refd, true, 'Ink references stdin again');
      assert.deepEqual(env.exits, [], 'the process never exits');
      await until(() => /aflt · all projects/.test(env.stdout.lastFrame()) && /quick-cli-2/.test(env.stdout.lastFrame()), 'a frame with the list');
    } finally {
      await env.host.shutdown(0);
    }
    assert.deepEqual(env.exits, [0]);
    assert.equal(env.collectors.alive, 0, 'the collector is stopped at quit');
  });

  it('cancelling the flow returns to the live view with the selection unchanged', async () => {
    let seen = 0;
    const env = await boot(async () => {
      seen += 1;
      return { ok: true, cancelled: true };
    });
    try {
      await until(() => env.host.store.selectedRow(), 'first rows');
      await env.host.store.handleToken('down');
      const before = env.host.store.selectedRow().key;
      await env.host.store.handleToken('n');
      await until(() => seen === 1 && env.collectors.created === 2 && env.stdout.count(ALT_ON) === 2, 'the live view to mount again');
      assert.equal(env.host.store.selectedRow().key, before);
      assert.equal(env.host.store.state.flash, '');
      assert.deepEqual(env.exits, []);
      assert.equal(env.timers.active(), 0);
    } finally {
      await env.host.shutdown(0);
    }
  });

  it('a start flow that throws still returns to the live view, and says so', async () => {
    const env = await boot(async () => {
      throw new Error('boom');
    });
    try {
      await until(() => env.host.store.selectedRow(), 'first rows');
      await env.host.store.handleToken('n');
      await until(() => env.collectors.created === 2 && env.stdout.count(ALT_ON) === 2, 'the live view to mount again');
      assert.equal(env.timers.active(), 0, 'the hold is released even on an error');
      assert.deepEqual(env.exits, []);
    } finally {
      await env.host.shutdown(0);
    }
  });

  it('n pressed twice while the flow runs starts one flow', async () => {
    let release;
    const gate = new Promise((r) => {
      release = r;
    });
    let calls = 0;
    const env = await boot(async () => {
      calls += 1;
      await gate;
      return { ok: true, cancelled: true };
    });
    try {
      await until(() => env.host.store.selectedRow(), 'first rows');
      const first = env.host.startSomethingNew();
      await until(() => calls === 1, 'the flow to begin');
      await env.host.startSomethingNew();
      assert.equal(calls, 1);
      release();
      await first;
      await until(() => env.stdout.count(ALT_ON) === 2, 'the live view to mount again');
    } finally {
      await env.host.shutdown(0);
    }
  });
});
