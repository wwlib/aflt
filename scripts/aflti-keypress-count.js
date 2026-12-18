#!/usr/bin/env node
'use strict';

/**
 * Count keypresses for "pick a recipe, keep the defaults, change only the
 * model" in the start flow (`aflt wizard`), up to the moment the steps start
 * running. Drives the pure flow (lib/interactive/wizard/start-flow.js) with
 * the same key semantics as the clack prompts; nothing runs and no engine is
 * asked (the model list is a fixed fake). The flow asks the engine, the model
 * and the project folder (one Enter each when the default is fine). Target: 5
 * keys for quick-example when the recipe is given on the command line (one more
 * down+enter when you pick it from the list); the test fails above 7.
 *
 * Usage:
 *   node scripts/aflti-keypress-count.js
 *   node scripts/aflti-keypress-count.js --recipe retro-rpg-example --json
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FAKE_MODELS = [
  { id: 'auto', name: 'Auto' },
  { id: 'model-a', name: 'Model A' },
  { id: 'model-b', name: 'Model B' },
  { id: 'model-c', name: 'Model C' },
];

function parseArgs(argv) {
  const out = { recipe: 'quick-example', json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--recipe' && argv[i + 1]) out.recipe = argv[++i];
    else if (argv[i] === '--json') out.json = true;
  }
  return out;
}

function countKeypresses(opts = {}) {
  const flow = require('../lib/interactive/wizard/start-flow');
  const { listRecipes } = require('../lib/interactive/wizard/loader');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-kpc-'));
  const env = { HOME: home, USERPROFILE: home, AGENTFLEET_HOME: path.join(home, '.agentfleet'), AGENTFLEET_TEST: '1' };
  try {
    const recipeId = opts.recipe || 'quick-example';
    const recipes = listRecipes({ env });
    let executed = null;
    const sim = flow.createSimulator(flow.createStartFlow({ recipes, env, cwd: home, recipeId }), {
      models: () => ({ source: 'live', models: FAKE_MODELS }),
      checkModel: () => ({ ok: true }),
      facts: () => ({ engineInstalled: { cursor: true, copilot: true, opencode: true } }),
      execute: (values) => {
        executed = values;
        return null;
      },
    });
    const steps = [];
    const guard = (n) => {
      if (steps.length > 40) throw new Error(`no way through after ${n} keys`);
    };
    if (sim.state.screen === 'recipe') {
      // Full flow: move to the recipe, choose it (not used when recipeId is set on the CLI).
      while (sim.rows[sim.cursor] && sim.rows[sim.cursor].value !== recipeId) {
        sim.press('down');
        steps.push('down');
        guard(steps.length);
      }
      sim.press('enter');
      steps.push('enter (recipe)');
    }
    // Engine (keep the default), model (first one that isn't the default), folder
    // (keep the suggested one), then Start.
    while (sim.state.screen !== 'summary' && steps.length < 40) {
      const screen = sim.state.screen;
      if (screen === 'engine') {
        sim.press('enter');
        steps.push('enter (engine)');
      } else if (screen === 'model') {
        const row = sim.rows[sim.cursor];
        if (row && row.value.startsWith(flow.V.MODEL) && row.value !== `${flow.V.MODEL}auto`) {
          sim.press('enter');
          steps.push('enter (model)');
        } else {
          sim.press('down');
          steps.push('down');
        }
      } else if (screen === 'setting') {
        sim.press('enter');
        steps.push('enter (folder)');
      } else {
        throw new Error(`unexpected screen ${screen}`);
      }
      guard(steps.length);
    }
    if (sim.state.screen === 'summary') {
      sim.press('enter');
      steps.push('enter (start)');
    }
    return {
      recipe: recipeId,
      count: sim.keys.length,
      keys: steps,
      reachedRun: Boolean(executed),
      model: executed ? executed.model : null,
    };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const r = countKeypresses(args);
  if (args.json) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else process.stdout.write(`${r.recipe}: ${r.count} keys (${r.keys.join(', ')})${r.reachedRun ? '' : ' — did not reach the run'}\n`);
  process.exitCode = r.reachedRun ? 0 : 1;
}

module.exports = { countKeypresses, FAKE_MODELS };
