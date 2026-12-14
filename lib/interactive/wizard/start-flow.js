'use strict';

/**
 * Start flow as a pure state machine (spec 3a, 4.1-4.4).
 *
 * The flow is a series of questions. `currentQuestion(state)` describes the
 * question on screen (select, autocomplete or text, with options), and
 * `answer(state, value)` returns the next state plus effects the driver runs
 * (load a model list, check a model, gather folder facts, execute the recipe,
 * open the brief, hand off to the live view). Nothing here touches the
 * terminal or a process, and the file system only through the injected
 * `probe` (names.js: free names, parent folders): the clack driver (start.js)
 * and the keypress simulator below both drive the same functions.
 *
 * Questions, in order: recipe (unless given), engine, model, project folder,
 * then the one summary screen. Esc goes back one question.
 */

const path = require('path');
const engineModels = require('../../engine-models');
const { validateModelId } = require('./models');
const names = require('./names');
const { normalizeProjectName } = require('../../util');
const vars = require('./vars');
const plain = require('./plain');
const prechecks = require('../../prechecks');

const V = Object.freeze({
  ALL: '__all__',
  TYPED: '__typed__:',
  MODEL: 'model:',
  BACK: '__back__',
  START: 'start',
  CHANGE: 'change',
  CANCEL: 'cancel',
});

const SHORT_SUGGESTIONS = 3;
// Engines the start flow offers for a loop (plain words in plain.engineName).
const START_ENGINES = Object.freeze(['cursor', 'copilot']);
const LIMIT_TYPES = new Set(['tokenBudget', 'budgetLimit']);
const MAIN_ROW_VARS = new Set(['projectsDir', 'project', 'brief', 'plannedPhaseGate', 'allowAll']);

// ---------------------------------------------------------------------------
// Recipe helpers

function engineVarOf(recipe) {
  return ((recipe && recipe.variables) || []).find((v) => v && v.type === 'engine') || null;
}

function modelVarOf(recipe) {
  return ((recipe && recipe.variables) || []).find((v) => v && v.type === 'model') || null;
}

function varByName(recipe, name) {
  return ((recipe && recipe.variables) || []).find((v) => v && v.name === name) || null;
}

function limitVars(recipe) {
  return ((recipe && recipe.variables) || []).filter((v) => v && LIMIT_TYPES.has(v.type));
}

/**
 * Variables asked before the summary: `"ask": true`, else only the model.
 * Everything else is a filled-in default on the summary.
 */
function askedVariables(recipe) {
  const all = (recipe && recipe.variables) || [];
  const marked = all.filter((v) => v && v.ask === true);
  if (marked.length) return marked;
  const model = modelVarOf(recipe);
  return model && model.ask !== false ? [model] : [];
}

function stepCommands(step) {
  if (!step) return [];
  const list = step.commands || (step.command ? [step.command] : []);
  const out = list.map((c) => (typeof c === 'string' ? c : c.display || c.shell || ''));
  for (const o of step.options || []) out.push(String(o.command || o.display || ''));
  return out;
}

const LOOP_START_RE = /\baflt\s+loop\s+start\b/;
const LOOP_RUN_RE = /\baflt\s+loop\s+run\b/;

/**
 * The option of an older recipe's run choice that starts the loop in the
 * background: the `aflt loop start` option, else a foreground `aflt loop run`
 * option turned into `aflt loop start`. Null when the choice is about
 * something else. Works on raw and resolved options.
 */
function loopStartOption(step) {
  const options = (step && step.options) || [];
  const text = (o) => String((o && (o.display || o.command)) || '');
  const start = options.find((o) => LOOP_START_RE.test(text(o)));
  if (start) return start;
  const run = options.find((o) => LOOP_RUN_RE.test(text(o)) && !/\s--dry-run(\s|$)/.test(text(o)));
  if (!run) return null;
  const toStart = (s) => (s == null ? s : String(s).replace(/\bloop\s+run\b/, 'loop start'));
  return { ...run, command: toStart(run.command), display: toStart(run.display) };
}

function hasLoopStart(recipe) {
  return ((recipe && recipe.steps) || []).some(
    (s) => stepCommands(s).some((c) => LOOP_START_RE.test(c)) || (s.kind === 'choice' && loopStartOption(s))
  );
}

function recipeLabel(entry) {
  const title = String((entry.recipe && entry.recipe.title) || entry.id);
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(title);
  const hint = (entry.recipe && entry.recipe.hint) || (m ? m[2] : '');
  return { label: m ? m[1] : title, hint: hint || '' };
}

