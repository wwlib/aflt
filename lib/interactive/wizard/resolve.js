'use strict';

const { resolveStep } = require('./vars');
const { defaultAfJs } = require('./runner');

function resolveAllSteps(recipe, values, opts = {}) {
  const afJs = opts.afJs || defaultAfJs();
  const steps = [];
  for (const s of recipe.steps) {
    steps.push(resolveStep(recipe, s, values, { ...opts, afJs }));
  }
  return steps;
}

module.exports = {
  resolveAllSteps,
};