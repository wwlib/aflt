'use strict';

/**
 * Prechecks: the zip/unzip programs (zip and delete a space) and the git
 * identity (the wizard's commits). Hermetic: temp dirs, a fake PATH, and a git
 * with no global or system config.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const prechecks = require('../lib/prechecks');
const util = require('../lib/util');
const flow = require('../lib/interactive/wizard/start-flow');
const ex = require('../lib/interactive/wizard/executor');
const { listRecipes } = require('../lib/interactive/wizard/loader');
const { createLiveStore } = require('../lib/interactive/live/store');
const { createSpaceAdmin } = require('../lib/interactive/live/space-admin');
const keymap = require('../lib/interactive/live/keymap');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function gitPath() {
  const r = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** An env where git sees no identity at all: no global or system config, no GIT_* or EMAIL. */
function bareGitEnv(home) {
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(k)) delete env[k];
  delete env.EMAIL;
  return env;
}

describe('archive tools (zip and unzip)', () => {
  const onlyZip = (cmd) => (cmd === 'zip' ? '/usr/bin/zip' : null);
  const none = () => null;
  const both = (cmd) => '/usr/bin/' + cmd;

  it('names each missing program, in the order zip, unzip', () => {
    assert.deepEqual(prechecks.missingArchiveTools({}, none), ['zip', 'unzip']);
    assert.deepEqual(prechecks.missingArchiveTools({}, onlyZip), ['unzip']);
    assert.deepEqual(prechecks.missingArchiveTools({}, both), []);
  });

  it('the message says what is missing, how to install it, and that nothing was changed', () => {
    const st = prechecks.archiveToolsStatus({}, { which: none });
    assert.equal(st.ok, false);
    const text = st.lines.join('\n');
    assert.match(text, /zip. and .unzip. are not installed/);
    assert.match(text, /sudo apt install zip unzip/);
    assert.match(text, /brew install zip unzip/);
    assert.match(text, /Nothing was zipped or deleted/);
    const one = prechecks.archiveToolsStatus({}, { which: onlyZip }).lines.join('\n');
    assert.match(one, /unzip. is not installed/);
    assert.deepEqual(prechecks.archiveToolsStatus({}, { which: both }), { ok: true, missing: [], lines: [] });
  });

  it('the doctor row is a warning when a program is missing, ok otherwise', () => {
    const warn = prechecks.archiveToolsCheck({}, { which: none });
    assert.equal(warn.name, 'archive_tools');
    assert.equal(warn.status, 'warn');
    assert.equal(warn.ok, false);
    assert.match(warn.detail, /zip and unzip not found/);
    assert.equal(prechecks.archiveToolsCheck({}, { which: both }).status, 'ok');
  });
});

