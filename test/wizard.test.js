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
    assert.match(r.recipe.title, /Tile Quest/);
    assert.doesNotMatch(r.recipe.title, /Ultima/);
    assert.doesNotMatch(r.recipe.description, /dungeon-opus|8812|Ultima/);
    assert.equal(r.recipe.variables.find((v) => v.name === 'brief').default, 'retro-rpg-brief.md');
    assert.ok(fs.existsSync(path.join(r.recipe._meta.dir, 'retro-rpg-brief.md')));
    const brief = fs.readFileSync(path.join(r.recipe._meta.dir, 'retro-rpg-brief.md'), 'utf8');
    // #133: drop items, $PORT for npm start, milestones 0–7 align with m0-init … m7-story
    assert.match(brief, /\*\*D\*\*rop/);
    assert.match(brief, /full pack never blocks progress/i);
    assert.match(brief, /quest item can always be picked up/i);
    assert.match(brief, /`npm start` listens on `\$PORT`/);
    assert.match(brief, /PORT=0/);
    assert.match(brief, /requests `\/health`/);
    assert.doesNotMatch(brief, /^9\. \*\*Eval/im);
    for (const id of ['m0-init', 'm1-art', 'm2-village', 'm3-npcs', 'm4-dungeon', 'm5-combat', 'm6-sound', 'm7-story']) {
      assert.match(brief, new RegExp(`\`${id}\``));
    }
    assert.match(brief, /### Eval and improve/);
    assert.match(brief, /numbered \*\*0–7\*\*/);
  });

  it('loads built-in quick-example', () => {
    const r = getRecipe('quick-example');
    assert.ok(r && r.valid);
    assert.equal(r.recipe.name, 'quick-example');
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

  it('budgetAtLeast treats omitted or unlimited caps as no limits (pass)', () => {
    const floor = { maxPhases: 14, maxRuns: 48, maxHours: 4 };
    assert.equal(budgetAtLeast({ budget: {} }, floor).level, 'pass');
    assert.equal(budgetAtLeast({ budget: {} }, floor).message, 'budget has no limits');
    assert.equal(
      budgetAtLeast({ budget: { maxPhases: 'unlimited', maxRuns: 'none', maxHours: 0 } }, floor).level,
      'pass'
    );
    const mixed = budgetAtLeast({ budget: { maxPhases: 20, maxRuns: 'unlimited', maxHours: 4 } }, floor);
    assert.equal(mixed.level, 'pass');
    const lowHour = budgetAtLeast({ budget: { maxPhases: 'unlimited', maxRuns: 48, maxHours: 1 } }, floor);
    assert.equal(lowHour.level, 'warn');
    assert.match(lowHour.message, /maxHours/);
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
  const { UNSET, isUnset } = require('../lib/interactive/wizard/config-edit');
  const { coercePatchValue, validateVariableValue } = require('../lib/interactive/wizard/vars');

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

  it('dotted path set and numberOrUnset deletes unlimited', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-cfg-tok-'));
    const f = path.join(d, 'loop.json');
    fs.writeFileSync(
      f,
      JSON.stringify(
        {
          plannedPhaseGate: 'approve',
          engine: 'cursor',
          budget: { maxRuns: 48, maxHours: 4, maxPhases: 14, maxTokens: 5_000_000 },
        },
        null,
        2
      )
    );
    const unsetVal = coercePatchValue('budget.maxTokens', 'unlimited', {
      'budget.maxTokens': 'numberOrUnset',
    });
    assert.equal(isUnset(unsetVal), true);
    const { after } = applyConfigPatch(f, {
      plannedPhaseGate: 'none',
      engine: 'copilot',
      'budget.maxTokens': unsetVal,
    });
    writeConfigAtomic(f, after);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(data.plannedPhaseGate, 'none');
    assert.equal(data.engine, 'copilot');
    assert.equal(data.budget.maxRuns, 48);
    assert.equal(data.budget.maxTokens, undefined);
    assert.ok(!('maxTokens' in data.budget));

    const numVal = coercePatchValue('budget.maxTokens', '9000', {
      'budget.maxTokens': 'numberOrUnset',
    });
    assert.equal(numVal, 9000);
    const pinned = applyConfigPatch(f, { 'budget.maxTokens': numVal });
    writeConfigAtomic(f, pinned.after);
    assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).budget.maxTokens, 9000);
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('tokenBudget and budgetLimit variables validate unlimited or a positive int', () => {
    for (const type of ['tokenBudget', 'budgetLimit']) {
      const v = { name: 'maxTokens', label: 'T', type };
      assert.deepEqual(validateVariableValue(v, 'unlimited'), { ok: true, value: 'unlimited' });
      assert.deepEqual(validateVariableValue(v, ''), { ok: true, value: 'unlimited' });
      assert.deepEqual(validateVariableValue(v, '0'), { ok: true, value: 'unlimited' });
      assert.deepEqual(validateVariableValue(v, 'none'), { ok: true, value: 'unlimited' });
      assert.deepEqual(validateVariableValue(v, '12000'), { ok: true, value: '12000' });
      assert.equal(validateVariableValue(v, 'nope').ok, false);
    }
    assert.equal(UNSET.__afltUnset, true);
    const { formatBudgetLimitDisplay, isUnlimitedBudgetValue } = require('../lib/interactive/wizard/vars');
    assert.equal(formatBudgetLimitDisplay('unlimited'), 'no limits');
    assert.equal(formatBudgetLimitDisplay(''), 'no limits');
    assert.equal(formatBudgetLimitDisplay('9000'), '9000');
    assert.equal(isUnlimitedBudgetValue('none'), true);
  });
});

describe('wizard pin-loop-policy phase gates', () => {
  const { normalizePhaseGatesForPlannedPhaseGate } = require('../lib/interactive/wizard/loop-policy-pin');

  it('clears plan-next and other approve gates when plannedPhaseGate is none', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-gate-clear-'));
    const f = path.join(d, 'loop.json');
    fs.writeFileSync(
      f,
      JSON.stringify(
        {
          plannedPhaseGate: 'approve',
          engine: 'cursor',
          budget: { maxRuns: 48, maxHours: 4, maxPhases: 14, maxTokens: 5_000_000 },
          phases: [
            { id: 'm0', eval: { command: 'npm test' } },
            { id: 'm1', gate: 'approve', eval: { command: 'npm test' } },
            { id: 'plan-next', type: 'plan-next', gate: 'approve', force: true },
          ],
        },
        null,
        2
      )
    );
    const { UNSET } = require('../lib/interactive/wizard/config-edit');
    const { data } = applyConfigPatch(f, {
      plannedPhaseGate: 'none',
      engine: 'copilot',
      'budget.maxTokens': UNSET,
    });
    const norm = normalizePhaseGatesForPlannedPhaseGate(data, 'none');
    assert.equal(norm.changed, true);
    assert.ok(norm.cleared.includes('plan-next'));
    assert.ok(norm.cleared.includes('m1'));
    assert.equal(data.plannedPhaseGate, 'none');
    assert.equal(data.phases.find((p) => p.id === 'plan-next').gate, undefined);
    assert.equal(data.phases.find((p) => p.id === 'm1').gate, undefined);
    assert.ok(!('maxTokens' in data.budget));
    writeConfigAtomic(f, JSON.stringify(data, null, 2) + '\n');
    const reread = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(reread.phases.find((p) => p.id === 'plan-next').gate, undefined);
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('keeps approve gates when plannedPhaseGate is approve', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-gate-keep-'));
    const f = path.join(d, 'loop.json');
    fs.writeFileSync(
      f,
      JSON.stringify(
        {
          plannedPhaseGate: 'none',
          phases: [
            { id: 'm1', gate: 'approve' },
            { id: 'plan-next', type: 'plan-next', gate: 'approve' },
          ],
        },
        null,
        2
      )
    );
    const { data: patched } = applyConfigPatch(f, { plannedPhaseGate: 'approve' });
    const norm = normalizePhaseGatesForPlannedPhaseGate(patched, 'approve');
    assert.equal(norm.changed, false);
    assert.equal(patched.plannedPhaseGate, 'approve');
    assert.equal(patched.phases.find((p) => p.id === 'plan-next').gate, 'approve');
    assert.equal(patched.phases.find((p) => p.id === 'm1').gate, 'approve');
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('the start summary shows approvals and limits in plain words', () => {
    const flow = require('../lib/interactive/wizard/start-flow');
    const env = tmpEnv();
    const recipes = require('../lib/interactive/wizard/loader').listRecipes({ env });
    let st = flow.createStartFlow({ recipes, recipeId: 'quick-example', sets: { model: 'auto' }, env });
    st = flow.withFacts(flow.takeEffects(st).state, {});
    const rows = Object.fromEntries(flow.summaryRows(st).map((r) => [r.id, r.value]));
    assert.equal(rows.approvals, 'Never stops to ask you');
    assert.equal(rows.limits, 'None; stops when the plan is done');
    st.answers.plannedPhaseGate = 'approve';
    st.answers.maxHours = '2';
    st.answers.maxRuns = '20';
    const rows2 = Object.fromEntries(flow.summaryRows(st).map((r) => [r.id, r.value]));
    assert.equal(rows2.approvals, 'Asks before each new planned step');
    assert.match(rows2.limits, /2 hours/);
    assert.match(rows2.limits, /20 agent runs/);
    fs.rmSync(env.HOME, { recursive: true, force: true });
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

  it('warns when existing seeded file differs from bundled seed', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wiz-seed-diff-'));
    const target = path.join(d, 't.txt');
    const seed = path.join(d, 's.txt');
    fs.writeFileSync(seed, 'seed-content');
    fs.writeFileSync(target, 'different');
    const r = seedIfAbsent(target, seed);
    assert.equal(r.action, 'skipped-exists');
    assert.match(r.warning, /differs from bundled seed/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'different');
    fs.writeFileSync(target, 'seed-content');
    const same = seedIfAbsent(target, seed);
    assert.equal(same.action, 'skipped-exists');
    assert.equal(same.warning, undefined);
    fs.rmSync(d, { recursive: true });
  });
});

describe('wizard loop-init vars and init space', () => {
  it('appends --var from loopInitVars and injects --space for init', () => {
    const recipe = {
      name: 'demo',
      title: 'Demo',
      description: 'd',
      variables: [
        { name: 'project', label: 'P', type: 'string', default: 'my-game' },
        { name: 'port', label: 'Port', type: 'port', default: 9001 },
        { name: 'engine', label: 'E', type: 'engine', default: 'cursor' },
      ],
      loopInitVars: ['port'],
      steps: [
        {
          id: 'init-project',
          title: 'Init',
          kind: 'aflt',
          commands: ['aflt init {project} --engine {engine} --yes'],
        },
        {
          id: 'loop-init',
          title: 'Loop',
          kind: 'aflt',
          commands: ['aflt loop init --engine {engine}'],
        },
      ],
    };
    const v = validateRecipe(recipe);
    assert.equal(v.ok, true);
    const ctx = { project: 'my-game', port: 9001, engine: 'cursor' };
    const steps = resolveAllSteps(v.recipe, ctx, {});
    assert.match(steps[0].commands[0].display, /aflt init my-game --space my-game/);
    assert.match(steps[1].commands[0].display, /--var port=9001/);
    assert.ok(!steps[1].commands[0].display.includes('--var engine='));
  });

  it('passes no --var when recipe has no variables', () => {
    const recipe = {
      name: 'bare',
      title: 'Bare',
      description: 'd',
      variables: [],
      steps: [
        {
          id: 'loop-init',
          title: 'Loop',
          kind: 'aflt',
          commands: ['aflt loop init --engine cursor'],
        },
      ],
    };
    const v = validateRecipe(recipe);
    assert.equal(v.ok, true);
    const steps = resolveAllSteps(v.recipe, {}, {});
    assert.equal(steps[0].commands[0].display.includes('--var'), false);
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
    assert.ok(init.commands[0].display.includes('--space retro-rpg'));
    assert.ok(init.commands[0].display.includes('--engine copilot'));
    assert.ok(init.commands[0].display.includes('--guidance retro-rpg-brief.md'));
    assert.ok(init.commands[0].display.includes('--yes'));
    assert.ok(!init.commands[0].display.includes('--spec'));
    const loop = steps.find((s) => s.id === 'loop-init');
    assert.equal(loop.commands.length, 1, 'no --dry-run preview or ls in the recipe');
    assert.ok(loop.commands[0].display.includes('aflt loop init --engine copilot --model auto'));
    assert.ok(loop.commands[0].display.includes('--var port=8812'));
    assert.ok(loop.commands[0].display.includes('--var maxTokens=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxPhases=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxHours=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxRuns=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var plannedPhaseGate=none'));
    assert.ok(loop.commands[0].display.includes('--no-gate'));
    assert.equal(values.maxTokens, 'unlimited');
    assert.equal(values.maxPhases, 'unlimited');
    assert.equal(values.maxHours, 'unlimited');
    assert.equal(values.maxRuns, 'unlimited');
    assert.equal(values.plannedPhaseGate, 'none');
    const pin = steps.find((s) => s.id === 'save-ai-settings');
    assert.deepEqual(pin.patch.defaultModel, 'auto');
    assert.equal(pin.patch.allowAll, true);
    const gatePin = steps.find((s) => s.id === 'apply-loop-settings');
    assert.equal(gatePin.patch.plannedPhaseGate, 'none');
    assert.equal(gatePin.patch.engine, 'copilot');
    assert.equal(gatePin.normalizePhaseGates, 'none');
    for (const key of ['budget.maxTokens', 'budget.maxPhases', 'budget.maxHours', 'budget.maxRuns']) {
      assert.ok(gatePin.patch[key], key);
      assert.equal(gatePin.patch[key], 'unlimited', key);
    }
    const pinStep = entry.recipe.steps.find((st) => st.id === 'apply-loop-settings');
    for (const key of ['budget.maxTokens', 'budget.maxPhases', 'budget.maxHours', 'budget.maxRuns']) {
      assert.equal(pinStep.patchTypes[key], 'numberOrUnlimited', key);
    }
    const ppg = entry.recipe.variables.find((v) => v.name === 'plannedPhaseGate');
    assert.equal(ppg.choiceLabels.none, 'Never stops to ask you');
    const review = steps.find((s) => s.id === 'check-plan');
    assert.equal(review.kind, 'review-gate');
    assert.equal(review.checks[0].params.equals, 'none');
    const phaseCheck = review.checks.find((c) => c.name === 'phaseCount');
    assert.equal(phaseCheck.params.exact, 8);
    assert.equal(steps.some((s) => s.kind === 'ensure-dashboard' || s.kind === 'choice'), false);
    const start = steps[steps.length - 1];
    assert.equal(start.id, 'start-loop');
    assert.deepEqual(start.commands.map((c) => c.display), ['aflt loop start .agentfleet/loop.json']);
  });

  it('copilot path keeps model=auto and accepts valid Copilot ids; cursor checks the engine list', () => {
    const entry = getRecipe('retro-rpg-example');
    const env = tmpEnv();
    const defaults = defaultsFromRecipe(entry.recipe);
    assert.equal(defaults.engine, 'copilot');
    assert.equal(defaults.model, 'auto');
    const ok = validateAllVariables(entry.recipe, defaults, env);
    assert.equal(ok.ok, true);
    assert.equal(ok.values.model, 'auto');
    const opus = validateAllVariables(entry.recipe, { ...defaults, model: 'claude-opus-5.5' }, env);
    assert.equal(opus.ok, true, opus.errors && opus.errors.join('; '));
    assert.equal(opus.values.model, 'claude-opus-5.5');
    assert.equal(entry.recipe.models, undefined);

    require('../lib/engine-models').writeCache(
      'cursor',
      [{ id: 'auto', name: 'Auto' }, { id: 'claude-opus-5-5-high', name: 'Opus 5.5 High' }],
      env
    );
    const bad = validateAllVariables(
      entry.recipe,
      { ...defaults, engine: 'cursor', model: 'claude-opus-5.5' },
      env
    );
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => /isn't a Cursor model/.test(e)), bad.errors.join('; '));
    const good = validateAllVariables(
      entry.recipe,
      { ...defaults, engine: 'cursor', model: 'claude-opus-5-5-high' },
      env
    );
    assert.equal(good.ok, true, good.errors && good.errors.join('; '));
    fs.rmSync(env.HOME, { recursive: true, force: true });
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

  it('list includes quick-example and retro-rpg-example', () => {
    const env = tmpEnv();
    const listed = cmdWizard(['--list'], { env });
    assert.ok(listed.ok);
    assert.match(listed.text, /quick-example/);
    assert.match(listed.text, /retro-rpg-example/);
    const jsonList = cmdWizard(['--list', '--json'], { env });
    assert.ok(jsonList.ok);
    const ids = jsonList.json.map((r) => r.id);
    assert.ok(ids.includes('quick-example'));
    assert.ok(ids.includes('retro-rpg-example'));
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('quick-example dry-run print creates no dirs', () => {
    const env = tmpEnv();
    const before = fs.existsSync(path.join(env.HOME, 'aflt-projects'));
    const r = cmdWizard(['quick-example', '--dry-run', '--print'], { env });
    assert.ok(r.ok);
    for (const id of ['copy-brief', 'init-project', 'save-ai-settings', 'loop-init', 'apply-loop-settings', 'check-plan', 'start-loop']) {
      assert.ok(r.text.includes(`## ${id}:`), id);
    }
    assert.doesNotMatch(r.text, /ensure-dashboard|dashboard|loop run/);
    assert.equal(fs.existsSync(path.join(env.HOME, 'aflt-projects')), before);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard --set', () => {
  it('applies repeated --set name=value and --set=name=value (not swallowed by parseArgs)', () => {
    const env = tmpEnv();
    const r = cmdWizard(
      [
        'quick-example',
        '--set',
        'project=set-proj',
        '--set=maxTokens=1234',
        '--set',
        'maxPhases=20',
        '--dry-run',
        '--print',
        '--json',
      ],
      { env }
    );
    assert.ok(r.ok, r.error);
    assert.equal(r.json.variables.project, 'set-proj');
    assert.equal(String(r.json.variables.maxTokens), '1234');
    assert.equal(String(r.json.variables.maxPhases), '20');
    const init = r.json.steps.find((s) => s.id === 'init-project');
    assert.ok(init.commands[0].display.includes('aflt init set-proj'));
    const pin = r.json.steps.find((s) => s.id === 'apply-loop-settings');
    assert.equal(pin.patch['budget.maxTokens'], 1234);
    assert.equal(pin.patch['budget.maxPhases'], 20);
    assert.equal(pin.patch['budget.maxHours'], 'unlimited');
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });

  it('--set before the recipe id and boolean values still work', () => {
    const env = tmpEnv();
    const r = cmdWizard(
      ['--set', 'allowAll=false', 'quick-example', '--set', 'project=other', '--dry-run', '--json'],
      { env }
    );
    assert.ok(r.ok, r.error);
    assert.equal(r.json.variables.project, 'other');
    assert.equal(r.json.variables.allowAll, false);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});

describe('wizard recipes share generic unattended mechanisms', () => {
  for (const id of ['retro-rpg-example', 'quick-example']) {
    it(`${id}: unlimited budgets, loopInitVars, plain approvals label, phase-gate clearing`, () => {
      const entry = getRecipe(id);
      assert.ok(entry.valid, (entry.errors || []).join('; '));
      const recipe = entry.recipe;
      const budgetVars = recipe.variables.filter((v) => v.type === 'tokenBudget' || v.type === 'budgetLimit');
      assert.deepEqual(
        budgetVars.map((v) => v.name).sort(),
        ['maxHours', 'maxPhases', 'maxRuns', 'maxTokens']
      );
      for (const v of budgetVars) {
        assert.equal(v.default, 'unlimited', v.name);
        assert.ok(recipe.loopInitVars.includes(v.name), v.name);
      }
      assert.ok(recipe.loopInitVars.includes('plannedPhaseGate'));
      const gateVar = recipe.variables.find((v) => v.name === 'plannedPhaseGate');
      assert.equal(gateVar.default, 'none');
      assert.equal(gateVar.choiceLabels.none, 'Never stops to ask you');
      const pin = recipe.steps.find((s) => s.id === 'apply-loop-settings');
      assert.equal(pin.normalizePhaseGates, '{plannedPhaseGate}');
      for (const key of ['budget.maxTokens', 'budget.maxPhases', 'budget.maxHours', 'budget.maxRuns']) {
        assert.equal(pin.patchTypes[key], 'numberOrUnlimited', key);
      }
    });
  }
});

describe('quick-example resolved commands', () => {
  it('default variables resolve expected command strings', () => {
    const entry = getRecipe('quick-example');
    assert.ok(entry.valid);
    const env = tmpEnv();
    const values = validateAllVariables(entry.recipe, defaultsFromRecipe(entry.recipe), env).values;
    assert.equal(values.engine, 'cursor');
    assert.equal(values.model, 'auto');
    assert.equal(values.plannedPhaseGate, 'none');
    assert.equal(values.allowAll, true);
    assert.equal(values.brief, 'quick-example-brief.md');
    assert.equal(values.project, 'quick-cli');
    assert.equal(Object.prototype.hasOwnProperty.call(values, 'port'), false);
    assert.ok(!entry.recipe.variables.some((v) => v.name === 'port'));

    const steps = resolveAllSteps(entry.recipe, values, { env });
    const init = steps.find((s) => s.id === 'init-project');
    assert.ok(init.commands[0].display.includes('aflt init quick-cli'));
    assert.ok(init.commands[0].display.includes('--engine cursor'));
    assert.ok(init.commands[0].display.includes('--guidance quick-example-brief.md'));
    assert.ok(init.commands[0].display.includes('--yes'));
    assert.ok(!init.commands[0].display.includes('--spec'));

    const loop = steps.find((s) => s.id === 'loop-init');
    assert.equal(loop.commands.length, 1);
    assert.ok(loop.commands[0].display.includes('aflt loop init --engine cursor --model auto'));
    assert.ok(loop.commands[0].display.includes('--var maxTokens=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxPhases=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxHours=unlimited'));
    assert.ok(loop.commands[0].display.includes('--var maxRuns=unlimited'));
    assert.ok(loop.commands[0].display.includes('--no-gate'));

    const pin = steps.find((s) => s.id === 'save-ai-settings');
    assert.deepEqual(pin.patch.defaultModel, 'auto');
    assert.equal(pin.patch.defaultEngine, 'cursor');
    assert.equal(pin.patch.allowAll, true);

    const gatePin = steps.find((s) => s.id === 'apply-loop-settings');
    assert.equal(gatePin.patch.plannedPhaseGate, 'none');
    assert.equal(gatePin.patch.engine, 'cursor');
    for (const key of ['budget.maxTokens', 'budget.maxPhases', 'budget.maxHours', 'budget.maxRuns']) {
      assert.equal(gatePin.patch[key], 'unlimited', key);
    }

    const review = steps.find((s) => s.id === 'check-plan');
    assert.equal(review.checks[0].params.equals, 'none');
    const phaseCheck = review.checks.find((c) => c.name === 'phaseCount');
    assert.equal(phaseCheck.params.exact, 2);
    const budgetCheck = review.checks.find((c) => c.name === 'budgetAtLeast');
    assert.deepEqual(budgetCheck.params, { maxPhases: 6, maxRuns: 16, maxHours: 1 });

    assert.equal(steps.some((s) => s.kind === 'ensure-dashboard' || s.kind === 'choice'), false);
    const start = steps[steps.length - 1];
    assert.equal(start.id, 'start-loop');
    assert.equal(start.kind, 'aflt');
    assert.match(start.commands[0].shell, /af\.js" loop start \.agentfleet\/loop\.json$/);
    fs.rmSync(env.HOME, { recursive: true, force: true });
  });
});
