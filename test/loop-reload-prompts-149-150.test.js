'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const pp = require('../lib/protected-paths');
const loopPrompt = require('../lib/loop-prompt');
const loopSnapshot = require('../lib/loop-snapshot');
const configReload = require('../lib/loop-config-reload');

function git(dir, args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8' }
  );
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function freshLoop() {
  for (const m of ['../lib/loop', '../lib/loop-prompt', '../lib/loop-config-reload', '../lib/protected-paths']) {
    try {
      delete require.cache[require.resolve(m)];
    } catch (_) {
      /* ignore */
    }
  }
  return require('../lib/loop');
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function phase(id, extra = {}) {
  return {
    id,
    engine: 'cursor',
    promptFile: `prompts/${id}.md`,
    eval: { command: ['true'], exitCode: 0 },
    maxFixAttempts: 1,
    onPass: 'none',
    ...extra,
  };
}

function baseDefinition(repo, extra = {}) {
  return {
    name: 'rp',
    cwd: repo,
    engine: 'cursor',
    allow: { commit: false, merge: false, push: false },
    budget: { maxRuns: 10, maxHours: 1 },
    protected: { paths: ['.agentfleet/**', 'prompts/**'] },
    promptPreambleFile: 'prompts/preamble.md',
    phases: [
      phase('m0'),
      {
        id: 'm1',
        engine: 'cursor',
        session: 'loop-rp-m1',
        prompt: 'inline second',
        eval: { command: ['true'], exitCode: 0 },
        maxFixAttempts: 1,
        onPass: 'none',
      },
    ],
    ...extra,
  };
}

describe('loop-prompt: shared prompts and @include (#150)', () => {
  let repo;
  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-lp-')));
    fs.mkdirSync(path.join(repo, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'prompts', 'preamble.md'), 'Shared rules for every phase.\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'm0.md'), 'Build milestone zero.\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'part-a.md'), 'Included chunk.\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'with-inc.md'), '@include part-a.md\nTail.\n');
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('composes preamble, phase file, footer, and merged acceptance', () => {
    const def = {
      cwd: repo,
      acceptance: 'Loop-wide done.',
      promptPreamble: 'Inline preamble.',
      promptFooterFile: path.join(repo, 'prompts', 'part-a.md'),
      phases: [{ id: 'm0', prompt: 'Do work.', acceptance: 'Tests pass.' }],
    };
    const body = loopPrompt.composePhasePromptBody(def, def.phases[0]);
    assert.match(body, /Inline preamble\./);
    assert.match(body, /Do work\./);
    assert.match(body, /Included chunk\./);
    assert.match(body, /Loop-wide done\./);
    assert.match(body, /Tests pass\./);
  });

  it('@include resolves inside workspace and rejects escapes', () => {
    const text = loopPrompt.expandIncludes('@include part-a.md', {
      workspace: repo,
      fromFile: path.join(repo, 'prompts', 'with-inc.md'),
    });
    assert.match(text, /Included chunk/);
    assert.throws(
      () =>
        loopPrompt.expandIncludes('@include /etc/passwd', {
          workspace: repo,
          fromFile: path.join(repo, 'prompts', 'x.md'),
        }),
      /escapes the loop workspace/
    );
  });

  it('detects include cycles and missing files', () => {
    fs.writeFileSync(path.join(repo, 'prompts', 'a.md'), '@include b.md\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'b.md'), '@include a.md\n');
    assert.throws(
      () =>
        loopPrompt.expandIncludes(fs.readFileSync(path.join(repo, 'prompts', 'a.md'), 'utf8'), {
          workspace: repo,
          fromFile: path.join(repo, 'prompts', 'a.md'),
        }),
      /cycle/
    );
    assert.throws(
      () =>
        loopPrompt.expandIncludes('@include missing.md', {
          workspace: repo,
          fromFile: path.join(repo, 'prompts', 'x.md'),
        }),
      /not found/
    );
  });

  it('validate accepts loop preamble/footer and composed dry-run preview', () => {
    const loop = freshLoop();
    const file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo));
    const v = loop.validateFile(file, { checkCwd: false });
    assert.equal(v.ok, true, (v.errors || []).join('; '));
    const plan = loop.planDryRun(v.definition, file, {});
    assert.equal(plan.sharedPrompt, 'preamble');
    assert.ok(plan.phases[0].composedPromptPreview.includes('Shared rules'));
    assert.ok(plan.phases[0].promptFingerprint.startsWith('sha256:prompt:'));
  });
});

