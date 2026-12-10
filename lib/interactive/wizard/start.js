'use strict';

/**
 * Start flow driver: asks the pure flow's questions (start-flow.js) with
 * @clack/prompts, runs its effects (model lists, model checks, facts, the
 * headless executor) and prints progress. Every question is a visible clack
 * prompt; nothing reads keys behind the user's back.
 */

const { spawnSync } = require('child_process');
const flow = require('./start-flow');
const plain = require('./plain');
const { seedIfAbsent } = require('./edit-file');
const { loadClack, missingClackMessage } = require('../clack-load');

function toClackOptions(rows) {
  return (rows || []).map((r) => {
    const o = { value: r.value, label: r.label };
    if (r.hint) o.hint = r.hint;
    if (r.disabled) o.disabled = true;
    return o;
  });
}

async function ask(clack, q, io) {
  if (q.note) clack.note(q.note.lines.join('\n'), q.note.title, io);
  if (q.kind === 'text') {
    return clack.text({
      message: q.message,
      initialValue: q.initialValue,
      placeholder: q.placeholder,
      validate: q.validate ? (v) => q.validate(v == null ? '' : v) : undefined,
      ...io,
    });
  }
  if (q.kind === 'autocomplete') {
    return clack.autocomplete({
      message: q.message,
      options() {
        return toClackOptions(q.options(this && this.userInput ? String(this.userInput) : ''));
      },
      filter: () => true,
      initialValue: q.initialValue || undefined,
      placeholder: q.placeholder,
      maxItems: 10,
      ...io,
    });
  }
  return clack.select({
    message: q.message,
    options: toClackOptions(q.options('')),
    initialValue: q.initialValue,
    maxItems: 12,
    ...io,
  });
}

function showNotes(clack, notes, io) {
  for (const n of notes || []) {
    const fn = (clack.log && clack.log[n.level === 'warn' ? 'warn' : n.level]) || clack.log.message;
    fn(n.text, io);
  }
}

function defaultEditFile(file, env) {
  const editor = env.VISUAL || env.EDITOR || 'vi';
  spawnSync(editor, [file], { stdio: 'inherit', shell: /\s/.test(editor) });
}

/**
 * opts: recipeId, sets, cwd (default folder for the project; default the working
 * folder), env (for model lists / checks / facts), baseEnv (env
 * for child commands, before --space was applied), fromLive, input, output,
 * clack (test seam), and deps { listRecipes, listModels, checkModel,
 * gatherFacts, executeRecipe, runner, afJs, editFile, engineInstalled, probe,
 * ensureDashboard }.
 *
 * Returns { ok, cancelled?, stopped?, handoff?: { space, loop }, task?: { prompt },
 * dashboard?: { ok, url, line } } (dashboard only after a loop started).
 */
