'use strict';

// One normalizer for names derived from a project name: folder, space and loop agree.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const util = require('../lib/util');
const loop = require('../lib/loop');
const loopInit = require('../lib/loop-init');
const vars = require('../lib/interactive/wizard/vars');
const flow = require('../lib/interactive/wizard/start-flow');
const ex = require('../lib/interactive/wizard/executor');
const { listRecipes, getRecipe } = require('../lib/interactive/wizard/loader');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');
const REAL_CASE = 'retro-rpg-tui-grok-4.7';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('normalizeProjectName', () => {
  it('turns dots, spaces, underscores and uppercase into lowercase dashes', () => {
    assert.equal(util.normalizeProjectName(REAL_CASE), 'retro-rpg-tui-grok-4-7');
    assert.equal(util.normalizeProjectName('  My Cool_App v2.0! '), 'my-cool-app-v2-0');
    assert.equal(util.normalizeProjectName('--a..b--'), 'a-b');
    assert.equal(util.normalizeProjectName('!!!'), '');
    assert.equal(util.normalizeProjectName(null), '');
  });

  it('is idempotent and always a valid space name and loop name that agree with it', () => {
    const inputs = [REAL_CASE, 'My App', 'a_b.c d', 'x'.repeat(80), `${'y'.repeat(47)}.z`, 'Ünïcode name', '9lives'];
    for (const input of inputs) {
      const name = util.normalizeProjectName(input);
      assert.ok(name, input);
      assert.equal(util.normalizeProjectName(name), name, `idempotent: ${input}`);
      assert.equal(util.validateSpaceName(name), name, `space name: ${input}`);
      assert.equal(loop.safeLoopName(name), name, `loop name: ${input}`);
      assert.ok(name.length <= util.PROJECT_NAME_MAX);
      assert.equal(loopInit.slugName(input), name, `loop-init slug: ${input}`);
    }
  });

  it('the real case: folder, space and loop names come out identical', () => {
    const name = util.normalizeProjectName(REAL_CASE);
    assert.equal(util.spaceHomeDir(name, { spacesRoot: '/s' }), path.join('/s', name));
    assert.equal(loop.safeLoopName(REAL_CASE), name, 'the loop name was already this');
    assert.equal(loopInit.slugName(REAL_CASE), name, 'loop-init no longer keeps the dot');
  });

  it('existing names keep working: a space name with a dot is still valid', () => {
    assert.equal(util.validateSpaceName(REAL_CASE), REAL_CASE);
  });
});