describe('loop reload: multi-file approvedConfig (#149)', () => {
  let home;
  let repo;
  let file;
  let env;
  let loop;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-rp-home-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-rp-cwd-')));
    fs.mkdirSync(path.join(repo, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'prompts', 'preamble.md'), 'RULES v1\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'm0.md'), 'step v1\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'm1.md'), 'step v1\n');
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    env = { ...process.env };
    git(repo, ['init', '-q', '-b', 'main']);
    file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo, { phases: [phase('m0'), phase('m1')] }));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
    loop = freshLoop();
    const validated = loop.validateFile(file, { env, checkCwd: false });
    assert.equal(validated.ok, true, (validated.errors || []).join('; '));
    const state = loop.createInitialState(validated.definition, { definitionPath: file });
    state.status = 'running';
    state.phaseId = 'm0';
    state.phases.m0.status = 'pending';
    loop.saveState(state, { env });
    writeJson(loop.definitionSnapshotPath('rp', { env }), state.definition);
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('approvedConfig lists loop.json and prompt files; single-file state still exempts', () => {
    const relLoop = '.agentfleet/loop.json';
    const relPrompt = 'prompts/m0.md';
    const base = git(repo, ['rev-parse', 'HEAD']);
    const patterns = ['.agentfleet/**', 'prompts/**'];

    const loopText = fs.readFileSync(file, 'utf8');
    const validated = loop.validateFile(file, { env, checkCwd: false });
    const approved = loopPrompt.buildApprovedConfigFiles(repo, file, loopText, validated.definition);
    assert.ok(approved.some((f) => f.path === relLoop));
    assert.ok(approved.some((f) => f.path === relPrompt));
    assert.ok(approved.some((f) => f.path === 'prompts/preamble.md'));

    const approvedConfig = {
      path: relLoop,
      hash: pp.hashLoopConfig(loopText),
      files: approved,
    };
    fs.writeFileSync(path.join(repo, relPrompt), 'step v2\n');
    assert.deepEqual(pp.findViolations(repo, base, patterns, { approvedConfig }), [relPrompt]);
    fs.writeFileSync(path.join(repo, relPrompt), 'step v1\n');
    assert.deepEqual(pp.findViolations(repo, base, patterns, { approvedConfig }), []);

    const legacy = { path: relLoop, hash: pp.hashLoopConfig(loopText) };
    assert.deepEqual(pp.findViolations(repo, base, ['.agentfleet/**'], { approvedConfig: legacy }), []);
  });

  it('reload summary reports prompt text when only file body changes', () => {
    const state = loop.loadState('rp', { env });
    const snapDst = path.join(home, 'loops', 'rp', 'prompts', 'm0-prompts-m0.md');
    fs.mkdirSync(path.dirname(snapDst), { recursive: true });
    fs.writeFileSync(snapDst, 'step v1\n');
    state.definition.phases[0].promptSnapshot = snapDst;
    loop.saveState(state, { env });
    fs.writeFileSync(path.join(repo, 'prompts', 'm0.md'), 'step EDITED\n');
    const dry = loop.reloadLoopConfig('rp', { env, dryRun: true });
    assert.equal(dry.ok, true, dry.error);
    assert.ok(
      dry.summary.includes('phase m0 changed: prompt text') ||
        dry.changes.changedPhases.some((p) => p.id === 'm0' && p.keys.includes('prompt text')),
      dry.summary
    );
  });

  it('mid-phase prompt edit is allowed after reload approves prompt files', async () => {
    const stub = path.join(home, 'cursor-stub');
    fs.writeFileSync(stub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    env.AGENTFLEET_CURSOR_BIN = stub;
    loop = freshLoop();

    let duringRun = false;
    const seams = {
      env,
      allowExisting: true,
      ensureSession: async () => ({ id: 's1', title: 't', engine: 'cursor', cwd: repo, status: 'active' }),
      runPrompt: async () => {
        if (!duringRun) {
          duringRun = true;
          fs.writeFileSync(path.join(repo, 'prompts', 'm0.md'), 'step MID\n');
          fs.writeFileSync(path.join(repo, 'prompts', 'preamble.md'), 'RULES MID\n');
          const reload = loop.reloadLoopConfig('rp', { env });
          assert.equal(reload.ok, true, reload.error);
          assert.ok(reload.approvedConfig.files.length >= 2);
        }
        return { code: 0, timedOut: false, stdout: 'ok', stderr: '', outPath: null, runId: 'r1' };
      },
      runEval: async () => ({ code: 0, timedOut: false, stdout: 'pass', stderr: '', cwd: repo }),
    };

    const def = readJson(file);
    def.phases = [phase('m0')];
    writeJson(file, def);
    const validated = loop.validateFile(file, { env, checkCwd: false });
    loop.saveState(
      { ...loop.createInitialState(validated.definition, { definitionPath: file, active: true }), name: 'rp' },
      { env }
    );

    const r = await loop.runFromFile(file, { fresh: true, ...seams });
    assert.equal(r.status, 'completed', r.error);
    const events = r.state.history.map((h) => h.event);
    assert.ok(events.includes('loop.config.reloaded'));
    assert.ok(!events.includes('loop.phase.protected_violation'));
    assert.ok(r.state.approvedConfig.files.length >= 2);
  });
});

