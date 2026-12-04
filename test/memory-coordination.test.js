'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

describe('memory coordination mirror', () => {
  let home;
  let repo;
  let project;
  let prev;

  beforeEach(() => {
    prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_MEMORY_REPO: process.env.AFLT_MEMORY_REPO,
      AFLT_MEMORY_MIRROR: process.env.AFLT_MEMORY_MIRROR,
      AFLT_NOTIFY_URL: process.env.AFLT_NOTIFY_URL,
      AFLT_LOOP_COORDINATION: process.env.AFLT_LOOP_COORDINATION,
    };
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mirror-home-'));
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mirror-repo-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mirror-proj-'));
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    process.env.AFLT_MEMORY_REPO = repo;
    delete process.env.AFLT_MEMORY_MIRROR;
    delete process.env.AFLT_NOTIFY_URL;
    delete process.env.AFLT_LOOP_COORDINATION;
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function mods() {
    for (const name of [
      '../lib/util',
      '../lib/config',
      '../lib/registry',
      '../lib/tasks',
      '../lib/messages',
      '../lib/memory-coordination',
      '../lib/memory',
    ]) {
      delete require.cache[require.resolve(name)];
    }
    return {
      registry: require('../lib/registry'),
      tasks: require('../lib/tasks'),
      messages: require('../lib/messages'),
      memory: require('../lib/memory'),
      mirror: require('../lib/memory-coordination'),
    };
  }

  function seed() {
    const { registry, tasks, messages, memory } = mods();
    memory.initMemoryRepo(repo);
    const a = registry.add({
      title: 'MirrorA',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee4441',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      project: 'demo',
      messaging: true,
    });
    const b = registry.add({
      title: 'MirrorB',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee4442',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      project: 'demo',
      messaging: true,
    });
    const secret = 'sk-supersecretvalue12';
    const sent = messages.postMessage({
      fromSession: a,
      to: b.id,
      text: `ship it token=${secret}`,
      type: 'note',
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    messages.markMessages([sent.message.id], b.id, { complete: false });
    const log = path.join(home, 'messages');
    const names = fs.readdirSync(log).filter((n) => n.endsWith('.jsonl'));
    assert.equal(names.length, 1);
    fs.appendFileSync(
      path.join(log, names[0]),
      JSON.stringify({
        kind: 'msg',
        id: 'm-oldday01',
        ts: '2020-01-02T03:04:05.000Z',
        from: a.id,
        to: b.id,
        type: 'note',
        delivery: 'held',
        text: 'older note password=hunter2secret',
      }) + '\n'
    );
    tasks.addTask({
      title: 'Mirror task',
      body: `password=hunter2secret and ${secret}`,
      scope: 'demo',
      createdBy: a.id,
    });
    return { a, b, secret, memory, registry };
  }

  function msgFiles(dir) {
    const root = path.join(repo, 'demo', '_aflt');
    const out = [];
    for (const kind of ['messages', 'tasks']) {
      const folder = path.join(root, kind);
      if (!fs.existsSync(folder)) continue;
      for (const name of fs.readdirSync(folder)) out.push(path.join(kind, name));
    }
    return out.sort();
  }

  it('sync copies dated message and task logs, redacts, and is idempotent', () => {
    const { secret, memory, registry } = seed();
    const sessions = registry.list({ includeDone: true, includeArchived: true });
    const dry = memory.syncMemory(sessions, { projects: ['demo'], dryRun: true, env: process.env });
    assert.equal(dry.coordinationMirror, false);
    assert.equal(msgFiles().length, 0);

    process.env.AFLT_MEMORY_MIRROR = '1';
    const first = memory.syncMemory(sessions, { projects: ['demo'], env: process.env });
    assert.equal(first.ok, true);
    const names = msgFiles();
    assert.ok(names.some((n) => n.startsWith('messages/') && n.endsWith('.jsonl')));
    assert.ok(names.some((n) => n.startsWith('messages/') && n.endsWith('.md')));
    assert.ok(names.some((n) => n.startsWith('tasks/') && n.endsWith('.jsonl')));
    assert.ok(names.includes(path.join('messages', '2020-01-02.jsonl')));

    const todayJson = fs
      .readdirSync(path.join(repo, 'demo', '_aflt', 'messages'))
      .filter((n) => n.endsWith('.jsonl') && n !== '2020-01-02.jsonl');
    assert.equal(todayJson.length, 1);
    const todayBody = fs.readFileSync(
      path.join(repo, 'demo', '_aflt', 'messages', todayJson[0]),
      'utf8'
    );
    const todayLines = todayBody.trim().split('\n');
    assert.equal(todayLines.length, 1);
    assert.equal(todayBody.includes(secret), false);
    assert.match(todayBody, /\[redacted\]/);
    assert.doesNotMatch(todayBody, /"kind":"read"/);

    const oldMd = fs.readFileSync(path.join(repo, 'demo', '_aflt', 'messages', '2020-01-02.md'), 'utf8');
    assert.equal(oldMd.includes('hunter2secret'), false);
    assert.match(oldMd, /\[redacted\]/);
    assert.match(oldMd, /older note/);

    const taskJson = fs.readdirSync(path.join(repo, 'demo', '_aflt', 'tasks')).find((n) => n.endsWith('.jsonl'));
    const taskBody = fs.readFileSync(path.join(repo, 'demo', '_aflt', 'tasks', taskJson), 'utf8');
    assert.equal(taskBody.includes(secret), false);
    assert.equal(taskBody.includes('hunter2secret'), false);
    assert.match(taskBody, /Mirror task/);

    const snapshot = names.map((n) => fs.readFileSync(path.join(repo, 'demo', '_aflt', n), 'utf8'));
    const second = memory.syncMemory(sessions, { projects: ['demo'], env: process.env });
    const mirrored = (second.projects[0].files || []).filter((f) => /\/messages\/|\/tasks\//.test(f.path));
    assert.ok(mirrored.length >= 4);
    assert.ok(mirrored.every((f) => f.changed === false));
    const again = names.map((n) => fs.readFileSync(path.join(repo, 'demo', '_aflt', n), 'utf8'));
    assert.deepEqual(again, snapshot);
    assert.equal(fs.readFileSync(path.join(repo, 'demo', '_aflt', 'messages', todayJson[0]), 'utf8').trim().split('\n').length, 1);
  });

  it('memory.mirrorCoordination true, env off, and AFLT_MEMORY_MIRROR override', () => {
    const { memory, registry } = seed();
    fs.writeFileSync(
      path.join(home, 'config.json'),
      JSON.stringify({ memoryRepo: repo, memory: { mirrorCoordination: true } }) + '\n'
    );
    delete process.env.AFLT_MEMORY_REPO;
    delete process.env.AFLT_MEMORY_MIRROR;
    const sessions = registry.list({ includeDone: true, includeArchived: true });
    const on = memory.syncMemory(sessions, { projects: ['demo'], env: process.env });
    assert.equal(on.coordinationMirror, true);
    assert.ok(msgFiles().length > 0);

    fs.rmSync(path.join(repo, 'demo', '_aflt', 'messages'), { recursive: true, force: true });
    fs.rmSync(path.join(repo, 'demo', '_aflt', 'tasks'), { recursive: true, force: true });
    process.env.AFLT_MEMORY_MIRROR = '1';
    const forced = memory.syncMemory(sessions, { projects: ['demo'], env: process.env });
    assert.equal(forced.coordinationMirror, true);
    assert.ok(msgFiles().length > 0);

    fs.rmSync(path.join(repo, 'demo', '_aflt', 'messages'), { recursive: true, force: true });
    fs.rmSync(path.join(repo, 'demo', '_aflt', 'tasks'), { recursive: true, force: true });
    process.env.AFLT_MEMORY_MIRROR = '0';
    memory.syncMemory(sessions, { projects: ['demo'], env: process.env });
    assert.equal(msgFiles().length, 0);
  });
});
