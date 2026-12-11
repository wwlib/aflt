'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function clearMods() {
  for (const m of ['../lib/loop', '../lib/registry', '../lib/config', '../lib/memory', '../lib/notify']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
}

describe('needs-human.json is resolved when the loop leaves needs_human (#47)', () => {
  let home;
  let fleet;
  let cwd;
  let prev;

  beforeEach(() => {
    clearMods();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nh-home-'));
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'af-nh-cwd-'));
    spawnSync('git', ['init'], { cwd, encoding: 'utf8' });
    fs.writeFileSync(path.join(cwd, 'README.md'), '# nh\n');
    spawnSync('git', ['-C', cwd, 'add', 'README.md'], { encoding: 'utf8' });
    spawnSync('git', ['-C', cwd, 'commit', '-m', 'init'], { encoding: 'utf8' });
    prev = { HOME: process.env.HOME, AGENTFLEET_HOME: process.env.AGENTFLEET_HOME };
    fleet = path.join(home, 'fleet');
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = fleet;
    fs.mkdirSync(fleet, { recursive: true });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
    clearMods();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  function def(name, extraPhases = []) {
    return {
      name,
      cwd,
      project: 'demo',
      engine: 'cursor',
      allow: { commit: false, merge: false, push: false },
      budget: { maxRuns: 20, maxHours: 1 },
      escalation: { afterFailedRounds: 3, event: 'loop.needs_human' },
      phases: [
        {
          id: 'p1',
          session: `${name}-p1`,
          prompt: 'do it',
          eval: { command: ['false'], exitCode: 0 },
          maxFixAttempts: 1,
          onPass: 'none',
        },
        ...extraPhases,
      ],
    };
  }

  function harness(evalCode = 1) {
    return {
      env: process.env,
      fresh: true,
      ensureSession: async () => ({ id: 'sess-nh', title: 'nh-p1', engine: 'cursor', cwd, status: 'active' }),
      runPrompt: async () => ({ code: 0, timedOut: false, stdout: 'ok', stderr: '' }),
      runEval: async () => ({ code: evalCode, timedOut: false, stdout: evalCode ? 'RED' : 'green', stderr: '', cwd }),
    };
  }

  function loopFiles(loop, name) {
    return fs.readdirSync(path.dirname(loop.needsHumanPath(name)));
  }

  function resolvedFiles(loop, name) {
    return loopFiles(loop, name).filter((f) => /^needs-human\.resolved-.+\.json$/.test(f));
  }

  function readResolved(loop, name) {
    const files = resolvedFiles(loop, name);
    assert.equal(files.length, 1, files.join(','));
    return JSON.parse(fs.readFileSync(path.join(path.dirname(loop.needsHumanPath(name)), files[0]), 'utf8'));
  }

  async function toNeedsHuman(loop, name, extraPhases) {
    const r = await loop.runLoop(def(name, extraPhases), harness());
    assert.equal(r.status, 'needs_human');
    assert.ok(fs.existsSync(loop.needsHumanPath(name)));
  }

  it('resume renames the file and stamps resolvedAt / resolvedStatus / resolvedBy', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-resume');
    const resumed = await loop.resumeLoop('nh-resume', { ...harness(0), fresh: false, resume: true });
    assert.equal(resumed.status, 'completed');
    assert.ok(!fs.existsSync(loop.needsHumanPath('nh-resume')));
    const data = readResolved(loop, 'nh-resume');
    assert.equal(data.phaseId, 'p1');
    assert.ok(data.nextStep && data.nextStep.resume);
    assert.ok(!Number.isNaN(Date.parse(data.resolvedAt)));
    assert.equal(data.resolvedStatus, 'running');
    assert.equal(data.resolvedBy, 'resume');
    assert.equal(loop.statusReport('nh-resume').staleNeedsHuman, false);
  });

  it('requestResume (force) resolves the file with status pending', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-req');
    const r = loop.requestResume('nh-req', { env: process.env, force: true });
    assert.equal(r.ok, true);
    assert.ok(!fs.existsSync(loop.needsHumanPath('nh-req')));
    const data = readResolved(loop, 'nh-req');
    assert.equal(data.resolvedStatus, 'pending');
    assert.equal(data.resolvedBy, 'resume');
  });

  it('retry resolves the file', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-retry');
    const r = loop.retryPhase('nh-retry', { env: process.env });
    assert.equal(r.ok, true, r.error);
    assert.ok(!fs.existsSync(loop.needsHumanPath('nh-retry')));
    const data = readResolved(loop, 'nh-retry');
    assert.equal(data.resolvedBy, 'retry');
    assert.equal(data.resolvedStatus, r.status);
  });

  it('stop resolves the file', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-stop');
    const r = loop.requestStop('nh-stop', { env: process.env });
    assert.equal(r.status, 'stopped');
    assert.ok(!fs.existsSync(loop.needsHumanPath('nh-stop')));
    const data = readResolved(loop, 'nh-stop');
    assert.equal(data.resolvedBy, 'stop');
    assert.equal(data.resolvedStatus, 'stopped');
  });

  it('continue resolves a leftover file on a completed loop', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-cont');
    await loop.resumeLoop('nh-cont', { ...harness(0), fresh: false, resume: true });
    for (const f of resolvedFiles(loop, 'nh-cont')) {
      fs.unlinkSync(path.join(path.dirname(loop.needsHumanPath('nh-cont')), f));
    }
    fs.writeFileSync(loop.needsHumanPath('nh-cont'), JSON.stringify({ loop: 'nh-cont', phaseId: 'p1' }));
    const extra = [
      { id: 'p2', session: 'nh-cont-p2', prompt: 'more', eval: { command: ['true'], exitCode: 0 }, maxFixAttempts: 1, onPass: 'none' },
    ];
    const r = await loop.runLoop(def('nh-cont', extra), { ...harness(0), fresh: false, continue: true });
    assert.equal(r.status, 'completed', r.error);
    assert.ok(!fs.existsSync(loop.needsHumanPath('nh-cont')));
    const data = readResolved(loop, 'nh-cont');
    assert.equal(data.resolvedBy, 'continue');
    assert.equal(data.resolvedStatus, 'running');
  });

  it('status flags a manually restored stale file and ignores resolved files', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-stale');
    await loop.resumeLoop('nh-stale', { ...harness(0), fresh: false, resume: true });
    assert.equal(resolvedFiles(loop, 'nh-stale').length, 1);
    assert.equal(loop.statusReport('nh-stale').staleNeedsHuman, false);

    fs.writeFileSync(loop.needsHumanPath('nh-stale'), JSON.stringify({ loop: 'nh-stale', lastError: 'old' }));
    const report = loop.statusReport('nh-stale');
    assert.equal(report.status, 'completed');
    assert.equal(report.staleNeedsHuman, true);
    const list = loop.statusReport(null);
    assert.equal(list.loops.find((l) => l.name === 'nh-stale').staleNeedsHuman, true);

    const env = { ...process.env, HOME: home, AGENTFLEET_HOME: fleet };
    const text = spawnSync(process.execPath, [afJs, 'loop', 'status', 'nh-stale'], { env, encoding: 'utf8' });
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /needs-human\.json is stale \(status=completed\)/);
    const json = spawnSync(process.execPath, [afJs, 'loop', 'status', 'nh-stale', '--json'], { env, encoding: 'utf8' });
    assert.equal(json.status, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).staleNeedsHuman, true);
  });

  it('a needs_human loop with its file is not stale', async () => {
    const loop = require('../lib/loop');
    await toNeedsHuman(loop, 'nh-live');
    assert.equal(loop.statusReport('nh-live').staleNeedsHuman, false);
  });

  it('is idempotent, avoids name clashes, and keeps the 5 newest resolved files', () => {
    const loop = require('../lib/loop');
    const name = 'nh-idem';
    const file = loop.needsHumanPath(name);
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    assert.deepEqual(loop.resolveNeedsHumanFile(name, { status: 'running', resolvedBy: 'resume' }), {
      ok: true,
      resolved: false,
    });
    const RealDate = Date;
    const fixed = 1_800_000_000_000;
    global.Date = class extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [fixed]));
      }
      static now() {
        return fixed;
      }
    };
    try {
      for (let i = 0; i < 7; i++) {
        fs.writeFileSync(file, JSON.stringify({ n: i }));
        const r = loop.resolveNeedsHumanFile(name, { status: 'running', resolvedBy: 'resume' });
        assert.equal(r.resolved, true);
        assert.ok(!fs.existsSync(file));
      }
    } finally {
      global.Date = RealDate;
    }
    const kept = resolvedFiles(loop, name);
    assert.equal(kept.length, 5, kept.join(','));
    assert.ok(kept.some((f) => /-\d+\.json$/.test(f)), kept.join(','));
    const ns = kept.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).n).sort();
    assert.deepEqual(ns, [2, 3, 4, 5, 6]);
    assert.equal(loop.resolveNeedsHumanFile(name, { status: 'running' }).resolved, false);
  });

  for (const mtimes of ['tied', 'reversed']) {
    it(`prunes by filename stamp and clash suffix, not mtime (${mtimes} mtimes, #77)`, () => {
      const loop = require('../lib/loop');
      const name = `nh-prune-${mtimes}`;
      const file = loop.needsHumanPath(name);
      const dir = path.dirname(file);
      fs.mkdirSync(dir, { recursive: true });
      const ordered = [
        'needs-human.resolved-20200101T000000000Z.json',
        'needs-human.resolved-20200101T000000000Z-2.json',
        'needs-human.resolved-20200101T000000000Z-3.json',
        'needs-human.resolved-20200102T000000000Z.json',
        'needs-human.resolved-20200102T000000000Z-2.json',
        'needs-human.resolved-20200102T000000000Z-10.json',
        'needs-human.resolved-20200103T000000000Z.json',
      ];
      const base = Date.UTC(2020, 5, 1) / 1000;
      ordered.forEach((f, i) => {
        const full = path.join(dir, f);
        fs.writeFileSync(full, JSON.stringify({ f }));
        const t = mtimes === 'tied' ? base : base + (ordered.length - i) * 60;
        fs.utimesSync(full, t, t);
      });

      // The newly resolved file has the newest mtime but the oldest stamp.
      const RealDate = Date;
      const fixed = RealDate.UTC(2019, 11, 31);
      global.Date = class extends RealDate {
        constructor(...args) {
          super(...(args.length ? args : [fixed]));
        }
        static now() {
          return fixed;
        }
      };
      let r;
      try {
        fs.writeFileSync(file, JSON.stringify({ n: 'new' }));
        r = loop.resolveNeedsHumanFile(name, { status: 'running', resolvedBy: 'resume' });
      } finally {
        global.Date = RealDate;
      }
      assert.equal(r.resolved, true);
      assert.equal(path.basename(r.path), 'needs-human.resolved-20191231T000000000Z.json');
      assert.deepEqual(resolvedFiles(loop, name).sort(), ordered.slice(2).sort());
    });
  }

  it('never throws when the file cannot be read', () => {
    const loop = require('../lib/loop');
    const file = loop.needsHumanPath('nh-bad');
    fs.mkdirSync(file, { recursive: true });
    const origWrite = process.stderr.write;
    let warned = '';
    process.stderr.write = (chunk) => {
      warned += String(chunk);
      return true;
    };
    let r;
    try {
      r = loop.resolveNeedsHumanFile('nh-bad', { status: 'running', resolvedBy: 'resume' });
    } finally {
      process.stderr.write = origWrite;
    }
    assert.equal(r.ok, false);
    assert.match(warned, /could not resolve needs-human\.json/);
  });
});
