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
const spaceRestore = require('../lib/space-restore');

function findBin(name) {
  const r = spawnSync('sh', ['-c', 'command -v ' + name], { encoding: 'utf8', env: process.env });
  const p = r.status === 0 ? String(r.stdout || '').trim().split(/\n/)[0] : '';
  if (p) return p;
  for (const c of ['/usr/bin/' + name, '/bin/' + name]) if (fs.existsSync(c)) return c;
  return null;
}
const ZIP_BIN = findBin('zip');
const UNZIP_BIN = findBin('unzip');
const SKIP = ZIP_BIN && UNZIP_BIN ? false : 'zip/unzip not on PATH';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal stored-only zip writer so tests can build hostile archives. */
function makeZip(file, entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data == null ? '' : e.data);
    const crc = crc32(data);
    const mode = e.mode != null ? e.mode : e.name.endsWith('/') ? 0o40755 : 0o100644;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(0x031e, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(((mode << 16) >>> 0), 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + data.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cenBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...chunks, cenBuf, end]));
}

function treeFingerprint(root, opts = {}) {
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
      const r = rel ? rel + '/' + ent.name : ent.name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) rows.push('L:' + r);
      else if (st.isDirectory()) {
        rows.push('D:' + r);
        walk(full, r);
      } else if (st.isFile()) {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        rows.push('F:' + r + ':' + st.size + ':' + (st.mode & 0o777).toString(8) + ':' + hash);
      }
    }
  }
  walk(root, '');
  return rows.join('\n');
}

function stable(payload) {
  return JSON.parse(JSON.stringify(payload, (k, v) => (k === 'checkedAt' ? undefined : v)));
}

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

