'use strict';

const fs = require('fs');
const { listRecipes, getRecipe } = require('./loader');
const { defaultsFromRecipe, validateAllVariables, validateVariableInContext } = require('./vars');
const { resolveAllSteps } = require('./resolve');
const {
  initialMachine,
  loadMachineFromState,
  actionRun,
  actionComplete,
  actionSkip,
  actionAbort,
  refusesGitPush,
  needsCommitConfirm,
  firstActionableStepIndex,
  stepIndexForId,
} = require('./machine');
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
    const { models } = modelsForEngine(engine, state.recipe, { env });
    const cur = state.values.model;
    const idx = models.indexOf(cur);
    state.modelPickIndex = idx >= 0 ? idx : 0;
  }

  function startSteps(resumePath) {
    if (resumePath) {
      state.machine = loadMachineFromState(resumePath, state.recipe);
      // Resuming must continue with the values the saved run used, not the form defaults.
      if (state.machine && state.machine.values) {
        state.values = { ...state.values, ...state.machine.values };
      }
    }
    const validated = validateAllVariables(state.recipe, state.values, env);
    if (!validated.ok) return { ok: false, errors: validated.errors };
    state.values = validated.values;
    state.resolved = resolveAllSteps(state.recipe, state.values, { env, afJs: opts.afJs || defaultAfJs() });
    if (!state.machine) {
      state.machine = initialMachine(state.recipe, state.values, env);
    }
    state.phase = 'steps';
    state.stepIndex = firstActionableStepIndex(state.recipe, state.machine);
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
      if (!allChecked) return { ok: false, error: 'check all checklist items first' };
      const fails = (runReviewChecks(step, {
        loopJsonPath: step.files && step.files[0],
        specPath: step.files && step.files[1],
      }) || []).filter((r) => r.level === 'fail');
      if (fails.length === 0) {
        state.review.awaitingOverride = false;
        finishReviewGateSuccess();
        return { ok: true };
      }
      if (state.review.overrideTyped === 'y') {
        state.review.awaitingOverride = false;
        finishReviewGateSuccess();
        return { ok: true };
      }
      state.review.awaitingOverride = true;
      return {
        ok: false,
        error: 'review gate: checks failed — press y to override',
        needReviewOverride: true,
        fails,
      };
    }

    if (needsCommitConfirm(rawStep) && !extra.commitConfirmed) {
      return { ok: false, needCommitConfirm: true };
    }

    actionRun(state.machine, step.id, state.recipe);
    state.running = true;
    state.lastFailure = null;

    try {
      if (step.kind === 'edit-file') {
        const seed = seedIfAbsent(step.path, step.seedFrom);
        state.output += `${seed.action}: ${seed.path}\n`;
        if (seed.warning) {
          state.output += `WARNING: ${seed.warning}\n`;
          process.stderr.write(`WARNING: ${seed.warning}\n`);
        }
        await suspendUi();
        const ed = env.EDITOR || env.VISUAL || 'vi';
        const { execSync } = require('child_process');
        execSync(`${ed} ${JSON.stringify(step.path)}`, { stdio: 'inherit' });
        await resumeUi();
        state.running = false;
        actionComplete(state.machine, step.id, state.recipe, { exitCode: 0 });
        advanceStepSelection();
        return { ok: true };
      }

      if (step.kind === 'config-edit') {
        const { after, before, created, data } = applyConfigPatch(step.path, step.patch, {
          createIfMissing: step.createIfMissing,
        });
        let finalAfter = after;
        let gateNote = '';
        if (step.normalizePhaseGates != null && data && typeof data === 'object') {
          const { normalizePhaseGatesForPlannedPhaseGate } = require('./loop-policy-pin');
          const norm = normalizePhaseGatesForPlannedPhaseGate(data, step.normalizePhaseGates);
          if (norm.changed) {
            finalAfter = JSON.stringify(data, null, 2) + '\n';
            gateNote = `cleared phase gate(s) for unattended plannedPhaseGate=none: ${norm.cleared.join(', ')}\n`;
          }
        }
        state.output +=
          (created ? `created ${step.path}\n` : '') + diffLines(before, finalAfter) + '\n' + gateNote;
        if (!extra.dryRun) writeConfigAtomic(step.path, finalAfter);
        state.running = false;
        actionComplete(state.machine, step.id, state.recipe, { exitCode: 0 });
        advanceStepSelection();
        return { ok: true };
      }

      if (step.kind === 'ensure-dashboard') {
        const { ensureSpaceDashboardServe } = require('../../dashboard-ensure');
        if (step.spaceError) throw new Error(step.spaceError);
        const result = ensureSpaceDashboardServe({
          space: step.space,
          env: state.env || process.env,
          dryRun: Boolean(extra.dryRun),
        });
        if (!result.ok) throw new Error(result.error || 'ensure-dashboard failed');
        const note = result.alreadyRunning
          ? `dashboard already running for space "${result.space}"`
          : result.dryRun
            ? `dry-run: would start dashboard for space "${result.space}"`
            : `started dashboard for space "${result.space}" (pid ${result.pid})`;
        state.output += `${note}\nport: ${result.port}\nurl: ${result.url}\n`;
        if (result.logFile) state.output += `log: ${result.logFile}\n`;
        state.running = false;
        actionComplete(state.machine, step.id, state.recipe, { exitCode: 0 });
        advanceStepSelection();
        return { ok: true, dashboard: result };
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
        actionComplete(state.machine, step.id, state.recipe, { exitCode: res.exitCode, error: res.error });
        if (ok) advanceStepSelection();
        else state.lastFailure = { stepId: step.id, exitCode: res.exitCode };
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
          actionComplete(state.machine, step.id, state.recipe, {
            exitCode: res.exitCode,
            error: res.error || 'command failed',
          });
          state.lastFailure = { stepId: step.id, exitCode: res.exitCode };
          return { ok: false, exitCode: res.exitCode };
        }
      }
      state.running = false;
      actionComplete(state.machine, step.id, state.recipe, { exitCode: 0 });
      advanceStepSelection();
      return { ok: true };
    } catch (err) {
      state.running = false;
      actionComplete(state.machine, step.id, state.recipe, { exitCode: 1, error: err.message });
      state.lastFailure = { stepId: step.id, error: err.message };
      return { ok: false, error: err.message };
    }
  }

  function advanceStepSelection() {
    state.stepIndex = firstActionableStepIndex(state.recipe, state.machine);
    const rawStep = state.recipe.steps[state.stepIndex];
    if (rawStep && rawStep.kind === 'review-gate') initReviewChecklist(rawStep);
  }

  function finishReviewGateSuccess() {
    const step = state.resolved[state.stepIndex];
    actionComplete(state.machine, step.id, state.recipe, { exitCode: 0 });
    state.review = { checklist: {}, overrideTyped: '', awaitingOverride: false };
    advanceStepSelection();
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
    const { models } = modelsForEngine(engine, state.recipe, { env });
    const cur = state.values.model;
    const inList = models.includes(cur);
    // Never carry a free-text / other-engine model into the new engine list
    // (e.g. cursor-only ids must not leak into copilot).
    if (!inList) {
      const defVar = (state.recipe.variables || []).find((v) => v.name === 'model');
      const recipeDefault = defVar && defVar.default;
      const fallbackModel =
        (models.includes('auto') && 'auto') ||
        (recipeDefault && models.includes(recipeDefault) && recipeDefault) ||
        models[0] ||
        '';
      state.values.model = fallbackModel;
      state.modelFreeText = false;
    }
    syncModelPickIndex();
    state.enginePickIndex = listEngines().indexOf(engine);
    if (state.enginePickIndex < 0) state.enginePickIndex = 0;
  }

  function defaultModelForEngine(engine) {
    const { models } = modelsForEngine(engine, state.recipe, { env });
    if (models.includes('auto')) return 'auto';
    const defVar = (state.recipe.variables || []).find((v) => v.name === 'model');
    if (defVar && defVar.default && models.includes(defVar.default)) return defVar.default;
    return models[0] || '';
  }

  function acceptModelFromList() {
    const engine = state.values.engine || 'copilot';
    const { models } = modelsForEngine(engine, state.recipe, { env });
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
    const rawStep = state.recipe.steps[state.stepIndex];
    const allChecked = (rawStep.checklist || []).every((_, i) => state.review.checklist[i]);
    if (!allChecked) return { ok: false, error: 'tick all checklist items first' };
    if (!state.review.awaitingOverride) {
      return { ok: false, error: 'press r to run checks first' };
    }
    state.review.overrideTyped = 'y';
    state.review.awaitingOverride = false;
    finishReviewGateSuccess();
    return { ok: true };
  }

  function retryStep() {
    const { actionRetry } = require('./machine');
    const stepId =
      state.lastFailure?.stepId || state.recipe.steps[state.stepIndex]?.id;
    if (!stepId) return { ok: false, error: 'no step' };
    const r = actionRetry(state.machine, stepId);
    if (r.ok) {
      state.lastFailure = null;
      const idx = stepIndexForId(state.recipe, stepId);
      if (idx >= 0) state.stepIndex = idx;
    }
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
      const stepId =
        state.lastFailure?.stepId || state.recipe.steps[state.stepIndex]?.id;
      const step = state.recipe.steps.find((s) => s.id === stepId);
      state.lastFailure = null;
      if (stepId) actionSkip(state.machine, stepId, state.recipe);
      advanceStepSelection();
      return step;
    },
    validateVars: () => validateAllVariables(state.recipe, state.values, env),
    modelsForEngine: (engine) => modelsForEngine(engine, state.recipe, { env }),
    defaultModelForEngine,
    validateModelId,
    varFieldError: (v) => {
      if (!v) return null;
      const r = validateVariableInContext(state.recipe, v, state.values, env);
      return r.ok ? null : r.error;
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