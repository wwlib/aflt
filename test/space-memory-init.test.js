'use strict';

/**
 * Issue #73: space memory is set up at space create (best-effort), memory init
 * accepts a folder that only holds aflt-made content, and status/doctor tell
 * the user how to initialise an uninitialised memory folder.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const util = require('../lib/util');
const spaceLib = require('../lib/space');
const memory = require('../lib/memory');

function git(dir, args) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

/** Old-style space memory: what loops wrote before the folder was ever initialised. */
function seedAfltMade(dir, { withRoot = false } = {}) {
  write(path.join(dir, 'proj', '_aflt', 'loop-timeline.jsonl'), '{"event":"loop.completed"}\n');
  write(path.join(dir, 'proj', 'status-notes', '2026-12-10T120000000-loop-completed.md'), '# note\n');
  if (withRoot) {
    write(path.join(dir, 'DOC-AGENT.md'), 'my doc agent\n');
    write(path.join(dir, 'DOCUMENTATION-PROCESS.md'), 'my process\n');
    write(path.join(dir, 'DASHBOARD.md'), '# dash\n');
    write(path.join(dir, 'proj', 'README.md'), '# proj\n');
    write(path.join(dir, 'proj', 'dashboard.md'), '# pd\n');
  }
}

function snapshotFiles(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      if (name === '.git') continue;
      const full = path.join(d, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) out[path.relative(dir, full)] = 'symlink';
      else if (st.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

describe('space memory init (#73)', () => {
  let home;
  let prev;

  beforeEach(() => {
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_MEMORY_REPO: process.env.AFLT_MEMORY_REPO,
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL,
      EMAIL: process.env.EMAIL,
    };
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-spacemem-'));
    process.env.HOME = home;
    // No git identity anywhere: the seeded files stay uncommitted (the commit path is tested in archive-manifest-memory.test.js).
    process.env.GIT_CONFIG_GLOBAL = os.devNull;
    process.env.GIT_CONFIG_SYSTEM = os.devNull;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[k];
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_MEMORY_REPO;
    util.resetSpaceSelection();
  });

  afterEach(() => {
    util.resetSpaceSelection();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  function af(args, extraEnv = {}) {
    const env = { ...process.env, HOME: home, AFLT_NOTIFY_URL: '', AGENTFLEET_SESSION: '', AGENTFLEET_ID: '', ...extraEnv };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_MEMORY_REPO;
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', cwd: home, env });
  }

  describe('createSpace', () => {
    it('seeds the space memory as a local git repo with marker and templates (uncommitted when git has no identity)', () => {
      const res = spaceLib.createSpace('seeded');
      assert.equal(res.memory.initialized, true);
      const mem = res.memoryRepo;
      assert.equal(mem, path.join(home, '.agentfleet', 'spaces', 'seeded', 'memory'));
      for (const f of ['.git', '.aflt-memory.json', '.gitignore', 'README.md', 'DOC-AGENT.md', 'DOCUMENTATION-PROCESS.md']) {
        assert.ok(fs.existsSync(path.join(mem, f)), f + ' missing');
      }
      assert.ok(memory.isMemoryRepo(mem));
      assert.notEqual(git(mem, ['rev-parse', '--verify', 'HEAD']).status, 0, 'no commits without a git identity');
      assert.equal(res.memory.committed, false);
      assert.equal(git(mem, ['remote']).stdout.trim(), '', 'no remote');
    });

    it('does not rewrite the space config', () => {
      const res = spaceLib.createSpace('cfgkeep');
      const cfg = JSON.parse(fs.readFileSync(path.join(res.path, 'config.json'), 'utf8'));
      assert.deepEqual(cfg, res.config);
      assert.equal(cfg.memoryRepo, res.memoryRepo);
      assert.equal(cfg.notify.enabled, false);
    });

    it('still succeeds when git is missing (memory folder left empty)', () => {
      const emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nogit-'));
      process.env.PATH = emptyBin;
      let res;
      try {
        res = spaceLib.createSpace('nogit');
      } finally {
        process.env.PATH = prev.PATH;
        fs.rmSync(emptyBin, { recursive: true, force: true });
      }
      assert.equal(res.ok, true);
      assert.equal(res.memory.initialized, false);
      assert.match(res.memory.reason, /git init failed/);
      assert.ok(fs.existsSync(path.join(res.path, 'config.json')));
      assert.deepEqual(fs.readdirSync(res.memoryRepo), []);
    });

    it('leaves a foreign non-empty custom memory folder untouched', () => {
      const custom = path.join(home, 'my-notes');
      write(path.join(custom, 'todo.txt'), 'keep me\n');
      const res = spaceLib.createSpace('custom', { memoryRepo: custom });
      assert.equal(res.ok, true);
      assert.equal(res.memory.initialized, false);
      assert.deepEqual(fs.readdirSync(custom), ['todo.txt']);
      assert.equal(fs.readFileSync(path.join(custom, 'todo.txt'), 'utf8'), 'keep me\n');
    });

    it('space create --json and text output report the memory state', () => {
      const j = JSON.parse(af(['space', 'create', 'jsoncase', '--json']).stdout);
      assert.equal(j.memory.initialized, true);
      const t = af(['space', 'create', 'textcase']);
      assert.equal(t.status, 0, t.stderr);
      assert.match(t.stdout, /memory: local git repo initialised/);
    });
  });

  describe('memory init accepts aflt-made folders', () => {
    function oldSpace(name) {
      const dir = path.join(home, '.agentfleet', 'spaces', name);
      const mem = path.join(dir, 'memory');
      fs.mkdirSync(mem, { recursive: true });
      write(path.join(dir, 'config.json'), JSON.stringify({ space: { name }, memoryRepo: mem }) + '\n');
      return { dir, mem };
    }

    it('loop notes only: init works without --force and overwrites nothing', () => {
      const { mem } = oldSpace('old1');
      seedAfltMade(mem);
      const before = snapshotFiles(mem);
      const r = af(['--space', 'old1', 'memory', 'init', mem, '--json']);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const j = JSON.parse(r.stdout);
      assert.equal(j.created, true);
      assert.ok(memory.isMemoryRepo(mem));
      assert.ok(fs.existsSync(path.join(mem, '.git')));
      const after = snapshotFiles(mem);
      for (const [rel, text] of Object.entries(before)) assert.equal(after[rel], text, rel + ' changed');
      const cfg = JSON.parse(fs.readFileSync(path.join(home, '.agentfleet', 'spaces', 'old1', 'config.json'), 'utf8'));
      assert.equal(fs.realpathSync(cfg.memoryRepo), fs.realpathSync(mem));
    });

    it('managed root files and project README/dashboard are also aflt-made and kept byte-identical', () => {
      const { mem } = oldSpace('old2');
      seedAfltMade(mem, { withRoot: true });
      const before = snapshotFiles(mem);
      const r = af(['--space', 'old2', 'memory', 'init', mem]);
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const after = snapshotFiles(mem);
      for (const [rel, text] of Object.entries(before)) assert.equal(after[rel], text, rel + ' changed');
      assert.ok(after['README.md'], 'root README added');
      assert.ok(memory.isMemoryRepo(mem));
    });

    it('isAfltMadeMemoryDir is strict', () => {
      const d = (n) => path.join(home, n);
      seedAfltMade(d('ok'));
      assert.equal(memory.isAfltMadeMemoryDir(d('ok')), true);
      fs.mkdirSync(d('empty'));
      assert.equal(memory.isAfltMadeMemoryDir(d('empty')), false);
      seedAfltMade(d('stray'));
      write(path.join(d('stray'), 'notes.txt'), 'x');
      assert.equal(memory.isAfltMadeMemoryDir(d('stray')), false);
      seedAfltMade(d('readme'));
      write(path.join(d('readme'), 'README.md'), 'x');
      assert.equal(memory.isAfltMadeMemoryDir(d('readme')), false);
      seedAfltMade(d('gitdir'));
      fs.mkdirSync(path.join(d('gitdir'), '.git'));
      assert.equal(memory.isAfltMadeMemoryDir(d('gitdir')), false);
      seedAfltMade(d('extra'));
      write(path.join(d('extra'), 'proj', 'notes.txt'), 'x');
      assert.equal(memory.isAfltMadeMemoryDir(d('extra')), false);
      write(path.join(d('noaflt'), 'proj', 'README.md'), 'x');
      assert.equal(memory.isAfltMadeMemoryDir(d('noaflt')), false);
      seedAfltMade(d('sub'));
      write(path.join(d('sub'), 'proj', 'src', 'a.js'), 'x');
      assert.equal(memory.isAfltMadeMemoryDir(d('sub')), false);
    });

    function refuses(name, setup) {
      it('still refuses ' + name, () => {
        const mem = path.join(home, 'foreign-' + name.replace(/\W+/g, '-'));
        fs.mkdirSync(mem, { recursive: true });
        setup(mem);
        const hadGit = fs.existsSync(path.join(mem, '.git'));
        const before = JSON.stringify(snapshotFiles(mem));
        const r = af(['memory', 'init', mem]);
        assert.notEqual(r.status, 0, 'init must refuse: ' + r.stdout);
        assert.match(r.stderr + r.stdout, /refusing to init/);
        assert.equal(memory.isMemoryRepo(mem), false);
        assert.equal(fs.existsSync(path.join(mem, '.git')), hadGit, 'no git init on refusal');
        assert.equal(JSON.stringify(snapshotFiles(mem)), before, 'nothing written on refusal');
      });
    }

    refuses('a foreign folder with a random file', (m) => write(path.join(m, 'notes.txt'), 'x'));
    refuses('a root README.md without marker', (m) => write(path.join(m, 'README.md'), '# mine\n'));
    refuses('a project dir with a foreign file', (m) => {
      seedAfltMade(m);
      write(path.join(m, 'proj', 'notes.txt'), 'x');
    });
    refuses('a project dir with a foreign sub-folder', (m) => {
      seedAfltMade(m);
      write(path.join(m, 'proj', 'src', 'a.js'), 'x');
    });
    refuses('a symlink entry', (m) => {
      seedAfltMade(m);
      fs.symlinkSync(os.tmpdir(), path.join(m, 'link'));
    });
    refuses('a stray git dir without marker', (m) => {
      seedAfltMade(m);
      fs.mkdirSync(path.join(m, '.git'));
    });

    it('--force still adds the marker to a foreign folder without overwriting README', () => {
      const mem = path.join(home, 'foreign-force');
      write(path.join(mem, 'README.md'), '# mine\n');
      write(path.join(mem, 'notes.txt'), 'x');
      const r = af(['memory', 'init', '--force', mem]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(fs.readFileSync(path.join(mem, 'README.md'), 'utf8'), '# mine\n');
      assert.ok(memory.isMemoryRepo(mem));
    });

    it('init on an empty dir still works and registers the repo', () => {
      process.env.AGENTFLEET_HOME = path.join(home, 'fleet');
      const mem = path.join(home, 'fresh-mem');
      const res = memory.initMemoryRepo(mem);
      assert.equal(res.created, true);
      assert.equal(res.registered, true);
      assert.equal(memory.resolveMemoryRepo({}).path, fs.realpathSync(mem));
    });

    it('seedMemoryRepo does not register anything', () => {
      process.env.AGENTFLEET_HOME = path.join(home, 'fleet2');
      const mem = path.join(home, 'seed-only');
      memory.seedMemoryRepo(mem);
      assert.ok(memory.isMemoryRepo(mem));
      assert.equal(memory.resolveMemoryRepo({}), null);
    });
  });

  describe('status and doctor hints', () => {
    function uninitSpace(name) {
      const dir = path.join(home, '.agentfleet', 'spaces', name);
      const mem = path.join(dir, 'memory');
      seedAfltMade(mem);
      write(path.join(dir, 'config.json'), JSON.stringify({ space: { name }, memoryRepo: mem }) + '\n');
      return mem;
    }

    it('memory status hints at memory init for an uninitialised space folder (text and json)', () => {
      const mem = uninitSpace('hint1');
      const t = af(['--space', 'hint1', 'memory', 'status']);
      assert.equal(t.status, 0, t.stderr);
      assert.match(t.stdout, /not initialised; run .aflt --space hint1 memory init /);
      const j = JSON.parse(af(['--space', 'hint1', 'memory', 'status', '--json']).stdout);
      assert.equal(j.initialized, false);
      assert.match(j.hint, /aflt --space hint1 memory init /);
      assert.ok(j.hint.includes(mem));
    });

    it('memory status has no hint once initialised', () => {
      const res = spaceLib.createSpace('hint2');
      const j = JSON.parse(af(['--space', 'hint2', 'memory', 'status', '--json']).stdout);
      assert.equal(j.initialized, true);
      assert.equal(j.hint, null);
      assert.equal(res.memory.initialized, true);
    });

    it('memoryStatus without a space omits --space from the hint', () => {
      process.env.AGENTFLEET_HOME = path.join(home, 'fleet3');
      const mem = path.join(home, 'plain-mem');
      seedAfltMade(mem);
      const st = memory.memoryStatus([], { repo: { path: mem, source: 'config' } });
      assert.equal(st.initialized, false);
      assert.match(st.hint, /run .aflt memory init /);
      assert.doesNotMatch(st.hint, /--space/);
    });

    it('doctor: uninitialised memory points at memory init, not config --apply', () => {
      uninitSpace('hint3');
      const r = af(['--space', 'hint3', 'doctor', '--json']);
      const body = JSON.parse(r.stdout);
      const row = body.checks.find((c) => c.name === 'memory_doc_agent');
      assert.ok(row, 'memory_doc_agent check present');
      assert.equal(row.ok, false);
      assert.match(row.detail, /aflt --space hint3 memory init /);
      assert.doesNotMatch(row.detail, /config --apply/);
    });

    it('doctor: initialised memory with DOC-AGENT.md missing still suggests config --apply', () => {
      process.env.AGENTFLEET_HOME = path.join(home, 'fleet4');
      const mem = path.join(home, 'init-mem');
      memory.initMemoryRepo(mem);
      fs.rmSync(path.join(mem, 'DOC-AGENT.md'));
      const st = memory.doctorDocAgentStatus(process.env);
      assert.equal(st.ok, false);
      assert.match(st.detail, /memory config --apply/);
    });
  });
});
