'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

describe('task-scoped messaging', () => {
  let home;
  let project;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-msg-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'af-msg-proj-'));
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
      // Do not inherit identity from the developer shell.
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
    delete require.cache[require.resolve('../lib/orchestrate')];
    delete require.cache[require.resolve('../lib/messages')];
    delete require.cache[require.resolve('../lib/registry')];
    process.env.AGENTFLEET_HOME = home;
    return require('../lib/registry');
  }

  function seedTeam({ messaging = true, otherTeam = false } = {}) {
    const registry = loadRegistry();
    const master = registry.add({
      title: 'MsgMaster',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      messaging: messaging === null ? null : messaging,
    });
    const w1 = registry.add({
      title: 'MsgMaster-w1',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: master.id,
      messaging: messaging === null ? null : messaging,
    });
    const w2 = registry.add({
      title: 'MsgMaster-w2',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0003',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: master.id,
      messaging: messaging === null ? null : messaging,
    });
    let outsider = null;
    let otherMaster = null;
    if (otherTeam) {
      const m2 = registry.add({
        title: 'OtherMaster',
        chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0099',
        cwd: project,
        engine: 'cursor',
        status: 'active',
        role: 'master',
        messaging: true,
      });
      otherMaster = m2;
      outsider = registry.add({
        title: 'OtherMaster-w1',
        chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0098',
        cwd: project,
        engine: 'cursor',
        status: 'active',
        role: 'worker',
        parent: m2.id,
        messaging: true,
      });
    }
    const lone = registry.add({
      title: 'LoneSession',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0044',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: messaging === null ? null : messaging,
    });
    return { master, w1, w2, outsider, lone, otherMaster };
  }

  it('default-off: msg/inbox refuse until enabled', () => {
    const { master, w1 } = seedTeam({ messaging: null });
    const r = af(['msg', 'master', 'hello'], { AGENTFLEET_SESSION: w1.id });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /messaging not enabled/);

    const inbox = af(['inbox'], { AGENTFLEET_SESSION: w1.id });
    assert.equal(inbox.status, 1, inbox.stderr);
    assert.match(inbox.stderr, /messaging not enabled/);

    // Human viewing master log is allowed
    const view = af(['inbox', master.title]);
    assert.equal(view.status, 0, view.stderr);
  });

  it('per-session enable/disable and --json/--dry-run', () => {
    const { master } = seedTeam({ messaging: null });
    const dry = af(['msg', 'enable', master.title, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    const dryBody = JSON.parse(dry.stdout);
    assert.equal(dryBody.dryRun, true);
    assert.equal(dryBody.messaging, true);
    const reg1 = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    assert.equal(reg1.sessions.find((s) => s.id === master.id).messaging, null);

    const en = af(['msg', 'enable', master.title, '--json']);
    assert.equal(en.status, 0, en.stderr);
    assert.equal(JSON.parse(en.stdout).messaging, true);

    const dis = af(['msg', 'disable', master.title]);
    assert.equal(dis.status, 0, dis.stderr);
    const reg2 = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    assert.equal(reg2.sessions.find((s) => s.id === master.id).messaging, false);
  });

  it('project .agentfleet.json opt-in including ancestor; explicit false overrides', () => {
    const nested = path.join(project, 'apps', 'web');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(project, '.agentfleet.json'), JSON.stringify({ messaging: true }));
    const registry = loadRegistry();
    const master = registry.add({
      title: 'ProjMaster',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0101',
      cwd: nested,
      engine: 'cursor',
      role: 'master',
      status: 'active',
      messaging: null,
    });
    const w = registry.add({
      title: 'ProjMaster-w1',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0102',
      cwd: nested,
      engine: 'cursor',
      role: 'worker',
      parent: master.id,
      status: 'active',
      messaging: null,
    });
    const ok = af(['msg', 'master', 'from project'], { AGENTFLEET_SESSION: w.id });
    assert.equal(ok.status, 0, ok.stderr);

    registry.update(w.id, { messaging: false });
    const blocked = af(['msg', 'master', 'nope'], { AGENTFLEET_SESSION: w.id });
    assert.equal(blocked.status, 1, blocked.stderr);
    assert.match(blocked.stderr, /messaging not enabled/);
  });

  it('master direct sends use dm logs for lone sessions and other masters', () => {
    const { master, lone, otherMaster } = seedTeam({ messaging: true, otherTeam: true });
    assert.ok(otherMaster);

    const toLone = af(['msg', lone.title, 'hello lone', '--from', master.id, '--json']);
    assert.equal(toLone.status, 0, toLone.stderr);
    const loneBody = JSON.parse(toLone.stdout);
    assert.equal(loneBody.message.scope, 'dm');
    assert.ok(loneBody.message.team.startsWith('dm__'));

    const loneInbox = af(['inbox', '--json', '--unread'], { AGENTFLEET_SESSION: lone.id });
    assert.equal(loneInbox.status, 0, loneInbox.stderr);
    assert.ok(
      JSON.parse(loneInbox.stdout).messages.some((m) => m.id === loneBody.message.id)
    );

    const toOther = af(['msg', otherMaster.title, 'hello master', '--from', master.id, '--json']);
    assert.equal(toOther.status, 0, toOther.stderr);
    const otherBody = JSON.parse(toOther.stdout);
    assert.equal(otherBody.message.scope, 'dm');
    assert.ok(otherBody.message.team.startsWith('dm__'));

    const otherInbox = af(['inbox', '--json', '--unread'], {
      AGENTFLEET_SESSION: otherMaster.id,
    });
    assert.equal(otherInbox.status, 0, otherInbox.stderr);
    assert.ok(
      JSON.parse(otherInbox.stdout).messages.some((m) => m.id === otherBody.message.id)
    );
  });

  it('sibling ok; cross-team DM ok when both opted in; master alias still needs a team', () => {
    const { master, w1, w2, outsider, lone } = seedTeam({ messaging: true, otherTeam: true });
    const ok = af(['msg', w2.title, 'hi sib', '--from', w1.id, '--json']);
    assert.equal(ok.status, 0, ok.stderr);
    const body = JSON.parse(ok.stdout);
    assert.equal(body.ok, true);
    assert.ok(body.message.id.startsWith('m-'));
    assert.equal(body.message.to, w2.id);
    assert.equal(body.message.scope, 'team');

    const cross = af(['msg', outsider.title, 'cross hi', '--from', w1.id, '--json']);
    assert.equal(cross.status, 0, cross.stderr);
    const cbody = JSON.parse(cross.stdout);
    assert.equal(cbody.message.scope, 'dm');
    assert.equal(cbody.message.to, outsider.id);

    const outInbox = af(['inbox', '--json', '--unread'], { AGENTFLEET_SESSION: outsider.id });
    assert.equal(outInbox.status, 0, outInbox.stderr);
    assert.ok(JSON.parse(outInbox.stdout).messages.some((m) => m.id === cbody.message.id));

    // Lone (no team) can DM a messaging-enabled session by exact title/id.
    const loneDm = af(['msg', master.title, 'from lone', '--from', lone.id, '--json']);
    assert.equal(loneDm.status, 0, loneDm.stderr);
    assert.equal(JSON.parse(loneDm.stdout).message.scope, 'dm');

    // Team aliases still require a team.
    const alias = af(['msg', 'master', 'nope', '--from', lone.id]);
    assert.equal(alias.status, 1, alias.stderr);
    assert.match(alias.stderr, /no team|master alias/);
  });

  it('exact id or unique exact title only; ambiguous title rejected', () => {
    const registry = loadRegistry();
    const a = registry.add({
      title: 'SameTitle',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0a01',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: true,
    });
    const b = registry.add({
      title: 'SameTitle',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0a02',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: true,
    });
    const amb = af(['msg', 'SameTitle', 'x', '--from', a.id]);
    assert.equal(amb.status, 1, amb.stderr);
    assert.match(amb.stderr, /ambiguous/);

    const byId = af(['msg', b.id, 'ok', '--from', a.id, '--json']);
    assert.equal(byId.status, 0, byId.stderr);
    assert.equal(JSON.parse(byId.stdout).message.to, b.id);
  });

  it('sendDirectMessage library + queued/read/completed statuses', () => {
    const { master, w1 } = seedTeam({ messaging: true });
    delete require.cache[require.resolve('../lib/messages')];
    process.env.AGENTFLEET_HOME = home;
    const messages = require('../lib/messages');
    const sessions = loadRegistry().list({ includeDone: true });
    const sent = messages.sendDirectMessage(w1, master, 'please review', {
      sessions,
      source: 'turn-capture-test',
      type: 'note',
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.message.meta.source, 'turn-capture-test');

    const inbox1 = af(['inbox', '--json'], { AGENTFLEET_SESSION: master.id });
    const msgs = JSON.parse(inbox1.stdout).messages;
    const hit = msgs.find((m) => m.id === sent.message.id);
    assert.equal(hit.status, 'queued');

    assert.equal(
      af(['inbox', '--mark-read', '--json'], { AGENTFLEET_SESSION: master.id }).status,
      0
    );
    const afterRead = JSON.parse(
      af(['inbox', '--status', 'read', '--json'], { AGENTFLEET_SESSION: master.id }).stdout
    ).messages;
    assert.ok(afterRead.some((m) => m.id === sent.message.id && m.status === 'read'));

    assert.equal(
      af(['inbox', '--mark-complete', '--json'], { AGENTFLEET_SESSION: master.id }).status,
      0
    );
    const afterDone = JSON.parse(
      af(['inbox', '--status', 'completed', '--json'], { AGENTFLEET_SESSION: master.id }).stdout
    ).messages;
    assert.ok(afterDone.some((m) => m.id === sent.message.id && m.status === 'completed'));

    const markReadOut = af(['inbox', '--mark-read', '--json'], { AGENTFLEET_SESSION: master.id });
    assert.equal(markReadOut.status, 0, markReadOut.stderr);
    const marked = JSON.parse(markReadOut.stdout).messages.find((m) => m.id === sent.message.id);
    assert.equal(marked.status, 'completed');
    assert.equal(marked.read, true);
  });

  it('master and all-siblings aliases; partial delivery when some disabled', () => {
    const { master, w1, w2 } = seedTeam({ messaging: true });
    const toMaster = af(['msg', 'master', 'need help', '--type', 'question', '--from', w1.id]);
    assert.equal(toMaster.status, 0, toMaster.stderr);

    const inbox = af(['inbox', master.title, '--json']);
    assert.equal(inbox.status, 0, inbox.stderr);
    const msgs = JSON.parse(inbox.stdout).messages;
    assert.ok(msgs.some((m) => m.to === 'master' || m.to === master.id));

    // disable w2; all-siblings from w1 should deliver to none left → refuse, OR if we had w3...
    // With only w2 as sibling, disabling w2 → refuse.
    af(['msg', 'disable', w2.title]);
    const none = af(['msg', 'all-siblings', 'ping', '--from', w1.id]);
    assert.equal(none.status, 1, none.stderr);
    assert.match(none.stderr, /no enabled siblings|messaging not enabled/);

    // re-enable w2; disable a third path: master sends all-siblings with one disabled
    af(['msg', 'enable', w2.title]);
    const w3reg = loadRegistry();
    const w3 = w3reg.add({
      title: 'MsgMaster-w3',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0004',
      cwd: project,
      engine: 'cursor',
      role: 'worker',
      parent: master.id,
      status: 'active',
      messaging: false,
    });
    const partial = af(['msg', 'all-siblings', 'hello workers', '--from', master.id, '--json']);
    assert.equal(partial.status, 0, partial.stderr);
    const pbody = JSON.parse(partial.stdout);
    assert.equal(pbody.message.to, 'all-siblings');
    assert.ok(pbody.skipped.some((s) => s.id === w3.id));

    const w1inbox = af(['inbox', '--json', '--unread'], { AGENTFLEET_SESSION: w1.id });
    assert.equal(w1inbox.status, 0, w1inbox.stderr);
    const w1msgs = JSON.parse(w1inbox.stdout).messages;
    assert.ok(w1msgs.some((m) => m.to === 'all-siblings'));
  });

  it('loop guard and rate limit', () => {
    const { master, w1, w2 } = seedTeam({ messaging: true });
    const env = { AGENTFLEET_MSG_MAX_THREAD: '3', AGENTFLEET_MSG_RATE: '100' };
    let lastId = null;
    for (let i = 0; i < 3; i++) {
      const r = af(
        lastId ? ['msg', '--reply', lastId, `n${i}`] : ['msg', w2.title, `n${i}`],
        { ...env, AGENTFLEET_SESSION: i % 2 === 0 ? w1.id : w2.id }
      );
      assert.equal(r.status, 0, r.stderr + r.stdout);
      lastId = r.stdout.trim();
    }
    const over = af(['msg', w2.title, '--reply', lastId, 'too many'], {
      ...env,
      AGENTFLEET_SESSION: w1.id,
    });
    assert.equal(over.status, 1, over.stderr);
    assert.match(over.stderr, /thread limit reached/);

    // Master has not sent yet — rate-limit that sender independently
    const rateEnv = {
      AGENTFLEET_SESSION: master.id,
      AGENTFLEET_MSG_RATE: '2',
      AGENTFLEET_MSG_MAX_THREAD: '50',
    };
    assert.equal(af(['msg', w1.title, 'r1'], rateEnv).status, 0);
    assert.equal(af(['msg', w1.title, 'r2'], rateEnv).status, 0);
    const rate = af(['msg', w1.title, 'r3'], rateEnv);
    assert.equal(rate.status, 1, rate.stderr);
    assert.match(rate.stderr, /rate limit/);
  });

  it('read receipts / unread; --dry-run writes nothing; --json single value', () => {
    const { master, w1 } = seedTeam({ messaging: true });
    const messagesDir = path.join(home, 'messages');
    assert.ok(!fs.existsSync(messagesDir));

    const dryFresh = af(['msg', master.title, 'dry-no-dir', '--from', w1.id, '--dry-run', '--json']);
    assert.equal(dryFresh.status, 0, dryFresh.stderr);
    assert.equal(JSON.parse(dryFresh.stdout).dryRun, true);
    assert.ok(!fs.existsSync(messagesDir));

    const sent = af(['msg', 'master', 'please look', '--from', w1.id, '--json']);
    assert.equal(sent.status, 0, sent.stderr);
    const msg = JSON.parse(sent.stdout).message;

    const dry = af(['msg', 'master', 'dry', '--from', w1.id, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).dryRun, true);
    assert.equal(
      fs.readdirSync(messagesDir).filter((n) => n.endsWith('.lock')).length,
      0
    );

    const logPath = path.join(messagesDir, `${master.id}.jsonl`);
    const before = fs.readFileSync(logPath, 'utf8');
    assert.ok(!before.includes('"text":"dry"'));

    const dryText = af(['msg', 'master', 'dry-text', '--from', w1.id, '--dry-run']);
    assert.equal(dryText.status, 0, dryText.stderr);
    assert.equal(dryText.stdout.trim(), '');
    assert.match(dryText.stderr, /\[dry-run\] validated; would assign m-/);

    const ls = af(['ls', '--json', '--all']);
    assert.equal(ls.status, 0, ls.stderr);
    const rows = JSON.parse(ls.stdout).sessions;
    const mrow = rows.find((r) => r.id === master.id);
    assert.equal(mrow.messaging, true);
    assert.equal(mrow.messagingSource, 'session');
    assert.ok(mrow.unread >= 1);

    const inbox = af(['inbox', '--unread', '--mark-read', '--json'], {
      AGENTFLEET_SESSION: master.id,
    });
    assert.equal(inbox.status, 0, inbox.stderr);
    const after = JSON.parse(inbox.stdout).messages;
    assert.ok(after.some((m) => m.id === msg.id));
    const again = af(['inbox', '--unread', '--json'], { AGENTFLEET_SESSION: master.id });
    assert.equal(JSON.parse(again.stdout).messages.length, 0);
  });

  it('concurrent appends produce valid JSONL with all lines', () => {
    const { master, w1, w2 } = seedTeam({ messaging: true });
    const n = 8;
    const children = [];
    for (let i = 0; i < n; i++) {
      const from = i % 2 === 0 ? w1.id : w2.id;
      const to = i % 2 === 0 ? w2.title : w1.title;
      children.push(
        new Promise((resolve) => {
          const child = spawn(
            process.execPath,
            [afJs, 'msg', to, `concurrent-${i}`, '--from', from],
            { env: afEnv(), stdio: ['ignore', 'pipe', 'pipe'] }
          );
          let out = '';
          let err = '';
          child.stdout.on('data', (d) => (out += d));
          child.stderr.on('data', (d) => (err += d));
          child.on('close', (code) => resolve({ code, out, err, i }));
        })
      );
    }
    return Promise.all(children).then((results) => {
      for (const r of results) {
        assert.equal(r.code, 0, `i=${r.i} ${r.err}`);
        assert.match(r.out.trim(), /^m-[0-9a-f]{8}$/);
      }
      const raw = fs.readFileSync(path.join(home, 'messages', `${master.id}.jsonl`), 'utf8');
      const lines = raw.split(/\n/).filter((l) => l.trim());
      assert.equal(lines.length, n);
      const ids = new Set();
      for (const line of lines) {
        const obj = JSON.parse(line);
        assert.equal(obj.kind, 'msg');
        ids.add(obj.id);
      }
      assert.equal(ids.size, n);
    });
  });

  it('spawn inherits messaging from master; --no-messaging opts out; prompts only when enabled', () => {
    const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'af-msg-stub-'));
    const stubCursor = path.join(stubDir, 'cursor-agent');
    fs.writeFileSync(
      stubCursor,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "create-chat" ]]; then
  echo "deadbeef-2222-4222-8222-$(printf '%012x' $RANDOM$RANDOM)"
  exit 0
fi
echo stub-ok
exit 0
`,
      { mode: 0o755 }
    );
    try {
      const registry = loadRegistry();
      const master = registry.add({
        title: 'InheritMaster',
        chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0201',
        cwd: project,
        engine: 'cursor',
        role: 'master',
        status: 'active',
        messaging: true,
      });
      const r = af(
        ['spawn', '--parent', master.title, '--prompt', 'Do work', '--task', 't', '--json'],
        { AGENTFLEET_CURSOR_BIN: stubCursor, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` }
      );
      assert.equal(r.status, 0, r.stderr);
      const body = JSON.parse(r.stdout);
      const worker = registry.find(body.worker.id);
      assert.equal(worker.messaging, true);
      assert.match(worker.prompt || '', /aflt msg|aflt inbox|Max 6/);
      assert.match(worker.prompt || '', /post_message|read_inbox|list_team/);

      const masterOff = registry.add({
        title: 'OffMaster',
        chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0202',
        cwd: project,
        engine: 'cursor',
        role: 'master',
        status: 'active',
        messaging: true,
      });
      const r2 = af(
        [
          'spawn',
          '--parent',
          masterOff.title,
          '--prompt',
          'Do work',
          '--no-messaging',
          '--json',
        ],
        { AGENTFLEET_CURSOR_BIN: stubCursor, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` }
      );
      assert.equal(r2.status, 0, r2.stderr);
      const body2 = JSON.parse(r2.stdout);
      const worker2 = registry.find(body2.worker.id);
      assert.equal(worker2.messaging, false);
      assert.doesNotMatch(worker2.prompt || '', /aflt inbox/);
    } finally {
      fs.rmSync(stubDir, { recursive: true, force: true });
    }
  });

  it('sessionIdentityEnv always sets HOME/SESSION/ID and MASTER; omits empty PARENT', () => {
    delete require.cache[require.resolve('../lib/messages')];
    delete require.cache[require.resolve('../lib/util')];
    process.env.AGENTFLEET_HOME = home;
    const messages = require('../lib/messages');
    const master = {
      id: 'master-aaa',
      title: 'M',
      role: 'master',
      cwd: project,
    };
    const mEnv = messages.sessionIdentityEnv(master);
    assert.equal(mEnv.AGENTFLEET_ID, 'master-aaa');
    assert.equal(mEnv.AGENTFLEET_SESSION, 'master-aaa');
    assert.equal(mEnv.AGENTFLEET_MASTER, 'master-aaa');
    assert.equal(mEnv.AGENTFLEET_HOME, home);
    assert.ok(!Object.prototype.hasOwnProperty.call(mEnv, 'AGENTFLEET_PARENT'));

    const worker = {
      id: 'worker-bbb',
      title: 'W',
      role: 'worker',
      parent: 'master-aaa',
      cwd: project,
    };
    const wEnv = messages.sessionIdentityEnv(worker, {
      AGENTFLEET_PARENT: '${env:AGENTFLEET_PARENT}',
      AGENTFLEET_HOME: '',
    });
    assert.equal(wEnv.AGENTFLEET_PARENT, 'master-aaa');
    assert.equal(wEnv.AGENTFLEET_MASTER, 'master-aaa');
    assert.equal(wEnv.AGENTFLEET_HOME, home);
    assert.equal(wEnv.AGENTFLEET_SESSION, 'worker-bbb');
  });

  it('master prompt says workers; worker prompt names MCP tools', () => {
    const messages = require('../lib/messages');
    const master = messages.messagingPromptBlock(true, { role: 'master' });
    assert.match(master, /message your workers/);
    assert.match(master, /Workers inherit messaging/);
    assert.match(master, /context only/);
    const worker = messages.messagingPromptBlock(true, { role: 'worker' });
    assert.match(worker, /post_message/);
    assert.match(worker, /read_inbox/);
    assert.match(worker, /list_team/);
    assert.match(worker, /exact id or unique exact title/);
  });

  it('recipient not enabled refuses direct send', () => {
    const { w1, w2 } = seedTeam({ messaging: true });
    af(['msg', 'disable', w2.title]);
    const r = af(['msg', w2.title, 'hello', '--from', w1.id]);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /messaging not enabled/);
  });

  it('delivery defaults to held; wake is recorded; legacy rows without the field still read', () => {
    const { master, w1 } = seedTeam({ messaging: true });
    const held = af(['msg', master.title, 'fyi', '--from', w1.id, '--json']);
    assert.equal(held.status, 0, held.stderr);
    assert.equal(JSON.parse(held.stdout).message.delivery, 'held');

    const wake = af(['msg', '--wake', master.title, 'ping', '--from', w1.id, '--json']);
    assert.equal(wake.status, 0, wake.stderr);
    assert.equal(JSON.parse(wake.stdout).message.delivery, 'wake');

    const explicit = af(['msg', master.title, 'later', '--delivery', 'held', '--from', w1.id, '--json']);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.equal(JSON.parse(explicit.stdout).message.delivery, 'held');

    const conflict = af(['msg', master.title, 'nope', '--delivery', 'held', '--wake', '--from', w1.id]);
    assert.equal(conflict.status, 1, conflict.stderr);
    assert.match(conflict.stderr, /conflicting --delivery and --wake/);

    const log = path.join(home, 'messages', `${master.id}.jsonl`);
    fs.appendFileSync(
      log,
      JSON.stringify({
        kind: 'msg',
        id: 'm-legacy01',
        ts: '2020-01-01T00:00:00.000Z',
        team: master.id,
        scope: 'team',
        from: w1.id,
        to: 'master',
        type: 'note',
        text: 'legacy fyi',
        replyTo: null,
        thread: 'm-legacy01',
      }) + '\n'
    );

    const inbox = JSON.parse(af(['inbox', master.id, '--json']).stdout).messages;
    const legacy = inbox.find((m) => m.id === 'm-legacy01');
    assert.ok(legacy, 'legacy row is visible');
    assert.equal(legacy.delivery, 'held');
    assert.equal(legacy.status, 'queued');
    assert.equal(inbox.find((m) => m.text === 'fyi').delivery, 'held');

    const wakes = JSON.parse(
      af(['inbox', master.id, '--unread', '--delivery', 'wake', '--json']).stdout
    ).messages;
    assert.ok(wakes.length >= 1);
    assert.ok(wakes.every((m) => m.delivery === 'wake' && m.status === 'queued'));
    assert.ok(wakes.some((m) => m.text === 'ping'));
    assert.ok(!wakes.some((m) => m.id === 'm-legacy01'));

    delete require.cache[require.resolve('../lib/messages')];
    process.env.AGENTFLEET_HOME = home;
    const messages = require('../lib/messages');
    const pending = messages.listPendingWakes(loadRegistry().list({ includeDone: true }));
    assert.ok(pending.some((p) => p.sessionId === master.id && p.message.text === 'ping'));
    assert.ok(!pending.some((p) => p.message && p.message.id === 'm-legacy01'));
    assert.ok(!pending.some((p) => p.message && p.message.text === 'fyi'));
  });

  it('inbox mark flags fail loudly without an actor and honor --as', () => {
    const { master, w1 } = seedTeam({ messaging: true });
    const sent = af(['msg', 'master', 'please mark', '--from', w1.id, '--json']);
    assert.equal(sent.status, 0, sent.stderr);
    const id = JSON.parse(sent.stdout).message.id;
    const log = path.join(home, 'messages', `${master.id}.jsonl`);

    const plain = af(['inbox', master.id, '--mark-read', '--json']);
    assert.equal(plain.status, 1, plain.stdout + plain.stderr);
    assert.match(plain.stdout, /no acting session/);
    assert.match(plain.stdout, /--as/);
    assert.ok(!fs.readFileSync(log, 'utf8').includes('"kind":"read"'));

    const plainComplete = af(['inbox', master.id, '--mark-complete']);
    assert.equal(plainComplete.status, 1, plainComplete.stderr);
    assert.match(plainComplete.stderr, /no acting session/);
    assert.ok(!fs.readFileSync(log, 'utf8').includes('"kind":"complete"'));

    const mismatch = af(['inbox', master.id, '--as', w1.id, '--mark-read']);
    assert.equal(mismatch.status, 1, mismatch.stderr);
    assert.match(mismatch.stderr, /only update the acting session/);
    assert.ok(!fs.readFileSync(log, 'utf8').includes('"kind":"read"'));

    const viewOnly = af(['inbox', master.id, '--json']);
    assert.equal(viewOnly.status, 0, viewOnly.stderr);
    assert.equal(JSON.parse(viewOnly.stdout).messages.find((m) => m.id === id).status, 'queued');

    const marked = af(['inbox', '--as', master.id, '--mark-read', '--json']);
    assert.equal(marked.status, 0, marked.stderr);
    const hit = JSON.parse(marked.stdout).messages.find((m) => m.id === id);
    assert.equal(hit.status, 'read');
    assert.equal(hit.delivery, 'held');
    assert.ok(fs.readFileSync(log, 'utf8').includes('"kind":"read"'));
  });

  it('agentRole is separate from orchestration role and shows on the team', () => {
    const { master, w1 } = seedTeam({ messaging: true });
    const bad = af(['msg', 'role', w1.id, 'Master']);
    assert.equal(bad.status, 1, bad.stderr);
    assert.match(bad.stderr, /invalid agent role/);

    const dry = af(['msg', 'role', w1.id, 'Planner', '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).agentRole, 'planner');
    assert.equal(JSON.parse(dry.stdout).role, 'worker');
    const before = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    assert.ok(!before.sessions.find((s) => s.id === w1.id).agentRole);

    const set = af(['msg', 'role', w1.id, 'Planner', '--json']);
    assert.equal(set.status, 0, set.stderr);
    const body = JSON.parse(set.stdout);
    assert.equal(body.agentRole, 'planner');
    assert.equal(body.role, 'worker');

    const reg = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    const row = reg.sessions.find((s) => s.id === w1.id);
    assert.equal(row.agentRole, 'planner');
    assert.equal(row.role, 'worker');

    const en = af(['msg', 'enable', master.id, '--role', 'lead', '--json']);
    assert.equal(en.status, 0, en.stderr);
    assert.equal(JSON.parse(en.stdout).agentRole, 'lead');
    assert.equal(JSON.parse(en.stdout).messaging, true);

    const onDisable = af(['msg', 'disable', w1.id, '--role', 'nope']);
    assert.equal(onDisable.status, 1, onDisable.stderr);
    assert.match(onDisable.stderr, /only valid with aflt msg enable/);

    const team = af(['msg', 'team', master.id, '--json']);
    assert.equal(team.status, 0, team.stderr);
    const listing = JSON.parse(team.stdout);
    assert.equal(listing.team, master.id);
    assert.equal(listing.sessions.find((s) => s.id === w1.id).agentRole, 'planner');
    assert.equal(listing.sessions.find((s) => s.id === w1.id).role, 'worker');
    assert.equal(listing.sessions.find((s) => s.id === master.id).agentRole, 'lead');

    const shown = af(['msg', 'role', w1.id, '--json']);
    assert.equal(JSON.parse(shown.stdout).agentRole, 'planner');

    const cleared = af(['msg', 'role', w1.id, '--clear', '--json']);
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal(JSON.parse(cleared.stdout).agentRole, null);
    assert.equal(JSON.parse(cleared.stdout).role, 'worker');
    const after = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    assert.equal(after.sessions.find((s) => s.id === w1.id).role, 'worker');
    assert.equal(after.sessions.find((s) => s.id === w1.id).agentRole, null);
  });

  it('named channels deliver to members only and keep rate limits', () => {
    const { master, w1, w2, lone } = seedTeam({ messaging: true });
    const messagesDir = path.join(home, 'messages');

    const noActor = af(['msg', 'channel', 'join', 'design']);
    assert.equal(noActor.status, 1, noActor.stderr);
    assert.match(noActor.stderr, /AGENTFLEET_SESSION/);

    const dryJoin = af(['msg', 'channel', 'join', 'Design', '--session', w1.id, '--dry-run', '--json']);
    assert.equal(dryJoin.status, 0, dryJoin.stderr);
    assert.equal(JSON.parse(dryJoin.stdout).joined, true);
    assert.equal(JSON.parse(dryJoin.stdout).channel, 'design');
    const regDry = JSON.parse(fs.readFileSync(path.join(home, 'sessions.json'), 'utf8'));
    assert.deepEqual(regDry.sessions.find((s) => s.id === w1.id).channels || [], []);
    assert.ok(!fs.existsSync(messagesDir));

    assert.equal(af(['msg', 'channel', 'join', 'design', '--session', w1.id, '--json']).status, 0);
    assert.equal(af(['msg', 'channel', 'join', '#design', w2.id]).status, 0);
    const again = af(['msg', 'channel', 'join', 'design', '--session', w1.id, '--json']);
    assert.equal(JSON.parse(again.stdout).joined, false);

    const denied = af(['msg', '#design', 'secret', '--from', master.id]);
    assert.equal(denied.status, 1, denied.stderr);
    assert.match(denied.stderr, /not a member of channel design/);
    assert.ok(!fs.existsSync(path.join(messagesDir, 'ch__design.jsonl')));

    const drySend = af(['msg', 'channel:design', 'dry', '--from', w1.id, '--dry-run', '--json']);
    assert.equal(drySend.status, 0, drySend.stderr);
    assert.equal(JSON.parse(drySend.stdout).message.scope, 'channel');
    assert.equal(JSON.parse(drySend.stdout).message.delivery, 'held');
    assert.ok(!fs.existsSync(path.join(messagesDir, 'ch__design.jsonl')));

    const sent = af([
      'msg',
      'channel:design',
      'hello channel',
      '--from',
      w1.id,
      '--delivery',
      'wake',
      '--json',
    ]);
    assert.equal(sent.status, 0, sent.stderr);
    const msg = JSON.parse(sent.stdout).message;
    assert.equal(msg.to, 'channel:design');
    assert.equal(msg.scope, 'channel');
    assert.equal(msg.channel, 'design');
    assert.equal(msg.delivery, 'wake');
    assert.ok(fs.existsSync(path.join(messagesDir, 'ch__design.jsonl')));

    const w2inbox = JSON.parse(
      af(['inbox', '--delivery', 'wake', '--json'], { AGENTFLEET_SESSION: w2.id }).stdout
    ).messages;
    assert.ok(w2inbox.some((m) => m.id === msg.id && m.status === 'queued' && m.delivery === 'wake'));

    const w1inbox = JSON.parse(af(['inbox', '--json'], { AGENTFLEET_SESSION: w1.id }).stdout).messages;
    assert.ok(!w1inbox.some((m) => m.id === msg.id));
    const loneInbox = JSON.parse(af(['inbox', lone.id, '--json']).stdout).messages;
    assert.ok(!loneInbox.some((m) => m.id === msg.id));
    const masterInbox = JSON.parse(af(['inbox', master.id, '--json']).stdout).messages;
    assert.ok(!masterInbox.some((m) => m.id === msg.id));

    assert.equal(af(['msg', '#design', 'second', '--from', w2.id, '--json']).status, 0);
    const w1see = JSON.parse(af(['inbox', '--json'], { AGENTFLEET_SESSION: w1.id }).stdout).messages;
    assert.ok(w1see.some((m) => m.text === 'second' && m.delivery === 'held'));

    // Team DM still lands on the team log, not the channel log.
    const dm = af(['msg', w2.title, 'still a dm', '--from', w1.id, '--json']);
    assert.equal(dm.status, 0, dm.stderr);
    const teamLog = fs.readFileSync(path.join(messagesDir, `${master.id}.jsonl`), 'utf8');
    assert.ok(teamLog.includes('still a dm'));
    assert.ok(!fs.readFileSync(path.join(messagesDir, 'ch__design.jsonl'), 'utf8').includes('still a dm'));

    af(['msg', 'disable', w2.id]);
    const none = af(['msg', '#design', 'nobody', '--from', w1.id]);
    assert.equal(none.status, 1, none.stderr);
    assert.match(none.stderr, /no enabled members/);

    af(['msg', 'enable', w2.id]);
    assert.equal(af(['msg', 'channel', 'join', 'design', '--session', master.id]).status, 0);
    af(['msg', 'disable', w2.id]);
    const partial = af(['msg', '#design', 'masters only', '--from', w1.id, '--json']);
    assert.equal(partial.status, 0, partial.stderr);
    const skipped = JSON.parse(partial.stdout).skipped;
    assert.ok(skipped.some((s) => s.id === w2.id));
    const masterNow = JSON.parse(af(['inbox', master.id, '--json']).stdout).messages;
    assert.ok(masterNow.some((m) => m.text === 'masters only'));

    assert.equal(af(['msg', 'channel', 'leave', 'design', '--session', master.id, '--json']).status, 0);
    const afterLeave = JSON.parse(af(['inbox', master.id, '--json']).stdout).messages;
    assert.ok(!afterLeave.some((m) => m.to === 'channel:design'));

    const listed = JSON.parse(af(['msg', 'channel', 'ls', '--json']).stdout);
    const design = listed.channels.find((c) => c.channel === 'design');
    assert.ok(design);
    assert.ok(design.members.some((m) => m.id === w1.id));
    assert.ok(!design.members.some((m) => m.id === master.id));

    const badName = af(['msg', 'channel', 'join', 'Bad Name', '--session', w1.id]);
    assert.equal(badName.status, 1, badName.stderr);
    assert.match(badName.stderr, /invalid channel name/);

    // Rate limit is per log, so a fresh channel is not charged for design posts.
    af(['msg', 'enable', w2.id]);
    assert.equal(af(['msg', 'channel', 'join', 'rates', '--session', w1.id]).status, 0);
    assert.equal(af(['msg', 'channel', 'join', 'rates', '--session', w2.id]).status, 0);
    const rateEnv = {
      AGENTFLEET_SESSION: w1.id,
      AGENTFLEET_MSG_RATE: '2',
      AGENTFLEET_MSG_MAX_THREAD: '50',
    };
    assert.equal(af(['msg', '#rates', 'r1'], rateEnv).status, 0);
    assert.equal(af(['msg', '#rates', 'r2'], rateEnv).status, 0);
    const rate = af(['msg', '#rates', 'r3'], rateEnv);
    assert.equal(rate.status, 1, rate.stderr);
    assert.match(rate.stderr, /rate limit/);
  });

  it('rejects a message addressed to a loop container', () => {
    const { w1 } = seedTeam({ messaging: true });
    const registry = loadRegistry();
    const loop = registry.add({
      title: 'loop-demo',
      chatId: 'loop-00000000-0000-0000-0000-000000000099',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'master',
      kind: 'loop',
      loopName: 'demo',
      messaging: true,
      tags: ['loop-root'],
    });
    const legacy = registry.add({
      title: 'loop-legacy',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee00aa',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      messaging: true,
      tags: ['loop-root'],
    });
    const direct = af(['msg', loop.id, 'ping the loop', '--from', w1.id, '--json']);
    assert.equal(direct.status, 1, direct.stdout + direct.stderr);
    const body = JSON.parse(direct.stdout);
    assert.equal(body.ok, false);
    assert.match(body.error, /loop container/);
    assert.match(body.error, /aflt loop status demo/);

    const byTitle = af(['msg', legacy.title, 'nope', '--from', w1.id]);
    assert.equal(byTitle.status, 1, byTitle.stderr);
    assert.match(byTitle.stderr, /loop container/);

    const worker = registry.add({
      title: 'UnderLoop',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee00bb',
      cwd: project,
      engine: 'cursor',
      status: 'active',
      role: 'worker',
      parent: loop.id,
      messaging: true,
    });
    const alias = af(['msg', 'master', 'via alias', '--from', worker.id]);
    assert.equal(alias.status, 1, alias.stderr);
    assert.match(alias.stderr, /loop container/);

    const joinLoop = af(['msg', 'channel', 'join', 'ops', '--session', loop.id]);
    assert.equal(joinLoop.status, 1, joinLoop.stderr);
    assert.match(joinLoop.stderr, /loop container/);
    loadRegistry().update(loop.id, { channels: ['ops'] });
    assert.equal(af(['msg', 'channel', 'join', 'ops', '--session', w1.id]).status, 0);
    assert.equal(af(['msg', 'channel', 'join', 'ops', '--session', worker.id]).status, 0);
    const channel = af(['msg', '#ops', 'humans only', '--from', w1.id, '--json']);
    assert.equal(channel.status, 0, channel.stderr);
    const sent = JSON.parse(channel.stdout);
    assert.ok(sent.skippedContainers.some((s) => s.id === loop.id));
    assert.match(channel.stderr, /skipped \(loop container\): loop-demo/);
    const workerInbox = JSON.parse(af(['inbox', worker.id, '--json']).stdout).messages;
    assert.ok(workerInbox.some((m) => m.text === 'humans only'));
    const channelLog = fs.readFileSync(path.join(home, 'messages', 'ch__ops.jsonl'), 'utf8');
    assert.ok(channelLog.includes('humans only'));
    assert.ok(!channelLog.includes('"to":"' + loop.id + '"'));
  });
});
