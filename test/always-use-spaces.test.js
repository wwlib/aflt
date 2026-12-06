'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const policy = require('../lib/fleet-home-policy');
const util = require('../lib/util');
const service = require('../lib/service');

describe('always-use-spaces policy', () => {
  let home;
  let prev;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-home-'));
    prev = {};
    for (const k of ['HOME', 'AGENTFLEET_HOME', 'AFLT_SPACE']) prev[k] = process.env[k];
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_SPACE;
    util.resetSpaceSelection();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    util.resetSpaceSelection();
    fs.rmSync(home, { recursive: true, force: true });
  });

  function af(args, extra = {}) {
    const env = { ...process.env, ...extra };
    return spawnSync(process.execPath, [afJs, ...args], { env, encoding: 'utf8', cwd: home });
  }

  it('refuses aflt new on fleet root without a space', () => {
    const r = af(['new', 'blocked', '--dry-run', '--cwd', home]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /refusing to create fleet state/i);
    assert.match(r.stderr + r.stdout, /--space/);
    assert.doesNotMatch(r.stderr + r.stdout, /--no-space/);
  });

  it('allows aflt new with --space', () => {
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'lab'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'lab', 'config.json'), '{}\n');
    const r = af(['--space', 'lab', 'new', 'ok', '--dry-run', '--cwd', home]);
    assert.equal(r.status, 0, r.stderr);
  });

  it('rejects global --no-space as an unknown flag', () => {
    const r = af(['--no-space', 'new', 'legacy', '--dry-run', '--cwd', home]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr + r.stdout, /unknown flag: --no-space/i);
  });

  it('rejects aflt init --no-space', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-init-ns-'));
    try {
      const r = af(['init', 'plain', '--dir', path.join(work, 'plain'), '--yes', '--json', '--no-space']);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr + r.stdout, /unknown flag: --no-space/i);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('allows aflt run when AGENTFLEET_HOME is an explicit temp dir', () => {
    const fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-fleet-'));
    try {
      const r = af(
        ['run', 'hermetic', '--prompt', 'x', '--cwd', home, '--dry-run'],
        { AGENTFLEET_HOME: fleet }
      );
      assert.equal(r.status, 0, r.stderr);
    } finally {
      fs.rmSync(fleet, { recursive: true, force: true });
    }
  });

  it('init always creates a named space', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-work-'));
    try {
      const created = af(['init', 'spaced', '--dir', path.join(work, 'spaced'), '--yes', '--json']);
      assert.equal(created.status, 0, created.stderr);
      const out = JSON.parse(created.stdout);
      assert.ok(out.space && out.space.name === 'spaced');
      assert.ok(fs.existsSync(path.join(home, '.agentfleet', 'spaces', 'spaced', 'config.json')));
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  it('doctor reports (none) when no named space is selected', () => {
    const r = af(['doctor', '--json']);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    const spaceCheck = (j.checks || []).find((c) => c.name === 'space');
    assert.ok(spaceCheck);
    assert.equal(spaceCheck.ok, true);
    assert.equal(spaceCheck.detail, '(none)');
    assert.doesNotMatch(JSON.stringify(spaceCheck), /\(default\)/);
  });

  it('space list / current have no (default) row', () => {
    const empty = af(['space', 'list', '--json']);
    assert.equal(empty.status, 0, empty.stderr);
    const ej = JSON.parse(empty.stdout);
    assert.equal(ej.current, null);
    assert.equal(ej.default, undefined);
    assert.deepEqual(ej.spaces, []);
    const emptyText = af(['space', 'list']);
    assert.doesNotMatch(emptyText.stdout, /\(default\)/);
    assert.match(emptyText.stdout, /current: \(none\)/);

    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'lab'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'lab', 'config.json'), '{}\n');
    const listed = af(['space', 'list', '--json']);
    assert.equal(listed.status, 0, listed.stderr);
    const lj = JSON.parse(listed.stdout);
    assert.equal(lj.current, null);
    assert.equal(lj.default, undefined);
    assert.equal(lj.spaces.length, 1);
    assert.equal(lj.spaces[0].name, 'lab');
    assert.doesNotMatch(JSON.stringify(lj), /\(default\)/);

    const cur = af(['space', 'current', '--json']);
    assert.equal(cur.status, 0, cur.stderr);
    const cj = JSON.parse(cur.stdout);
    assert.equal(cj.space, null);
    assert.equal(cj.label, null);
    assert.equal(cj.default, undefined);
  });

  it('service install without a named space refuses (launchctl stubbed)', () => {
    const fake = {
      load() {
        return { status: 0, stdout: '', stderr: '' };
      },
      unload() {
        return { status: 0, stdout: '', stderr: '' };
      },
      list() {
        return { status: 0, stdout: '', stderr: '' };
      },
    };
    const r = service.install({
      platform: 'darwin',
      print: true,
      env: { ...process.env, HOME: home },
      launchctl: fake,
    });
    assert.equal(r.ok, false);
    assert.equal(r.supported, true);
    assert.match(r.error, /named space/i);
  });

  it('dashboard --serve starts with no spaces (picker / empty UI)', async () => {
    const net = require('net');
    const { spawn } = require('child_process');
    const spaceLib = require('../lib/space');
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const freePort = probe.address().port;
    await new Promise((r) => probe.close(r));

    const env = { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1' };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    const child = spawn(
      process.execPath,
      [afJs, 'dashboard', '--serve', '--host', '127.0.0.1', '--port', String(freePort), '--json'],
      { env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    try {
      const serveFile = path.join(home, '.agentfleet', spaceLib.DASHBOARD_SERVE_FILE);
      for (let i = 0; i < 200 && !fs.existsSync(serveFile); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(serveFile), `missing serve file; stderr=${stderr} stdout=${stdout}`);
      for (let i = 0; i < 80 && !stdout.includes('"ok"'); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const body = JSON.parse(stdout);
      assert.equal(body.ok, true);
      assert.equal(body.space, null);
      assert.equal(body.preselectedSpace, null);
      assert.equal(body.autoSelectedSpace, undefined);
      assert.equal(body.port, freePort);
    } finally {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    }
  });

  it('bare aflt dashboard serves (no --serve) and prints only the URL', async () => {
    const net = require('net');
    const { spawn } = require('child_process');
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const freePort = probe.address().port;
    await new Promise((r) => probe.close(r));

    const env = { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1' };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    const child = spawn(process.execPath, [afJs, 'dashboard', '--host', '127.0.0.1', '--port', String(freePort)], {
      env,
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    try {
      const url = `http://127.0.0.1:${freePort}/`;
      for (let i = 0; i < 200 && !stdout.includes(url); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(stdout.includes(url), `no URL printed; stderr=${stderr} stdout=${stdout}`);
      const res = await new Promise((resolve, reject) => {
        require('http').get(`${url}api/spaces`, (r) => {
          let body = '';
          r.on('data', (c) => (body += c));
          r.on('end', () => resolve({ status: r.statusCode, body }));
        }).on('error', reject);
      });
      assert.equal(res.status, 200);
      assert.equal(stdout.trim(), url.trim());
      assert.doesNotMatch(stdout + stderr, /no space bound|choose one/i);
    } finally {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    }
  });

  it('dashboard --serve does not auto-pick the first named space', async () => {
    const net = require('net');
    const { spawn } = require('child_process');
    const spaceLib = require('../lib/space');
    for (const name of ['zeta', 'mid', 'alpha']) {
      fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', name), { recursive: true });
      fs.writeFileSync(
        path.join(home, '.agentfleet', 'spaces', name, 'config.json'),
        JSON.stringify({ dashboard: { port: 18000 + name.charCodeAt(0) } }, null, 2) + '\n'
      );
    }
    assert.equal(spaceLib.firstNamedSpaceName(), 'alpha');

    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const freePort = probe.address().port;
    await new Promise((r) => probe.close(r));

    const env = { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1' };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    const child = spawn(
      process.execPath,
      [afJs, 'dashboard', '--serve', '--host', '127.0.0.1', '--port', String(freePort), '--json'],
      { env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    try {
      const serveFile = path.join(home, '.agentfleet', spaceLib.DASHBOARD_SERVE_FILE);
      for (let i = 0; i < 200 && !fs.existsSync(serveFile); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(serveFile), `missing serve file; stderr=${stderr} stdout=${stdout}`);
      assert.doesNotMatch(stderr, /no space specified; serving space/);
      assert.doesNotMatch(stderr, /first alphabetically/);
      for (let i = 0; i < 80 && !stdout.includes('"ok"'); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const body = JSON.parse(stdout);
      assert.equal(body.ok, true);
      assert.equal(body.space, null);
      assert.equal(body.preselectedSpace, null);
      assert.equal(body.autoSelectedSpace, undefined);
      assert.equal(body.port, freePort);
      // Does not bind to alpha's home.
      assert.ok(
        !fs.existsSync(path.join(home, '.agentfleet', 'spaces', 'alpha', spaceLib.DASHBOARD_SERVE_FILE))
      );
    } finally {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    }
  });

  it('dashboard --serve: --space preselects without binding the process', async () => {
    const net = require('net');
    const { spawn } = require('child_process');
    const spaceLib = require('../lib/space');
    for (const name of ['zeta', 'alpha']) {
      fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', name), { recursive: true });
      fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', name, 'config.json'), '{}\n');
    }
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const freePort = probe.address().port;
    await new Promise((r) => probe.close(r));

    const env = { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1' };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    const child = spawn(
      process.execPath,
      [
        afJs,
        '--space',
        'zeta',
        'dashboard',
        '--serve',
        '--host',
        '127.0.0.1',
        '--port',
        String(freePort),
        '--json',
      ],
      { env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    try {
      const rootServe = path.join(home, '.agentfleet', spaceLib.DASHBOARD_SERVE_FILE);
      for (let i = 0; i < 200 && !fs.existsSync(rootServe); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(rootServe), `stderr=${stderr} stdout=${stdout}`);
      assert.doesNotMatch(stderr, /no space specified; serving space/);
      for (let i = 0; i < 80 && !stdout.includes('"ok"'); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const body = JSON.parse(stdout);
      assert.equal(body.space, null);
      assert.equal(body.preselectedSpace, 'zeta');
      assert.equal(body.autoSelectedSpace, undefined);
    } finally {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
    }
  });

  it('dashboard --serve: project .agentfleet.json space preselects only', async () => {
    const net = require('net');
    const { spawn } = require('child_process');
    const spaceLib = require('../lib/space');
    for (const name of ['alpha', 'proj-space']) {
      fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', name), { recursive: true });
      fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', name, 'config.json'), '{}\n');
    }
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-dash-proj-'));
    fs.writeFileSync(
      path.join(proj, '.agentfleet.json'),
      JSON.stringify({ project: 'p', space: 'proj-space' })
    );
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const freePort = probe.address().port;
    await new Promise((r) => probe.close(r));

    const env = { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1' };
    delete env.AGENTFLEET_HOME;
    delete env.AFLT_SPACE;
    const child = spawn(
      process.execPath,
      [afJs, 'dashboard', '--serve', '--host', '127.0.0.1', '--port', String(freePort), '--json'],
      { env, cwd: proj, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    try {
      const rootServe = path.join(home, '.agentfleet', spaceLib.DASHBOARD_SERVE_FILE);
      for (let i = 0; i < 200 && !fs.existsSync(rootServe); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(fs.existsSync(rootServe), `stderr=${stderr} stdout=${stdout}`);
      assert.doesNotMatch(stderr, /no space specified; serving space/);
      for (let i = 0; i < 80 && !stdout.includes('"ok"'); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const body = JSON.parse(stdout);
      assert.equal(body.space, null);
      assert.equal(body.preselectedSpace, 'proj-space');
      assert.equal(body.autoSelectedSpace, undefined);
    } finally {
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
      fs.rmSync(proj, { recursive: true, force: true });
    }
  });

  it('project .agentfleet.json space satisfies the fleet-root gate', () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-proj-'));
    const space = 'proj-space';
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', space), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', space, 'config.json'), '{}\n');
    fs.writeFileSync(
      path.join(proj, '.agentfleet.json'),
      JSON.stringify({ project: 'p', space, loop: '.agentfleet/loop.json' })
    );
    const loopInit = require('../lib/loop-init');
    util.resetSpaceSelection();
    const applied = loopInit.applyProjectSpaceIfNeeded(proj, { env: process.env });
    assert.equal(applied.applied, true);
    assert.equal(util.currentSpaceName(), space);
    const assess = policy.assessFleetSpaceForMutation({ cwd: proj, env: process.env });
    assert.equal(assess.ok, true, assess.message);
    fs.rmSync(proj, { recursive: true, force: true });
  });

  it('aflt ls on fleet root refuses with FLEET_SPACE_REQUIRED and lists spaces', () => {
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'zeta'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'zeta', 'config.json'), '{}\n');
    fs.mkdirSync(path.join(home, '.agentfleet', 'spaces', 'alpha'), { recursive: true });
    fs.writeFileSync(path.join(home, '.agentfleet', 'spaces', 'alpha', 'config.json'), '{}\n');

    const text = af(['ls']);
    assert.notEqual(text.status, 0);
    assert.doesNotMatch(text.stdout + text.stderr, /\(no sessions\)/);
    assert.match(text.stderr, /a space must be specified/i);
    assert.match(text.stderr, /^alpha$/m);
    assert.match(text.stderr, /^zeta$/m);

    const json = af(['ls', '--json']);
    assert.notEqual(json.status, 0);
    const body = JSON.parse(json.stdout);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'FLEET_SPACE_REQUIRED');
    assert.equal(body.current, null);
    assert.deepEqual(body.spaces, ['alpha', 'zeta']);
    assert.match(body.error, /a space must be specified/i);

    const ok = af(['--space', 'alpha', 'ls', '--json']);
    assert.equal(ok.status, 0, ok.stderr);
    const listed = JSON.parse(ok.stdout);
    assert.ok(Array.isArray(listed.sessions));
  });

  it('aflt ls on fleet root with no spaces suggests create', () => {
    const r = af(['ls', '--json']);
    assert.notEqual(r.status, 0);
    const body = JSON.parse(r.stdout);
    assert.equal(body.ok, false);
    assert.equal(body.code, 'FLEET_SPACE_REQUIRED');
    assert.deepEqual(body.spaces, []);
    assert.match(body.error, /no spaces yet — create one with: aflt space create <name>/);
  });

  it('assessFleetSpaceForRead matches mutation hermetic exemption', () => {
    const fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-aus-read-'));
    try {
      const hermetic = {
        ...process.env,
        AGENTFLEET_HOME: fleet,
        AGENTFLEET_TEST_HERMETIC: '1',
      };
      delete hermetic.AFLT_SPACE;
      const ok = policy.assessFleetSpaceForRead({ env: hermetic, cwd: home });
      assert.equal(ok.ok, true);
      assert.equal(ok.reason, 'hermetic-explicit-home');

      const rootEnv = { ...process.env, HOME: home };
      delete rootEnv.AGENTFLEET_HOME;
      delete rootEnv.AFLT_SPACE;
      util.resetSpaceSelection();
      const refused = policy.assessFleetSpaceForRead({ env: rootEnv, cwd: home });
      assert.equal(refused.ok, false);
      assert.equal(refused.code, 'FLEET_SPACE_REQUIRED');
      assert.equal(refused.current, null);
    } finally {
      fs.rmSync(fleet, { recursive: true, force: true });
    }
  });
});

describe('doctor mixed default fleet', () => {
  it('strict fails and non-strict warns when default home is mixed', () => {
    const doctor = require('../lib/doctor');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-doc-mix-'));
    const fleet = path.join(home, '.agentfleet');
    fs.mkdirSync(path.join(fleet, 'loops', 'a'), { recursive: true });
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify({
        version: 1,
        sessions: [
          { id: '1', title: 'a', project: 'one', cwd: '/tmp/one' },
          { id: '2', title: 'b', project: 'two', cwd: '/tmp/two' },
        ],
      })
    );
    const prev = {
      HOME: process.env.HOME,
      AGENTFLEET_HOME: process.env.AGENTFLEET_HOME,
      AFLT_SPACE: process.env.AFLT_SPACE,
    };
    try {
      process.env.HOME = home;
      delete process.env.AGENTFLEET_HOME;
      delete process.env.AFLT_SPACE;
      util.resetSpaceSelection();
      const env = { HOME: home };
      const warn = doctor.mixedDefaultFleetCheck(env, { strict: false });
      assert.equal(warn.status, 'warn');
      const fail = doctor.mixedDefaultFleetCheck(env, { strict: true });
      assert.equal(fail.status, 'fail');
    } finally {
      if (prev.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = prev.HOME;
      if (prev.AGENTFLEET_HOME === undefined) delete process.env.AGENTFLEET_HOME;
      else process.env.AGENTFLEET_HOME = prev.AGENTFLEET_HOME;
      if (prev.AFLT_SPACE === undefined) delete process.env.AFLT_SPACE;
      else process.env.AFLT_SPACE = prev.AFLT_SPACE;
      util.resetSpaceSelection();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('mixed default fleet (lib)', () => {
  let fleet;

  beforeEach(() => {
    fleet = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mixed-'));
    fs.mkdirSync(path.join(fleet, 'loops', 'loop-a'), { recursive: true });
    fs.mkdirSync(path.join(fleet, 'loops', 'loop-b'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(fleet, { recursive: true, force: true });
  });

  it('detects multiple families from sessions and loops', () => {
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [
            { id: 'a', title: 'a', cwd: '/tmp/proj-one', project: 'one' },
            { id: 'b', title: 'b', cwd: '/tmp/proj-two', project: 'two' },
          ],
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(fleet, 'loops', 'loop-a', 'state.json'),
      JSON.stringify({ name: 'loop-a', definition: { project: 'one', cwd: '.' } })
    );
    fs.writeFileSync(
      path.join(fleet, 'loops', 'loop-b', 'state.json'),
      JSON.stringify({ name: 'loop-b', definition: { project: 'three', cwd: '.' } })
    );
    const r = policy.analyzeMixedDefaultFleet(fleet);
    assert.equal(r.mixed, true);
    assert.ok(r.families.length >= 2);
  });

  it('single family is not mixed', () => {
    fs.writeFileSync(
      path.join(fleet, 'sessions.json'),
      JSON.stringify(
        {
          version: 1,
          sessions: [{ id: 'a', title: 'a', cwd: '/tmp/same', project: 'app' }],
        },
        null,
        2
      )
    );
    const r = policy.analyzeMixedDefaultFleet(fleet);
    assert.equal(r.mixed, false);
  });
});