function coerceSets(sets) {
  const out = {};
  for (const [k, v] of Object.entries(sets || {})) {
    if (v === 'true') out[k] = true;
    else if (v === 'false') out[k] = false;
    else out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// State

function cloneState(state) {
  return {
    ...state,
    answers: { ...state.answers },
    verified: [...state.verified],
    uncheckedOk: [...(state.uncheckedOk || [])],
    sequence: [...state.sequence],
    notes: [...state.notes],
    effects: [...(state.effects || [])],
  };
}

/**
 * opts: recipes (loader entries), recipeId, sets (`--set` answers), env,
 * fromLive (the live view's `n`: ask "loop or one-off task" first).
 */
function createStartFlow(opts = {}) {
  let state = {
    screen: 'recipe',
    recipes: (opts.recipes || []).filter((r) => r && r.valid),
    userRecipeCount: (opts.recipes || []).filter((r) => r && r.valid && r.recipe._meta && r.recipe._meta.source === 'user').length,
    recipe: null,
    recipeId: null,
    recipeAsked: true,
    answers: {},
    sets: coerceSets(opts.sets),
    env: opts.env || process.env,
    models: {},
    modelExpanded: false,
    modelSuggestion: null,
    pendingModel: null,
    verified: ['auto'],
    uncheckedOk: [],
    sequence: [],
    seqPos: -1,
    cwd: path.resolve(opts.cwd || process.cwd()),
    probe: opts.probe || names.createProbe(opts.env || process.env),
    fromLive: Boolean(opts.fromLive),
    engineInstalled: null,
    returnTo: null,
    editing: null,
    facts: {},
    notes: [],
    effects: [],
    result: null,
  };
  if (opts.fromLive) state.screen = 'kind';
  if (opts.recipeId) {
    const entry = state.recipes.find((r) => r.id === opts.recipeId);
    if (entry) {
      state = selectRecipe(state, entry.id);
      state.recipeAsked = false;
    } else {
      state.notes.push({ level: 'error', text: `There is no recipe called "${opts.recipeId}". Pick one below.` });
      state.screen = 'recipe';
    }
  }
  return state;
}

function engineOf(state) {
  const ev = engineVarOf(state.recipe);
  const val = ev ? state.answers[ev.name] : state.answers.engine;
  return String(val || (ev && ev.default) || 'cursor');
}

function modelOf(state) {
  const mv = modelVarOf(state.recipe);
  return mv ? String(state.answers[mv.name] || '') : '';
}

function setModel(state, id) {
  const mv = modelVarOf(state.recipe);
  if (mv) state.answers[mv.name] = id;
}

function setEngine(state, engine) {
  const ev = engineVarOf(state.recipe);
  const prev = engineOf(state);
  state.answers[ev ? ev.name : 'engine'] = engine;
  if (engine !== prev) {
    // A model id from one engine never carries over to another.
    setModel(state, 'auto');
    state.modelExpanded = false;
    state.modelSuggestion = null;
  }
}

function hasFolderVars(recipe) {
  return Boolean(varByName(recipe, 'projectsDir') && varByName(recipe, 'project'));
}

/**
 * The recipe's own projects folder (its `projectsDir` default, e.g.
 * `~/aflt-projects`), absolute; null when the recipe gives none.
 */
function defaultProjectsDir(state) {
  const v = varByName(state.recipe, 'projectsDir');
  const d = v && v.default != null ? String(v.default).trim() : '';
  return d ? path.resolve(state.cwd, vars.expandTilde(d, state.env)) : null;
}

/**
 * The folder of a recipe default: parent = the recipe's projects folder
 * (`~/aflt-projects`; a `--set projectsDir` wins; the working folder only when
 * the recipe names none), name = first free one. Where aflt was started does
 * not change it (#119).
 */
function applyFolderDefaults(state) {
  const recipe = state.recipe;
  if (!hasFolderVars(recipe)) return;
  const has = (n) => Object.prototype.hasOwnProperty.call(state.sets, n);
  if (!has('projectsDir') && !defaultProjectsDir(state)) state.answers.projectsDir = state.cwd;
  if (has('project')) {
    state.answers.project = normalizeProjectName(state.answers.project) || state.answers.project;
    return;
  }
  const base = normalizeProjectName(state.answers.project || state.recipeId) || 'project';
  const parent = path.resolve(state.cwd, vars.expandTilde(String(state.answers.projectsDir), state.env));
  // A setup of this recipe that stopped part way is picked up, not skipped.
  if (state.probe.resumable && state.probe.resumable(base, parent, recipe)) {
    state.answers.project = base;
    return;
  }
  state.answers.project = state.probe.firstFreeName(base, parent) || base;
}

/**
 * Questions asked before the summary, in order: engine, model, any other
 * `"ask": true` setting, then the project folder. A value given with `--set`
 * is never asked.
 */
function startSequence(recipe, sets) {
  const has = (n) => Object.prototype.hasOwnProperty.call(sets || {}, n);
  const ev = engineVarOf(recipe);
  const mv = modelVarOf(recipe);
  const seq = [];
  if (ev && !has(ev.name)) seq.push('engine');
  if (mv && mv.ask !== false && !has(mv.name)) seq.push('model');
  for (const v of (recipe && recipe.variables) || []) {
    if (!v || v.ask !== true || v === ev || v === mv || v.name === 'project' || v.name === 'projectsDir' || has(v.name)) continue;
    seq.push(`var:${v.name}`);
  }
  if (hasFolderVars(recipe) && !has('project') && !has('projectsDir')) seq.push('folder');
  return seq;
}

function selectRecipe(state0, id) {
  const state = cloneState(state0);
  const entry = state.recipes.find((r) => r.id === id);
  state.recipe = entry.recipe;
  state.recipeId = entry.id;
  state.answers = { ...vars.defaultsFromRecipe(entry.recipe), ...state.sets };
  applyFolderDefaults(state);
  state.sequence = startSequence(entry.recipe, state.sets);
  state.seqPos = -1;
  state.modelExpanded = false;
  state.modelSuggestion = null;
  state.returnTo = null;
  return advanceQueue(state);
}

/** Show question `i` of the start sequence. */
function showStep(state, i) {
  state.seqPos = i;
  state.returnTo = 'queue';
  const step = state.sequence[i];
  if (step === 'engine') return toEngine(state, 'queue');
  if (step === 'model') return toModel(state, 'queue');
  state.screen = 'setting';
  state.editing = step;
  return state;
}

/** Next question of the start sequence, or the summary. Mutates and returns `state`. */
function advanceQueue(state) {
  if (state.seqPos + 1 >= state.sequence.length) return toSummary(state);
  return showStep(state, state.seqPos + 1);
}

function toEngine(state, returnTo) {
  state.screen = 'engine';
  state.returnTo = returnTo || state.returnTo;
  if (!state.engineInstalled) state.effects.push({ type: 'engines' });
  return state;
}

function toModel(state, returnTo) {
  state.screen = 'model';
  state.returnTo = returnTo || state.returnTo;
  const engine = engineOf(state);
  if (!state.models[engine]) state.effects.push({ type: 'load-models', engine });
  return state;
}

function toSummary(state) {
  state.screen = 'summary';
  state.editing = null;
  state.returnTo = null;
  state.effects.push({ type: 'facts' });
  return state;
}

function afterEdit(state) {
  if (state.returnTo === 'queue') return advanceQueue(state);
  return toSummary(state);
}

// ---------------------------------------------------------------------------
// Results from the driver

function withModels(state0, engine, listResult) {
  const state = cloneState(state0);
  state.models = { ...state.models, [engine]: normalizeList(engine, listResult) };
  return state;
}

function normalizeList(engine, listResult) {
  const r = listResult || {};
  let models = Array.isArray(r.models) ? r.models.filter((m) => m && m.id) : [];
  if (!models.some((m) => m.id === 'auto')) models = [{ id: 'auto', name: 'Auto' }, ...models];
  else models = [models.find((m) => m.id === 'auto'), ...models.filter((m) => m.id !== 'auto')];
  return { source: r.source || 'builtin', message: r.message || null, models };
}

/** Which engines are installed here ({ engine: bool }); shown on the engine question. */
function withEngines(state0, installed) {
  const state = cloneState(state0);
  state.engineInstalled = installed || {};
  return state;
}

/** Engines offered for a loop: Cursor and Copilot, plus the current one when it is something else. */
function engineChoices(state) {
  const cur = engineOf(state);
  return START_ENGINES.includes(cur) ? [...START_ENGINES] : [...START_ENGINES, cur];
}

function installedMap(state) {
  return state.engineInstalled || (state.facts && state.facts.engineInstalled) || {};
}

/** Result of `checkModel` for a model the user picked or typed. */
function withModelCheck(state0, id, check) {
  const state = cloneState(state0);
  const engine = engineOf(state);
  const then = state.pendingModel && state.pendingModel.then;
  state.pendingModel = null;
  if (check && check.ok) {
    setModel(state, id);
    const key = `${engine}:${id}`;
    if (check.warning) {
      // Accepted without proof: not verified, so `aflt loop init` checks it again.
      if (!state.uncheckedOk.includes(key)) state.uncheckedOk.push(key);
      state.notes.push({ level: 'warn', text: check.message || `${id} was not checked.` });
    } else if (!state.verified.includes(key)) state.verified.push(key);
    state.modelSuggestion = null;
    if (then === 'start') return startRun(state);
    if (state.screen === 'model') return afterEdit(state);
    return state;
  }
  const message = (check && check.message) || `${id} isn't a ${plain.engineName(engine)} model.`;
  state.notes.push({ level: 'warn', text: message });
  state.modelSuggestion = (check && check.suggestion) || null;
  return toModel(state, then === 'start' ? 'summary' : state.returnTo);
}

/**
 * Facts the driver gathered for the summary: projectDirExists, progress
 * ({ unfinished, resumeLabel, changed: [labels] }), existingLoop
 * ({ name, statusText }), nextFreeName, engineInstalled ({ engine: bool }),
 * briefIsYours, gitIdentity ({ ok, missing: ['user.name'|'user.email'] }).
 */
function withFacts(state0, facts) {
  const state = cloneState(state0);
  state.facts = facts || {};
  if (state.screen === 'summary') {
    const f = state.facts;
    const unfinished = f.progress && f.progress.unfinished;
    if ((f.projectDirExists && !unfinished) || (!f.projectDirExists && f.nameTaken)) state.screen = 'exists';
    else if (f.engineInstalled && f.engineInstalled[engineOf(state)] === false) state.screen = 'engine-missing';
    else if (f.gitIdentity && f.gitIdentity.ok === false && recipeCommits(state.recipe)) state.screen = 'git-identity';
  }
  return state;
}

/** Driver finished executing (ok, stopped, or failed beyond repair). */
function withRunResult(state0, result) {
  const state = cloneState(state0);
  state.result = result || null;
  state.screen = result && result.ok ? 'done' : 'stopped';
  if (result && result.ok) {
    state.effects.push({ type: 'handoff', space: result.space || null, loop: result.loopName || null });
  }
  return state;
}

function takeNotes(state0) {
  const state = cloneState(state0);
  const notes = state.notes;
  state.notes = [];
  return { state, notes };
}

function takeEffects(state0) {
  const effects = state0.effects || [];
  return { state: { ...state0, effects: [] }, effects };
}

// ---------------------------------------------------------------------------
// Display helpers

function tilde(p, env) {
  const s = String(p || '');
  const home = vars.homeFromEnv(env);
  if (home && (s === home || s.startsWith(home + path.sep))) return `~${s.slice(home.length)}`;
  return s;
}

function projectDirOf(state) {
  if (!state.recipe) return null;
  try {
    const ctx = vars.resolveDerived(state.recipe, state.answers, state.env);
    return ctx.projectDir ? path.resolve(vars.expandTilde(ctx.projectDir, state.env)) : null;
  } catch (_) {
    return null;
  }
}

function projectNameOf(state) {
  const p = state.answers.project;
  if (p) return String(p);
  const dir = projectDirOf(state);
  return dir ? path.basename(dir) : String(state.recipeId || '');
}

function modelName(state, engine, id) {
  if (!id || id === 'auto') return 'Auto';
  const list = state.models[engine];
  const hit = list && list.models.find((m) => m.id === id);
  return (hit && hit.name && hit.name !== id ? hit.name : engineModels.friendlyNameFor(id)) || id;
}

function formatNumber(n) {
  return Number(n).toLocaleString('en-US');
}

function limitsText(state) {
  const parts = [];
  for (const v of limitVars(state.recipe)) {
    const val = state.answers[v.name];
    if (vars.isUnlimitedBudgetValue(val)) continue;
    const words = plain.LIMIT_PLAIN[v.name] || { one: plain.plainVariableLabel(v).toLowerCase(), many: plain.plainVariableLabel(v).toLowerCase() };
    const n = Number(val);
    parts.push(`${formatNumber(n)} ${n === 1 ? words.one : words.many}`);
  }
  return parts.length ? parts.join(' · ') : 'None; stops when the plan is done';
}

function editFileStep(state) {
  return ((state.recipe && state.recipe.steps) || []).find((s) => s.kind === 'edit-file') || null;
}

function briefPath(state) {
  const step = editFileStep(state);
  if (!step) return null;
  const sub = vars.substituteTemplate(step.path, vars.resolveDerived(state.recipe, state.answers, state.env), {
    allowUnknown: true,
  });
  return path.resolve(vars.expandTilde(sub.value, state.env));
}

/** Does the recipe make git commits (so it needs a git identity)? */
function recipeCommits(recipe) {
  const steps = (recipe && recipe.steps) || [];
  return steps.some((s) => s.commits || stepCommands(s).some((c) => /\bgit\s+commit\b/.test(c)));
}

function gitText(recipe) {
  const steps = (recipe && recipe.steps) || [];
  const pushes = steps.some((s) => s.allowPush);
  if (!recipeCommits(recipe)) return null;
  return pushes ? 'Makes local commits; may push (this recipe allows it)' : 'Makes local commits; never pushes';
}

function displayValue(v, val) {
  if (v.type === 'bool') return val === true || val === 'true' ? 'yes' : 'no';
  if (v.type === 'choice') {
    const labels = v.choiceLabels || {};
    return plain.plainChoiceLabel(v.name, val, labels[val] != null ? labels[val] : val);
  }
  if (LIMIT_TYPES.has(v.type)) return vars.formatBudgetLimitDisplay(val);
  if (v.type === 'engine') return plain.engineName(val);
  return String(val ?? '');
}

/**
 * Summary rows: { id, label, value, changeable, advanced }. Main rows first,
 * then other recipe settings; `advanced` rows are only under "Change a setting…".
 */
function summaryRows(state) {
  const recipe = state.recipe;
  if (!recipe) return [];
  const rows = [];
  const f = state.facts || {};
  const dir = projectDirOf(state);
  if (dir) {
    let note = ' (new)';
    if (f.progress && f.progress.unfinished) note = ' (picks up the last try)';
    else if (f.projectDirExists) note = ' (already exists)';
    rows.push({
      id: 'folder',
      label: 'Folder',
      value: `${tilde(dir, state.env)}${note}`,
      changeable: Boolean(varByName(recipe, 'projectsDir') && varByName(recipe, 'project')),
    });
  }
  const ev = engineVarOf(recipe);
  const mv = modelVarOf(recipe);
  if (ev || mv) {
    const engine = engineOf(state);
    rows.push({
      id: 'ai',
      label: 'AI',
      value: mv ? `${plain.engineName(engine)} · ${modelName(state, engine, modelOf(state))}` : plain.engineName(engine),
      changeable: true,
    });
  }
  if (varByName(recipe, 'plannedPhaseGate')) {
    rows.push({
      id: 'approvals',
      label: 'Approvals',
      value: plain.plainChoiceLabel('plannedPhaseGate', state.answers.plannedPhaseGate),
      changeable: true,
    });
  }
  if (varByName(recipe, 'allowAll')) {
    const on = state.answers.allowAll === true || state.answers.allowAll === 'true';
    rows.push({ id: 'tools', label: 'Tools', value: plain.plainChoiceLabel('allowAll', String(on)), changeable: true });
  }
  if (limitVars(recipe).length) rows.push({ id: 'limits', label: 'Limits', value: limitsText(state), changeable: true });
  const git = gitText(recipe);
  if (git) rows.push({ id: 'git', label: 'Git', value: git, changeable: false });
  const brief = briefPath(state);
  if (brief) {
    rows.push({
      id: 'brief',
      label: 'Brief',
      value: `${tilde(brief, state.env)} (${f.briefIsYours ? 'your copy' : 'bundled copy'})`,
      changeable: true,
    });
  }
  const later = [];
  for (const v of recipe.variables || []) {
    if (!v || MAIN_ROW_VARS.has(v.name) || v === ev || v === mv || LIMIT_TYPES.has(v.type)) continue;
    (v.advanced === true ? later : rows).push({
      id: `var:${v.name}`,
      label: plain.plainVariableLabel(v),
      value: displayValue(v, state.answers[v.name]),
      changeable: true,
      advanced: v.advanced === true,
    });
  }
  return rows.concat(later);
}

function summaryLines(state) {
  const rows = summaryRows(state).filter((r) => !r.advanced);
  const width = Math.max(8, ...rows.map((r) => r.label.length)) + 2;
  const lines = rows.map((r) => `${r.label.padEnd(width)}${r.value}`);
  const f = state.facts || {};
  if (f.progress && f.progress.unfinished) {
    if (f.progress.resumeLabel) lines.push(`Picks up from: ${f.progress.resumeLabel}`);
    for (const label of f.progress.changed || []) lines.push(`Runs again with your new settings: ${label}`);
  }
  if (hasLoopStart(state.recipe)) lines.push('Keeps running in the background if you close this window.');
  return lines;
}

// ---------------------------------------------------------------------------
// Model question

function modelRow(m, width) {
  const name = m.id === 'auto' ? 'Auto (default)' : m.name && m.name !== m.id ? m.name : engineModels.friendlyNameFor(m.id);
  const label = name === m.id ? m.id : `${name.padEnd(width)}  ${m.id}`;
  return { value: `${V.MODEL}${m.id}`, label };
}

function suggestionsFor(state, list) {
  const current = modelOf(state);
  const mv = modelVarOf(state.recipe);
  const recipeDefault = mv && mv.default ? String(mv.default) : null;
  const picked = [];
  const add = (id) => {
    if (!id || id === 'auto' || picked.includes(id)) return;
    if (list.models.some((m) => m.id === id)) picked.push(id);
  };
  add(state.modelSuggestion);
  add(current);
  for (const m of list.models) if (m.isDefault || m.isCurrent) add(m.id);
  add(recipeDefault);
  for (const m of list.models) add(m.id);
  return picked.slice(0, SHORT_SUGGESTIONS + (state.modelSuggestion ? 1 : 0));
}

function modelOptions(state, search) {
  const engine = engineOf(state);
  const list = state.models[engine];
  if (!list) return [{ value: V.BACK, label: 'Loading the model list…', disabled: true }];
  const q = String(search || '').trim();
  let shown;
  const rows = [];
  if (!engineModels.normalizeLoose(q)) {
    if (state.modelExpanded) shown = list.models;
    else {
      const ids = ['auto', ...suggestionsFor(state, list)];
      shown = ids.map((id) => list.models.find((m) => m.id === id)).filter(Boolean);
    }
  } else {
    shown = engineModels.filterModelsLoose(list.models, q);
  }
  const width = Math.min(30, Math.max(0, ...shown.map((m) => String(m.name || '').length)));
  for (const m of shown) rows.push(modelRow(m, width));
  if (!q && !state.modelExpanded && list.models.length > shown.length) {
    rows.push({ value: V.ALL, label: `All ${list.models.length} ${plain.engineName(engine)} models…` });
  }
  if (q && !list.models.some((m) => m.id === q) && validateModelId(q).ok) {
    rows.push({ value: `${V.TYPED}${q}`, label: `Use "${q}" as the model id` });
  }
  return rows;
}

function modelSourceText(engine, list) {
  if (!list) return 'loading the list…';
  return require('../../engine-models').describeModelList(engine, list);
}

function modelNeedsCheck(state, engine, id) {
  if (!id || id === 'auto') return false;
  if (state.verified.includes(`${engine}:${id}`)) return false;
  // Asking a slow Copilot again in the same flow would only repeat the wait.
  if ((state.uncheckedOk || []).includes(`${engine}:${id}`)) return false;
  const list = state.models[engine];
  // An id the engine itself listed is accepted; Copilot's known list is not the engine's answer.
  if (list && (list.source === 'live' || list.source === 'cache') && list.models.some((m) => m.id === id)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Questions

function selectOptions(list) {
  return () => list;
}

function settingQuestion(state) {
  const ed = String(state.editing || '');
  if (ed === 'folder') {
    return {
      id: 'folder',
      kind: 'text',
      message: 'Project folder',
      initialValue: projectDirOf(state) || state.cwd,
      validate: (v) => folderError(state, v),
    };
  }
  if (ed === 'approvals') {
    const opts = ['none', 'approve'].map((k) => ({ value: k, label: plain.plainChoiceLabel('plannedPhaseGate', k) }));
    return { id: 'approvals', kind: 'select', message: 'Approvals', options: selectOptions(opts), initialValue: state.answers.plannedPhaseGate };
  }
  if (ed === 'tools') {
    const opts = ['true', 'false'].map((k) => ({ value: k, label: plain.plainChoiceLabel('allowAll', k) }));
    const cur = state.answers.allowAll === true || state.answers.allowAll === 'true' ? 'true' : 'false';
    return { id: 'tools', kind: 'select', message: 'Tools', options: selectOptions(opts), initialValue: cur };
  }
  if (ed === 'limits') {
    const opts = [{ value: 'none', label: 'None; stops when the plan is done' }];
    const names = limitVars(state.recipe).map((v) => v.name);
    const labelFor = { maxHours: 'Set a time limit (hours)', maxRuns: 'Set an agent run limit', maxTokens: 'Set a token limit', maxPhases: 'Set a step limit' };
    for (const n of ['maxHours', 'maxRuns', 'maxTokens']) if (names.includes(n)) opts.push({ value: n, label: labelFor[n] });
    for (const n of names) {
      if (!opts.some((o) => o.value === n)) opts.push({ value: n, label: `Set a limit: ${plain.plainVariableLabel(varByName(state.recipe, n))}` });
    }
    return { id: 'limits', kind: 'select', message: 'Limits', options: selectOptions(opts), initialValue: 'none' };
  }
  if (ed.startsWith('limit:')) {
    const name = ed.slice('limit:'.length);
    const words = plain.LIMIT_PLAIN[name] || { many: plain.plainVariableLabel(varByName(state.recipe, name)).toLowerCase() };
    const cur = state.answers[name];
    return {
      id: ed,
      kind: 'text',
      message: `How many ${words.many}?`,
      initialValue: vars.isUnlimitedBudgetValue(cur) ? '' : String(cur),
      validate: (v) => {
        const n = Number(String(v || '').trim());
        return Number.isInteger(n) && n >= 1 ? undefined : 'Type a whole number, 1 or more.';
      },
    };
  }
  if (ed === 'brief') {
    const opts = [
      { value: 'edit', label: 'Open the brief in your editor' },
      { value: 'file', label: 'Use a different file…' },
      { value: V.BACK, label: 'Back' },
    ];
    return { id: 'brief', kind: 'select', message: 'Brief', options: selectOptions(opts), initialValue: 'edit' };
  }
  if (ed === 'brief-file') {
    return {
      id: 'brief-file',
      kind: 'text',
      message: 'Brief file name (in the projects folder)',
      initialValue: String(state.answers.brief || ''),
      validate: (v) => (String(v || '').trim() ? undefined : 'Type a file name.'),
    };
  }
  if (ed.startsWith('var:')) {
    const v = varByName(state.recipe, ed.slice(4));
    const label = plain.plainVariableLabel(v);
    if (v.type === 'choice') {
      const choices = (v.validation && v.validation.choices) || v.choices || [];
      const opts = choices.map((c) => ({ value: c, label: displayValue(v, c) }));
      return { id: ed, kind: 'select', message: label, options: selectOptions(opts), initialValue: state.answers[v.name] };
    }
    if (v.type === 'bool') {
      const opts = [{ value: 'true', label: 'yes' }, { value: 'false', label: 'no' }];
      const cur = state.answers[v.name] === true || state.answers[v.name] === 'true' ? 'true' : 'false';
      return { id: ed, kind: 'select', message: label, options: selectOptions(opts), initialValue: cur };
    }
    return {
      id: ed,
      kind: 'text',
      message: label,
      initialValue: state.answers[v.name] == null ? '' : String(state.answers[v.name]),
      validate: (val) => {
        const r = vars.validateVariableValue(v, val, { env: state.env, recipe: state.recipe, values: state.answers });
        return r.ok ? undefined : plainError(state, r.error);
      },
    };
  }
  return null;
}

/** Absolute folder for what the user typed: `~` expanded, relative paths from the working folder. */
function resolveFolder(state, value) {
  const s = String(value || '').trim().replace(/[\\/]+$/, '');
  return path.resolve(state.cwd, vars.expandTilde(s, state.env));
}

/** Inline check of the folder question: the parent must exist; the last part becomes the project name. */
function folderError(state, value) {
  const s = String(value || '').trim();
  if (!s) return 'Type a folder path.';
  const abs = resolveFolder(state, s);
  if (!normalizeProjectName(path.basename(abs))) return 'The last part of the folder needs at least one letter or digit; it is the project name.';
  const parent = path.dirname(abs);
  // The recipe's projects folder is made when the setup starts, so it need not exist yet.
  if (parent === defaultProjectsDir(state) && state.probe.parentError(parent)) {
    return state.probe.parentError(path.dirname(parent)) || undefined;
  }
  return state.probe.parentError(parent) || undefined;
}

/** "project: does not match …" -> "Project name: does not match …" */
function plainError(state, err) {
  const s = String(err || '');
  const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(s);
  if (!m) return s;
  const v = varByName(state.recipe, m[1]);
  return v ? `${plain.plainVariableLabel(v)}: ${m[2]}` : s;
}

/**
 * The question on screen: { id, kind: 'select'|'autocomplete'|'text',
 * message, options(search) -> [{ value, label, hint?, disabled? }],
 * initialValue, note?: { title, lines }, validate? }.
 */
function currentQuestion(state) {
  switch (state.screen) {
    case 'kind':
      return {
        id: 'kind',
        kind: 'select',
        message: 'What do you want to start?',
        options: selectOptions([
          { value: 'loop', label: 'A loop from a recipe' },
          { value: 'task', label: 'A one-off task', hint: 'one agent, one prompt' },
        ]),
        initialValue: 'loop',
      };
    case 'task':
      return {
        id: 'task',
        kind: 'text',
        message: 'What should the agent do?',
        validate: (v) => (String(v || '').trim() ? undefined : 'Describe the task in a sentence or two.'),
      };
    case 'recipe': {
      const opts = state.recipes.map((r) => ({ value: r.id, ...recipeLabel(r) }));
      if (!state.userRecipeCount) {
        opts.push({ value: V.BACK, label: 'Your recipes…', hint: '~/.agentfleet/recipes (0 found)', disabled: true });
      }
      return { id: 'recipe', kind: 'select', message: 'Which recipe?', options: selectOptions(opts), initialValue: state.recipeId || (opts[0] && opts[0].value) };
    }
    case 'model': {
      const engine = engineOf(state);
      const list = state.models[engine];
      const current = modelOf(state);
      const initial = state.modelSuggestion ? `${V.MODEL}${state.modelSuggestion}` : current ? `${V.MODEL}${current}` : null;
      return {
        id: 'model',
        kind: 'autocomplete',
        message: `Which model?  ${plain.engineName(engine)} · ${modelSourceText(engine, list)}`,
        options: (search) => modelOptions(state, search),
        initialValue: initial,
        placeholder: 'type to filter',
      };
    }
    case 'engine': {
      const installed = installedMap(state);
      const opts = engineChoices(state).map((e) => ({
        value: e,
        label: plain.engineName(e),
        hint: installed[e] === false ? 'not installed here' : undefined,
      }));
      return { id: 'engine', kind: 'select', message: 'Which agent should do the work?', options: selectOptions(opts), initialValue: engineOf(state) };
    }
    case 'summary':
      return {
        id: 'summary',
        kind: 'select',
        message: 'Start?',
        note: { title: `Ready to start "${projectNameOf(state)}"`, lines: summaryLines(state) },
        options: selectOptions([
          { value: V.START, label: 'Start' },
          { value: V.CHANGE, label: 'Change a setting…' },
          { value: V.CANCEL, label: 'Cancel' },
        ]),
        initialValue: V.START,
      };
    case 'change': {
      const opts = summaryRows(state)
        .filter((r) => r.changeable)
        .map((r) => ({ value: r.id, label: r.label, hint: r.value }));
      opts.push({ value: V.BACK, label: 'Back' });
      return { id: 'change', kind: 'select', message: 'Which setting?', options: selectOptions(opts), initialValue: opts[0] && opts[0].value };
    }
    case 'setting':
      return settingQuestion(state);
    case 'exists': {
      const f = state.facts || {};
      const name = projectNameOf(state);
      const loopText = f.existingLoop ? ` (its loop is ${f.existingLoop.statusText})` : '';
      const opts = [];
      if (f.existingLoop) opts.push({ value: 'watch', label: 'Watch it' });
      if (f.nextFreeName) opts.push({ value: 'new', label: `Start a new one as ${f.nextFreeName}` });
      opts.push({ value: 'change', label: 'Change a setting…' });
      opts.push({ value: V.CANCEL, label: 'Cancel' });
      return { id: 'exists', kind: 'select', message: `${name} already exists${loopText}.`, options: selectOptions(opts), initialValue: opts[0].value };
    }
    case 'engine-missing': {
      const installed = installedMap(state);
      const engine = engineOf(state);
      const opts = engineChoices(state)
        .filter((e) => e !== engine && installed[e] !== false)
        .map((e) => ({ value: `use:${e}`, label: `Use ${plain.engineName(e)} instead` }));
      opts.push({ value: 'change', label: 'Change a setting…' });
      opts.push({ value: V.CANCEL, label: 'Cancel' });
      return {
        id: 'engine-missing',
        kind: 'select',
        message: `${plain.engineName(engine)} isn't installed here, so the loop can't run with it.`,
        options: selectOptions(opts),
        initialValue: opts[0].value,
      };
    }
    case 'git-identity': {
      const missing = (state.facts && state.facts.gitIdentity && state.facts.gitIdentity.missing) || ['user.name', 'user.email'];
      const opts = [
        { value: 'recheck', label: 'I set it, check again' },
        { value: 'change', label: 'Change a setting…' },
        { value: V.CANCEL, label: 'Cancel' },
      ];
      return {
        id: 'git-identity',
        kind: 'select',
        message: prechecks.gitIdentityLines({ missing }).join('\n'),
        options: selectOptions(opts),
        initialValue: opts[0].value,
      };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Answers

function startRun(state) {
  const validated = vars.validateAllVariables(state.recipe, state.answers, state.env);
  if (!validated.ok) {
    for (const e of validated.errors) state.notes.push({ level: 'error', text: plainError(state, e) });
    state.screen = 'summary';
    return state;
  }
  const engine = engineOf(state);
  const model = modelOf(state);
  if (modelVarOf(state.recipe) && modelNeedsCheck(state, engine, model)) {
    state.pendingModel = { id: model, then: 'start' };
    state.effects.push({ type: 'check-model', engine, id: model });
    return state;
  }
  state.screen = 'run';
  state.effects.push({ type: 'execute', values: validated.values, answers: { ...state.answers } });
  return state;
}

function answerModel(state, value) {
  const engine = engineOf(state);
  if (value === V.ALL) {
    state.modelExpanded = true;
    return state;
  }
  let id = null;
  if (typeof value === 'string' && value.startsWith(V.MODEL)) id = value.slice(V.MODEL.length);
  if (typeof value === 'string' && value.startsWith(V.TYPED)) id = value.slice(V.TYPED.length).trim();
  if (!id) return state;
  if (modelNeedsCheck(state, engine, id)) {
    state.pendingModel = { id, then: null };
    state.effects.push({ type: 'check-model', engine, id });
    return state;
  }
  setModel(state, id);
  state.modelSuggestion = null;
  return afterEdit(state);
}

function answerSetting(state, value) {
  const ed = String(state.editing || '');
  if (ed === 'folder') {
    const abs = resolveFolder(state, value);
    const typed = path.basename(abs);
    const name = normalizeProjectName(typed);
    state.answers.projectsDir = path.dirname(abs);
    state.answers.project = name;
    if (name !== typed) {
      state.notes.push({ level: 'info', text: `The project name is saved as "${name}" (lowercase letters, digits and dashes), so the folder and the loop match.` });
    }
    return afterEdit(state);
  }
  if (ed === 'approvals') {
    state.answers.plannedPhaseGate = value;
    return afterEdit(state);
  }
  if (ed === 'tools') {
    state.answers.allowAll = value === 'true' || value === true;
    return afterEdit(state);
  }
  if (ed === 'limits') {
    if (value === 'none') {
      for (const v of limitVars(state.recipe)) state.answers[v.name] = 'unlimited';
      return afterEdit(state);
    }
    state.editing = `limit:${value}`;
    return state;
  }
  if (ed.startsWith('limit:')) {
    state.answers[ed.slice('limit:'.length)] = String(Number(String(value).trim()));
    return afterEdit(state);
  }
  if (ed === 'brief') {
    if (value === 'edit') {
      state.effects.push({ type: 'edit-brief', path: briefPath(state), step: editFileStep(state) });
      return afterEdit(state);
    }
    if (value === 'file') {
      state.editing = 'brief-file';
      return state;
    }
    return afterEdit(state);
  }
  if (ed === 'brief-file') {
    state.answers.brief = String(value || '').trim();
    return afterEdit(state);
  }
  if (ed.startsWith('var:')) {
    const v = varByName(state.recipe, ed.slice(4));
    state.answers[v.name] = v.type === 'bool' ? value === 'true' || value === true : value;
    return afterEdit(state);
  }
  return afterEdit(state);
}

/** answer(state, value) -> next state (with `effects` to run, `notes` to show). */
function answer(state0, value) {
  const state = cloneState(state0);
  switch (state.screen) {
    case 'kind':
      if (value === 'task') state.screen = 'task';
      else state.screen = 'recipe';
      return state;
    case 'task':
      state.screen = 'done';
      state.effects.push({ type: 'task', prompt: String(value || '').trim() });
      return state;
    case 'recipe':
      if (!state.recipes.some((r) => r.id === value)) return state;
      return selectRecipe(state, value);
    case 'model':
      return answerModel(state, value);
    case 'engine':
      setEngine(state, value);
      if (state.returnTo === 'queue') return advanceQueue(state);
      return toModel(state, state.returnTo || 'summary');
    case 'summary':
      if (value === V.START) return startRun(state);
      if (value === V.CHANGE) {
        state.screen = 'change';
        return state;
      }
      state.screen = 'cancelled';
      return state;
    case 'change':
      if (value === V.BACK) return toSummary(state);
      if (value === 'ai') {
        if (engineVarOf(state.recipe)) return toEngine(state, 'summary');
        return toModel(state, 'summary');
      }
      if (String(value).startsWith('var:')) {
        const v = varByName(state.recipe, String(value).slice(4));
        if (v && v.type === 'model') return toModel(state, 'summary');
        if (v && v.type === 'engine') return toEngine(state, 'summary');
      }
      state.screen = 'setting';
      state.editing = value;
      state.returnTo = 'summary';
      return state;
    case 'setting':
      return answerSetting(state, value);
    case 'exists':
      if (value === 'watch') {
        state.screen = 'done';
        state.effects.push({
          type: 'handoff',
          space: projectNameOf(state),
          loop: state.facts.existingLoop ? state.facts.existingLoop.name : null,
        });
        return state;
      }
      if (value === 'new') {
        state.answers.project = state.facts.nextFreeName;
        return toSummary(state);
      }
      if (value === 'change') {
        state.screen = 'change';
        return state;
      }
      state.screen = 'cancelled';
      return state;
    case 'engine-missing':
      if (String(value).startsWith('use:')) {
        setEngine(state, String(value).slice(4));
        return toModel(state, 'summary');
      }
      if (value === 'change') {
        state.screen = 'change';
        return state;
      }
      state.screen = 'cancelled';
      return state;
    case 'git-identity':
      if (value === 'recheck') return toSummary(state);
      if (value === 'change') {
        state.screen = 'change';
        return state;
      }
      state.screen = 'cancelled';
      return state;
    default:
      return state;
  }
}

/** Esc inside the start sequence: the previous question, else the recipe question, else cancel. */
function backInSequence(state) {
  if (state.seqPos > 0) return showStep(state, state.seqPos - 1);
  if (state.recipeAsked) {
    state.screen = 'recipe';
    state.seqPos = -1;
    state.returnTo = null;
    return state;
  }
  state.screen = 'cancelled';
  return state;
}

/** Esc on a question: go back one screen, or cancel when there is nothing to go back to. */
function back(state0) {
  const state = cloneState(state0);
  switch (state.screen) {
    case 'model':
      if (state.modelExpanded) {
        state.modelExpanded = false;
        return state;
      }
      if (state.returnTo === 'summary') return toSummary(state);
      return backInSequence(state);
    case 'engine':
      if (state.returnTo === 'queue') return backInSequence(state);
      state.screen = 'change';
      return state;
    case 'change':
      return toSummary(state);
    case 'setting':
      if (state.returnTo === 'queue') return backInSequence(state);
      state.screen = 'change';
      state.editing = null;
      return state;
    case 'task':
      state.screen = 'kind';
      return state;
    case 'recipe':
      if (state.fromLive) {
        state.screen = 'kind';
        return state;
      }
      state.screen = 'cancelled';
      return state;
    default:
      state.screen = 'cancelled';
      return state;
  }
}

// ---------------------------------------------------------------------------
// Failure prompt (spec 4.4)

/**
 * failure: { progress: { done, running }, kind, messages: [string], safety,
 * canRedoPlan, files: [path] }.
 */
function failureQuestion(failure) {
  const f = failure || {};
  const label = (f.progress && (f.progress.running || f.progress.done)) || 'This step';
  const isCheck = f.kind === 'review-gate';
  const opts = [];
  if (isCheck && f.canRedoPlan) opts.push({ value: 'redo-plan', label: `Write the plan again (${plain.AI_HINT.replace('; usually', ',')})` });
  else if (f.isAiStep) opts.push({ value: 'retry', label: `Try again (${plain.AI_HINT.replace('; usually', ',')})` });
  else opts.push({ value: 'retry', label: isCheck ? 'Check again' : 'Try again' });
  if (!f.safety) opts.push({ value: 'skip', label: isCheck ? 'Start anyway' : 'Skip this step' });
  if (f.files && f.files.length) opts.push({ value: 'edit', label: 'Open the plan in your editor' });
  opts.push({ value: 'log', label: 'Show the full log' });
  opts.push({ value: 'stop', label: 'Stop here (run aflt wizard again to pick up from this step)' });
  return {
    id: 'failure',
    kind: 'select',
    title: `${label.replace(/…$/, '')} found a problem`,
    lines: f.messages || [],
    message: 'What now?',
    options: selectOptions(opts),
    initialValue: opts[0].value,
  };
}

// ---------------------------------------------------------------------------
// Keypress simulator: drives the pure flow the way clack's select and
// autocomplete prompts react to keys (up/down move, typing filters, enter
// chooses). Used by scripts/aflti-keypress-count.js and tests.

function enabledIndex(rows, from, dir) {
  const n = rows.length;
  if (!n) return 0;
  for (let k = 0; k < n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (!rows[i].disabled) return i;
  }
  return 0;
}

/**
 * handlers: { models(engine) -> listResult, checkModel(engine, id) -> result,
 * facts(state) -> facts, execute(values, state), editBrief(effect), handoff(effect),
 * task(effect) }. All synchronous.
 */
function createSimulator(initialState, handlers = {}) {
  let state = initialState;
  const keys = [];
  const log = [];
  let ui = null;

  function runEffects() {
    for (let guard = 0; guard < 50; guard++) {
      const taken = takeEffects(state);
      state = taken.state;
      if (!taken.effects.length) break;
      for (const eff of taken.effects) {
        log.push(eff);
        if (eff.type === 'engines') {
          const m = handlers.engines ? handlers.engines(state) : (handlers.facts ? (handlers.facts(state) || {}).engineInstalled : null);
          state = withEngines(state, m || {});
        } else if (eff.type === 'load-models') state = withModels(state, eff.engine, handlers.models ? handlers.models(eff.engine) : null);
        else if (eff.type === 'check-model') {
          const res = handlers.checkModel ? handlers.checkModel(eff.engine, eff.id) : { ok: true };
          state = withModelCheck(state, eff.id, res);
        } else if (eff.type === 'facts') state = withFacts(state, handlers.facts ? handlers.facts(state) : {});
        else if (eff.type === 'execute' && handlers.execute) {
          const res = handlers.execute(eff.values, state);
          if (res) state = withRunResult(state, res);
        } else if (handlers[eff.type]) handlers[eff.type](eff, state);
      }
    }
    state = takeNotes(state).state;
    resetUi();
  }

  function resetUi() {
    const q = currentQuestion(state);
    if (!q) {
      ui = null;
      return;
    }
    const rows = q.options ? q.options('') : [];
    let cursor = rows.findIndex((r) => r.value === q.initialValue);
    if (cursor < 0 || (rows[cursor] && rows[cursor].disabled)) cursor = enabledIndex(rows, 0, 1);
    ui = { q, search: '', cursor };
  }

  function rows() {
    return ui && ui.q.options ? ui.q.options(ui.search) : [];
  }

  function press(key) {
    keys.push(key);
    if (!ui) return;
    if (key === 'down' || key === 'up') {
      const r = rows();
      ui.cursor = enabledIndex(r, ui.cursor + (key === 'down' ? 1 : -1), key === 'down' ? 1 : -1);
      return;
    }
    if (key === 'escape') {
      state = back(state);
      runEffects();
      return;
    }
    if (key === 'enter') {
      if (ui.q.kind === 'text') {
        // Enter accepts the prefilled text, as clack's text prompt does.
        const v = ui.q.initialValue == null ? '' : String(ui.q.initialValue);
        if (ui.q.validate && ui.q.validate(v)) return;
        state = answer(state, v);
        runEffects();
        return;
      }
      const r = rows();
      const row = r[ui.cursor];
      if (!row || row.disabled) return;
      state = answer(state, row.value);
      runEffects();
      return;
    }
    if (ui.q.kind !== 'autocomplete') return;
    const before = rows()[ui.cursor];
    if (key === 'backspace') ui.search = ui.search.slice(0, -1);
    else if (typeof key === 'string' && key.length === 1) ui.search += key;
    else return;
    const r = rows();
    const keep = before ? r.findIndex((x) => x.value === before.value) : -1;
    ui.cursor = keep >= 0 ? keep : enabledIndex(r, 0, 1);
  }

  /** Type a whole answer into a text question (counts each character plus Enter). */
  function typeText(text) {
    for (const ch of String(text)) keys.push(ch);
    keys.push('enter');
    if (!ui || ui.q.kind !== 'text') return;
    state = answer(state, text);
    runEffects();
  }

  runEffects();
  return {
    press,
    typeText,
    get state() {
      return state;
    },
    get question() {
      return ui && ui.q;
    },
    get rows() {
      return rows();
    },
    get cursor() {
      return ui ? ui.cursor : -1;
    },
    keys,
    effects: log,
  };
}

module.exports = {
  V,
  askedVariables,
  hasLoopStart,
  loopStartOption,
  recipeLabel,
  createStartFlow,
  currentQuestion,
  answer,
  back,
  withModels,
  withEngines,
  engineChoices,
  START_ENGINES,
  withModelCheck,
  withFacts,
  recipeCommits,
  withRunResult,
  takeNotes,
  takeEffects,
  summaryRows,
  summaryLines,
  modelOptions,
  failureQuestion,
  projectDirOf,
  projectNameOf,
  engineOf,
  modelOf,
  briefPath,
  editFileStep,
  tilde,
  createSimulator,
};
