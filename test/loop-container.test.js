'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const registry = require('../lib/registry');
const engine = require('../lib/engine');
const loop = require('../lib/loop');

let tmp;
let prev;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-loopc-'));
  prev = { home: process.env.AGENTFLEET_HOME, cursorBin: process.env.AGENTFLEET_CURSOR_BIN };
  process.env.AGENTFLEET_HOME = tmp;
  // Any engine create-chat would fail loudly.
  process.env.AGENTFLEET_CURSOR_BIN = path.join(tmp, 'no-such-cursor-agent');
});
afterEach(() => {
  for (const [k, v] of [['AGENTFLEET_HOME', prev.home], ['AGENTFLEET_CURSOR_BIN', prev.cursorBin]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function runAf(args) {
  const env = { ...process.env, AGENTFLEET_HOME: tmp };
  for (const k of ['AFLT_SPACE', 'AGENTFLEET_REGISTRY', 'AGENTFLEET_ID', 'AGENTFLEET_SESSION']) delete env[k];
  return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env });
}

describe('loop container sessions', () => {
  it('loop root is a container row: no engine chat is created', async () => {
    const root = await loop.ensureLoopRootSession({ name: 'demo', cwd: tmp, engine: 'cursor' });
    assert.equal(root.kind, 'loop');
    assert.equal(root.loopName, 'demo');
    assert.match(root.chatId, /^loop-[0-9a-f-]{36}$/);
    assert.equal(root.role, 'master');
    assert.equal(registry.findExact(root.id).kind, 'loop');
  });

  it('engine launch builders refuse containers (new kind and legacy loop-root tag)', () => {
    const legacy = {
      id: 'loop-old-1',
      title: 'loop-old',
      chatId: '11111111-2222-4333-8444-555555555555',
      cwd: tmp,
      engine: 'copilot',
      tags: ['loop', 'old', 'loop-root'],
    };
    for (const s of [{ ...legacy, tags: [], kind: 'loop', loopName: 'old' }, legacy]) {
      assert.throws(() => engine.buildInteractiveCommand(s, {}), (e) => e.code === 'LOOP_CONTAINER');
      assert.throws(() => engine.assertEngineAvailable(s), /loop status old/);
    }
  });

  it('CLI: resume/run/send refuse; ls shows kind loop', async () => {
    const root = await loop.ensureLoopRootSession({ name: 'demo', cwd: tmp, engine: 'copilot' });
    for (const args of [
      ['resume', root.id, '--here'],
      ['run', root.title, '--prompt', 'hi'],
      ['send', root.id, 'hi'],
    ]) {
      const r = runAf(args);
      assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr + r.stdout, /loop container, not a chat.*aflt loop status demo/s);
    }
    const ls = JSON.parse(runAf(['ls', '--json']).stdout);
    const row = ls.sessions.find((s) => s.id === root.id);
    assert.equal(row.kind, 'loop');
    assert.equal(row.loopName, 'demo');
  });
});

describe('live headless runs', () => {
  it('resume refuses and ls reports running despite a stale exited Herdr pane', () => {
    const s = registry.add({
      title: 'busy-kickoff',
      chatId: '11111111-2222-4333-8444-555555555555',
      cwd: tmp,
      engine: 'copilot',
      runPid: process.pid,
      runHost: os.hostname(),
      herdr: { runtime: 'exited', exitCode: 0, checkedAt: new Date().toISOString() },
    });
    const r = runAf(['resume', s.id, '--here', '--dry-run']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /running headless \(pid \d+\).*second engine/s);
    const row = JSON.parse(runAf(['ls', '--json']).stdout).sessions.find((x) => x.id === s.id);
    assert.equal(row.headlessRunning, true);
    assert.equal(row.workerStatus, 'running');
  });
});

describe('dashboard scanners skip loop containers', () => {
  it('reports no invalid Copilot chat ID for a loop container', () => {
    const { collectTaskCompletions } = require('../lib/task-completions');
    const turns = require('../lib/turns');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lc-scan-'));
    const container = {
      id: 'loop-demo-abc123',
      title: 'loop-demo',
      engine: 'copilot',
      kind: 'loop',
      loopName: 'demo',
      chatId: 'loop-00000000-0000-4000-8000-000000000000',
    };
    const env = { ...process.env, AGENTFLEET_HOME: home, COPILOT_HOME: home, AGENTFLEET_COPILOT_HOME: home };
    assert.deepEqual(collectTaskCompletions([container], { env }).errors, []);
    assert.deepEqual(turns.captureSessions([container], { env }).errors, []);
    assert.deepEqual(turns.backfillTurns([container], { env }).errors, []);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
