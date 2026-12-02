'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const util = require('../lib/util');
const spaceRehome = require('../lib/space-rehome');

describe('space rehome', () => {
  let home;
  let prevHome;
  let prevAfHome;
  let prevSpace;
  let prevProbe;

  beforeEach(() => {
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    prevSpace = process.env.AFLT_SPACE;
    prevProbe = process.env.AFLT_NO_PORT_PROBE;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-rehome-'));
    process.env.HOME = home;
    delete process.env.AGENTFLEET_HOME;
    delete process.env.AFLT_SPACE;
    process.env.AFLT_NO_PORT_PROBE = '1';
    util.resetSpaceSelection();
  });

  afterEach(() => {
    util.resetSpaceSelection();
    fs.rmSync(home, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevAfHome === undefined) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
    if (prevSpace === undefined) delete process.env.AFLT_SPACE;
    else process.env.AFLT_SPACE = prevSpace;
    if (prevProbe === undefined) delete process.env.AFLT_NO_PORT_PROBE;
    else process.env.AFLT_NO_PORT_PROBE = prevProbe;
  });

  function fleet() {
    return path.join(home, '.agentfleet');
  }

  function spaceDir(name) {
    return path.join(home, '.agentfleet', 'spaces', name);
  }

  function af(args, extraEnv = {}) {
    return spawnSync(process.execPath, [afJs, ...args], {
      encoding: 'utf8',
      cwd: home,
      env: { ...process.env, HOME: home, AFLT_NO_PORT_PROBE: '1', ...extraEnv },
    });
  }

  function writeSessions(fleetHome, sessions) {
    fs.mkdirSync(fleetHome, { recursive: true });
    fs.writeFileSync(
      path.join(fleetHome, 'sessions.json'),
      JSON.stringify({ version: 1, sessions }, null, 2) + '\n',
      'utf8'
    );
  }

  function seedSession(fleetHome, row, runText = 'log') {
    writeSessions(fleetHome, [row]);
    const runDir = path.join(fleetHome, 'runs', row.id);
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'stdout.txt'), runText, 'utf8');
  }

  it('dry-run prints plan and writes nothing', () => {
    const proj = path.join(home, 'my-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    seedSession(from, {
      id: 'sess-a1',
      title: 'build',
      project: 'myapp',
      cwd: proj,
      status: 'active',
      engine: 'cursor',
    });

    const r = af([
      'space',
      'rehome',
      '--from',
      'default',
      '--group',
      'project',
      '--project',
      'myapp',
      '--to',
      'lab',
      '--dry-run',
      '--json',
    ]);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.dryRun, true);
    assert.equal(out.plan.sessionIds.length, 1);
    assert.equal(fs.existsSync(spaceDir('lab')), false);
    assert.equal(fs.readFileSync(path.join(from, 'sessions.json'), 'utf8').includes('sess-a1'), true);
  });

  it('copy-verify-delete moves sessions and runs; cwds unchanged', () => {
    const proj = path.join(home, 'game');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    const cwdBefore = proj;
    seedSession(from, {
      id: 'sess-move1',
      title: 'worker',
      project: 'game',
      cwd: cwdBefore,
      status: 'done',
      engine: 'cursor',
    });

    const r = af([
      'space',
      'rehome',
      '--from',
      'default',
      '--group',
      'project',
      '--project',
      'game',
      '--to',
      'relocate',
      '--json',
    ]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    const to = spaceDir('relocate');
    const destReg = JSON.parse(fs.readFileSync(path.join(to, 'sessions.json'), 'utf8'));
    assert.equal(destReg.sessions.length, 1);
    assert.equal(destReg.sessions[0].cwd, cwdBefore);
    assert.equal(destReg.sessions[0].id, 'sess-move1');
    assert.equal(fs.existsSync(path.join(to, 'runs', 'sess-move1', 'stdout.txt')), true);
    const srcReg = JSON.parse(fs.readFileSync(path.join(from, 'sessions.json'), 'utf8'));
    assert.equal(srcReg.sessions.length, 0);
    assert.equal(fs.existsSync(path.join(from, 'runs', 'sess-move1')), false);
    assert.equal(fs.existsSync(out.manifestPath), true);
    assert.equal(fs.existsSync(proj), true);
  });

  it('skips test junk and missing cwd', () => {
    const from = fleet();
    const good = path.join(home, 'real-proj');
    fs.mkdirSync(good, { recursive: true });
    const junk = path.join(os.tmpdir(), 'af-pn-repo-abc');
    fs.mkdirSync(junk, { recursive: true });
    writeSessions(from, [
      {
        id: 'good1',
        title: 'ok',
        project: 'mix',
        cwd: good,
        status: 'active',
        engine: 'cursor',
      },
      {
        id: 'junk1',
        title: 'tmp',
        project: 'mix',
        cwd: junk,
        status: 'active',
        engine: 'cursor',
      },
      {
        id: 'ghost1',
        title: 'gone',
        project: 'mix',
        cwd: path.join(home, 'no-such-dir'),
        status: 'active',
        engine: 'cursor',
      },
    ]);
    fs.mkdirSync(path.join(from, 'runs', 'good1'), { recursive: true });

    const plan = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'mix',
      to: 'dst',
    });
    assert.deepEqual(plan.sessionIds, ['good1']);
    assert.equal(plan.skipped.junk.length, 1);
    assert.equal(plan.skipped.missingCwd.length, 1);
  });

  it('refuses destination session id collisions', () => {
    const proj = path.join(home, 'p');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    const to = spaceDir('target');
    fs.mkdirSync(to, { recursive: true });
    seedSession(from, {
      id: 'dup-id',
      title: 'a',
      project: 'x',
      cwd: proj,
      status: 'active',
      engine: 'cursor',
    });
    writeSessions(to, [
      { id: 'dup-id', title: 'b', project: 'x', cwd: proj, status: 'active', engine: 'cursor' },
    ]);

    const r = af([
      'space',
      'rehome',
      '--from',
      'default',
      '--group',
      'project',
      '--project',
      'x',
      '--to',
      'target',
    ]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /collision|refus|overwrite|clobber/i);
  });

  it('undo restores source from manifest backup', () => {
    const proj = path.join(home, 'undo-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    seedSession(from, {
      id: 'sess-undo',
      title: 'u',
      project: 'u-proj',
      cwd: proj,
      status: 'active',
      engine: 'cursor',
    });

    const run = af([
      'space',
      'rehome',
      '--from',
      'default',
      '--group',
      'project',
      '--project',
      'u-proj',
      '--to',
      'away',
      '--json',
    ]);
    assert.equal(run.status, 0, run.stderr);
    const moved = JSON.parse(run.stdout);
    const manifest = moved.manifestPath;

    const to = spaceDir('away');
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(to, 'sessions.json'), 'utf8')).sessions.length,
      1
    );

    const undo = af(['space', 'rehome', '--undo', manifest, '--json']);
    assert.equal(undo.status, 0, undo.stderr);
    const srcReg = JSON.parse(fs.readFileSync(path.join(from, 'sessions.json'), 'utf8'));
    assert.equal(srcReg.sessions.length, 1);
    assert.equal(srcReg.sessions[0].id, 'sess-undo');
    assert.equal(srcReg.sessions[0].cwd, proj);
    assert.equal(fs.existsSync(path.join(from, 'runs', 'sess-undo', 'stdout.txt')), true);
    const destReg = JSON.parse(fs.readFileSync(path.join(to, 'sessions.json'), 'utf8'));
    assert.equal(destReg.sessions.length, 0);
    assert.equal(fs.existsSync(path.join(to, 'runs', 'sess-undo')), false);
  });

  it('moves loop dir and message logs for loop group', () => {
    const proj = path.join(home, 'loop-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    writeSessions(from, [
      {
        id: 'loop-root',
        title: 'loop-demo-root',
        project: 'lp',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
      },
      {
        id: 'loop-phase',
        title: 'loop-demo-develop',
        project: 'lp',
        cwd: proj,
        parent: 'loop-root',
        status: 'active',
        engine: 'cursor',
      },
    ]);
    const loopName = 'demo-loop';
    const loopDir = path.join(from, 'loops', loopName);
    fs.mkdirSync(loopDir, { recursive: true });
    fs.writeFileSync(
      path.join(loopDir, 'state.json'),
      JSON.stringify(
        {
          version: 1,
          name: loopName,
          status: 'running',
          definitionPath: path.join(proj, '.agentfleet', 'loop.json'),
          definition: { name: loopName, cwd: proj, phases: [] },
          loopRootSessionId: 'loop-root',
          phases: { develop: { id: 'develop', sessionId: 'loop-phase' } },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    fs.mkdirSync(path.join(from, 'runs', 'loop-root'), { recursive: true });
    fs.mkdirSync(path.join(from, 'runs', 'loop-phase'), { recursive: true });
    fs.mkdirSync(path.join(from, 'messages'), { recursive: true });
    fs.writeFileSync(path.join(from, 'messages', 'loop-root.jsonl'), '{"test":1}\n', 'utf8');

    const r = af([
      'space',
      'rehome',
      '--from',
      'default',
      '--group',
      'loop',
      '--loop',
      loopName,
      '--to',
      'loopspace',
      '--json',
    ]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const to = spaceDir('loopspace');
    assert.equal(fs.existsSync(path.join(to, 'loops', loopName, 'state.json')), true);
    const st = JSON.parse(fs.readFileSync(path.join(to, 'loops', loopName, 'state.json'), 'utf8'));
    assert.equal(st.definition.cwd, proj);
    assert.equal(st.definitionPath, path.join(proj, '.agentfleet', 'loop.json'));
    assert.equal(fs.existsSync(path.join(to, 'messages', 'loop-root.jsonl')), true);
    assert.equal(fs.existsSync(path.join(from, 'loops', loopName)), false);
  });

  function herdrLiveWarnings(plan) {
    return (plan.warnings || []).filter((w) => w.type === 'herdr-live');
  }

  it('herdr-live: finished tab + stale registry running does not warn', () => {
    const proj = path.join(home, 'finished-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    const sid = 'sess-finished';
    seedSession(from, {
      id: sid,
      title: 'img2img-upscale-workflow',
      project: 'comfy',
      cwd: proj,
      status: 'active',
      engine: 'cursor',
      // Stale after the tab finished — sync was never run
      herdr: { runtime: 'running', address: 't1g', checkedAt: '2026-11-30T00:00:00.000Z' },
    });

    const plan = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'comfy',
      to: 'dst',
      fetchHerdrTerminals: () => ({
        ok: true,
        terminals: [
          {
            address: 't1g',
            name: 'img2img-upscale-workflow',
            state: 'finished',
            reason: 'exited',
            exitCode: 0,
            afId: sid,
            labels: { af_id: sid },
          },
        ],
      }),
    });
    assert.equal(plan.sessionIds.length, 1);
    assert.equal(herdrLiveWarnings(plan).length, 0);
  });

  it('herdr-live: live tab warns even when registry runtime is missing/exited/-', () => {
    const proj = path.join(home, 'live-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    const cases = [
      { id: 'sess-live-missing', title: 'aflti-live-a', herdr: undefined },
      { id: 'sess-live-exited', title: 'aflti-live-b', herdr: { runtime: 'exited' } },
      { id: 'sess-live-dash', title: 'aflti-live-c', herdr: { runtime: '-' } },
    ];
    writeSessions(
      from,
      cases.map((c) => ({
        id: c.id,
        title: c.title,
        project: 'liveapp',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        ...(c.herdr ? { herdr: c.herdr } : {}),
      }))
    );
    for (const c of cases) {
      fs.mkdirSync(path.join(from, 'runs', c.id), { recursive: true });
    }

    const terminals = cases.map((c, i) => ({
      address: `t${10 + i}`,
      name: c.title,
      state: 'live',
      afId: c.id,
      labels: { af_id: c.id },
      agent: 'env',
      foreground: { name: 'cursor-agent', pid: 4242 },
    }));

    const plan = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'liveapp',
      to: 'dst',
      fetchHerdrTerminals: () => ({ ok: true, terminals }),
    });
    const warns = herdrLiveWarnings(plan);
    assert.equal(warns.length, 3, JSON.stringify(warns));
    assert.deepEqual(
      warns.map((w) => w.id).sort(),
      cases.map((c) => c.id).sort()
    );
  });

  it('herdr-live: shell-only live tab warns', () => {
    const proj = path.join(home, 'shell-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    const sid = 'sess-shell';
    seedSession(from, {
      id: sid,
      title: 'shell-only',
      project: 'shellapp',
      cwd: proj,
      status: 'active',
      engine: 'cursor',
      herdr: { runtime: 'exited' },
    });

    const plan = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'shellapp',
      to: 'dst',
      fetchHerdrTerminals: () => ({
        ok: true,
        terminals: [
          {
            address: 't20',
            name: 'shell-only',
            state: 'live',
            afId: sid,
            labels: { af_id: sid },
            agent: null,
            foreground: { name: 'zsh', pid: 99 },
          },
        ],
      }),
    });
    const warns = herdrLiveWarnings(plan);
    assert.equal(warns.length, 1);
    assert.equal(warns[0].id, sid);
  });

  it('herdr-live: alive runPid warns; dead runPid with no live tab does not', () => {
    const proj = path.join(home, 'pid-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    writeSessions(from, [
      {
        id: 'sess-alive-pid',
        title: 'headless-alive',
        project: 'pidapp',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        runPid: process.pid,
        herdr: { runtime: 'exited' },
      },
      {
        id: 'sess-dead-pid',
        title: 'headless-dead',
        project: 'pidapp',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        runPid: 2147483646,
        herdr: { runtime: 'running' },
      },
    ]);
    fs.mkdirSync(path.join(from, 'runs', 'sess-alive-pid'), { recursive: true });
    fs.mkdirSync(path.join(from, 'runs', 'sess-dead-pid'), { recursive: true });

    const plan = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'pidapp',
      to: 'dst',
      // No matching live tabs
      fetchHerdrTerminals: () => ({ ok: true, terminals: [] }),
    });
    const warns = herdrLiveWarnings(plan);
    assert.equal(warns.length, 1, JSON.stringify(warns));
    assert.equal(warns[0].id, 'sess-alive-pid');
  });

  it('herdr-live: hc failure does not warn from stale registry runtime; still warns for alive runPid', () => {
    const proj = path.join(home, 'hcfail-proj');
    fs.mkdirSync(proj, { recursive: true });
    const from = fleet();
    writeSessions(from, [
      {
        id: 'sess-stale-only',
        title: 'stale-reg',
        project: 'hcfail',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        herdr: { runtime: 'running', address: 't99', checkedAt: '2026-11-30T00:00:00.000Z' },
      },
      {
        id: 'sess-stale-and-pid',
        title: 'stale-plus-pid',
        project: 'hcfail',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        runPid: process.pid,
        herdr: { runtime: 'shell' },
      },
    ]);
    fs.mkdirSync(path.join(from, 'runs', 'sess-stale-only'), { recursive: true });
    fs.mkdirSync(path.join(from, 'runs', 'sess-stale-and-pid'), { recursive: true });

    const planFail = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'hcfail',
      to: 'dst',
      fetchHerdrTerminals: () => ({ ok: false, error: 'hc ls exited 1: server not running', terminals: [] }),
    });
    assert.equal(planFail.refused, false);
    assert.equal(planFail.sessionIds.length, 2);
    const warns = herdrLiveWarnings(planFail);
    assert.equal(warns.length, 1, JSON.stringify(warns));
    assert.equal(warns[0].id, 'sess-stale-and-pid');

    // Default hermetic AGENTFLEET_HC_BIN fail-closed stub must behave the same
    // (no injectable fetch): no false positive from stale registry alone.
    writeSessions(from, [
      {
        id: 'sess-stale-default-hc',
        title: 'stale-default',
        project: 'hcfail2',
        cwd: proj,
        status: 'active',
        engine: 'cursor',
        herdr: { runtime: 'running' },
      },
    ]);
    fs.mkdirSync(path.join(from, 'runs', 'sess-stale-default-hc'), { recursive: true });
    const planDefaultHc = spaceRehome.planRehome({
      from: 'default',
      group: 'project',
      project: 'hcfail2',
      to: 'dst2',
    });
    assert.equal(herdrLiveWarnings(planDefaultHc).length, 0);
    assert.equal(planDefaultHc.sessionIds.length, 1);
  });
});
