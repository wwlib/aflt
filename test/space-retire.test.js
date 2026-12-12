'use strict';

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const cursor = require('../lib/cursor');
const service = require('../lib/service');

function findBinOnPath(name) {
  // Prefer PATH lookup without a login shell (hermetic PATH already applied).
  const viaPath = spawnSync('sh', ['-c', `command -v ${name}`], {
    encoding: 'utf8',
    env: process.env,
  });
  if (viaPath.status === 0) {
    const p = String(viaPath.stdout || '').trim().split(/\n/)[0];
    if (p) return p;
  }
  for (const c of [`/usr/bin/${name}`, `/bin/${name}`]) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch (_) {
      /* ignore */
    }
  }
  return null;
}

const ZIP_BIN = findBinOnPath('zip');
const UNZIP_BIN = findBinOnPath('unzip');
const HAS_ZIP_TOOLS = Boolean(ZIP_BIN && UNZIP_BIN);
const ZIP_SKIP = HAS_ZIP_TOOLS ? false : 'zip/unzip not on PATH';

function treeFingerprint(root) {
  const rows = [];
  function walk(dir, rel) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      let st;
      try {
        st = fs.lstatSync(full);
      } catch (_) {
        continue;
      }
      if (st.isSymbolicLink()) {
        rows.push(`L:${r}->${fs.readlinkSync(full)}`);
      } else if (st.isDirectory()) {
        rows.push(`D:${r}`);
        walk(full, r);
      } else if (st.isFile()) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        rows.push(`F:${r}:${st.size}:${hash}`);
      }
    }
  }
  walk(root, '');
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex');
}

