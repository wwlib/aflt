'use strict';

/**
 * Headless recipe executor for the start flow (spec 9, PR 5). Runs a recipe's
 * steps with no per-step keys:
 *   edit-file        seeds the file only (editing is a summary option)
 *   command / aflt   runs its commands; `--dry-run` previews are left out
 *   config-edit      applies the patch with the current answers
 *   review-gate      runs its checks; failures go to the failure prompt
 * Older recipes still run: their kinds are mapped as
 *   ensure-dashboard skipped (aflt starts its own loop runner)
 *   choice           the run choice becomes `aflt loop start` (idempotent; a
 *                    foreground `aflt loop run` option is started the same
 *                    way); other choices are a visible question
 * Rerunning continues from the failed step and never repeats a step whose
 * result exists. Saved progress keeps step results only; answers always come
 * from the current summary.
 */

const fs = require('fs');
const path = require('path');
const { resolveAllSteps } = require('./resolve');
const { createRunner, defaultAfJs } = require('./runner');
const { seedIfAbsent } = require('./edit-file');
const { applyConfigPatch, writeConfigAtomic } = require('./config-edit');
const { runReviewChecks } = require('./checks');
const { normalizePhaseGatesForPlannedPhaseGate } = require('./loop-policy-pin');
const {
  initialMachine,
  loadMachineFromState,
  actionRun,
  actionComplete,
  actionSkip,
  actionAbort,
  actionFinish,
  refusesGitPush,
} = require('./machine');
const { progressFilePath, shortHash } = require('./state');
const vars = require('./vars');
const plain = require('./plain');
const flow = require('./start-flow');
const prechecks = require('../../prechecks');

const LOOP_START_RE = /\baflt\s+loop\s+start\b/;
const LOOP_INIT_RE = /\baflt\s+loop\s+init\b/;
const AFLT_INIT_RE = /\baflt\s+init\s+(\S+)/;
const GIT_COMMIT_RE = /\bgit\s+commit\b/;
const LOG_TAIL_LINES = 80;

function recipeKey(recipe) {
  return recipe.name || (recipe._meta && recipe._meta.id);
}

function isLoopDefinitionPath(p) {
  return /(^|[\\/])\.agentfleet[\\/]loop\.json$/.test(String(p || ''));
}

function modelVarName(recipe) {
  const v = ((recipe && recipe.variables) || []).find((x) => x && x.type === 'model');
  return v ? v.name : null;
}

function inputsOf(step) {
  return shortHash(
    JSON.stringify({
      kind: step.kind,
      cwd: step.cwd || null,
      commands: (step.commands || []).map((c) => c.display || c.shell),
      path: step.path || null,
      patch: step.patch || null,
      checks: step.checks || null,
      options: (step.options || []).map((o) => o.display || o.command),
      seedFrom: step.seedFrom || null,
    })
  );
}

/**
 * Resolved step plan for the current answers: [{ id, kind, step, progress,
 * action, commands, inputs }]. `action` is seed | commands | config | checks |
 * skip | start | choose.
 */
function buildStepPlan(recipe, values, opts = {}) {
  const env = opts.env || process.env;
  const resolved = resolveAllSteps(recipe, values, { env, afJs: opts.afJs || defaultAfJs() });
  const modelName = modelVarName(recipe);
  return resolved.map((step, i) => {
    const raw = recipe.steps[i];
    const entry = { id: step.id, kind: step.kind, raw, step, progress: plain.stepProgress({ ...step, progress: raw.progress, commands: step.commands }) };
    if (step.kind === 'edit-file') entry.action = 'seed';
    else if (step.kind === 'config-edit') {
      entry.action = 'config';
      // One model value: the loop definition always gets the summary's model.
      if (modelName && isLoopDefinitionPath(step.path) && !Object.prototype.hasOwnProperty.call(step.patch || {}, 'model')) {
        step.patch = { ...(step.patch || {}), model: values[modelName] };
      }
    } else if (step.kind === 'review-gate') entry.action = 'checks';
    else if (step.kind === 'ensure-dashboard') entry.action = 'skip';
    else if (step.kind === 'choice') {
      const start = flow.loopStartOption(step);
      if (start) {
        entry.action = 'start';
        entry.commands = [{ shell: start.command, display: start.display || start.command }];
      } else entry.action = 'choose';
    } else {
      entry.commands = (step.commands || []).filter((c) => !/\s--dry-run(\s|$)/.test(c.display || c.shell));
      entry.action = entry.commands.length ? 'commands' : 'skip';
    }
    if (entry.action === 'start' || entry.action === 'commands') {
      const display = entry.commands.map((c) => c.display || '').join('\n');
      entry.progress = plain.stepProgress({ ...step, progress: raw.progress, commands: entry.commands });
      entry.isAiStep = LOOP_INIT_RE.test(display);
      entry.startsLoop = LOOP_START_RE.test(display);
    }
    entry.inputs = inputsOf(step);
    return entry;
  });
}