describe('resolved @include snapshots and reload diffing (#149 QA)', () => {
  let home;
  let repo;
  let env;
  let loop;

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-inc-home-')));
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-inc-cwd-')));
    fs.mkdirSync(path.join(repo, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'prompts', 'part-a.md'), 'INCLUDE v1\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'wrapper.md'), '@include part-a.md\n');
    fs.writeFileSync(path.join(repo, 'prompts', 'preamble.md'), 'RULES\n');
    process.env.HOME = home;
    process.env.AGENTFLEET_HOME = home;
    env = { ...process.env };
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
    loop = freshLoop();
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('snapshot stores resolved text so live @include edits do not leak into frozen phases', () => {
    const def = baseDefinition(repo, {
      promptPreambleFile: path.join(repo, 'prompts/preamble.md'),
      phases: [phase('m0', { promptFile: path.join(repo, 'prompts/wrapper.md') })],
    });
    const loopDir = path.join(home, 'loops', 'rp', 'prompts');
    fs.mkdirSync(loopDir, { recursive: true });
    loopSnapshot.snapshotLoopFiles(def, path.join(home, 'loops', 'rp'), { refresh: true });
    assert.match(fs.readFileSync(def.phases[0].promptSnapshot, 'utf8'), /INCLUDE v1/);
    assert.doesNotMatch(fs.readFileSync(def.phases[0].promptSnapshot, 'utf8'), /@include/);
    const frozen = loopPrompt.composePhasePromptBody(def, def.phases[0], { preferSourceFiles: false });
    fs.writeFileSync(path.join(repo, 'prompts', 'part-a.md'), 'INCLUDE v99\n');
    const again = loopPrompt.composePhasePromptBody(def, def.phases[0], { preferSourceFiles: false });
    assert.equal(frozen, again);
    const live = loopPrompt.composePhasePromptBody(def, def.phases[0], { preferSourceFiles: true });
    assert.match(live, /INCLUDE v99/);
  });

  it('loop reload dry-run detects @include-only edits and lists include in approved files', () => {
    const file = path.join(repo, '.agentfleet', 'loop.json');
    writeJson(file, baseDefinition(repo, { phases: [phase('m0', { promptFile: 'prompts/wrapper.md' })] }));
    const validated = loop.validateFile(file, { env, checkCwd: false });
    const state = loop.createInitialState(validated.definition, { definitionPath: file });
    state.status = 'running';
    state.phaseId = 'm0';
    loopSnapshot.snapshotLoopFiles(state.definition, path.join(home, 'loops', 'rp'), { refresh: true });
    loop.saveState(state, { env });
    fs.writeFileSync(path.join(repo, 'prompts', 'part-a.md'), 'INCLUDE CHANGED\n');
    const dry = loop.reloadLoopConfig('rp', { env, dryRun: true });
    assert.equal(dry.ok, true, dry.error);
    assert.equal(dry.changes.empty, false);
    assert.ok(
      dry.summary.includes('prompt text') || dry.changes.changedPhases.some((p) => p.keys.includes('prompt text')),
      dry.summary
    );
    assert.ok(dry.approvedConfig.files.some((f) => f.path === 'prompts/part-a.md'));
  });

  it('reload summary is empty when only runtime snapshot fields differ on loop-level files', () => {
    const fileDef = baseDefinition(repo);
    const stored = {
      ...fileDef,
      promptPreambleSnapshot: path.join(home, 'loops', 'rp', 'prompts', 'snap-preamble.md'),
      promptPreambleSource: path.join(repo, 'prompts', 'preamble.md'),
    };
    const changes = configReload.summarizeChanges(stored, { ...fileDef, phases: stored.phases });
    assert.equal(changes.empty, true, JSON.stringify(changes, null, 2));
    assert.equal(changes.topLevel.length, 0);
    assert.equal(changes.sharedFileRoles.length, 0);
  });
});

describe('protected paths symlink roots', () => {
  it('realpath /tmp vs /private/tmp does not false-positive violations', () => {
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'af-sym-')));
    try {
      git(repo, ['init', '-q', '-b', 'main']);
      const prompts = path.join(repo, 'prompts');
      fs.mkdirSync(prompts, { recursive: true });
      fs.writeFileSync(path.join(prompts, 'a.md'), 'a\n');
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', 'init']);
      const base = git(repo, ['rev-parse', 'HEAD']);
      const altCwd = fs.existsSync('/private' + repo) ? '/private' + repo : repo;
      fs.writeFileSync(path.join(repo, 'prompts', 'a.md'), 'b\n');
      const approved = {
        path: 'prompts/a.md',
        hash: loopPrompt.hashPromptContent('b\n'),
        files: [{ path: 'prompts/a.md', hash: loopPrompt.hashPromptContent('b\n'), kind: 'prompt' }],
      };
      const hits = pp.findViolationsDetailed(repo, base, ['prompts/**'], { approvedConfig: approved });
      assert.deepEqual(hits, []);
      if (altCwd !== repo) {
        const hitsAlt = pp.findViolationsDetailed(altCwd, base, ['prompts/**'], { approvedConfig: approved });
        assert.deepEqual(hitsAlt, []);
      }
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});