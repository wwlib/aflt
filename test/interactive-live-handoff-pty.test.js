'use strict';

/**
 * #74: after a start flow (`n`, or `--view wizard`) the live view came back
 * but read no keys. A clack spinner's readline `close()` pauses stdin, and on a
 * TTY that stops the handle; Ink mounting again does not restart it. Only a
 * real pty shows this, so a small Python driver (`pty.fork()`) runs the real
 * `live.run({ initialView: 'wizard' })` in one, sends keys after the handoff
 * and the child reports `process.stdin.bytesRead`.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const LIVE = path.join(ROOT, 'lib', 'interactive', 'live');

const CHILD = `
const path = require('path');
const live = require(${JSON.stringify(LIVE)});
const fixture = require(${JSON.stringify(path.join(LIVE, 'fixture'))});
const [mode, keys] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = (label) => process.stderr.write('BYTES ' + label + ' ' + process.stdin.bytesRead + '\\n');
const safety = setTimeout(() => process.exit(9), 10000);
async function runStartFlow() {
  if (mode === 'spinner') {
    const clack = await import(require.resolve('@clack/prompts', { paths: [${JSON.stringify(ROOT)}] }));
    const s = clack.spinner({});
    s.start('working');
    await sleep(1500);
    s.stop('done');
  } else {
    await sleep(1500);
  }
  return { ok: true, cancelled: true };
}
live.run({
  initialView: 'wizard',
  deps: {
    createCollector: (o) => {
      const timer = setInterval(() => o.onUpdate(fixture.fixtureSnapshot(), null), 200);
      return {
        requestCollect: () => o.onUpdate(fixture.fixtureSnapshot(), null),
        terminate: () => clearInterval(timer),
      };
    },
    services: fixture.fixtureServices(),
    loopActions: {},
    sessionActions: {},
    runStartFlow,
    exit: (code) => {
      report('end');
      process.exit(code);
    },
  },
}).then(() => {
  report('handoff');
  if (keys !== 'q') setTimeout(() => {
    report('end');
    clearTimeout(safety);
    process.exit(0);
  }, 2500);
});
`;

const DRIVER = `
import os, pty, sys, time, select
node, child, keys = sys.argv[1], sys.argv[2], sys.argv[3:]
pid, fd = pty.fork()
if pid == 0:
    os.execv(node, [node, child] + keys)
out = b''
start = time.time()
sent = False
while True:
    r, _, _ = select.select([fd], [], [], 0.1)
    if r:
        try:
            d = os.read(fd, 65536)
        except OSError:
            break
        if not d:
            break
        out += d
    t = time.time() - start
    if not sent and b'BYTES handoff' in out and t > 0.2:
        os.write(fd, b'q' if keys[1] == 'q' else b'abc')
        sent = True
    if not sent and t > 15.0:
        os.write(fd, b'q' if keys[1] == 'q' else b'abc')
        sent = True
    if t > 12:
        os.kill(pid, 9)
        break
code = -1
try:
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
except Exception:
    pass
sys.stdout.write(out.decode('utf8', 'replace'))
sys.stdout.write('\\nEXIT %d\\n' % code)
`;

function hasPty() {
  if (process.platform === 'win32') return false;
  const r = spawnSync('python3', ['-c', 'import pty, os; pid, fd = pty.fork()\nif pid == 0: os._exit(0)\nos.waitpid(pid, 0)'], { timeout: 5000 });
  return r.status === 0;
}

describe('keys reach the live view after a start flow (real pty, #74)', () => {
  let dir;
  let skip = null;
  before(() => {
    if (!hasPty()) {
      skip = 'needs python3 with a working pty';
      return;
    }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-pty-'));
    fs.writeFileSync(path.join(dir, 'child.js'), CHILD);
    fs.writeFileSync(path.join(dir, 'driver.py'), DRIVER);
  });
  after(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function drive(mode, keys) {
    return new Promise((resolve, reject) => {
      const home = path.join(dir, `home-${mode}-${keys}`);
      fs.mkdirSync(home, { recursive: true });
      const p = spawn('python3', [path.join(dir, 'driver.py'), process.execPath, path.join(dir, 'child.js'), mode, keys], {
        cwd: dir,
        env: { ...process.env, AGENTFLEET_HOME: home, AGENTFLEET_TEST_HERMETIC: '1', TERM: 'xterm-256color' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      const timer = setTimeout(() => p.kill('SIGKILL'), 20000);
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', reject);
      p.on('close', () => {
        clearTimeout(timer);
        const bytes = {};
        for (const m of out.matchAll(/BYTES (\w+) (\d+)/g)) bytes[m[1]] = Number(m[2]);
        const exit = out.match(/EXIT (-?\d+)/);
        resolve({ out, bytes, exit: exit ? Number(exit[1]) : null });
      });
    });
  }

  for (const mode of ['spinner', 'plain']) {
    it(`reads keys after a ${mode === 'spinner' ? 'clack spinner' : 'flow without a spinner'}`, async (t) => {
      if (skip) return t.skip(skip);
      const r = await drive(mode, 'abc');
      assert.equal(typeof r.bytes.handoff, 'number', `the live view came back\n${r.out}`);
      assert.equal(r.bytes.end - r.bytes.handoff, 3, `3 key bytes read after the handoff\n${r.out}`);
      assert.equal(r.exit, 0, r.out);
    });
  }

  it('q quits cleanly after a clack spinner', async (t) => {
    if (skip) return t.skip(skip);
    const r = await drive('spinner', 'q');
    assert.equal(r.exit, 0, r.out);
    assert.equal(r.bytes.end - r.bytes.handoff, 1, r.out);
  });
});