describe('aflt space restore', () => {
  let home;
  let prevHome;
  let stubDir;
  let children;
  const CHAT_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee21';
  const CHAT_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee22';

  before(() => {
    stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-space-restore-stub-'));
    const hc = path.join(stubDir, 'hc');
    fs.writeFileSync(
      hc,
      '#!/usr/bin/env bash\ncase "$1" in ls) echo \'{"terminals":[],"hidden_finished":0,"machines":[]}\';; esac\nexit 0\n',
      { mode: 0o755 }
    );
    if (ZIP_BIN) fs.symlinkSync(ZIP_BIN, path.join(stubDir, 'zip'));
  });
  after(() => fs.rmSync(stubDir, { recursive: true, force: true }));

  beforeEach(() => {
    children = [];
    prevHome = process.env.HOME;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-space-restore-home-'));
    process.env.HOME = home;
  });

  afterEach(() => {
    for (const c of children) {
      try {
        process.kill(c.pid, 'SIGTERM');
      } catch (_) {
        /* gone */
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  });

  function cleanEnv(extra = {}) {
    const env = {
      ...process.env,
      HOME: home,
      PATH: stubDir + path.delimiter + (process.env.PATH || ''),
      AGENTFLEET_HC_BIN: path.join(stubDir, 'hc'),
      AGENTFLEET_TEST_HERMETIC: '1',
      AFLT_NO_PORT_PROBE: '1',
      AFLT_NOTIFY_URL: '',
      ...extra,
    };
    for (const key of [
      'AGENTFLEET_HOME',
      'AGENTFLEET_REGISTRY',
      'COPILOT_HOME',
      'AGENTFLEET_COPILOT_HOME',
      'AGENTFLEET_CURSOR_HOME',
      'AFLT_MEMORY_REPO',
    ]) {
      if (!Object.prototype.hasOwnProperty.call(extra, key)) delete env[key];
    }
    return env;
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      cwd: home,
      env: cleanEnv(extraEnv),
      timeout: 120000,
    });
  }

  function afJson(args, extraEnv) {
    const r = af(args, extraEnv);
    let payload = null;
    try {
      payload = JSON.parse(r.stdout);
    } catch (_) {
      /* leave null */
    }
    return { r, payload };
  }

  const spacesDir = () => path.join(home, '.agentfleet', 'spaces');
  const spacePath = (name) => path.join(spacesDir(), name);
  const archivesDir = () => path.join(home, 'archives');

  function startLiveProcess() {
    const child = spawn(process.execPath, ['-e', 'setTimeout(function(){}, 60000)'], {
      stdio: 'ignore',
    });
    children.push(child);
    return child.pid;
  }

  function stopLiveProcess(pid) {
    const child = children.find((c) => c.pid === pid);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    process.kill(pid, 'SIGTERM');
    return exited;
  }

  /** A lab space with sessions, a loop, memory, a Cursor chat and a transcript. */
  function buildLab(extraSessions = []) {
    const created = af(['space', 'create', 'lab', '--json']);
    assert.equal(created.status, 0, created.stderr + created.stdout);
    const cwd = path.join(home, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    const chatDir = path.join(home, '.cursor', 'chats', cursor.workspaceHash(cwd), CHAT_A);
    fs.mkdirSync(chatDir, { recursive: true });
    fs.writeFileSync(path.join(chatDir, 'store.db'), 'chat-bytes\n');
    const tDir = path.join(home, '.cursor', 'projects', 'work-slug', 'agent-transcripts', CHAT_A);
    fs.mkdirSync(tDir, { recursive: true });
    fs.writeFileSync(path.join(tDir, CHAT_A + '.jsonl'), '{"role":"user"}\n');
    const sp = spacePath('lab');
    const sessions = [
      {
        id: 'lab-one',
        title: 'LabOne',
        chatId: CHAT_A,
        cwd,
        engine: 'cursor',
        status: 'done',
        lastOutput: path.join(sp, 'runs', 'lab-one', 'out.txt'),
      },
      ...extraSessions,
    ];
    fs.writeFileSync(
      path.join(sp, 'sessions.json'),
      JSON.stringify({ version: 1, sessions }, null, 2) + '\n',
      { mode: 0o600 }
    );
    fs.mkdirSync(path.join(sp, 'runs', 'lab-one'), { recursive: true });
    fs.writeFileSync(path.join(sp, 'runs', 'lab-one', 'out.txt'), 'hello\n');
    const loopDir = path.join(sp, 'loops', 'build');
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(
      path.join(loopDir, 'state.json'),
      JSON.stringify(
        { version: 1, name: 'build', status: 'completed', active: false, definitionPath: path.join(cwd, 'loop.json'), definition: { name: 'build', phases: [] } },
        null,
        2
      ) + '\n'
    );
    fs.writeFileSync(path.join(sp, 'memory', 'note.md'), 'remember this\n');
    return { cwd, chatDir, tDir };
  }

  function archiveLab() {
    const { r, payload } = afJson(['space', 'archive', 'lab', '--out', archivesDir(), '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return payload.zip;
  }

  function retireLab(zip) {
    const { r, payload } = afJson(['space', 'retire', 'lab', '--archive', zip, '--apply', '--yes', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(payload.verify.spaceGone, true);
  }

  it('archive, retire, restore round-trips the space, the chats and the loops', { skip: SKIP }, () => {
    const { chatDir, tDir } = buildLab();
    const spaceBefore = treeFingerprint(spacePath('lab'));
    const chatBefore = treeFingerprint(chatDir);
    const transcriptBefore = treeFingerprint(tDir);
    const lsBefore = afJson(['--space', 'lab', 'ls', '--all', '--json']).payload;
    const loopBefore = afJson(['--space', 'lab', 'loop', 'status', '--json']).payload;
    assert.ok(JSON.stringify(lsBefore).includes('lab-one'));
    assert.ok(JSON.stringify(loopBefore).includes('build'));

    const zip = archiveLab();
    const zipSha = sha(zip);
    retireLab(zip);
    assert.equal(fs.existsSync(spacePath('lab')), false);
    assert.equal(fs.existsSync(chatDir), false, 'retire purged the chat');
    assert.equal(afJson(['space', 'ls', '--json']).payload.spaces.length, 0);

    const { r, payload } = afJson(['space', 'restore', zip, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.space, 'lab');
    assert.equal(payload.verify.ok, true);
    assert.equal(payload.engine.restored.length, 2);

    assert.equal(treeFingerprint(spacePath('lab')), spaceBefore, 'space tree is byte-identical');
    assert.equal(treeFingerprint(chatDir), chatBefore, 'engine chat is back where it was');
    assert.equal(treeFingerprint(tDir), transcriptBefore, 'transcript is back where it was');
    assert.deepEqual(afJson(['space', 'ls', '--json']).payload.spaces.map((s) => s.name), ['lab']);
    assert.deepEqual(stable(afJson(['--space', 'lab', 'ls', '--all', '--json']).payload), stable(lsBefore));
    assert.deepEqual(stable(afJson(['--space', 'lab', 'loop', 'status', '--json']).payload), stable(loopBefore));
    assert.equal(sha(zip), zipSha, 'the zip is never modified');
    assert.deepEqual(
      fs.readdirSync(path.join(home, '.agentfleet')).filter((n) => n.startsWith('.restore-staging')),
      [],
      'no staging folder is left behind'
    );
  });

  it('prints a clear summary', { skip: SKIP }, () => {
    buildLab();
    const zip = archiveLab();
    retireLab(zip);
    const r = af(['space', 'restore', zip]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^restored space lab\n/);
    assert.match(r.stdout, /archive: +.*lab-.*\.zip/);
    assert.match(r.stdout, /space: +.*[/]spaces[/]lab\n/);
    assert.match(r.stdout, /contents: +\d+ file\(s\), 1 session\(s\), 1 loop\(s\)/);
    assert.match(r.stdout, /engine: +2 item\(s\) restored, 0 skipped/);
    assert.match(r.stdout, /next: +aflt --space lab ls --all/);
  });

  it('--dry-run writes nothing and reports what would happen', { skip: SKIP }, () => {
    buildLab();
    const zip = archiveLab();
    retireLab(zip);
    const before = treeFingerprint(home);
    const { r, payload } = afJson(['space', 'restore', zip, '--dry-run', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(payload.dryRun, true);
    assert.equal(payload.ok, true);
    assert.equal(payload.engine.plan.filter((p) => p.action === 'restore').length, 2);
    assert.equal(treeFingerprint(home), before);
    const text = af(['space', 'restore', '--dry-run', zip]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /^dry run: would restore space lab/);
    assert.match(text.stdout, /nothing was written/);
    assert.equal(treeFingerprint(home), before);
  });

  it('refuses an existing space without --overwrite and changes nothing', { skip: SKIP }, () => {
    buildLab();
    const zip = archiveLab();
    fs.writeFileSync(path.join(spacePath('lab'), 'memory', 'later.md'), 'newer work\n');
    const before = treeFingerprint(path.join(home, '.agentfleet'));
    const { r, payload } = afJson(['space', 'restore', zip, '--json']);
    assert.notEqual(r.status, 0);
    assert.equal(payload.ok, false);
    assert.equal(payload.blockers[0].code, 'space_exists');
    assert.match(payload.blockers[0].hint, /--as NEW-NAME/);
    assert.match(payload.blockers[0].hint, /--overwrite/);
    assert.equal(treeFingerprint(path.join(home, '.agentfleet')), before);
    const text = af(['space', 'restore', zip]);
    assert.notEqual(text.status, 0);
    assert.match(text.stderr, /\[space_exists\]/);
  });

  it('--overwrite replaces the space and keeps the old folder in restore-backups', { skip: SKIP }, () => {
    buildLab();
    const zip = archiveLab();
    const original = treeFingerprint(spacePath('lab'));
    fs.writeFileSync(path.join(spacePath('lab'), 'memory', 'later.md'), 'newer work\n');
    const changed = treeFingerprint(spacePath('lab'));
    const { r, payload } = afJson(['space', 'restore', zip, '--overwrite', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(payload.overwritten, true);
    assert.equal(treeFingerprint(spacePath('lab')), original, 'archived state is back');
    assert.ok(payload.backupPath.startsWith(path.join(home, '.agentfleet', 'restore-backups')));
    assert.equal(treeFingerprint(payload.backupPath), changed, 'the replaced folder is kept whole');
    assert.equal(afJson(['space', 'ls', '--json']).payload.spaces.length, 1, 'backup is not listed as a space');
  });

  it('--overwrite refuses while a run is active in the existing space', { skip: SKIP }, () => {
    const pid = startLiveProcess();
    buildLab([
      { id: 'lab-live', title: 'Live', chatId: CHAT_B, cwd: home, engine: 'cursor', status: 'active', runPid: pid, runHost: os.hostname() },
    ]);
    // archive with the run recorded, then end it in the archive by restoring elsewhere first
    const zip = archiveLab();
    const before = treeFingerprint(path.join(home, '.agentfleet'));
    const { r, payload } = afJson(['space', 'restore', zip, '--overwrite', '--json']);
    assert.notEqual(r.status, 0);
    const codes = payload.blockers.map((b) => b.code);
    assert.ok(codes.includes('target_active'), codes.join());
    assert.match(payload.blockers.find((b) => b.code === 'target_active').message, /session "Live" is running/);
    assert.equal(treeFingerprint(path.join(home, '.agentfleet')), before);
  });

  it('refuses an archive whose recorded run is still alive, and restores once it ended', { skip: SKIP }, async () => {
    const pid = startLiveProcess();
    buildLab([
      { id: 'lab-live', title: 'Live', chatId: CHAT_B, cwd: home, engine: 'cursor', status: 'active', runPid: pid, runHost: os.hostname() },
    ]);
    const zip = archiveLab();
    const blocked = afJson(['space', 'restore', zip, '--as', 'lab-copy', '--json']);
    assert.notEqual(blocked.r.status, 0);
    assert.ok(blocked.payload.blockers.some((b) => b.code === 'archive_run_active'));
    assert.equal(fs.existsSync(spacePath('lab-copy')), false);

    await stopLiveProcess(pid);
    const ok = afJson(['space', 'restore', zip, '--as', 'lab-copy', '--json']);
    assert.equal(ok.r.status, 0, ok.r.stderr + ok.r.stdout);
    assert.equal(fs.existsSync(spacePath('lab-copy')), true);
  });

  it('--as restores under a new name and updates the recorded paths', { skip: SKIP }, () => {
    const { chatDir } = buildLab();
    const zip = archiveLab();
    const { r, payload } = afJson(['space', 'restore', zip, '--as', 'lab2', '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(payload.space, 'lab2');
    assert.equal(payload.originalSpace, 'lab');
    assert.equal(payload.renamed, true);
    assert.ok(payload.warnings.some((w) => w.code === 'renamed'));

    assert.ok(fs.existsSync(spacePath('lab')), 'the original is untouched');
    const cfg = JSON.parse(fs.readFileSync(path.join(spacePath('lab2'), 'config.json'), 'utf8'));
    assert.equal(cfg.space.name, 'lab2');
    assert.equal(cfg.service.label, 'dev.aflt.dashboard.lab2');
    assert.equal(cfg.service.plist, 'dev.aflt.dashboard.lab2.plist');
    assert.equal(cfg.memoryRepo, path.join(spacePath('lab2'), 'memory'));
    const reg = JSON.parse(fs.readFileSync(path.join(spacePath('lab2'), 'sessions.json'), 'utf8'));
    assert.equal(reg.sessions[0].lastOutput, path.join(spacePath('lab2'), 'runs', 'lab-one', 'out.txt'));
    for (const f of ['sessions.json', 'config.json', 'loops/build/state.json']) {
      const text = fs.readFileSync(path.join(spacePath('lab2'), f), 'utf8');
      assert.equal(text.includes(spacePath('lab') + '/'), false, f + ' still names the old folder');
    }
    assert.equal(fs.readFileSync(path.join(spacePath('lab2'), 'memory', 'note.md'), 'utf8'), 'remember this\n');
    assert.ok(fs.existsSync(chatDir), 'the chat still exists (shared by chat id)');
    assert.ok(payload.engine.skipped.every((p) => /already exists/.test(p.reason)));
    const ls = afJson(['--space', 'lab2', 'ls', '--all', '--json']).payload;
    assert.ok(JSON.stringify(ls).includes('lab-one'));
    const bad = afJson(['space', 'restore', zip, '--as', '../evil', '--json']);
    assert.notEqual(bad.r.status, 0);
    assert.equal(bad.payload.code, 'SPACE_INVALID');
  });

  it('never overwrites an engine chat that already exists and honours --no-engine', { skip: SKIP }, () => {
    const { chatDir } = buildLab();
    const zip = archiveLab();
    retireLab(zip);
    fs.mkdirSync(chatDir, { recursive: true });
    fs.writeFileSync(path.join(chatDir, 'store.db'), 'newer chat on this machine\n');
    const { r, payload } = afJson(['space', 'restore', zip, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.readFileSync(path.join(chatDir, 'store.db'), 'utf8'), 'newer chat on this machine\n');
    const kinds = payload.engine.restored.map((p) => p.kind);
    assert.deepEqual(kinds, ['transcript'], 'only the missing transcript came back');
    assert.ok(payload.engine.skipped.some((p) => p.kind === 'chat' && /already exists/.test(p.reason)));

    fs.rmSync(spacePath('lab'), { recursive: true });
    fs.rmSync(path.join(home, '.cursor', 'projects'), { recursive: true });
    const none = afJson(['space', 'restore', zip, '--no-engine', '--json']);
    assert.equal(none.r.status, 0, none.r.stderr);
    assert.equal(none.payload.engine.restored.length, 0);
    assert.equal(fs.existsSync(path.join(home, '.cursor', 'projects')), false);
  });

  it('skips a chat whose workspace hash does not match this machine', { skip: SKIP }, () => {
    buildLab();
    const zip = archiveLab();
    retireLab(zip);
    const moved = path.join(home, 'tmp-zip');
    fs.mkdirSync(moved);
    // The same archive, claiming the project lived somewhere else.
    const man = JSON.parse(spawnSync(UNZIP_BIN, ['-p', zip, 'MANIFEST.json'], { encoding: 'utf8' }).stdout);
    man.sessions[0].cwd = '/somewhere/else/entirely';
    const edited = path.join(moved, 'edited.zip');
    const copy = spawnSync('cp', [zip, edited]);
    assert.equal(copy.status, 0);
    fs.writeFileSync(path.join(moved, 'MANIFEST.json'), JSON.stringify(man));
    const up = spawnSync(ZIP_BIN, ['-q', edited, 'MANIFEST.json'], { cwd: moved, encoding: 'utf8' });
    assert.equal(up.status, 0, up.stderr);
    const { r, payload } = afJson(['space', 'restore', edited, '--json']);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const chat = payload.engine.skipped.find((p) => p.kind === 'chat');
    assert.match(chat.reason, /workspace hash/);
    assert.equal(
      fs.existsSync(path.join(home, '.cursor', 'chats', cursor.workspaceHash('/somewhere/else/entirely'))),
      false
    );
  });

  describe('archive validation', () => {
    const goodManifest = () => ({
      tool: 'aflt space archive',
      version: '1.0.0',
      createdAt: '2026-12-12T15:31:46.073Z',
      space: 'tiny',
      spacePath: '/nowhere/.agentfleet/spaces/tiny',
      engineIncluded: true,
      sessions: [],
      loops: [],
      redacted: [],
      skipped: [],
    });
    const cfg = JSON.stringify({ space: { name: 'tiny' } });

    function tiny(extra = [], manifest = goodManifest()) {
      const file = path.join(home, 'tiny-' + crypto.randomBytes(3).toString('hex') + '.zip');
      makeZip(file, [
        { name: 'MANIFEST.json', data: JSON.stringify(manifest) },
        { name: 'space/', data: '' },
        { name: 'space/config.json', data: cfg },
        ...extra,
      ]);
      return file;
    }
    function expectRefused(file, code, pattern) {
      const before = fs.existsSync(path.join(home, '.agentfleet'))
        ? treeFingerprint(path.join(home, '.agentfleet'))
        : '';
      const { r, payload } = afJson(['space', 'restore', file, '--json']);
      assert.notEqual(r.status, 0, r.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, code, JSON.stringify(payload));
      if (pattern) assert.match(payload.error, pattern);
      const after = fs.existsSync(path.join(home, '.agentfleet'))
        ? treeFingerprint(path.join(home, '.agentfleet'))
        : '';
      assert.equal(after, before, 'nothing was written');
    }

    it('restores a well-formed minimal archive', { skip: SKIP }, () => {
      const { r, payload } = afJson(['space', 'restore', tiny(), '--json']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(payload.space, 'tiny');
      assert.equal(fs.readFileSync(path.join(spacePath('tiny'), 'config.json'), 'utf8'), cfg);
      assert.equal(fs.statSync(spacePath('tiny')).mode & 0o777, 0o700);
    });

    it('refuses a missing, corrupt or non-aflt archive', { skip: SKIP }, () => {
      const missing = afJson(['space', 'restore', path.join(home, 'nope.zip'), '--json']);
      assert.equal(missing.payload.code, 'SPACE_RESTORE_ZIP_NOT_FOUND');
      const junk = path.join(home, 'junk.zip');
      fs.writeFileSync(junk, 'this is not a zip');
      expectRefused(junk, 'SPACE_RESTORE_ZIP_INVALID');
      const noManifest = path.join(home, 'nomanifest.zip');
      makeZip(noManifest, [{ name: 'space/config.json', data: cfg }]);
      expectRefused(noManifest, 'SPACE_RESTORE_MANIFEST', /MANIFEST/);
    });

    it('refuses a manifest that is not valid', { skip: SKIP }, () => {
      expectRefused(tiny([], { ...goodManifest(), tool: 'something else' }), 'SPACE_RESTORE_MANIFEST', /tool/);
      expectRefused(tiny([], { ...goodManifest(), space: '../escape' }), 'SPACE_RESTORE_MANIFEST', /space/);
      expectRefused(tiny([], { ...goodManifest(), sessions: 'many' }), 'SPACE_RESTORE_MANIFEST', /sessions/);
      expectRefused(tiny([], { ...goodManifest(), createdAt: 'yesterday' }), 'SPACE_RESTORE_MANIFEST', /createdAt/);
      expectRefused(
        tiny([], { ...goodManifest(), sessions: [{ id: 'a' }, { id: 'a' }] }),
        'SPACE_RESTORE_MANIFEST',
        /repeats id/
      );
      const bad = path.join(home, 'badjson.zip');
      makeZip(bad, [{ name: 'MANIFEST.json', data: '{nope' }, { name: 'space/config.json', data: cfg }]);
      expectRefused(bad, 'SPACE_RESTORE_MANIFEST', /invalid JSON/);
    });

    it('refuses a manifest whose sessions disagree with the registry in the zip', { skip: SKIP }, () => {
      const manifest = { ...goodManifest(), sessions: [{ id: 's1', chatId: null, enginePaths: [] }] };
      expectRefused(tiny([], manifest), 'SPACE_RESTORE_VERIFY', /sessions 0\/1/);
    });

    it('refuses path escapes, stray top-level entries and forbidden segments', { skip: SKIP }, () => {
      expectRefused(tiny([{ name: 'space/../../evil.txt', data: 'x' }]), 'SPACE_RESTORE_ZIP_UNSAFE', /path escape/);
      expectRefused(tiny([{ name: '/abs/evil.txt', data: 'x' }]), 'SPACE_RESTORE_ZIP_UNSAFE', /unsafe entry name/);
      expectRefused(tiny([{ name: 'other/evil.txt', data: 'x' }]), 'SPACE_RESTORE_ZIP_UNSAFE', /unexpected entry/);
      expectRefused(
        tiny([{ name: 'space/session-token-keys/k', data: 'secret' }]),
        'SPACE_RESTORE_ZIP_UNSAFE',
        /forbidden/
      );
      assert.equal(fs.existsSync(path.join(home, 'evil.txt')), false);
    });

    it('refuses an entry below a symlink and skips plain symlinks', { skip: SKIP }, () => {
      const target = path.join(home, 'outside');
      fs.mkdirSync(target);
      expectRefused(
        tiny([
          { name: 'space/link', data: target, mode: 0o120777 },
          { name: 'space/link/pwned.txt', data: 'x' },
        ]),
        'SPACE_RESTORE_ZIP_UNSAFE',
        /below a symlink/
      );
      assert.deepEqual(fs.readdirSync(target), []);

      const { r, payload } = afJson([
        'space',
        'restore',
        tiny([
          { name: 'space/link', data: target, mode: 0o120777 },
          { name: 'space/odd[1]*?', data: target, mode: 0o120777 },
          { name: 'space/odd1x', data: 'kept' },
        ]),
        '--json',
      ]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.deepEqual(payload.skippedSymlinks, ['space/link', 'space/odd[1]*?']);
      assert.equal(fs.readFileSync(path.join(spacePath('tiny'), 'odd1x'), 'utf8'), 'kept', 'glob characters in a symlink name do not hide other files');
      assert.ok(payload.warnings.some((w) => w.code === 'symlinks_skipped'));
      assert.equal(fs.existsSync(path.join(spacePath('tiny'), 'link')), false);
      assert.deepEqual(fs.readdirSync(target), []);
    });

    it('does not trust the engine paths in the manifest', { skip: SKIP }, () => {
      const manifest = {
        ...goodManifest(),
        sessions: [
          {
            id: 's1',
            chatId: CHAT_A,
            cwd: home,
            engine: 'cursor',
            enginePaths: [
              { kind: 'chat', src: '/x', dest: 'engine/cursor/chats/../../../../etc/' + CHAT_A },
              { kind: 'transcript', src: '/home/u/.cursor/projects/../../../x/agent-transcripts/' + CHAT_A, dest: 'engine/cursor/agent-transcripts/' + CHAT_A },
              { kind: 'chat', src: '/x', dest: 'engine/cursor/chats/' + cursor.workspaceHash(home) + '/not-the-chat-id' },
            ],
          },
        ],
      };
      const file = path.join(home, 'engine-escape.zip');
      makeZip(file, [
        { name: 'MANIFEST.json', data: JSON.stringify(manifest) },
        { name: 'space/config.json', data: cfg },
        { name: 'space/sessions.json', data: JSON.stringify({ version: 1, sessions: [{ id: 's1', chatId: CHAT_A, cwd: home, engine: 'cursor' }] }) },
        { name: 'engine/cursor/agent-transcripts/' + CHAT_A + '/t.jsonl', data: 'x' },
      ]);
      const { r, payload } = afJson(['space', 'restore', file, '--json']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(payload.engine.restored.length, 0);
      assert.equal(payload.engine.skipped.length, 3);
      assert.equal(fs.existsSync(path.join(home, '.cursor')), false);
    });
  });

  describe('parseRestoreArgs', () => {
    it('accepts flags before and after the zip without swallowing it', () => {
      assert.deepEqual(spaceRestore.parseRestoreArgs(['--overwrite', 'a.zip', '--dry-run', '--no-engine', '--json']), {
        zip: 'a.zip',
        as: null,
        overwrite: true,
        dryRun: true,
        noEngine: true,
        json: true,
      });
      assert.equal(spaceRestore.parseRestoreArgs(['a.zip', '--as', 'x']).as, 'x');
      assert.equal(spaceRestore.parseRestoreArgs(['--as=y', 'a.zip']).as, 'y');
    });
    it('reports usage problems', () => {
      assert.match(spaceRestore.parseRestoreArgs([]).error, /archive path required/);
      assert.match(spaceRestore.parseRestoreArgs(['a.zip', '--as']).error, /--as needs/);
      assert.match(spaceRestore.parseRestoreArgs(['a.zip', '--force']).error, /unknown option/);
      assert.match(spaceRestore.parseRestoreArgs(['a.zip', 'b.zip']).error, /unexpected argument/);
    });
  });

  it('is listed in help and completions', () => {
    const help = af(['help']);
    assert.match(help.stdout, /aflt space restore <zip> \[--as NAME\] \[--overwrite\]/);
    const bash = fs.readFileSync(path.join(__dirname, '..', 'completions', 'af.bash'), 'utf8');
    assert.match(bash, /"restore"/);
    const usage = af(['space']);
    assert.match(usage.stderr + usage.stdout, /archive\|restore\|retire/);
  });
});
