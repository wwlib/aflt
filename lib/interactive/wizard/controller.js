'use strict';

const fs = require('fs');
const { listRecipes, getRecipe } = require('./loader');
const { defaultsFromRecipe, validateAllVariables } = require('./vars');
const { resolveAllSteps } = require('./resolve');
const { initialMachine, loadMachineFromState, actionRun, actionComplete, actionSkip, actionAbort, refusesGitPush, needsCommitConfirm } = require('./machine');
const { findResumableStates } = require('./state');
const { createRunner, defaultAfJs } = require('./runner');
const { seedIfAbsent } = require('./edit-file');
const { applyConfigPatch, writeConfigAtomic, diffLines } = require('./config-edit');
const { runReviewChecks } = require('./checks');
const { modelsForEngine, validateModelId, listEngines } = require('./models');

function createWizardController(opts = {}) {
  const env = opts.env || process.env;
  const runner = opts.runner || createRunner(opts);
  const suspendUi = opts.suspendUi || (async () => {});
  const resumeUi = opts.resumeUi || (async () => {});

  const state = {
    phase: 'picker',
    recipeEntry: null,
    recipe: null,
    values: {},
    machine: null,
    resolved: [],
    pickerIndex: 0,
    varIndex: 0,
    stepIndex: 0,
    output: '',
    pendingConfirm: null,
    review: { checklist: {}, overrideTyped: '', awaitingOverride: false },
    modelMode: null,
    modelPickIndex: 0,
    enginePickIndex: 0,
    modelFreeText: false,
    editedCommands: {},
    running: false,
    lastFailure: null,
    resumeOffer: null,
    outputFollow: true,
  };

  function recipes() {
    return listRecipes({ env });
  }

  function selectRecipe(id) {
    const entry = getRecipe(id, { env });
    if (!entry || !entry.valid) return { ok: false, error: 'invalid recipe' };
    state.recipeEntry = entry;
    state.recipe = entry.recipe;
    state.values = defaultsFromRecipe(state.recipe);
    state.phase = 'vars';
    state.varIndex = 0;
    state.modelMode = null;
    state.modelPickIndex = 0;
    state.enginePickIndex = 0;
    state.modelFreeText = false;
    state.resumeOffer = offerResume();
    state.review = { checklist: {}, overrideTyped: '', awaitingOverride: false };
    return { ok: true };
  }

  function syncModelPickIndex() {
    const engine = state.values.engine || 'copilot';
    const { models } = modelsForEngine(engine, state.recipe);
    const cur = state.values.model;
    const idx = models.indexOf(cur);
    state.modelPickIndex = idx >= 0 ? idx : 0;
  }

  function startSteps(resumePath) {
    const validated = validateAllVariables(state.recipe, state.values, env);
    if (!validated.ok) return { ok: false, errors: validated.errors };
    state.values = validated.values;
    state.resolved = resolveAllSteps(state.recipe, state.values, { env, afJs: opts.afJs || defaultAfJs() });
    if (resumePath) {
      state.machine = loadMachineFromState(resumePath, state.recipe);
    }
    if (!state.machine) {
      state.machine = initialMachine(state.recipe, state.values, env);
    }
    state.phase = 'steps';
    state.stepIndex = state.machine.currentIndex;
    state.lastFailure = null;
    const rawStep = state.recipe.steps[state.stepIndex];
    if (rawStep && rawStep.kind === 'review-gate') {
      initReviewChecklist(rawStep);
    }
    return { ok: true };
  }

  function freshSteps() {
    state.machine = null;
    state.resumeOffer = null;
    return startSteps();
  }

  function resumeFromState(filePath) {
    return startSteps(filePath);
  }

  function initReviewChecklist(rawStep) {
    const list = rawStep.checklist || [];
    const checklist = {};
    list.forEach((_, i) => {
      if (state.review.checklist[i] == null) checklist[i] = false;
      else checklist[i] = state.review.checklist[i];
    });
    state.review.checklist = checklist;
  }

  function offerResume() {
    if (!state.recipe) return [];
    return findResumableStates(state.recipe.name, env);
  }

  async function executeCurrentStep(extra = {}) {
    if (state.running) return { ok: false, error: 'step already running' };
    const step = state.resolved[state.stepIndex];
    if (!step) return { ok: false, error: 'no step' };
    const rawStep = state.recipe.steps[state.stepIndex];

    if (step.kind === 'review-gate') {
      const allChecked = (rawStep.checklist || []).every((_, i) => state.review.checklist[i]);
      const fails = (runReviewChecks(step, {
        loopJsonPath: step.files && step.files[0],
        specPath: step.files && step.files[1],
      }) || []).filter((r) => r.level === 'fail');
      if (fails.length && state.review.overrideTyped !== 'y') {
        state.review.awaitingOverride = true;
        return {
          ok: false,
          error: 'review gate: checks failed — tick all items, then override with y',
          needReviewOverride: true,
          fails,
        };
      }
      if (!allChecked) return { ok: false, error: 'check all checklist items first' };
      state.review.awaitingOverride = false;
      actionComplete(state.machine, step.id, { exitCode: 0 });
      state.stepIndex = state.machine.currentIndex;
      return { ok: true };
    }

    if (needsCommitConfirm(rawStep) && !extra.commitConfirmed) {
      return { ok: false, needCommitConfirm: true };
    }

    actionRun(state.machine, state.recipe);
    state.running = true;
    state.lastFailure = null;

    try {
      if (step.kind === 'edit-file') {
        const seed = seedIfAbsent(step.path, step.seedFrom);
        state.output += `${seed.action}: ${seed.path}\n`;
        await suspendUi();
        const ed = env.EDITOR || env.VISUAL || 'vi';
        const { execSync } = require('child_process');
        execSync(`${ed} ${JSON.stringify(step.path)}`, { stdio: 'inherit' });
        await resumeUi();
        state.running = false;
        actionComplete(state.machine, step.id, { exitCode: 0 });
        state.stepIndex = state.machine.currentIndex;
        return { ok: true };
      }

      if (step.kind === 'config-edit') {
        const { after, before, created } = applyConfigPatch(step.path, step.patch, {
          createIfMissing: step.createIfMissing,
        });
        state.output += (created ? `created ${step.path}\n` : '') + diffLines(before, after) + '\n';
        if (!extra.dryRun) writeConfigAtomic(step.path, after);
        state.running = false;
        actionComplete(state.machine, step.id, { exitCode: 0 });
        state.stepIndex = state.machine.currentIndex;
        return { ok: true };
      }

      if (step.kind === 'choice') {
        const idx = step.selectedIndex ?? 0;
        state.resolved[state.stepIndex].selectedIndex = idx;
        const opt = step.options[idx];
        if (!opt) throw new Error('no choice selected');
        const refuse = refusesGitPush(opt.command, rawStep);
        if (refuse) throw new Error(refuse);
        const res = await runner.runCommand(opt.command, {
          cwd: step.cwd,
          onStdout: (t) => appendOut(t),
          onStderr: (t) => appendOut(t),
        });
        state.output += res.stdout + res.stderr;
        state.running = false;
        const ok = res.exitCode === 0;
        actionComplete(state.machine, step.id, { exitCode: res.exitCode, error: res.error });
        state.stepIndex = state.machine.currentIndex;
        if (!ok) state.lastFailure = { stepId: step.id, exitCode: res.exitCode };
        return { ok, exitCode: res.exitCode };
      }

      const commands = step.commands || [];
      for (let ci = 0; ci < commands.length; ci++) {
        const c = commands[ci];
        const editKey = `${step.id}:${ci}`;
        const shell = state.editedCommands[editKey] || state.editedCommands[step.id] || c.shell;
        const refuse = refusesGitPush(shell, rawStep);
        if (refuse) throw new Error(refuse);
        const res = await runner.runCommand(shell, {
          cwd: step.cwd,
          onStdout: (t) => appendOut(t, { truncateDryRun: shell.includes('--dry-run') }),
          onStderr: (t) => appendOut(t),
        });
        if (res.exitCode !== 0) {
          state.running = false;
          actionComplete(state.machine, step.id, { exitCode: res.exitCode, error: res.error || 'command failed' });
          state.stepIndex = state.machine.currentIndex;
          state.lastFailure = { stepId: step.id, exitCode: res.exitCode };
          return { ok: false, exitCode: res.exitCode };
        }
      }
      state.running = false;
      actionComplete(state.machine, step.id, { exitCode: 0 });
      state.stepIndex = state.machine.currentIndex;
      return { ok: true };
    } catch (err) {
      state.running = false;
      actionComplete(state.machine, step.id, { exitCode: 1, error: err.message });
      state.lastFailure = { stepId: step.id, error: err.message };
      return { ok: false, error: err.message };
    }
  }

  function appendOut(t, opts = {}) {
    if (opts.truncateDryRun) {
      const lines = t.split('\n').slice(0, 5);
      state.output += lines.join('\n') + (t.split('\n').length > 5 ? '\n… [truncated]\n' : '\n');
      return;
    }
    state.output += t;
    if (state.output.length > 12000) state.output = state.output.slice(-12000);
  }

  function setVar(name, value) {
    const prevEngine = state.values.engine;
    state.values[name] = value;
    if (name === 'engine' && value !== prevEngine) {
      onEngineChanged(value);
    }
  }

  function onEngineChanged(engine) {
    const { models } = modelsForEngine(engine, state.recipe);
    const cur = state.values.model;
    const inList = models.includes(cur);
    const customOk = cur && validateModelId(cur).ok && state.modelFreeText;
    if (!inList && !customOk) {
      const defVar = (state.recipe.variables || []).find((v) => v.name === 'model');
      const fallbackModel =
        (defVar && defVar.default) || models.find((m) => m.includes('claude-opus-5.5')) || models[0] || '';
      state.values.model = fallbackModel;
      state.modelFreeText = false;
    }
    syncModelPickIndex();
    state.enginePickIndex = listEngines().indexOf(engine);
    if (state.enginePickIndex < 0) state.enginePickIndex = 0;
  }

  function acceptModelFromList() {
    const engine = state.values.engine || 'copilot';
    const { models } = modelsForEngine(engine, state.recipe);
    const m = models[state.modelPickIndex];
    if (m) {
      state.values.model = m;
      state.modelFreeText = false;
    }
    state.modelMode = null;
  }

  function setModelFreeText(text) {
    const v = validateModelId(text);
    if (!v.ok) return v;
    state.values.model = v.value;
    state.modelFreeText = true;
    state.modelMode = null;
    return { ok: true };
  }

  function setChoiceIndex(deltaOrIndex) {
    const step = state.resolved[state.stepIndex];
    if (!step || step.kind !== 'choice') return;
    const n = step.options.length;
    if (typeof deltaOrIndex === 'number' && Math.abs(deltaOrIndex) === 1) {
      step.selectedIndex = Math.max(0, Math.min(n - 1, (step.selectedIndex || 0) + deltaOrIndex));
    } else {
      step.selectedIndex = Math.max(0, Math.min(n - 1, deltaOrIndex));
    }
  }

  function toggleReviewItem(index) {
    state.review.checklist[index] = !state.review.checklist[index];
  }

  function confirmReviewOverride() {
    state.review.overrideTyped = 'y';
    state.review.awaitingOverride = false;
  }

  function retryStep() {
    const { actionRetry } = require('./machine');
    const r = actionRetry(state.machine, state.recipe);
    if (r.ok) state.lastFailure = null;
    return r;
  }

  function commitPreview() {
    const step = state.resolved[state.stepIndex];
    const raw = state.recipe.steps[state.stepIndex];
    if (!step || !needsCommitConfirm(raw)) return null;
    const lines = [];
    if (step.commands) {
      step.commands.forEach((c, i) => {
        const editKey = `${step.id}:${i}`;
        lines.push(state.editedCommands[editKey] || state.editedCommands[step.id] || c.shell);
      });
    }
    return { cwd: step.cwd, commands: lines };
  }

  function setEditedCommand(text) {
    const step = state.resolved[state.stepIndex];
    if (!step) return;
    state.editedCommands[step.id] = text;
  }

  function cancelRun() {
    return runner.cancel();
  }

  function abort() {
    if (state.running) cancelRun();
    state.running = false;
    if (state.machine) actionAbort(state.machine);
    state.phase = 'picker';
    state.resumeOffer = null;
  }

  return {
    state,
    recipes,
    selectRecipe,
    startSteps,
    freshSteps,
    resumeFromState,
    offerResume,
    executeCurrentStep,
    setVar,
    cancelRun,
    abort,
    syncModelPickIndex,
    acceptModelFromList,
    setModelFreeText,
    setChoiceIndex,
    toggleReviewItem,
    confirmReviewOverride,
    retryStep,
    commitPreview,
    setEditedCommand,
    skipStep: () => {
      const step = state.recipe.steps[state.stepIndex];
      state.lastFailure = null;
      actionSkip(state.machine, state.recipe);
      state.stepIndex = state.machine.currentIndex;
      return step;
    },
    validateVars: () => validateAllVariables(state.recipe, state.values, env),
    modelsForEngine: (engine) => modelsForEngine(engine, state.recipe),
    validateModelId,
    varFieldError: (v) => {
      if (!v) return null;
      const r = validateAllVariables(
        { variables: [v] },
        { [v.name]: state.values[v.name] },
        env
      );
      return r.ok ? null : r.errors[0];
    },
    previewValues: () => {
      const r = validateAllVariables(state.recipe, state.values, env);
      return r.ok ? r.values : state.values;
    },
  };
}

module.exports = {
  createWizardController,
};