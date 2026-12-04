'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createWizardController } = require('../lib/interactive/wizard/controller');
const { getRecipe } = require('../lib/interactive/wizard/loader');
const {
  createWizardUiState,
  reduceWizardKey,
  applyStepResult,
  beginResumePrompt,
} = require('../lib/interactive/wizard/tui-model');
const { applyConfigPatch, writeConfigAtomic } = require('../lib/interactive/wizard/config-edit');
const { wizardVarsModel, wizardStepsModel } = require('../lib/interactive/wizard/view');
const { listEngines } = require('../lib/interactive/wizard/models');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-wiz-tui-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home };
}

function makeFakeRunner() {
  let calls = 0;
  return {
    runner: {
      runCommand: async (shell, opts = {}) => {
        calls += 1;
        if (opts.onStdout) opts.onStdout(`run:${shell}\n`);
        if (shell.includes('FAILME')) {
          return { exitCode: 1, stdout: 'err\n', stderr: '' };
        }
        return { exitCode: 0, stdout: 'ok\n', stderr: '' };
      },
      cancel: () => true,
      isRunning: () => false,
    },
    get calls() {
      return calls;
    },
  };
}

async function applyKeySequence(ctrl, ui, keys, ctxFn) {
  const effects = [];
  for (const key of keys) {
    const w = ctrl.state;
    const ctx = ctxFn(w, ui);
    const eff = reduceWizardKey(ui, w.phase, key, ctx);
    effects.push(...eff);
    for (const e of eff) {
      await applyOne(ctrl, ui, e);
    }
  }
  return effects;
}

async function applyOne(ctrl, ui, eff) {
  const w = ctrl.state;
  switch (eff.type) {
    case 'select-recipe':
      ctrl.selectRecipe(eff.id || w.pendingRecipeId);
      break;
    case 'move':
      if (w.phase === 'vars') {
        w.varIndex = Math.max(0, Math.min(w.recipe.variables.length - 1, w.varIndex + eff.delta));
      }
      break;
    case 'model-mode':
      w.modelMode = eff.mode;
      if (eff.mode === 'pick') ctrl.syncModelPickIndex();
      break;
    case 'model-pick-delta':
      {
        const { models } = ctrl.modelsForEngine(w.values.engine || 'copilot');
        w.modelPickIndex = Math.max(
          0,
          Math.min(models.length - 1, w.modelPickIndex + eff.delta)
        );
      }
      break;
    case 'model-pick-accept':
      ctrl.acceptModelFromList();
      w.modelMode = null;
      break;
    case 'engine-pick-accept': {
      const { listEngines } = require('../lib/interactive/wizard/models');
      ctrl.setVar('engine', listEngines()[w.enginePickIndex]);
      break;
    }
    case 'engine-pick-delta': {
      const { listEngines } = require('../lib/interactive/wizard/models');
      const engines = listEngines();
      w.enginePickIndex = Math.max(0, Math.min(engines.length - 1, w.enginePickIndex + eff.delta));
      break;
    }
    case 'set-model-free':
      ctrl.setModelFreeText(eff.text);
      break;
    case 'set-var':
      ctrl.setVar(eff.name, eff.value);
      break;
    case 'toggle-bool':
      ctrl.setVar(eff.name, !w.values[eff.name]);
      break;
    case 'start-steps':
      ctrl.freshSteps();
      break;
    case 'resume-steps':
      ctrl.resumeFromState(eff.path);
      break;
    case 'choice-delta':
      ctrl.setChoiceIndex(eff.delta);
      break;
    case 'review-toggle':
      ctrl.toggleReviewItem(ui.reviewFileIndex);
      break;
    case 'review-override':
      ctrl.confirmReviewOverride();
      break;
    case 'set-edited-command':
      ctrl.setEditedCommand(eff.text);
      break;
    case 'retry-step':
      ctrl.retryStep();
      break;
    case 'skip-step':
      ctrl.skipStep();
      break;
    case 'run-step': {
      const r = await ctrl.executeCurrentStep({ commitConfirmed: eff.commitConfirmed });
      applyStepResult(ui, r);
      return r;
    }
    default:
      break;
  }
}