describe('wizard project name', () => {
  it('the project setting is normalized when validated and in derived values', () => {
    const env = { HOME: tmpDir('aflt-nn-'), AGENTFLEET_TEST: '1' };
    try {
      const recipe = getRecipe('quick-example', { env }).recipe;
      const v = vars.validateAllVariables(recipe, { ...vars.defaultsFromRecipe(recipe), project: REAL_CASE, projectsDir: '/work' }, env);
      assert.equal(v.ok, true, (v.errors || []).join('; '));
      assert.equal(v.values.project, 'retro-rpg-tui-grok-4-7');
      assert.equal(v.values.projectDir, path.join('/work', 'retro-rpg-tui-grok-4-7'));
      assert.match(v.values.spaceConfig, /spaces[\\/]retro-rpg-tui-grok-4-7[\\/]config\.json$/);
      const bad = vars.validateAllVariables(recipe, { ...vars.defaultsFromRecipe(recipe), project: '!!!' }, env);
      assert.equal(bad.ok, false);
    } finally {
      fs.rmSync(env.HOME, { recursive: true, force: true });
    }
  });

  it('a typed folder is normalized: folder, space and loop use one name, and the user is told', () => {
    const home = tmpDir('aflt-nn-');
    const env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), AGENTFLEET_TEST: '1' };
    try {
      let st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: home });
      assert.equal(st.screen, 'setting');
      const q = flow.currentQuestion(st);
      assert.equal(q.validate(path.join(home, REAL_CASE)), undefined, 'a name with dots is accepted (and normalized)');
      st = flow.answer(st, path.join(home, REAL_CASE));
      assert.equal(st.answers.project, 'retro-rpg-tui-grok-4-7');
      assert.equal(st.answers.projectsDir, home);
      assert.ok(st.notes.some((n) => n.level === 'info' && /retro-rpg-tui-grok-4-7/.test(n.text)), JSON.stringify(st.notes));
      assert.equal(flow.projectDirOf(st), path.join(home, 'retro-rpg-tui-grok-4-7'));
      assert.equal(flow.projectNameOf(st), 'retro-rpg-tui-grok-4-7');
      assert.equal(st.screen, 'summary');

      // The commands that create the project and its space use that same name.
      const validated = vars.validateAllVariables(st.recipe, st.answers, env);
      assert.equal(validated.ok, true, (validated.errors || []).join('; '));
      const plan = ex.buildStepPlan(st.recipe, validated.values, { env, afJs: '/X/af.js' });
      const init = plan.find((p) => p.id === 'init-project').commands[0].display;
      assert.match(init, /^aflt init retro-rpg-tui-grok-4-7 --space retro-rpg-tui-grok-4-7 /);
      assert.equal(validated.values.projectDir, path.join(home, 'retro-rpg-tui-grok-4-7'));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('the folder question needs an existing parent folder and a usable last part', () => {
    const home = tmpDir('aflt-nn-');
    const env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), AGENTFLEET_TEST: '1' };
    try {
      const st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: home });
      const q = flow.currentQuestion(st);
      // #119: the recipe's projects folder, not the working folder; it need not exist yet.
      assert.equal(q.initialValue, path.join(home, 'aflt-projects', 'quick-cli'));
      assert.equal(fs.existsSync(path.join(home, 'aflt-projects')), false);
      assert.equal(q.validate(q.initialValue), undefined);
      assert.match(q.validate(path.join(home, 'nope', 'app')), /doesn't exist/);
      assert.match(q.validate(''), /folder path/);
      assert.match(q.validate(path.join(home, '...')), /letter or digit/);
      assert.equal(q.validate(path.join(home, 'app')), undefined);
      fs.writeFileSync(path.join(home, 'afile'), 'x');
      assert.match(q.validate(path.join(home, 'afile', 'app')), /not a folder/);
      // A relative folder is read from the working folder.
      assert.equal(q.validate('child'), undefined);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('the suggested folder moves to -2 when the name is taken', () => {
    const home = tmpDir('aflt-nn-');
    const env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.af'), AGENTFLEET_TEST: '1' };
    try {
      const projects = path.join(home, 'aflt-projects');
      fs.mkdirSync(path.join(projects, 'quick-cli'), { recursive: true });
      const st = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: home });
      assert.equal(flow.currentQuestion(st).initialValue, path.join(projects, 'quick-cli-2'));
      fs.mkdirSync(path.join(projects, 'quick-cli-2'));
      const again = flow.createStartFlow({ recipes: listRecipes({ env }), recipeId: 'quick-example', sets: { engine: 'cursor', model: 'auto' }, env, cwd: home });
      assert.equal(flow.currentQuestion(again).initialValue, path.join(projects, 'quick-cli-3'));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('aflt init and aflt loop init use the same name', () => {
  let home;
  let work;
  beforeEach(() => {
    home = tmpDir('af-nn-home-');
    work = tmpDir('af-nn-work-');
  });
  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('a name with dots gives a folder, space and recorded project that match', () => {
    const env = { ...process.env, HOME: home };
    delete env.AGENTFLEET_HOME;
    const res = spawnSync(process.execPath, [afJs, 'init', REAL_CASE, '--yes', '--json', '--engine', 'cursor'], { cwd: work, env, encoding: 'utf8', timeout: 30000 });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    const name = 'retro-rpg-tui-grok-4-7';
    assert.equal(out.project, name);
    assert.equal(path.basename(out.dir), name);
    assert.equal(out.space.name, name);
    const cfg = JSON.parse(fs.readFileSync(path.join(out.dir, '.agentfleet.json'), 'utf8'));
    assert.equal(cfg.project, name);
    assert.equal(cfg.space, name);
    assert.ok(fs.existsSync(path.join(home, '.agentfleet', 'spaces', name)));
  });

  it('loop init tells the drafter the same loop name (and the setup session shares it)', async () => {
    fs.writeFileSync(path.join(work, 'SPEC.md'), '# Spec\nA tiny CLI.\n');
    fs.writeFileSync(path.join(work, '.agentfleet.json'), JSON.stringify({ project: 'retro-rpg-tui-grok-4-7' }));
    const fresh = await loopInit.initLoop({ cwd: work, dryRun: true, noCheck: true, engine: 'cursor' });
    assert.match(fresh.prompt, /- Loop name and project: retro-rpg-tui-grok-4-7\n/);
    // A project recorded before the shared name (with dots) still works; its loop name is the normalized one.
    fs.writeFileSync(path.join(work, '.agentfleet.json'), JSON.stringify({ project: REAL_CASE }));
    const legacy = await loopInit.initLoop({ cwd: work, dryRun: true, noCheck: true, engine: 'cursor' });
    assert.match(legacy.prompt, /Loop name: retro-rpg-tui-grok-4-7 \(use exactly this/);
    assert.equal(legacy.projectName, REAL_CASE, 'the recorded project name is not rewritten');
    assert.equal(loopInit.slugName(REAL_CASE), 'retro-rpg-tui-grok-4-7');
  });
});
