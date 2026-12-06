'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  initialMachine,
  loadMachineFromState,
  actionRun,
  actionComplete,
  actionSkip,
  actionRetry,
  actionFinish,
  recomputeCurrentIndex,
  firstActionableStepIndex,
} = require('../lib/interactive/wizard/machine');
const { writeStateAtomic, progressFilePath, readState } = require('../lib/interactive/wizard/state');
const { normalizeKey } = require('../lib/interactive/keys');
const { formatGeneratedAtLocal } = require('../lib/interactive/viewmodel');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-wsl-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home };
}

describe('wizard machine by step id', () => {
  const recipe = {
    name: 'm',
    steps: [
      { id: 'a', title: 'A' },
      { id: 'b', title: 'B' },
      { id: 'c', title: 'C' },
    ],
  };

  it('run/complete on selected step while currentIndex differs', () => {
    const env = tmpEnv();
    const m = initialMachine(recipe, {}, env);
    actionRun(m, 'c', recipe);
    assert.equal(m.steps.c.status, 'running');
    assert.equal(m.steps.a.status, 'pending');
    actionComplete(m, 'c', recipe, { exitCode: 0 });
    assert.equal(m.steps.c.status, 'done');
    assert.equal(m.steps.a.status, 'pending');
    assert.equal(m.currentIndex, 0);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('stale running loads as pending', () => {
    const env = tmpEnv();
    const m = initialMachine(recipe, {}, env);
    m.steps.a.status = 'running';
    writeStateAtomic(m.statePath, {
      recipeId: m.recipeId,
      currentIndex: 0,
      steps: m.steps,
      aborted: false,
    });
    const loaded = loadMachineFromState(m.statePath, recipe);
    assert.equal(loaded.steps.a.status, 'pending');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('retry targets failed step id', () => {
    const env = tmpEnv();
    const m = initialMachine(recipe, {}, env);
    actionComplete(m, 'b', recipe, { exitCode: 1, error: 'x' });
    assert.equal(m.currentIndex, 0);
    const r = actionRetry(m, 'b');
    assert.ok(r.ok);
    assert.equal(m.steps.b.status, 'pending');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('currentIndex skips done/skipped', () => {
    const env = tmpEnv();
    const m = initialMachine(recipe, {}, env);
    actionSkip(m, 'a', recipe);
    assert.equal(m.currentIndex, 1);
    recomputeCurrentIndex(m, recipe);
    assert.equal(firstActionableStepIndex(recipe, m), 1);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard saved progress', () => {
  const recipe = { name: 'm', steps: [{ id: 'a' }, { id: 'b' }] };

  it('is keyed by recipe and project folder and keeps step results only', () => {
    const env = tmpEnv();
    const values = { projectDir: path.join(env.HOME, 'p'), model: 'gpt-5', secretish: 'x' };
    const m = initialMachine(recipe, values, env);
    assert.equal(m.statePath, progressFilePath('m', values.projectDir, env));
    actionComplete(m, 'a', recipe, { exitCode: 0, inputs: 'abc' });
    const raw = readState(m.statePath);
    assert.equal(raw.values, undefined);
    assert.equal(raw.steps.a.inputs, 'abc');
    assert.ok(!JSON.stringify(raw).includes('gpt-5'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('progress lives at the machine level, not in the space the wizard ran from', () => {
    const env = tmpEnv();
    const inSpace = { ...env, AGENTFLEET_HOME: path.join(env.AGENTFLEET_HOME, 'spaces', 'demo') };
    assert.equal(progressFilePath('m', '/x/p', inSpace), progressFilePath('m', '/x/p', env));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('a finished setup is marked finished', () => {
    const env = tmpEnv();
    const m = initialMachine(recipe, { projectDir: '/x/p' }, env);
    actionFinish(m);
    assert.equal(loadMachineFromState(m.statePath, recipe).finished, true);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('viewmodel time', () => {
  it('status bar local time from ISO', () => {
    const iso = '2026-06-15T15:30:45.000Z';
    const want = formatGeneratedAtLocal(iso);
    const d = new Date(iso);
    const expected = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    assert.equal(want, expected);
    assert.doesNotMatch(want, /Z/);
  });
});

describe('key dispatcher tab', () => {
  it('normalize page and tab keys', () => {
    assert.equal(normalizeKey('\t', { name: 'tab' }), 'tab');
    assert.equal(normalizeKey('', { name: 'pageup' }), 'pageup');
  });
});