async function runStartFlow(opts = {}) {
  const clack = opts.clack || (await (opts.loadClack || loadClack)());
  if (!clack) {
    (opts.errorOutput || process.stderr).write(missingClackMessage());
    return { ok: false, missing: true };
  }
  const env = opts.env || process.env;
  const deps = opts.deps || {};
  const io = {};
  if (opts.input) io.input = opts.input;
  if (opts.output) io.output = opts.output;
  const listRecipes = deps.listRecipes || ((o) => require('./loader').listRecipes(o));
  const engineModels = require('../../engine-models');
  const listModels = deps.listModels || ((engine) => engineModels.listModels(engine, { env }));
  const checkModel = deps.checkModel || ((engine, id) => engineModels.checkModel(engine, id, { env }));
  const executor = require('./executor');
  const gatherFacts = deps.gatherFacts || ((state) => executor.gatherFacts(state, { env, engineInstalled: deps.engineInstalled, afJs: deps.afJs }));
  const executeRecipe = deps.executeRecipe || executor.executeRecipe;
  const editFile = deps.editFile || ((file) => defaultEditFile(file, env));

  const ensureDashboard = deps.ensureDashboard || ((o) => require('../../dashboard-launch').ensureDashboard(o));

  const result = { ok: true };
  let loopStarted = false;
  const modelLists = new Map();
  const modelsFor = (engine) => {
    if (!modelLists.has(engine)) {
      modelLists.set(
        engine,
        Promise.resolve()
          .then(() => listModels(engine))
          .catch((err) => ({ source: 'builtin', models: [], message: err.message }))
      );
    }
    return modelLists.get(engine);
  };

  const recipes = listRecipes({ env });
  let state = flow.createStartFlow({ recipes, recipeId: opts.recipeId, sets: opts.sets, env, fromLive: opts.fromLive, cwd: opts.cwd, probe: deps.probe });
  // Start listing models now so the model question is ready when it comes.
  for (const r of state.recipe ? [{ recipe: state.recipe }] : state.recipes) {
    const ev = ((r.recipe && r.recipe.variables) || []).find((v) => v.type === 'engine');
    void modelsFor(String((ev && ev.default) || 'cursor'));
  }

  const ui = {
    stepStart(progress) {
      const s = clack.spinner({ indicator: 'timer', ...io });
      s.start(progress.hint ? `${progress.running}  (${progress.hint})` : progress.running);
      return {
        done: (text) => s.stop(text),
        failed: (text) => s.error(text.replace(/…$/, '')),
      };
    },
    doneEarlier: (text) => clack.log.success(`${text} (done last time)`, io),
    note: (level, text) => showNotes(clack, [{ level, text }], io),
    showLog(text, file) {
      clack.log.message(text || '(no output)', io);
      clack.log.info(`Full log: ${flow.tilde(file, env)}`, io);
    },
  };

  async function decide(q) {
    if (q.title) clack.note((q.lines || []).join('\n') || ' ', q.title, io);
    const v = await ask(clack, q, io);
    return clack.isCancel(v) ? 'stop' : v;
  }

  async function runEffects() {
    for (let guard = 0; guard < 50; guard++) {
      const taken = flow.takeEffects(state);
      state = taken.state;
      if (!taken.effects.length) return;
      for (const eff of taken.effects) {
        if (eff.type === 'engines') {
          state = flow.withEngines(state, executor.engineInstalledMap(env, deps.engineInstalled));
        } else if (eff.type === 'load-models') {
          let list;
          if (modelLists.has(eff.engine)) list = await modelsFor(eff.engine);
          else {
            const s = clack.spinner({ ...io });
            s.start(`Listing ${plain.engineName(eff.engine)} models…`);
            list = await modelsFor(eff.engine);
            s.clear();
          }
          state = flow.withModels(state, eff.engine, list);
        } else if (eff.type === 'check-model') {
          const s = clack.spinner({ ...io });
          s.start(`Checking ${eff.id} with ${plain.engineName(eff.engine)}…`);
          let check;
          try {
            check = await checkModel(eff.engine, eff.id);
          } catch (err) {
            check = { ok: false, message: err.message };
          }
          s.clear();
          state = flow.withModelCheck(state, eff.id, check);
        } else if (eff.type === 'facts') {
          state = flow.withFacts(state, await gatherFacts(state));
        } else if (eff.type === 'execute') {
          let run;
          try {
            run = await executeRecipe({
              recipe: state.recipe,
              values: eff.values,
              env,
              baseEnv: opts.baseEnv || env,
              runner: deps.runner,
              afJs: deps.afJs,
              ui,
              decide,
              editFile,
            });
          } catch (err) {
            clack.log.error(`It stopped with an error: ${err.message}`, io);
            run = { ok: false };
          }
          loopStarted = Boolean(run && run.ok);
          state = flow.withRunResult(state, run);
        } else if (eff.type === 'edit-brief') {
          try {
            const step = eff.step;
            const seedFrom = step && step.seedFrom ? require('path').join(state.recipe._meta.dir, step.seedFrom) : null;
            seedIfAbsent(eff.path, seedFrom);
            await editFile(eff.path);
          } catch (err) {
            clack.log.error(`Could not open the brief: ${err.message}`, io);
          }
        } else if (eff.type === 'handoff') {
          result.handoff = { space: eff.space, loop: eff.loop };
        } else if (eff.type === 'task') {
          result.task = { prompt: eff.prompt };
        }
      }
    }
  }

  clack.intro(opts.fromLive ? 'Start something new' : 'Start a loop', io);
  for (;;) {
    await runEffects();
    const taken = flow.takeNotes(state);
    state = taken.state;
    showNotes(clack, taken.notes, io);
    const q = flow.currentQuestion(state);
    if (!q) break;
    const value = await ask(clack, q, io);
    state = clack.isCancel(value) ? flow.back(state) : flow.answer(state, value);
  }

  if (state.screen === 'cancelled') {
    clack.cancel('Nothing was started.', io);
    return { ok: true, cancelled: true };
  }
  if (state.screen === 'stopped') {
    clack.outro('Stopped. Run aflt wizard again to pick up from this step.', io);
    return { ok: false, stopped: true };
  }
  if (result.task) clack.outro('Starting the task…', io);
  else if (result.handoff && result.handoff.loop) {
    if (loopStarted) result.dashboard = await dashboardAfterStart(clack, ensureDashboard, result.handoff.space, opts.baseEnv || env, io);
    const opening = `Opening "${result.handoff.loop}" in the live view…`;
    clack.outro(result.dashboard ? `${result.dashboard.line}\n${opening}` : opening, io);
  } else clack.outro('Done.', io);
  return result;
}

/** Start the common dashboard when none is serving; never fails the flow. */
async function dashboardAfterStart(clack, ensureDashboard, space, env, io) {
  let s = null;
  let r;
  try {
    r = await ensureDashboard({
      space: space || null,
      env,
      onStarting() {
        s = clack.spinner({ ...io });
        s.start('Starting the dashboard…');
      },
    });
  } catch (err) {
    r = { ok: false, error: err.message };
  }
  if (s) s.clear();
  const { dashboardLine } = require('../../dashboard-launch');
  return { ok: Boolean(r && r.ok), url: (r && r.ok && r.url) || null, line: (r && r.line) || dashboardLine(r) };
}

/** `aflt --interactive --view loops --select <space>/<loop>` in this terminal. */
function handoffArgv(handoff, afJs) {
  const argv = [afJs, '--interactive', '--view', 'loops'];
  const select = selectFor(handoff);
  if (select) argv.push('--select', select);
  return argv;
}

/** The live view's --select value for a handoff: `space/loop`, or `loop` without a space. */
function selectFor(handoff) {
  if (!handoff || !handoff.loop) return null;
  return handoff.space ? `${handoff.space}/${handoff.loop}` : String(handoff.loop);
}

/** opts.flash: a line the live view shows on its first frame (AFLT_LIVE_FLASH). */
function openLiveView(handoff, opts = {}) {
  const afJs = opts.afJs || require('./runner').defaultAfJs();
  const run = opts.spawnSync || spawnSync;
  const env = { ...(opts.env || process.env) };
  if (opts.flash) env.AFLT_LIVE_FLASH = String(opts.flash);
  else delete env.AFLT_LIVE_FLASH;
  const res = run(process.execPath, handoffArgv(handoff, afJs), { stdio: 'inherit', env });
  return res && typeof res.status === 'number' ? res.status : 0;
}

module.exports = {
  runStartFlow,
  handoffArgv,
  selectFor,
  openLiveView,
  toClackOptions,
};
