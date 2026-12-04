'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

describe('shared task list and handoffs', () => {
  let home;
  let project;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-task-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-task-proj-'));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  });

  function afEnv(extra = {}) {
    return {
      ...process.env,
      AGENTFLEET_HOME: home,
      HOME: home,
      AGENTFLEET_SESSION: '',
      AGENTFLEET_ID: '',
      AGENTFLEET_MASTER: '',
      AGENTFLEET_PARENT: '',
      ...extra,
    };
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      env: afEnv(extraEnv),
    });
  }

  function loadRegistry() {
    delete require.cache[require.resolve('../lib/util')];
    delete require.cache[require.resolve('../lib/registry')];
    process.env.AGENTFLEET_HOME = home;
    return require('../lib/registry');
  }

  function seed() {
    const registry = loadRegistry();
    const master = registry.add({
      title: 'TaskMaster',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0101',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      project: 'demo',
      messaging: true,
    });
    const w1 = registry.add({
      title: 'TaskW1',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0102',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: master.id,
      project: 'demo',
      messaging: true,
      agentRole: 'builder',
    });
    const w2 = registry.add({
      title: 'TaskW2',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0103',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: master.id,
      project: 'demo',
      messaging: true,
      agentRole: 'reviewer',
    });
    return { master, w1, w2 };
  }

  it('add, list, show, update, claim, and done fold an append-only log', () => {
    const { w1, w2 } = seed();
    const added = af([
      'task', 'add', 'Write the parser',
      '--body', 'Cover empty input',
      '--link', 'docs/spec.md',
      '--as', w1.id,
      '--json',
    ]);
    assert.equal(added.status, 0, added.stderr);
    const task = JSON.parse(added.stdout).task;
    assert.equal(task.status, 'open');
    assert.equal(task.scope, 'demo');
    assert.equal(task.createdBy, w1.id);
    assert.equal(task.owner, null);
    assert.deepEqual(task.links, ['docs/spec.md']);
    assert.equal(task.history.length, 1);
    assert.equal(task.history[0].event, 'add');

    const log = path.join(home, 'tasks', 'demo.jsonl');
    const lines1 = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines1.length, 1);

    const updated = af([
      'task', 'update', task.id,
      '--status', 'in_progress',
      '--body', 'Started',
      '--as', w1.id,
      '--json',
    ]);
    assert.equal(updated.status, 0, updated.stderr);
    assert.equal(JSON.parse(updated.stdout).task.status, 'in_progress');
    assert.equal(JSON.parse(updated.stdout).task.body, 'Started');
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 2);

    const claimed = af(['task', 'claim', task.id, '--as', w2.id, '--force', '--json']);
    assert.equal(claimed.status, 0, claimed.stderr);
    assert.equal(JSON.parse(claimed.stdout).task.owner, w2.id);
    assert.equal(JSON.parse(claimed.stdout).task.status, 'claimed');

    const again = af(['task', 'claim', task.id, '--as', w2.id, '--json']);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(JSON.parse(again.stdout).unchanged, true);
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 3);

    const refused = af(['task', 'claim', task.id, '--as', w1.id]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /owned by/);

    const listed = af(['task', 'list', '--status', 'claimed', '--json']);
    assert.equal(listed.status, 0, listed.stderr);
    const rows = JSON.parse(listed.stdout).tasks;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, task.id);
    assert.ok(rows[0].history.length >= 3);

    const shown = af(['task', 'show', task.id]);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, new RegExp(`id: ${task.id}`));
    assert.match(shown.stdout, /history:/);
    assert.match(shown.stdout, /claim/);

    const done = af(['task', 'done', task.id, '--as', w2.id, '--json']);
    assert.equal(done.status, 0, done.stderr);
    assert.equal(JSON.parse(done.stdout).task.status, 'done');

    const doneAgain = af(['task', 'done', task.id, '--as', w2.id, '--json']);
    assert.equal(JSON.parse(doneAgain.stdout).unchanged, true);

    const closed = af(['task', 'update', task.id, '--title', 'nope', '--as', w2.id]);
    assert.equal(closed.status, 1);
    assert.match(closed.stderr, /cannot update/);

    const openOnly = af(['task', 'list', '--status', 'open', '--json']);
    assert.deepEqual(JSON.parse(openOnly.stdout).tasks, []);
  });

  it('dry-run writes no task log and a missing actor cannot claim', () => {
    const { w1 } = seed();
    const dry = af(['task', 'add', 'Preview', '--as', w1.id, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).dryRun, true);
    assert.equal(fs.existsSync(path.join(home, 'tasks')), false);

    const added = af(['task', 'add', 'Real', '--scope', 'fleet', '--json']);
    assert.equal(added.status, 0, added.stderr);
    const id = JSON.parse(added.stdout).task.id;
    assert.equal(JSON.parse(added.stdout).task.scope, 'fleet');
    const claim = af(['task', 'claim', id]);
    assert.equal(claim.status, 1);
    assert.match(claim.stderr, /acting session/);
  });

  it('messages without a type stay notes and do not touch tasks', () => {
    const { master, w1 } = seed();
    const added = af(['task', 'add', 'Stay open', '--as', w1.id, '--json']);
    const id = JSON.parse(added.stdout).task.id;
    const before = fs.readFileSync(path.join(home, 'tasks', 'demo.jsonl'), 'utf8');
    const sent = af(['msg', master.title, 'plain note', '--from', w1.id, '--json']);
    assert.equal(sent.status, 0, sent.stderr);
    const msg = JSON.parse(sent.stdout).message;
    assert.equal(msg.type, 'note');
    assert.equal(msg.taskId, undefined);
    assert.equal(fs.readFileSync(path.join(home, 'tasks', 'demo.jsonl'), 'utf8'), before);
    assert.equal(JSON.parse(sent.stdout).task, null);
  });

  it('handoff moves ownership; other coordination types record status', () => {
    const { master, w1, w2 } = seed();
    const added = af(['task', 'add', 'Hand me the diff', '--as', w1.id, '--json']);
    const id = JSON.parse(added.stdout).task.id;

    const hand = af([
      'msg', w2.title, 'yours now',
      '--type', 'handoff',
      '--task', id,
      '--from', w1.id,
      '--json',
    ]);
    assert.equal(hand.status, 0, hand.stderr);
    const body = JSON.parse(hand.stdout);
    assert.equal(body.message.type, 'handoff');
    assert.equal(body.message.taskId, id);
    assert.equal(body.task.owner, w2.id);
    assert.equal(body.task.status, 'claimed');
    assert.equal(body.task.history.at(-1).event, 'handoff');
    assert.equal(body.task.history.at(-1).messageId, body.message.id);

    const blocked = af([
      'msg', master.title, 'need a decision',
      '--type', 'blocked',
      '--task', id,
      '--from', w2.id,
      '--json',
    ]);
    assert.equal(blocked.status, 0, blocked.stderr);
    assert.equal(JSON.parse(blocked.stdout).task.status, 'blocked');

    const review = af([
      'msg', w1.title, 'please review',
      '--type', 'review_request',
      '--task', id,
      '--from', w2.id,
      '--json',
    ]);
    assert.equal(review.status, 0, review.stderr);
    assert.equal(JSON.parse(review.stdout).task.status, 'review');

    const progress = af([
      'msg', master.title, 'still on the parser',
      '--type', 'status',
      '--task', id,
      '--from', w2.id,
      '--json',
    ]);
    assert.equal(progress.status, 0, progress.stderr);
    const afterStatus = JSON.parse(progress.stdout).task;
    assert.equal(afterStatus.status, 'review');
    assert.equal(afterStatus.history.at(-1).event, 'status');
    assert.match(afterStatus.history.at(-1).text, /parser/);

    const finished = af([
      'msg', master.title, 'shipped',
      '--type', 'done',
      '--task', id,
      '--from', w2.id,
      '--json',
    ]);
    assert.equal(finished.status, 0, finished.stderr);
    assert.equal(JSON.parse(finished.stdout).task.status, 'done');

    const broadcast = af([
      'task', 'add', 'Another', '--as', w1.id, '--json',
    ]);
    const id2 = JSON.parse(broadcast.stdout).task.id;
    const bad = af([
      'msg', 'all-siblings', 'nope',
      '--type', 'handoff',
      '--task', id2,
      '--from', master.id,
    ]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /one session/);
    const still = af(['task', 'show', id2, '--json']);
    assert.equal(JSON.parse(still.stdout).task.status, 'open');
    assert.equal(JSON.parse(still.stdout).task.owner, null);
  });

  it('dry-run handoff writes neither the message nor the task event', () => {
    const { w1, w2 } = seed();
    const added = af(['task', 'add', 'Keep', '--as', w1.id, '--json']);
    const id = JSON.parse(added.stdout).task.id;
    const beforeTask = fs.readFileSync(path.join(home, 'tasks', 'demo.jsonl'), 'utf8');
    const dry = af([
      'msg', w2.title, 'would hand off',
      '--type', 'handoff',
      '--task', id,
      '--from', w1.id,
      '--dry-run',
      '--json',
    ]);
    assert.equal(dry.status, 0, dry.stderr);
    const body = JSON.parse(dry.stdout);
    assert.equal(body.dryRun, true);
    assert.equal(body.task.status, 'claimed');
    assert.equal(body.task.owner, w2.id);
    assert.equal(fs.readFileSync(path.join(home, 'tasks', 'demo.jsonl'), 'utf8'), beforeTask);
    assert.equal(fs.existsSync(path.join(home, 'messages')), false);
  });

  it('MCP task tools add, list, and claim', async () => {
    const { w1, w2 } = seed();
    const proc = spawn(process.execPath, [afJs, 'mcp'], {
      env: afEnv({ AGENTFLEET_SESSION: w1.id }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout = [];
    proc.stdout.on('data', (d) => stdout.push(d.toString()));
    let cursor = 0;
    function rpc(id, method, params) {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mcp timeout')), 5000);
        const tick = () => {
          const text = stdout.join('');
          const lines = text.split('\n').filter(Boolean);
          while (cursor < lines.length) {
            const line = lines[cursor++];
            try {
              const msg = JSON.parse(line);
              if (msg.id === id) {
                clearTimeout(timer);
                resolve(msg);
                return;
              }
            } catch (_) {
              /* ignore */
            }
          }
          setTimeout(tick, 15);
        };
        tick();
      });
    }
    try {
      await rpc(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      const added = await rpc(2, 'tools/call', {
        name: 'task_add',
        arguments: { title: 'From MCP', body: 'body', scope: 'demo' },
      });
      assert.equal(added.result.isError, undefined);
      const task = JSON.parse(added.result.content[0].text).task;
      assert.equal(task.createdBy, w1.id);
      assert.equal(task.status, 'open');

      const listed = await rpc(3, 'tools/call', {
        name: 'task_list',
        arguments: { scope: 'demo', status: 'open' },
      });
      const rows = JSON.parse(listed.result.content[0].text).tasks;
      assert.equal(rows.length, 1);

      proc.kill();
    } finally {
      if (!proc.killed) proc.kill();
    }

    const proc2 = spawn(process.execPath, [afJs, 'mcp'], {
      env: afEnv({ AGENTFLEET_SESSION: w2.id }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout2 = [];
    proc2.stdout.on('data', (d) => stdout2.push(d.toString()));
    let cursor2 = 0;
    function rpc2(id, method, params) {
      proc2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mcp timeout')), 5000);
        const tick = () => {
          const lines = stdout2.join('').split('\n').filter(Boolean);
          while (cursor2 < lines.length) {
            try {
              const msg = JSON.parse(lines[cursor2++]);
              if (msg.id === id) {
                clearTimeout(timer);
                resolve(msg);
                return;
              }
            } catch (_) {
              /* ignore */
            }
          }
          setTimeout(tick, 15);
        };
        tick();
      });
    }
    try {
      await rpc2(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {} });
      const show = af(['task', 'list', '--json']);
      const id = JSON.parse(show.stdout).tasks[0].id;
      const claimed = await rpc2(2, 'tools/call', {
        name: 'task_claim',
        arguments: { id },
      });
      assert.ok(!claimed.result.isError, JSON.stringify(claimed.result));
      assert.equal(JSON.parse(claimed.result.content[0].text).task.owner, w2.id);
      const posted = await rpc2(3, 'tools/call', {
        name: 'post_message',
        arguments: {
          to: w1.title,
          text: 'back to you',
          type: 'handoff',
          task_id: id,
        },
      });
      assert.ok(!posted.result.isError, JSON.stringify(posted.result));
      const handed = JSON.parse(posted.result.content[0].text);
      assert.equal(handed.message.type, 'handoff');
      assert.equal(handed.task.owner, w1.id);
    } finally {
      proc2.kill();
    }
  });

  it('concurrent claim lets exactly one session win', async () => {
    const { w1, w2 } = seed();
    const added = af(['task', 'add', 'Race', '--scope', 'fleet', '--json']);
    assert.equal(added.status, 0, added.stderr);
    const id = JSON.parse(added.stdout).task.id;

    function runClaim(as) {
      return new Promise((resolve) => {
        const child = spawn(process.execPath, [afJs, 'task', 'claim', id, '--as', as, '--json'], {
          env: afEnv({ AGENTFLEET_SESSION: as }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => {
          stdout += d;
        });
        child.stderr.on('data', (d) => {
          stderr += d;
        });
        child.on('close', (status) => resolve({ status, stdout, stderr }));
      });
    }

    const [r1, r2] = await Promise.all([runClaim(w1.id), runClaim(w2.id)]);
    const results = [r1, r2];
    const wins = results.filter((r) => r.status === 0);
    const fails = results.filter((r) => r.status !== 0);
    assert.equal(wins.length, 1, results.map((r) => r.stderr).join('\n'));
    assert.equal(fails.length, 1);
    assert.match(fails[0].stderr + fails[0].stdout, /owned by|NOT_OWNER/i);
    const winner = JSON.parse(wins[0].stdout).task.owner;
    assert.ok(winner === w1.id || winner === w2.id);
    const shown = af(['task', 'show', id, '--json']);
    assert.equal(JSON.parse(shown.stdout).task.owner, winner);
  });

  it('task update enforces done and owner sender rules', () => {
    const { w1, w2 } = seed();
    const added = af(['task', 'add', 'UpdGuard', '--as', w1.id, '--json']);
    const id = JSON.parse(added.stdout).task.id;
    assert.equal(af(['task', 'claim', id, '--as', w1.id, '--json']).status, 0);

    const stealDone = af(['task', 'update', id, '--status', 'done', '--as', w2.id]);
    assert.equal(stealDone.status, 1);
    assert.match(stealDone.stderr, /not allowed/i);

    const stealOwner = af(['task', 'update', id, '--owner', w2.id, '--as', w2.id]);
    assert.equal(stealOwner.status, 1);
    assert.match(stealOwner.stderr, /not allowed/i);

    const ownerHandoff = af(['task', 'update', id, '--owner', w2.id, '--as', w1.id, '--json']);
    assert.equal(ownerHandoff.status, 0, ownerHandoff.stderr);
    assert.equal(JSON.parse(ownerHandoff.stdout).task.owner, w2.id);

    const open = af(['task', 'add', 'Open claim', '--as', w1.id, '--json']);
    const openId = JSON.parse(open.stdout).task.id;
    const selfClaim = af(['task', 'update', openId, '--owner', w2.id, '--as', w2.id, '--json']);
    assert.equal(selfClaim.status, 0, selfClaim.stderr);
    assert.equal(JSON.parse(selfClaim.stdout).task.owner, w2.id);

    const added2 = af(['task', 'add', 'DoneGuard', '--as', w1.id, '--json']);
    const id2 = JSON.parse(added2.stdout).task.id;
    assert.equal(af(['task', 'claim', id2, '--as', w1.id, '--json']).status, 0);
    const ownerDone = af(['task', 'update', id2, '--status', 'done', '--as', w1.id, '--json']);
    assert.equal(ownerDone.status, 0, ownerDone.stderr);
    assert.equal(JSON.parse(ownerDone.stdout).task.status, 'done');

    const added3 = af(['task', 'add', 'HumanDone', '--as', w1.id, '--json']);
    const id3 = JSON.parse(added3.stdout).task.id;
    assert.equal(af(['task', 'claim', id3, '--as', w1.id, '--json']).status, 0);
    const humanDone = af(['task', 'update', id3, '--status', 'done', '--json']);
    assert.equal(humanDone.status, 0, humanDone.stderr);
    assert.equal(JSON.parse(humanDone.stdout).task.status, 'done');
  });

  it('handoff and done refuse senders that are not owner, creator, or team master', () => {
    const { master, w1, w2 } = seed();
    const added = af(['task', 'add', 'Guarded', '--as', w1.id, '--json']);
    const id = JSON.parse(added.stdout).task.id;
    const claim = af(['task', 'claim', id, '--as', w1.id, '--json']);
    assert.equal(claim.status, 0, claim.stderr);

    const stealHandoff = af([
      'msg', w1.title, 'not yours',
      '--type', 'handoff',
      '--task', id,
      '--from', w2.id,
    ]);
    assert.equal(stealHandoff.status, 1);
    assert.match(stealHandoff.stderr, /not allowed/i);

    const stealDone = af(['msg', master.title, 'nope', '--type', 'done', '--task', id, '--from', w2.id]);
    assert.equal(stealDone.status, 1);
    assert.match(stealDone.stderr, /not allowed/i);

    const masterHandoff = af([
      'msg', w2.title, 'delegating',
      '--type', 'handoff',
      '--task', id,
      '--from', master.id,
      '--json',
    ]);
    assert.equal(masterHandoff.status, 0, masterHandoff.stderr);
    assert.equal(JSON.parse(masterHandoff.stdout).task.owner, w2.id);

    const humanDone = af(['task', 'done', id, '--json']);
    assert.equal(humanDone.status, 0, humanDone.stderr);
    assert.equal(JSON.parse(humanDone.stdout).task.status, 'done');
  });

  it('task write commands require messaging when an acting session is set', () => {
    const registry = loadRegistry();
    const muted = registry.add({
      title: 'Muted',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0199',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      project: 'demo',
      messaging: false,
    });
    const blocked = af(['task', 'add', 'No msg', '--as', muted.id]);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /messaging/i);
  });
});
