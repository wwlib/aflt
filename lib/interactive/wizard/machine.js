'use strict';

const { writeStateAtomic, readState, stateFilePath } = require('./state');

const STATUS = ['pending', 'running', 'done', 'failed', 'skipped'];

function initialMachine(recipe, values, env) {
  const steps = {};
  for (const s of recipe.steps) {
    steps[s.id] = { status: 'pending', exitCode: null, startedAt: null, finishedAt: null, error: null };
  }
  const machine = {
    recipeId: recipe.name || recipe._meta.id,
    values,
    currentIndex: 0,
    steps,
    aborted: false,
    statePath: stateFilePath(recipe.name || recipe._meta.id, values, env),
  };
  recomputeCurrentIndex(machine, recipe);
  return machine;
}

function loadMachineFromState(filePath, recipe) {
  const raw = readState(filePath);
  if (!raw) return null;
  const machine = {
    recipeId: raw.recipeId,
    values: raw.values,
    currentIndex: raw.currentIndex || 0,
    steps: raw.steps || {},
    aborted: Boolean(raw.aborted),
    statePath: filePath,
  };
  for (const s of recipe.steps) {
    if (!machine.steps[s.id]) {
      machine.steps[s.id] = { status: 'pending', exitCode: null, startedAt: null, finishedAt: null };
    }
  }
  for (const id of Object.keys(machine.steps)) {
    if (machine.steps[id].status === 'running') {
      machine.steps[id].status = 'pending';
      machine.steps[id].startedAt = null;
    }
  }
  recomputeCurrentIndex(machine, recipe);
  return machine;
}

function persistMachine(machine) {
  writeStateAtomic(machine.statePath, {
    recipeId: machine.recipeId,
    values: machine.values,
    currentIndex: machine.currentIndex,
    steps: machine.steps,
    aborted: machine.aborted,
    updatedAt: new Date().toISOString(),
  });
}

function stepAt(recipe, index) {
  return recipe.steps[index] || null;
}

function stepIndexForId(recipe, stepId) {
  return recipe.steps.findIndex((s) => s.id === stepId);
}

function recomputeCurrentIndex(machine, recipe) {
  if (!recipe || !recipe.steps) return;
  for (let i = 0; i < recipe.steps.length; i++) {
    const id = recipe.steps[i].id;
    const st = machine.steps[id]?.status || 'pending';
    if (st !== 'done' && st !== 'skipped') {
      machine.currentIndex = i;
      return;
    }
  }
  machine.currentIndex = recipe.steps.length;
}

function firstActionableStepIndex(recipe, machine) {
  if (!recipe || !recipe.steps) return 0;
  for (let i = 0; i < recipe.steps.length; i++) {
    const id = recipe.steps[i].id;
    const st = machine.steps[id]?.status || 'pending';
    if (st === 'pending' || st === 'failed') return i;
  }
  return Math.max(0, recipe.steps.length - 1);
}

function setStepStatus(machine, stepId, patch) {
  machine.steps[stepId] = { ...machine.steps[stepId], ...patch };
  persistMachine(machine);
}

function actionRun(machine, stepId, recipe) {
  if (!machine.steps[stepId]) return { ok: false, error: 'unknown step' };
  setStepStatus(machine, stepId, {
    status: 'running',
    startedAt: new Date().toISOString(),
    error: null,
  });
  if (recipe) recomputeCurrentIndex(machine, recipe);
  const step = recipe ? recipe.steps.find((s) => s.id === stepId) : null;
  return { ok: true, step, stepId };
}

function actionComplete(machine, stepId, recipe, { exitCode = 0, error = null } = {}) {
  const status = exitCode === 0 && !error ? 'done' : 'failed';
  setStepStatus(machine, stepId, {
    status,
    exitCode,
    error,
    finishedAt: new Date().toISOString(),
  });
  if (recipe) {
    recomputeCurrentIndex(machine, recipe);
    persistMachine(machine);
  }
  return status;
}

function actionSkip(machine, stepId, recipe) {
  if (!machine.steps[stepId]) return { ok: false };
  setStepStatus(machine, stepId, { status: 'skipped', finishedAt: new Date().toISOString() });
  if (recipe) recomputeCurrentIndex(machine, recipe);
  return { ok: true };
}

function actionRetry(machine, stepId) {
  if (!stepId || !machine.steps[stepId]) return { ok: false, error: 'no step' };
  const st = machine.steps[stepId];
  if (!st || st.status !== 'failed') return { ok: false, error: 'step not failed' };
  machine.steps[stepId] = {
    ...st,
    status: 'pending',
    exitCode: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
  persistMachine(machine);
  return { ok: true, stepId };
}

function actionAbort(machine) {
  machine.aborted = true;
  persistMachine(machine);
}

function needsCommitConfirm(step) {
  return Boolean(step.commits);
}

function refusesGitPush(commandLine, step) {
  if (!/\bgit\s+push\b/.test(commandLine)) return null;
  if (step.allowPush) return null;
  return 'git push is refused unless the step sets allowPush and is confirmed';
}

module.exports = {
  STATUS,
  initialMachine,
  loadMachineFromState,
  persistMachine,
  stepAt,
  stepIndexForId,
  recomputeCurrentIndex,
  firstActionableStepIndex,
  setStepStatus,
  actionRun,
  actionComplete,
  actionSkip,
  actionRetry,
  actionAbort,
  needsCommitConfirm,
  refusesGitPush,
};