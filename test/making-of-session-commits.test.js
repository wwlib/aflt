'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function git(cwd, args, extraEnv = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...extraEnv,
    },
  });
}

function commitAt(repo, msg, iso) {
  fs.writeFileSync(path.join(repo, 'track.txt'), `${msg}\n${Date.now()}\n`, { flag: 'a' });
  git(repo, ['add', 'track.txt']);
  const dateEnv = {
    GIT_AUTHOR_DATE: iso,
    GIT_COMMITTER_DATE: iso,
  };
  git(repo, ['commit', '-q', '-m', msg], dateEnv);
  return git(repo, ['rev-parse', 'HEAD']).trim();
}

function clearMods() {
  for (const m of ['../lib/util', '../lib/registry', '../lib/making-of']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

describe('session making-of commits', () => {
  let home;
  let repo;
  const saved = {};

  beforeEach(() => {
    for (const k of ['AGENTFLEET_HOME', 'HOME', 'AFLT_SPACE']) saved[k] = process.env[k];
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mo-sess-'));
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mo-sess-repo-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    delete process.env.AFLT_SPACE;
    clearMods();
  });

  afterEach(() => {
    clearMods();
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    for (const d of [home, repo]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    }
  });

  it('collectCommits with since/until returns only commits inside the window', () => {
    git(repo, ['init', '-q']);
    commitAt(repo, 'ancient', '2020-01-01T12:00:00Z');
    commitAt(repo, 'inside', '2026-06-15T14:00:00Z');
    commitAt(repo, 'outside', '2027-01-01T12:00:00Z');
    const mo = require('../lib/making-of');
    const inside = mo.collectCommits(repo, [], {
      since: '2026-06-01T00:00:00.000Z',
      until: '2026-12-31T23:59:59.000Z',
      withDiffs: false,
    });
    assert.equal(inside.scope, 'window');
    assert.equal(inside.omittedCommits, 0);
    assert.deepEqual(
      inside.commits.map((c) => c.subject),
      ['inside']
    );
    const empty = mo.collectCommits(repo, [], {
      since: '2018-01-01T00:00:00.000Z',
      until: '2018-12-31T23:59:59.000Z',
      withDiffs: false,
    });
    assert.equal(empty.commits.length, 0);
    assert.equal(empty.omittedCommits, 0);
    assert.equal(empty.scope, 'window');
  });

  it('collectSession with baseSha lists only commits after session start', () => {
    git(repo, ['init', '-q']);
    for (let i = 1; i <= 3; i++) commitAt(repo, `old ${i}`, `2020-01-0${i}T12:00:00Z`);
    const baseSha = commitAt(repo, 'session base', '2026-06-01T12:00:00Z');
    commitAt(repo, 'during 1', '2026-06-02T12:00:00Z');
    commitAt(repo, 'during 2', '2026-06-03T12:00:00Z');
    const sessionId = 'sess-base-sha01';
    fs.mkdirSync(path.join(home, 'runs', sessionId), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sessionId, 'turns.jsonl'),
      JSON.stringify({
        v: 1,
        sessionId,
        engine: 'cursor',
        at: '2026-06-02T10:00:00.000Z',
        prompt: 'hi',
        reply: 'ok',
      }) + '\n'
    );
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: sessionId,
            title: 'work',
            chatId: '00000000-0000-4000-8000-000000000001',
            cwd: repo,
            engine: 'cursor',
            status: 'done',
            created: '2026-06-01T12:00:05.000Z',
            lastUsed: '2026-06-03T12:05:00.000Z',
            baseSha,
          },
        ],
      })
    );
    const mo = require('../lib/making-of');
    const data = mo.collectSession(sessionId, { fleetHome: home, withDiffs: false });
    assert.equal(data.repo.scope, 'base');
    assert.match(data.repo.commitsScopeNote, /during this session/);
    assert.deepEqual(
      data.commits.map((c) => c.subject),
      ['during 1', 'during 2']
    );
  });

  it('collectSession without baseSha uses the session time window', () => {
    git(repo, ['init', '-q']);
    commitAt(repo, 'way before', '2019-01-01T12:00:00Z');
    const inWindow = commitAt(repo, 'in window', '2026-08-10T15:00:00Z');
    commitAt(repo, 'after window', '2030-01-01T12:00:00Z');
    const sessionId = 'sess-window01';
    fs.mkdirSync(path.join(home, 'runs', sessionId), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'runs', sessionId, 'turns.jsonl'),
      JSON.stringify({
        v: 1,
        sessionId,
        engine: 'cursor',
        at: '2026-08-10T14:55:00.000Z',
        prompt: 'go',
        reply: 'done',
      }) + '\n'
    );
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: sessionId,
            title: 'legacy',
            chatId: '00000000-0000-4000-8000-000000000002',
            cwd: repo,
            engine: 'cursor',
            status: 'done',
            created: '2026-08-10T14:50:00.000Z',
            lastUsed: '2026-08-10T15:05:00.000Z',
          },
        ],
      })
    );
    const mo = require('../lib/making-of');
    const data = mo.collectSession(sessionId, { fleetHome: home, withDiffs: false });
    assert.equal(data.repo.scope, 'window');
    assert.equal(data.commits.length, 1);
    assert.equal(data.commits[0].sha, inWindow);
    assert.match(data.repo.commitsScopeNote, /time window/);
    assert.ok(data.commits.length < 200);
  });

  it('collectSession falls back to the time window when baseSha no longer resolves', () => {
    git(repo, ['init', '-q']);
    commitAt(repo, 'way before', '2019-01-01T12:00:00Z');
    const inWindow = commitAt(repo, 'in window', '2026-09-10T15:00:00Z');
    const sessionId = 'sess-lostbase01';
    fs.mkdirSync(path.join(home, 'runs', sessionId), { recursive: true });
    fs.writeFileSync(
      path.join(home, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          {
            id: sessionId,
            title: 'rebased away',
            chatId: '00000000-0000-4000-8000-000000000003',
            cwd: repo,
            engine: 'cursor',
            status: 'done',
            created: '2026-09-10T14:50:00.000Z',
            lastUsed: '2026-09-10T15:05:00.000Z',
            baseSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
          },
        ],
      })
    );
    const mo = require('../lib/making-of');
    const data = mo.collectSession(sessionId, { fleetHome: home, withDiffs: false });
    assert.deepEqual(
      data.commits.map((c) => c.sha),
      [inWindow]
    );
  });
});

