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
  recomputeCurrentIndex,
  firstActionableStepIndex,
} = require('../lib/interactive/wizard/machine');
const { writeStateAtomic } = require('../lib/interactive/wizard/state');
const { createWizardController } = require('../lib/interactive/wizard/controller');
const { getRecipe } = require('../lib/interactive/wizard/loader');
const { defaultsFromRecipe, validateAllVariables } = require('../lib/interactive/wizard/vars');
const { resolveAllSteps } = require('../lib/interactive/wizard/resolve');
const {
  createWizardUiState,
  reduceWizardKey,
  applyStepResult,
} = require('../lib/interactive/wizard/tui-model');
const { normalizeKey, createKeyDispatcher } = require('../lib/interactive/keys');
const { wizardStepsModel, wizardVarsModel } = require('../lib/interactive/wizard/view');
const {
  tailLines,
  reviewGateLines,
  wizardDetailInnerHeight,
  wizardDetailInnerWidth,
} = require('../lib/interactive/wizard/layout');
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
      values: m.values,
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

describe('wizard controller flow', () => {
  const mini = {
    name: 'flow',
    title: 'F',
    variables: [
      { name: 'engine', type: 'engine', default: 'copilot', label: 'E' },
      { name: 'model', type: 'model', default: 'claude-opus-5.5', label: 'M' },
    ],
    steps: [
      { id: 'c1', title: 'Commit', kind: 'command', commits: true, command: 'git commit -m x' },
      { id: 'c2', title: 'Next', kind: 'command', command: 'echo ok' },
    ],
  };

  it('decline commit then run later step leaves first pending', async () => {
    const env = tmpEnv();
    const ctrl = createWizardController({
      env,
      runner: {
        runCommand: async () => ({ exitCode: 0, stdout: 'ok\n', stderr: '' }),
        cancel: () => true,
      },
    });
    ctrl.state.recipe = mini;
    ctrl.state.recipeEntry = { valid: true };
    ctrl.state.values = { engine: 'copilot', model: 'claude-opus-5.5' };
    ctrl.freshSteps();
    let r = await ctrl.executeCurrentStep();
    assert.equal(r.needCommitConfirm, true);
    assert.equal(ctrl.state.machine.steps.c1.status, 'pending');
    ctrl.state.stepIndex = 1;
    r = await ctrl.executeCurrentStep();
    assert.ok(r.ok);
    assert.equal(ctrl.state.machine.steps.c1.status, 'pending');
    assert.equal(ctrl.state.machine.steps.c2.status, 'done');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('resume restores the saved run values instead of the form defaults', async () => {
    const env = tmpEnv();
    const mk = () => {
      const c = createWizardController({
        env,
        runner: { runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }), cancel: () => true },
      });
      c.state.recipe = mini;
      c.state.recipeEntry = { valid: true };
      return c;
    };
    const first = mk();
    first.state.values = { engine: 'copilot', model: 'claude-sonnet-5.5' };
    first.freshSteps();
    first.state.stepIndex = 1;
    await first.executeCurrentStep(); // persists the machine to its state file
    const statePath = first.state.machine.statePath;
    const second = mk();
    second.state.values = { engine: 'copilot', model: 'claude-opus-5.5' };
    second.resumeFromState(statePath);
    assert.equal(second.state.values.model, 'claude-sonnet-5.5');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('review gate keys', () => {
  it('r then y completes; j/k move steps after gate done', async () => {
    const env = tmpEnv();
    const entry = getRecipe('retro-rpg-example');
    const values = validateAllVariables(entry.recipe, defaultsFromRecipe(entry.recipe), env).values;
    const resolved = resolveAllSteps(entry.recipe, values, { env });
    const gateIdx = entry.recipe.steps.findIndex((s) => s.id === 'review-gate');
    const gateRaw = entry.recipe.steps[gateIdx];
    const ctrl = createWizardController({ env, runner: { runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '' }), cancel: () => true } });
    ctrl.state.recipe = entry.recipe;
    ctrl.state.recipeEntry = entry;
    ctrl.state.values = values;
    ctrl.state.resolved = resolved;
    ctrl.state.phase = 'steps';
    ctrl.state.machine = initialMachine(entry.recipe, values, env);
    ctrl.state.stepIndex = gateIdx;
    const list = gateRaw.checklist || [];
    list.forEach((_, i) => {
      ctrl.state.review.checklist[i] = true;
    });
    for (const fp of resolved[gateIdx].files || []) {
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      if (fp.endsWith('loop.json')) {
        fs.copyFileSync(path.join(__dirname, 'fixtures/wizard/loop-good.json'), fp);
      } else if (fp.endsWith('SPEC.md')) {
        const specSrc = path.join(entry.recipe._meta.dir, 'SPEC.md');
        if (fs.existsSync(specSrc)) fs.copyFileSync(specSrc, fp);
        else fs.writeFileSync(fp, 'NPC dialog quest palette atlas eval tiers\n');
      }
    }
    const ui = createWizardUiState();
    const raw = gateRaw;
    const step = resolved[gateIdx];
    let r = await ctrl.executeCurrentStep();
    assert.ok(r.ok || r.needReviewOverride);

    const ctxPending = {
      resolvedStep: step,
      rawStep: raw,
      gatePending: true,
      reviewAwaitingOverride: ctrl.state.review.awaitingOverride,
      running: false,
    };
    if (!r.ok && r.needReviewOverride) {
      const effY = reduceWizardKey(ui, 'steps', 'y', ctxPending);
      assert.ok(effY.some((e) => e.type === 'review-override'));
      const ov = ctrl.confirmReviewOverride();
      assert.ok(ov.ok);
      assert.equal(ctrl.state.machine.steps['review-gate'].status, 'done');
    }

    const ctxDone = {
      resolvedStep: step,
      rawStep: raw,
      gatePending: false,
      running: false,
    };
    const effJ = reduceWizardKey(ui, 'steps', 'j', ctxDone);
    assert.ok(effJ.some((e) => e.type === 'move'));
    // Every review-gate file must live under the temp HOME, never the real one.
    for (const fp of resolved[gateIdx].files || []) {
      assert.ok(fp.startsWith(env.HOME + path.sep), fp);
    }
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('layout and view helpers', () => {
  it('retro review-gate compact lines fit 120x40 detail band', () => {
    const entry = getRecipe('retro-rpg-example');
    const values = defaultsFromRecipe(entry.recipe);
    const resolved = resolveAllSteps(entry.recipe, values, { env: tmpEnv() });
    const idx = entry.recipe.steps.findIndex((s) => s.id === 'review-gate');
    const step = resolved[idx];
    const raw = entry.recipe.steps[idx];
    const review = { checklist: Object.fromEntries((raw.checklist || []).map((_, i) => [i, true])) };
    const w = wizardDetailInnerWidth(120, true);
    const h = wizardDetailInnerHeight(40, true);
    const rg = reviewGateLines(step, raw, review, { width: w });
    assert.ok(rg.fits(h, w), `lines=${rg.lines.length} h=${h}`);
    for (const line of rg.lines) {
      assert.ok(line.length <= w + 1, `line too wide: ${line.length}`);
    }
  });

  it('tailLines keeps final wrapped line', () => {
    const text = 'abcdefgh\nijklmnop';
    const out = tailLines(text, 4, 2);
    assert.ok(out.includes('ijkl') || out.includes('mnop'));
    const lines = out.split('\n');
    assert.equal(lines.length, 2);
  });

  it('explanation substitutes placeholders in retro recipe', () => {
    const entry = getRecipe('retro-rpg-example');
    const env = tmpEnv();
    const values = validateAllVariables(entry.recipe, defaultsFromRecipe(entry.recipe), env).values;
    const steps = resolveAllSteps(entry.recipe, values, { env });
    const init = steps.find((s) => s.id === 'loop-init');
    assert.ok(init.explanation.includes(values.model) || init.explanation.includes('claude'));
    assert.ok(!init.explanation.includes('{model}'));
  });

  it('preview without duplicate heading and aflt footer only on aflt steps', () => {
    const entry = getRecipe('retro-rpg-example');
    const values = defaultsFromRecipe(entry.recipe);
    const vm = wizardVarsModel(entry.recipe, values, 0, { previewMaxLines: 12 });
    const preview = vm.previewLines.join('\n');
    assert.doesNotMatch(preview, /Resolved preview/);
    const steps = resolveAllSteps(entry.recipe, values, { env: tmpEnv() });
    const machine = { steps: {} };
    const cmd = wizardStepsModel(steps, machine, 0, '', {
      rawSteps: entry.recipe.steps,
    });
    const afltIdx = steps.findIndex((s) => s.kind === 'aflt');
    const afltVm = wizardStepsModel(steps, machine, afltIdx, '', { rawSteps: entry.recipe.steps });
    assert.match(afltVm.detail, /aflt steps run via node/);
    assert.doesNotMatch(cmd.detail, /aflt steps run via node/);
  });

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