describe('aflt space archive + retire', () => {
  let home;
  let stubDir;
  let stubHc;
  let prevHome;
  let startedPids;

  before(() => {
    stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-space-retire-stub-'));
    stubHc = path.join(stubDir, 'hc');
    fs.writeFileSync(
      stubHc,
      `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  ls) echo '{"terminals":[],"hidden_finished":0,"machines":[]}'; exit 0 ;;
  *) exit 0 ;;
esac
`,
      { mode: 0o755 }
    );
    // Prefer a stubDir-local zip so child PATH (stubDir first) stays hermetic when tools exist.
    // Symlink, never copy: macOS kills a copied signed system binary (/usr/bin/zip) on launch
    // (SIGKILL, spawnSync status null), which made archive/retire tests fail on real Macs.
    if (ZIP_BIN) {
      fs.symlinkSync(ZIP_BIN, path.join(stubDir, 'zip'));
    }
  });

  after(() => {
    fs.rmSync(stubDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    startedPids = [];
    prevHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-space-retire-home-'));
    process.env.HOME = home;
    process.env.AFLT_NO_PORT_PROBE = '1';
  });

  afterEach(() => {
    for (const pid of startedPids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch (_) {
        /* already gone */
      }
    }
    startedPids = [];
    fs.rmSync(home, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  });

  function cleanEnv(extra = {}) {
    const env = {
      ...process.env,
      HOME: home,
      PATH: `${stubDir}${path.delimiter}${process.env.PATH || ''}`,
      AGENTFLEET_HC_BIN: stubHc,
      AGENTFLEET_TEST_HERMETIC: '1',
      AFLT_NO_PORT_PROBE: '1',
      AFLT_NOTIFY_URL: '',
      AGENTFLEET_SESSION: '',
      AGENTFLEET_ID: '',
      ...extra,
    };
    // Retire treats these as blockers — keep them unset unless a test sets them.
    for (const key of [
      'AGENTFLEET_HOME',
      'AGENTFLEET_REGISTRY',
      'COPILOT_HOME',
      'AGENTFLEET_COPILOT_HOME',
      'AGENTFLEET_CURSOR_HOME',
      'AFLT_MEMORY_REPO',
    ]) {
      if (!Object.prototype.hasOwnProperty.call(extra, key)) delete env[key];
      else if (extra[key] == null) delete env[key];
    }
    return env;
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      cwd: home,
      env: cleanEnv(extraEnv),
      timeout: 60000,
    });
  }

  function spacePath(name) {
    return path.join(home, '.agentfleet', 'spaces', name);
  }

  function seedCopilot(chatId) {
    const dir = path.join(home, '.copilot', 'session-state', chatId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'workspace.yaml'), 'cwd: /tmp\n');
    const lockDir = path.join(home, '.copilot', 'session-state', '.session-operation-locks');
    fs.mkdirSync(lockDir, { recursive: true });
    const lock = path.join(lockDir, `${chatId}.lock`);
    fs.writeFileSync(lock, 'lock\n');
    return { dir, lock };
  }

  function seedCursor(cwd, chatId) {
    const hash = cursor.workspaceHash(cwd);
    const dir = path.join(home, '.cursor', 'chats', hash, chatId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'store.db'), 'fake\n');
    return dir;
  }

  function seedTokenKeys(chatId) {
    const dir = path.join(
      home,
      '.copilot',
      'mcp-oauth-config',
      'session-token-keys',
      chatId
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'key'), 'SECRET\n');
    return dir;
  }

  function writeSessions(spaceName, sessions) {
    const sp = spacePath(spaceName);
    fs.mkdirSync(sp, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(sp, 'sessions.json'),
      JSON.stringify({ version: 1, sessions }, null, 2) + '\n',
      { mode: 0o600 }
    );
  }

  function createLabSpace() {
    const r = af(['space', 'create', 'lab', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.name, 'lab');
    // Put a notify.key so archive can redact it.
    const cfgPath = path.join(spacePath('lab'), 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.notify = { ...(cfg.notify || {}), enabled: false, key: 'super-secret-key' };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
    // Forbidden segment inside the space must be skipped.
    const bad = path.join(spacePath('lab'), 'session-token-keys', 'x');
    fs.mkdirSync(bad, { recursive: true });
    fs.writeFileSync(path.join(bad, 'secret'), 'nope\n');
    return payload;
  }

  it('archive fails with SPACE_ARCHIVE_BIN_MISSING when zip not on PATH', () => {
    createLabSpace();
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'af-no-zip-path-'));
    try {
      // hc stub only — no zip/unzip on PATH
      fs.copyFileSync(stubHc, path.join(bare, 'hc'));
      fs.chmodSync(path.join(bare, 'hc'), 0o755);
      const r = af(['space', 'archive', 'lab', '--out', path.join(home, 'no-zip-out'), '--json'], {
        PATH: bare,
        AGENTFLEET_HC_BIN: path.join(bare, 'hc'),
      });
      assert.notEqual(r.status, 0, r.stderr + r.stdout);
      const payload = JSON.parse(r.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, 'SPACE_ARCHIVE_BIN_MISSING');
      assert.match(String(payload.error || ''), /zip/i);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });

  it(
    'archive excludes session-token-keys, redacts notify.key, mode 0600, prints sha256',
    { skip: ZIP_SKIP },
    () => {
    createLabSpace();
    const chatId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee01';
    const cwd = path.join(home, 'proj');
    fs.mkdirSync(cwd, { recursive: true });
    seedCopilot(chatId);
    seedTokenKeys(chatId);
    writeSessions('lab', [
      {
        id: 'sess-copilot-1',
        title: 'CopilotOne',
        chatId,
        cwd,
        engine: 'copilot',
        status: 'done',
        archived: false,
      },
    ]);

    const outDir = path.join(home, 'archives-out');
    const r = af(['space', 'archive', 'lab', '--out', outDir, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.engineIncluded, true);
    assert.ok(payload.zip);
    assert.ok(payload.sha256);
    assert.match(payload.sha256, /^[a-f0-9]{64}$/);
    assert.ok(fs.existsSync(payload.zip));
    const mode = fs.statSync(payload.zip).mode & 0o777;
    assert.equal(mode, 0o600);

    const list = spawnSync('unzip', ['-Z1', payload.zip], { encoding: 'utf8' });
    assert.equal(list.status, 0, list.stderr);
    const entries = String(list.stdout || '')
      .split(/\n/)
      .filter(Boolean);
    assert.ok(entries.some((e) => e === 'MANIFEST.json' || e.endsWith('/MANIFEST.json') || e === './MANIFEST.json' || e.includes('MANIFEST.json')));
    for (const e of entries) {
      assert.equal(e.includes('session-token-keys'), false, e);
      assert.equal(e.includes('mcp-oauth-config'), false, e);
    }

    const man = spawnSync('unzip', ['-p', payload.zip, 'MANIFEST.json'], { encoding: 'utf8' });
    assert.equal(man.status, 0, man.stderr);
    const manifest = JSON.parse(man.stdout);
    assert.equal(manifest.space, 'lab');
    assert.ok(Array.isArray(manifest.redacted));
    assert.ok(manifest.redacted.some((x) => x.field === 'notify.key'));

    const cfgOut = spawnSync('unzip', ['-p', payload.zip, 'space/config.json'], {
      encoding: 'utf8',
    });
    assert.equal(cfgOut.status, 0, cfgOut.stderr);
    const cfg = JSON.parse(cfgOut.stdout);
    assert.equal(cfg.notify.key, '[REDACTED]');

    // Token keys on disk untouched.
    assert.ok(fs.existsSync(path.join(home, '.copilot', 'mcp-oauth-config', 'session-token-keys', chatId, 'key')));
  }
  );

  it('archive does not mutate the space or engine dirs', { skip: ZIP_SKIP }, () => {
    createLabSpace();
    const chatId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee02';
    const cwd = path.join(home, 'proj2');
    fs.mkdirSync(cwd, { recursive: true });
    const { dir: copilotDir } = seedCopilot(chatId);
    const cursorDir = seedCursor(cwd, chatId);
    writeSessions('lab', [
      {
        id: 'sess-c1',
        title: 'C1',
        chatId,
        cwd,
        engine: 'copilot',
        status: 'done',
      },
      {
        id: 'sess-u1',
        title: 'U1',
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee03',
        cwd,
        engine: 'cursor',
        status: 'done',
      },
    ]);
    seedCursor(cwd, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee03');

    const beforeSpace = treeFingerprint(spacePath('lab'));
    const beforeCopilot = treeFingerprint(path.join(home, '.copilot'));
    const beforeCursor = treeFingerprint(path.join(home, '.cursor'));

    const r = af(['space', 'archive', 'lab', '--out', path.join(home, 'arch2'), '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(JSON.parse(r.stdout).ok, true);

    assert.equal(treeFingerprint(spacePath('lab')), beforeSpace);
    assert.equal(treeFingerprint(path.join(home, '.copilot')), beforeCopilot);
    assert.equal(treeFingerprint(path.join(home, '.cursor')), beforeCursor);
    assert.ok(fs.existsSync(copilotDir));
    assert.ok(fs.existsSync(cursorDir));
  });

  it('retire dry-run refuses env override', () => {
    createLabSpace();
    const r = af(['space', 'retire', 'lab', '--no-archive', '--json'], {
      AGENTFLEET_REGISTRY: path.join(home, 'other-sessions.json'),
    });
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.equal(payload.ok, false);
    assert.ok(payload.blockers.some((b) => b.code === 'env_override'));
    assert.ok(fs.existsSync(spacePath('lab')));
  });

  it('retire dry-run refuses a user-set AGENTFLEET_HOME, pointing at the space or away', () => {
    createLabSpace();
    const sp = spacePath('lab');
    const at = af(['space', 'retire', 'lab', '--no-archive', '--json'], { AGENTFLEET_HOME: sp });
    assert.notEqual(at.status, 0);
    const atBlock = JSON.parse(at.stdout).blockers.find((b) => b.key === 'AGENTFLEET_HOME');
    assert.ok(atBlock, at.stdout);
    assert.equal(atBlock.variant, 'points_at_space');
    assert.match(atBlock.hint, /unset AGENTFLEET_HOME/);

    const away = af(['space', 'retire', 'lab', '--no-archive', '--json'], {
      AGENTFLEET_HOME: path.join(home, 'elsewhere'),
    });
    const awayBlock = JSON.parse(away.stdout).blockers.find((b) => b.key === 'AGENTFLEET_HOME');
    assert.ok(awayBlock, away.stdout);
    assert.equal(awayBlock.variant, 'points_away');
    assert.ok(fs.existsSync(sp));
  });

  it('retire dry-run ignores an AGENTFLEET_HOME that aflt set itself (marker)', () => {
    createLabSpace();
    const r = af(['space', 'retire', 'lab', '--no-archive', '--json'], {
      AGENTFLEET_HOME: spacePath('lab'),
      AFLT_HOME_INTERNAL: '1',
    });
    const payload = JSON.parse(r.stdout);
    assert.ok(!payload.blockers.some((b) => b.key === 'AGENTFLEET_HOME'), JSON.stringify(payload.blockers));
  });

  it('retire dry-run refuses launchagent plist', () => {
    createLabSpace();
    const plist = service.plistPath({ HOME: home }, { space: 'lab' });
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, '<?xml version="1.0"?><plist></plist>\n');
    const r = af(['space', 'retire', 'lab', '--no-archive', '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'launchagent'));
  });

  function writeDashboardServerScript() {
    const script = path.join(home, 'fake-dashboard-server.js');
    fs.writeFileSync(
      script,
      `
const http = require('http');
const args = process.argv.slice(2);
const port = Number(args[args.length - 1]);
const srv = http.createServer((req, res) => { res.end('ok'); });
srv.listen(port, '127.0.0.1', () => {
  process.stdout.write('ready\\n');
});
`
    );
    return script;
  }

  async function startServer(argv, envExtra = {}) {
    const child = spawn(process.execPath, argv, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...envExtra },
    });
    startedPids.push(child.pid);
    await new Promise((resolve, reject) => {
      let settled = false;
      const t = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('dashboard server start timeout'));
        }
      }, 5000);
      const onExit = (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(t);
          reject(new Error(`server exited early: ${code}`));
        }
      };
      child.stdout.on('data', (buf) => {
        if (!settled && String(buf).includes('ready')) {
          settled = true;
          clearTimeout(t);
          child.removeListener('exit', onExit);
          resolve();
        }
      });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(t);
          reject(err);
        }
      });
      child.on('exit', onExit);
    });
    return child;
  }

  it('retire dry-run: stale dashboard pid is info only', () => {
    createLabSpace();
    const sp = spacePath('lab');
    fs.writeFileSync(
      path.join(sp, 'dashboard-serve.json'),
      JSON.stringify({
        port: 18901,
        host: '127.0.0.1',
        pid: 999999,
        startedAt: new Date().toISOString(),
      }) + '\n'
    );
    const stale = af(['space', 'retire', 'lab', '--no-archive', '--json']);
    const stalePayload = JSON.parse(stale.stdout);
    assert.equal(
      stalePayload.blockers.some((b) => b.code === 'dashboard_live'),
      false,
      JSON.stringify(stalePayload.blockers)
    );
    assert.ok(
      (stalePayload.info || []).some((i) => i.code === 'dashboard_stale'),
      JSON.stringify(stalePayload.info)
    );
  });

  it('retire dry-run refuses per-space stray dashboard', async () => {
    createLabSpace();
    const sp = spacePath('lab');
    const script = writeDashboardServerScript();
    const port = 18911;
    const child = await startServer(
      [script, 'dashboard', '--serve', '--space', 'lab', String(port)],
      { AGENTFLEET_HOME: sp }
    );

    fs.writeFileSync(
      path.join(sp, 'dashboard-serve.json'),
      JSON.stringify({
        port,
        host: '127.0.0.1',
        pid: child.pid,
        startedAt: new Date().toISOString(),
      }) + '\n'
    );

    try {
      const live = af(['space', 'retire', 'lab', '--no-archive', '--json']);
      const livePayload = JSON.parse(live.stdout);
      assert.ok(
        livePayload.blockers.some((b) => b.code === 'dashboard_live'),
        JSON.stringify(livePayload.blockers)
      );
    } finally {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch (_) {
        /* ignore */
      }
    }
  });

  it('retire dry-run ignores shared (fleet root) dashboard; stale space file warns other_home', async () => {
    createLabSpace();
    const sp = spacePath('lab');
    const fleetRoot = path.join(home, '.agentfleet');
    fs.mkdirSync(fleetRoot, { recursive: true });
    const script = writeDashboardServerScript();
    const port = 18921;
    const child = await startServer(
      [script, 'dashboard', '--serve', String(port)],
      { AGENTFLEET_HOME: fleetRoot }
    );

    // Shared dashboard records serve file under the fleet root only.
    fs.writeFileSync(
      path.join(fleetRoot, 'dashboard-serve.json'),
      JSON.stringify({
        port,
        host: '127.0.0.1',
        pid: child.pid,
        startedAt: new Date().toISOString(),
      }) + '\n'
    );

    try {
      const clean = af(['space', 'retire', 'lab', '--no-archive', '--json']);
      const cleanPayload = JSON.parse(clean.stdout);
      assert.equal(
        cleanPayload.blockers.some((b) => b.code === 'dashboard_live'),
        false,
        JSON.stringify(cleanPayload.blockers)
      );
      assert.equal(
        (cleanPayload.warnings || []).some((w) => w.code === 'dashboard_other_home'),
        false,
        JSON.stringify(cleanPayload.warnings)
      );

      // Space's stale dashboard-serve.json points at the live default-home dashboard.
      fs.writeFileSync(
        path.join(sp, 'dashboard-serve.json'),
        JSON.stringify({
          port,
          host: '127.0.0.1',
          pid: child.pid,
          startedAt: new Date().toISOString(),
        }) + '\n'
      );
      const reuse = af(['space', 'retire', 'lab', '--no-archive', '--json']);
      const reusePayload = JSON.parse(reuse.stdout);
      assert.equal(
        reusePayload.blockers.some((b) => b.code === 'dashboard_live'),
        false,
        JSON.stringify(reusePayload.blockers)
      );
      assert.ok(
        (reusePayload.warnings || []).some((w) => w.code === 'dashboard_other_home'),
        JSON.stringify(reusePayload.warnings)
      );
    } finally {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch (_) {
        /* ignore */
      }
    }
  });

  it('retire dry-run refuses stale archive missing a session id', { skip: ZIP_SKIP }, () => {
    createLabSpace();
    writeSessions('lab', [
      {
        id: 'sess-old',
        title: 'Old',
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee20',
        cwd: home,
        engine: 'cursor',
        status: 'done',
      },
    ]);
    const arch = af(['space', 'archive', 'lab', '--out', path.join(home, 'stale-arch'), '--json']);
    assert.equal(arch.status, 0, arch.stderr + arch.stdout);
    const zip = JSON.parse(arch.stdout).zip;

    writeSessions('lab', [
      {
        id: 'sess-old',
        title: 'Old',
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee20',
        cwd: home,
        engine: 'cursor',
        status: 'done',
      },
      {
        id: 'sess-new',
        title: 'New',
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee21',
        cwd: home,
        engine: 'cursor',
        status: 'done',
      },
    ]);

    const r = af(['space', 'retire', 'lab', '--archive', zip, '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'archive_stale'), JSON.stringify(payload.blockers));
  });

  it('retire rejects --archive with --no-archive', () => {
    createLabSpace();
    const r = af([
      'space',
      'retire',
      'lab',
      '--archive',
      path.join(home, 'nope.zip'),
      '--no-archive',
      '--json',
    ]);
    assert.notEqual(r.status, 0);
    assert.match(String(r.stderr || r.stdout), /--archive cannot be combined with --no-archive/);
  });

  it('retire dry-run refuses active loop', () => {
    createLabSpace();
    const loopDir = path.join(spacePath('lab'), 'loops', 'demo');
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(
      path.join(loopDir, 'state.json'),
      JSON.stringify(
        {
          name: 'demo',
          status: 'running',
          active: true,
          phaseIndex: 0,
          phaseId: 'm0',
          attempt: 0,
          step: 'run',
          runsUsed: 0,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          phases: {},
          history: [],
          definition: { name: 'demo', phases: [{ id: 'm0' }] },
        },
        null,
        2
      ) + '\n'
    );
    const r = af(['space', 'retire', 'lab', '--no-archive', '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'loop_active'));
  });

  it('retire dry-run refuses busy session with live runPid', () => {
    createLabSpace();
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], {
      stdio: 'ignore',
      detached: false,
    });
    startedPids.push(child.pid);
    writeSessions('lab', [
      {
        id: 'busy-1',
        title: 'Busy',
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee04',
        cwd: home,
        engine: 'cursor',
        status: 'active',
        runPid: child.pid,
        runHost: os.hostname(),
      },
    ]);
    const r = af(['space', 'retire', 'lab', '--no-archive', '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'session_busy'));
    try {
      process.kill(child.pid, 'SIGTERM');
    } catch (_) {
      /* ignore */
    }
  });

  it('retire dry-run refuses dirty in-space memory repo', () => {
    createLabSpace();
    const mem = path.join(spacePath('lab'), 'memory');
    fs.mkdirSync(mem, { recursive: true });
    const init = spawnSync('git', ['-C', mem, 'init'], { encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);
    spawnSync('git', ['-C', mem, 'config', 'user.email', 't@example.com']);
    spawnSync('git', ['-C', mem, 'config', 'user.name', 't']);
    fs.writeFileSync(path.join(mem, 'README.md'), 'memory\n');
    spawnSync('git', ['-C', mem, 'add', 'README.md']);
    spawnSync('git', ['-C', mem, 'commit', '-m', 'init'], { encoding: 'utf8' });
    fs.writeFileSync(path.join(mem, 'dirty.txt'), 'uncommitted\n');

    const r = af(['space', 'retire', 'lab', '--no-archive', '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'memory_unpushed'));
  });

  it('retire dry-run refuses missing archive', () => {
    createLabSpace();
    const r = af(['space', 'retire', 'lab', '--json']);
    assert.notEqual(r.status, 0);
    const payload = JSON.parse(r.stdout);
    assert.ok(payload.blockers.some((b) => b.code === 'archive_required'));
  });

  it('retire --apply --yes with archive purges sessions and removes space', { skip: ZIP_SKIP }, () => {
    createLabSpace();
    // Second space must survive.
    const other = af(['space', 'create', 'keepme', '--json']);
    assert.equal(other.status, 0, other.stderr + other.stdout);
    fs.mkdirSync(path.join(home, '.agentfleet'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.agentfleet', 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [
            {
              id: 'default-sess',
              title: 'DefaultKeep',
              chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee99',
              cwd: home,
              engine: 'cursor',
              status: 'done',
            },
          ],
        },
        null,
        2
      ) + '\n'
    );

    const copilotId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee10';
    const cursorId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee11';
    const cwd = path.join(home, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    const { dir: copilotDir, lock } = seedCopilot(copilotId);
    const tokenDir = seedTokenKeys(copilotId);
    const cursorDir = seedCursor(cwd, cursorId);

    writeSessions('lab', [
      {
        id: 'lab-copilot',
        title: 'LabCopilot',
        chatId: copilotId,
        cwd,
        engine: 'copilot',
        status: 'done',
      },
      {
        id: 'lab-cursor',
        title: 'LabCursor',
        chatId: cursorId,
        cwd,
        engine: 'cursor',
        status: 'archived',
        archived: true,
      },
    ]);
    const runDir = path.join(spacePath('lab'), 'runs', 'lab-copilot');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'log.txt'), 'x\n');

    const arch = af(['space', 'archive', 'lab', '--out', path.join(home, 'final-arch'), '--json']);
    assert.equal(arch.status, 0, arch.stderr + arch.stdout);
    const archPayload = JSON.parse(arch.stdout);
    assert.equal(archPayload.ok, true);

    const dry = af(['space', 'retire', 'lab', '--archive', archPayload.zip, '--json']);
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    const dryPayload = JSON.parse(dry.stdout);
    assert.equal(dryPayload.ok, true);
    assert.equal(dryPayload.dryRun, true);
    assert.ok(fs.existsSync(spacePath('lab')));

    const noYes = af([
      'space',
      'retire',
      'lab',
      '--archive',
      archPayload.zip,
      '--apply',
      '--json',
    ]);
    assert.notEqual(noYes.status, 0);
    assert.ok(fs.existsSync(spacePath('lab')), 'no --yes must not mutate');
    assert.ok(fs.existsSync(copilotDir));

    const apply = af([
      'space',
      'retire',
      'lab',
      '--archive',
      archPayload.zip,
      '--apply',
      '--yes',
      '--json',
    ]);
    assert.equal(apply.status, 0, apply.stderr + apply.stdout);
    const applied = JSON.parse(apply.stdout);
    assert.equal(applied.ok, true);
    assert.equal(applied.apply, true);
    assert.equal(applied.verify.ok, true);
    assert.equal(applied.verify.spaceGone, true);

    assert.equal(fs.existsSync(spacePath('lab')), false);
    assert.equal(fs.existsSync(copilotDir), false);
    assert.equal(fs.existsSync(lock), false);
    assert.equal(fs.existsSync(cursorDir), false);
    assert.ok(fs.existsSync(tokenDir), 'token-keys must remain');
    assert.ok(fs.existsSync(path.join(tokenDir, 'key')));
    assert.ok(fs.existsSync(spacePath('keepme')), 'other space untouched');
    assert.ok(fs.existsSync(path.join(home, '.agentfleet', 'sessions.json')));
    const defaultReg = JSON.parse(
      fs.readFileSync(path.join(home, '.agentfleet', 'sessions.json'), 'utf8')
    );
    assert.equal(defaultReg.sessions.length, 1);
    assert.equal(defaultReg.sessions[0].id, 'default-sess');
  });

  it('how-to documents that a valid --archive waives memory_unpushed', () => {
    const howTo = fs.readFileSync(
      path.join(__dirname, '..', 'docs', 'how-to', 'retire-a-space.md'),
      'utf8'
    );
    assert.match(howTo, /Unpushed in-space memory/i);
    assert.match(howTo, /valid `--archive` zip/i);
    assert.match(howTo, /zip includes the memory tree/i);
    assert.match(howTo, /`--no-archive` still refuses/);
    // Must not claim unconditional refusal of unpushed memory.
    assert.doesNotMatch(
      howTo,
      /Refuses[^.\n]*unpushed in-space memory,/
    );
  });
});