describe('S (zip and delete): the zip check comes first', () => {
  let tmp;
  let saved;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-prechk-live-'));
    saved = process.env.PATH;
  });
  afterEach(() => {
    process.env.PATH = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function storeWith(spaceAdmin, calls) {
    const store = createLiveStore({
      spaceAdmin,
      services: { requestRefresh: () => {} },
    });
    store.setSnapshot({
      spaces: [{ name: 'alpha', loops: 0, sessions: 1 }],
      projects: ['alpha'],
      loops: { ok: true, loops: [] },
      sessions: [{ id: 's1', title: 's1', space: 'alpha', home: '/h', status: 'active', cwd: '/h' }],
    });
    store.state.selectedKey = 'session:alpha/s1';
    return store;
  }

  it('without the tools, S opens a notice with install hints and never opens the space picker', async () => {
    const calls = [];
    const admin = {
      tools: () => ({ ok: false, lines: prechecks.archiveToolsStatus({}, { which: () => null }).lines }),
      precheck: (n) => (calls.push(['precheck', n]), { ok: true, blockers: [] }),
      zip: (n) => (calls.push(['zip', n]), { ok: false, message: 'no' }),
    };
    const store = storeWith(admin, calls);
    await store.handleToken('S');
    const o = store.state.overlay;
    assert.equal(o && o.type, 'notice');
    assert.match(o.title, /Can't zip and delete a space yet/);
    assert.match(o.lines.join('\n'), /sudo apt install zip unzip/);
    assert.deepEqual(calls, []);
  });

  it('with the tools, S opens the space picker as before', async () => {
    const admin = { tools: () => ({ ok: true, lines: [] }) };
    const store = storeWith(admin, []);
    await store.handleToken('S');
    assert.equal(store.state.overlay.type, 'spaces');
  });

  it('the real space admin reports what its lookup cannot find, and passes when both are found', () => {
    const missing = createSpaceAdmin({ env: {}, which: () => null }).tools();
    assert.equal(missing.ok, false);
    assert.match(missing.lines.join('\n'), /zip. and .unzip. are not installed/);
    assert.equal(createSpaceAdmin({ env: {}, which: (n) => '/usr/bin/' + n }).tools().ok, true);
    assert.equal(createSpaceAdmin({ env: {}, which: (n) => (n === 'zip' ? '/usr/bin/zip' : null) }).tools().lines[0].includes('unzip'), true);
  });

  it('startSpaceRetire (reached without the picker) also stops on missing tools before any step', async () => {
    const calls = [];
    const admin = {
      tools: () => ({ ok: false, lines: ['x'] }),
      precheck: (n) => (calls.push(['precheck', n]), { ok: true, blockers: [] }),
    };
    const store = storeWith(admin, calls);
    await store.handleToken('S');
    assert.equal(store.state.overlay.type, 'notice');
    assert.deepEqual(calls, []);
  });
});

describe('git identity', () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-prechk-git-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const cfg = (values) => (key) => ({ value: values[key] || '' });

  it('is ok when user.name and user.email are both set', () => {
    const st = prechecks.gitIdentityStatus({ cwd: tmp, env: {}, gitConfig: cfg({ 'user.name': 'A B', 'user.email': 'a@b.c' }) });
    assert.deepEqual(st, { ok: true, missing: [], name: 'A B', email: 'a@b.c' });
  });

  it('names exactly the missing keys', () => {
    const none = prechecks.gitIdentityStatus({ cwd: tmp, env: {}, gitConfig: cfg({}) });
    assert.deepEqual(none.missing, ['user.name', 'user.email']);
    const noEmail = prechecks.gitIdentityStatus({ cwd: tmp, env: {}, gitConfig: cfg({ 'user.name': 'A' }) });
    assert.deepEqual(noEmail.missing, ['user.email']);
    const noName = prechecks.gitIdentityStatus({ cwd: tmp, env: {}, gitConfig: cfg({ 'user.email': 'a@b.c' }) });
    assert.deepEqual(noName.missing, ['user.name']);
  });

  it('GIT_AUTHOR_* with GIT_COMMITTER_* (or EMAIL for the address) count; author alone does not', () => {
    const full = prechecks.gitIdentityStatus({
      cwd: tmp,
      env: { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' },
      gitConfig: cfg({}),
    });
    assert.equal(full.ok, true);
    const authorOnly = prechecks.gitIdentityStatus({ cwd: tmp, env: { GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c' }, gitConfig: cfg({}) });
    assert.equal(authorOnly.ok, false);
    const viaEmailVar = prechecks.gitIdentityStatus({ cwd: tmp, env: { EMAIL: 'a@b.c' }, gitConfig: cfg({ 'user.name': 'A' }) });
    assert.equal(viaEmailVar.ok, true);
  });

  it('a folder that does not exist yet is judged from its nearest existing parent', () => {
    let seen = null;
    prechecks.gitIdentityStatus({
      cwd: path.join(tmp, 'not', 'there', 'yet'),
      env: {},
      gitConfig: (key, cwd) => ((seen = cwd), { value: 'x' }),
    });
    assert.equal(seen, tmp);
  });

  it('git that cannot run is not reported as a missing identity', () => {
    const st = prechecks.gitIdentityStatus({ cwd: tmp, env: {}, gitConfig: () => ({ error: 'ENOENT' }) });
    assert.equal(st.ok, true);
  });

  it('the help gives the exact commands for the missing keys and says aflt does not set them', () => {
    const both = prechecks.gitIdentityLines({ missing: ['user.name', 'user.email'] }).join('\n');
    assert.match(both, /git config --global user.name "Your Name"/);
    assert.match(both, /git config --global user.email "you@example.com"/);
    assert.match(both, /aflt never sets this for you/);
    const one = prechecks.gitIdentityLines({ missing: ['user.email'] }).join('\n');
    assert.doesNotMatch(one, /user\.name "Your Name"/);
    assert.match(one, /user\.email "you@example.com"/);
  });

  it('the doctor row warns with the commands, and is ok when set', () => {
    const warn = prechecks.gitIdentityCheck({ cwd: tmp, env: {}, gitConfig: cfg({}) });
    assert.equal(warn.name, 'git_identity');
    assert.equal(warn.status, 'warn');
    assert.match(warn.detail, /git config --global user.name "Your Name"/);
    const ok = prechecks.gitIdentityCheck({ cwd: tmp, env: {}, gitConfig: cfg({ 'user.name': 'A', 'user.email': 'a@b.c' }) });
    assert.equal(ok.status, 'ok');
  });

  it('with the real git: none anywhere is missing, a repo-local identity counts, and nothing is written', { skip: !gitPath() }, () => {
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    const env = bareGitEnv(home);
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj);
    spawnSync('git', ['init', '-q'], { cwd: proj, env });
    const before = prechecks.gitIdentityStatus({ cwd: proj, env });
    assert.deepEqual(before.missing, ['user.name', 'user.email']);
    spawnSync('git', ['config', 'user.name', 'T'], { cwd: proj, env });
    spawnSync('git', ['config', 'user.email', 't@t.t'], { cwd: proj, env });
    assert.equal(prechecks.gitIdentityStatus({ cwd: proj, env }).ok, true);
    // the sibling folder without that local config is still missing: the check reads, it never sets
    assert.equal(prechecks.gitIdentityStatus({ cwd: home, env }).ok, false);
    assert.deepEqual(fs.readdirSync(home), []);
  });
});

describe('wizard: the git identity is checked before the first commit', () => {
  let env;
  beforeEach(() => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-prechk-wiz-'));
    env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home, AGENTFLEET_TEST: '1' };
  });
  afterEach(() => fs.rmSync(env.HOME, { recursive: true, force: true }));

  const QUICK_SETS = { engine: 'cursor', projectsDir: '~/aflt-projects', project: 'quick-cli', model: 'auto' };
  const MISSING = () => ({ ok: false, missing: ['user.name', 'user.email'], name: '', email: '' });
  const PRESENT = () => ({ ok: true, missing: [], name: 'A', email: 'a@b.c' });

  function start() {
    return flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: QUICK_SETS, env });
  }

  it('the quick example and the RPG example both make commits, so both need an identity', () => {
    for (const id of ['quick-example', 'retro-rpg-example']) {
      const entry = listRecipes({ env }).find((r) => r.id === id);
      assert.equal(flow.recipeCommits(entry.recipe), true, id);
    }
    assert.equal(flow.recipeCommits({ steps: [{ kind: 'command', commands: ['echo hi'] }] }), false);
  });

  it('a missing identity moves the summary to a question that says how to fix it; nothing runs', () => {
    let st = start();
    const facts = ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: MISSING });
    assert.equal(facts.gitIdentity.ok, false);
    st = flow.withFacts(flow.takeEffects(st).state, facts);
    assert.equal(st.screen, 'git-identity');
    const q = flow.currentQuestion(st);
    assert.match(q.message, /git config --global user.name "Your Name"/);
    assert.match(q.message, /git config --global user.email "you@example.com"/);
    assert.deepEqual(q.options('').map((o) => o.value), ['recheck', 'change', 'cancel']);
    assert.deepEqual(flow.takeEffects(st).effects, []);
  });

  it('"check again" looks once more (a facts effect) and then reaches the summary when it is set', () => {
    let st = start();
    st = flow.withFacts(flow.takeEffects(st).state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: MISSING }));
    st = flow.answer(st, 'recheck');
    assert.equal(st.screen, 'summary');
    const taken = flow.takeEffects(st);
    assert.deepEqual(taken.effects.map((e) => e.type), ['facts']);
    st = flow.withFacts(taken.state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: PRESENT }));
    assert.equal(st.screen, 'summary');
    const still = flow.withFacts(taken.state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: MISSING }));
    assert.equal(still.screen, 'git-identity');
  });

  it('cancel and change a setting both leave without running anything', () => {
    let st = start();
    st = flow.withFacts(flow.takeEffects(st).state, ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: MISSING }));
    assert.equal(flow.answer(st, 'cancel').screen, 'cancelled');
    assert.equal(flow.answer(st, 'change').screen, 'change');
    assert.equal(flow.takeEffects(flow.answer(st, 'cancel')).effects.length, 0);
  });

  it('a recipe that makes no commits is never held up by the identity', () => {
    let st = start();
    st = { ...st, recipe: { ...st.recipe, steps: [{ id: 's', kind: 'command', commands: ['echo hi'] }] } };
    const facts = ex.gatherFacts(st, { env, engineInstalled: () => true, gitIdentity: MISSING });
    assert.equal(facts.gitIdentity, undefined);
    assert.equal(flow.withFacts(flow.takeEffects(st).state, { ...facts, gitIdentity: { ok: false, missing: ['user.name'] } }).screen, 'summary');
  });

  it('an engine that is not installed is still reported first', () => {
    let st = start();
    const facts = ex.gatherFacts(st, { env, engineInstalled: (e) => e !== 'cursor', gitIdentity: MISSING });
    st = flow.withFacts(flow.takeEffects(st).state, facts);
    assert.equal(st.screen, 'engine-missing');
  });

  it('with the real git, no identity anywhere stops on the question and an identity does not', { skip: !gitPath() }, () => {
    const bare = bareGitEnv(env.HOME);
    let st = start();
    const missing = ex.gatherFacts(st, { env: bare, engineInstalled: () => true });
    assert.equal(missing.gitIdentity.ok, false);
    assert.equal(flow.withFacts(flow.takeEffects(st).state, missing).screen, 'git-identity');
    const set = ex.gatherFacts(st, { env: { ...bare, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' }, engineInstalled: () => true });
    assert.equal(flow.withFacts(flow.takeEffects(st).state, set).screen, 'summary');
  });
});

describe('aflt doctor: advisory rows for both checks', () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-prechk-doctor-'));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  function runDoctor(binDir) {
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    const cwd = path.join(tmp, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    const r = spawnSync(process.execPath, [afJs, 'doctor', '--json'], {
      cwd,
      encoding: 'utf8',
      env: { ...bareGitEnv(home), AGENTFLEET_HOME: path.join(home, '.af'), PATH: binDir },
    });
    return { r, body: JSON.parse(r.stdout) };
  }

  it('warns (never fails) with no zip, no unzip and no git identity, and says what to run', { skip: !gitPath() }, () => {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.symlinkSync(gitPath(), path.join(bin, 'git'));
    const { body } = runDoctor(bin);
    const tools = body.checks.find((c) => c.name === 'archive_tools');
    const ident = body.checks.find((c) => c.name === 'git_identity');
    assert.equal(tools.status, 'warn');
    assert.match(tools.detail, /apt install zip unzip/);
    assert.equal(ident.status, 'warn');
    assert.match(ident.detail, /git config --global user.email/);
    assert.notEqual(tools.status, 'fail');
    assert.notEqual(ident.status, 'fail');
  });

  it('both rows are ok when the programs exist and an identity is set', { skip: !gitPath() }, () => {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.symlinkSync(gitPath(), path.join(bin, 'git'));
    for (const n of ['zip', 'unzip']) fs.writeFileSync(path.join(bin, n), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    const cwd = path.join(tmp, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    const env = { ...bareGitEnv(home), AGENTFLEET_HOME: path.join(home, '.af'), PATH: bin, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c' };
    const r = spawnSync(process.execPath, [afJs, 'doctor', '--json'], { cwd, encoding: 'utf8', env });
    const body = JSON.parse(r.stdout);
    assert.equal(body.checks.find((c) => c.name === 'archive_tools').status, 'ok');
    assert.equal(body.checks.find((c) => c.name === 'git_identity').status, 'ok');
  });
});