// ---------------------------------------------------------------------------
// Facts for the summary

function defaultEngineInstalled(engine, env) {
  const { which } = require('../../util');
  try {
    if (engine === 'cursor') return Boolean(require('../../cursor').describeCursorBin(env).bin);
    if (engine === 'copilot') return Boolean(env.AGENTFLEET_COPILOT_BIN || which('copilot', env));
    if (engine === 'opencode') return Boolean(env.AGENTFLEET_OPENCODE_BIN || which('opencode', env));
  } catch (_) {
    return true;
  }
  return true;
}

const names = require('./names');
const spacesRootFor = names.spacesRootFor;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/** Loop defined in a project folder plus its plain status, or null. */
function existingLoopInfo(projectDir, project, env) {
  const def = readJson(path.join(projectDir, '.agentfleet', 'loop.json'));
  if (!def || !def.name) return null;
  let statusText = 'set up, not started';
  try {
    const { spaceHomeDir } = require('../../util');
    const home = spaceHomeDir(project, { spacesRoot: spacesRootFor(env) });
    const loop = require('../../loop');
    const report = loop.statusReportForHome(home, def.name, { space: project, env });
    if (report && report.ok !== false && report.status) {
      statusText = require('../../loop-diagnose').plainStatus(report, { home, space: project }).text;
    }
  } catch (_) {
    /* status unknown */
  }
  return { name: def.name, statusText };
}

/** First free name after `name` (quick-cli -> quick-cli-2; quick-cli-2 -> quick-cli-3). */
function nextFreeName(projectDir, env) {
  const parent = path.dirname(projectDir);
  const name = path.basename(projectDir);
  const m = /^(.*\D)-(\d+)$/.exec(name);
  if (m) return names.firstFreeName(m[1], parent, env, { skipBase: true, startAt: Number(m[2]) + 1 });
  return names.firstFreeName(name, parent, env, { skipBase: true });
}

/** { engine: installed } for every engine the flow can offer. */
function engineInstalledMap(env, engineInstalled) {
  const check = engineInstalled || ((e) => defaultEngineInstalled(e, env));
  const out = {};
  for (const e of require('./models').listEngines()) out[e] = check(e);
  return out;
}

function filesDiffer(a, b) {
  try {
    return !fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch (_) {
    return false;
  }
}

/** Facts the summary needs (see start-flow withFacts). */
function gatherFacts(state, opts = {}) {
  const env = opts.env || state.env || process.env;
  const engineInstalled = opts.engineInstalled || ((e) => defaultEngineInstalled(e, env));
  const facts = { engineInstalled: engineInstalledMap(env, engineInstalled) };
  const recipe = state.recipe;
  const dir = flow.projectDirOf(state);
  // The recipe's first commit needs a git identity; say so now, not when the commit fails.
  if (recipe && flow.recipeCommits(recipe)) {
    facts.gitIdentity = (opts.gitIdentity || prechecks.gitIdentityStatus)({ cwd: dir || process.cwd(), env });
  }
  if (!recipe || !dir) return facts;
  facts.projectDirExists = fs.existsSync(dir);
  const brief = flow.briefPath(state);
  const seedStep = flow.editFileStep(state);
  if (brief && fs.existsSync(brief)) {
    const seed = seedStep && seedStep.seedFrom ? path.join(recipe._meta.dir, seedStep.seedFrom) : null;
    facts.briefIsYours = !seed || filesDiffer(brief, seed);
  }
  if (facts.projectDirExists) {
    const machine = loadMachineFromState(progressFilePath(recipeKey(recipe), dir, env), recipe);
    const started = machine && Object.values(machine.steps).some((s) => s && s.status !== 'pending');
    if (machine && started && !machine.finished) {
      facts.progress = { unfinished: true, resumeLabel: null, changed: [] };
      const validated = vars.validateAllVariables(recipe, state.answers, env);
      if (validated.ok) {
        const plan = buildStepPlan(recipe, validated.values, { env, afJs: opts.afJs });
        for (const p of plan) {
          const saved = machine.steps[p.id] || {};
          const finished = saved.status === 'done' || saved.status === 'skipped';
          if (finished && saved.inputs && saved.inputs !== p.inputs && p.action !== 'skip') facts.progress.changed.push(p.progress.done);
          if (!facts.progress.resumeLabel && (!finished || (saved.inputs && saved.inputs !== p.inputs)) && p.action !== 'skip') {
            facts.progress.resumeLabel = p.progress.running.replace(/…$/, '');
          }
        }
      }
    } else {
      facts.existingLoop = existingLoopInfo(dir, flow.projectNameOf(state), env);
      facts.nextFreeName = nextFreeName(dir, env);
    }
  } else {
    // No folder yet, but the name may belong to a named space or a loop already.
    const reason = names.takenReason(path.basename(dir), path.dirname(dir), env);
    if (reason) {
      facts.nameTaken = reason;
      facts.nextFreeName = nextFreeName(dir, env);
    }
  }
  return facts;
}

// ---------------------------------------------------------------------------
// Execution

function lastErrorLine(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^WARNING\b/i.test(l));
  const line = lines.length ? lines[lines.length - 1] : '';
  return line.length > 240 ? `${line.slice(0, 237)}…` : line;
}

