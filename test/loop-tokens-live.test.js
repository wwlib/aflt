'use strict';

/**
 * One source of truth for loop tokens, and live Cursor calls during a phase.
 *
 * - The dashboard, the live view and `aflt loop status --json` read a loop's
 *   token totals from the loop's own space (loop.loopUsageTotals), not from
 *   whatever home the viewing process has.
 * - Totals are labeled estimated only when no engine reported any usage.
 * - A running Cursor phase records its stream-json events as they arrive, so
 *   the making-of page and the live view see calls before the phase ends.
 * - "last output N min ago" / "no output for N min" for the running step.
 *
 * Hermetic: temp HOME / AGENTFLEET_HOME, stub cursor-agent, fake clocks.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const FIX = path.join(__dirname, 'fixtures', 'making-of');
const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-06T00:00:00.000Z' };

function clearMods() {
  for (const m of [
    '../lib/util',
    '../lib/usage',
    '../lib/turns',
    '../lib/loop',
    '../lib/registry',
    '../lib/config',
    '../lib/making-of',
    '../lib/fleet-snapshot',
    '../lib/dashboard-view-space',
    '../lib/interactive/live/spaces-snapshot',
    '../lib/interactive/live/rows',
    '../lib/interactive/live/detail',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function readLines(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function reportedUsage(total, input, output) {
  return {
    v: 1,
    accuracy: 'reported',
    cli: 'cursor',
    source: 'cursor-result',
    model: 'Grok 4.7 256K High',
    inputTokens: input,
    totalInput: input,
    outputTokens: output,
    totalTokens: total,
  };
}

function estimatedUsage(total) {
  return { v: 1, accuracy: 'estimated', cli: 'cursor', totalInput: total - 100, inputTokens: total - 100, outputTokens: 100, totalTokens: total };
}

function writeTurns(home, sessionId, turns) {
  const dir = path.join(home, 'runs', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'turns.jsonl'),
    turns.map((t, i) => JSON.stringify({ v: 1, turnId: `${sessionId}-${i}`, sessionId, engine: 'cursor', ...t })).join('\n') + '\n'
  );
}

/** Loop state with one phase session per entry of `phases` ({ id, status, sessionId }). */
function writeLoopState(home, name, phases, extra = {}) {
  const dir = path.join(home, 'loops', name);
  fs.mkdirSync(dir, { recursive: true });
  const state = {
    version: 1,
    name,
    status: 'completed',
    startedAt: '2026-12-06T19:00:00.000Z',
    updatedAt: '2026-12-06T22:00:00.000Z',
    completedAt: '2026-12-06T22:00:00.000Z',
    usageRollupVersion: 1,
    definition: {
      name,
      cwd: home,
      engine: 'cursor',
      phases: phases.map((p) => ({ id: p.id, prompt: 'x', eval: { command: ['true'] } })),
    },
    phases: Object.fromEntries(phases.map((p) => [p.id, { id: p.id, status: p.status || 'passed', sessionId: p.sessionId, attempts: 1 }])),
    phaseIndex: phases.length,
    phaseId: phases[phases.length - 1].id,
    history: [],
    ...extra,
  };
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2));
  return state;
}

