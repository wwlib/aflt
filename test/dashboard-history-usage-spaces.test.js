'use strict';

/**
 * TASK B — dashboard history / usage / spaces stress-test fixes.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

function clearMods() {
  for (const m of [
    '../lib/util',
    '../lib/usage',
    '../lib/turns',
    '../lib/loop',
    '../lib/registry',
    '../lib/config',
    '../lib/memory',
    '../lib/run-history',
    '../lib/prompt-text',
    '../lib/space',
    '../lib/dashboard-view-space',
    '../lib/dashboard',
    '../lib/display-state',
    '../templates/dashboard/dashboard.js',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function withHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-b-home-'));
  const prev = {
    HOME: process.env.HOME,
    AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
    AFLT_SPACE: process.env.AFLT_SPACE,
  };
  process.env.HOME = home;
  process.env.AGENTFLEET_HOME = home;
  delete process.env.AFLT_SPACE;
  clearMods();
  try {
    return fn(home);
  } finally {
    clearMods();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
}

describe('B1 live token figures', () => {
  it('excludes estimated transcript turns covered by a headless-run owner', () => {
    const usage = require('../lib/usage');
    const chatId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const reported = usage.normalizeCursorUsage({
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    const estimated = usage.estimateUsageFromText({
      prompt: 'build m0',
      reply: 'ok',
      cli: 'cursor',
    });
    const turns = [
      {
        at: '2026-12-01T04:05:15.000Z',
        chatId,
        source: 'headless-run',
        usage: reported,
      },
      {
        at: '2026-12-01T04:05:24.000Z',
        chatId,
        source: 'cursor-transcript',
        usage: estimated,
      },
    ];
    const summary = usage.summarizeSessionUsage(turns);
    assert.equal(summary.turnCount, 1);
    assert.equal(summary.estimatedTurns, 0);
    assert.equal(summary.dedupedTurns, 1);
    assert.equal(summary.totalTokens, reported.totalTokens);
  });

  it('defers estimated turns while a headless run is in progress (no headless row yet)', () => {
    const usage = require('../lib/usage');
    const estimated = usage.estimateUsageFromText({
      prompt: 'still running',
      reply: 'partial',
      cli: 'cursor',
    });
    const turns = [
      {
        at: '2026-12-01T04:05:24.000Z',
        chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        source: 'cursor-transcript',
        usage: estimated,
      },
    ];
    const live = usage.summarizeSessionUsage(turns, { headlessRunInProgress: true });
    assert.equal(live.turnCount, 0);
    assert.equal(live.totalTokens, null);
    const idle = usage.summarizeSessionUsage(turns, { headlessRunInProgress: false });
    assert.equal(idle.turnCount, 1);
    assert.equal(idle.estimatedTurns, 1);
  });

  it('double-count note only for pre-fix rollups (no usageRollupVersion)', () => {
    withHome((home) => {
      const usage = require('../lib/usage');
      const loop = require('../lib/loop');
      const ui = require('../templates/dashboard/dashboard.js');
      const id = 'phase-m1';
      const dir = path.join(home, 'runs', id);
      fs.mkdirSync(dir, { recursive: true });
      const reported = {
        v: 1,
        accuracy: 'reported',
        cli: 'cursor',
        totalTokens: 1000,
        totalInput: 900,
        outputTokens: 100,
        turnCount: 1,
        reportedTurns: 1,
        estimatedTurns: 0,
        partialTurns: 0,
      };
      fs.writeFileSync(
        path.join(dir, 'turns.jsonl'),
        JSON.stringify({
          v: 1,
          turnId: 't1',
          at: '2026-12-01T04:00:00.000Z',
          sessionId: id,
          chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          engine: 'cursor',
          source: 'headless-run',
          usage: reported,
        }) + '\n'
      );
      const loopsDir = path.join(home, 'loops', 'demo');
      fs.mkdirSync(loopsDir, { recursive: true });
      const oldState = {
        version: 1,
        name: 'demo',
        status: 'completed',
        definition: {
          name: 'demo',
          cwd: home,
          engine: 'cursor',
          phases: [{ id: 'm1', prompt: 'x', eval: { command: ['true'] } }],
        },
        phases: { m1: { id: 'm1', status: 'passed', sessionId: id } },
        usage: { ...reported, totalTokens: 2000, turnCount: 2 },
        // no usageRollupVersion → pre-fix
      };
      fs.writeFileSync(path.join(loopsDir, 'state.json'), JSON.stringify(oldState, null, 2));
      const old = loop.loopUsageForDisplay(oldState);
      assert.equal(old.totalTokens, 1000);
      assert.equal(old.storedTotalTokens, 2000);
      assert.equal(old.recomputed, true);
      assert.match(ui.formatLoopUsageNote(old), /double-count fix/);

      const newState = { ...oldState, usageRollupVersion: loop.USAGE_ROLLUP_VERSION };
      const neu = loop.loopUsageForDisplay(newState);
      assert.equal(neu.totalTokens, 1000);
      assert.equal(neu.storedTotalTokens, undefined);
      assert.equal(neu.recomputed, undefined);
      assert.equal(ui.formatLoopUsageNote(neu), '');
    });
  });
});

describe('B2 History duplicates + Cursor wrapper strip', () => {
  it('promptForDisplay strips <timestamp>/<user_query> then preamble', () => {
    const pt = require('../lib/prompt-text');
    const wrapped =
      '<timestamp>Tuesday, Dec 1, 2026, 11:05 PM (UTC-5)</timestamp>\n' +
      '<user_query>\n' +
      'Do not switch to plan mode.\n' +
      'Never use pkill/killall or pattern-matched kills; only stop PIDs you started.\n' +
      '\n' +
      'Build Milestone 0.\n' +
      '</user_query>';
    const out = pt.promptForDisplay(wrapped);
    assert.doesNotMatch(out, /<timestamp/i);
    assert.doesNotMatch(out, /user_query/i);
    assert.doesNotMatch(out, /Do not switch to plan mode/i);
    assert.doesNotMatch(out, /pkill/i);
    assert.match(out, /Build Milestone 0/);
  });

  it('historyEventsFromTurns drops cursor-transcript twin of headless-run', () => {
    withHome((home) => {
      const turns = require('../lib/turns');
      const runHistory = require('../lib/run-history');
      const usage = require('../lib/usage');
      const id = 'hello-m0';
      const chatId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
      const bare =
        'Do not switch to plan mode.\nNever use pkill/killall or pattern-matched kills; only stop PIDs you started.\n\nBuild M0.';
      const wrapped =
        '<timestamp>Tuesday, Dec 1, 2026, 11:05 PM (UTC-5)</timestamp>\n<user_query>\n' +
        bare +
        '\n</user_query>';
      const reported = usage.normalizeCursorUsage({
        inputTokens: 5000,
        outputTokens: 200,
        cacheReadTokens: 1000,
        cacheWriteTokens: 0,
      });
      const estimated = usage.estimateUsageFromText({ prompt: wrapped, reply: 'partial reply', cli: 'cursor' });
      const dir = path.join(home, 'runs', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'turns.jsonl'),
        [
          JSON.stringify({
            v: 1,
            turnId: 'c1',
            at: '2026-12-02T04:05:24.000Z',
            sessionId: id,
            chatId,
            engine: 'cursor',
            source: 'cursor-transcript',
            prompt: wrapped,
            reply: 'partial reply with tool_use…',
            usage: estimated,
          }),
          JSON.stringify({
            v: 1,
            turnId: 'h1',
            at: '2026-12-02T04:05:15.000Z',
            sessionId: id,
            chatId,
            engine: 'cursor',
            source: 'headless-run',
            prompt: bare,
            reply: 'full stdout reply',
            usage: reported,
          }),
        ].join('\n') + '\n'
      );
      const events = runHistory.historyEventsFromTurns({ id, title: id, engine: 'cursor' });
      assert.equal(events.length, 1);
      assert.equal(events[0].source, 'headless-run');
      assert.equal(events[0].kind, 'headless');
      assert.doesNotMatch(events[0].prompt || '', /<timestamp/i);
      assert.doesNotMatch(events[0].prompt || '', /user_query/i);
      const excerpt = runHistory.promptExcerpt(wrapped);
      assert.doesNotMatch(excerpt, /<timestamp/i);
      assert.match(excerpt, /Build M0/);
    });
  });

  it('syncCursorSession suppresses transcript even when replies differ', () => {
    withHome((home) => {
      const turns = require('../lib/turns');
      const usage = require('../lib/usage');
      const chatId = 'cccccccc-dddd-eeee-ffff-000000000001';
      const cursorHome = path.join(home, '.cursor');
      process.env.AGENTFLEET_CURSOR_HOME = cursorHome;
      const dir = path.join(cursorHome, 'projects', 'proj', 'agent-transcripts', chatId);
      fs.mkdirSync(dir, { recursive: true });
      const barePrompt = 'Reply with OK only.';
      const session = { id: 'cur-dup-reply', title: 'Dup', engine: 'cursor', chatId };
      turns.appendTurn({
        sessionId: session.id,
        chatId,
        engine: 'cursor',
        source: 'headless-run',
        at: '2026-12-01T18:00:00.000Z',
        prompt: barePrompt,
        reply: 'OK — full stdout path',
        usage: usage.normalizeCursorUsage({
          inputTokens: 100,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        }),
      });
      const wrapped =
        '<timestamp>Tue</timestamp>\n<user_query>\n' + barePrompt + '\n</user_query>';
      fs.writeFileSync(
        path.join(dir, `${chatId}.jsonl`),
        [
          JSON.stringify({
            role: 'user',
            id: 'u1',
            timestamp: '2026-12-01T18:00:10.000Z',
            message: { content: [{ type: 'text', text: wrapped }] },
          }),
          JSON.stringify({
            role: 'assistant',
            id: 'a1',
            timestamp: '2026-12-01T18:00:10.000Z',
            message: {
              content: [{ type: 'text', text: 'OK [tool_use Read] truncated differently' }],
            },
          }),
        ].join('\n') + '\n'
      );
      const sync = turns.syncCursorSession(session, { apply: true, fullScan: true });
      assert.equal(sync.written, 0);
      assert.equal(turns.readTurns(session.id).length, 1);
      delete process.env.AGENTFLEET_CURSOR_HOME;
    });
  });

  it('multi-run planner session: drops transcript twin of the nearest headless run', () => {
    withHome((home) => {
      const turns = require('../lib/turns');
      const runHistory = require('../lib/run-history');
      const usage = require('../lib/usage');
      const id = 'hello-aflt-planner-75b76a';
      const chatId = 'dddddddd-eeee-ffff-0000-111111111111';
      const prefix =
        'You are the plan-next planner for an aflt loop. Propose the next phase(s) of work as JSON.';
      // Shared prefix (plan-next), but each headless round embeds different
      // status-note context — so normalized prompts are NOT equal. The
      // transcript for round 1 lands a few seconds after h1 and before h2.
      const prompt1 =
        prefix +
        '\n\nRecent:\n### 2026-12-01T230552709-loop-m0-passed.md\nphase m0 passed';
      const prompt1Transcript =
        prefix +
        '\n\nRecent:\n### 2026-12-01T230552709-loop-m0-passed.md\nphase m0 passed\n(transcript saw an extra footer line)';
      const prompt2 = prompt1 + '\n### m1-passed\nphase m1';
      const prompt3 = prompt2 + '\n### m2-passed\nphase m2';
      const prompt4 = prompt3 + '\n### m3-passed\nphase m3';
      const reported = (n) =>
        usage.normalizeCursorUsage({
          inputTokens: 1000 + n,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        });
      const estimated = usage.estimateUsageFromText({
        prompt: prompt1Transcript,
        reply: 'planned',
        cli: 'cursor',
      });
      const dir = path.join(home, 'runs', id);
      fs.mkdirSync(dir, { recursive: true });
      const rows = [
        {
          v: 1,
          turnId: 'tx',
          at: '2026-12-02T04:13:42.326Z',
          sessionId: id,
          chatId,
          engine: 'cursor',
          source: 'cursor-transcript',
          prompt:
            '<timestamp>Tuesday, Dec 1, 2026, 11:13 PM (UTC-5)</timestamp>\n<user_query>\n' +
            prompt1Transcript +
            '\n</user_query>',
          reply: 'planned with tool_use…',
          usage: estimated,
        },
        {
          v: 1,
          turnId: 'h1',
          at: '2026-12-02T04:13:34.795Z',
          sessionId: id,
          chatId,
          engine: 'cursor',
          source: 'headless-run',
          prompt: prompt1,
          reply: 'plan1',
          usage: reported(1),
        },
        {
          v: 1,
          turnId: 'h2',
          at: '2026-12-02T04:15:28.602Z',
          sessionId: id,
          chatId,
          engine: 'cursor',
          source: 'headless-run',
          prompt: prompt2,
          reply: 'plan2',
          usage: reported(2),
        },
        {
          v: 1,
          turnId: 'h3',
          at: '2026-12-02T04:17:23.177Z',
          sessionId: id,
          chatId,
          engine: 'cursor',
          source: 'headless-run',
          prompt: prompt3,
          reply: 'plan3',
          usage: reported(3),
        },
        {
          v: 1,
          turnId: 'h4',
          at: '2026-12-02T04:22:26.945Z',
          sessionId: id,
          chatId,
          engine: 'cursor',
          source: 'headless-run',
          prompt: prompt4,
          reply: 'plan4',
          usage: reported(4),
        },
      ];
      fs.writeFileSync(path.join(dir, 'turns.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

      // Content drift → not equal after normalize; run-window + prefix still matches h1.
      assert.notEqual(
        turns.normalizeCursorTranscriptPrompt(rows[0].prompt),
        turns.normalizeCursorTranscriptPrompt(rows[1].prompt)
      );
      const match = turns.findMatchingHeadlessRunTurn(rows, rows[0], {
        ignoreReply: true,
        windowMs: 6 * 60 * 60 * 1000,
      });
      assert.ok(match);
      assert.equal(match.turnId, 'h1');
      assert.equal(match.at, '2026-12-02T04:13:34.795Z');

      const events = runHistory.historyEventsFromTurns({ id, title: id, engine: 'cursor' });
      assert.equal(events.length, 4, 'four headless runs, no transcript twin');
      assert.ok(events.every((e) => e.source === 'headless-run'));
      assert.deepEqual(
        events.map((e) => e.at).sort(),
        [
          '2026-12-02T04:13:34.795Z',
          '2026-12-02T04:15:28.602Z',
          '2026-12-02T04:17:23.177Z',
          '2026-12-02T04:22:26.945Z',
        ].sort()
      );
    });
  });
});

describe('B3 status-note times', () => {
  it('resolveStatusNoteAt prefers filename ET wall time, then At: line, then mtime', () => {
    const memory = require('../lib/memory');
    // 2026-12-01T231133836 America/New_York = 2026-12-02T04:11:33.836Z
    const fromName = memory.resolveStatusNoteAt('2026-12-01T231133836-loop-m4-passed.md');
    assert.equal(fromName, '2026-12-02T04:11:33.836Z');

    const fromAt = memory.resolveStatusNoteAt('note.md', {
      content: '# Loop\n\nAt: 2026-12-02T04:11:33.836Z\n',
    });
    assert.equal(fromAt, '2026-12-02T04:11:33.836Z');

    const fromMtime = memory.resolveStatusNoteAt('note.md', {
      mtimeMs: Date.parse('2026-12-02T05:00:00.000Z'),
    });
    assert.equal(fromMtime, '2026-12-02T05:00:00.000Z');

    const dateOnly = memory.resolveStatusNoteAt('2026-12-01-legacy.md');
    assert.equal(dateOnly, '2026-12-01T12:00:00.000Z');
  });

  it('historyEventsFromStatusNotes uses doc.at when present', () => {
    const runHistory = require('../lib/run-history');
    const events = runHistory.historyEventsFromStatusNotes({
      project: 'hello-aflt',
      documents: [
        {
          kind: 'status',
          path: 'hello-aflt/status-notes/2026-12-01T231133836-loop-m4-passed.md',
          title: 'Loop hello-aflt: loop.phase.passed',
          date: '2026-12-01',
          at: '2026-12-02T04:11:33.836Z',
          content: '# Loop\n\nAt: 2026-12-02T04:11:33.836Z\n',
        },
      ],
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].at, '2026-12-02T04:11:33.836Z');
  });
});

describe('B4 /api/spaces live port', () => {
  it('listSpacesForApi reports served port + dashboardLive for live serve / alive pid', () => {
    withHome((userHome) => {
      const spacesRoot = path.join(userHome, '.agentfleet', 'spaces');
      const name = 'liveport';
      const home = path.join(spacesRoot, name);
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(
        path.join(home, 'config.json'),
        JSON.stringify({ dashboard: { port: 8793 }, space: { name } }, null, 2) + '\n'
      );
      // Fake a live serve on 8810 (inside loop-verify's 8800–8820 band).
      fs.writeFileSync(
        path.join(home, 'dashboard-serve.json'),
        JSON.stringify({ port: 8810, host: '127.0.0.1', pid: process.pid, startedAt: new Date().toISOString() }, null, 2) +
          '\n'
      );
      process.env.HOME = userHome;
      delete process.env.AGENTFLEET_HOME;
      clearMods();
      const viewSpace = require('../lib/dashboard-view-space');
      const serveCtx = viewSpace.serveSpaceContext({ name, home });
      const listed = viewSpace.listSpacesForApi(serveCtx, {
        host: '127.0.0.1',
        bindHost: '127.0.0.1',
        requestHost: '127.0.0.1',
        servePort: 8810,
        servePid: process.pid,
      });
      assert.equal(listed.spaces.length, 1);
      const row = listed.spaces[0];
      assert.equal(row.name, name);
      assert.equal(row.serve, true);
      assert.equal(row.port, 8810);
      assert.equal(row.configuredPort, 8793);
      assert.equal(row.pid, process.pid);
      assert.equal(row.dashboardLive, true);
      assert.match(row.dashboardUrl, /http:\/\/127\.0\.0\.1:8810\//);
      assert.match(row.dashboardUrl, /space=liveport/);

      // Without servePort, alive dashboard-serve.json still marks live.
      const fromFile = viewSpace.listSpacesForApi(serveCtx, {
        host: '127.0.0.1',
        bindHost: '127.0.0.1',
        requestHost: '127.0.0.1',
      });
      assert.equal(fromFile.spaces[0].dashboardLive, true);
      assert.equal(fromFile.spaces[0].port, 8810);
      assert.equal(fromFile.spaces[0].configuredPort, 8793);
    });
  });
});
