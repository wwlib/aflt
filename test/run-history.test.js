'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

describe('run-history', () => {
  let home;
  let runHistory;
  let runlib;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-runhist-'));
    process.env.AGENTFLEET_HOME = home;
    process.env.HOME = home;
    delete require.cache[require.resolve('../lib/util')];
    delete require.cache[require.resolve('../lib/run')];
    delete require.cache[require.resolve('../lib/run-history')];
    delete require.cache[require.resolve('../lib/memory')];
    runlib = require('../lib/run');
    runHistory = require('../lib/run-history');
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('parses legacy headless logs and extracts Cursor trailing prompts', () => {
    const file = path.join(home, 'legacy.txt');
    runlib.writeRunLog(file, {
      argv: ['/bin/cursor-agent', '-p', '--output-format', 'text', '--resume', 'abc', '--trust', 'Reply with pong'],
      cwd: '/tmp/proj',
      stdout: 'pong\n',
      stderr: '',
      code: 0,
      signal: null,
      timedOut: false,
    });
    const parsed = runHistory.parseRunLog(fs.readFileSync(file, 'utf8'), { engine: 'cursor' });
    assert.equal(parsed.cwd, '/tmp/proj');
    assert.equal(parsed.prompt, 'Reply with pong');
    assert.equal(parsed.stdout, 'pong');
    assert.equal(parsed.exit, 0);
    assert.equal(parsed.kind, 'headless');
  });

  it('parses Copilot -p prompts and optional # prompt / # kind headers', () => {
    const file = path.join(home, 'copilot.txt');
    runlib.writeRunLogHeader(file, {
      argv: ['copilot', '-p', 'do the thing', '--output-format', 'text', '--session-id=uuid'],
      cwd: '/work',
      kind: 'headless',
      prompt: 'do the thing',
    });
    runlib.appendRunLog(file, 'done\n');
    runlib.writeRunLogFooter(file, { stderr: '', code: 0, signal: null, timedOut: false });
    const parsed = runHistory.parseRunLog(fs.readFileSync(file, 'utf8'), { engine: 'copilot' });
    assert.equal(parsed.kind, 'headless');
    assert.equal(parsed.prompt, 'do the thing');
    assert.equal(parsed.stdout, 'done');
  });

  it('records interactive launch receipts without breaking existing layout', () => {
    const out = runlib.recordInteractiveLaunch('sess-1', {
      engine: 'cursor',
      argv: ['cursor-agent', '--resume', 'chat', '--trust', 'hello there'],
      cwd: '/proj',
      prompt: 'hello there',
      kind: 'interactive',
    });
    assert.ok(out && fs.existsSync(out));
    const text = fs.readFileSync(out, 'utf8');
    assert.match(text, /# argv:/);
    assert.match(text, /# kind: interactive/);
    assert.match(text, /# prompt: hello there/);
    assert.match(text, /# --- stdout ---/);
    assert.match(text, /# exit: n\/a/);
    const parsed = runHistory.parseRunLog(text, { engine: 'cursor' });
    assert.equal(parsed.prompt, 'hello there');
    assert.equal(parsed.kind, 'interactive');
    assert.equal(parsed.stdout, '');
  });

  it('lists run logs newest-first and builds redacted history events', () => {
    const session = { id: 'sess-hist', title: 'Hist', engine: 'cursor' };
    const dir = runHistory.runLogDir(session.id);
    fs.mkdirSync(dir, { recursive: true });
    const older = path.join(dir, '2026-01-01T00-00-00-000Z.cursor.txt');
    const newer = path.join(dir, '2026-01-02T00-00-00-000Z.cursor.txt');
    runlib.writeRunLog(older, {
      argv: ['bin', '-p', `token=sk-secret1234567890abcdef`],
      cwd: home,
      stdout: 'ok',
      code: 0,
    });
    // Ensure newer mtime
    runlib.writeRunLog(newer, {
      argv: ['bin', '-p', 'second prompt'],
      cwd: home,
      stdout: 'second reply\nline2\nline3\nline4\nline5\nline6\nline7\n',
      code: 0,
    });
    const files = runHistory.listRunLogFiles(session.id);
    assert.equal(files[0].name.startsWith('2026-01-02'), true);
    const events = runHistory.historyEventsFromRunLogs(session, { project: 'demo', redact: true });
    assert.ok(events.length >= 2);
    assert.equal(events[0].type, 'prompt-reply');
    assert.equal(events[0].prompt, 'second prompt');
    assert.equal(events[0].replyTruncated, true);
    assert.match(events[1].prompt || '', /\[redacted\]/);
  });

  it('splitShellArgv round-trips escapeShellArg embedding', () => {
    const { escapeShellArg } = require('../lib/util');
    const prompt = "it's a test";
    const line = ['bin', '-p', prompt].map(escapeShellArg).join(' ');
    const tokens = runHistory.splitShellArgv('# argv: ' + line);
    assert.deepEqual(tokens, ['bin', '-p', prompt]);
  });

  it('sessionActivityMarkers emits completed/failed finished-turn points only', () => {
    const session = { id: 'marker-sess', title: 'Markers', engine: 'cursor' };
    const dir = runHistory.runLogDir(session.id);
    fs.mkdirSync(dir, { recursive: true });
    runlib.writeRunLog(path.join(dir, '2026-01-01T00-00-00-000Z.cursor.txt'), {
      argv: ['bin', '-p', 'ok prompt'],
      cwd: home,
      stdout: 'all good\n',
      code: 0,
      prompt: 'ok prompt',
    });
    runlib.writeRunLog(path.join(dir, '2026-01-02T00-00-00-000Z.cursor.txt'), {
      argv: ['bin', '-p', `secret=sk-abcdefghijklmnopqrstuvwxyz012345`],
      cwd: home,
      stdout: 'boom\n',
      code: 1,
      prompt: 'secret=sk-abcdefghijklmnopqrstuvwxyz012345',
    });
    // Interactive receipt without exit/reply must not become a marker.
    runlib.recordInteractiveLaunch(session.id, {
      engine: 'cursor',
      argv: ['cursor-agent', '--resume', 'chat', '--trust', 'pending'],
      cwd: home,
      prompt: 'pending',
      kind: 'interactive',
    });

    const markers = runHistory.sessionActivityMarkers(session, { redact: true });
    assert.equal(runHistory.sessionActivitySegments(session).length, 0);
    assert.ok(markers.length >= 2);
    assert.ok(markers.every((m) => m.state === 'completed' || m.state === 'failed'));
    const failed = markers.find((m) => m.state === 'failed');
    const ok = markers.find((m) => m.state === 'completed');
    assert.ok(failed);
    assert.ok(ok);
    assert.match(ok.prompt || '', /ok prompt/);
    assert.match(ok.reply || '', /all good/);
    assert.match(failed.prompt || '', /\[redacted\]/);
    assert.equal(failed.sessionId, session.id);
    assert.ok(String(ok.prompt || '').length <= runHistory.MARKER_TEXT_MAX + 1);
  });

  it('runLogDir and historyEventsFromTurns honor an explicit home != process home', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'af-runhist-other-'));
    try {
      const session = { id: 'foreign-home-sess', title: 'Foreign', engine: 'cursor' };
      const dir = runHistory.runLogDir(session.id, { home: other });
      assert.equal(dir, path.join(other, 'runs', session.id));
      assert.notEqual(dir, path.join(home, 'runs', session.id));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'turns.jsonl'),
        JSON.stringify({
          v: 1,
          sessionId: session.id,
          engine: 'cursor',
          at: '2026-12-01T16:00:00.000Z',
          prompt: 'from other home',
          reply: 'ok',
        }) + '\n'
      );
      const empty = runHistory.historyEventsFromTurns(session, { redact: false });
      assert.equal(empty.length, 0);
      const events = runHistory.historyEventsFromTurns(session, { home: other, redact: false });
      assert.equal(events.length, 1);
      assert.equal(events[0].prompt, 'from other home');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('buildLeftOff derives lastPrompt/lastResponse from history events', () => {
    const older = {
      type: 'prompt-reply',
      at: '2026-12-01T10:00:00.000Z',
      sessionId: 's-old',
      sessionTitle: 'Old run',
      source: 'run-log',
      prompt: 'first prompt',
      reply: 'first reply',
      replyPreview: 'first reply',
    };
    const newer = {
      type: 'prompt-reply',
      at: '2026-12-01T12:00:00.000Z',
      sessionId: 's-new',
      sessionTitle: 'New run',
      source: 'run-log',
      prompt: 'Do not switch to plan mode. real work please',
      reply: 'all done with the real work',
      replyPreview: 'all done with the real work',
    };
    const left = runHistory.buildLeftOff({ history: [older, newer] });
    assert.equal(left.completion, null);
    assert.equal(left.statusNote, null);
    assert.equal(left.checkpoint, null);
    assert.ok(left.lastPrompt);
    assert.equal(left.lastPrompt.sessionId, 's-new');
    assert.equal(left.lastPrompt.sessionTitle, 'New run');
    assert.equal(left.lastPrompt.at, newer.at);
    assert.match(left.lastPrompt.text, /real work please/);
    assert.doesNotMatch(left.lastPrompt.text, /plan mode/i);
    assert.ok(left.lastResponse);
    assert.equal(left.lastResponse.pending, false);
    assert.match(left.lastResponse.text, /all done/);
    assert.equal(left.lastResponse.sessionTitle, 'New run');

    const pending = runHistory.buildLeftOff({
      history: [
        older,
        {
          type: 'turn',
          at: '2026-12-01T13:00:00.000Z',
          sessionId: 's-run',
          sessionTitle: 'Running',
          source: 'turn',
          prompt: 'still working',
          reply: '',
          replyPreview: '',
        },
      ],
    });
    assert.equal(pending.lastPrompt.text, 'still working');
    assert.equal(pending.lastPrompt.sessionTitle, 'Running');
    assert.equal(pending.lastResponse.pending, true);
    assert.equal(pending.lastResponse.text, null);

    const none = runHistory.buildLeftOff({});
    assert.equal(none.lastPrompt, null);
    assert.equal(none.lastResponse, null);

    const withCompletion = runHistory.buildLeftOff({
      sessions: [{ id: 's1', title: 'S1' }],
      completionsById: {
        s1: {
          at: '2026-12-01T09:00:00.000Z',
          sessionTitle: 'S1',
          summary: 'Task done',
        },
      },
      projectMemory: {
        project: 'p',
        documents: [
          {
            kind: 'status',
            path: 'status-notes/2026-12-01.md',
            title: 'Note',
            date: '2026-12-01',
            content: 'Left off here.\n',
          },
        ],
      },
      checkpoint: { state: 'requested', requestedAt: '2026-12-01T08:00:00.000Z' },
      history: [newer],
    });
    assert.ok(withCompletion.completion);
    assert.equal(withCompletion.completion.summary, 'Task done');
    assert.ok(withCompletion.statusNote);
    assert.match(withCompletion.statusNote.preview, /Left off here/);
    assert.ok(withCompletion.checkpoint);
    assert.equal(withCompletion.checkpoint.state, 'requested');
    assert.ok(withCompletion.lastPrompt);
    assert.ok(withCompletion.lastResponse);

    const longPrompt = 'x'.repeat(2000);
    const longReply = 'y'.repeat(5000);
    const capped = runHistory.buildLeftOff({
      history: [
        {
          type: 'prompt-reply',
          at: '2026-12-01T14:00:00.000Z',
          sessionId: 's-long',
          sessionTitle: 'Long',
          source: 'run-log',
          prompt: longPrompt,
          reply: longReply,
          replyPreview: longReply,
        },
      ],
    });
    assert.ok(capped.lastPrompt.text.length <= runHistory.LEFT_OFF_PROMPT_MAX + 1);
    assert.ok(capped.lastResponse.text.length <= runHistory.LEFT_OFF_REPLY_MAX + 1);

    const multi = runHistory.buildLeftOff({
      history: [
        {
          type: 'turn',
          at: '2026-12-01T15:00:00.000Z',
          sessionId: 's-ml',
          sessionTitle: 'Multi',
          source: 'headless-run',
          prompt:
            'Write a file NOTES.md with three bullet lines:\n- alpha\n- beta\n- gamma\nThen reply with one short sentence.',
          reply: 'done',
          replyPreview: 'done',
        },
      ],
    });
    assert.match(multi.lastPrompt.text, /- alpha\n- beta\n- gamma/);
    assert.doesNotMatch(multi.lastPrompt.text, /- alpha - beta - gamma/);
    // Marker excerpts still collapse whitespace.
    assert.equal(
      runHistory.promptExcerpt('a\nb\nc', 80),
      'a b c'
    );
  });

  it('dedupeExchangeTwins drops same-session turn/prompt-reply twins (prefer turn)', () => {
    const sid = 'loop-write-greeting-bf5447';
    // Real-shaped pair: run-log prompt-reply + headless-run turn within ~2s.
    const twins = [
      {
        type: 'prompt-reply',
        at: '2026-12-01T21:19:07.000Z',
        sessionId: sid,
        sessionTitle: 'loop-write-greeting',
        source: 'run-log',
        prompt:
          'The previous evaluation for this loop phase failed. Fix the issues so the eval passes.',
        reply: 'Created HELLO.txt',
        replyPreview: 'Created HELLO.txt',
      },
      {
        type: 'turn',
        at: '2026-12-01T21:19:07.631Z',
        sessionId: sid,
        sessionTitle: 'loop-write-greeting',
        source: 'headless-run',
        prompt:
          'The previous evaluation for this loop phase failed. Fix the issues so the eval passes.',
        reply: 'Created HELLO.txt',
        replyPreview: 'Created HELLO.txt',
      },
      {
        type: 'prompt-reply',
        at: '2026-12-01T21:17:07.000Z',
        sessionId: sid,
        source: 'run-log',
        prompt: 'Create a file named HELLO.txt in the working directory…',
        reply: 'ok',
        replyPreview: 'ok',
      },
      {
        type: 'turn',
        at: '2026-12-01T21:17:07.200Z',
        sessionId: sid,
        source: 'headless-run',
        prompt: 'Create a file named HELLO.txt in the working directory…',
        reply: 'ok',
        replyPreview: 'ok',
      },
      {
        type: 'prompt-reply',
        at: '2026-12-01T21:19:50.000Z',
        sessionId: 'regular-session-with-a-long-descriptive-title-bdd2b4',
        source: 'run-log',
        prompt: 'Write a file NOTES.md…',
        reply: 'done',
        replyPreview: 'done',
      },
    ];
    assert.equal(twins.length, 5);
    assert.ok(runHistory.areExchangeTwins(twins[0], twins[1]));
    const deduped = runHistory.dedupeExchangeTwins(twins);
    assert.equal(deduped.length, 3);
    assert.equal(deduped.filter((e) => e.type === 'turn').length, 2);
    assert.equal(deduped.filter((e) => e.type === 'prompt-reply').length, 1);
    assert.equal(deduped.filter((e) => e.sessionId === sid).length, 2);

    const merged = runHistory.mergeHistoryEvents([twins.slice(0, 2), twins.slice(2)]);
    assert.equal(merged.length, 3, 'naive join keeps 5; dedupe must drop twin prompt-replies');
    assert.ok(
      merged.filter((e) => e.sessionId === sid).every((e) => e.type === 'turn'),
      'same-session twins must prefer turn'
    );
    assert.equal(
      merged.filter((e) => e.sessionId !== sid).length,
      1,
      'unrelated session exchange kept'
    );
  });

  it('parseRunLog recovers a multi-line argv prompt and keeps stdout after the separator', () => {
    // Shape copied from a real headless run log (multi-line shell-quoted argv + # prompt:).
    const prompt =
      'Create a file named HELLO.txt in the working directory containing exactly the line: hello from aflt loop\n' +
      'Do not switch to plan mode. Do not commit.\n' +
      'Hard rules: Never pkill, killall, or any pattern-matched kill. Only kill PIDs this session itself started, by exact PID. If you run tests, set AGENTFLEET_HOME to a temp directory. Do not touch /home/box/.agentfleet.';
    const reply =
      'Creating `HELLO.txt` with the exact line you specified.Created `HELLO.txt` with exactly:\n\n`hello from aflt loop`';
    const { escapeShellArg } = require('../lib/util');
    const argv = [
      '/home/box/.local/bin/cursor-agent',
      '-p',
      '--output-format',
      'stream-json',
      '--resume',
      '35646490-6faa-4b64-a2e7-e3a85b554b49',
      '--workspace',
      '/tmp/proj',
      '--force',
      '--trust',
      prompt,
    ];
    const text = [
      '# cwd: /tmp/proj',
      `# argv: ${argv.map(escapeShellArg).join(' ')}`,
      '# kind: headless',
      `# prompt: ${runHistory.encodePromptHeader(prompt)}`,
      '# --- stdout ---',
      reply,
      '# exit: 0',
      '# signal: ',
      '# timedOut: no',
      '',
    ].join('\n');
    assert.match(text, /\nDo not switch to plan mode/);
    assert.doesNotMatch(text.split('\n')[1], /Hard rules/); // argv spans lines

    const parsed = runHistory.parseRunLog(text, { engine: 'cursor' });
    assert.equal(parsed.prompt, prompt);
    assert.equal(parsed.stdout, reply);
    assert.equal(parsed.kind, 'headless');
    assert.equal(parsed.exit, 0);
    assert.doesNotMatch(parsed.stdout, /Do not switch to plan mode/);
    assert.doesNotMatch(parsed.stdout, /# kind:/);
    assert.doesNotMatch(parsed.stdout, /# prompt:/);

    // Single-line prompts still parse as before.
    const single = runHistory.parseRunLog(
      [
        '# cwd: /tmp/p',
        `# argv: ${escapeShellArg('bin')} '-p' ${escapeShellArg('one line only')}`,
        '# kind: headless',
        `# prompt: ${runHistory.encodePromptHeader('one line only')}`,
        '# --- stdout ---',
        'pong',
        '# exit: 0',
        '',
      ].join('\n'),
      { engine: 'cursor' }
    );
    assert.equal(single.prompt, 'one line only');
    assert.equal(single.stdout, 'pong');
  });

  it('buildLeftOff prefers turn over same-time run-log prompt-reply', () => {
    const at = '2026-12-01T20:52:11.354Z';
    const sessionId = 'loop-leftoff-verify-91013f';
    const runLogEvent = {
      type: 'prompt-reply',
      at,
      sessionId,
      sessionTitle: 'leftoff-verify',
      source: 'run-log',
      prompt: 'Create a file named HELLO.txt…',
      reply:
        "Do not switch to plan mode. Do not commit.\nHard rules: …'\n# kind: headless\n# prompt: …",
      replyPreview:
        "Do not switch to plan mode. Do not commit.\nHard rules: …'\n# kind: headless\n# prompt: …",
    };
    const turnEvent = {
      type: 'turn',
      at,
      sessionId,
      sessionTitle: 'leftoff-verify',
      source: 'headless-run',
      prompt:
        'Create a file named HELLO.txt in the working directory containing exactly the line: hello from aflt loop\nDo not switch to plan mode. Do not commit.',
      reply: 'Created `HELLO.txt` with exactly:\n\n`hello from aflt loop`',
      replyPreview: 'Created `HELLO.txt` with exactly:\n\n`hello from aflt loop`',
    };

    // Run-log listed first (merge order); same `at` — turn must win.
    const sameAt = runHistory.buildLeftOff({ history: [runLogEvent, turnEvent] });
    assert.match(sameAt.lastResponse.text, /Created `HELLO\.txt`/);
    assert.doesNotMatch(sameAt.lastResponse.text, /Do not switch to plan mode/);
    assert.equal(sameAt.lastResponse.source, 'headless-run');
    assert.match(sameAt.lastPrompt.text, /HELLO\.txt/);

    // Within a couple of seconds, still prefer the turn for the same session.
    const near = runHistory.buildLeftOff({
      history: [
        { ...runLogEvent, at: '2026-12-01T20:52:12.000Z' },
        { ...turnEvent, at: '2026-12-01T20:52:11.000Z' },
      ],
    });
    assert.match(near.lastResponse.text, /Created `HELLO\.txt`/);
    assert.equal(near.lastResponse.source, 'headless-run');

    // Farther apart: newest still wins.
    const far = runHistory.buildLeftOff({
      history: [
        {
          ...runLogEvent,
          at: '2026-12-01T20:53:00.000Z',
          reply: 'later run-log reply',
          replyPreview: 'later run-log reply',
        },
        turnEvent,
      ],
    });
    assert.match(far.lastResponse.text, /later run-log reply/);
    assert.equal(far.lastResponse.source, 'run-log');
  });
});
