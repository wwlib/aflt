'use strict';

// #117: the restore preview and result count chats per engine (a Cursor chat
// and its transcript are one chat) and name only the engines that are present.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const restoreLib = require('../lib/space-restore');
const { restoreLines } = require('../lib/interactive/live/space-admin');

const HASH = 'a'.repeat(32);
function cursorItems(n, action, reason) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const id = 's' + i;
    const chat = '00000000-0000-4000-8000-00000000000' + i;
    const base = { sessionId: id, action, ...(reason ? { reason } : {}) };
    out.push({ ...base, kind: 'chat', dest: 'engine/cursor/chats/' + HASH + '/' + chat });
    out.push({ ...base, kind: 'transcript', dest: 'engine/cursor/agent-transcripts/' + chat });
  }
  return out;
}

function dryRunResult(plan) {
  return {
    ok: true,
    dryRun: true,
    space: 'demo',
    zip: '/tmp/demo.zip',
    spacePath: '/tmp/spaces/demo',
    bytes: 1000,
    files: 12,
    manifest: { version: '1.15.14', createdAt: '2026-12-13T22:58:00.000Z', sessions: 6, loops: 1 },
    engine: { plan, restored: [], skipped: plan.filter((p) => p.action === 'skip') },
    rewritten: [],
    warnings: [],
  };
}

describe('restore chat counts (#117)', () => {
  it('five Cursor chats with transcripts are five chats, and Copilot is not named', () => {
    const r = dryRunResult(cursorItems(5, 'restore'));
    const counts = restoreLib.engineChatsOf(r);
    assert.deepEqual(counts.map((c) => [c.label, c.put, c.left, c.transcripts]), [['Cursor', 5, 0, 5]]);
    const text = restoreLines(r).join('\n');
    assert.match(text, /Cursor chats: 5 will be put back \(with their transcripts\), 0 left alone\./);
    assert.doesNotMatch(text, /Copilot/);
    assert.doesNotMatch(text, /chats: 10/);
  });

  it('each engine present gets its own line; lock files are not chats; left-alone chats say why', () => {
    const plan = [
      ...cursorItems(2, 'restore'),
      ...cursorItems(1, 'skip', 'already exists on this machine').map((p) => ({ ...p, sessionId: 'old' })),
      { sessionId: 'cp', kind: 'chat', action: 'restore', dest: 'engine/copilot/session-state/11111111-1111-4111-8111-111111111111' },
      { sessionId: 's0', kind: 'lock', action: 'skip', reason: 'lock files are not restored', dest: 'engine/cursor/locks/x' },
    ];
    const r = dryRunResult(plan);
    const counts = restoreLib.engineChatsOf(r);
    assert.deepEqual(counts.map((c) => [c.engine, c.put, c.left]), [['cursor', 2, 1], ['copilot', 1, 0]]);
    const lines = restoreLines(r);
    assert.ok(lines.includes('Cursor chats: 2 will be put back (with their transcripts), 1 left alone (1 already on this computer).'), lines.join('\n'));
    assert.ok(lines.includes('Copilot chats: 1 will be put back, 0 left alone.'), lines.join('\n'));
    assert.equal(lines.filter((l) => /never replaced/.test(l)).length, 1);
  });

  it('after a real restore the result line counts what was put back', () => {
    const restored = cursorItems(5, 'restore');
    const r = { ...dryRunResult([]), dryRun: false, engine: { plan: restored, restored, skipped: [] } };
    assert.match(restoreLines(r).join('\n'), /Cursor chats: 5 put back \(with their transcripts\), 0 left alone\./);
  });

  it('no engine items: no chats line at all', () => {
    const lines = restoreLines(dryRunResult([]));
    assert.ok(!lines.some((l) => /chats:/.test(l)));
  });

  it('the CLI summary keeps the item count and adds a chats line per engine', () => {
    const plan = cursorItems(5, 'restore');
    const r = { ...dryRunResult(plan), sha256: null };
    const text = restoreLib.formatRestoreSummary(r);
    assert.match(text, /engine: {3}10 item\(s\) would be restored, 0 skipped/);
    assert.match(text, /chats: {4}Cursor: 5 chats would be restored \(with 5 transcripts\), 0 left alone/);
    assert.doesNotMatch(text, /Copilot/);
  });
});
