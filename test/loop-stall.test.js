'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function clearMods() {
  for (const m of [
    '../lib/loop',
    '../lib/usage',
    '../lib/turns',
    '../lib/registry',
    '../lib/config',
    '../lib/memory',
    '../lib/notify',
  ]) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

function startCapture() {
  const hits = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        hits.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_) {
        /* ignore */
      }
      res.writeHead(204);
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        hits,
        url: `http://127.0.0.1:${server.address().port}/hook`,
        close: () => new Promise((r) => server.close(() => r())),
      })
    );
  });
}

describe('loop phase stall (idle timeout)', () => {
  let home;
  let cwd;
  let prev;
  let hook;

  beforeEach(async () => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-stall-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-stall-cwd-'));
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AGENTFLEET_CURSOR_BIN: process.env.AGENTFLEET_CURSOR_BIN,
    };
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = path.join(home, '.agentfleet');
    const stubCursor = path.join(home, 'cursor-agent');
    fs.writeFileSync(
      stubCursor,
      `#!/usr/bin/env bash
if [[ "\${1:-}" == "create-chat" ]]; then
  node -e 'process.stdout.write(require("crypto").randomUUID()+"\\n");'
  exit 0
fi
echo stub-ok
`,
      { mode: 0o755 }
    );
    process.env.AGENTFLEET_CURSOR_BIN = stubCursor;
    fs.mkdirSync(process.env.AGENTFLEET_HOME, { recursive: true });
    spawnSync('git', ['init'], { cwd, encoding: 'utf8' });
    fs.writeFileSync(path.join(cwd, 'ok.js'), 'module.exports = 1;\n');
    hook = await startCapture();
    fs.writeFileSync(
      path.join(process.env.AGENTFLEET_HOME, 'config.json'),
      JSON.stringify({ notify: { url: hook.url } }, null, 2)
    );
  });

  afterEach(async () => {
    if (hook) await hook.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('records loop.phase.stalled, notifies, and retries the attempt', async () => {
    const loop = require('../lib/loop');
    const def = {
      name: 'stall-demo',
      cwd,
      project: 'stall',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 10, maxHours: 1 },
      idleTimeoutSec: 1,
      phases: [
        {
          id: 'p1',
          session: 'stall-p1',
          prompt: 'do work',
          force: true,
          maxFixAttempts: 1,
          idleTimeoutSec: 1,
          eval: { command: ['node', '-e', 'process.exit(0)'] },
        },
      ],
    };
    const v = loop.validateDefinition(def);
    assert.equal(v.ok, true, (v.errors || []).join('; '));

    let calls = 0;
    const result = await loop.runLoop(v.definition, {
      force: true,
      allowExisting: true,
      runPrompt: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            code: 124,
            timedOut: true,
            idleTimedOut: true,
            idleTimeoutSec: 1,
            stdout: '',
            stderr: 'silent',
            outPath: null,
            runId: 'run-stall-1',
          };
        }
        return {
          code: 0,
          timedOut: false,
          idleTimedOut: false,
          stdout: 'ok',
          stderr: '',
          outPath: null,
          runId: 'run-ok',
        };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '', cwd }),
    });

    assert.equal(result.ok, true, result.error || result.status);
    assert.equal(calls, 2);
    const state = loop.loadState('stall-demo');
    assert.ok(state);
    const stalled = (state.history || []).filter((h) => h.event === 'loop.phase.stalled');
    assert.equal(stalled.length, 1);
    assert.match(stalled[0].summary, /stalled/i);
    assert.ok(state.phases.p1.lastStall);
    assert.equal(state.phases.p1.lastStall.idleTimeoutSec, 1);
    assert.equal(state.phases.p1.attempts, 2);

    await require('../lib/notify').flushPendingNotifies();
    const stallHit = hook.hits.find((h) => h.event === 'loop.phase.stalled');
    assert.ok(stallHit, `events: ${hook.hits.map((h) => h.event).join(',')}`);
    assert.match(String(stallHit.summary || ''), /stalled/i);
  });
});