describe('baseSha registry and gitHeadSha', () => {
  let home;
  let repo;
  const saved = {};

  beforeEach(() => {
    for (const k of ['AGENTFLEET_HOME', 'HOME', 'AFLT_SPACE']) saved[k] = process.env[k];
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-basesha-'));
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-basesha-repo-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    delete process.env.AFLT_SPACE;
    clearMods();
  });

  afterEach(() => {
    clearMods();
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    for (const d of [home, repo]) fs.rmSync(d, { recursive: true, force: true });
  });

  it('normalizeEntry keeps a valid baseSha and drops invalid', () => {
    const registry = require('../lib/registry');
    const good = registry.add({
      title: 't',
      chatId: '00000000-0000-4000-8000-000000000099',
      cwd: repo,
      baseSha: 'Abcdef1',
    });
    assert.equal(good.baseSha, 'abcdef1');
    registry.update(good.id, { baseSha: 'not-a-sha' });
    const reread = registry.findExact(good.id);
    assert.equal(reread.baseSha, null);
  });

  it('gitHeadSha returns null for non-repo and HEAD for git repo', () => {
    const util = require('../lib/util');
    const norepo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nogit-'));
    try {
      assert.equal(util.gitHeadSha(norepo), null);
    } finally {
      fs.rmSync(norepo, { recursive: true, force: true });
    }
    git(repo, ['init', '-q']);
    fs.writeFileSync(path.join(repo, 'f'), 'x\n');
    git(repo, ['add', 'f']);
    git(repo, ['commit', '-q', '-m', 'init']);
    const sha = git(repo, ['rev-parse', 'HEAD']).trim();
    assert.equal(util.gitHeadSha(repo), sha);
  });

  it('aflt new/run --dry-run in a git repo do not fail and new includes baseSha', () => {
    git(repo, ['init', '-q']);
    fs.writeFileSync(path.join(repo, 'f'), 'x\n');
    git(repo, ['add', 'f']);
    git(repo, ['commit', '-q', '-m', 'init']);
    const expectedSha = git(repo, ['rev-parse', 'HEAD']).trim();
    const fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-cli-fleet-'));
    try {
      fs.mkdirSync(path.join(fleet, '.agentfleet', 'spaces', 'lab'), { recursive: true });
      fs.writeFileSync(path.join(fleet, '.agentfleet', 'spaces', 'lab', 'config.json'), '{}\n');
      const env = {
        ...process.env,
        HOME: fleet,
        AGENTFLEET_CURSOR_BIN: 'cursor-agent',
        AGENTFLEET_TEST_HERMETIC: '1',
      };
      delete env.AGENTFLEET_HOME;
      const runDry = spawnSync(
        process.execPath,
        [
          afJs,
          '--space',
          'lab',
          'run',
          'dry-base',
          '--prompt',
          'pong',
          '--cwd',
          repo,
          '--dry-run',
          '--engine',
          'cursor',
        ],
        { encoding: 'utf8', env }
      );
      assert.equal(runDry.status, 0, runDry.stderr + runDry.stdout);
      const newDry = spawnSync(
        process.execPath,
        [afJs, '--space', 'lab', 'new', 'dry-new', '--cwd', repo, '--dry-run', '--engine', 'cursor'],
        { encoding: 'utf8', env }
      );
      assert.equal(newDry.status, 0, newDry.stderr + newDry.stdout);
      assert.match(newDry.stderr, /baseSha/);
      assert.match(newDry.stderr, new RegExp(expectedSha.slice(0, 7), 'i'));
      assert.ok(!fs.existsSync(path.join(fleet, '.agentfleet', 'spaces', 'lab', 'sessions.json')));
    } finally {
      fs.rmSync(fleet, { recursive: true, force: true });
    }
  });
});