'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const permissions = require('../lib/permissions');
const copilot = require('../lib/copilot');
const cursor = require('../lib/cursor');
const registry = require('../lib/registry');

const base = {
  id: 'perm-1',
  title: 'perm',
  chatId: '11111111-2222-4333-8444-555555555555',
  cwd: '/tmp/perm-cwd',
};

let tmp;
let prev;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-perm-'));
  prev = { home: process.env.AGENTFLEET_HOME, all: process.env.AFLT_ALLOW_ALL };
  process.env.AGENTFLEET_HOME = tmp;
  delete process.env.AFLT_ALLOW_ALL;
});
afterEach(() => {
  if (prev.home === undefined) delete process.env.AGENTFLEET_HOME;
  else process.env.AGENTFLEET_HOME = prev.home;
  if (prev.all === undefined) delete process.env.AFLT_ALLOW_ALL;
  else process.env.AFLT_ALLOW_ALL = prev.all;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeConfig(obj) {
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(obj));
}

describe('lib/permissions', () => {
  it('parses flags: --allow-all / --yolo / --no-allow-all', () => {
    assert.equal(permissions.allowAllFromFlags({}), null);
    assert.equal(permissions.allowAllFromFlags({ 'allow-all': true }), true);
    assert.equal(permissions.allowAllFromFlags({ yolo: true }), true);
    assert.equal(permissions.allowAllFromFlags({ 'no-allow-all': true }), false);
  });

  it('session value beats env, env beats config, default off', () => {
    assert.equal(permissions.sessionAllowAll(base), false);
    writeConfig({ allowAll: true });
    assert.equal(permissions.sessionAllowAll(base), true);
    process.env.AFLT_ALLOW_ALL = '0';
    assert.equal(permissions.sessionAllowAll(base), false);
    process.env.AFLT_ALLOW_ALL = '1';
    assert.equal(permissions.sessionAllowAll({ ...base, allowAll: false }), false);
    delete process.env.AFLT_ALLOW_ALL;
    writeConfig({});
    assert.equal(permissions.sessionAllowAll({ ...base, allowAll: true }), true);
  });
});

describe('engine argv', () => {
  it('copilot: --allow-all when pre-approved, else --allow-all-tools only with force', () => {
    const interactive = (s, o) => copilot.buildInteractiveArgs(s, o);
    assert.ok(!interactive(base, {}).includes('--allow-all'));
    assert.ok(!interactive(base, {}).includes('--allow-all-tools'));
    assert.ok(interactive(base, { force: true }).includes('--allow-all-tools'));
    const pre = interactive({ ...base, allowAll: true }, {});
    assert.ok(pre.includes('--allow-all'));
    assert.ok(!pre.includes('--allow-all-tools'));
    const print = copilot.buildPrintArgs({ ...base, allowAll: true }, { prompt: 'hi' });
    assert.ok(print.includes('--allow-all'));
    writeConfig({ allowAll: true });
    assert.ok(copilot.buildPrintArgs(base, { prompt: 'hi' }).includes('--allow-all'));
    assert.ok(!interactive({ ...base, allowAll: false }, {}).includes('--allow-all'));
  });

  it('cursor: --force on resume and print when pre-approved', () => {
    assert.ok(!cursor.buildResumeArgs(base, {}).includes('--force'));
    assert.ok(cursor.buildResumeArgs({ ...base, allowAll: true }, {}).includes('--force'));
    assert.ok(!cursor.buildPrintArgs(base, { prompt: 'x' }).includes('--force'));
    assert.ok(cursor.buildPrintArgs({ ...base, allowAll: true }, { prompt: 'x' }).includes('--force'));
  });

  it('registry keeps an explicit allowAll and omits it otherwise', () => {
    const a = registry.add({ title: 'pa', chatId: 'c1', cwd: tmp, engine: 'copilot', allowAll: true });
    const b = registry.add({ title: 'pb', chatId: 'c2', cwd: tmp, engine: 'copilot' });
    assert.equal(registry.findExact(a.id).allowAll, true);
    assert.ok(!('allowAll' in registry.findExact(b.id)));
  });
});

describe('spawn inherits parent allowAll', () => {
  function runAf(args) {
    const env = { ...process.env, AGENTFLEET_HOME: tmp, AGENTFLEET_COPILOT_BIN: '/bin/echo' };
    delete process.env.AFLT_ALLOW_ALL;
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env });
  }

  it('worker gets allowAll false when parent opted out despite fleet config', () => {
    writeConfig({ allowAll: true });
    const master = registry.add({
      title: 'no-yolo-master',
      chatId: 'aaaaaaaa-bbbb-cccc-dddd-000000000001',
      cwd: tmp,
      engine: 'copilot',
      allowAll: false,
      status: 'active',
    });
    const r = runAf([
      'spawn',
      '--parent',
      master.title,
      '--engine',
      'copilot',
      '--prompt',
      'work',
      '--title',
      'w1',
      '--dry-run',
    ]);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /--allow-all(\s|'|$)/m);
    const r2 = runAf([
      'spawn',
      '--parent',
      master.title,
      '--engine',
      'copilot',
      '--prompt',
      'work',
      '--title',
      'w2',
    ]);
    assert.equal(r2.status, 0, r2.stderr);
    const worker = registry.list().find((s) => s.parent === master.id);
    assert.ok(worker);
    assert.equal(worker.allowAll, false);
  });
});

describe('CLI --allow-all persists across resume', () => {
  function runAf(args) {
    const env = { ...process.env, AGENTFLEET_HOME: tmp, AGENTFLEET_COPILOT_BIN: '/bin/echo' };
    delete env.AGENTFLEET_ENGINE;
    delete env.AFLT_ALLOW_ALL;
    return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', env });
  }

  it('add --allow-all, resume --dry-run shows --allow-all; --no-allow-all clears it', () => {
    let r = runAf(['add', 'pre', '--engine', 'copilot', '--chat', base.chatId, '--cwd', tmp, '--allow-all']);
    assert.equal(r.status, 0, r.stderr);
    r = runAf(['resume', 'pre', '--via', 'plain', '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--allow-all(\s|'|$)/m);

    r = runAf(['resume', 'pre', '--via', 'plain', '--no-allow-all']);
    // Persisting happens before launch; the stub "copilot" (/bin/echo) exits 0.
    assert.equal(r.status, 0, r.stderr);
    r = runAf(['resume', 'pre', '--via', 'plain', '--dry-run']);
    assert.doesNotMatch(r.stdout, /--allow-all(\s|'|$)/m);
  });
});

describe('loop dry-run honors the space allowAll default', () => {
  it('labels agent phases allow-all from the env fleet home config', () => {
    const loop = require('../lib/loop');
    writeConfig({ allowAll: true });
    const def = {
      name: 'perm-loop',
      cwd: tmp,
      engine: 'copilot',
      phases: [{ id: 'a', prompt: 'x', eval: { command: 'node -e "process.exit(1)"' } }],
    };
    const v = loop.validateDefinition(def, { baseDir: tmp });
    assert.ok(v.ok, JSON.stringify(v.errors));
    const plan = loop.planDryRun(v.definition, path.join(tmp, 'loop.json'), {
      env: { ...process.env, AGENTFLEET_HOME: tmp },
    });
    assert.equal(plan.permissions, 'allow-all');
    assert.equal(plan.phases[0].permission, 'allow-all');
  });
});
