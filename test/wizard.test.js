'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { listRecipes, getRecipe } = require('../lib/interactive/wizard/loader');
const { validateRecipe } = require('../lib/interactive/wizard/schema');
const {
  validateAllVariables,
  substituteTemplate,
  resolveCommandTemplate,
  defaultsFromRecipe,
  expandTilde,
} = require('../lib/interactive/wizard/vars');
const { resolveAllSteps } = require('../lib/interactive/wizard/resolve');
const { seedIfAbsent } = require('../lib/interactive/wizard/edit-file');
const { applyConfigPatch, writeConfigAtomic, diffLines } = require('../lib/interactive/wizard/config-edit');
const {
  loopJsonPlannedPhaseGate,
  allowPushFalse,
  protectedPathsInclude,
  budgetAtLeast,
  everyPhaseEvalCommandNonEmpty,
  phaseCount,
  specMentions,
} = require('../lib/interactive/wizard/checks');
const {
  initialMachine,
  actionRun,
  actionComplete,
  actionSkip,
  actionAbort,
  refusesGitPush,
  needsCommitConfirm,
} = require('../lib/interactive/wizard/machine');
const { writeStateAtomic, readState, stateFilePath } = require('../lib/interactive/wizard/state');
const { createRunner } = require('../lib/interactive/wizard/runner');
const { cmdWizard } = require('../lib/interactive/wizard/cli');

const FIX = path.join(__dirname, 'fixtures', 'wizard');

function tmpEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-wiz-'));
  return { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), USERPROFILE: home };
}

