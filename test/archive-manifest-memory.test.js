'use strict';

/**
 * #98: the archive manifest names a phase that never ran an agent honestly, and
 * a space's own memory repo has a real history (first commit at creation, one
 * per loop transition) without ever committing in a repo the user registered
 * elsewhere or failing a loop for lack of a git identity.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const spaceLib = require('../lib/space');
const registry = require('../lib/registry');
const memory = require('../lib/memory');
const loop = require('../lib/loop');
const { archiveSpace } = require('../lib/space-retire');

function hasBin(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).status === 0;
}
const ZIP_SKIP = hasBin('zip') && hasBin('unzip') ? false : 'zip/unzip not on PATH';
const GIT_SKIP = hasBin('git') ? false : 'git not on PATH';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Test User',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test User',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const ENV_KEYS = [
  'HOME',
  'AGENTFLEET_HOME',
  'AFLT_HOME_INTERNAL',
  'AGENTFLEET_CURSOR_HOME',
  'AFLT_MEMORY_REPO',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  ...Object.keys(IDENTITY),
];

function git(dir, args) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}
function commitCount(dir) {
  const r = git(dir, ['rev-list', '--count', 'HEAD']);
  return r.status === 0 ? Number(r.stdout.trim()) : 0;
}
function dirtyLines(dir) {
  return git(dir, ['status', '--porcelain']).stdout.split('\n').filter(Boolean);
}

describe('archive manifest and memory repo history (#98)', () => {
  let tmp;
  let spacesRoot;
  let saved;

  function useIdentity(on) {
    for (const k of Object.keys(IDENTITY)) {
      if (on) process.env[k] = IDENTITY[k];
      else delete process.env[k];
    }
    if (!on) {
      process.env.GIT_CONFIG_GLOBAL = os.devNull;
      process.env.GIT_CONFIG_SYSTEM = os.devNull;
      process.env.GIT_CONFIG_NOSYSTEM = '1';
    } else {
      delete process.env.GIT_CONFIG_GLOBAL;
      delete process.env.GIT_CONFIG_SYSTEM;
      delete process.env.GIT_CONFIG_NOSYSTEM;
    }
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-manifest-memory-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.HOME = tmp;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_MEMORY_REPO;
    process.env.AGENTFLEET_CURSOR_HOME = path.join(tmp, 'cursor-home');
    useIdentity(true);
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const CHAT = (n) => `aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee${String(n).padStart(2, '0')}`;

  /** A space whose loop has three phases: an agent phase, a script phase, a plan-next. */
  function makeLoopSpace({ planNextRan = false } = {}) {
    spaceLib.createSpace('lab', { spacesRoot });
    const home = path.join(spacesRoot, 'lab');
    const cwd = path.join(tmp, 'project');
    fs.mkdirSync(cwd, { recursive: true });
    const row = (id, n) => ({
      id,
      title: id,
      cwd,
      project: 'lab',
      engine: 'cursor',
      chatId: CHAT(n),
      status: 'active',
      tags: ['loop', 'lab', 'loop-phase'],
    });
    registry.saveToHome(home, {
      version: 1,
      sessions: [row('lab-build-1', 1), row('lab-live-eval-2', 2), row('lab-plan-next-3', 3)],
    });
    const loopDir = path.join(home, 'loops', 'lab');
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(
      path.join(loopDir, 'state.json'),
      JSON.stringify({
        name: 'lab',
        status: 'completed',
        active: false,
        definition: {
          name: 'lab',
          phases: [
            { id: 'build', type: 'run' },
            { id: 'live-eval', type: 'script' },
            { id: 'plan-next', type: 'plan-next' },
          ],
        },
        phases: {
          build: { id: 'build', status: 'passed', sessionId: 'lab-build-1', lastRun: { kind: 'agent' } },
          'live-eval': { id: 'live-eval', status: 'passed', sessionId: 'lab-live-eval-2' },
          'plan-next': {
            id: 'plan-next',
            status: 'passed',
            sessionId: 'lab-plan-next-3',
            lastRun: planNextRan ? { kind: 'agent', runId: 'r1' } : { kind: 'plan-next-short-circuit' },
          },
        },
        history: [],
      })
    );
    return { home, cwd };
  }

  function skippedFor(result, sessionId) {
    return result.skipped.filter((s) => s.sessionId === sessionId).map((s) => s.reason);
  }

  describe('engine chat labels', { skip: ZIP_SKIP }, () => {
    it('a script phase and a plan-next that short-circuited are not "engine chat missing"', () => {
      makeLoopSpace();
      const r = archiveSpace('lab', { out: path.join(tmp, 'zips') });
      assert.equal(r.ok, true, r.error);
      assert.deepEqual(skippedFor(r, 'lab-live-eval-2'), ['no engine chat for this phase type (script)']);
      assert.deepEqual(skippedFor(r, 'lab-plan-next-3'), [
        'no engine chat: plan-next did not run an agent (the live score already met the target)',
      ]);
    });

    it('an agent phase whose chat is gone is still reported as "engine chat missing"', () => {
      makeLoopSpace();
      const r = archiveSpace('lab', { out: path.join(tmp, 'zips') });
      assert.deepEqual(skippedFor(r, 'lab-build-1'), ['engine chat missing']);
    });

    it('a plan-next that did run an agent but lost its chat is still "engine chat missing"', () => {
      makeLoopSpace({ planNextRan: true });
      const r = archiveSpace('lab', { out: path.join(tmp, 'zips') });
      assert.deepEqual(skippedFor(r, 'lab-plan-next-3'), ['engine chat missing']);
    });

    it('the manifest inside the zip carries the same labels', () => {
      makeLoopSpace();
      const r = archiveSpace('lab', { out: path.join(tmp, 'zips') });
      const out = spawnSync('unzip', ['-p', r.zip, 'MANIFEST.json'], { encoding: 'utf8' });
      const manifest = JSON.parse(out.stdout);
      const reasons = manifest.skipped.filter((s) => s.sessionId).map((s) => `${s.sessionId}: ${s.reason}`);
      assert.ok(reasons.includes('lab-build-1: engine chat missing'));
      assert.ok(!reasons.some((x) => /^lab-plan-next-3: engine chat missing/.test(x)));
    });
  });

  describe('the space memory repo has a history', { skip: GIT_SKIP }, () => {
    it('space create makes the seeded files the first commit and leaves nothing untracked', () => {
      const r = spaceLib.createSpace('lab', { spacesRoot });
      const mem = r.memoryRepo;
      assert.equal(r.memory.initialized, true);
      assert.equal(r.memory.committed, true);
      assert.equal(commitCount(mem), 1);
      assert.deepEqual(dirtyLines(mem), []);
      const tracked = git(mem, ['ls-files']).stdout.split('\n').filter(Boolean);
      for (const f of ['README.md', 'DOC-AGENT.md', 'DOCUMENTATION-PROCESS.md', '.gitignore', '.aflt-memory.json']) {
        assert.ok(tracked.includes(f), `${f} is tracked`);
      }
    });

    it('without a git identity the space is still created, uncommitted, and the result says why', () => {
      useIdentity(false);
      const r = spaceLib.createSpace('lab', { spacesRoot });
      assert.equal(r.ok, true);
      assert.equal(r.memory.initialized, true);
      assert.equal(r.memory.committed, false);
      assert.equal(r.memory.commit.reason, 'git identity not set');
      assert.equal(commitCount(r.memoryRepo), 0);
      assert.ok(dirtyLines(r.memoryRepo).length >= 5, 'files are kept, untracked');
    });

    it('a memory folder that was already a git repo is never committed to', () => {
      const mem = path.join(tmp, 'mine');
      fs.mkdirSync(mem, { recursive: true });
      assert.equal(spawnSync('git', ['init', '-q'], { cwd: mem }).status, 0);
      const seeded = memory.seedMemoryRepo(mem, { force: true });
      assert.equal(seeded.initialCommit, null);
      assert.equal(commitCount(mem), 0);
    });

    /** The runner's environment: its own home is the space, set the way aflt sets it for children. */
    function runnerEnv(home, extra = {}) {
      process.env.AGENTFLEET_HOME = home;
      process.env.AFLT_HOME_INTERNAL = '1';
      for (const [k, v] of Object.entries(extra)) process.env[k] = v;
      return { ...process.env };
    }

    function stateFor(home) {
      return { name: 'lab', status: 'running', definition: { name: 'lab', project: 'lab', cwd: tmp } };
    }

    it('each loop transition commits exactly the timeline and note it wrote, in the space repo', () => {
      const r = spaceLib.createSpace('lab', { spacesRoot });
      const home = path.join(spacesRoot, 'lab');
      const env = runnerEnv(home);
      const res = loop.recordMemoryTransition(
        stateFor(home),
        { event: 'phase.passed', phaseId: 'm0', summary: 'built it', writeNote: true },
        { env }
      );
      assert.equal(res.committed, true);
      assert.equal(commitCount(r.memoryRepo), 2);
      assert.deepEqual(dirtyLines(r.memoryRepo), []);
      const last = git(r.memoryRepo, ['log', '-1', '--name-only', '--format=%s']).stdout;
      assert.match(last, /^memory: loop lab phase\.passed \(m0\)/);
      assert.match(last, /lab\/_aflt\/loop-timeline\.jsonl/);
      assert.match(last, /lab\/status-notes\/.*loop-phase-passed\.md/);

      loop.recordMemoryTransition(stateFor(home), { event: 'loop.completed', summary: 'done' }, { env });
      assert.equal(commitCount(r.memoryRepo), 3);
      assert.deepEqual(dirtyLines(r.memoryRepo), []);
    });

    it('something else you staged in the repo stays staged and out of the loop commit', () => {
      const r = spaceLib.createSpace('lab', { spacesRoot });
      const home = path.join(spacesRoot, 'lab');
      const env = runnerEnv(home);
      fs.writeFileSync(path.join(r.memoryRepo, 'mine.md'), 'my note\n');
      git(r.memoryRepo, ['add', 'mine.md']);
      loop.recordMemoryTransition(stateFor(home), { event: 'phase.passed', phaseId: 'm0', summary: 's' }, { env });
      const files = git(r.memoryRepo, ['show', '--name-only', '--format=', 'HEAD']).stdout;
      assert.ok(!/mine\.md/.test(files));
      assert.match(git(r.memoryRepo, ['status', '--porcelain']).stdout, /^A\s+mine\.md/m);
    });

    it('a memory repo registered outside the space keeps its own commit policy: nothing is committed', () => {
      spaceLib.createSpace('lab', { spacesRoot });
      const home = path.join(spacesRoot, 'lab');
      const outside = path.join(tmp, 'my-memory');
      memory.seedMemoryRepo(outside);
      const before = commitCount(outside);
      const env = runnerEnv(home, { AFLT_MEMORY_REPO: outside });
      const res = loop.recordMemoryTransition(stateFor(home), { event: 'phase.passed', phaseId: 'm0', summary: 's' }, { env });
      assert.equal(res.committed, false);
      assert.equal(commitCount(outside), before);
      assert.ok(dirtyLines(outside).some((l) => /lab\//.test(l)), 'the loop files are there, uncommitted');
    });

    it('with no git identity a loop transition still writes its files, does not fail, and says so once', () => {
      useIdentity(false);
      const r = spaceLib.createSpace('lab', { spacesRoot });
      const home = path.join(spacesRoot, 'lab');
      const env = runnerEnv(home);
      const lines = [];
      const orig = process.stderr.write;
      process.stderr.write = (chunk, ...rest) => {
        lines.push(String(chunk));
        return true;
      };
      let first;
      try {
        first = loop.recordMemoryTransition(stateFor(home), { event: 'phase.passed', phaseId: 'm0', summary: 's' }, { env });
        loop.recordMemoryTransition(stateFor(home), { event: 'phase.passed', phaseId: 'm1', summary: 's' }, { env });
      } finally {
        process.stderr.write = orig;
      }
      assert.equal(first.skipped, false);
      assert.equal(first.committed, false);
      assert.ok(fs.existsSync(first.timelinePath));
      assert.equal(commitCount(r.memoryRepo), 0);
      const notes = lines.filter((l) => /not committing in the memory repo/.test(l));
      assert.equal(notes.length, 1, 'said once');
      assert.match(notes[0], /user\.name and user\.email are not set/);
    });

    it('the archive of a space with a loop shows a memory repo with commits and nothing uncommitted', { skip: ZIP_SKIP }, () => {
      const r = spaceLib.createSpace('lab', { spacesRoot });
      const home = path.join(spacesRoot, 'lab');
      const env = runnerEnv(home);
      loop.recordMemoryTransition(stateFor(home), { event: 'phase.passed', phaseId: 'm0', summary: 's', writeNote: true }, { env });
      const a = archiveSpace('lab', { out: path.join(tmp, 'zips') });
      assert.equal(a.ok, true, a.error);
      const out = spawnSync('unzip', ['-p', a.zip, 'MANIFEST.json'], { encoding: 'utf8' });
      const manifest = JSON.parse(out.stdout);
      assert.equal(manifest.memoryRepo.git.isRepo, true);
      assert.equal(manifest.memoryRepo.git.hasCommits, true);
      assert.equal(manifest.memoryRepo.git.dirtyCount, 0);
      assert.equal(r.memoryRepo, manifest.memoryRepo.path);
    });
  });
});