function planSummary(loopJsonPath) {
  const def = readJson(loopJsonPath);
  if (!def || !Array.isArray(def.phases)) return null;
  const build = def.phases.filter((p) => p && p.type !== 'plan-next' && p.type !== 'script' && /^m\d+(?:-|$)/i.test(String(p.id || '')));
  const hasTests = def.phases.some((p) => p && /eval/.test(String(p.id || '')));
  const hasPlan = def.phases.some((p) => p && (p.type === 'plan-next' || p.id === 'plan-next'));
  const parts = [`${build.length} build step${build.length === 1 ? '' : 's'}`];
  if (hasTests) parts.push('tests');
  if (hasPlan) parts.push('planning step');
  return parts.join(', ');
}

/** `aflt init <name> [--dir PATH]` already made its project (the folder has .agentfleet.json). */
function initResultExists(display, cwd) {
  const m = AFLT_INIT_RE.exec(display);
  if (!m) return false;
  const dirFlag = /\s--dir(?:=|\s+)(\S+)/.exec(display);
  const slug = require('../../loop-init').slugName(m[1]);
  const target = dirFlag ? path.resolve(cwd || '.', dirFlag[1]) : path.join(cwd || '.', slug);
  return fs.existsSync(path.join(target, '.agentfleet.json'));
}

/**
 * Bind an aflt child command (`node "<af.js>" …`) to the project's space with
 * `--space`, unless it names a space itself. Other commands are unchanged.
 */
function bindSpace(shell, space) {
  if (!space) return shell;
  const m = /^node\s+"(?:[^"\\]|\\.)*"\s+/.exec(String(shell));
  if (!m || /\s--space(=|\s)/.test(shell)) return shell;
  return `${m[0]}--space ${vars.shellQuote(space)} ${shell.slice(m[0].length)}`;
}

