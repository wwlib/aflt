'use strict';

const { writeStateAtomic, readState, stateFilePath } = require('./state');

const STATUS = ['pending', 'running', 'done', 'failed', 'skipped'];

function initialMachine(recipe, values, env) {
  const steps = {};
  for (const s of recipe.steps) {
    steps[s.id] = { status: 'pending', exitCode: null, startedAt: null, finishedAt: null, error: null };
  }
  return {
    recipeId: recipe.name || recipe._meta.id,
    values,
    currentIndex: 0,
    steps,
    aborted: false,
    statePath: stateFilePath(recipe.name || recipe._meta.id, values, env),
  };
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

function setStepStatus(machine, stepId, patch) {
  machine.steps[stepId] = { ...machine.steps[stepId], ...patch };
  persistMachine(machine);
}

function actionRun(machine, recipe) {
  const step = stepAt(recipe, machine.currentIndex);
  if (!step) return { ok: false, error: 'no step' };
  setStepStatus(machine, step.id, { status: 'running', startedAt: new Date().toISOString(), error: null });
  return { ok: true, step };
}

function actionComplete(machine, stepId, { exitCode = 0, error = null } = {}) {
  const status = exitCode === 0 && !error ? 'done' : 'failed';
  setStepStatus(machine, stepId, {
    status,
    exitCode,
    error,
    finishedAt: new Date().toISOString(),
  });
  if (status === 'done') {
    machine.currentIndex += 1;
    persistMachine(machine);
  }
  return status;
}

function actionSkip(machine, recipe) {
  const step = stepAt(recipe, machine.currentIndex);
  if (!step) return { ok: false };
  setStepStatus(machine, step.id, { status: 'skipped', finishedAt: new Date().toISOString() });
  machine.currentIndex += 1;
  persistMachine(machine);
  return { ok: true };
}

function actionRetry(machine, recipe) {
  const step = stepAt(recipe, machine.currentIndex);
  if (!step) return { ok: false, error: 'no step' };
  const st = machine.steps[step.id];
  if (!st || st.status !== 'failed') return { ok: false, error: 'step not failed' };
  machine.steps[step.id] = {
    ...st,
    status: 'pending',
    exitCode: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
  persistMachine(machine);
  return { ok: true, stepId: step.id };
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
  setStepStatus,
  actionRun,
  actionComplete,
  actionSkip,
  actionRetry,
  actionAbort,
  needsCommitConfirm,
  refusesGitPush,
};