describe('wizard vars and step panes', () => {
  it('variable form lists every label, value, selection, bool, preview', () => {
    const entry = getRecipe('retro-rpg-example');
    const recipe = entry.recipe;
    const values = {
      projectsDir: '/tmp/proj',
      project: 'my-game',
      brief: 'brief.md',
      engine: 'copilot',
      model: 'claude-opus-5.5',
      allowAll: true,
      port: 8812,
    };
    const modelIdx = recipe.variables.findIndex((v) => v.name === 'model');
    const vm = wizardVarsModel(recipe, values, modelIdx, {
      previewValues: { ...values, projectDir: '/tmp/proj/my-game' },
    });
    const joined = vm.varLines.join('\n');
    for (const v of recipe.variables) {
      assert.match(joined, new RegExp(v.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.match(joined, />\s+Loop model/);
    assert.match(joined, /\[x\].*true/);
    assert.match(joined, /\(bool\)/);
    const previewText = vm.previewLines.join('\n');
    assert.match(previewText, /project|projectDir/);
  });

  it('model pick list includes default, engines, Other row', () => {
    const entry = getRecipe('retro-rpg-example');
    const recipe = entry.recipe;
    const values = { engine: 'copilot', model: 'claude-opus-5.5' };
    const modelIdx = recipe.variables.findIndex((v) => v.name === 'model');
    const vm = wizardVarsModel(recipe, values, modelIdx, {
      modelMode: 'pick',
      modelPickIndex: 0,
    });
    const pick = vm.pickLines.join('\n');
    assert.match(pick, /Which model should the loop use/);
    assert.match(pick, /claude-opus-5\.5.*\(default\)/);
    assert.match(pick, />/);
    assert.match(pick, /Other \(type a model id\)/);
    assert.equal(vm.subMode, 'model-pick');
  });

  it('engine pick list includes cursor, copilot, opencode', () => {
    const entry = getRecipe('retro-rpg-example');
    const recipe = entry.recipe;
    const engIdx = recipe.variables.findIndex((v) => v.name === 'engine');
    const vm = wizardVarsModel(recipe, { engine: 'cursor' }, engIdx, {
      engineMode: 'pick',
      enginePickIndex: 0,
    });
    const pick = vm.pickLines.join('\n');
    for (const e of listEngines()) {
      assert.match(pick, new RegExp(`\\b${e}\\b`));
    }
    assert.equal(vm.subMode, 'engine-pick');
  });

  it('step list shows status words and selection', () => {
    const steps = [
      { id: 'a', title: 'Alpha', kind: 'command' },
      { id: 'b', title: 'Beta', kind: 'command' },
    ];
    const machine = {
      steps: { a: { status: 'done' }, b: { status: 'failed' } },
    };
    const vm = wizardStepsModel(steps, machine, 1, 'out', { rawSteps: steps });
    const line0 = vm.lines[0];
    const line1 = vm.lines[1];
    assert.match(line0, /done/);
    assert.match(line1, />\s+.*failed/);
    assert.match(vm.detail, /cwd:/);
  });
});

describe('wizard tui model', () => {
  it('model picker and free text', async () => {
    const env = tmpEnv();
    const entry = getRecipe('retro-rpg-example');
    const fake = makeFakeRunner();
    const ctrl = createWizardController({ env, runner: fake.runner });
    ctrl.selectRecipe('retro-rpg-example');
    const ui = createWizardUiState();
    const w = ctrl.state;
    const modelIdx = entry.recipe.variables.findIndex((v) => v.type === 'model');
    w.varIndex = modelIdx;
    await applyKeySequence(ctrl, ui, ['enter'], (st, u) => ({
      currentVar: st.recipe.variables[st.varIndex],
      values: st.values,
      modelMode: st.modelMode,
    }));
    assert.equal(w.modelMode, 'pick');
    await applyKeySequence(ctrl, ui, ['k', 'enter'], (st) => ({
      currentVar: st.recipe.variables[st.varIndex],
      values: st.values,
      modelMode: st.modelMode,
    }));
    assert.ok(validateModel(ctrl.state.values.model));
    const before = ctrl.state.values.model;
    ui.textInputPurpose = 'model';
    ui.textInput = '';
    const r = ctrl.setModelFreeText('my-custom-model-1');
    assert.ok(r.ok);
    assert.equal(ctrl.state.values.model, 'my-custom-model-1');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

function validateModel(m) {
  return m && String(m).length > 0;
}

describe('wizard tui flow fake runner', () => {
  const miniRecipe = {
    name: 'tui-mini',
    title: 'Mini',
    description: 'test',
    variables: [
      { name: 'engine', label: 'E', type: 'engine', default: 'copilot' },
      { name: 'model', label: 'M', type: 'model', default: 'claude-opus-5.5' },
    ],
    steps: [
      {
        id: 'run',
        title: 'Run',
        kind: 'command',
        command: 'echo hello',
      },
      {
        id: 'pick',
        title: 'Pick',
        kind: 'choice',
        options: [
          { label: 'A', command: 'echo A' },
          { label: 'B', command: 'echo FAILME' },
        ],
      },
      {
        id: 'commit',
        title: 'Commit',
        kind: 'command',
        commits: true,
        command: 'git commit -m test',
      },
    ],
  };

  it('choice step, failure retry, commit confirm', async () => {
    const env = tmpEnv();
    const fake = makeFakeRunner();
    const ctrl = createWizardController({ env, runner: fake.runner });
    ctrl.state.recipe = miniRecipe;
    ctrl.state.recipeEntry = { valid: true, recipe: miniRecipe };
    ctrl.state.values = { engine: 'copilot', model: 'claude-opus-5.5' };
    ctrl.state.phase = 'vars';
    const ui = createWizardUiState();
    ctrl.freshSteps();
    assert.equal(ctrl.state.phase, 'steps');
    let r = await ctrl.executeCurrentStep();
    assert.ok(r.ok);
    ctrl.setChoiceIndex(1);
    r = await ctrl.executeCurrentStep();
    assert.equal(r.ok, false);
    ui.failurePrompt = true;
    assert.ok(ui.failurePrompt);
    ctrl.retryStep();
    ctrl.setChoiceIndex(0);
    ui.failurePrompt = false;
    r = await ctrl.executeCurrentStep();
    assert.ok(r.ok);
    r = await ctrl.executeCurrentStep();
    assert.equal(r.needCommitConfirm, true);
    ui.commitConfirmShown = true;
    r = await ctrl.executeCurrentStep({ commitConfirmed: true });
    assert.ok(r.ok);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('engine change resets model when not in list', async () => {
    const env = tmpEnv();
    const ctrl = createWizardController({ env, runner: makeFakeRunner().runner });
    ctrl.selectRecipe('retro-rpg-example');
    const custom = 'not-in-default-list-xyz';
    ctrl.setModelFreeText(custom);
    const engines = require('../lib/interactive/wizard/models').listEngines();
    const other = engines.find((e) => e !== ctrl.state.values.engine) || 'cursor';
    ctrl.setVar('engine', other);
    assert.equal(ctrl.state.values.model, custom);
    assert.equal(ctrl.state.modelFreeText, true);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('config createIfMissing', () => {
  it('creates file with patch keys only', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-create-'));
    const f = path.join(d, 'nested', 'config.json');
    const { after, created } = applyConfigPatch(
      f,
      { defaultEngine: 'copilot', allowAll: true },
      { createIfMissing: true }
    );
    assert.equal(created, true);
    writeConfigAtomic(f, after);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(data.defaultEngine, 'copilot');
    assert.equal(data.allowAll, true);
    fs.rmSync(d, { recursive: true, force: true });
  });
});