function loopNameFromStart(display, cwd) {
  const m = /\baflt\s+loop\s+start\s+(\S+)/.exec(display);
  if (!m) return null;
  const def = readJson(path.resolve(cwd || '.', m[1].replace(/^['"]|['"]$/g, '')));
  return def && def.name ? def.name : null;
}

/**
 * opts: recipe, values (validated), env, baseEnv (env for child commands,
 * before any --space was applied), runner, afJs, ui, decide, editFile.
 *
 * ui: { stepStart(progress) -> { done(text), failed(text) }, doneEarlier(text),
 *       note(level, text), showLog(text, file) }
 * decide(question) -> value from failureQuestion / a choice question.
 * editFile(path) -> Promise (opens $EDITOR).
 *
 * Returns { ok, stopped?, loopName, space, projectDir }.
 */
async function executeRecipe(opts) {
  const { recipe, values } = opts;
  const env = opts.env || process.env;
  const runner = opts.runner || createRunner();
  const ui = opts.ui || {};
  const decide = opts.decide || (async () => 'stop');
  const editFile = opts.editFile || (async () => {});
  const plan = buildStepPlan(recipe, values, { env, afJs: opts.afJs });
  const projectDir = values.projectDir || null;
  const space = values.project ? String(values.project) : null;
  const childEnv = { ...(opts.baseEnv || env) };
  const afJs = opts.afJs || defaultAfJs();
  childEnv.AFLT_PACKAGE_ROOT = path.resolve(path.dirname(afJs), '..');
  // The projects folder (~/aflt-projects by default) may not exist yet on a new machine (#119).
  if (projectDir) {
    try {
      fs.mkdirSync(path.dirname(path.resolve(projectDir)), { recursive: true });
    } catch (_) {
      /* the first step that needs it says what is wrong */
    }
  }

  const progressPath = progressFilePath(recipeKey(recipe), projectDir, env);
  let machine = projectDir && fs.existsSync(projectDir) ? loadMachineFromState(progressPath, recipe) : null;
  if (!machine) machine = initialMachine(recipe, values, env);
  if (space && !machine.space) machine.space = space;
  machine.aborted = false;
  machine.finished = false;

  const logFile = progressPath.replace(/\.json$/, '.log');
  const shownNotes = new Map();
  const note = (level, text) => {
    const n = (shownNotes.get(text) || 0) + 1;
    shownNotes.set(text, n);
    if (n === 1 && ui.note) ui.note(level, text);
  };
  const appendLog = (text) => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, text);
    } catch (_) {
      /* the log is a convenience */
    }
  };

  let loopName = null;
  const forced = new Set();
  const loopInitIndex = plan.findIndex((p) => p.isAiStep);

  async function runCommandList(entry, force, out) {
    for (const c of entry.commands) {
      let shell = bindSpace(c.shell, space);
      let display = c.display || c.shell;
      const refuse = refusesGitPush(display, entry.step);
      if (refuse) return { ok: false, messages: ['This step tries to push to a remote, and the recipe does not allow pushing.'] };
      if (initResultExists(display, entry.step.cwd)) {
        out.push(`[skip] ${display}  (the project already exists)\n`);
        continue;
      }
      if (GIT_COMMIT_RE.test(display)) {
        const st = await runner.runCommand('git status --porcelain', { cwd: entry.step.cwd, env: childEnv, envExact: true });
        if (st.exitCode === 0 && !String(st.stdout || '').trim()) {
          out.push(`[skip] ${display}  (nothing new to commit)\n`);
          continue;
        }
      }
      if (LOOP_INIT_RE.test(display) && force && !/\s--force\b/.test(display)) {
        shell = `${shell} --force`;
        display = `${display} --force`;
      }
      out.push(`$ ${display}\n`);
      const res = await runner.runCommand(shell, {
        cwd: entry.step.cwd,
        env: childEnv,
        envExact: true,
        onStdout: (t) => out.push(t),
        onStderr: (t) => out.push(t),
      });
      if (res.exitCode !== 0) {
        const why = lastErrorLine(`${res.stderr || ''}\n${res.error || ''}`) || lastErrorLine(res.stdout);
        return { ok: false, messages: [why ? `It stopped with an error: ${why}` : `It stopped with an error (exit ${res.exitCode}).`] };
      }
      if (LOOP_START_RE.test(display)) loopName = loopNameFromStart(display, entry.step.cwd) || loopName;
    }
    return { ok: true };
  }

  async function runEntry(entry, force) {
    const out = [];
    const finish = (r) => {
      const text = out.join('');
      appendLog(`\n== ${entry.progress.running} (${new Date().toISOString()})\n${text}`);
      return { ...r, log: text };
    };
    try {
      switch (entry.action) {
        case 'skip':
          return finish({ ok: true, silent: true });
        case 'seed': {
          const seed = seedIfAbsent(entry.step.path, entry.step.seedFrom);
          out.push(`${seed.action}: ${seed.path}\n`);
          return finish({ ok: true });
        }
        case 'config': {
          const s = entry.step;
          const { after, data } = applyConfigPatch(s.path, s.patch, { createIfMissing: s.createIfMissing });
          let finalAfter = after;
          if (s.normalizePhaseGates != null && data && typeof data === 'object') {
            const norm = normalizePhaseGatesForPlannedPhaseGate(data, s.normalizePhaseGates);
            if (norm.changed) finalAfter = JSON.stringify(data, null, 2) + '\n';
          }
          writeConfigAtomic(s.path, finalAfter);
          out.push(`wrote ${s.path}\n`);
          return finish({ ok: true });
        }
        case 'checks': {
          const s = entry.step;
          const results = runReviewChecks(s, { loopJsonPath: s.files && s.files[0], specPath: s.files && s.files[1] }) || [];
          const names = (s.checks || []).map((c) => c.name || c.check);
          const fails = [];
          let safety = false;
          results.forEach((r, i) => {
            out.push(`[${r.level}] ${names[i] || '?'}: ${r.message}\n`);
            const text = plain.plainCheckMessage(names[i], r);
            if (r.level === 'fail') {
              fails.push(text);
              if (plain.SAFETY_CHECKS.has(names[i])) safety = true;
            } else if (r.level === 'warn') note('warn', text);
          });
          if (fails.length) return finish({ ok: false, messages: fails, safety, files: s.files || [] });
          const summary = s.files && s.files[0] ? planSummary(s.files[0]) : null;
          return finish({ ok: true, doneText: summary ? `${entry.progress.done}: ${summary}` : null });
        }
        case 'choose': {
          const options = (entry.step.options || []).map((o, i) => ({ value: String(i), label: o.label }));
          const pick = await decide({
            id: 'choice',
            kind: 'select',
            message: entry.progress.running,
            options: () => options,
            initialValue: '0',
          });
          const opt = entry.step.options[Number(pick)];
          if (!opt) return finish({ ok: false, messages: ['Nothing was chosen.'], stopped: true });
          return finish(await runCommandList({ ...entry, commands: [{ shell: opt.command, display: opt.display || opt.command }] }, force, out));
        }
        default:
          return finish(await runCommandList(entry, force, out));
      }
    } catch (err) {
      out.push(`${err.stack || err.message}\n`);
      return finish({ ok: false, messages: [`It stopped with an error: ${err.message}`] });
    }
  }

  for (let i = 0; i < plan.length; i++) {
    const entry = plan[i];
    const saved = machine.steps[entry.id] || {};
    const finished = saved.status === 'done' || saved.status === 'skipped';
    const changed = finished && saved.inputs && saved.inputs !== entry.inputs;
    if (finished && !changed && !forced.has(entry.id)) {
      if (entry.action !== 'skip' && ui.doneEarlier) ui.doneEarlier(entry.progress.done);
      continue;
    }
    let force = Boolean(changed) || forced.has(entry.id);
    forced.delete(entry.id);
    let jumpTo = null;
    for (;;) {
      actionRun(machine, entry.id, recipe);
      const handle = entry.action === 'skip' ? null : ui.stepStart ? ui.stepStart(entry.progress) : null;
      const r = await runEntry(entry, force);
      if (r.ok) {
        actionComplete(machine, entry.id, recipe, { exitCode: 0, inputs: entry.inputs });
        if (handle) handle.done(r.doneText || entry.progress.done);
        break;
      }
      actionComplete(machine, entry.id, recipe, { exitCode: 1, error: (r.messages || []).join(' '), inputs: entry.inputs });
      if (handle) handle.failed(entry.progress.running);
      const q = flow.failureQuestion({
        progress: entry.progress,
        kind: entry.kind,
        messages: r.messages || [],
        safety: Boolean(r.safety),
        files: r.files || [],
        isAiStep: Boolean(entry.isAiStep),
        canRedoPlan: entry.kind === 'review-gate' && loopInitIndex >= 0 && loopInitIndex < i,
      });
      let choice;
      for (;;) {
        choice = await decide(q);
        if (choice !== 'log') break;
        if (ui.showLog) ui.showLog(r.log.split('\n').slice(-LOG_TAIL_LINES).join('\n'), logFile);
      }
      if (choice === 'retry') {
        force = true;
        continue;
      }
      if (choice === 'skip') {
        actionSkip(machine, entry.id, recipe, { inputs: entry.inputs });
        break;
      }
      if (choice === 'edit') {
        if (r.files && r.files[0]) await editFile(r.files[0]);
        continue;
      }
      if (choice === 'redo-plan') {
        for (let k = loopInitIndex; k <= i; k++) forced.add(plan[k].id);
        jumpTo = loopInitIndex;
        break;
      }
      actionAbort(machine);
      return { ok: false, stopped: true, stepId: entry.id, space, projectDir, loopName, logFile };
    }
    if (jumpTo != null) i = jumpTo - 1;
  }

  if (!loopName && projectDir) {
    const def = readJson(path.join(projectDir, '.agentfleet', 'loop.json'));
    if (def && def.name) loopName = def.name;
  }
  actionFinish(machine);
  return { ok: true, loopName, space, projectDir, logFile };
}

module.exports = {
  buildStepPlan,
  gatherFacts,
  executeRecipe,
  existingLoopInfo,
  nextFreeName,
  engineInstalledMap,
  initResultExists,
  bindSpace,
  planSummary,
  isLoopDefinitionPath,
};