describe('one source of truth for loop tokens', () => {
  let tmp;
  let fleetRoot;
  let spaceHome;
  let saved;
  const SPACE = 'tok-space';
  const LOOP = 'tok-loop';
  const CHAT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const phases = [
    { id: 'm0-init', sessionId: 'loop-tok-loop-m0-init-111111', usage: reportedUsage(270815, 260000, 10815) },
    { id: 'm1-art', sessionId: 'loop-tok-loop-m1-art-222222', usage: reportedUsage(2009217, 1990000, 19217) },
    { id: 'm2-village', sessionId: 'loop-tok-loop-m2-village-333333', usage: reportedUsage(1766911, 1750000, 16911) },
  ];
  const expectedTotal = 270815 + 2009217 + 1766911;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-tok-'));
    fleetRoot = path.join(tmp, '.agentfleet');
    spaceHome = path.join(fleetRoot, 'spaces', SPACE);
    fs.mkdirSync(spaceHome, { recursive: true });
    saved = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    process.env.HOME = tmp;
    // The viewing process (dashboard / live view) sits on the fleet root.
    process.env.AGENTFLEET_HOME = fleetRoot;
    clearMods();
    require('../lib/util').resetSpaceSelection();
    for (const p of phases) {
      writeTurns(spaceHome, p.sessionId, [
        { at: '2026-12-06T19:30:00.000Z', chatId: CHAT, source: 'headless-run', prompt: 'build', reply: 'done', usage: p.usage },
      ]);
    }
    writeLoopState(spaceHome, LOOP, phases);
    // The bug: a stray estimated copy of m0's session in the viewer's own home.
    writeTurns(fleetRoot, phases[0].sessionId, [
      { at: '2026-12-06T23:58:00.000Z', chatId: CHAT, source: 'cursor-transcript', prompt: 'build', reply: 'done', usage: estimatedUsage(712) },
    ]);
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('dashboard state, live view model and loop status --json agree on engine-reported totals', () => {
    const loop = require('../lib/loop');
    const ui = require('../templates/dashboard/dashboard.js');

    // Dashboard: the loops list (/api/loops) and the selected loop (/api/loops/:name?space=).
    const listed = require('../lib/dashboard-view-space').loopsPayloadForHome(spaceHome, { space: SPACE });
    const row = listed.loops.find((l) => l.name === LOOP);
    assert.equal(row.usage.totalTokens, expectedTotal);
    const detail = loop.statusReportForHome(spaceHome, LOOP, { space: SPACE });
    assert.equal(detail.usage.totalTokens, expectedTotal);
    assert.equal(detail.usage.turnCount, 3);
    assert.equal(detail.usage.accuracy, 'reported');
    assert.equal(detail.budget.tokensUsed, expectedTotal);
    const tile = ui.formatLoopUsage(detail.usage);
    assert.match(tile, /^4M tok · 3 turns · reported/);
    assert.doesNotMatch(tile, /~|estimated/);

    // Live view: snapshot of every space → loop row → detail pane.
    const { collectAllSpaces } = require('../lib/interactive/live/spaces-snapshot');
    const { buildRows } = require('../lib/interactive/live/rows');
    const { detailFor, shortNumber } = require('../lib/interactive/live/detail');
    const snap = collectAllSpaces({ spacesRoot: path.join(fleetRoot, 'spaces'), herdrFetch: NO_HERDR, isAlive: () => false });
    const liveRow = buildRows(snap, { selectedKey: `loop:${SPACE}/${LOOP}` }).find((r) => r.key === `loop:${SPACE}/${LOOP}`);
    assert.ok(liveRow, 'loop row in the live view');
    assert.equal(liveRow.loop.usage.totalTokens, expectedTotal);
    const pane = detailFor(liveRow, {}, {});
    const limits = pane.lines.find((l) => l.text.startsWith('Limits:'));
    assert.ok(limits.text.includes(`${shortNumber(expectedTotal)} tokens`), limits.text);
    assert.ok(!pane.lines.some((l) => /estimated/.test(l.text)));

    // CLI: aflt loop status --json in that space.
    const r = spawnSync(process.execPath, [afJs, 'loop', 'status', LOOP, '--json'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: spaceHome, AGENTFLEET_TEST_HERMETIC: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const cli = JSON.parse(r.stdout);
    assert.equal(cli.usage.totalTokens, expectedTotal);
    assert.equal(cli.usage.turnCount, 3);
    assert.equal(cli.usage.accuracy, 'reported');
    assert.equal(cli.budget.tokensUsed, expectedTotal);
    const text = spawnSync(process.execPath, [afJs, 'loop', 'status', LOOP], {
      encoding: 'utf8',
      env: { ...process.env, HOME: tmp, AGENTFLEET_HOME: spaceHome, AGENTFLEET_TEST_HERMETIC: '1' },
    });
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, new RegExp(`^tokens: ${expectedTotal} \\(engine-reported, 3 turns\\)$`, 'm'));
  });

  it('labels totals estimated only when no engine-reported usage exists', () => {
    const loop = require('../lib/loop');
    const ui = require('../templates/dashboard/dashboard.js');
    const { tokensText } = require('../lib/interactive/live/detail');

    // Mixed: a killed run left only an estimate; the reported runs win.
    const killed = 'loop-tok-loop-m3-npcs-444444';
    writeTurns(spaceHome, killed, [
      { at: '2026-12-06T21:00:00.000Z', chatId: 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee', source: 'headless-run', usage: estimatedUsage(900) },
    ]);
    writeLoopState(spaceHome, LOOP, [...phases, { id: 'm3-npcs', sessionId: killed, status: 'failed' }]);
    const mixed = loop.statusReportForHome(spaceHome, LOOP).usage;
    assert.equal(mixed.totalTokens, expectedTotal);
    assert.equal(mixed.accuracy, 'reported');
    assert.equal(mixed.estimatedTurnsNotCounted, 1);
    assert.match(ui.formatLoopUsage(mixed), /1 estimated not counted/);
    assert.doesNotMatch(ui.formatLoopUsage(mixed), /^~/);

    // Nothing reported anywhere: estimated, and said so.
    writeLoopState(spaceHome, 'est-only', [{ id: 'm0', sessionId: killed, status: 'failed' }]);
    const est = loop.statusReportForHome(spaceHome, 'est-only').usage;
    assert.equal(est.totalTokens, 900);
    assert.equal(est.accuracy, 'estimated');
    assert.match(ui.formatLoopUsage(est), /^~900 tok · 1 turn · estimated/);
    assert.equal(ui.formatLoopRowUsage(est), '~900 tok');
    assert.equal(tokensText(est), '~900 tokens (estimated)');
  });

  it('turn capture for a viewed space writes into that space, not the viewer home', () => {
    const turns = require('../lib/turns');
    const sid = 'viewed-session-1';
    const env = { ...process.env, AGENTFLEET_HOME: spaceHome };
    const out = turns.appendTurn(
      { sessionId: sid, chatId: CHAT, engine: 'cursor', source: 'cursor-transcript', prompt: 'p', reply: 'r', usage: estimatedUsage(500) },
      { env, skipEmit: true }
    );
    assert.equal(out.written, true);
    assert.ok(fs.existsSync(path.join(spaceHome, 'runs', sid, 'turns.jsonl')));
    assert.ok(fs.existsSync(path.join(spaceHome, 'runs', sid, 'usage-summary.json')));
    assert.ok(fs.existsSync(path.join(spaceHome, 'runs', sid, 'turns-index.json')));
    assert.equal(fs.existsSync(path.join(fleetRoot, 'runs', sid)), false, 'nothing written into the viewer home');
    // A second capture of the same turn is a duplicate in that space.
    const again = turns.appendTurn(
      { sessionId: sid, chatId: CHAT, engine: 'cursor', source: 'cursor-transcript', prompt: 'p', reply: 'r', at: out.turn.at, turnId: out.turn.turnId },
      { env, skipEmit: true }
    );
    assert.equal(again.written, false);
    assert.equal(fs.existsSync(path.join(fleetRoot, 'runs', sid)), false);
  });
});

describe('last output words', () => {
  const words = require('../lib/loop-status-words');
  const T0 = Date.parse('2026-12-06T20:00:00.000Z');
  const MIN = 60000;

  it('says how long ago the engine last printed, and "no output for" after the quiet threshold', () => {
    const at = new Date(T0).toISOString();
    assert.equal(words.QUIET_AFTER_MS, 10 * MIN);
    assert.equal(words.lastOutputWords({ at, source: 'output' }, T0 + 20000), 'last output just now');
    assert.equal(words.lastOutputWords({ at, source: 'output' }, T0 + 2 * MIN + 5000), 'last output 2 min ago');
    assert.equal(words.lastOutputWords({ at, source: 'output' }, T0 + 9 * MIN + 59000), 'last output 9 min ago');
    assert.equal(words.lastOutputWords({ at, source: 'output' }, T0 + 10 * MIN), 'no output for 10 min');
    assert.equal(words.lastOutputWords({ at, source: 'output' }, T0 + 75 * MIN), 'no output for 1 h 15 min');
    assert.equal(words.lastOutputWords({ at, source: 'start' }, T0 + 3 * MIN), 'no output yet · started 3 min ago');
    assert.equal(words.lastOutputWords({ at, source: 'output', quietAfterMs: 2 * MIN }, T0 + 3 * MIN), 'no output for 3 min');
    assert.equal(words.lastOutputWords(null, T0), '');
    for (const w of [
      words.lastOutputWords({ at, source: 'output' }, T0 + 30 * MIN),
      words.lastOutputWords({ at, source: 'start' }, T0 + 30 * MIN),
    ]) {
      assert.doesNotMatch(w, /stopped|stalled|dead/i);
    }
  });
});

describe('last output of the running step', () => {
  let tmp;
  let home;
  let saved;
  const T0 = Date.parse('2026-12-06T20:00:00.000Z');
  const MIN = 60000;
  const SID = 'loop-live-m2-village-abcdef';

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-lastout-'));
    home = path.join(tmp, '.agentfleet', 'spaces', 'live');
    fs.mkdirSync(home, { recursive: true });
    saved = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    process.env.HOME = tmp;
    process.env.AGENTFLEET_HOME = path.join(tmp, '.agentfleet');
    clearMods();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function runningState(extra = {}) {
    return writeLoopState(home, 'live', [{ id: 'm2-village', sessionId: SID, status: 'running' }], {
      status: 'running',
      step: 'run',
      attempt: 1,
      phaseIndex: 0,
      phaseId: 'm2-village',
      completedAt: null,
      ...extra,
    });
  }

  it('the activity record keeps the last output across file activity and resets on a new run', () => {
    const loop = require('../lib/loop');
    const opts = { home };
    loop.recordLoopActivity('live', { at: T0, source: 'start', phaseId: 'm2-village' }, opts);
    loop.recordLoopActivity('live', { at: T0 + MIN, source: 'output', phaseId: 'm2-village' }, opts);
    loop.recordLoopActivity('live', { at: T0 + 3 * MIN, source: 'files', phaseId: 'm2-village' }, opts);
    let act = loop.readLoopActivity('live', opts);
    assert.equal(act.source, 'files');
    assert.equal(act.lastOutputAt, new Date(T0 + MIN).toISOString());
    assert.equal(act.runStartedAt, new Date(T0).toISOString());
    loop.recordLoopActivity('live', { at: T0 + 5 * MIN, source: 'start', phaseId: 'm3-npcs' }, opts);
    act = loop.readLoopActivity('live', opts);
    assert.equal(act.lastOutputAt, undefined);
    assert.equal(act.runStartedAt, new Date(T0 + 5 * MIN).toISOString());
  });

  it('reads the newest of the activity record and the live Cursor stream file; shown in loop status and the live view', () => {
    const loop = require('../lib/loop');
    const { loopDetail } = require('../lib/interactive/live/detail');
    const ui = require('../templates/dashboard/dashboard.js');
    runningState();
    fs.writeFileSync(
      path.join(home, 'loops', 'live', 'runner.lock'),
      `${process.pid}\n${os.hostname()}\n${new Date().toISOString()}\n{}\n`
    );
    loop.recordLoopActivity('live', { at: T0, source: 'start', phaseId: 'm2-village' }, { home });
    loop.recordLoopActivity('live', { at: T0 + MIN, source: 'output', phaseId: 'm2-village' }, { home });
    const engineDir = path.join(home, 'runs', SID, 'engine');
    fs.mkdirSync(engineDir, { recursive: true });
    const stream = path.join(engineDir, 'cursor-chat-2026-12-06T20-00-00-000Z.stream.jsonl');
    fs.writeFileSync(stream, '{"type":"system"}\n');
    fs.utimesSync(stream, new Date(T0 + 4 * MIN), new Date(T0 + 4 * MIN));
    fs.writeFileSync(path.join(home, 'runs', SID, 'calls.jsonl'), '{"v":1}\n{"v":1}\n{"v":1}\n');

    const lo = loop.lastOutputOf(loop.loadStateFromHome(home, 'live'), { home });
    assert.equal(lo.at, new Date(T0 + 4 * MIN).toISOString());
    assert.equal(lo.source, 'output');
    assert.equal(lo.phaseId, 'm2-village');
    assert.equal(lo.calls, 3);

    const report = loop.statusReportForHome(home, 'live', { space: 'live' });
    assert.equal(report.lastOutput.calls, 3);
    assert.ok(report.lastOutput.text, 'server words for the dashboard');
    const withText = { ...report.lastOutput, text: 'last output 2 min ago' };
    assert.equal(ui.formatLoopLastOutput(withText), 'working · last output 2 min ago · 3 calls so far');

    const row = { type: 'loop', loop: { ...report, phases: [{ id: 'm2-village', status: 'running' }] }, status: { kind: 'running', text: 'running', color: 'green', phaseId: 'm2-village' } };
    const at6 = loopDetail(row, { nowMs: T0 + 6 * MIN }).lines.map((l) => l.text);
    assert.ok(at6.includes('  last output 2 min ago · 3 calls so far'), at6.join('\n'));
    const at16 = loopDetail(row, { nowMs: T0 + 16 * MIN }).lines;
    const quiet = at16.find((l) => l.text.includes('no output for'));
    assert.equal(quiet.text, '  no output for 12 min · 3 calls so far');
    assert.equal(quiet.style, 'yellow');
    assert.ok(!at16.some((l) => /stopped/i.test(l.text)), 'a quiet step is not called stopped');
  });

  it('nothing printed yet reads from the run start; no signal while checks run or after the loop ends', () => {
    const loop = require('../lib/loop');
    runningState();
    loop.recordLoopActivity('live', { at: T0, source: 'start', phaseId: 'm2-village' }, { home });
    let lo = loop.lastOutputOf(loop.loadStateFromHome(home, 'live'), { home });
    assert.equal(lo.source, 'start');
    assert.equal(lo.at, new Date(T0).toISOString());
    assert.equal(lo.calls, null);

    runningState({ step: 'eval' });
    assert.equal(loop.lastOutputOf(loop.loadStateFromHome(home, 'live'), { home }), null);
    runningState({ status: 'completed', step: 'run' });
    assert.equal(loop.lastOutputOf(loop.loadStateFromHome(home, 'live'), { home }), null);
  });
});

describe('live Cursor stream recording', () => {
  let tmp;
  let home;
  let saved;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-livestream-'));
    home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    saved = { AGENTFLEET_HOME: process.env.AGENTFLEET_HOME, AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN };
    process.env.AGENTFLEET_HOME = home;
    clearMods();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('appends complete event lines as they arrive and rebuilds calls.jsonl on its interval', () => {
    const mo = require('../lib/making-of');
    const sid = 'loop-live-probe-000001';
    const lines = fs.readFileSync(path.join(FIX, 'cursor-stream.jsonl'), 'utf8').split('\n').filter(Boolean);
    let t = 1000;
    const rec = mo.createCursorStreamRecorder({
      sessionId: sid,
      chatId: 'chat-1234',
      runStartedAt: '2026-12-06T20:00:00.000Z',
      phase: 'probe',
      env: { ...process.env, AGENTFLEET_HOME: home },
      intervalMs: 5000,
      now: () => t,
    });
    assert.equal(rec.file, mo.cursorStreamPath(sid, 'chat-1234', '2026-12-06T20:00:00.000Z', { home }));

    // Through the first tool call, split mid-line.
    const head = lines.slice(0, 8).join('\n') + '\n' + lines[8].slice(0, 20);
    rec.write(head.slice(0, 50));
    assert.equal(fs.existsSync(rec.file), false, 'no complete line yet');
    rec.write(head.slice(50));
    assert.equal(readLines(rec.file).length, 8, 'only complete lines are written');
    assert.equal(rec.events(), 8);
    const callsFile = path.join(home, 'runs', sid, 'calls.jsonl');
    const early = readLines(callsFile);
    assert.equal(early.length, 1, 'the first call (thinking + tool call) is visible during the run');
    assert.equal(early[0].toolCalls[0].result, 'hello probe\n');
    // A first run has no turn yet: the stream file alone says it is Cursor.
    assert.equal(mo.buildSessionRecord(sid).calls.length, 1);

    // More events inside the interval: appended now, calls.jsonl later.
    t += 1000;
    rec.write(lines[8].slice(20) + '\n' + lines.slice(9, 13).join('\n') + '\n');
    assert.equal(readLines(rec.file).length, 13);
    assert.equal(readLines(callsFile).length, 1);
    assert.equal(mo.buildSessionRecord(sid).calls.length, 2, 'the making-of reads the live stream directly');
    t += 5000;
    rec.write(lines[13]);
    rec.close();
    assert.equal(readLines(rec.file).length, 14);
    assert.equal(readLines(callsFile).length, 2);
    assert.equal(rec.lastEventAt(), t);
  });

  it('a Cursor loop phase shows its calls while the engine is still running', async () => {
    const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-livestream-stub-'));
    const repo = path.join(tmp, 'repo');
    const defDir = path.join(tmp, 'defs');
    fs.mkdirSync(repo, { recursive: true });
    fs.mkdirSync(defDir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    fs.copyFileSync(path.join(FIX, 'cursor-stream.jsonl'), path.join(stubDir, 'stream.jsonl'));
    const release = path.join(stubDir, 'release');
    const stub = path.join(stubDir, 'cursor-agent');
    fs.writeFileSync(
      stub,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "create-chat" ]]; then
  node -e 'process.stdout.write(require("crypto").randomUUID()+"\\n")'
  exit 0
fi
printf 'hello probe\\n' > "$PWD/a.txt"
head -n 8 "${stubDir}/stream.jsonl"
while [[ ! -f "${release}" ]]; do sleep 0.02; done
tail -n +9 "${stubDir}/stream.jsonl"
`,
      { mode: 0o755 }
    );
    process.env.AGENTFLEET_CURSOR_BIN = stub;
    const loop = require('../lib/loop');
    const mo = require('../lib/making-of');
    const file = path.join(defDir, 'live-cursor.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        name: 'live-cursor',
        cwd: repo,
        engine: 'cursor',
        allow: { commit: false, merge: false, push: false },
        budget: { maxRuns: 2, maxHours: 1 },
        phases: [
          {
            id: 'probe',
            session: 'live-cursor-probe',
            prompt: 'Read a.txt',
            eval: { command: ['test', '-f', 'a.txt'], exitCode: 0 },
            maxFixAttempts: 0,
            force: true,
          },
        ],
      })
    );
    const running = loop.runFromFile(file, { env: { ...process.env } });
    let settled = false;
    running.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    const tick = () => new Promise((r) => setTimeout(r, 20));
    try {
      let sid = null;
      let calls = [];
      for (let i = 0; i < 500 && !calls.length; i++) {
        await tick();
        const state = loop.loadState('live-cursor');
        sid = state && state.phases && state.phases.probe && state.phases.probe.sessionId;
        const callsFile = sid ? path.join(home, 'runs', sid, 'calls.jsonl') : null;
        if (callsFile && fs.existsSync(callsFile)) calls = readLines(callsFile);
      }
      assert.ok(calls.length >= 1, 'calls.jsonl has the first call before the phase ends');
      assert.equal(settled, false, 'the engine is still running');
      assert.equal(calls[0].phase, 'probe');
      assert.equal(mo.collectLoop('live-cursor').calls.length, 1);
      const report = loop.statusReport('live-cursor');
      assert.equal(report.status, 'running');
      assert.equal(report.lastOutput.source, 'output');
      assert.equal(report.lastOutput.calls, 1);
      assert.match(report.lastOutput.text, /^last output/);
      const page = mo.collectLoop('live-cursor', { nowMs: Date.now() });
      const probe = page.phases.find((p) => p.phase === 'probe');
      assert.match(probe.live.text, /^last output/);
      assert.equal(page.run.live.phaseId, 'probe');
    } finally {
      fs.writeFileSync(release, '');
      const result = await running;
      fs.rmSync(stubDir, { recursive: true, force: true });
      assert.equal(result.ok, true, result.error);
    }
    const sid = loop.loadState('live-cursor').phases.probe.sessionId;
    assert.equal(readLines(path.join(home, 'runs', sid, 'calls.jsonl')).length, 2);
    const streams = fs.readdirSync(path.join(home, 'runs', sid, 'engine')).filter((f) => f.endsWith('.stream.jsonl'));
    assert.equal(streams.length, 1, 'the live file and the final copy are the same file');
    assert.equal(readLines(path.join(home, 'runs', sid, 'engine', streams[0])).length, 14);
    assert.equal(readLines(path.join(home, 'runs', sid, 'turns.jsonl'))[0].usage.inputTokens, 6506);
  });
});