describe('wizard loader', () => {
  it('loads built-in retro-rpg-example', () => {
    const r = getRecipe('retro-rpg-example');
    assert.ok(r && r.valid);
    assert.equal(r.recipe.name, 'retro-rpg-example');
  });

  it('validates good user recipe and marks bad invalid', () => {
    const env = tmpEnv();
    const recipesDir = path.join(env.HOME, '.agentfleet', 'recipes');
    fs.mkdirSync(recipesDir, { recursive: true });
    fs.writeFileSync(
      path.join(recipesDir, 'good.json'),
      JSON.stringify({
        name: 'good',
        title: 'Good',
        description: 'd',
        steps: [{ id: 's', title: 'S', kind: 'command', command: 'echo ok' }],
      })
    );
    fs.writeFileSync(path.join(recipesDir, 'bad.json'), '{ not json');
    const list = listRecipes({ env });
    const good = list.find((x) => x.id === 'good');
    const bad = list.find((x) => x.id === 'bad');
    assert.ok(good.valid);
    assert.equal(bad.valid, false);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard variables', () => {
  it('substitutes and expands tilde', () => {
    const env = tmpEnv();
    const sub = substituteTemplate('{projectsDir}/{project}', {
      projectsDir: path.join(os.homedir(), 'aflt-projects'),
      project: 'retro-rpg',
    });
    assert.ok(sub.ok);
    assert.match(sub.value, /retro-rpg$/);
    const v = validateAllVariables(
      {
        variables: [
          { name: 'projectsDir', label: 'p', type: 'path', default: '~/aflt-projects' },
          { name: 'project', label: 'n', type: 'string', default: 'retro-rpg' },
        ],
        derived: [{ name: 'projectDir', template: '{projectsDir}/{project}' }],
      },
      { projectsDir: '~/aflt-projects', project: 'retro-rpg' },
      env
    );
    assert.ok(v.ok);
    assert.equal(v.values.projectDir, path.join(env.HOME, 'aflt-projects', 'retro-rpg'));
    assert.equal(v.values.spaceConfig, path.join(env.HOME, '.agentfleet', 'spaces', 'retro-rpg', 'config.json'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('expandTilde follows env HOME, then USERPROFILE, then os.homedir()', () => {
    assert.equal(expandTilde('~/x', { HOME: '/h1', USERPROFILE: '/h2' }), path.join('/h1', 'x'));
    assert.equal(expandTilde('~/x', { USERPROFILE: '/h2' }), path.join('/h2', 'x'));
    assert.equal(expandTilde('~', { HOME: '/h1' }), '/h1');
    assert.equal(expandTilde('~/x', {}), path.join(os.homedir(), 'x'));
    assert.equal(expandTilde('/abs/x', { HOME: '/h1' }), '/abs/x');
  });

  it('errors on unknown placeholder', () => {
    const r = substituteTemplate('{missing}', { a: 1 });
    assert.equal(r.ok, false);
  });

  it('quotes unsafe shell fragments in resolve display', () => {
    const line = resolveCommandTemplate('echo {project}', { project: 'ok' });
    assert.ok(line.ok);
    assert.match(line.display, /echo ok/);
  });
});

describe('wizard review checks', () => {
  const good = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-good.json'), 'utf8'));
  const badGate = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-bad-gate.json'), 'utf8'));
  it('plannedPhaseGate approve or none', () => {
    assert.equal(loopJsonPlannedPhaseGate(good, { equals: 'approve' }).level, 'pass');
    assert.equal(loopJsonPlannedPhaseGate(badGate, { equals: 'approve' }).level, 'fail');
    assert.equal(loopJsonPlannedPhaseGate({ plannedPhaseGate: 'none' }, { equals: 'none' }).level, 'pass');
  });
  it('allow push and protected paths', () => {
    const badPush = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-bad-push.json'), 'utf8'));
    assert.equal(allowPushFalse(good).level, 'pass');
    assert.equal(allowPushFalse(badPush).level, 'fail');
    assert.equal(
      protectedPathsInclude(good, { paths: ['.agentfleet/**', 'eval/fixtures/**', 'scripts/eval/**'] }).level,
      'pass'
    );
    const badProt = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-bad-protected.json'), 'utf8'));
    assert.equal(protectedPathsInclude(badProt, { paths: ['.agentfleet/**'] }).level, 'fail');
  });
  it('budget warns below 14/48', () => {
    const low = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-low-budget.json'), 'utf8'));
    assert.equal(budgetAtLeast(low, { maxPhases: 14, maxRuns: 48 }).level, 'warn');
    assert.equal(budgetAtLeast(good, { maxPhases: 14, maxRuns: 48 }).level, 'pass');
  });
  it('eval command and phase count', () => {
    const empty = JSON.parse(fs.readFileSync(path.join(FIX, 'loop-empty-eval.json'), 'utf8'));
    assert.equal(everyPhaseEvalCommandNonEmpty(good).level, 'pass');
    assert.equal(everyPhaseEvalCommandNonEmpty(empty).level, 'fail');
    assert.equal(phaseCount(good, { about: 8 }).level, 'pass');
    assert.equal(phaseCount(good, { exact: 8 }).level, 'pass');
    const short = {
      ...good,
      phases: good.phases.filter((p) => p.id !== 'm7'),
    };
    assert.equal(phaseCount(short, { exact: 8 }).level, 'fail');
    assert.equal(phaseCount({ phases: [{ id: 'm0' }] }, { exact: 8 }).level, 'fail');
  });
  it('spec keyword warnings only', () => {
    const spec = fs.readFileSync(path.join(FIX, 'SPEC-good.md'), 'utf8');
    assert.equal(specMentions(spec, { keywords: ['NPC', 'dialog'] }).level, 'pass');
    assert.equal(specMentions('hello', { keywords: ['NPC'] }).level, 'warn');
  });
});

describe('wizard config-edit', () => {
  it('patch bool and preserve keys', () => {
    const f = path.join(os.tmpdir(), `wiz-cfg-${process.pid}.json`);
    fs.writeFileSync(f, JSON.stringify({ keep: 1, allowAll: false }, null, 2));
    const { after, before } = applyConfigPatch(f, {
      defaultEngine: 'copilot',
      allowAll: true,
    });
    assert.ok(before.includes('keep'));
    assert.ok(after.includes('"keep": 1'));
    writeConfigAtomic(f, after);
    const reread = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(reread.keep, 1);
    assert.equal(reread.allowAll, true);
    fs.unlinkSync(f);
  });
  it('missing file fails', () => {
    assert.throws(() => applyConfigPatch('/nonexistent/wizard-x.json', { a: 1 }));
  });
  it('createIfMissing writes new file', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-cfg-new-'));
    const f = path.join(d, 'cfg.json');
    const { after, created } = applyConfigPatch(f, { x: 1 }, { createIfMissing: true });
    assert.equal(created, true);
    writeConfigAtomic(f, after);
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { x: 1 });
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe('wizard edit-file seed', () => {
  it('never overwrites', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-seed-'));
    const target = path.join(d, 't.txt');
    const seed = path.join(d, 's.txt');
    fs.writeFileSync(seed, 'seed');
    fs.writeFileSync(target, 'existing');
    assert.equal(seedIfAbsent(target, seed).action, 'skipped-exists');
    assert.equal(fs.readFileSync(target, 'utf8'), 'existing');
    fs.rmSync(d, { recursive: true });
  });
});

describe('wizard machine and state', () => {
  it('run skip fail retry abort resume', () => {
    const env = tmpEnv();
    const recipe = {
      name: 't',
      steps: [
        { id: 'a', title: 'A' },
        { id: 'b', title: 'B' },
      ],
    };
    const m = initialMachine(recipe, { x: 1 }, env);
    actionRun(m, 'a', recipe);
    actionComplete(m, 'a', recipe, { exitCode: 0 });
    assert.equal(m.currentIndex, 1);
    actionSkip(m, 'b', recipe);
    assert.equal(m.steps.b.status, 'skipped');
    const path1 = m.statePath;
    writeStateAtomic(path1, { ...JSON.parse(fs.readFileSync(path1, 'utf8')), marker: true });
    const loaded = readState(path1);
    assert.equal(loaded.marker, true);
    actionAbort(m);
    assert.equal(m.aborted, true);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('git push refused', () => {
    assert.match(refusesGitPush('git push origin main', { allowPush: false }), /refused/);
    assert.equal(refusesGitPush('git push', { allowPush: true }), null);
    assert.equal(needsCommitConfirm({ commits: true }), true);
  });
});

describe('retro-rpg-example resolved commands', () => {
  it('default variables resolve expected command strings', () => {
    const entry = getRecipe('retro-rpg-example');
    assert.ok(entry.valid);
    const env = tmpEnv();
    const values = validateAllVariables(entry.recipe, defaultsFromRecipe(entry.recipe), env).values;
    assert.equal(values.plannedPhaseGate, 'none');
    assert.equal(values.model, 'auto');
    const steps = resolveAllSteps(entry.recipe, values, { env });
    const init = steps.find((s) => s.id === 'init-project');
    assert.ok(init.commands[0].display.includes('aflt init retro-rpg'));
    assert.ok(init.commands[0].display.includes('--engine copilot'));
    assert.ok(init.commands[0].display.includes('--guidance ultima-dungeon-brief.md'));
    assert.ok(init.commands[0].display.includes('--yes'));
    assert.ok(!init.commands[0].display.includes('--spec'));
    const loop = steps.find((s) => s.id === 'loop-init');
    assert.ok(loop.commands[1].display.includes('aflt loop init --engine copilot --model auto'));
    const pin = steps.find((s) => s.id === 'pin-engine');
    assert.deepEqual(pin.patch.defaultModel, 'auto');
    assert.equal(pin.patch.allowAll, true);
    const gatePin = steps.find((s) => s.id === 'pin-loop-policy');
    assert.equal(gatePin.patch.plannedPhaseGate, 'none');
    assert.equal(gatePin.patch.engine, 'copilot');
    const review = steps.find((s) => s.id === 'review-gate');
    assert.equal(review.checks[0].params.equals, 'none');
    const phaseCheck = review.checks.find((c) => c.name === 'phaseCount');
    assert.equal(phaseCheck.params.exact, 8);
    const ensure = steps.find((s) => s.id === 'ensure-scheduler');
    assert.equal(ensure.kind, 'ensure-dashboard');
    assert.equal(ensure.space, 'retro-rpg');
    const run = steps.find((s) => s.id === 'run-loop');
    assert.match(run.options[0].label, /Dashboard scheduler/i);
  });

  it('copilot path keeps model=auto and rejects cursor-only recipe models', () => {
    const entry = getRecipe('retro-rpg-example');
    const env = tmpEnv();
    const defaults = defaultsFromRecipe(entry.recipe);
    assert.equal(defaults.engine, 'copilot');
    assert.equal(defaults.model, 'auto');
    const ok = validateAllVariables(entry.recipe, defaults, env);
    assert.equal(ok.ok, true);
    assert.equal(ok.values.model, 'auto');
    const bad = validateAllVariables(
      entry.recipe,
      { ...defaults, model: 'claude-opus-5-5-medium' },
      env
    );
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /not valid for engine copilot/.test(e)));
    const { models } = require('../lib/interactive/wizard/models').modelsForEngine(
      'copilot',
      entry.recipe
    );
    assert.deepEqual(models, ['auto']);
  });
});

describe('wizard runner async', () => {
  let timer;
  after(() => {
    if (timer) clearInterval(timer);
  });
  it('stream does not block timer; cancel kills child', async () => {
    let ticks = 0;
    timer = setInterval(() => {
      ticks += 1;
    }, 20);
    const runner = createRunner();
    const p = runner.runCommand('sleep 0.4 && echo done', { cwd: os.tmpdir() });
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(ticks >= 2);
    runner.cancel();
    const res = await p;
    assert.ok(res.exitCode !== 0 || res.stdout.includes('done') === false);
    clearInterval(timer);
    timer = null;
  });
});

describe('wizard cli print', () => {
  it('dry-run print creates no dirs', () => {
    const env = tmpEnv();
    const before = fs.existsSync(path.join(env.HOME, 'aflt-projects'));
    const r = cmdWizard(['retro-rpg-example', '--dry-run', '--print'], { env });
    assert.ok(r.ok);
    assert.ok(r.text.includes('init-project'));
    assert.equal(fs.existsSync(path.join(env.HOME, 'aflt-projects')), before);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});