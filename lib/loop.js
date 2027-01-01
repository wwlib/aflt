'use strict';

/**
 * `aflt loop` — long-running plan→develop→eval→revise runner.
 *
 * Milestone 1: validate / run / status / stop / resume.
 * Milestone 2: start / pause (background runners: loop-runner-ensure.js); opt-in heartbeat.
 * Milestone 3: definition save (safe dirs), approval gates.
 * Milestone 4: plan-next phases, goal/acceptance, maxPhases, planned gates.
 *
 * Opt-in, never destructive by default (onPass actions require loop-level
 * `allow` flags). State lives under `$AGENTFLEET_HOME/loops/<name>/`.
 * Notify + memory writes are best-effort and never break the loop.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { spawnSync } = require('child_process');
const config = require('./config');
const engineLib = require('./engine');
const cursor = require('./cursor');
const copilot = require('./copilot');
const opencode = require('./opencode');
const { classifyEngineError } = require('./engine-errors');
const registry = require('./registry');
const loopContainer = require('./loop-container');
const runlib = require('./run');
const notify = require('./notify');
const memory = require('./memory');
const loopInbox = require('./loop-inbox');
const projectLib = require('./project');
const protectedPaths = require('./protected-paths');
const protectedEvalLint = require('./loop-protected-eval-lint');
const loopHoldout = require('./loop-holdout');
const readDenyLib = require('./read-deny');
const configReload = require('./loop-config-reload');
const loopPrompt = require('./loop-prompt');
const evalCoverage = require('./eval-coverage');
const commitGate = require('./commit-gate');
const loopVerify = require('./loop-verify');
const loopWaitFor = require('./loop-waitfor');
const { formatPhaseDisplayLabel } = require('./loop-phase-label');
const {
  makeWarning,
  toWarning,
  mergeWarnings,
  printWarnings,
  budgetWarnings,
} = require('./warnings');
const {
  fleetDir,
  fleetDirFromEnv,
  nowIso,
  slugify,
  expandUserPath,
  gitBranch,
  resolveCwd,
  envNonEmpty,
} = require('./util');

/** Propagates `opts.env` through sync loop path helpers during `runLoop`. */
const loopPathStore = new AsyncLocalStorage();

function resolveFleetHome(opts) {
  if (opts) {
    const explicit = opts.home != null && String(opts.home).trim();
    if (explicit) return path.resolve(String(opts.home));
    if (opts.env) return fleetDirFromEnv(opts.env);
  }
  const store = loopPathStore.getStore();
  if (store && store.env) return fleetDirFromEnv(store.env);
  return fleetDir();
}

const STATE_VERSION = 1;
/** Present on loops whose stored usage rollup was written after headless de-dupe. */
const USAGE_ROLLUP_VERSION = 1;
const DEFAULT_MAX_FIX_ATTEMPTS = 3;
const ON_PASS_ACTIONS = new Set(['none', 'commit', 'merge', 'push']);
const LOOP_STATUSES = new Set([
  'pending',
  'running',
  'paused',
  'waiting',
  'needs_human',
  'completed',
  'failed',
  'stopped',
]);
const DEFAULT_ESCALATION_EVENT = notify.EVENTS.LOOP_NEEDS_HUMAN;
const NEEDS_HUMAN_FILENAME = 'needs-human.json';
const NEEDS_HUMAN_REQUEST_FILENAME = 'needs-human-request.json';
/** `aflt loop model` while a runner is alive; the runner applies it at the next phase. */
const MODEL_REQUEST_FILENAME = 'model-request.json';
const PHASE_STATUSES = new Set(['pending', 'running', 'passed', 'failed', 'skipped']);
const PHASE_GATES = new Set(['approve', 'none']);
/** Normal work phase vs planner that appends more phases. */
// run: agent prompt then eval. plan-next: planner writes plan-next.json.
// script: no AI call; the eval command is the step (setup/seed scripts).
const PHASE_TYPES = new Set(['run', 'plan-next', 'script']);
const DEFAULT_PLANNED_PHASE_GATE = 'approve';
const PLAN_NEXT_FILENAME = 'plan-next.json';
const PLAN_NEXT_HISTORY_CAP = 40;
const PLAN_NEXT_NOTES_CAP = 8;
const LOCK_STALE_MS = 60_000;
const EVAL_OUTPUT_CAP = 12_000;
const FIX_OUTPUT_CAP = 8000;
const EVAL_TAIL_CAP = 2000;
/** Max length for optional per-phase acceptance / acceptanceCriteria. */
const PHASE_ACCEPTANCE_MAX = 4000;
/** Max length for loop-level inline promptPreamble / promptFooter. */
const LOOP_SHARED_PROMPT_MAX = 16000;
/** Max length for optional per-phase short human title. */
const PHASE_TITLE_MAX = 200;
const PHASE_ACCEPTANCE_HEADING =
  '## Acceptance criteria (definition of done for this phase)';
const PHASE_ACCEPTANCE_DONE_NOTE =
  'After you finish, aflt runs the eval and then the onPass commit/merge/push (a failed onPass fails the phase). Do not commit, push, or merge yourself.';
const PHASE_AGENT_GIT_GUARDRAIL =
  'Do not commit, push, stash, reset, or delete files unless the phase prompt explicitly requires it.';
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped']);
/** Reserved API path segments that are not loop names. */
const RESERVED_LOOP_ROUTE_NAMES = new Set(['start', 'save', 'definitions']);
/** Explicit model tokens (Copilot `auto`, `claude-opus-4.6`, …). */
const MODEL_TOKEN = /^[A-Za-z0-9._:@+/-]{1,128}$/;

/**
 * Validate a model id. null/empty → null. Invalid → `{ error }`.
 * @returns {string|null|{ error: string }}
 */
function normalizeModel(raw, label) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!MODEL_TOKEN.test(s)) {
    return {
      error: `${label}: model must be one token (letters, digits, and . _ : @ + / -), got ${JSON.stringify(s)}`,
    };
  }
  return s;
}

/** config.json `defaultModel`, else `model`. Invalid values are ignored. */
function configDefaultModel() {
  let data;
  try {
    data = config.load();
  } catch (_) {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const raw = data.defaultModel != null ? data.defaultModel : data.model;
  const norm = normalizeModel(raw, 'config.defaultModel');
  if (!norm || typeof norm !== 'string') return null;
  return norm;
}

/**
 * Model for a loop phase.
 * phase.model → definition.model → COPILOT_MODEL (copilot only) → config defaultModel/model.
 */
function resolvePhaseModel(phase, definition, env) {
  const e = env || process.env;
  if (phase && phase.model) return phase.model;
  if (definition && definition.model) return definition.model;
  const engineName = (phase && phase.engine) || (definition && definition.engine) || '';
  if (engineName === 'copilot') {
    const fromEnv = envNonEmpty(e, 'COPILOT_MODEL');
    if (fromEnv) {
      const norm = normalizeModel(fromEnv, 'COPILOT_MODEL');
      if (typeof norm === 'string') return norm;
    }
  }
  return configDefaultModel();
}

/** True when the agent run must not count as a phase pass. */
function agentRunFailed(run) {
  if (!run || typeof run !== 'object') return false;
  if (run.timedOut) return true;
  if (run.code == null || run.code === '') return true;
  const n = Number(run.code);
  if (!Number.isFinite(n)) return true;
  return n !== 0;
}

/**
 * Copilot `--add-dir` errors when results/ or plans/ is missing.
 * `aflt run` / `aflt spawn` already create them; loop sessions must too.
 */
function ensureFleetWorkspaceDirs(session) {
  const dirs = [path.join(fleetDir(), 'results'), path.join(fleetDir(), 'plans')];
  for (const p of [session && session.result, session && session.plan]) {
    if (!p) continue;
    dirs.push(path.dirname(path.resolve(String(p))));
  }
  for (const dir of dirs) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (_) {
      /* ignore */
    }
  }
}

function pathContains(parent, child) {
  let p;
  let c;
  try {
    p = fs.realpathSync(parent);
  } catch (_) {
    p = path.resolve(parent);
  }
  try {
    c = fs.realpathSync(child);
  } catch (_) {
    c = path.resolve(child);
  }
  return c === p || c.startsWith(p + path.sep);
}

const WORKDIR_MODES = new Set(['fresh', 'worktree', 'project']);

function gitOut(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 15000 });
  return r.status === 0 ? String(r.stdout || '').trim() : null;
}

function normalizeWorkdir(raw, anchor) {
  if (raw == null) return { ok: true, value: { mode: 'fresh' } };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'workdir must be an object like { "mode": "worktree" }' };
  }
  const mode = raw.mode == null ? 'fresh' : String(raw.mode).trim().toLowerCase();
  if (!WORKDIR_MODES.has(mode)) {
    return {
      ok: false,
      error: `workdir.mode must be "fresh", "worktree" or "project" (got "${String(raw.mode)}")`,
    };
  }
  if (mode === 'fresh' || mode === 'project') {
    for (const key of ['base', 'path', 'branch']) {
      if (raw[key] != null) {
        return { ok: false, error: `workdir.${key} only applies to workdir.mode "worktree"` };
      }
    }
    return { ok: true, value: { mode } };
  }
  const value = { mode, base: 'origin/main', path: null, branch: null };
  for (const key of ['base', 'branch']) {
    if (raw[key] == null) continue;
    const v = typeof raw[key] === 'string' ? raw[key].trim() : '';
    if (!v || v.startsWith('-') || /\s/.test(v)) {
      return { ok: false, error: `workdir.${key} must be a git ref name (no spaces, not starting with "-")` };
    }
    value[key] = v;
  }
  if (raw.path != null) {
    const p = typeof raw.path === 'string' ? raw.path.trim() : '';
    if (!p) return { ok: false, error: 'workdir.path must be a non-empty string' };
    const expanded = expandUserPath(p);
    value.path = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(anchor, expanded);
  }
  return { ok: true, value };
}

function defaultWorktreeBranch() {
  return `aflt-self-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}`;
}

function worktreeAddCommand(wd, target) {
  const branch = wd.branch || '<branch>';
  return `git worktree add -b ${branch} ${target} ${wd.base || 'origin/main'}`;
}

/**
 * workdir.mode "worktree": the cwd may be a non-empty clean checkout (ideally a
 * linked git worktree) as long as it is not the running aflt package root.
 */
function inspectWorktreeWorkdir(abs, wd) {
  const problems = [];
  const pkgRoot = path.resolve(__dirname, '..');
  const hint = worktreeAddCommand(wd, abs);
  let git = false;
  let clean = false;
  let linked = false;
  const inside = gitOut(abs, ['rev-parse', '--is-inside-work-tree']);
  git = inside === 'true';
  if (!git) {
    problems.push(
      `cwd ${abs} is not a git repository or worktree. Create one with \`${hint}\` (run from the repo to improve)`
    );
  } else {
    const status = gitOut(abs, ['status', '--porcelain']);
    clean = status === '';
    if (!clean) problems.push(`cwd git working tree is not clean: ${abs}. Commit or stash first, or use a fresh worktree (\`${hint}\`)`);
    const gitDir = gitOut(abs, ['rev-parse', '--path-format=absolute', '--git-dir']);
    const common = gitOut(abs, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    linked = Boolean(gitDir && common && path.resolve(gitDir) !== path.resolve(common));
  }
  let real;
  let realPkg;
  try {
    real = fs.realpathSync(abs);
  } catch (_) {
    real = abs;
  }
  try {
    realPkg = fs.realpathSync(pkgRoot);
  } catch (_) {
    realPkg = pkgRoot;
  }
  if (real === realPkg) {
    problems.push(
      `cwd is the running aflt checkout (${realPkg}); run the loop in a separate worktree: \`${hint}\``
    );
  } else if (real.startsWith(realPkg + path.sep)) {
    problems.push(`cwd is inside the running aflt checkout (${realPkg}): ${abs}`);
  }
  return { problems, git, clean, linked };
}

/**
 * workdir.mode "project" (written by `aflt loop init`): the cwd is the
 * project's own repo. It may be non-empty and may hold the definition
 * (.agentfleet/loop.json), but must be a clean git repo (commit the docs and
 * the loop first, so each phase's commit holds only that phase's work) and
 * not the aflt checkout.
 */
function inspectProjectWorkdir(abs) {
  const problems = [];
  const git = gitOut(abs, ['rev-parse', '--is-inside-work-tree']) === 'true';
  let clean = false;
  if (!git) {
    problems.push(`cwd ${abs} is not a git repository. Run \`git init\` in it (aflt loops commit each passed phase)`);
  } else {
    clean = gitOut(abs, ['status', '--porcelain']) === '';
    if (!clean) {
      problems.push(
        `cwd git working tree is not clean: ${abs}. Commit the project docs and the loop first: git add -A && git commit -m "Add aflt loop"`
      );
    }
  }
  const pkgRoot = path.resolve(__dirname, '..');
  if (pathContains(abs, pkgRoot) || pathContains(pkgRoot, abs)) {
    problems.push(`cwd contains or is inside the aflt checkout: ${abs}`);
  }
  return { ok: problems.length === 0, problems, cwd: abs, mode: 'project', git, clean };
}

/**
 * A loop cwd must be a clean, empty git repo that is not the aflt checkout
 * and does not contain the definition file. Problems are reasons to refuse.
 * With opts.workdir.mode "worktree" see inspectWorktreeWorkdir.
 */
function inspectLoopWorkdir(cwd, opts = {}) {
  const abs = path.resolve(String(cwd || ''));
  if (opts.workdir && opts.workdir.mode === 'project') {
    return inspectProjectWorkdir(abs);
  }
  if (opts.workdir && opts.workdir.mode === 'worktree') {
    const wt = inspectWorktreeWorkdir(abs, opts.workdir);
    return {
      ok: wt.problems.length === 0,
      problems: wt.problems,
      cwd: abs,
      mode: 'worktree',
      git: wt.git,
      clean: wt.clean,
      linkedWorktree: wt.linked,
      base: opts.workdir.base,
      branch: opts.workdir.branch || null,
    };
  }
  const problems = [];
  let git = false;
  let clean = false;
  let empty = false;
  const inside = spawnSync('git', ['-C', abs, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    timeout: 15000,
  });
  git = inside.status === 0 && String(inside.stdout || '').trim() === 'true';
  if (!git) {
    problems.push(
      `cwd ${abs} is not a git repository. Run \`git init\` in it (aflt loops commit each passed phase), or pass --allow-existing`
    );
  } else {
    const status = spawnSync('git', ['-C', abs, 'status', '--porcelain'], {
      encoding: 'utf8',
      timeout: 15000,
    });
    clean = status.status === 0 && String(status.stdout || '').trim() === '';
    if (!clean) problems.push(`cwd git working tree is not clean: ${abs}`);
    const head = spawnSync('git', ['-C', abs, 'rev-parse', '--verify', 'HEAD'], {
      encoding: 'utf8',
      timeout: 15000,
    });
    let extra = false;
    try {
      extra = fs.readdirSync(abs).some((name) => name !== '.git');
    } catch (_) {
      extra = true;
    }
    empty = head.status !== 0 && !extra;
    if (!empty) problems.push(`cwd is not an empty dedicated git repository: ${abs}`);
  }

  const pkgRoot = path.resolve(__dirname, '..');
  if (pathContains(abs, pkgRoot) || pathContains(pkgRoot, abs)) {
    problems.push(`cwd contains or is inside the aflt checkout: ${abs}`);
  }
  if (opts.definitionPath && pathContains(abs, opts.definitionPath)) {
    problems.push(`cwd contains the loop definition (${path.resolve(String(opts.definitionPath))})`);
  }

  const seen = new Set();
  const unique = [];
  for (const problem of problems) {
    if (seen.has(problem)) continue;
    seen.add(problem);
    unique.push(problem);
  }
  return { ok: unique.length === 0, problems: unique, cwd: abs, mode: 'fresh', git, clean, empty };
}

/**
 * skip: hermetic tests, or resume of an existing loop.
 * allow: --allow-existing (warn, do not refuse).
 * enforce: refuse a bad cwd on run; dry-run reports the same problems.
 */
function workdirPolicy(opts, state) {
  const env = (opts && opts.env) || process.env;
  if (opts && opts.allowExisting) return 'allow';
  const hermetic =
    (env && env.AGENTFLEET_TEST_HERMETIC === '1') ||
    process.env.AGENTFLEET_TEST_HERMETIC === '1';
  if (hermetic && !(opts && opts.checkWorkdir === true)) {
    return 'skip';
  }
  if (
    opts &&
    !opts.dryRun &&
    state &&
    !opts.fresh &&
    (['running', 'paused', 'waiting', 'needs_human', 'completed', 'failed', 'stopped'].includes(
      state.status
    ) ||
      loopHasProgress(state))
  ) {
    return 'skip';
  }
  return 'enforce';
}

/** True once a loop has run or approved anything (e.g. `pending` after `loop approve`). */
function loopHasProgress(state) {
  if (!state) return false;
  if (Number(state.runsUsed) > 0 || Number(state.phaseIndex) > 0) return true;
  return Object.values(state.phases || {}).some(
    (ps) => ps && (ps.gateApproved || (ps.status && ps.status !== 'pending'))
  );
}

function permissionSummary(phases) {
  const flags = (phases || []).map((p) => (p && p.force === true ? 'force' : 'restricted'));
  if (!flags.length) return 'restricted';
  const set = new Set(flags);
  if (set.size === 1) return [...set][0];
  return 'mixed';
}

/**
 * Print warnings (objects or text) to stderr, each distinct one once per
 * command. `opts.quiet` prints nothing: the caller shows the result's warnings.
 */
function warnStderr(lines, opts = {}) {
  printWarnings(lines, { quiet: Boolean(opts && opts.quiet) });
}

/** Where `git worktree add` would run: the repo that holds the definition file. */
function planWorktreeCreate(definition, opts) {
  const wd = definition.workdir;
  const branch = wd.branch || defaultWorktreeBranch();
  const command = worktreeAddCommand({ ...wd, branch }, wd.path);
  const defDir = opts && opts.definitionPath ? path.dirname(path.resolve(opts.definitionPath)) : null;
  const repo = defDir ? gitOut(defDir, ['rev-parse', '--show-toplevel']) : null;
  return { repo, branch, base: wd.base, path: wd.path, command };
}

function createWorktree(plan) {
  if (!plan.repo) {
    return {
      ok: false,
      error: `cannot create worktree: the definition file is not inside a git repository. Run \`${plan.command}\` from the repo to improve`,
    };
  }
  const r = spawnSync('git', ['-C', plan.repo, 'worktree', 'add', '-b', plan.branch, plan.path, plan.base], {
    encoding: 'utf8',
    timeout: 60000,
  });
  if (r.status !== 0) {
    const detail = String(r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ');
    return { ok: false, error: `git worktree add failed: ${detail}` };
  }
  return { ok: true };
}

function applyWorkdirGate(definition, opts, state) {
  const policy = workdirPolicy(opts, state);
  if (policy === 'skip') return { ok: true, skipped: true, warnings: [] };
  const wd = definition.workdir || { mode: 'fresh' };
  const worktreeMode = wd.mode === 'worktree';
  let created = null;
  if (worktreeMode && wd.path && !fs.existsSync(definition.cwd)) {
    const plan = planWorktreeCreate(definition, opts);
    if (opts && opts.createWorktree && !opts.dryRun) {
      const made = createWorktree(plan);
      if (!made.ok) {
        warnStderr([made.error]);
        return { ok: false, errors: [made.error], error: made.error, warnings: [] };
      }
      created = plan.command;
    } else if (opts && opts.createWorktree) {
      created = `would run: ${plan.command}`;
    } else {
      const msg = `workdir.path does not exist: ${definition.cwd}. Create it with \`${plan.command}\` (or pass --create-worktree)`;
      warnStderr([msg]);
      return {
        ok: false,
        errors: [msg],
        error: msg,
        warnings: [],
        workdir: { ok: false, problems: [msg], cwd: definition.cwd, mode: 'worktree', git: false, createCommand: plan.command },
      };
    }
  }
  const inspection =
    created && created.startsWith('would run:')
      ? { ok: true, problems: [], cwd: definition.cwd, mode: 'worktree', git: false, clean: false, linkedWorktree: false, base: wd.base, branch: wd.branch || null }
      : inspectLoopWorkdir(definition.cwd, {
          definitionPath: opts && opts.definitionPath,
          workdir: wd,
        });
  if (created) inspection.created = created;
  if (policy === 'allow') {
    const warnings = inspection.problems.map(
      (p) =>
        `continuing because --allow-existing: ${p.replace(/, or pass --allow-existing$/, '')}`
    );
    warnStderr(warnings);
    return { ok: true, warnings, workdir: { ...inspection, allowed: true } };
  }
  if (inspection.ok) return { ok: true, warnings: [], workdir: inspection };
  const warnings = ['loop run refuses this folder unless you pass --allow-existing'];
  if (worktreeMode) warnings[0] = 'loop run refuses this worktree unless you pass --allow-existing';
  warnStderr(inspection.problems);
  warnStderr(warnings);
  return {
    ok: false,
    errors: inspection.problems,
    warnings,
    error: inspection.problems.join('; '),
    workdir: inspection,
  };
}

function loopsRoot(opts) {
  return path.join(resolveFleetHome(opts), 'loops');
}

function safeLoopName(name) {
  const s = slugify(String(name || '').trim());
  if (!s || s === 'session') {
    const err = new Error('loop name is required');
    err.code = 'LOOP_NAME';
    throw err;
  }
  return s;
}

function loopDir(name, opts) {
  return path.join(loopsRoot(opts), safeLoopName(name));
}

function statePath(name, opts) {
  return path.join(loopDir(name, opts), 'state.json');
}

function lockPath(name, opts) {
  return path.join(loopDir(name, opts), 'runner.lock');
}

function definitionSnapshotPath(name, opts) {
  return path.join(loopDir(name, opts), 'definition.json');
}

const ACTIVITY_FILENAME = 'activity.json';
/** Default idle limit for an engine run: no output and no file change for 15 minutes. */
const DEFAULT_IDLE_TIMEOUT_SEC = 900;

function activityPath(name, opts) {
  return path.join(loopDir(name, opts), ACTIVITY_FILENAME);
}

/** Parse an idleTimeoutSec value: null when unset, integer >= 0 (0 = off), or { error }. */
function parseIdleTimeoutSec(value, label) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return { error: `${label}: idleTimeoutSec must be a number of seconds >= 0 (0 turns it off)` };
  }
  return Math.floor(n);
}

/**
 * Idle limit (seconds) for one engine run:
 * phase > definition.idleTimeoutSec > definition.budget.idleTimeoutSec >
 * AFLT_LOOP_IDLE_TIMEOUT_SEC > config.json loop.idleTimeoutSec > 900.
 * 0 turns it off.
 */
function resolveIdleTimeoutSec(phase, definition, env = process.env) {
  if (phase && Number.isInteger(phase.idleTimeoutSec)) return phase.idleTimeoutSec;
  if (definition && Number.isInteger(definition.idleTimeoutSec)) return definition.idleTimeoutSec;
  const budgetIdle =
    definition &&
    definition.budget &&
    Number.isInteger(definition.budget.idleTimeoutSec)
      ? definition.budget.idleTimeoutSec
      : null;
  if (Number.isInteger(budgetIdle)) return budgetIdle;
  const fromEnv = parseIdleTimeoutSec(env && env.AFLT_LOOP_IDLE_TIMEOUT_SEC, 'AFLT_LOOP_IDLE_TIMEOUT_SEC');
  if (Number.isInteger(fromEnv)) return fromEnv;
  try {
    const data = config.load();
    const loopCfg =
      data && data.loop && typeof data.loop === 'object' && !Array.isArray(data.loop)
        ? data.loop
        : {};
    const fromCfg = parseIdleTimeoutSec(loopCfg.idleTimeoutSec, 'config.loop.idleTimeoutSec');
    if (Number.isInteger(fromCfg)) return fromCfg;
  } catch (_) {
    /* ignore */
  }
  return DEFAULT_IDLE_TIMEOUT_SEC;
}

/**
 * Newest mtime (ms) under a work folder, skipping .git and node_modules and
 * capped so a big tree stays cheap. Used as the engine's file-activity signal.
 */
function newestMtimeMs(root, opts = {}) {
  const maxEntries = opts.maxEntries || 5000;
  const maxDepth = opts.maxDepth || 6;
  let newest = 0;
  let seen = 0;
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length && seen < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const ent of entries) {
      if (++seen > maxEntries) break;
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      let st;
      try {
        st = fs.lstatSync(full);
      } catch (_) {
        continue;
      }
      if (st.mtimeMs > newest) newest = st.mtimeMs;
      if (ent.isDirectory() && depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
    }
  }
  return newest || null;
}

/**
 * Record the last sign of progress for a loop (best effort). Besides the
 * latest sign (`at`, `source`), keeps when the current engine run started
 * (`runStartedAt`, source "start") and its last engine output
 * (`lastOutputAt`, source "output"); both reset when a new run starts.
 */
function recordLoopActivity(name, info = {}, opts) {
  if (!name) return false;
  try {
    const file = activityPath(name, opts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const at = info.at ? new Date(info.at).toISOString() : nowIso();
    const source = info.source || null;
    const phaseId = info.phaseId || null;
    const prev = readLoopActivity(name, opts) || {};
    const samePhase = prev.phaseId === phaseId;
    const rec = { at, source, phaseId };
    if (source === 'start') rec.runStartedAt = at;
    else if (samePhase && prev.runStartedAt) rec.runStartedAt = prev.runStartedAt;
    if (source === 'output') rec.lastOutputAt = at;
    else if (source !== 'start' && samePhase && prev.lastOutputAt) rec.lastOutputAt = prev.lastOutputAt;
    fs.writeFileSync(file, JSON.stringify(rec, null, 2) + '\n');
    return true;
  } catch (_) {
    return false;
  }
}

function readLoopActivity(name, opts) {
  try {
    const data = JSON.parse(fs.readFileSync(activityPath(name, opts), 'utf8'));
    return data && data.at ? data : null;
  } catch (_) {
    return null;
  }
}

/** Latest of the activity file and the state's updatedAt. */
function lastActivityOf(state, opts) {
  if (!state) return { at: null, source: null };
  const act = state.name ? readLoopActivity(state.name, opts) : null;
  const upd = state.updatedAt ? Date.parse(state.updatedAt) : NaN;
  const actMs = act ? Date.parse(act.at) : NaN;
  if (Number.isFinite(actMs) && (!Number.isFinite(upd) || actMs >= upd)) {
    return { at: new Date(actMs).toISOString(), source: act.source || 'engine' };
  }
  return { at: Number.isFinite(upd) ? new Date(upd).toISOString() : null, source: Number.isFinite(upd) ? 'state' : null };
}

/**
 * Last engine output of the step running now (a run or fix of the current
 * phase): `{ at, source, phaseId, sessionId, quietAfterMs }`, or null when no
 * engine is working. `source` is "output" (the activity record's last output
 * or the newest Cursor stream file of this run) or "start" when the engine has
 * printed nothing since it started.
 */
function lastOutputOf(state, opts) {
  if (!state || state.status !== 'running' || !state.phaseId) return null;
  if (state.step !== 'run' && state.step !== 'fix') return null;
  const phaseId = state.phaseId;
  const ps = state.phases && state.phases[phaseId];
  const act = state.name ? readLoopActivity(state.name, opts) : null;
  const same = Boolean(act && act.phaseId === phaseId);
  const startMs = same && act.runStartedAt ? Date.parse(act.runStartedAt) : NaN;
  let best = null;
  let source = null;
  const consider = (ms, src) => {
    if (!Number.isFinite(ms) || ms <= 0) return;
    if (best == null || ms > best) {
      best = ms;
      source = src;
    }
  };
  if (same && act.lastOutputAt) consider(Date.parse(act.lastOutputAt), 'output');
  if (ps && ps.sessionId) {
    const dir = path.join(resolveFleetHome(opts), 'runs', String(ps.sessionId), 'engine');
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => /^cursor-.*\.stream\.jsonl$/.test(f));
    } catch (_) {
      files = [];
    }
    for (const f of files) {
      let mtime = NaN;
      try {
        mtime = fs.statSync(path.join(dir, f)).mtimeMs;
      } catch (_) {
        continue;
      }
      if (!Number.isFinite(startMs) || mtime >= startMs) consider(mtime, 'output');
    }
  }
  if (best == null && Number.isFinite(startMs)) consider(startMs, 'start');
  if (best == null) return null;
  const calls = ps && ps.sessionId ? sessionCallCount(path.join(resolveFleetHome(opts), 'runs', String(ps.sessionId))) : null;
  return {
    at: new Date(best).toISOString(),
    source,
    phaseId,
    sessionId: (ps && ps.sessionId) || null,
    calls,
    quietAfterMs: require('./loop-status-words').QUIET_AFTER_MS,
  };
}

/** Adds the shared words ("last output 2 min ago") to a lastOutputOf result. */
function withLastOutputText(lastOutput, nowMs) {
  if (!lastOutput) return null;
  const text = require('./loop-status-words').lastOutputWords(lastOutput, nowMs != null ? nowMs : Date.now());
  return { ...lastOutput, text };
}

const _callCountCache = new Map();

/** Model calls recorded so far in a session's calls.jsonl (null when none). Cached on size + mtime. */
function sessionCallCount(runDirPath) {
  const file = path.join(runDirPath, 'calls.jsonl');
  let st;
  try {
    st = fs.statSync(file);
  } catch (_) {
    return null;
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = _callCountCache.get(file);
  if (hit && hit.sig === sig) return hit.value;
  let value = null;
  try {
    value = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().startsWith('{')).length;
  } catch (_) {
    value = null;
  }
  _callCountCache.set(file, { sig, value });
  return value;
}

/**
 * Improve round view: the planned phase running now, or the last one that ran.
 * { current, last, number, total } or null when the loop has no planned phases.
 */
function improveRoundOf(state) {
  const phases = (state && state.definition && state.definition.phases) || [];
  const planned = phases.filter((p) => p && p.planned);
  if (!planned.length) return null;
  const cur = phases[state.phaseIndex];
  if (cur && cur.planned) {
    return { current: cur.id, last: cur.id, number: planned.indexOf(cur) + 1, total: planned.length };
  }
  let last = null;
  for (const p of planned) {
    const ps = state.phases && state.phases[p.id];
    if (ps && ps.status && ps.status !== 'pending') last = p;
  }
  if (!last) return { current: null, last: null, number: 0, total: planned.length };
  return { current: null, last: last.id, number: planned.indexOf(last) + 1, total: planned.length };
}

/** Absolute path the plan-next agent must write JSON to. */
function planNextOutputPath(name, opts) {
  return path.join(loopDir(name, opts), PLAN_NEXT_FILENAME);
}

function needsHumanPath(name, opts) {
  return path.join(loopDir(name, opts), NEEDS_HUMAN_FILENAME);
}

const NEEDS_HUMAN_RESOLVED_RE = /^needs-human\.resolved-(.+?)(?:-(\d+))?\.json$/;
const NEEDS_HUMAN_RESOLVED_KEEP = 5;

/** True when needs-human.json exists but the loop is no longer needs_human. */
function needsHumanFileIsStale(state, opts) {
  if (!state || !state.name || state.status === 'needs_human') return false;
  try {
    return fs.existsSync(needsHumanPath(state.name, opts));
  } catch (_) {
    return false;
  }
}

/**
 * The loop left needs_human: stamp resolvedAt / resolvedStatus / resolvedBy
 * into needs-human.json and rename it to needs-human.resolved-<ts>.json, so a
 * check for the file's existence sees nothing. Keeps the newest (by filename)
 * NEEDS_HUMAN_RESOLVED_KEEP resolved files. No file is a no-op; never throws.
 * @param {{ status?: string, resolvedBy?: string }} info
 */
function resolveNeedsHumanFile(name, info = {}, opts) {
  try {
    const file = needsHumanPath(name, opts);
    if (!fs.existsSync(file)) return { ok: true, resolved: false };
    const dir = path.dirname(file);
    const raw = fs.readFileSync(file, 'utf8');
    let data;
    try {
      data = JSON.parse(raw);
    } catch (_) {
      data = null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = { raw: raw.slice(0, 20000) };
    const at = nowIso();
    data.resolvedAt = at;
    data.resolvedStatus = info.status || null;
    data.resolvedBy = info.resolvedBy || null;
    atomicWriteJson(file, data);
    const stamp = at.replace(/[-:.]/g, '');
    // A clash takes a suffix above every existing one for this stamp, so a pruned
    // lower name is never reused and the newest file always sorts newest.
    let maxSeq = 0;
    for (const f of fs.readdirSync(dir)) {
      const m = NEEDS_HUMAN_RESOLVED_RE.exec(f);
      if (m && m[1] === stamp) maxSeq = Math.max(maxSeq, m[2] ? Number(m[2]) : 1);
    }
    let target = path.join(
      dir,
      maxSeq ? `needs-human.resolved-${stamp}-${maxSeq + 1}.json` : `needs-human.resolved-${stamp}.json`
    );
    for (let n = maxSeq + 2; fs.existsSync(target); n++) {
      target = path.join(dir, `needs-human.resolved-${stamp}-${n}.json`);
    }
    fs.renameSync(file, target);
    pruneResolvedNeedsHumanFiles(dir);
    return { ok: true, resolved: true, path: target };
  } catch (err) {
    try {
      process.stderr.write(
        `WARNING: loop ${name}: could not resolve needs-human.json: ${err && err.message ? err.message : err}\n`
      );
    } catch (_) {
      /* ignore */
    }
    return { ok: false, resolved: false, error: err && err.message ? err.message : String(err) };
  }
}

function pruneResolvedNeedsHumanFiles(dir) {
  const files = [];
  for (const f of fs.readdirSync(dir)) {
    const m = NEEDS_HUMAN_RESOLVED_RE.exec(f);
    if (!m) continue;
    const full = path.join(dir, f);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(full).mtimeMs;
    } catch (_) {
      /* ignore */
    }
    files.push({ full, mtimeMs, stamp: m[1], seq: m[2] ? Number(m[2]) : 1 });
  }
  // Newest by name: the stamp sorts by time and the clash suffix by write order.
  // Several files can share one mtime tick, so mtime only breaks a full name tie.
  files.sort(
    (a, b) =>
      (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0) ||
      b.seq - a.seq ||
      b.mtimeMs - a.mtimeMs
  );
  for (const f of files.slice(NEEDS_HUMAN_RESOLVED_KEEP)) {
    try {
      fs.unlinkSync(f.full);
    } catch (_) {
      /* ignore */
    }
  }
}

function ensureLoopDir(name, opts) {
  const dir = loopDir(name, opts);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
  );
  const body = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function isPidAlive(pid) {
  if (pid == null || !Number.isFinite(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    // EPERM: process exists but we cannot signal it — treat as alive.
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * Whether a runner.lock still represents a live runner on this host.
 * Other-host locks are treated as live (we cannot probe their pid); same-host
 * dead pids are not live. Missing/invalid locks are not live.
 */
function lockIsLive(lock) {
  if (!lock || lock.pid == null || !Number.isFinite(Number(lock.pid)) || Number(lock.pid) <= 0) {
    return false;
  }
  if (lock.host && lock.host !== os.hostname()) return true;
  return isPidAlive(lock.pid);
}

/** Same-host lock whose pid is gone (or unreadable as dead). */
function lockIsDeadOnThisHost(lock) {
  if (!lock || lock.pid == null || !Number.isFinite(Number(lock.pid)) || Number(lock.pid) <= 0) {
    return false;
  }
  if (lock.host && lock.host !== os.hostname()) return false;
  return !isPidAlive(lock.pid);
}

const RUNNER_DEAD_REASON = 'runner-dead';
const RUNNER_DEAD_MAX_RESUMES = 3;
const RUNNER_DEAD_BASE_BACKOFF_SEC = 5;
const RUNNER_DEAD_MAX_BACKOFF_SEC = 300;
/** Auto-resume only when last activity is newer than this (default 2h). */
const RUNNER_DEAD_AUTO_RESUME_MAX_AGE_MS = 2 * 60 * 60 * 1000;

function runnerRecoveryBackoffSec(count) {
  const n = Math.max(1, Number(count) || 1);
  const sec = RUNNER_DEAD_BASE_BACKOFF_SEC * Math.pow(2, n - 1);
  return Math.min(RUNNER_DEAD_MAX_BACKOFF_SEC, sec);
}

function runnerDeadAutoResumeMaxAgeMs(opts = {}) {
  if (opts.runnerDeadMaxAgeMs != null && Number.isFinite(Number(opts.runnerDeadMaxAgeMs))) {
    return Math.max(0, Number(opts.runnerDeadMaxAgeMs));
  }
  const env = (opts && opts.env) || process.env;
  if (env && env.AFLT_RUNNER_DEAD_MAX_AGE_MS != null && String(env.AFLT_RUNNER_DEAD_MAX_AGE_MS).trim()) {
    const n = Number(env.AFLT_RUNNER_DEAD_MAX_AGE_MS);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  if (env && env.AFLT_RUNNER_DEAD_MAX_AGE_SEC != null && String(env.AFLT_RUNNER_DEAD_MAX_AGE_SEC).trim()) {
    const n = Number(env.AFLT_RUNNER_DEAD_MAX_AGE_SEC);
    if (Number.isFinite(n) && n >= 0) return n * 1000;
  }
  return RUNNER_DEAD_AUTO_RESUME_MAX_AGE_MS;
}

/** Latest activity ms from state.updatedAt, activity file, or runner.lock `at`. */
function runnerDeadLastActivityMs(state, lock) {
  const times = [];
  const act = lastActivityOf(state);
  if (act && act.at) {
    const ms = Date.parse(act.at);
    if (Number.isFinite(ms)) times.push(ms);
  }
  if (state && state.updatedAt) {
    const ms = Date.parse(state.updatedAt);
    if (Number.isFinite(ms)) times.push(ms);
  }
  if (lock && lock.at) {
    const ms = Date.parse(lock.at);
    if (Number.isFinite(ms)) times.push(ms);
  }
  // Prefer recorded lock.at; only fall back to mtime when the lock has no at.
  if ((!lock || !lock.at) && lock && lock.path) {
    try {
      times.push(fs.statSync(lock.path).mtimeMs);
    } catch (_) {
      /* ignore */
    }
  }
  if (!times.length) return null;
  return Math.max(...times);
}

/**
 * Detect a dead runner.lock on this host while the loop still looks running.
 * Marks the loop stalled (reason runner-dead), emits history + notify, records
 * retry/backoff in state.runnerRecovery, and clears the stale lock when under
 * the auto-resume limit. Auto-resume only when last activity is recent
 * (default 2h). After the limit, leaves the loop stalled/failed and stops
 * auto-resume.
 *
 * @returns {null|{ recovered: boolean, exhausted?: boolean, tooOld?: boolean, state: object }}
 */
function reconcileDeadRunner(name, opts = {}) {
  const pathOpts = opts && opts.env ? { env: opts.env } : opts;
  const safe = safeLoopName(name);
  const state = loadState(safe, pathOpts);
  if (!state || !state.active) return null;
  if (
    TERMINAL_STATUSES.has(state.status) ||
    state.status === 'paused' ||
    state.status === 'waiting' ||
    state.status === 'needs_human'
  ) {
    return null;
  }
  if (state.status !== 'running' && state.status !== 'pending') return null;

  const lock = readLockInfo(safe, pathOpts);
  // Dead same-host lock, or status=running with no lock at all (runner vanished).
  const deadLock = lockIsDeadOnThisHost(lock);
  const missingWhileRunning = !lock && state.status === 'running';
  if (!deadLock && !missingWhileRunning) return null;

  const phaseId = state.phaseId || null;
  let recovery =
    state.runnerRecovery && typeof state.runnerRecovery === 'object'
      ? { ...state.runnerRecovery }
      : null;
  if (!recovery || recovery.phaseId !== phaseId || recovery.reason !== RUNNER_DEAD_REASON) {
    recovery = {
      reason: RUNNER_DEAD_REASON,
      phaseId,
      count: 0,
      lastDeadAt: null,
      nextRetryAt: null,
      backoffSec: RUNNER_DEAD_BASE_BACKOFF_SEC,
      exhausted: false,
      autoResume: true,
      tooOld: false,
    };
  }
  if (recovery.exhausted) {
    return { recovered: false, exhausted: true, state };
  }
  // Already notified for a too-old dead runner — do not re-notify or auto-resume.
  if (recovery.tooOld && recovery.autoResume === false) {
    return { recovered: false, tooOld: true, state };
  }

  // Avoid double-counting within the same backoff window after we already recorded.
  if (
    recovery.lastDeadAt &&
    recovery.nextRetryAt &&
    Date.now() < Date.parse(recovery.nextRetryAt) &&
    recovery.count > 0
  ) {
    return { recovered: false, waiting: true, state };
  }

  const maxAgeMs = runnerDeadAutoResumeMaxAgeMs(opts);
  const lastActMs = runnerDeadLastActivityMs(state, lock);
  const tooOld =
    maxAgeMs > 0 && lastActMs != null && Date.now() - lastActMs > maxAgeMs;

  if (tooOld) {
    recovery.tooOld = true;
    recovery.autoResume = false;
    recovery.lastDeadAt = nowIso();
    recovery.reason = RUNNER_DEAD_REASON;
    recovery.phaseId = phaseId;
    const stallSummary =
      `loop ${safe}: stalled — runner process dead` +
      (lock && lock.pid ? ` (pid ${lock.pid})` : '') +
      `; last activity too old for auto-resume (>${Math.round(maxAgeMs / 1000)}s)`;
    if (phaseId) {
      if (!state.phases || typeof state.phases !== 'object') state.phases = {};
      if (!state.phases[phaseId] || typeof state.phases[phaseId] !== 'object') {
        state.phases[phaseId] = {};
      }
      state.phases[phaseId].lastStall = {
        at: recovery.lastDeadAt,
        reason: RUNNER_DEAD_REASON,
        attempt: state.attempt || null,
        summary: stallSummary,
        deadPid: lock && lock.pid != null ? lock.pid : null,
        tooOld: true,
      };
    }
    appendHistory(state, {
      event: 'loop.phase.stalled',
      phaseId,
      attempt: state.attempt,
      summary: stallSummary,
      reason: RUNNER_DEAD_REASON,
      deadPid: lock && lock.pid != null ? lock.pid : null,
      tooOld: true,
      autoResume: false,
    });
    state.runnerRecovery = recovery;
    state.lastError = stallSummary;
    saveState(state, pathOpts);
    try {
      recordMemoryTransition(
        state,
        {
          event: 'loop.phase.stalled',
          phaseId,
          attempt: state.attempt,
          summary: stallSummary,
          writeNote: false,
        },
        pathOpts
      );
    } catch (_) {
      /* ignore */
    }
    Promise.resolve()
      .then(() =>
        emitLoopNotify(notify.EVENTS.LOOP_PHASE_STALLED, state, {
          phaseId,
          attempt: state.attempt,
          summary: stallSummary,
          reason: RUNNER_DEAD_REASON,
          exitStatus: 124,
          env: pathOpts && pathOpts.env,
        })
      )
      .catch(() => {});
    if (lock && lock.path) {
      try {
        tryBreakStaleLock(lock.path, { staleMs: 0 });
      } catch (_) {
        /* ignore */
      }
    }
    return { recovered: false, tooOld: true, state };
  }

  recovery.count = (Number(recovery.count) || 0) + 1;
  recovery.lastDeadAt = nowIso();
  recovery.backoffSec = runnerRecoveryBackoffSec(recovery.count);
  // First detection resumes immediately; later deaths back off.
  recovery.nextRetryAt =
    recovery.count <= 1
      ? new Date(Date.now() - 1).toISOString()
      : new Date(Date.now() + recovery.backoffSec * 1000).toISOString();
  recovery.reason = RUNNER_DEAD_REASON;
  recovery.phaseId = phaseId;
  recovery.autoResume = true;
  recovery.tooOld = false;

  const stallSummary =
    `loop ${safe}: stalled — runner process dead` +
    (lock && lock.pid ? ` (pid ${lock.pid})` : '') +
    `; auto-resume ${recovery.count}/${RUNNER_DEAD_MAX_RESUMES}`;

  if (phaseId) {
    if (!state.phases || typeof state.phases !== 'object') state.phases = {};
    if (!state.phases[phaseId] || typeof state.phases[phaseId] !== 'object') {
      state.phases[phaseId] = {};
    }
    state.phases[phaseId].lastStall = {
      at: recovery.lastDeadAt,
      reason: RUNNER_DEAD_REASON,
      attempt: state.attempt || null,
      summary: stallSummary,
      deadPid: lock && lock.pid != null ? lock.pid : null,
    };
  }

  appendHistory(state, {
    event: 'loop.phase.stalled',
    phaseId,
    attempt: state.attempt,
    summary: stallSummary,
    reason: RUNNER_DEAD_REASON,
    deadPid: lock && lock.pid != null ? lock.pid : null,
    resumeAttempt: recovery.count,
  });

  if (recovery.count > RUNNER_DEAD_MAX_RESUMES) {
    recovery.exhausted = true;
    state.runnerRecovery = recovery;
    state.status = 'failed';
    state.active = false;
    state.lastError = `${RUNNER_DEAD_REASON}: auto-resume limit (${RUNNER_DEAD_MAX_RESUMES}) exceeded`;
    state.schedulerBlockedAt = nowIso();
    appendHistory(state, {
      event: 'loop.scheduler.blocked',
      phaseId,
      attempt: state.attempt,
      summary: state.lastError,
      reason: RUNNER_DEAD_REASON,
    });
    saveState(state, pathOpts);
    try {
      recordMemoryTransition(
        state,
        {
          event: 'loop.phase.stalled',
          phaseId,
          attempt: state.attempt,
          summary: state.lastError,
          writeNote: false,
        },
        pathOpts
      );
    } catch (_) {
      /* ignore */
    }
    // Fire-and-forget notify; this path is sync.
    Promise.resolve()
      .then(() =>
        emitLoopNotify(notify.EVENTS.LOOP_PHASE_STALLED, state, {
          phaseId,
          attempt: state.attempt,
          summary: state.lastError,
          reason: RUNNER_DEAD_REASON,
          exitStatus: 1,
          env: pathOpts && pathOpts.env,
        })
      )
      .catch(() => {});
    if (lock && lock.path) {
      try {
        tryBreakStaleLock(lock.path, { staleMs: 0 });
      } catch (_) {
        /* ignore */
      }
    }
    return { recovered: false, exhausted: true, state };
  }

  state.runnerRecovery = recovery;
  // Re-queue so the next runner resumes it after backoff; clear the dead lock now.
  if (state.status === 'running') state.status = 'pending';
  saveState(state, pathOpts);
  try {
    recordMemoryTransition(
      state,
      {
        event: 'loop.phase.stalled',
        phaseId,
        attempt: state.attempt,
        summary: stallSummary,
        writeNote: false,
      },
      pathOpts
    );
  } catch (_) {
    /* ignore */
  }
  Promise.resolve()
    .then(() =>
      emitLoopNotify(notify.EVENTS.LOOP_PHASE_STALLED, state, {
        phaseId,
        attempt: state.attempt,
        summary: stallSummary,
        reason: RUNNER_DEAD_REASON,
        exitStatus: 124,
        env: pathOpts && pathOpts.env,
      })
    )
    .catch(() => {});

  if (lock && lock.path) {
    try {
      tryBreakStaleLock(lock.path, { staleMs: 0 });
    } catch (_) {
      /* ignore */
    }
  }
  return { recovered: true, exhausted: false, state };
}

function clearRunnerRecovery(state) {
  if (state && state.runnerRecovery) delete state.runnerRecovery;
}

function parseLockPayload(raw) {
  const lines = String(raw || '').split(/\n/);
  const pid = Number(String(lines[0] || '').trim());
  const host = String(lines[1] || '').trim() || null;
  const at = String(lines[2] || '').trim() || null;
  let meta = {};
  try {
    const m = JSON.parse(String(lines[3] || '').trim() || '{}');
    if (m && typeof m === 'object' && !Array.isArray(m)) meta = m;
  } catch (_) {
    meta = {};
  }
  const children = Array.isArray(meta.children)
    ? meta.children
        .map((c) => ({
          pid: Number(c && c.pid),
          pgid: Number(c && c.pgid),
          at: c && c.at ? String(c.at) : null,
        }))
        .filter(
          (c) =>
            (Number.isFinite(c.pid) && c.pid > 0) ||
            (Number.isFinite(c.pgid) && c.pgid > 0)
        )
    : [];
  return {
    pid: Number.isFinite(pid) && pid > 0 ? pid : null,
    host,
    at,
    children,
  };
}

function serializeLockPayload(data) {
  const payload = {
    children: Array.isArray(data.children) ? data.children : [],
  };
  return `${data.pid || ''}\n${data.host || ''}\n${data.at || ''}\n${JSON.stringify(payload)}\n`;
}

function readLockPayloadFile(lp) {
  try {
    if (!fs.existsSync(lp)) return null;
    return parseLockPayload(fs.readFileSync(lp, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeLockPayloadFile(lp, data) {
  try {
    fs.writeFileSync(lp, serializeLockPayload(data));
    return true;
  } catch (_) {
    return false;
  }
}

function reapRecordedRunnerChildren(lock, opts = {}) {
  if (!lock || !Array.isArray(lock.children) || !lock.children.length) return null;
  const isAlive = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : isPidAlive;
  const killPid =
    typeof opts.killPid === 'function'
      ? opts.killPid
      : (pid, signal) => {
          process.kill(pid, signal);
        };
  const killGroup =
    typeof opts.killGroup === 'function'
      ? opts.killGroup
      : (pgid, signal) => runlib.killProcessGroup(pgid, signal);

  const groups = new Set();
  const pids = new Set();
  for (const c of lock.children) {
    const pg = Number(c && c.pgid);
    const pid = Number(c && c.pid);
    if (Number.isFinite(pg) && pg > 0) groups.add(pg);
    else if (Number.isFinite(pid) && pid > 0) pids.add(pid);
  }

  const send = (fn, target, signal) => {
    try {
      fn(target, signal);
      return true;
    } catch (_) {
      return false;
    }
  };

  let groupSignals = 0;
  let pidSignals = 0;
  for (const pgid of groups) {
    if (send(killGroup, pgid, 'SIGTERM')) groupSignals++;
  }
  for (const pid of pids) {
    if (send(killPid, pid, 'SIGTERM')) pidSignals++;
  }

  for (const pgid of groups) {
    if (send(killGroup, pgid, 'SIGKILL')) groupSignals++;
  }
  for (const pid of pids) {
    if (isAlive(pid) && send(killPid, pid, 'SIGKILL')) pidSignals++;
  }

  return {
    groups: [...groups],
    pids: [...pids],
    groupSignals,
    pidSignals,
  };
}

function tryBreakStaleLock(lp, staleOrOpts = LOCK_STALE_MS) {
  const opts =
    staleOrOpts && typeof staleOrOpts === 'object'
      ? staleOrOpts
      : { staleMs: staleOrOpts };
  const staleMs =
    opts.staleMs != null && Number.isFinite(Number(opts.staleMs))
      ? Number(opts.staleMs)
      : LOCK_STALE_MS;
  let st;
  try {
    st = fs.statSync(lp);
  } catch (_) {
    return false;
  }
  let stale = Date.now() - st.mtimeMs > staleMs;
  let parsed = null;
  if (!stale) {
    parsed = readLockPayloadFile(lp);
    if (
      parsed &&
      parsed.host === os.hostname() &&
      Number.isFinite(parsed.pid) &&
      parsed.pid > 0 &&
      !isPidAlive(parsed.pid)
    ) {
      stale = true;
    }
  }
  if (!stale) return false;
  if (!parsed) parsed = readLockPayloadFile(lp);
  if (
    parsed &&
    parsed.host === os.hostname() &&
    Number.isFinite(parsed.pid) &&
    parsed.pid > 0 &&
    !isPidAlive(parsed.pid)
  ) {
    reapRecordedRunnerChildren(parsed, opts);
  }
  try {
    fs.unlinkSync(lp);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Exclusive runner lock. Returns lock path; throws err.code === 'LOOP_BUSY'.
 */
function acquireRunnerLock(name, { staleMs = LOCK_STALE_MS, env } = {}) {
  const pathOpts = env ? { env } : undefined;
  ensureLoopDir(name, pathOpts);
  const lp = lockPath(name, pathOpts);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lp, 'wx');
      try {
        const body = serializeLockPayload({
          pid: process.pid,
          host: os.hostname(),
          at: nowIso(),
          children: [],
        });
        fs.writeFileSync(fd, body);
      } finally {
        fs.closeSync(fd);
      }
      return lp;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      if (tryBreakStaleLock(lp, staleMs)) continue;
      const busy = new Error(`loop "${safeLoopName(name)}" is already running`);
      busy.code = 'LOOP_BUSY';
      throw busy;
    }
  }
  const busy = new Error(`loop "${safeLoopName(name)}" is already running`);
  busy.code = 'LOOP_BUSY';
  throw busy;
}

function releaseRunnerLock(nameOrPath, opts) {
  const lp =
    nameOrPath && String(nameOrPath).includes(path.sep)
      ? nameOrPath
      : lockPath(nameOrPath, opts);
  try {
    fs.unlinkSync(lp);
  } catch (_) {
    /* ignore */
  }
}

function readLockInfo(name, opts) {
  const lp = lockPath(name, opts);
  try {
    const parsed = readLockPayloadFile(lp);
    if (!parsed) return null;
    const pid = parsed.pid;
    const info = {
      path: lp,
      pid: Number.isFinite(pid) && pid > 0 ? pid : null,
      host: parsed.host || null,
      at: parsed.at || null,
      children: parsed.children || [],
    };
    info.alive = lockIsLive(info);
    return info;
  } catch (_) {
    return null;
  }
}

function recordLockChildProcess(nameOrPath, child) {
  const lp =
    nameOrPath && String(nameOrPath).includes(path.sep)
      ? nameOrPath
      : lockPath(nameOrPath);
  if (!child || (!child.pid && !child.pgid)) return false;
  const lock = readLockPayloadFile(lp);
  if (!lock) return false;
  if (lock.host !== os.hostname()) return false;
  if (lock.pid !== process.pid) return false;
  const next = {
    pid:
      child.pid != null && Number.isFinite(Number(child.pid)) && Number(child.pid) > 0
        ? Number(child.pid)
        : null,
    pgid:
      child.pgid != null && Number.isFinite(Number(child.pgid)) && Number(child.pgid) > 0
        ? Number(child.pgid)
        : null,
    at: nowIso(),
  };
  if (!next.pid && !next.pgid) return false;
  const key = `${next.pid || '-'}:${next.pgid || '-'}`;
  const existing = new Set(
    (lock.children || []).map((c) => `${Number(c.pid) || '-'}:${Number(c.pgid) || '-'}`)
  );
  if (!existing.has(key)) {
    lock.children = (lock.children || []).concat(next);
  }
  return writeLockPayloadFile(lp, lock);
}

function loadState(name, opts) {
  const home = resolveFleetHome(opts);
  return loadStateFromHome(home, safeLoopName(name));
}

function saveState(state, opts) {
  if (!state || !state.name) throw new Error('loop state requires name');
  state.updatedAt = nowIso();
  const home = resolveFleetHome(opts);
  atomicWriteJson(statePathForHome(home, state.name), state);
  return state;
}

/** Best-effort save after protected-path failure; never leaves the loop stuck running. */
function saveStateAfterProtectedFailure(state, opts = {}) {
  try {
    saveState(state, opts);
    return;
  } catch (_) {
    for (const ps of Object.values(state.phases || {})) {
      if (ps && ps.protectedViolationDiff) delete ps.protectedViolationDiff;
    }
    state.status = 'failed';
    state.active = false;
    if (!state.failedAt) state.failedAt = nowIso();
    state.lastError = protectedPaths.capProtectedFailureMessage(
      state.lastError || 'protected path violation',
      2000
    );
    try {
      saveState(state, opts);
    } catch (_) {
      /* ignore */
    }
  }
}

function listLoopNames(opts) {
  const root = loopsRoot(opts);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((n) => fs.existsSync(statePathForHome(resolveFleetHome(opts), n)))
    .sort();
}

function resolveDefinitionPath(filePath) {
  const raw = String(filePath || '').trim();
  if (!raw) {
    const err = new Error('loop definition file is required');
    err.code = 'LOOP_DEF';
    throw err;
  }
  const abs = path.resolve(expandUserPath(raw));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    const err = new Error(`loop definition not found: ${abs}`);
    err.code = 'LOOP_DEF';
    throw err;
  }
  return abs;
}

function loadDefinitionFile(filePath) {
  const abs = resolveDefinitionPath(filePath);
  const raw = fs.readFileSync(abs, 'utf8');
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    const e = new Error(`invalid JSON in ${abs}: ${err.message}`);
    e.code = 'LOOP_DEF';
    throw e;
  }
  return { path: abs, definition: data };
}

function asNonEmptyString(value, label) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  return s;
}

/**
 * Optional per-phase acceptance (alias acceptanceCriteria). When both are set
 * they must match after trim; empty / non-string / over max length are errors.
 * @returns {{ ok: true, value: string|null }|{ ok: false, error: string }}
 */
function normalizePhaseAcceptance(raw, label) {
  const hasAcc = raw != null && Object.prototype.hasOwnProperty.call(raw, 'acceptance') && raw.acceptance != null;
  const hasAlias =
    raw != null &&
    Object.prototype.hasOwnProperty.call(raw, 'acceptanceCriteria') &&
    raw.acceptanceCriteria != null;
  if (!hasAcc && !hasAlias) return { ok: true, value: null };

  const checkOne = (value, field) => {
    if (typeof value !== 'string') {
      return { ok: false, error: `${label}: ${field} must be a non-empty string` };
    }
    const s = value.trim();
    if (!s) {
      return { ok: false, error: `${label}: ${field} must be a non-empty string` };
    }
    if (s.length > PHASE_ACCEPTANCE_MAX) {
      return {
        ok: false,
        error: `${label}: ${field} exceeds ${PHASE_ACCEPTANCE_MAX} characters`,
      };
    }
    return { ok: true, value: s };
  };

  if (hasAcc && hasAlias) {
    const a = checkOne(raw.acceptance, 'acceptance');
    if (!a.ok) return a;
    const b = checkOne(raw.acceptanceCriteria, 'acceptanceCriteria');
    if (!b.ok) return b;
    if (a.value !== b.value) {
      return {
        ok: false,
        error: `${label}: acceptance and acceptanceCriteria differ`,
      };
    }
    return { ok: true, value: a.value };
  }
  if (hasAcc) return checkOne(raw.acceptance, 'acceptance');
  return checkOne(raw.acceptanceCriteria, 'acceptanceCriteria');
}

/**
 * Optional per-phase short human title. Absent / null → omitted.
 * Empty / non-string / over max length are errors (same style as acceptance).
 * @returns {{ ok: true, value: string|null }|{ ok: false, error: string }}
 */
function normalizePhaseTitle(raw, label) {
  if (raw == null || !Object.prototype.hasOwnProperty.call(raw, 'title') || raw.title == null) {
    return { ok: true, value: null };
  }
  if (typeof raw.title !== 'string') {
    return { ok: false, error: `${label}: title must be a non-empty string` };
  }
  const s = raw.title.trim();
  if (!s) {
    return { ok: false, error: `${label}: title must be a non-empty string` };
  }
  if (s.length > PHASE_TITLE_MAX) {
    return {
      ok: false,
      error: `${label}: title exceeds ${PHASE_TITLE_MAX} characters`,
    };
  }
  return { ok: true, value: s };
}

/** Look up a phase's optional title from the definition by id. */
function phaseTitleById(definition, phaseId) {
  if (!phaseId || !definition || !Array.isArray(definition.phases)) return null;
  const p = definition.phases.find((x) => x && x.id === phaseId);
  return p && p.title ? String(p.title) : null;
}

/** Markdown block appended to run/fix prompts when phase.acceptance is set. */
function phaseAcceptanceSection(phase) {
  if (!phase || !phase.acceptance) return '';
  return [
    '',
    PHASE_ACCEPTANCE_HEADING,
    String(phase.acceptance).trim(),
    '',
    PHASE_ACCEPTANCE_DONE_NOTE,
  ].join('\n');
}

function appendPhaseAcceptance(text, phase, definition) {
  if (definition) {
    return loopPrompt.appendAcceptanceBlock(text, definition, phase);
  }
  const section = phaseAcceptanceSection(phase);
  if (!section) return text == null ? '' : String(text);
  const base = text == null ? '' : String(text).replace(/\s*$/, '');
  return `${base}${section}\n`;
}

function normalizeAllow(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    commit: Boolean(src.commit),
    merge: Boolean(src.merge),
    push: Boolean(src.push),
  };
}

/** Optional budget cap: omitted / unlimited / none / 0 / invalid → no cap. */
function optionalBudgetCap(raw, { integer = true } = {}) {
  if (raw == null || raw === '') return null;
  const asStr = String(raw).trim().toLowerCase();
  if (asStr === 'unlimited' || asStr === 'none' || asStr === '0') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return integer ? Math.floor(n) : n;
}

function normalizeBudget(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const maxRuns = optionalBudgetCap(src.maxRuns);
  const maxHours = optionalBudgetCap(src.maxHours, { integer: false });
  const maxPhases = optionalBudgetCap(src.maxPhases);
  const maxTokens = optionalBudgetCap(src.maxTokens);
  let idleTimeoutSec = null;
  if (src.idleTimeoutSec != null && src.idleTimeoutSec !== '') {
    const parsed = parseIdleTimeoutSec(src.idleTimeoutSec, 'budget.idleTimeoutSec');
    if (parsed && typeof parsed === 'object' && parsed.error) {
      return { error: parsed.error };
    }
    if (Number.isInteger(parsed)) idleTimeoutSec = parsed;
  }
  return {
    maxRuns,
    maxHours,
    maxPhases,
    maxTokens,
    ...(Number.isInteger(idleTimeoutSec) ? { idleTimeoutSec } : {}),
  };
}

function normalizePlannedPhaseGate(raw) {
  if (raw == null || raw === '') return DEFAULT_PLANNED_PHASE_GATE;
  const g = String(raw).trim().toLowerCase();
  if (!PHASE_GATES.has(g)) {
    return { error: 'plannedPhaseGate must be "approve" or "none"' };
  }
  return g;
}

function normalizeEval(raw, phaseLabel) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${phaseLabel}: eval object is required` };
  }
  let command = raw.command;
  if (typeof command === 'string') {
    command = command.trim();
    if (!command) return { ok: false, error: `${phaseLabel}: eval.command is empty` };
  } else if (Array.isArray(command)) {
    if (!command.length || command.some((c) => typeof c !== 'string' || !String(c).trim())) {
      return { ok: false, error: `${phaseLabel}: eval.command array must be non-empty strings` };
    }
    command = command.map((c) => String(c));
  } else {
    return { ok: false, error: `${phaseLabel}: eval.command must be a string or string array` };
  }

  let passRegex = null;
  if (raw.passRegex != null && raw.passRegex !== '') {
    try {
      // Validate compile; store source string.
      // eslint-disable-next-line no-new
      new RegExp(String(raw.passRegex));
      passRegex = String(raw.passRegex);
    } catch (err) {
      return { ok: false, error: `${phaseLabel}: invalid eval.passRegex: ${err.message}` };
    }
  }

  let minOverall = null;
  if (raw.minOverall != null && raw.minOverall !== '') {
    const n = Number(raw.minOverall);
    if (!Number.isFinite(n)) {
      return { ok: false, error: `${phaseLabel}: eval.minOverall must be a number` };
    }
    minOverall = n;
  }

  let minTiers = null;
  if (raw.minTiers != null) {
    if (typeof raw.minTiers !== 'object' || Array.isArray(raw.minTiers)) {
      return { ok: false, error: `${phaseLabel}: eval.minTiers must be an object` };
    }
    minTiers = {};
    for (const [k, v] of Object.entries(raw.minTiers)) {
      const n = Number(v);
      if (!Number.isFinite(n)) {
        return { ok: false, error: `${phaseLabel}: eval.minTiers.${k} must be a number` };
      }
      minTiers[k] = n;
    }
    if (!Object.keys(minTiers).length) minTiers = null;
  }

  const noRegress = raw.noRegress === true;

  let targetOverall = null;
  if (raw.targetOverall != null && raw.targetOverall !== '') {
    const n = Number(raw.targetOverall);
    if (!Number.isFinite(n)) {
      return { ok: false, error: `${phaseLabel}: eval.targetOverall must be a number` };
    }
    targetOverall = n;
  }

  let infraRetries = 0;
  if (raw.infraRetries != null && raw.infraRetries !== '') {
    const n = Number(raw.infraRetries);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      return { ok: false, error: `${phaseLabel}: eval.infraRetries must be an integer >= 0` };
    }
    infraRetries = n;
  }

  let infraExitCodes = null;
  if (raw.infraExitCodes != null) {
    if (!Array.isArray(raw.infraExitCodes)) {
      return { ok: false, error: `${phaseLabel}: eval.infraExitCodes must be an array of integers` };
    }
    infraExitCodes = [];
    for (const item of raw.infraExitCodes) {
      const n = Number(item);
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        return { ok: false, error: `${phaseLabel}: eval.infraExitCodes entries must be integers` };
      }
      infraExitCodes.push(n);
    }
    if (!infraExitCodes.length) infraExitCodes = null;
  }

  let infraPattern = null;
  if (raw.infraPattern != null && raw.infraPattern !== '') {
    try {
      // eslint-disable-next-line no-new
      new RegExp(String(raw.infraPattern), 'i');
      infraPattern = String(raw.infraPattern);
    } catch (err) {
      return { ok: false, error: `${phaseLabel}: invalid eval.infraPattern: ${err.message}` };
    }
  }

  let exitCode = 0;
  if (raw.exitCode != null || raw.exit != null) {
    const n = Number(raw.exitCode != null ? raw.exitCode : raw.exit);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      return { ok: false, error: `${phaseLabel}: eval.exitCode must be an integer` };
    }
    exitCode = n;
  }

  const cwd =
    raw.cwd != null && String(raw.cwd).trim() !== '' ? String(raw.cwd).trim() : null;
  const timeoutSec =
    raw.timeoutSec != null && Number.isFinite(Number(raw.timeoutSec)) && Number(raw.timeoutSec) > 0
      ? Math.floor(Number(raw.timeoutSec))
      : 300;

  let coverage = null;
  if (raw.coverage != null) {
    const covNorm = evalCoverage.normalizeCoverage(raw.coverage, phaseLabel);
    if (!covNorm.ok) return covNorm;
    coverage = covNorm.value;
  }

  return {
    ok: true,
    value: {
      command,
      passRegex,
      minOverall,
      minTiers,
      noRegress,
      targetOverall,
      infraRetries,
      infraExitCodes,
      infraPattern,
      coverage,
      exitCode,
      cwd,
      timeoutSec,
    },
  };
}

function normalizeOnPass(raw) {
  if (raw == null || raw === '') return 'none';
  const s = String(raw).trim().toLowerCase();
  if (!ON_PASS_ACTIONS.has(s)) {
    return { error: `onPass must be one of: ${[...ON_PASS_ACTIONS].join(', ')}` };
  }
  return s;
}

function normalizePhase(raw, index, defaults) {
  const label = `phases[${index}]`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `${label}: must be an object` };
  }
  const id = asNonEmptyString(raw.id, 'id');
  if (!id) return { ok: false, error: `${label}: id is required` };
  if (!/^[A-Za-z0-9._-]+$/.test(id)) {
    return { ok: false, error: `${label}: id must match [A-Za-z0-9._-]+` };
  }

  let phaseType = 'run';
  if (raw.type != null && String(raw.type).trim() !== '') {
    const t = String(raw.type).trim().toLowerCase();
    if (!PHASE_TYPES.has(t)) {
      return { ok: false, error: `${label}: type must be "run", "plan-next" or "script"` };
    }
    phaseType = t;
  }

  const session =
    asNonEmptyString(raw.session, 'session') ||
    asNonEmptyString(raw.sessionName, 'sessionName') ||
    `loop-${defaults.loopName}-${id}`;

  let engineName = asNonEmptyString(raw.engine, 'engine') || defaults.engine;
  try {
    engineName = config.validateEngine(engineName);
  } catch (err) {
    return { ok: false, error: `${label}: ${err.message}` };
  }

  const prompt = raw.prompt != null ? String(raw.prompt) : null;
  const promptFile =
    raw.promptFile != null && String(raw.promptFile).trim() !== ''
      ? String(raw.promptFile).trim()
      : null;
  if (phaseType === 'run') {
    if ((prompt == null || !String(prompt).trim()) && !promptFile) {
      return { ok: false, error: `${label}: prompt or promptFile is required` };
    }
  }
  if (phaseType === 'script' && ((prompt != null && String(prompt).trim()) || promptFile)) {
    return {
      ok: false,
      error: `${label}: script phases make no AI call; remove prompt/promptFile (the eval command is the step)`,
    };
  }
  if (prompt != null && promptFile && String(prompt).trim()) {
    return { ok: false, error: `${label}: provide prompt or promptFile, not both` };
  }

  let evalNorm;
  if (phaseType === 'plan-next') {
    // plan-next validates $AGENTFLEET_HOME/loops/<name>/plan-next.json instead of
    // a user eval command. Optional eval is accepted for forward-compat but ignored.
    if (raw.eval != null) {
      evalNorm = normalizeEval(raw.eval, label);
      if (!evalNorm.ok) return evalNorm;
    } else {
      evalNorm = {
        ok: true,
        value: {
          command: ['true'],
          passRegex: null,
          minOverall: null,
          minTiers: null,
          noRegress: false,
          targetOverall: null,
          infraRetries: 0,
          infraExitCodes: null,
          infraPattern: null,
          exitCode: 0,
          cwd: null,
          timeoutSec: 300,
        },
      };
    }
  } else {
    evalNorm = normalizeEval(raw.eval, label);
    if (!evalNorm.ok) return evalNorm;
  }

  let maxFixAttempts = phaseType === 'script' ? 0 : DEFAULT_MAX_FIX_ATTEMPTS;
  if (raw.maxFixAttempts != null && phaseType !== 'script') {
    const n = Number(raw.maxFixAttempts);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      return { ok: false, error: `${label}: maxFixAttempts must be an integer >= 0` };
    }
    maxFixAttempts = n;
  }

  const onPassRaw = normalizeOnPass(raw.onPass);
  if (onPassRaw && onPassRaw.error) {
    return { ok: false, error: `${label}: ${onPassRaw.error}` };
  }

  // Full tool grant is opt-in. Omitted force follows the loop default (false
  // unless the definition sets force: true).
  let force = defaults.force === true;
  if (raw.force != null) {
    if (typeof raw.force !== 'boolean') {
      return { ok: false, error: `${label}: force must be a boolean` };
    }
    force = raw.force;
  }
  const mode =
    raw.mode != null && String(raw.mode).trim() !== '' ? String(raw.mode).trim() : null;
  if (mode && mode !== 'ask' && mode !== 'plan') {
    return { ok: false, error: `${label}: mode must be ask or plan when set` };
  }
  if (mode && engineName !== 'cursor') {
    return { ok: false, error: `${label}: --mode is Cursor-only` };
  }

  const timeoutSec =
    raw.timeoutSec != null && Number.isFinite(Number(raw.timeoutSec)) && Number(raw.timeoutSec) > 0
      ? Math.floor(Number(raw.timeoutSec))
      : null;
  const idleTimeoutSec = parseIdleTimeoutSec(raw.idleTimeoutSec, label);
  if (idleTimeoutSec && typeof idleTimeoutSec === 'object') return { ok: false, error: idleTimeoutSec.error };

  let phaseModel = null;
  if (raw.model != null && String(raw.model).trim() !== '') {
    const modelNorm = normalizeModel(raw.model, `${label}.model`);
    if (modelNorm && typeof modelNorm === 'object' && modelNorm.error) {
      return { ok: false, error: modelNorm.error };
    }
    phaseModel = modelNorm;
  }

  let improveModel = null;
  if (raw.improveModel != null && String(raw.improveModel).trim() !== '') {
    if (phaseType !== 'plan-next') {
      return { ok: false, error: `${label}: improveModel is only valid on a plan-next phase` };
    }
    const im = normalizeModel(raw.improveModel, `${label}.improveModel`);
    if (im && typeof im === 'object' && im.error) return { ok: false, error: im.error };
    improveModel = im;
  }

  let targetOverall = null;
  if (phaseType === 'plan-next' && raw.targetOverall != null && raw.targetOverall !== '') {
    const n = Number(raw.targetOverall);
    if (!Number.isFinite(n)) {
      return { ok: false, error: `${label}: targetOverall must be a number` };
    }
    targetOverall = n;
  }

  let gate = null;
  if (raw.gate != null && String(raw.gate).trim() !== '') {
    const g = String(raw.gate).trim().toLowerCase();
    if (!PHASE_GATES.has(g)) {
      return { ok: false, error: `${label}: gate must be "approve" or "none"` };
    }
    gate = g === 'approve' ? 'approve' : null;
  }

  const planned = Boolean(raw.planned) || Boolean(defaults.planned);

  const protNorm = protectedPaths.normalizeProtected(raw.protected, label);
  if (!protNorm.ok) return { ok: false, error: protNorm.error };

  let phaseVerify = null;
  if (raw.verify === false) {
    phaseVerify = false;
  } else if (raw.verify != null) {
    const vn = loopVerify.normalizeVerify(raw.verify, `${label}.verify`);
    if (!vn.ok) return { ok: false, error: vn.error };
    phaseVerify = vn.value;
  }

  const acceptanceNorm = normalizePhaseAcceptance(raw, label);
  if (!acceptanceNorm.ok) return { ok: false, error: acceptanceNorm.error };

  const titleNorm = normalizePhaseTitle(raw, label);
  if (!titleNorm.ok) return { ok: false, error: titleNorm.error };

  let ownLoop = null;
  try {
    ownLoop = defaults.loopName ? safeLoopName(defaults.loopName) : null;
  } catch (_) {
    ownLoop = null;
  }
  const waitNorm = loopWaitFor.normalizeWaitFor(raw.waitFor, label, {
    safeName: safeLoopName,
    ownLoop,
  });
  if (!waitNorm.ok) return { ok: false, error: waitNorm.error };
  const waitTimeoutNorm = loopWaitFor.normalizeWaitTimeout(raw.waitTimeoutSec, label);
  if (!waitTimeoutNorm.ok) return { ok: false, error: waitTimeoutNorm.error };
  if (raw.waitTimeoutSec != null && !waitNorm.value.length) {
    return { ok: false, error: `${label}: waitTimeoutSec needs a waitFor list` };
  }

  return {
    ok: true,
    value: {
      id,
      type: phaseType,
      engine: engineName,
      session,
      prompt: prompt != null && String(prompt).trim() ? String(prompt) : null,
      promptFile,
      eval: evalNorm.value,
      maxFixAttempts,
      onPass: onPassRaw,
      force,
      mode,
      timeoutSec,
      ...(idleTimeoutSec != null ? { idleTimeoutSec } : {}),
      model: phaseModel,
      ...(improveModel ? { improveModel } : {}),
      ...(targetOverall != null ? { targetOverall } : {}),
      gate,
      planned,
      protected: protNorm.value,
      ...(titleNorm.value ? { title: titleNorm.value } : {}),
      ...(waitNorm.value.length
        ? { waitFor: waitNorm.value, waitTimeoutSec: waitTimeoutNorm.value }
        : {}),
      ...(acceptanceNorm.value ? { acceptance: acceptanceNorm.value } : {}),
      ...(phaseVerify === false ? { verify: false } : phaseVerify ? { verify: phaseVerify } : {}),
    },
  };
}

/**
 * Validate and normalize a loop definition object.
 * @returns {{ ok: true, definition: object, warnings: object[] }|{ ok: false, errors: string[], warnings: object[] }}
 *   warnings are `{ code, message, hint?, field? }` (lib/warnings.js)
 */
function validateDefinition(raw, opts = {}) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['definition must be a JSON object'], warnings };
  }

  const name = asNonEmptyString(raw.name, 'name');
  if (!name) errors.push('name is required');
  let safeName = null;
  if (name) {
    try {
      safeName = safeLoopName(name);
      if (safeName !== slugify(name) && safeName !== name) {
        warnings.push(
          makeWarning('name-changed', `The loop name will be stored as "${safeName}".`, { field: 'name' })
        );
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  const project =
    asNonEmptyString(raw.project, 'project') ||
    asNonEmptyString(raw.projectId, 'projectId') ||
    null;

  let defEngine;
  const engineRaw = asNonEmptyString(raw.engine, 'engine');
  let enginesList = null;
  if (raw.engines != null) {
    if (!Array.isArray(raw.engines) || raw.engines.length === 0) {
      errors.push('engines must be a non-empty array of engine names');
    } else {
      enginesList = [];
      for (const item of raw.engines) {
        try {
          const e = config.validateEngine(item);
          if (!enginesList.includes(e)) enginesList.push(e);
        } catch (err) {
          errors.push(`engines: ${err.message}`);
        }
      }
    }
  }
  try {
    // Primary engine precedence (phase.engine overrides per phase):
    //   top-level engine > AGENTFLEET_ENGINE > engines[0] > config defaultEngine > cursor
    if (engineRaw) {
      defEngine = config.validateEngine(engineRaw);
    } else {
      const resolved = engineLib.resolveEngine({ env: opts.env || process.env });
      defEngine =
        resolved.source !== 'env' && enginesList && enginesList.length
          ? enginesList[0]
          : resolved.engine;
    }
  } catch (err) {
    errors.push(err.message);
    defEngine = 'cursor';
  }

  const definitionDir =
    opts.definitionDir || opts.baseDir || null;
  // Relative cwd: explicit cwdBase, else project root for `.agentfleet/loop.json`,
  // else process.cwd() so external definitions can target the shell cwd.
  // promptFile resolves against definitionDir separately.
  const cwdAnchor = opts.cwdBase || process.cwd();
  const wdNorm = normalizeWorkdir(raw.workdir, cwdAnchor);
  if (!wdNorm.ok) errors.push(wdNorm.error);
  const workdir = wdNorm.ok ? wdNorm.value : { mode: 'fresh' };
  const cwdRaw = asNonEmptyString(raw.cwd, 'cwd');
  let cwd;
  if (!cwdRaw && workdir.mode === 'worktree' && workdir.path) {
    cwd = workdir.path;
  } else if (cwdRaw) {
    const expanded = expandUserPath(cwdRaw);
    cwd = path.isAbsolute(expanded)
      ? resolveCwd(expanded)
      : resolveCwd(path.resolve(cwdAnchor, expanded));
    const creatable = workdir.mode === 'worktree' && workdir.path && cwd === resolveCwd(workdir.path);
    if (opts.checkCwd !== false && !creatable && !fs.existsSync(cwd)) {
      errors.push(`cwd does not exist: ${cwd}`);
    }
  } else {
    cwd = resolveCwd(cwdAnchor);
  }

  const allow = normalizeAllow(raw.allow);
  const budgetNorm = normalizeBudget(raw.budget);
  if (budgetNorm && budgetNorm.error) {
    errors.push(budgetNorm.error);
  }
  const budget = budgetNorm && !budgetNorm.error ? budgetNorm : { maxRuns: null, maxHours: null, maxPhases: null, maxTokens: null };

  let loopForce = false;
  if (raw.force != null) {
    if (typeof raw.force !== 'boolean') errors.push('force must be a boolean');
    else loopForce = raw.force;
  }

  let loopModel = null;
  if (raw.model != null && String(raw.model).trim() !== '') {
    const modelNorm = normalizeModel(raw.model, 'model');
    if (modelNorm && typeof modelNorm === 'object' && modelNorm.error) {
      errors.push(modelNorm.error);
    } else {
      loopModel = modelNorm;
    }
  }

  let improveModel = null;
  if (raw.improveModel != null && String(raw.improveModel).trim() !== '') {
    const im = normalizeModel(raw.improveModel, 'improveModel');
    if (im && typeof im === 'object' && im.error) errors.push(im.error);
    else improveModel = im;
  }

  const loopIdle = parseIdleTimeoutSec(raw.idleTimeoutSec, 'idleTimeoutSec');
  if (loopIdle && typeof loopIdle === 'object') errors.push(loopIdle.error);

  const goal =
    asNonEmptyString(raw.goal, 'goal') ||
    asNonEmptyString(raw.projectGoal, 'projectGoal') ||
    null;
  const acceptance =
    asNonEmptyString(raw.acceptance, 'acceptance') ||
    asNonEmptyString(raw.acceptanceCriteria, 'acceptanceCriteria') ||
    null;

  let promptPreamble = null;
  let promptPreambleFile = null;
  if (raw.promptPreamble != null && raw.promptPreambleFile != null) {
    errors.push('provide promptPreamble or promptPreambleFile, not both');
  } else {
    if (raw.promptPreamble != null && String(raw.promptPreamble).trim()) {
      const s = String(raw.promptPreamble).trim();
      if (s.length > LOOP_SHARED_PROMPT_MAX) {
        errors.push(`promptPreamble must be at most ${LOOP_SHARED_PROMPT_MAX} characters`);
      } else promptPreamble = s;
    }
    if (raw.promptPreambleFile != null && String(raw.promptPreambleFile).trim()) {
      const pf = resolvePromptFilePath(String(raw.promptPreambleFile).trim(), {
        definitionDir,
        baseDir: opts.baseDir,
        cwd,
      });
      if (opts.checkPromptFiles !== false && !fs.existsSync(pf)) {
        errors.push(`promptPreambleFile not found: ${pf}`);
      } else promptPreambleFile = pf;
    }
  }

  let promptFooter = null;
  let promptFooterFile = null;
  if (raw.promptFooter != null && raw.promptFooterFile != null) {
    errors.push('provide promptFooter or promptFooterFile, not both');
  } else {
    if (raw.promptFooter != null && String(raw.promptFooter).trim()) {
      const s = String(raw.promptFooter).trim();
      if (s.length > LOOP_SHARED_PROMPT_MAX) {
        errors.push(`promptFooter must be at most ${LOOP_SHARED_PROMPT_MAX} characters`);
      } else promptFooter = s;
    }
    if (raw.promptFooterFile != null && String(raw.promptFooterFile).trim()) {
      const pf = resolvePromptFilePath(String(raw.promptFooterFile).trim(), {
        definitionDir,
        baseDir: opts.baseDir,
        cwd,
      });
      if (opts.checkPromptFiles !== false && !fs.existsSync(pf)) {
        errors.push(`promptFooterFile not found: ${pf}`);
      } else promptFooterFile = pf;
    }
  }

  const plannedGateRaw = normalizePlannedPhaseGate(
    raw.plannedPhaseGate != null ? raw.plannedPhaseGate : raw.plannedPhasesGate
  );
  let plannedPhaseGate = DEFAULT_PLANNED_PHASE_GATE;
  if (plannedGateRaw && plannedGateRaw.error) {
    errors.push(plannedGateRaw.error);
  } else if (typeof plannedGateRaw === 'string') {
    plannedPhaseGate = plannedGateRaw;
  }

  const protNorm = protectedPaths.normalizeProtected(raw.protected, 'definition');
  if (!protNorm.ok) errors.push(protNorm.error);
  const protectedSpec = protNorm.ok ? protNorm.value : null;

  const gateNorm = commitGate.normalizeCommitGate(raw.commitGate);
  if (!gateNorm.ok) errors.push(gateNorm.error);
  const commitGateSpec = gateNorm.ok ? gateNorm.value : null;

  const escNorm = normalizeEscalation(raw.escalation);
  if (escNorm && escNorm.error) errors.push(escNorm.error);
  const escalationSpec = escNorm && escNorm.value ? escNorm.value : null;

  const verifyNorm = loopVerify.normalizeVerify(raw.verify, 'verify');
  if (!verifyNorm.ok) errors.push(verifyNorm.error);
  const verifySpec = verifyNorm.ok ? verifyNorm.value : null;

  let acceptanceEval = null;
  if (raw.acceptanceEval != null) {
    const ae = normalizeEval(raw.acceptanceEval, 'acceptanceEval');
    if (!ae.ok) errors.push(ae.error);
    else acceptanceEval = ae.value;
  }

  if (!Array.isArray(raw.phases) || raw.phases.length === 0) {
    errors.push('phases must be a non-empty array');
  }

  const phases = [];
  const seenIds = new Set();
  let hasPlanNext = false;
  if (Array.isArray(raw.phases)) {
    for (let i = 0; i < raw.phases.length; i++) {
      const norm = normalizePhase(raw.phases[i], i, {
        loopName: safeName || name || 'loop',
        engine: defEngine,
        force: loopForce,
      });
      if (!norm.ok) {
        errors.push(norm.error);
        continue;
      }
      if (seenIds.has(norm.value.id)) {
        errors.push(`duplicate phase id: ${norm.value.id}`);
        continue;
      }
      seenIds.add(norm.value.id);
      if (norm.value.type === 'plan-next') hasPlanNext = true;

      if (norm.value.promptFile) {
        const pf = resolvePromptFilePath(norm.value.promptFile, {
          definitionDir,
          baseDir: opts.baseDir,
          cwd,
        });
        if (opts.checkPromptFiles !== false && !fs.existsSync(pf)) {
          errors.push(`phases[${i}]: promptFile not found: ${pf}`);
        } else {
          norm.value.promptFile = pf;
        }
      }

      if (norm.value.eval && norm.value.eval.command != null) {
        norm.value.eval.command = resolveEvalCommandPaths(norm.value.eval.command, {
          definitionDir,
          baseDir: opts.baseDir,
        });
      }

      if (norm.value.onPass !== 'none' && !allow[norm.value.onPass]) {
        warnings.push(
          makeWarning(
            'on-pass-not-allowed',
            `Phase ${norm.value.id || i}: "${norm.value.onPass}" after a pass is skipped because the loop does not allow it.`,
            {
              field: `phases[${i}].onPass`,
              hint: `phases[${i}] onPass=${norm.value.onPass} requires allow.${norm.value.onPass}=true (will skip action)`,
            }
          )
        );
      }
      phases.push(norm.value);
    }
  }

  // One source for the limit warnings (lib/warnings.js). Omitted or an explicit
  // "unlimited" maxPhases is a choice and does not warn unless asked to.
  warnings.push(
    ...budgetWarnings(raw.budget, {
      hasPlanNext,
      phaseCount: phases.length,
      warnUnlimitedPhases: Boolean(opts.warnUnlimitedPhases),
    })
  );
  if (budget.maxPhases != null && phases.length > budget.maxPhases) {
    errors.push(
      `phases length (${phases.length}) exceeds budget.maxPhases (${budget.maxPhases})`
    );
  }

  if (commitGate.activeGate({ commitGate: commitGateSpec })) {
    const gated = (p) => p.onPass === 'commit' || p.onPass === 'merge';
    if (!phases.some(gated)) {
      warnings.push(
        makeWarning(
          'commit-gate-unused',
          'commitGate has no effect: no phase commits or merges after a pass.',
          { field: 'commitGate', hint: 'commitGate has no effect: no phase uses onPass "commit" or "merge"' }
        )
      );
    }
  }

  let coordination;
  if (raw.coordination != null && raw.coordination !== '') {
    if (typeof raw.coordination === 'boolean') coordination = raw.coordination;
    else if (raw.coordination === 'true' || raw.coordination === 'false') {
      coordination = raw.coordination === 'true';
    } else {
      errors.push('coordination must be true or false');
    }
  }

  let holdoutSpec = null;
  if (raw.holdout != null) {
    const hn = loopHoldout.normalizeHoldout(raw.holdout, 'holdout', { env: opts.env });
    if (!hn.ok) errors.push(hn.error);
    else holdoutSpec = hn.value;
  }

  if (!errors.length) {
    const ws = cwd ? path.resolve(cwd) : null;
    const checkIncludes = (filePath, label) => {
      if (!filePath || !ws) return;
      try {
        loopPrompt.expandIncludes(fs.readFileSync(filePath, 'utf8'), {
          workspace: ws,
          fromFile: path.resolve(filePath),
        });
      } catch (err) {
        errors.push(`${label}: ${err && err.message ? err.message : String(err)}`);
      }
    };
    if (promptPreambleFile) checkIncludes(promptPreambleFile, 'promptPreambleFile');
    if (promptFooterFile) checkIncludes(promptFooterFile, 'promptFooterFile');
    for (const p of phases) {
      if (p && p.promptFile) checkIncludes(p.promptFile, `phase ${p.id} promptFile`);
    }
  }

  if (errors.length) return { ok: false, errors, warnings };

  const definition = {
    name: safeName,
    displayName: name,
    project,
    cwd,
    workdir,
    engine: defEngine,
    ...(enginesList && enginesList.length ? { engines: enginesList } : {}),
    model: loopModel,
    ...(improveModel ? { improveModel } : {}),
    ...(Number.isInteger(loopIdle) ? { idleTimeoutSec: loopIdle } : {}),
    force: loopForce,
    allow,
    budget,
    goal,
    acceptance,
    ...(promptPreamble ? { promptPreamble } : {}),
    ...(promptPreambleFile ? { promptPreambleFile } : {}),
    ...(promptFooter ? { promptFooter } : {}),
    ...(promptFooterFile ? { promptFooterFile } : {}),
    plannedPhaseGate,
    acceptanceEval,
    protected: protectedSpec,
    ...(commitGateSpec ? { commitGate: commitGateSpec } : {}),
    ...(escalationSpec ? { escalation: escalationSpec } : {}),
    ...(verifySpec ? { verify: verifySpec } : {}),
    ...(coordination != null ? { coordination } : {}),
    ...(holdoutSpec ? { holdout: holdoutSpec } : {}),
    phases,
  };
  const loopSnapshot = require('./loop-snapshot');
  const projectFleetDir = path.join(cwd, '.agentfleet');
  const definitionFleetDir = definitionDir
    ? path.basename(definitionDir) === '.agentfleet'
      ? definitionDir
      : path.join(path.dirname(definitionDir), '.agentfleet')
    : null;
  const holdoutScorerTokens =
    holdoutSpec && holdoutSpec.scorer
      ? loopSnapshot.outsideFileTokens(
          loopHoldout.parseCommandLine(holdoutSpec.scorer),
          cwd
        )
      : [];
  for (const o of loopSnapshot.outsidePaths(definition)) {
    // Allow project-scoped loop assets under .agentfleet/ (hello-aflt layout).
    if (
      o.path &&
      (loopSnapshot.isInside(o.path, projectFleetDir) ||
        (definitionFleetDir && loopSnapshot.isInside(o.path, definitionFleetDir)))
    ) {
      continue;
    }
    if (o.path && holdoutScorerTokens.includes(o.path)) continue;
    warnings.push(
      makeWarning(
        'file-outside-project',
        `phase ${o.phaseId}: ${o.kind === 'promptFile' ? 'promptFile' : 'check command reads'} ${o.path} outside the project folder ${cwd}; keep loop files in the project (aflt snapshots it into the loop state when the loop starts)`,
        { field: `phases.${o.phaseId}` }
      )
    );
  }
  warnings.push(...protectedEvalLint.lintProtectedEvalScripts(definition, { cwd }));
  return { ok: true, definition, warnings };
}

/**
 * @returns {{ value: object }|{ error: string }|null}
 */
function normalizeEscalation(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'escalation must be a JSON object' };
  }
  let afterFailedRounds = 3;
  if (raw.afterFailedRounds != null) {
    const n = Number(raw.afterFailedRounds);
    if (!Number.isFinite(n) || n < 1) {
      return { error: 'escalation.afterFailedRounds must be a positive number' };
    }
    afterFailedRounds = Math.floor(n);
  }
  const eventRaw =
    raw.event != null && String(raw.event).trim() !== ''
      ? String(raw.event).trim()
      : DEFAULT_ESCALATION_EVENT;
  if (!/^loop\.[a-z0-9_.-]+$/.test(eventRaw)) {
    return { error: `escalation.event must be a loop.* event name, got ${JSON.stringify(eventRaw)}` };
  }
  return { value: { afterFailedRounds, event: eventRaw } };
}

/**
 * Parent folder of a definition under `<project>/.agentfleet/` (in-project loops).
 * @param {string|null|undefined} definitionDir
 * @returns {string|null}
 */
function projectRootFromDefinitionDir(definitionDir) {
  if (!definitionDir) return null;
  if (path.basename(definitionDir) !== '.agentfleet') return null;
  return resolveCwd(path.dirname(definitionDir));
}

/**
 * Read and validate a loop definition file. Pure: it never prints. Warnings
 * are `{ code, message, hint?, field? }` objects (lib/warnings.js); the caller
 * decides whether to show them. `opts.quiet` is accepted and has no effect.
 */
function validateFile(filePath, opts = {}) {
  const loaded = loadDefinitionFile(filePath);
  const definitionDir = path.dirname(loaded.path);
  const projectRoot = projectRootFromDefinitionDir(definitionDir);
  const cwdBase =
    opts.cwdBase != null ? opts.cwdBase : projectRoot != null ? projectRoot : process.cwd();
  const result = validateDefinition(loaded.definition, {
    ...opts,
    definitionDir,
    baseDir: opts.baseDir != null ? opts.baseDir : definitionDir,
    cwdBase,
  });
  return { ...result, path: loaded.path };
}

function resolvePhasePrompt(phase, definition) {
  const def = definition || { phases: [phase] };
  const body = loopPrompt.composePhasePromptBody(def, phase);
  return ['Do not switch to plan mode.', PHASE_AGENT_GIT_GUARDRAIL, '', body].join('\n');
}

function emptyPhaseState(phase) {
  return {
    id: phase.id,
    status: 'pending',
    attempts: 0,
    sessionId: null,
    sessionTitle: phase.session,
    lastEval: null,
    lastRun: null,
    passedAt: null,
    failedAt: null,
    onPass: null,
    gateApproved: false,
    baseSha: null,
    infraAttempts: 0,
    /** Active run time (ms) for this phase only; see phaseActiveElapsedMs. */
    activeMs: 0,
    /** Start of the open phase run segment, else null. */
    runSegmentStartedAt: null,
  };
}

function createInitialState(definition, opts = {}) {
  const phases = {};
  for (const p of definition.phases) {
    phases[p.id] = emptyPhaseState(p);
  }
  return {
    version: STATE_VERSION,
    name: definition.name,
    status: 'pending',
    /** When true, the loop should keep running (`ensureLoopRunner` starts a runner). */
    active: Boolean(opts.active),
    definitionPath: opts.definitionPath || null,
    definition,
    phaseIndex: 0,
    phaseId: definition.phases[0] ? definition.phases[0].id : null,
    attempt: 0,
    step: 'run',
    runsUsed: 0,
    startedAt: null,
    /** Active run time (ms) of closed run segments; see activeElapsedMs. */
    activeMs: 0,
    /** Start of the open run segment (runner working), else null. */
    runSegmentStartedAt: null,
    updatedAt: nowIso(),
    completedAt: null,
    stoppedAt: null,
    failedAt: null,
    pausedAt: null,
    stopRequested: false,
    pauseRequested: false,
    lastError: null,
    /** @type {{ phaseId: string, waiting: boolean, at?: string, approvedAt?: string }|null} */
    gate: null,
    phases,
    history: [],
    escalationFailedRounds: 0,
    needsHumanAt: null,
    keptTempRepo: null,
    verifyCheckpoints: {},
    /** Marks rollups written after headless-run de-duplication (see loopUsageTotals). */
    usageRollupVersion: USAGE_ROLLUP_VERSION,
  };
}

/**
 * Opt-in heartbeat interval in ms. Default off (0).
 * Env `AFLT_LOOP_HEARTBEAT_SECONDS` overrides `config.json`
 * `loop.heartbeatSeconds` (or `notify.loopHeartbeatSeconds`).
 */
function resolveHeartbeatMs(env = process.env) {
  const envVal = envNonEmpty(env, 'AFLT_LOOP_HEARTBEAT_SECONDS');
  if (envVal != null) {
    const n = Number(envVal);
    if (Number.isFinite(n) && n > 0) return Math.floor(n * 1000);
    return 0;
  }
  const data = config.load();
  const loopCfg =
    data && data.loop && typeof data.loop === 'object' && !Array.isArray(data.loop)
      ? data.loop
      : {};
  const notifyCfg =
    data && data.notify && typeof data.notify === 'object' && !Array.isArray(data.notify)
      ? data.notify
      : {};
  const sec =
    loopCfg.heartbeatSeconds != null
      ? loopCfg.heartbeatSeconds
      : notifyCfg.loopHeartbeatSeconds != null
        ? notifyCfg.loopHeartbeatSeconds
        : 0;
  const n = Number(sec);
  if (Number.isFinite(n) && n > 0) return Math.floor(n * 1000);
  return 0;
}

function loopCwdMissing(state) {
  const cwd = state && state.definition && state.definition.cwd;
  if (!cwd) return false;
  try {
    return !fs.existsSync(String(cwd));
  } catch (_) {
    return true;
  }
}

function isUnrecoverableResumeResult(result) {
  if (!result || result.ok !== false) return false;
  if (result.status === 'refused') return true;
  const parts = [
    result.error,
    result.message,
    Array.isArray(result.errors) ? result.errors.join('; ') : '',
    result.workdir && Array.isArray(result.workdir.problems) ? result.workdir.problems.join('; ') : '',
  ];
  const msg = parts.filter(Boolean).join(' ');
  if (!msg) return false;
  return (
    /not a git repository/i.test(msg) ||
    /refuses this (folder|worktree) unless you pass --allow-existing/i.test(msg) ||
    /workdir\.path does not exist/i.test(msg) ||
    /loop cwd missing/i.test(msg)
  );
}

function markSchedulerBlocked(name, reason, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) return { ok: false, error: `no loop state for "${safe}"` };
  if (!state.active && state.status === 'failed' && state.lastError === reason) {
    return { ok: true, state, unchanged: true };
  }
  state.status = 'failed';
  state.active = false;
  state.lastError = reason;
  state.schedulerBlockedAt = nowIso();
  state.pauseRequested = false;
  state.stopRequested = false;
  if (state.gate) state.gate = { ...state.gate, waiting: false };
  appendHistory(state, {
    event: 'loop.scheduler.blocked',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: reason,
  });
  saveState(state, opts);
  return { ok: true, state, status: 'failed', active: false };
}

/**
 * Whether this loop should be running but no runner holds it: `active`,
 * non-terminal/non-paused/non-waiting status, and no live runner lock.
 */
function isSchedulerCandidate(state, lock = null) {
  if (!state || !state.active) return false;
  if (
    TERMINAL_STATUSES.has(state.status) ||
    state.status === 'paused' ||
    state.status === 'waiting' ||
    state.status === 'needs_human'
  ) {
    return false;
  }
  if (state.stopRequested || state.pauseRequested) return false;
  if (state.gate && state.gate.waiting) return false;
  if (loopCwdMissing(state)) return false;
  const recovery = state.runnerRecovery;
  if (recovery && recovery.exhausted) return false;
  if (recovery && recovery.autoResume === false) return false;
  if (recovery && recovery.tooOld) return false;
  if (
    recovery &&
    recovery.reason === RUNNER_DEAD_REASON &&
    recovery.nextRetryAt &&
    Date.now() < Date.parse(recovery.nextRetryAt)
  ) {
    return false;
  }
  const info = lock || readLockInfo(state.name);
  if (info && info.alive) return false;
  return state.status === 'pending' || state.status === 'running';
}

function listSchedulerCandidates(opts) {
  if (opts && opts.env) {
    const rest = { ...opts };
    delete rest.env;
    return loopPathStore.run({ env: opts.env }, () => listSchedulerCandidates(rest));
  }
  const dryRun = Boolean(opts && opts.dryRun);
  const out = [];
  for (const name of listLoopNames()) {
    try {
      // Dry-run inspection must not mutate loop state (no dead-runner reconcile).
      if (!dryRun) reconcileDeadRunner(name, opts);
      const state = loadState(name);
      const lock = readLockInfo(name);
      if (state && state.active && loopCwdMissing(state)) {
        if (!dryRun) {
          markSchedulerBlocked(
            name,
            `loop cwd missing: ${state.definition && state.definition.cwd}`,
          );
        }
        continue;
      }
      if (isSchedulerCandidate(state, lock)) {
        out.push({ name, state, lock });
      }
    } catch (_) {
      /* ignore corrupt rows */
    }
  }
  return out;
}

function appendHistory(state, entry) {
  if (!Array.isArray(state.history)) state.history = [];
  state.history.push({
    at: nowIso(),
    ...entry,
  });
  if (state.history.length > 500) {
    state.history = state.history.slice(-500);
  }
}

/**
 * End instant for elapsed/budget clocks. Live/running/waiting use Date.now();
 * terminal (and paused) statuses freeze at completedAt / failedAt / stoppedAt / pausedAt.
 */
function elapsedEndMs(state, nowMs = Date.now()) {
  if (!state) return nowMs;
  const status = state.status;
  let endIso = null;
  if (status === 'completed') endIso = state.completedAt;
  else if (status === 'failed') endIso = state.failedAt;
  else if (status === 'stopped') endIso = state.stoppedAt;
  else if (status === 'paused') endIso = state.pausedAt;
  else if (status === 'needs_human') endIso = state.needsHumanAt;
  if (!endIso && TERMINAL_STATUSES.has(status)) {
    endIso =
      state.completedAt || state.failedAt || state.stoppedAt || state.updatedAt || null;
  }
  if (!endIso) return nowMs;
  const t = Date.parse(endIso);
  return Number.isFinite(t) ? t : nowMs;
}

/** History events that open a run segment (the runner starts working). */
const RUN_SEGMENT_START_EVENTS = new Set([
  'loop.started',
  'loop.resumed',
  'loop.continued',
]);
/** History events that close a run segment (the runner stops working). */
const RUN_SEGMENT_END_EVENTS = new Set([
  'loop.completed',
  'loop.failed',
  'loop.stopped',
  'loop.paused',
  'loop.gate.waiting',
  'loop.needs_human',
  DEFAULT_ESCALATION_EVENT,
]);

/**
 * True when a CLI arg is a loop definition path (has a path separator or ends
 * in `.json`); otherwise treat it as a loop name.
 */
function looksLikeLoopFileArg(arg) {
  const s = String(arg == null ? '' : arg).trim();
  if (!s) return false;
  if (s.endsWith('.json')) return true;
  return s.includes('/') || s.includes('\\');
}

/** Stable fingerprint of goal / acceptance / acceptanceEval for continue diffs. */
function acceptanceFingerprint(definition) {
  const def = definition || {};
  let evalFp = null;
  if (def.acceptanceEval && typeof def.acceptanceEval === 'object') {
    const cmd = def.acceptanceEval.command;
    evalFp = {
      command: Array.isArray(cmd) ? cmd.slice() : cmd == null ? null : String(cmd),
      exitCode: def.acceptanceEval.exitCode != null ? def.acceptanceEval.exitCode : 0,
      passRegex: def.acceptanceEval.passRegex || null,
    };
  }
  return {
    goal: def.goal || null,
    acceptance: def.acceptance || null,
    acceptanceEval: evalFp,
  };
}

function acceptanceChanged(storedDef, fileDef) {
  return (
    JSON.stringify(acceptanceFingerprint(storedDef)) !==
    JSON.stringify(acceptanceFingerprint(fileDef))
  );
}

/**
 * Merge a reloaded file definition onto a completed loop's stored definition.
 *
 * Top-level fields come from the file. Phases: keep every phase already in the
 * stored definition (order preserved — includes planned improve rounds that
 * are not in the file). A still-non-passed phase that appears in the file takes
 * the file's version. Then append file phases whose ids are not in state, in
 * file order. Passed phases keep their stored definition and are never re-run.
 */
function mergeDefinitionForContinue(storedDef, fileDef, phaseStates) {
  const stored = storedDef && typeof storedDef === 'object' ? storedDef : {};
  const file = fileDef && typeof fileDef === 'object' ? fileDef : {};
  const phasesState = phaseStates && typeof phaseStates === 'object' ? phaseStates : {};
  const storedPhases = Array.isArray(stored.phases) ? stored.phases : [];
  const filePhases = Array.isArray(file.phases) ? file.phases : [];
  const fileById = new Map(filePhases.map((p) => [p.id, p]));
  const kept = [];
  const keptIds = new Set();
  const updatedIds = [];
  for (const p of storedPhases) {
    if (!p || !p.id) continue;
    const ps = phasesState[p.id];
    const passed = ps && ps.status === 'passed';
    const fromFile = fileById.get(p.id);
    if (!passed && fromFile) {
      kept.push(fromFile);
      updatedIds.push(p.id);
    } else {
      kept.push(p);
    }
    keptIds.add(p.id);
  }
  const added = [];
  for (const p of filePhases) {
    if (!p || !p.id || keptIds.has(p.id)) continue;
    kept.push(p);
    keptIds.add(p.id);
    added.push(p.id);
  }
  const merged = {
    ...file,
    // Preserve loop identity from stored state; file must match name on load.
    name: stored.name || file.name,
    displayName: file.displayName || stored.displayName || stored.name || file.name,
    phases: kept,
  };
  return {
    definition: merged,
    addedPhaseIds: added,
    updatedPhaseIds: updatedIds,
    keptPhaseIds: storedPhases.map((p) => p && p.id).filter(Boolean),
  };
}

/**
 * Plan a continuation without mutating state. Returns nothing-to-do /
 * acceptance-only / new-phases, plus phase lists for dry-run output.
 */
function planContinuation(state, fileDefinition) {
  const storedDef = (state && state.definition) || {};
  const merge = mergeDefinitionForContinue(storedDef, fileDefinition, state.phases);
  const merged = merge.definition;
  const phases = merged.phases || [];
  const passedIds = [];
  const pendingIds = [];
  for (const p of phases) {
    const ps = state.phases && state.phases[p.id];
    if (ps && ps.status === 'passed') passedIds.push(p.id);
    else pendingIds.push(p.id);
  }
  const goalChanged =
    String(storedDef.goal || '') !== String(fileDefinition.goal || '');
  const acceptanceTextChanged =
    String(storedDef.acceptance || '') !== String(fileDefinition.acceptance || '');
  const acceptChanged = acceptanceChanged(storedDef, fileDefinition);
  const hasNewOrPending = pendingIds.length > 0;
  if (!hasNewOrPending && !acceptChanged) {
    return {
      ok: false,
      nothingToDo: true,
      reason: 'nothing-to-do',
      error:
        'nothing to continue: all phases already passed and goal/acceptance unchanged. ' +
        'Add phases to the loop file, or edit goal/acceptance, then run `aflt loop continue <name>`',
      definition: merged,
      addedPhaseIds: merge.addedPhaseIds,
      updatedPhaseIds: merge.updatedPhaseIds,
      passedPhaseIds: passedIds,
      pendingPhaseIds: pendingIds,
      goalChanged,
      acceptanceChanged: acceptChanged,
    };
  }
  const reason = hasNewOrPending ? 'new-phases' : 'acceptance-only';
  const maxPhases =
    merged.budget && merged.budget.maxPhases != null ? merged.budget.maxPhases : null;
  if (maxPhases != null && phases.length > maxPhases) {
    return {
      ok: false,
      nothingToDo: false,
      reason,
      error: `budget maxPhases exceeded (${phases.length}/${maxPhases})`,
      definition: merged,
      addedPhaseIds: merge.addedPhaseIds,
      updatedPhaseIds: merge.updatedPhaseIds,
      passedPhaseIds: passedIds,
      pendingPhaseIds: pendingIds,
      goalChanged,
      acceptanceChanged: acceptChanged,
    };
  }
  return {
    ok: true,
    nothingToDo: false,
    reason,
    definition: merged,
    addedPhaseIds: merge.addedPhaseIds,
    updatedPhaseIds: merge.updatedPhaseIds,
    passedPhaseIds: passedIds,
    pendingPhaseIds: pendingIds,
    goalChanged,
    acceptanceChanged: acceptChanged || goalChanged || acceptanceTextChanged,
  };
}

function continuationBudgetBaseline(state) {
  if (!state || !state.budgetBaseline || typeof state.budgetBaseline !== 'object') {
    return null;
  }
  return state.budgetBaseline;
}

function runsUsedForBudget(state) {
  const used = state && state.runsUsed != null ? Number(state.runsUsed) : 0;
  const base = continuationBudgetBaseline(state);
  if (!base) return Math.max(0, used);
  return Math.max(0, used - (Number(base.runsUsed) || 0));
}

function activeMsForBudget(state, nowMs = Date.now()) {
  const total = activeElapsedMs(state, nowMs);
  const base = continuationBudgetBaseline(state);
  if (!base) return total;
  return Math.max(0, total - (Number(base.activeMs) || 0));
}

function tokensForBudget(state) {
  const used =
    state &&
    state.usage &&
    state.usage.totalTokens != null &&
    Number.isFinite(Number(state.usage.totalTokens))
      ? Math.floor(Number(state.usage.totalTokens))
      : null;
  if (used == null) return null;
  const base = continuationBudgetBaseline(state);
  if (!base) return used;
  const baseTok =
    base.totalTokens != null && Number.isFinite(Number(base.totalTokens))
      ? Math.floor(Number(base.totalTokens))
      : 0;
  return Math.max(0, used - baseTok);
}

function usageTokenBreakdown(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const num = (v) =>
    v != null && Number.isFinite(Number(v)) ? Math.floor(Number(v)) : null;
  const inputTokens = num(usage.inputTokens);
  const outputTokens = num(usage.outputTokens);
  const cacheRead = num(usage.cacheRead);
  const cacheWrite = num(usage.cacheWrite);
  const totalTokens = num(usage.totalTokens);
  if (
    inputTokens == null &&
    outputTokens == null &&
    cacheRead == null &&
    cacheWrite == null &&
    totalTokens == null
  ) {
    return null;
  }
  return { inputTokens, outputTokens, cacheRead, cacheWrite, totalTokens };
}

/** Honest maxTokens reporting for status (does not change enforcement). */
function maxTokensBudgetReport(snap, usage) {
  const cap = snap && snap.maxTokens != null ? snap.maxTokens : null;
  const used = snap ? snap.tokensUsed : null;
  const report = {
    maxTokensCheck: cap != null ? 'between-runs' : null,
    maxTokensUsageKnown: null,
    maxTokensExceeded: false,
    maxTokensOverBy: null,
    tokensBreakdown: usageTokenBreakdown(usage),
  };
  if (cap == null) return report;
  if (used == null) {
    report.maxTokensUsageKnown = false;
    return report;
  }
  report.maxTokensUsageKnown = true;
  if (used >= cap) {
    report.maxTokensExceeded = true;
    report.maxTokensOverBy = used - cap;
  }
  return report;
}

/**
 * Apply a continue merge onto state (definition, new empty phase rows,
 * phaseIndex, terminal-marker reset, budget baseline, continuation record).
 * Does not open a run segment or emit notify — caller does that.
 */
function applyContinuationToState(state, plan, opts = {}) {
  const at = opts.at || nowIso();
  // Snapshot budget baseline while terminal markers still freeze clocks.
  const closedActive =
    state.activeMs != null && Number.isFinite(Number(state.activeMs))
      ? Number(state.activeMs)
      : activeElapsedMs(state, Date.parse(at) || Date.now());
  let totalTokens = 0;
  if (
    state.usage &&
    state.usage.totalTokens != null &&
    Number.isFinite(Number(state.usage.totalTokens))
  ) {
    totalTokens = Math.floor(Number(state.usage.totalTokens));
  }
  const budgetBaseline = {
    runsUsed: state.runsUsed || 0,
    activeMs: closedActive,
    totalTokens,
    at,
  };

  const merged = plan.definition;
  state.definition = merged;
  if (opts.definitionPath) state.definitionPath = opts.definitionPath;
  for (const id of plan.addedPhaseIds || []) {
    const phase = (merged.phases || []).find((p) => p && p.id === id);
    if (phase && !state.phases[id]) state.phases[id] = emptyPhaseState(phase);
  }
  // Non-passed file updates already replaced definition entries; ensure phase
  // state exists for any pending id.
  for (const id of plan.pendingPhaseIds || []) {
    const phase = (merged.phases || []).find((p) => p && p.id === id);
    if (phase && !state.phases[id]) state.phases[id] = emptyPhaseState(phase);
  }
  let firstPending = 0;
  const phases = merged.phases || [];
  while (
    firstPending < phases.length &&
    state.phases[phases[firstPending].id] &&
    state.phases[phases[firstPending].id].status === 'passed'
  ) {
    firstPending += 1;
  }
  state.phaseIndex = firstPending;
  state.phaseId = phases[firstPending] ? phases[firstPending].id : null;
  state.status = 'running';
  state.completedAt = null;
  state.failedAt = null;
  state.stoppedAt = null;
  state.pausedAt = null;
  state.needsHumanAt = null;
  state.lastError = null;
  state.stopRequested = false;
  state.pauseRequested = false;
  state.step = 'run';
  state.attempt = 0;
  state.gate = null;
  state.active = opts.active != null ? Boolean(opts.active) : state.active;
  state.budgetBaseline = budgetBaseline;

  const record = {
    at,
    addedPhaseIds: (plan.addedPhaseIds || []).slice(),
    pendingPhaseIds: (plan.pendingPhaseIds || []).slice(),
    reason: plan.reason,
    goalChanged: Boolean(plan.goalChanged),
    acceptanceChanged: Boolean(plan.acceptanceChanged),
  };
  if (!Array.isArray(state.continuations)) state.continuations = [];
  state.continuations.push(record);
  state.continuedAt = at;
  state.continuationCount = state.continuations.length;
  return record;
}

function completedHintForNewPhases(state, fileDefinition) {
  if (!state || !fileDefinition || !Array.isArray(fileDefinition.phases)) return null;
  const known = new Set(
    ((state.definition && state.definition.phases) || [])
      .map((p) => p && p.id)
      .filter(Boolean)
  );
  const newIds = fileDefinition.phases
    .map((p) => p && p.id)
    .filter((id) => id && !known.has(id));
  if (!newIds.length) return null;
  const name = state.name || fileDefinition.name || 'loop';
  return (
    `loop ${name} is already completed; the file has ${newIds.length} new phase(s) ` +
    `(${newIds.join(', ')}). Run \`aflt loop continue ${name}\` to run them, ` +
    'or `--fresh` to restart from scratch.'
  );
}

function continueRefuseMessage(status, name) {
  const n = name || '<name>';
  switch (status) {
    case 'running':
    case 'pending':
      return `loop "${n}" is ${status}; use \`aflt loop resume ${n}\` (or wait for the runner)`;
    case 'waiting':
      return `loop "${n}" is waiting for approval; use \`aflt loop approve ${n}\` then \`aflt loop resume ${n}\``;
    case 'paused':
    case 'stopped':
      return `loop "${n}" is ${status}; use \`aflt loop resume ${n}\``;
    case 'failed':
      return `loop "${n}" is failed; use \`aflt loop resume ${n} --force\` (or \`aflt loop continue\` only after it completes)`;
    case 'needs_human':
      return `loop "${n}" needs human attention; use \`aflt loop resume ${n}\` or \`aflt loop stop ${n}\``;
    default:
      return `loop "${n}" status is "${status}"; \`aflt loop continue\` requires a completed loop`;
  }
}

/** Wall-clock ms from startedAt to the frozen end (or now). Includes idle gaps. */
function wallElapsedMsOf(state, nowMs = Date.now()) {
  if (!state || !state.startedAt) return 0;
  const t = Date.parse(state.startedAt);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, elapsedEndMs(state, nowMs) - t);
}

/**
 * Active ms reconstructed from history run segments (loop.started/resumed →
 * completed/failed/stopped/paused/gate waiting/needs_human). Used for loop
 * state written before activeMs existed. Returns null when history has no
 * segment start (caller falls back to wall time).
 * @param {{ closedOnly?: boolean }} [opts] closedOnly: ignore a trailing open segment
 */
function historyActiveMs(state, nowMs = Date.now(), opts = {}) {
  const hist = state && Array.isArray(state.history) ? state.history : [];
  const def = (state && state.definition) || {};
  const customEnd = def.escalation && def.escalation.event ? String(def.escalation.event) : null;
  let total = 0;
  let open = null;
  let sawStart = false;
  let lastAt = null;
  for (const h of hist) {
    if (!h || !h.event) continue;
    const at = Date.parse(h.at);
    if (!Number.isFinite(at)) continue;
    if (RUN_SEGMENT_START_EVENTS.has(h.event)) {
      // A start while a segment is still open means the runner died without a
      // closing event: end that segment at its last recorded activity.
      if (open != null && lastAt != null) total += Math.max(0, lastAt - open);
      open = at;
      sawStart = true;
    } else if (RUN_SEGMENT_END_EVENTS.has(h.event) || (customEnd && h.event === customEnd)) {
      if (open != null) total += Math.max(0, at - open);
      else if (!sawStart && state.startedAt) {
        // History was trimmed past the first start: count from startedAt.
        const t = Date.parse(state.startedAt);
        if (Number.isFinite(t) && t <= at) total += at - t;
        sawStart = true;
      }
      open = null;
    }
    lastAt = at;
  }
  if (!sawStart) return null;
  if (open != null && !opts.closedOnly) {
    total += Math.max(0, elapsedEndMs(state, nowMs) - open);
  }
  return total;
}

/**
 * Active run time in ms: the sum of run segments (start/resume → stop,
 * pause, gate wait, failure, completion). Idle gaps between a finished or
 * stopped loop and a later resume are not counted. New state accumulates
 * state.activeMs + the open state.runSegmentStartedAt segment; older state
 * files are reconstructed from history at read time (never rewritten here),
 * falling back to wall time when history has no run events.
 */
function activeElapsedMs(state, nowMs = Date.now()) {
  if (!state) return 0;
  const closed = Number(state.activeMs);
  if (state.activeMs != null && Number.isFinite(closed)) {
    let open = 0;
    const seg = state.runSegmentStartedAt ? Date.parse(state.runSegmentStartedAt) : NaN;
    if (Number.isFinite(seg)) open = Math.max(0, elapsedEndMs(state, nowMs) - seg);
    return Math.max(0, closed) + open;
  }
  const fromHistory = historyActiveMs(state, nowMs);
  if (fromHistory != null) return fromHistory;
  return wallElapsedMsOf(state, nowMs);
}

function currentPhaseState(state) {
  if (!state) return null;
  const id = state.phaseId;
  return id && state.phases ? state.phases[id] : null;
}

/**
 * Active ms for one phase reconstructed from history (loop.phase.* and loop
 * pause/gate events for that phaseId). Returns null when the phase never started.
 * @param {{ closedOnly?: boolean }} [opts]
 */
function historyPhaseActiveMs(state, phaseId, nowMs = Date.now(), opts = {}) {
  if (!state || !phaseId) return null;
  const hist = Array.isArray(state.history) ? state.history : [];
  let total = 0;
  let open = null;
  let sawPhaseStart = false;
  let lastAt = null;

  const opensPhase = (h) =>
    h.phaseId === phaseId &&
    (h.event === 'loop.phase.started' || h.event === 'loop.phase.wait_done');
  const closesPhaseWork = (h) => {
    if (h.phaseId !== phaseId) return false;
    if (h.event === 'loop.phase.passed' || h.event === 'loop.phase.failed') return true;
    if (
      h.event === 'loop.paused' ||
      h.event === 'loop.gate.waiting' ||
      h.event === 'loop.needs_human' ||
      h.event === 'loop.phase.waiting' ||
      h.event === 'loop.stopped'
    ) {
      return true;
    }
    return RUN_SEGMENT_END_EVENTS.has(h.event);
  };
  const resumesPhase = (h) =>
    h.phaseId === phaseId && RUN_SEGMENT_START_EVENTS.has(h.event);

  for (const h of hist) {
    if (!h || !h.event) continue;
    const at = Date.parse(h.at);
    if (!Number.isFinite(at)) continue;
    if (opensPhase(h)) {
      if (open != null && lastAt != null) total += Math.max(0, lastAt - open);
      open = at;
      sawPhaseStart = true;
    } else if (closesPhaseWork(h)) {
      if (open != null) {
        total += Math.max(0, at - open);
        open = null;
      }
    } else if (resumesPhase(h)) {
      if (open != null && lastAt != null) total += Math.max(0, lastAt - open);
      open = at;
      sawPhaseStart = true;
    }
    lastAt = at;
  }

  if (!sawPhaseStart) return null;

  const ps = state.phases && state.phases[phaseId];
  const stillRunning = ps && ps.status === 'running' && state.phaseId === phaseId;

  if (open != null && !opts.closedOnly) {
    if (stillRunning) {
      total += Math.max(0, elapsedEndMs(state, nowMs) - open);
    } else if (lastAt != null) {
      total += Math.max(0, lastAt - open);
    }
  }
  return total;
}

function closePhaseRunSegment(phaseState, state, endIso = nowIso()) {
  if (!phaseState) return;
  const phaseId = phaseState.id;
  if (phaseState.activeMs == null || !Number.isFinite(Number(phaseState.activeMs))) {
    const endMs = Date.parse(endIso) || Date.now();
    const prior =
      phaseId && state
        ? historyPhaseActiveMs(state, phaseId, endMs, { closedOnly: true })
        : null;
    phaseState.activeMs = prior != null ? prior : 0;
  }
  const seg = phaseState.runSegmentStartedAt ? Date.parse(phaseState.runSegmentStartedAt) : NaN;
  const end = Date.parse(endIso);
  if (Number.isFinite(seg) && Number.isFinite(end)) {
    phaseState.activeMs = Number(phaseState.activeMs) + Math.max(0, end - seg);
  }
  phaseState.runSegmentStartedAt = null;
}

function openPhaseRunSegment(phaseState, state, startIso = nowIso()) {
  if (!phaseState) return;
  const phaseId = phaseState.id;
  if (phaseState.runSegmentStartedAt) {
    closePhaseRunSegment(phaseState, state, state && state.updatedAt ? state.updatedAt : startIso);
  } else if (phaseState.activeMs == null || !Number.isFinite(Number(phaseState.activeMs))) {
    const startMs = Date.parse(startIso) || Date.now();
    const prior =
      phaseId && state
        ? historyPhaseActiveMs(state, phaseId, startMs, { closedOnly: true })
        : null;
    phaseState.activeMs = prior != null ? prior : 0;
  }
  phaseState.runSegmentStartedAt = startIso;
}

function closeCurrentPhaseRunSegment(state, endIso = nowIso()) {
  const ps = currentPhaseState(state);
  if (ps && ps.status === 'running') closePhaseRunSegment(ps, state, endIso);
}

function openCurrentPhaseRunSegment(state, startIso = nowIso()) {
  const ps = currentPhaseState(state);
  if (ps && ps.status === 'running') openPhaseRunSegment(ps, state, startIso);
}

/** Active run time in ms for a single phase (excludes paused wall time). */
function phaseActiveElapsedMs(state, phaseId, nowMs = Date.now()) {
  if (!state || !phaseId) return 0;
  const ps = state.phases && state.phases[phaseId];
  if (!ps) {
    const fromHistory = historyPhaseActiveMs(state, phaseId, nowMs);
    return fromHistory != null ? fromHistory : 0;
  }
  const closed = Number(ps.activeMs);
  if (ps.activeMs != null && Number.isFinite(closed)) {
    let open = 0;
    const seg = ps.runSegmentStartedAt ? Date.parse(ps.runSegmentStartedAt) : NaN;
    if (
      ps.status === 'running' &&
      state.phaseId === phaseId &&
      Number.isFinite(seg)
    ) {
      open = Math.max(0, elapsedEndMs(state, nowMs) - seg);
    }
    return Math.max(0, closed) + open;
  }
  const fromHistory = historyPhaseActiveMs(state, phaseId, nowMs);
  if (fromHistory != null) return fromHistory;
  return 0;
}

/** Close the open run segment (if any) into state.activeMs. */
function closeRunSegment(state, endIso = nowIso()) {
  if (!state) return;
  closeCurrentPhaseRunSegment(state, endIso);
  if (state.activeMs == null || !Number.isFinite(Number(state.activeMs))) {
    const prior = historyActiveMs(state, Date.parse(endIso) || Date.now(), { closedOnly: true });
    state.activeMs = prior != null ? prior : 0;
  }
  const seg = state.runSegmentStartedAt ? Date.parse(state.runSegmentStartedAt) : NaN;
  const end = Date.parse(endIso);
  if (Number.isFinite(seg) && Number.isFinite(end)) {
    state.activeMs = Number(state.activeMs) + Math.max(0, end - seg);
  }
  state.runSegmentStartedAt = null;
}

/**
 * Open a run segment when the runner starts or resumes. Legacy state gets
 * activeMs seeded from history; a segment left open by a crashed runner is
 * closed at its last update instead of counting the downtime.
 */
function openRunSegment(state, startIso = nowIso()) {
  if (!state) return;
  if (state.runSegmentStartedAt) {
    closeRunSegment(state, state.updatedAt || startIso);
  } else if (state.activeMs == null || !Number.isFinite(Number(state.activeMs))) {
    const prior = historyActiveMs(state, Date.parse(startIso) || Date.now(), { closedOnly: true });
    state.activeMs = prior != null ? prior : 0;
  }
  state.runSegmentStartedAt = startIso;
  openCurrentPhaseRunSegment(state, startIso);
}

function hoursElapsed(state, nowMs = Date.now()) {
  return activeElapsedMs(state, nowMs) / (3600 * 1000);
}

/** Hours counted toward budget.maxHours (per-continuation when baseline set). */
function hoursElapsedForBudget(state, nowMs = Date.now()) {
  return activeMsForBudget(state, nowMs) / (3600 * 1000);
}

function budgetExceeded(state) {
  const budget = (state.definition && state.definition.budget) || {};
  const contSuffix = continuationBudgetBaseline(state) ? ' (this continuation)' : '';
  const runsUsed = runsUsedForBudget(state);
  if (budget.maxRuns != null && runsUsed >= budget.maxRuns) {
    return `budget maxRuns exceeded (${runsUsed}/${budget.maxRuns})${contSuffix}`;
  }
  if (budget.maxHours != null) {
    const hours = hoursElapsedForBudget(state);
    if (hours >= budget.maxHours) {
      return `budget maxHours exceeded (${hours.toFixed(2)}/${budget.maxHours})${contSuffix}`;
    }
  }
  if (budget.maxPhases != null) {
    const n = (state.definition && state.definition.phases && state.definition.phases.length) || 0;
    if (n > budget.maxPhases) {
      return `budget maxPhases exceeded (${n}/${budget.maxPhases})`;
    }
  }
  if (budget.maxTokens != null) {
    if (
      !state.usage ||
      state.usage.totalTokens == null ||
      !Number.isFinite(Number(state.usage.totalTokens))
    ) {
      try {
        refreshLoopUsage(state);
      } catch (_) {
        /* ignore */
      }
    }
    const used = tokensForBudget(state);
    if (used != null && used >= budget.maxTokens) {
      return `budget maxTokens exceeded (${used}/${budget.maxTokens})${contSuffix}`;
    }
  }
  return null;
}

function readRecentStatusNotes(state, opts = {}) {
  const resolved = memory.resolveMemoryRepo(opts.env || process.env);
  if (!resolved || !resolved.path) return [];
  let root;
  try {
    root = fs.realpathSync(resolved.path);
  } catch (_) {
    return [];
  }
  const project =
    (state.definition && state.definition.project) ||
    projectLib.resolveProjectForCreate({
      cwd: state.definition && state.definition.cwd,
    }) ||
    'adhoc';
  const folder = memory.sanitizeFolderName(projectLib.canonicalProjectName(project));
  const notesDir = path.join(root, folder, 'status-notes');
  let names;
  try {
    names = fs.readdirSync(notesDir).filter((n) => n.endsWith('.md') && !n.startsWith('.'));
  } catch (_) {
    return [];
  }
  names.sort();
  const picked = names.slice(-Math.max(1, opts.limit || PLAN_NEXT_NOTES_CAP));
  const out = [];
  for (const name of picked) {
    try {
      const text = fs.readFileSync(path.join(notesDir, name), 'utf8');
      out.push({
        name,
        text: truncateText(memory.redactSensitive(text), 1200),
      });
    } catch (_) {
      /* ignore */
    }
  }
  return out;
}

function formatHistoryForPrompt(state, limit = PLAN_NEXT_HISTORY_CAP) {
  const hist = Array.isArray(state.history) ? state.history : [];
  const slice = hist.slice(-Math.max(1, limit));
  if (!slice.length) return '(no history yet)';
  return slice
    .map((h) => {
      const at = h.at || '';
      const ev = h.event || '';
      const phase = h.phaseId ? ` phase=${h.phaseId}` : '';
      const summary = h.summary ? ` — ${String(h.summary).slice(0, 200)}` : '';
      return `- ${at} ${ev}${phase}${summary}`;
    })
    .join('\n');
}

/**
 * Build the prompt for a plan-next phase. Extra phase.prompt is appended when set.
 */
function buildPlanNextPrompt(state, phase, outputPath, opts = {}) {
  const def = state.definition || {};
  const notes = readRecentStatusNotes(state, opts);
  const notesBlock =
    notes.length === 0
      ? '(no status notes)'
      : notes.map((n) => `### ${n.name}\n${n.text}`).join('\n\n');
  const schema = [
    'Write a single JSON object to the output file (overwrite). Schema:',
    '{',
    '  "done": false,',
    '  "phases": [',
    '    {',
    '      "id": "unique-id",',
    '      "title": "optional short human label (e.g. NPCs and dialog)",',
    '      "engine": "cursor|copilot|opencode",  // optional; defaults to loop engine',
    '      "session": "optional-session-title",',
    '      "prompt": "...",',
    '      "acceptance": "optional human-readable definition of done for this phase",',
    '      "eval": { "command": ["argv0", "..."], "exitCode": 0 },',
    '      "maxFixAttempts": 3,',
    '      "onPass": "none",',
    '      "force": true,  // optional; default false (no --allow-all-tools). Set true to edit files.',
    '      "gate": "approve" | "none"   // optional; defaults from loop plannedPhaseGate',
    '    }',
    '  ]',
    '}',
    '',
    'When the project goal and acceptance criteria are satisfied and no more',
    'phases are needed, write: { "done": true } (phases may be omitted or []).',
    'Eval commands must use files inside the project folder (no ../ paths or files elsewhere on disk).',
    'Plan from this prompt, the project files, and the loop history above; do not search other folders, other projects, or the aflt install for examples.',
    'Do not switch to plan mode. Do not commit unless the phase prompt requires it.',
  ].join('\n');

  const parts = [
    'You are the plan-next planner for an aflt loop.',
    'Propose the next phase(s) of work as JSON, or signal that the loop is done.',
    '',
    '## Loop',
    def.name || state.name || '',
    '',
    '## Goal',
    def.goal || '(not set)',
    '',
    '## Acceptance criteria',
    def.acceptance || '(not set)',
    '',
    '## Output file (write exactly here)',
    outputPath,
    '',
    '## Loop history (recent)',
    formatHistoryForPrompt(state),
    '',
    '## Recent status notes',
    notesBlock,
    '',
    '## Schema',
    schema,
  ];
  const improveModel = resolveImproveModel(phase, def);
  if (improveModel) {
    parts.push(
      '',
      '## Models',
      `Phases you propose run on model "${improveModel}" unless you set "model" on a phase. Only set one when a phase needs a different model.`
    );
  }
  const lockSummary = evalCoverage.protectedFixturesLockSummary(def);
  if (lockSummary) {
    parts.push(
      '',
      '## Protected eval assets',
      lockSummary,
      'If loop history shows loop.phase.protected_violation, the failure is never fixed by editing fixtures or scripts/eval — improve application/memory code instead.'
    );
  }
  if (phase && phase.prompt && String(phase.prompt).trim()) {
    parts.push('', '## Additional instructions', String(phase.prompt).trim());
  }
  return appendPhaseAcceptance(parts.join('\n'), phase, def);
}

/**
 * Parse and lightly validate plan-next.json contents.
 * @returns {{ ok: true, done: boolean, phases: object[] }|{ ok: false, error: string }}
 */
function parsePlanNextPayload(raw) {
  if (raw == null) return { ok: false, error: 'plan-next file is empty' };
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch (err) {
      return { ok: false, error: `invalid JSON: ${err.message}` };
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'plan-next root must be a JSON object' };
  }
  const done = Boolean(data.done);
  let phases = [];
  if (data.phases != null) {
    if (!Array.isArray(data.phases)) {
      return { ok: false, error: 'plan-next.phases must be an array when set' };
    }
    phases = data.phases;
  }
  if (!done && phases.length === 0) {
    return {
      ok: false,
      error: 'plan-next must set done:true or include a non-empty phases array',
    };
  }
  return { ok: true, done, phases };
}

function readPlanNextFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      return { ok: false, error: `plan-next file missing: ${filePath}` };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    return parsePlanNextPayload(raw);
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

/**
 * Normalize planned phase objects and insert them before the plan-next sentinel.
 * Applies plannedPhaseGate when gate is unset. Returns error string or null.
 */
function insertPlannedPhases(state, planNextIndex, rawPhases, opts = {}) {
  const definition = state.definition;
  const budget = definition.budget || {};
  const existing = definition.phases || [];
  const planNextPhase = existing[planNextIndex];
  if (!planNextPhase || planNextPhase.type !== 'plan-next') {
    return { ok: false, error: 'insertPlannedPhases: phase at index is not plan-next' };
  }

  const nextCount = existing.length + rawPhases.length;
  if (budget.maxPhases != null && nextCount > budget.maxPhases) {
    return {
      ok: false,
      error: `budget maxPhases exceeded (would be ${nextCount}/${budget.maxPhases})`,
    };
  }

  const seenIds = new Set(existing.map((p) => p.id));
  const normalized = [];
  const defaultGate =
    definition.plannedPhaseGate === 'none' ? null : 'approve';

  for (let i = 0; i < rawPhases.length; i++) {
    const raw = rawPhases[i] && typeof rawPhases[i] === 'object' ? { ...rawPhases[i] } : null;
    if (!raw) {
      return { ok: false, error: `planned phases[${i}]: must be an object` };
    }
    if (raw.gate == null && defaultGate) {
      raw.gate = defaultGate;
    } else if (raw.gate == null && definition.plannedPhaseGate === 'none') {
      // leave unset → no gate
    }
    raw.planned = true;
    // Improve rounds do not inherit the planner's model. They use their own
    // `model`, else plan-next `improveModel`, else definition `improveModel`,
    // else the usual loop model chain (definition.model → env → config).
    const improveModel = resolveImproveModel(planNextPhase, definition);
    if ((raw.model == null || String(raw.model).trim() === '') && improveModel) {
      raw.model = improveModel;
    }
    if (raw.type != null && String(raw.type).trim().toLowerCase() === 'plan-next') {
      return { ok: false, error: `planned phases[${i}]: cannot nest type plan-next` };
    }
    const norm = normalizePhase(raw, existing.length + i, {
      loopName: definition.name,
      engine: definition.engine,
      planned: true,
      force: definition.force === true,
    });
    if (!norm.ok) return { ok: false, error: norm.error };
    if (seenIds.has(norm.value.id)) {
      return { ok: false, error: `duplicate phase id from planner: ${norm.value.id}` };
    }
    seenIds.add(norm.value.id);
    if (norm.value.promptFile) {
      const pf = resolvePromptFilePath(norm.value.promptFile, {
        definitionDir: opts.definitionDir || (state.definitionPath ? path.dirname(state.definitionPath) : null),
        cwd: definition.cwd,
      });
      if (opts.checkPromptFiles !== false && !fs.existsSync(pf)) {
        return { ok: false, error: `planned phase ${norm.value.id}: promptFile not found: ${pf}` };
      }
      norm.value.promptFile = pf;
    }
    if (norm.value.eval && norm.value.eval.command != null) {
      norm.value.eval.command = resolveEvalCommandPaths(norm.value.eval.command, {
        definitionDir:
          opts.definitionDir ||
          (state.definitionPath ? path.dirname(state.definitionPath) : null),
      });
      // A planned check must run files inside the project: a path that climbs
      // out of it sends the agent searching the disk when the file is missing.
      const escaping = require('./loop-snapshot').escapingTokens(norm.value.eval.command, definition.cwd);
      if (escaping.length) {
        return {
          ok: false,
          error: `planned phase ${norm.value.id}: eval command uses ${escaping
            .map((e) => `${e.token} (${e.resolved})`)
            .join(', ')} outside the project folder ${definition.cwd}; use a check script inside the project`,
        };
      }
    }
    normalized.push(norm.value);
  }

  const before = existing.slice(0, planNextIndex);
  const after = existing.slice(planNextIndex + 1);
  definition.phases = [...before, ...normalized, planNextPhase, ...after];

  if (!state.phases || typeof state.phases !== 'object') state.phases = {};
  for (const p of normalized) {
    state.phases[p.id] = emptyPhaseState(p);
  }

  state.phaseIndex = planNextIndex;
  state.phaseId = normalized[0].id;
  state.attempt = 0;
  state.step = 'run';
  state.updatedAt = nowIso();

  return { ok: true, inserted: normalized.map((p) => p.id) };
}

/** Model for planner-inserted phases that set none: plan-next phase, then definition. */
function resolveImproveModel(planNextPhase, definition) {
  if (planNextPhase && planNextPhase.improveModel) return planNextPhase.improveModel;
  if (definition && definition.improveModel) return definition.improveModel;
  return null;
}

function buildPlanNextFixPrompt(phase, outputPath, error, lastEval) {
  const detail = [
    'Do not switch to plan mode.',
    'Never use pkill/killall or pattern-matched kills; only stop PIDs you started.',
    'The previous plan-next output was missing or invalid. Fix it.',
    '',
    `## Output file`,
    outputPath,
    '',
    `## Error`,
    error || '(unknown)',
    '',
  ];
  if (lastEval && (lastEval.stdout || lastEval.stderr)) {
    detail.push(
      '## Previous file contents / notes',
      truncateText([lastEval.stdout, lastEval.stderr].filter(Boolean).join('\n'), FIX_OUTPUT_CAP),
      ''
    );
  }
  if (phase && phase.prompt && String(phase.prompt).trim()) {
    detail.push('## Additional instructions', String(phase.prompt).trim(), '');
  }
  return appendPhaseAcceptance(detail.join('\n'), phase);
}

function buildAcceptanceSummary(state) {
  const def = state.definition || {};
  const phases = def.phases || [];
  const lines = [
    `Goal: ${def.goal || '(not set)'}`,
    `Acceptance: ${def.acceptance || '(not set)'}`,
    `Phases: ${phases.length}`,
    '',
    'Phase results:',
  ];
  for (const p of phases) {
    const ps = (state.phases && state.phases[p.id]) || {};
    lines.push(
      `- ${p.id} (${p.type || 'run'}${p.planned ? ', planned' : ''}): ${ps.status || 'pending'}`
    );
  }
  return lines.join('\n');
}

/** Pick up stop requested by `requestStop` / CLI while async steps run. */
function mergeStopRequestedFromDisk(state, name, opts) {
  try {
    const disk = loadState(name, opts);
    if (disk && disk.stopRequested) state.stopRequested = true;
    if (disk && disk.pauseRequested) state.pauseRequested = true;
  } catch (_) {
    /* ignore */
  }
  return Boolean(state.stopRequested);
}

function mergePauseRequestedFromDisk(state, name, opts) {
  try {
    const disk = loadState(name, opts);
    if (disk && disk.pauseRequested) state.pauseRequested = true;
    if (disk && disk.stopRequested) state.stopRequested = true;
  } catch (_) {
    /* ignore */
  }
  return Boolean(state.pauseRequested);
}

async function finishIfStopRequested(state, name, env) {
  const pathOpts = env && env.AGENTFLEET_HOME ? { env } : {};
  mergeStopRequestedFromDisk(state, name, pathOpts);
  if (!state.stopRequested) return null;
  await markLoopStopped(state, 'stop requested', { env });
  return { ok: false, status: 'stopped', state };
}

/**
 * A blocked message written while this runner is alive lands in
 * needs-human-request.json. Consume it and stop on the needs_human path
 * (same human wait as an approval gate: the CLI exits 3).
 */
async function finishIfNeedsHumanRequested(state, name, env) {
  const loopOpts = env && env.AGENTFLEET_HOME ? { env } : {};
  const file = path.join(loopDir(name, loopOpts), NEEDS_HUMAN_REQUEST_FILENAME);
  let req = null;
  try {
    if (fs.existsSync(file)) req = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    req = null;
  }
  if (!req || !req.messageId) return null;
  const lock = readLockInfo(name, loopOpts);
  if (req.at && lock && lock.at) {
    const reqAt = Date.parse(req.at);
    const lockAt = Date.parse(lock.at);
    if (Number.isFinite(reqAt) && Number.isFinite(lockAt) && reqAt < lockAt) {
      try {
        fs.unlinkSync(file);
      } catch (_) {
        /* ignore */
      }
      return null;
    }
  }
  const seen = Array.isArray(state.needsHumanMessageIds) ? state.needsHumanMessageIds : [];
  try {
    fs.unlinkSync(file);
  } catch (_) {
    /* ignore */
  }
  if (seen.includes(req.messageId)) return null;
  state.needsHumanMessageIds = seen.concat(req.messageId).slice(-20);
  return markLoopNeedsHuman(
    state,
    req.reason || 'blocked message',
    { phaseId: state.phaseId, attempt: state.attempt },
    { env }
  );
}

/**
 * Exit code for `aflt loop run` / `resume`. Approval gate and needs_human
 * are waiting (3). Other failures are 1.
 */
function loopCommandExitCode(result) {
  const state = result && result.state;
  const status = (state && state.status) || (result && result.status) || null;
  if (status === 'needs_human') return 3;
  if (state && state.gate && state.gate.waiting && result && result.ok !== false) return 3;
  if (!result || result.ok === false) return 1;
  return 0;
}

/**
 * A `blocked` message to or from a loop's agents. When the runner is alive,
 * ask it to stop via needs-human-request.json. Otherwise set needs_human now.
 * Always emits message.blocked when notify is configured. Does not resume anyone.
 * @returns {Promise<{ loops: object[] }>}
 */
function sessionBelongsToLoop(sessionId, state, sessions) {
  if (!sessionId) return false;
  const rootId = state && state.loopRootSessionId;
  if (rootId && String(sessionId) === String(rootId)) return true;
  const loopInbox = require('./loop-inbox');
  const agents = loopInbox.loopAgents(state);
  return agents.some((a) => a && String(a.id) === String(sessionId));
}

function noteBlockedMessage(message, { sessions = [], recipients = [], env, home } = {}) {
  if (!message || message.type !== 'blocked') return Promise.resolve({ loops: [] });
  const loopOpts = home ? { home } : env && env.AGENTFLEET_HOME ? { env } : {};
  const list = Array.isArray(sessions) ? sessions : [];
  const byId = new Map(list.filter((s) => s && s.id).map((s) => [s.id, s]));
  const involved = [];
  if (message.from && byId.has(message.from)) involved.push(byId.get(message.from));
  for (const r of recipients || []) {
    if (r && r.id) involved.push(r);
  }
  if (message.to && byId.has(message.to)) involved.push(byId.get(message.to));
  const names = new Set();
  for (const session of involved) {
    const name = loopNameForSession(session, list);
    if (name) names.add(name);
  }
  const results = [];
  const pending = [];
  for (const name of names) {
    let state = null;
    try {
      state = loadState(name, loopOpts);
    } catch (_) {
      state = null;
    }
    if (!state) {
      results.push({ loop: name, skipped: 'no-state' });
      continue;
    }
    if (TERMINAL_STATUSES.has(state.status)) {
      results.push({ loop: name, skipped: 'terminal' });
      continue;
    }
    const seen = Array.isArray(state.needsHumanMessageIds) ? state.needsHumanMessageIds : [];
    if (seen.includes(message.id)) {
      results.push({ loop: name, duplicate: true });
      continue;
    }
    if (!sessionBelongsToLoop(message.from, state, list)) {
      results.push({ loop: name, skipped: 'sender-not-in-loop' });
      continue;
    }
    const fromSession = byId.get(message.from) || null;
    const who = fromSession && fromSession.title ? fromSession.title : message.from;
    const reason = `blocked message ${message.id} from ${who}: ${String(message.text || '').slice(0, 240)}`;
    const notifySession = fromSession || {
      id: message.from || null,
      title: who || null,
      project: state.definition && state.definition.project,
      cwd: state.definition && state.definition.cwd,
      engine: state.definition && state.definition.engine,
    };
    try {
      notify.notifyMessage(notify.EVENTS.MESSAGE_BLOCKED, notifySession, {
        summary: `loop ${name} needs human: ${reason}`,
        exitStatus: 3,
        meta: {
          project: state.definition && state.definition.project,
          loop: name,
          messageId: message.id,
          taskId: message.taskId || null,
        },
      });
    } catch (_) {
      /* notify never breaks messaging */
    }
    let lock = null;
    try {
      lock = readLockInfo(name, loopOpts);
    } catch (_) {
      lock = null;
    }
    if (lock && lock.alive) {
      try {
        atomicWriteJson(path.join(loopDir(name, loopOpts), NEEDS_HUMAN_REQUEST_FILENAME), {
          messageId: message.id,
          reason,
          at: nowIso(),
          taskId: message.taskId || null,
          from: message.from || null,
        });
      } catch (err) {
        results.push({ loop: name, error: err.message });
        continue;
      }
      results.push({ loop: name, pending: true });
      continue;
    }
    const recorded = results.length;
    results.push({ loop: name, status: 'needs_human' });
    pending.push(
      markLoopNeedsHuman(
        state,
        reason,
        { phaseId: state.phaseId, attempt: state.attempt },
        {}
      ).then(() => {
        const fresh = loadState(name) || state;
        const ids = Array.isArray(fresh.needsHumanMessageIds) ? fresh.needsHumanMessageIds.slice() : [];
        if (!ids.includes(message.id)) ids.push(message.id);
        fresh.needsHumanMessageIds = ids.slice(-20);
        saveState(fresh);
        results[recorded] = { loop: name, status: 'needs_human' };
      })
    );
  }
  return Promise.all(pending).then(() => ({ loops: results }));
}

function loopNameForSession(session, sessions) {
  if (!session) return null;
  const tags = Array.isArray(session.tags) ? session.tags : [];
  if (session.loopName && (session.kind === 'loop' || tags.includes('loop-root'))) {
    return String(session.loopName);
  }
  const byId = new Map((sessions || []).filter((s) => s && s.id).map((s) => [s.id, s]));
  let current = session;
  const seen = new Set();
  while (current && current.parent && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.parent);
    if (!parent) break;
    const parentTags = Array.isArray(parent.tags) ? parent.tags : [];
    if (parent.loopName && (parent.kind === 'loop' || parentTags.includes('loop-root'))) {
      return String(parent.loopName);
    }
    current = parent;
  }
  if (tags.includes('loop-phase') || tags.includes('loop-worker') || tags.includes('loop')) {
    const name = tags.find(
      (t) => t !== 'loop' && t !== 'loop-phase' && t !== 'loop-root' && t !== 'loop-worker'
    );
    if (name) return String(name);
  }
  return null;
}

async function finishIfPauseRequested(state, name, env) {
  const pathOpts = env && env.AGENTFLEET_HOME ? { env } : {};
  mergePauseRequestedFromDisk(state, name, pathOpts);
  if (state.stopRequested) {
    await markLoopStopped(state, 'stop requested', { env });
    return { ok: false, status: 'stopped', state };
  }
  if (!state.pauseRequested) return null;
  await markLoopPaused(state, 'pause requested', { env });
  return { ok: true, status: 'paused', state };
}

/** Stop, needs-human, or pause — after the current run/eval step is recorded. */
async function finishIfInterruptRequested(state, name, env) {
  const stopped = await finishIfStopRequested(state, name, env);
  if (stopped) return stopped;
  const human = await finishIfNeedsHumanRequested(state, name, env);
  if (human) return human;
  const paused = await finishIfPauseRequested(state, name, env);
  if (paused) return paused;
  return null;
}

function truncateText(text, max = EVAL_OUTPUT_CAP) {
  const s = String(text == null ? '' : text);
  if (s.length <= max) return s;
  return s.slice(0, max - 14) + '\n…[truncated]';
}

/** First non-empty line of a multi-line git/tool error (for compact fail summaries). */
function firstErrorLine(err) {
  return (
    String(err == null ? '' : err)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) || 'unknown error'
  );
}

/** Human short duration for phase progress lines (e.g. 2m11s). */
function formatShortDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '0s';
  const sec = Math.round(n / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m${String(s).padStart(2, '0')}s` : `${m}m`;
}

/**
 * One stderr line per phase transition during `aflt loop run` (suppressed with --json).
 * Example: `[loop hello-aflt] m1 passed (1 attempt) · phase 2m11s · loop 42m41s`
 */
function printLoopPhaseProgress(state, phase, outcome, opts = {}) {
  if (opts.json || opts.quiet) return;
  const id = (phase && phase.id) || (state && state.phaseId) || '?';
  const ps = state && state.phases && phase ? state.phases[phase.id] : null;
  const attempts = ps && ps.attempts != null ? Number(ps.attempts) : state && state.attempt != null ? Number(state.attempt) : 0;
  const attemptLabel = `${Math.max(1, attempts || 1)} attempt${Math.max(1, attempts || 1) === 1 ? '' : 's'}`;
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const phaseElapsed = formatShortDuration(phaseActiveElapsedMs(state, id, nowMs));
  const loopElapsed = formatShortDuration(elapsedMsOf(state, nowMs));
  const line = `[loop ${state.name}] ${id} ${outcome} (${attemptLabel}) · phase ${phaseElapsed} · loop ${loopElapsed}\n`;
  try {
    process.stderr.write(line);
  } catch (_) {
    /* ignore */
  }
}

function buildFixPrompt(phase, evalResult, definition) {
  const out = truncateText(
    [evalResult.stdout, evalResult.stderr].filter(Boolean).join('\n'),
    FIX_OUTPUT_CAP
  );
  const coverageHint =
    evalResult.coverageFailure && evalResult.coverageFailure.message
      ? `\nFixture coverage must include every scoring tier (enough probes per tier) before eval assets are protected. ${evalResult.coverageFailure.message}\n`
      : '';
  const noScoreHint = evalResult.noScoreJson
    ? `\n${evalResult.noScoreJson}. The eval's stdout must end with exactly one JSON score object; send logs to stderr or a file.\n`
    : '';
  const gates = Array.isArray(evalResult.gateFailures) ? evalResult.gateFailures : [];
  const gatesBlock = gates.length
    ? [
        '',
        'Failed gates:',
        ...gates.map((f) => `- ${f.gate} (${f.kind}): ${f.reason}`),
        'These are the checks that failed, not necessarily the code; if a required tier is missing from the eval output, check the dataset/config that produces it before changing source.',
        '',
      ].join('\n')
    : '';
  return appendPhaseAcceptance(
    [
      'Do not switch to plan mode.',
      'Never use pkill/killall or pattern-matched kills; only stop PIDs you started.',
      PHASE_AGENT_GIT_GUARDRAIL,
      'The previous evaluation for this loop phase failed. Fix the issues so the eval passes.',
      ...(gatesBlock ? [gatesBlock] : []),
      coverageHint,
      noScoreHint,
      'Work only inside the project folder. If the eval command points at a file outside it that is missing, do not search the disk or create files elsewhere; say so in your reply and stop.',
      '',
      `## Phase`,
      phase.id,
      '',
      `## Eval exit code`,
      String(evalResult.code),
      '',
      `## Eval timed out`,
      evalResult.timedOut ? 'yes' : 'no',
      '',
      `## Eval output`,
      out || '(no output)',
      '',
    ].join('\n'),
    phase,
    definition
  );
}

/** Only the tail of very large eval output is scanned for JSON objects. */
const EVAL_JSON_SCAN_CAP = 2 * 1024 * 1024;

function tryParseJsonObject(s) {
  try {
    const data = JSON.parse(s);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (_) {
    return null;
  }
}

function looksLikeEvalScore(obj) {
  return Boolean(obj && (obj.overall != null || obj.tiers != null || obj.score != null));
}

/**
 * Index of the `}` that closes the `{` at `start`, or -1. String-aware
 * (quotes and backslash escapes), any nesting depth.
 */
function matchingBraceEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i += 1;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth += 1;
    } else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Last complete top-level JSON object in mixed text that JSON.parse accepts
 * and `accept(obj)` approves. Noise (TAP output, stray braces or quotes) may
 * surround it; a span that does not parse is skipped one `{` at a time.
 * @returns {object|null}
 */
function findLastJsonObject(text, accept = () => true) {
  let src = String(text || '');
  if (src.length > EVAL_JSON_SCAN_CAP) src = src.slice(src.length - EVAL_JSON_SCAN_CAP);
  let found = null;
  let i = src.indexOf('{');
  while (i !== -1) {
    const end = matchingBraceEnd(src, i);
    const obj = end === -1 ? null : tryParseJsonObject(src.slice(i, end + 1));
    if (obj) {
      if (accept(obj)) found = obj;
      i = src.indexOf('{', end + 1);
    } else {
      i = src.indexOf('{', i + 1);
    }
  }
  return found;
}

function parseEvalJsonFromText(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  return tryParseJsonObject(t) || findLastJsonObject(t, looksLikeEvalScore);
}

/**
 * Parse eval score JSON from command output. stdout alone first (whole text,
 * then the last score-like object in mixed output), then stderr, then both
 * streams combined.
 * @returns {object|null}
 */
function parseEvalJsonFromResult(result) {
  if (!result) return null;
  return (
    parseEvalJsonFromText(result.stdout) ||
    parseEvalJsonFromText(result.stderr) ||
    parseEvalJsonFromText(`${result.stdout || ''}\n${result.stderr || ''}`)
  );
}

/**
 * Failure reason when an eval contract (minOverall / minTiers / noRegress) is
 * set, the command exited as expected, and no score JSON could be parsed.
 * Returns null in every other case.
 */
function evalNoScoreJsonMessage(evalSpec, result) {
  if (!evalSpec || !result || !evalContractActive(evalSpec)) return null;
  if (result.timedOut || result.code !== evalSpec.exitCode) return null;
  if (parseEvalJsonFromResult(result)) return null;
  return noScoreJsonText(result);
}

/**
 * Last line of project eval/history.jsonl with an overall score (optional live-only).
 */
function readLastProjectEvalOverall(cwd, opts = {}) {
  if (!cwd) return null;
  const file = path.join(cwd, 'eval', 'history.jsonl');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
  const lines = raw.split('\n').filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const row = JSON.parse(lines[i]);
      if (!row || typeof row !== 'object') continue;
      if (opts.liveOnly && row.mode != null && String(row.mode).toLowerCase() !== 'live') continue;
      if (row.overall != null && Number.isFinite(Number(row.overall))) {
        return Math.round(Number(row.overall) * 1000) / 1000;
      }
    } catch (_) {
      /* skip bad line */
    }
  }
  return null;
}

function liveOverallScoresFromHistory(cwd) {
  if (!cwd) return [];
  const file = path.join(cwd, 'eval', 'history.jsonl');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!row || typeof row !== 'object') continue;
      if (row.mode != null && String(row.mode).toLowerCase() !== 'live') continue;
      if (row.overall != null && Number.isFinite(Number(row.overall))) {
        out.push(Math.round(Number(row.overall) * 1000) / 1000);
      }
    } catch (_) {
      /* skip */
    }
  }
  return out;
}

/**
 * Live overall to compare against for noRegress when the runner has not pinned
 * a phase baseline. Drops every trailing history row equal to currentOverall
 * (the eval often appends the current score before the gate runs).
 */
function baselineOverallForNoRegress(cwd, currentOverall) {
  const live = liveOverallScoresFromHistory(cwd);
  if (!live.length) return null;
  const cur =
    currentOverall != null && Number.isFinite(Number(currentOverall))
      ? Math.round(Number(currentOverall) * 1000) / 1000
      : null;
  let end = live.length;
  while (end > 0 && cur != null && live[end - 1] === cur) {
    end -= 1;
  }
  if (end === 0) return null;
  return live[end - 1];
}

/** Snapshot last live eval overall when a phase starts (noRegress floor for fix attempts). */
function captureNoRegressBaseline(cwd) {
  return readLastProjectEvalOverall(cwd, { liveOnly: true });
}

function noRegressBaselineForPhase(phase, phaseState, cwd) {
  if (!phase || !phase.eval || phase.eval.noRegress !== true) return null;
  if (
    phaseState &&
    phaseState.noRegressBaseline != null &&
    Number.isFinite(Number(phaseState.noRegressBaseline))
  ) {
    return Number(phaseState.noRegressBaseline);
  }
  return baselineOverallForNoRegress(cwd, null);
}

function evalOptsForPhase(phase, phaseState, cwd) {
  const opts = { cwd };
  if (phase && phase.eval && phase.eval.noRegress === true) {
    const baseline = noRegressBaselineForPhase(phase, phaseState, cwd);
    if (baseline != null) opts.baselineOverall = baseline;
  }
  return opts;
}

function evalContractActive(evalSpec) {
  if (!evalSpec) return false;
  return (
    evalSpec.minOverall != null ||
    (evalSpec.minTiers && Object.keys(evalSpec.minTiers).length) ||
    evalSpec.noRegress === true
  );
}

/**
 * A tier entry in eval JSON is either a bare number or an object carrying the
 * score ({ score, weight, passed, total }). Returns a finite number or null.
 */
function evalTierScore(entry) {
  const raw =
    entry && typeof entry === 'object' && !Array.isArray(entry) ? entry.score : entry;
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function noScoreJsonText(result) {
  const stdout = String((result && result.stdout) || '');
  const excerpt = JSON.stringify(stdout.slice(0, 200));
  return `eval output contained no parseable score JSON (stdout ${Buffer.byteLength(
    stdout,
    'utf8'
  )} bytes; first 200 chars: ${excerpt})`;
}

function finiteOverall(data) {
  return data && data.overall != null && Number.isFinite(Number(data.overall))
    ? Number(data.overall)
    : null;
}

function tierCountHint(data, tier) {
  const counts = data && data.counts && typeof data.counts === 'object' ? data.counts : null;
  if (!counts || !Object.prototype.hasOwnProperty.call(counts, tier)) return '';
  const n = counts[tier];
  if (Number(n) === 0) {
    return ` (counts.${tier}=0: the dataset may have no cases for this tier yet)`;
  }
  return ` (counts.${tier}=${JSON.stringify(n)})`;
}

/**
 * Every score-contract (minOverall / minTiers / noRegress) and passRegex gate
 * that failed, as `{ gate, kind, reason }`. Exit code and timeout are not
 * gates here; the contract is checked against whatever score JSON parsed.
 * @returns {Array<{gate: string, kind: string, reason: string}>}
 */
function evalGateFailures(evalSpec, result, opts = {}) {
  if (!evalSpec || !result) return [];
  const failures = [];
  const add = (gate, kind, reason) => failures.push({ gate, kind, reason });
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  const contract = evalContractActive(evalSpec);
  const data = contract ? parseEvalJsonFromResult(result) : null;
  if (contract && !data) {
    add('score', 'no_score_json', evalNoScoreJsonMessage(evalSpec, result) || noScoreJsonText(result));
  }
  if (contract && data) {
    const overall = finiteOverall(data);
    if (evalSpec.minOverall != null) {
      const min = Number(evalSpec.minOverall);
      if (overall == null) {
        add('minOverall', 'missing_overall', 'minOverall: eval output has no numeric "overall"');
      } else if (overall < min) {
        add('minOverall', 'below_min', `minOverall: ${overall} < ${min}`);
      }
    }
    if (evalSpec.minTiers && typeof evalSpec.minTiers === 'object') {
      const tiers = data.tiers && typeof data.tiers === 'object' ? data.tiers : null;
      if (!tiers) {
        add('minTiers', 'no_tiers', 'minTiers: eval output has no "tiers" object');
      } else {
        for (const [tier, minRaw] of Object.entries(evalSpec.minTiers)) {
          const min = Number(minRaw);
          const gate = `minTiers.${tier}`;
          const tierScore = evalTierScore(tiers[tier]);
          if (tierScore == null) {
            add(
              gate,
              'missing_tier',
              `${gate}: tier missing from eval output (needs >= ${min})${tierCountHint(data, tier)}`
            );
          } else if (tierScore < min) {
            add(gate, 'below_min', `${gate}: ${tierScore} < ${min}`);
          }
        }
      }
    }
    if (evalSpec.noRegress === true) {
      if (overall == null) {
        add('noRegress', 'missing_overall', 'noRegress: eval output has no numeric "overall"');
      } else {
        const baseline =
          opts.baselineOverall != null
            ? Number(opts.baselineOverall)
            : baselineOverallForNoRegress(opts.cwd, overall);
        if (baseline != null && overall < baseline) {
          add('noRegress', 'regressed', `noRegress: overall ${overall} < previous ${baseline}`);
        }
      }
    }
  }
  if (evalSpec.passRegex) {
    let re = null;
    try {
      re = new RegExp(evalSpec.passRegex);
    } catch (err) {
      add('passRegex', 'invalid_regex', `passRegex: invalid regex /${evalSpec.passRegex}/ (${err.message})`);
    }
    if (re && !re.test(combined)) {
      add('passRegex', 'no_match', `passRegex: output did not match /${evalSpec.passRegex}/`);
    }
  }
  if (failures.length && data && data.ok === true) {
    for (const f of failures) f.reason += ' (the scorer reported ok: true, but this gate failed)';
  }
  return failures;
}

/** `minTiers.reference (tier missing from eval output)` */
function gateFailureShort(f) {
  if (!f) return '';
  const gate = String(f.gate || '');
  let text = String(f.reason || '');
  if (text.startsWith(`${gate}: `)) text = text.slice(gate.length + 2);
  const cut = text.indexOf(' (');
  if (cut > 0) text = text.slice(0, cut);
  return text ? `${gate} (${text})` : gate;
}

function gateFailuresShortText(failures) {
  return (Array.isArray(failures) ? failures : []).map(gateFailureShort).join('; ');
}

function evalExitPrefix(evalSpec, result) {
  if (result.timedOut) return 'eval timed out; ';
  if (evalSpec && result.code !== evalSpec.exitCode) return `eval exit ${result.code}; `;
  return '';
}

function evalPassed(evalSpec, result, opts = {}) {
  if (result.timedOut) return false;
  if (result.code !== evalSpec.exitCode) return false;
  return evalGateFailures(evalSpec, result, opts).length === 0;
}

function isInfraEvalFailure(result, evalSpec) {
  if (!result) return false;
  if (result.timedOut) return true;
  if (evalSpec && Array.isArray(evalSpec.infraExitCodes) && evalSpec.infraExitCodes.includes(result.code)) {
    return true;
  }
  if (evalSpec && evalSpec.infraPattern) {
    const text = `${result.stdout || ''}\n${result.stderr || ''}`;
    try {
      if (new RegExp(evalSpec.infraPattern, 'i').test(text)) return true;
    } catch (_) {
      /* ignore */
    }
  }
  if (result.timedOut === false && result.code === 124) return true;
  return false;
}

function capturePhaseBaseSha(cwd) {
  return protectedPaths.headSha(cwd);
}

function resolvePlanNextTarget(phase) {
  if (!phase) return null;
  if (phase.targetOverall != null && Number.isFinite(Number(phase.targetOverall))) {
    return Number(phase.targetOverall);
  }
  if (phase.eval && phase.eval.targetOverall != null && Number.isFinite(Number(phase.eval.targetOverall))) {
    return Number(phase.eval.targetOverall);
  }
  return null;
}

/**
 * Run eval command. `command` is argv data (string → sh -c with one data arg).
 */
async function runEval(evalSpec, opts = {}) {
  const cwd = evalSpec.cwd
    ? path.resolve(opts.baseCwd || process.cwd(), expandUserPath(evalSpec.cwd))
    : opts.baseCwd || process.cwd();
  const timeoutMs = (evalSpec.timeoutSec || 300) * 1000;
  const command = resolveEvalCommandPaths(evalSpec.command, {
    definitionDir: opts.definitionDir || opts.baseDir || null,
  });
  let bin;
  let argv;
  if (Array.isArray(command)) {
    bin = command[0];
    argv = command.slice(1);
  } else {
    bin = '/bin/sh';
    argv = ['-c', String(command)];
  }
  const result = await runlib.spawnCaptured(bin, argv, {
    cwd,
    timeoutMs,
    env: opts.env || process.env,
    detached: false,
    forwardSignals: true,
  });
  return {
    code: result.timedOut ? 124 : result.code == null ? 1 : result.code,
    timedOut: Boolean(result.timedOut),
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    command: Array.isArray(evalSpec.command) ? evalSpec.command : ['/bin/sh', '-c', evalSpec.command],
    cwd,
  };
}

async function createEngineChatId(engineName, { cwd, title, env = process.env } = {}) {
  if (engineName === 'copilot') return { chatId: copilot.newSessionId() };
  if (engineName === 'opencode') {
    return { chatId: await opencode.createSession({ cwd, title }) };
  }
  const chatId = await cursor.createChat({ env });
  const out = { chatId };
  if (cursor.isUnifiedCursorCli(env)) out.cursorSessionStart = true;
  return out;
}

/**
 * Load a registry session by exact id when this run already bound one.
 * Fresh / new runs pass null and must create a new session (never reuse a
 * completed/failed peer by title across attempts).
 */
function loadBoundSession(existingSessionId) {
  if (!existingSessionId) return null;
  try {
    return registry.findExact(String(existingSessionId));
  } catch (_) {
    return null;
  }
}

/**
 * Ensure a stable loop-root registry session (role=master) so phase sessions
 * nest under it in History.
 *
 * Reuses `opts.existingSessionId` (state.loopRootSessionId) within a run /
 * resume. On a fresh run with no bound id, always creates a new root — never
 * reuses an old completed/failed `loop-<name>` by title.
 */
async function ensureLoopRootSession(definition, opts = {}) {
  const title = `loop-${definition.name}`;
  let session = loadBoundSession(opts.existingSessionId);
  if (session) {
    // Best-effort: fill parent/role if an older root was created without them.
    const patch = {};
    if (!session.role) patch.role = 'master';
    if (session.kind !== 'loop') patch.kind = 'loop';
    if (!session.loopName) patch.loopName = definition.name;
    if (!session.tags || !session.tags.includes('loop-root')) {
      const tags = Array.isArray(session.tags) ? session.tags.slice() : [];
      if (!tags.includes('loop')) tags.push('loop');
      if (!tags.includes(definition.name)) tags.push(definition.name);
      if (!tags.includes('loop-root')) tags.push('loop-root');
      patch.tags = tags;
    }
    if (Object.keys(patch).length) {
      try {
        session = registry.update(session.id, patch) || session;
      } catch (_) {
        /* ignore */
      }
    }
    return session;
  }

  // Container row only: no engine chat is created (nothing ever prompts it).
  // `engine` records the loop's default engine for display/usage grouping.
  const cwd = definition.cwd;
  const engineName = definition.engine || 'cursor';
  const entry = {
    title,
    chatId: loopContainer.newContainerChatId(),
    kind: 'loop',
    loopName: definition.name,
    cwd,
    branch: gitBranch(cwd),
    model: resolvePhaseModel(null, definition, opts.env) || null,
    prompt: null,
    tags: ['loop', definition.name, 'loop-root'],
    status: 'active',
    engine: engineName,
    role: 'master',
    parent: null,
  };
  if (definition.project) {
    entry.project = projectLib.canonicalProjectName(definition.project);
  } else {
    entry.project = projectLib.resolveProjectForCreate({
      cwd,
      cache: opts.projectCache || projectLib.createLookupCache(),
    });
  }
  return registry.add(entry);
}

/**
 * Ensure a registry session exists for the phase session title.
 * New phase sessions are workers parented to the loop root.
 *
 * Reuses `opts.existingSessionId` (phaseState.sessionId) within the same run
 * (including plan-next loops and mid-run resume). When unbound (fresh run),
 * always creates a new session — never reuses a completed/failed peer by title.
 */
async function ensureSession(phase, definition, opts = {}) {
  let session = loadBoundSession(opts.existingSessionId);
  if (session) {
    if ((session.engine || 'cursor') !== phase.engine) {
      throw new Error(
        `session "${phase.session}" is engine=${session.engine || 'cursor'}, phase wants ${phase.engine}`
      );
    }
    // Do not rewrite historical parent/role from tests or re-runs unless missing
    // and a loop root is available (opt-in fill for newly linked loops only).
    if ((!session.parent || !session.role) && opts.loopRoot && opts.loopRoot.id) {
      const patch = {};
      if (!session.parent) patch.parent = opts.loopRoot.id;
      if (!session.role) patch.role = 'worker';
      if (Object.keys(patch).length) {
        try {
          session = registry.update(session.id, patch) || session;
        } catch (_) {
          /* ignore */
        }
      }
    }
    const boundModel = resolvePhaseModel(phase, definition, opts.env);
    if (boundModel && session.model !== boundModel) {
      try {
        session = registry.update(session.id, { model: boundModel }) || session;
      } catch (_) {
        session = { ...session, model: boundModel };
      }
    }
    return session;
  }

  const cwd = definition.cwd;
  const created = await createEngineChatId(phase.engine, {
    cwd,
    title: phase.session,
    env: opts.env,
  });
  const loopRoot = opts.loopRoot || null;
  const entry = {
    title: phase.session,
    chatId: created.chatId,
    cwd,
    branch: gitBranch(cwd),
    model: resolvePhaseModel(phase, definition, opts.env) || null,
    prompt: null,
    tags: ['loop', definition.name, 'loop-phase'],
    status: 'active',
    engine: phase.engine,
    role: 'worker',
    parent: loopRoot && loopRoot.id ? loopRoot.id : null,
  };
  if (created.cursorSessionStart) entry.cursorSessionStart = true;
  if (definition.project) {
    entry.project = projectLib.canonicalProjectName(definition.project);
  } else {
    entry.project = projectLib.resolveProjectForCreate({
      cwd,
      cache: opts.projectCache || projectLib.createLookupCache(),
    });
  }
  return registry.add(entry);
}

/**
 * Files outside the worker cwd that a phase must write. Only plan-next writes
 * into the loop state dir (plan-next.json).
 */
function loopPhaseWriteGrants(phase, definition) {
  if (!phase || phase.type !== 'plan-next' || !definition || !definition.name) {
    return { addDirs: [], allowWritePaths: [] };
  }
  return {
    addDirs: [loopDir(definition.name)],
    allowWritePaths: [planNextOutputPath(definition.name)],
  };
}

/** Set when the Copilot account default model was unavailable this process. */
let copilotDefaultModelUnavailable = null;

/**
 * Headless one-shot for a loop phase (create/resume via registry + engine print).
 */
async function runSessionPrompt(session, prompt, phase, opts = {}) {
  const engineName = session.engine || phase.engine || 'cursor';
  const force = phase.force === true;
  const mode = phase.mode || null;
  const timeoutSec = phase.timeoutSec || opts.timeoutSec || 0;
  const idleTimeoutSec = resolveIdleTimeoutSec(phase, opts.definition, opts.env || process.env);
  const loopName = opts.definition && opts.definition.name ? opts.definition.name : null;
  const lastActivityWrite = {};
  const onActivity = (ms, source) => {
    if (!loopName || ms - (lastActivityWrite[source] || 0) < 15000) return;
    lastActivityWrite[source] = ms;
    recordLoopActivity(loopName, { at: ms, source, phaseId: phase.id || null });
  };
  let model =
    resolvePhaseModel(phase, opts.definition, opts.env) ||
    (session && session.model) ||
    null;
  // A previous phase in this process found the Copilot account default
  // unavailable: start on the fallback instead of failing again (still reported).
  let reusedFallback = null;
  if (!model && engineName === 'copilot' && copilotDefaultModelUnavailable) {
    model = copilotDefaultModelUnavailable.fallback;
    reusedFallback = { from: copilotDefaultModelUnavailable.model, to: model };
    registry.bestEffortUpdate(session.id, { model });
  }
  let sessionForEngine = model ? { ...session, model } : session;
  const allowAll = require('./permissions').sessionAllowAll(session, { env: opts.env || process.env });
  // Capture usage when possible. Cursor/OpenCode/Copilot request json
  // internally; the run log stores extracted text (same as aflt run).
  // Cursor uses stream-json so every event (thinking, tool calls + results,
  // replies) is kept for the making-of record (runs/<id>/engine/).
  const captureJson =
    engineName === 'cursor' || engineName === 'opencode' || engineName === 'copilot';
  const outputFormat = engineName === 'cursor' ? 'stream-json' : captureJson ? 'json' : 'text';
  ensureFleetWorkspaceDirs(sessionForEngine);
  const grants = loopPhaseWriteGrants(phase, opts.definition);
  for (const dir of grants.addDirs) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch (_) {
      /* ignore */
    }
  }

  let bin;
  let argvRun;
  if (engineName === 'cursor') {
    bin = cursor.resolveCursorBin();
    argvRun = cursor.buildPrintArgs(sessionForEngine, {
      prompt,
      mode,
      force,
      allowAll,
      outputFormat,
      trust: true,
      env: opts.env || process.env,
    });
  } else if (engineName === 'copilot') {
    bin = copilot.resolveCopilotBin();
    argvRun = copilot.buildPrintArgs(sessionForEngine, {
      prompt,
      force,
      allowAll,
      outputFormat,
      silent: true,
      ...grants,
    });
  } else if (engineName === 'opencode') {
    bin = opencode.resolveOpencodeBin();
    argvRun = opencode.buildPrintArgs(sessionForEngine, {
      prompt,
      force,
      outputFormat,
    });
  } else {
    throw new Error(`unsupported engine: ${engineName}`);
  }

  if (engineName === 'cursor') {
    const runEnv = { ...(opts.env || process.env), AGENTFLEET_CURSOR_BIN: bin };
    const trust = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome: require('./util').fleetDirFromEnv(runEnv),
      env: runEnv,
      bin,
      dryRun: Boolean(opts.dryRun),
      spawnSync: opts.spawnSync,
    });
    if (!trust.ok) {
      throw new Error(trust.error || 'could not trust space results directory for Grok CLI');
    }
  }

  const outPath = runlib.newRunLogPath(session.id, engineName);
  runlib.writeRunLogHeader(outPath, {
    argv: [bin, ...argvRun],
    cwd: session.cwd,
    kind: 'headless',
    prompt,
  });

  const runId = crypto.randomUUID();
  const runStartedAt = nowIso();
  registry.bestEffortUpdate(session.id, {
    lastOutput: outPath,
    lastPrompt: prompt,
    runHost: os.hostname(),
    runStartedAt,
    runId,
    stopRequested: false,
    runPid: null,
    runPgid: null,
    lastUsed: runStartedAt,
  });

  const streamRecorder =
    engineName === 'cursor' && outputFormat === 'stream-json' && opts.recordMakingOf !== false
      ? require('./making-of').createCursorStreamRecorder({
          sessionId: session.id,
          chatId: sessionForEngine.chatId || session.chatId || null,
          runStartedAt,
          phase: phase.id || null,
          env: opts.env || process.env,
        })
      : null;
  const spawnOpts = {
    cwd: session.cwd,
    timeoutMs: timeoutSec ? timeoutSec * 1000 : 0,
    idleTimeoutMs: idleTimeoutSec > 0 ? idleTimeoutSec * 1000 : 0,
    idleCheckMs: opts.idleCheckMs || 0,
    activityProbe: idleTimeoutSec > 0 && session.cwd ? () => newestMtimeMs(session.cwd) : null,
    onActivity,
    onStdout: streamRecorder ? (text) => streamRecorder.write(text) : null,
    env: loopName
      ? { ...(opts.env || process.env), AFLT_LOOP_AGENT: loopName }
      : opts.env || process.env,
    detached: true,
    forwardSignals: true,
    logPath: captureJson ? null : outPath,
    onSpawn: ({ pid, pgid }) => {
      registry.bestEffortUpdate(session.id, {
        runPid: pid,
        runPgid: pgid,
        runHost: os.hostname(),
        runStartedAt,
        runId,
        lastOutput: outPath,
      });
      if (loopName) {
        recordLockChildProcess(loopName, { pid, pgid });
      }
    },
  };
  const spawnOrMissing = async (args) => {
    try {
      return await runlib.spawnCaptured(bin, args, spawnOpts);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      // Missing CLI: surface as a failed run so the loop can classify it.
      return { code: 127, stdout: '', stderr: `spawn ${bin} ENOENT: ${err.message || ''}`, timedOut: false };
    }
  };
  if (loopName) recordLoopActivity(loopName, { source: 'start', phaseId: phase.id || null });
  let result;
  try {
    result = await spawnOrMissing(argvRun);
  } finally {
    if (streamRecorder) streamRecorder.close();
  }
  if (result && result.idleTimedOut) {
    const mins = Math.round((idleTimeoutSec / 60) * 10) / 10;
    const note = `aflt loop: ${phase.id || 'phase'}: no engine output or file change for ${mins} min (idleTimeoutSec ${idleTimeoutSec}); stopped the engine and its child processes`;
    result.stderr = `${result.stderr || ''}\n${note}\n`;
    try {
      process.stderr.write(note + '\n');
    } catch (_) {
      /* ignore */
    }
  }

  // Copilot with no pinned model uses the account default, which may not be
  // available to this account. Retry once on the fallback (default auto).
  if (engineName === 'copilot' && !model && !result.timedOut && result.code !== 0) {
    const unavailable = copilot.unavailableModelFromOutput(
      `${result.stdout || ''}\n${result.stderr || ''}`
    );
    const fallback = copilot.fallbackModel(opts.env || process.env);
    if (unavailable && fallback && unavailable !== fallback) {
      copilotDefaultModelUnavailable = { model: unavailable, fallback };
      model = fallback;
      sessionForEngine = { ...session, model };
      argvRun = copilot.buildPrintArgs(sessionForEngine, {
        prompt,
        force,
        allowAll,
        outputFormat,
        silent: true,
        ...grants,
      });
      registry.bestEffortUpdate(session.id, { model });
      result = await spawnOrMissing(argvRun);
      result.modelFallback = { from: unavailable, to: fallback };
    }
  }
  if (reusedFallback && result && !result.modelFallback) result.modelFallback = reusedFallback;

  // Raw engine output (before JSON parsing) for non-retryable error detection.
  const engineErrorText = `${result.stderr || ''}\n${result.stdout || ''}`.slice(-20000);

  // Best-effort usage capture for loop phases (does not change phase success).
  let loopDisplayStdout = result.stdout || '';
  let loopUsage = null;
  try {
    const usageLib = require('./usage');
    if (engineName === 'cursor' && captureJson) {
      const parsed = cursor.parseCursorPrintOutput(result.stdout || '', {
        format: outputFormat,
        model: model || null,
      });
      loopDisplayStdout = parsed.result != null ? parsed.result : loopDisplayStdout;
      loopUsage = parsed.usage;
    } else if (engineName === 'opencode' && captureJson) {
      const parsed = opencode.parseOpenCodeJsonOutput(result.stdout || '', {
        model: model || null,
      });
      loopDisplayStdout = parsed.result != null ? parsed.result : loopDisplayStdout;
      loopUsage = parsed.usage;
    } else if (engineName === 'copilot') {
      const parsed = copilot.parseCopilotJsonOutput(result.stdout || '', {
        model: model || null,
      });
      if (parsed.assistantText) loopDisplayStdout = parsed.assistantText;
      else if (parsed.usage && parsed.result) loopDisplayStdout = parsed.result;
      loopUsage = parsed.usage && parsed.usage.accuracy === 'reported' ? parsed.usage : loopUsage;
      const fromEvents = copilot.usageFromSessionEvents(sessionForEngine, {
        since: runStartedAt,
        env: opts.env,
        model: model || null,
      });
      loopUsage = usageLib.preferRicherUsage(loopUsage, fromEvents);
    }
    if (!loopUsage) {
      loopUsage = usageLib.estimateUsageFromText({
        prompt,
        reply: loopDisplayStdout,
        cli: engineName,
        model: model || null,
      });
    }
    if (captureJson) {
      runlib.writeRunLog(outPath, {
        argv: [bin, ...argvRun],
        cwd: session.cwd,
        stdout: loopDisplayStdout,
        stderr: result.stderr || '',
        code: result.timedOut ? 124 : result.code,
        signal: result.interruptedBy || result.signal || null,
        timedOut: result.timedOut,
        kind: 'headless',
        prompt,
        usage: loopUsage,
      });
    }
    try {
      const turnsLib = require('./turns');
      turnsLib.appendTurn(
        {
          sessionId: session.id,
          chatId: session.chatId || null,
          engine: engineName,
          source: 'headless-run',
          at: runStartedAt,
          prompt,
          reply: loopDisplayStdout,
          promptSource: 'loop-prompt',
          replySource: 'loop-stdout',
          engineEventId: `loop:${session.id}:${runId}`,
          usage: loopUsage || undefined,
        },
        // Avoid turn.captured notify/Doc Bot enqueue from loop phases — those
        // payloads lack loop.* fields and can keep the event loop pending.
        { skipEmit: true }
      );
    } catch (_) {
      /* ignore */
    }
    // Making-of: archive the engine's native record and write calls.jsonl.
    if (opts.recordMakingOf !== false) {
      require('./making-of').recordPhase({
        sessionId: session.id,
        chatId: sessionForEngine.chatId || session.chatId || null,
        engine: engineName,
        stdout: result.stdout || '',
        runStartedAt,
        phase: phase.id || null,
        env: opts.env || process.env,
      });
    }
    result.stdout = loopDisplayStdout;
    result.usage = loopUsage;
  } catch (_) {
    /* ignore usage capture */
  }

  const lastExit = result.timedOut
    ? 124
    : result.interruptedBy
      ? runlib.signalExitCode(result.interruptedBy)
      : result.code == null
        ? 1
        : result.code;

  const startPatch = cursor.clearCursorSessionStartPatch(session, lastExit) || {};
  registry.bestEffortUpdate(session.id, {
    lastRunAt: nowIso(),
    lastExit,
    lastOutput: outPath,
    lastPrompt: prompt,
    runPid: null,
    runPgid: null,
    runId,
    runStartedAt,
    lastUsed: nowIso(),
    ...startPatch,
  });

  return {
    code: lastExit,
    timedOut: Boolean(result.timedOut),
    idleTimedOut: Boolean(result.idleTimedOut),
    idleTimeoutSec: result.idleTimedOut ? idleTimeoutSec : undefined,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    engineErrorText,
    outPath,
    runId,
    interruptedBy: result.interruptedBy || null,
    modelFallback: result.modelFallback || null,
  };
}

function noteStamp(at = new Date()) {
  const d = at instanceof Date ? at : new Date(at);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const value = (type) => parts.find((part) => part.type === type).value;
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${value('year')}-${value('month')}-${value('day')}T${value('hour')}${value('minute')}${value('second')}${ms}`;
}

/**
 * Commit the files a loop transition just wrote, but only in a memory repo that
 * lives inside this fleet home (a space's own `memory/` folder). A memory repo
 * you registered somewhere else keeps its own commit policy: aflt never commits
 * there on its own. Best effort and quiet: with no git identity the files stay
 * uncommitted and one stderr line says so; any other failure is ignored.
 * @returns {boolean} whether a commit was made
 */
function commitMemoryCheckpoint(repoRoot, files, message, env) {
  try {
    const home = fs.realpathSync(fleetDirFromEnv(env));
    const rel = path.relative(home, repoRoot);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    if (!memory.isMemoryRepo(repoRoot)) return false;
    const result = memory.commitOwnedFiles(repoRoot, files, message, { env });
    memory.noteUncommittedOnce(repoRoot, result);
    return result.committed;
  } catch (_) {
    return false;
  }
}

/**
 * Append loop transition + optional status note. No-op without memoryRepo.
 * Inside a space's own memory repo the two files are committed too (`committed`).
 */
function recordMemoryTransition(state, entry, opts = {}) {
  const resolved = memory.resolveMemoryRepo(opts.env || process.env);
  if (!resolved || !resolved.path) {
    return { skipped: true, reason: 'no-memory-repo' };
  }
  let root;
  try {
    root = fs.realpathSync(resolved.path);
  } catch (_) {
    return { skipped: true, reason: 'memory-repo-missing' };
  }

  const project =
    (state.definition && state.definition.project) ||
    projectLib.resolveProjectForCreate({
      cwd: state.definition && state.definition.cwd,
    }) ||
    'adhoc';
  const folder = memory.sanitizeFolderName(projectLib.canonicalProjectName(project));
  const projectDir = path.join(root, folder);
  const afltDir = path.join(projectDir, memory.GENERATED_DIR);
  const notesDir = path.join(projectDir, 'status-notes');
  fs.mkdirSync(afltDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(notesDir, { recursive: true, mode: 0o700 });

  const event = {
    at: entry.at || nowIso(),
    loop: state.name,
    event: entry.event,
    phaseId: entry.phaseId || null,
    attempt: entry.attempt != null ? entry.attempt : null,
    summary: memory.redactSensitive(String(entry.summary || '')),
    status: state.status,
  };
  const timelinePath = path.join(afltDir, 'loop-timeline.jsonl');
  fs.appendFileSync(timelinePath, JSON.stringify(event) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });

  let notePath = null;
  if (entry.writeNote) {
    const slug = String(entry.noteSlug || entry.event || 'event')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    const filename = `${noteStamp(event.at)}-loop-${slug}.md`;
    const body = memory.redactSensitive(
      [
        `# Loop ${state.name}: ${entry.event}`,
        '',
        `At: ${event.at}`,
        `Project: ${folder}`,
        `Phase: ${event.phaseId || '—'}`,
        `Attempt: ${event.attempt != null ? event.attempt : '—'}`,
        `Loop status: ${state.status}`,
        '',
        event.summary || '_No summary._',
        '',
      ].join('\n')
    );
    notePath = path.join(notesDir, filename);
    fs.writeFileSync(notePath, body, { encoding: 'utf8', mode: 0o600 });
  }

  const committed = commitMemoryCheckpoint(
    root,
    [timelinePath, notePath],
    `memory: loop ${state.name} ${entry.event}${event.phaseId ? ` (${event.phaseId})` : ''}`,
    opts.env || process.env
  );

  return {
    committed,
    skipped: false,
    timelinePath,
    notePath: notePath
      ? path.relative(root, notePath).split(path.sep).join('/')
      : null,
    project: folder,
  };
}

function buildLoopNotifyPayload(event, state, opts = {}) {
  const def = state.definition || {};
  const cwdRaw = def.cwd != null ? String(def.cwd) : null;
  const phaseId = opts.phaseId != null ? opts.phaseId : state.phaseId;
  const payload = {
    event: String(event),
    sessionId: opts.sessionId != null ? String(opts.sessionId) : null,
    title: state.name,
    project: def.project || null,
    engine: opts.engine || def.engine || null,
    cwd: cwdRaw ? memory.redactSensitive(cwdRaw) : null,
    exitStatus: opts.exitStatus != null ? opts.exitStatus : null,
    timestamp: opts.timestamp || nowIso(),
    summary: notify.summarize(opts.summary != null ? opts.summary : ''),
    loop: state.name,
    phaseId: phaseId != null ? String(phaseId) : null,
    attempt: opts.attempt != null ? opts.attempt : state.attempt,
  };
  if (opts.errorKind) {
    payload.errorKind = String(opts.errorKind);
    payload.nonRetryable = opts.nonRetryable !== false;
  }
  if (opts.fromEngine) payload.fromEngine = String(opts.fromEngine);
  if (Array.isArray(opts.protectedViolation) && opts.protectedViolation.length) {
    payload.protectedViolation = opts.protectedViolation.map(String);
  }
  if (opts.bundle && typeof opts.bundle === 'object' && !Array.isArray(opts.bundle)) {
    for (const [k, v] of Object.entries(opts.bundle)) {
      if (v == null) continue;
      if (k === 'lastError' && typeof v === 'string') {
        payload[k] = notify.summarize(v, 2000);
      } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        payload[k] = v;
      } else if (Array.isArray(v)) {
        payload[k] = v.map(String);
      }
    }
  }
  return payload;
}

async function emitLoopNotify(event, state, opts = {}) {
  try {
    const cfg = opts.config || notify.resolveNotifyConfig(opts.env || process.env);
    if (!cfg.enabled) return { skipped: true };
    const payload = buildLoopNotifyPayload(event, state, opts);
    const queued = notify.enqueue(cfg, payload, {
      timeoutMs: opts.timeoutMs,
      unref: opts.unref === undefined ? false : opts.unref,
    });
    await notify.settleNotify(queued);
    return { ...queued, event, payload };
  } catch (err) {
    return {
      skipped: true,
      error: err && err.message ? err.message : String(err),
    };
  }
}

/** Commits since the phase began (phaseRunStartSha), including prior fix attempts. */
function agentCommitsSincePhaseStart(phaseState, cwd, env) {
  if (!phaseState || !cwd) return [];
  const start = phaseState.phaseRunStartSha || phaseState.runStartSha;
  if (!start) return [];
  return commitGate.revListAfter(cwd, start, env);
}

/** Record commits the agent made during a phase (since phaseRunStartSha). */
function recordAgentCommitsAfterRun(phaseState, cwd, env) {
  const shas = agentCommitsSincePhaseStart(phaseState, cwd, env);
  if (!shas.length) {
    delete phaseState.agentCommitted;
    return null;
  }
  phaseState.agentCommitted = shas;
  return shas;
}

/**
 * Before onPass: undo local agent commits (soft reset) or refuse under enforce.
 * Returns { ok, error?, undone?, shas? }.
 */
function reconcileAgentCommitsBeforeOnPass(phaseState, definition, phase, env) {
  const shas =
    phaseState && Array.isArray(phaseState.agentCommitted) ? [...phaseState.agentCommitted] : [];
  if (!shas.length) return { ok: true };
  const cwd = definition && definition.cwd;
  if (!cwd) return { ok: true, shas };
  const phaseStart = phaseState.phaseRunStartSha || phaseState.runStartSha;
  const gate = commitGate.activeGate(definition);
  const wantsCommit =
    phase.onPass === 'commit' && definition.allow && definition.allow.commit;
  const localOnly =
    phaseStart && commitGate.agentCommitsAreLocalOnly(cwd, phaseStart, env);

  if (wantsCommit && localOnly && phaseStart) {
    const reset = commitGate.softResetTo(cwd, phaseStart, env);
    if (reset.ok) {
      phaseState.agentCommitsUndone = {
        at: nowIso(),
        method: 'soft-reset',
        to: phaseStart,
        shas,
      };
      delete phaseState.agentCommitted;
      return { ok: true, undone: true, shas };
    }
  }

  if (gate && gate.mode === 'enforce') {
    return {
      ok: false,
      error: `agent committed during run (${shas.join(', ')}); commit gate enforce requires aflt to make the commit with verification trailers`,
    };
  }

  return { ok: true, undone: false, shas };
}

function onPassResultWhenNothingToCommit(action, opts = {}) {
  const agentShas = opts.agentCommittedShas;
  if (Array.isArray(agentShas) && agentShas.length) {
    return {
      ok: true,
      action,
      skipped: true,
      reason: 'agent-committed',
      agentCommitted: agentShas,
    };
  }
  return { ok: true, action, skipped: true, reason: 'nothing-to-commit' };
}

/**
 * onPass commit/merge under an active commitGate. Returns the usual onPass
 * result plus gate: { mode, warnings[], trailers, refused }. A refused result
 * is ok:false with refused:true (enforce only); the caller fails the phase.
 */
function runGatedOnPass(action, gate, definition, phase, opts = {}) {
  const env = opts.env || process.env;
  const cwd = definition.cwd;
  const phaseState = opts.phaseState || {};
  const warnings = [];
  const result = {
    ok: true,
    action,
    skipped: false,
    gate: { mode: gate.mode, warnings, trailers: null, refused: false },
  };
  const refuse = (error) => {
    result.ok = false;
    result.error = error;
    result.gate.refused = true;
    return result;
  };

  const missing = commitGate.missingTiers(gate, phaseState.verification);
  if (missing.length) {
    const msg = `commit gate: required tier(s) not recorded ok: ${missing.join(', ')}`;
    warnings.push(msg);
    if (gate.mode === 'enforce') return refuse(`${msg}; ${action} refused`);
  }

  const trailers = commitGate.buildTrailers(gate, {
    loop: definition.name,
    phaseId: phase.id,
    attempt: opts.attempt != null ? opts.attempt : 0,
    engine: opts.engine || phase.engine || definition.engine,
    model: phase.model || definition.model || null,
    verification: phaseState.verification,
  });
  const run = (args, timeout) =>
    spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, timeout });

  if (action === 'commit') {
    const add = run(['add', '-A'], 60_000);
    if (add.status !== 0) {
      result.ok = false;
      result.error = (add.stderr || add.stdout || 'git add failed').trim();
      return result;
    }
    const subject = `aflt loop ${definition.name} phase ${phase.id} passed`;
    const commit = run(['commit', '-m', subject, '-m', trailers], 60_000);
    const out = `${commit.stdout || ''}\n${commit.stderr || ''}`;
    if (commit.status !== 0 && /nothing to commit/i.test(out)) {
      return { ...onPassResultWhenNothingToCommit(action, opts), gate: result.gate };
    }
    if (commit.status !== 0) {
      result.ok = false;
      result.error = out.trim() || 'git commit failed';
      return result;
    }
    if (commit.status === 0) result.gate.trailers = trailers;
  } else {
    const before = commitGate.headSha(cwd, env);
    const merge = run(['merge', '--no-edit'], 120_000);
    if (merge.status !== 0) {
      result.ok = false;
      result.error = (merge.stderr || merge.stdout || 'git merge failed').trim();
      return result;
    }
    const after = commitGate.headSha(cwd, env);
    if (after && after !== before && commitGate.isMergeCommit(cwd, env)) {
      const amended = commitGate.amendTrailers(cwd, trailers, env);
      if (amended.ok) result.gate.trailers = trailers;
      else warnings.push(`commit gate: could not add trailers to merge commit: ${amended.error}`);
    }
  }

  const dirty = commitGate.dirtyPaths(cwd, env);
  if (dirty && dirty.length) {
    const msg = `commit gate: ${commitGate.describeDirty(dirty)}`;
    warnings.push(msg);
    if (gate.mode === 'enforce') return refuse(`${msg}; ${action} was made but phase is refused`);
  }
  return result;
}

function runOnPassAction(action, definition, phase, opts = {}) {
  if (!action || action === 'none') {
    return { ok: true, skipped: true, action: 'none' };
  }
  const allow = definition.allow || {};
  if (!allow[action]) {
    return {
      ok: true,
      skipped: true,
      action,
      reason: `allow.${action} is false`,
    };
  }
  const gate = commitGate.activeGate(definition);
  if (gate && (action === 'commit' || action === 'merge')) {
    return runGatedOnPass(action, gate, definition, phase, opts);
  }
  const cwd = definition.cwd;
  const msg = `aflt loop ${definition.name} phase ${phase.id} passed`;
  if (action === 'commit') {
    const add = spawnSync('git', ['-C', cwd, 'add', '-A'], {
      encoding: 'utf8',
      env: opts.env || process.env,
      timeout: 60_000,
    });
    if (add.status !== 0) {
      return {
        ok: false,
        action,
        error: (add.stderr || add.stdout || 'git add failed').trim(),
      };
    }
    const commit = spawnSync('git', ['-C', cwd, 'commit', '-m', msg], {
      encoding: 'utf8',
      env: opts.env || process.env,
      timeout: 60_000,
    });
    const out = `${commit.stdout || ''}\n${commit.stderr || ''}`;
    if (commit.status !== 0 && /nothing to commit/i.test(out)) {
      return onPassResultWhenNothingToCommit(action, opts);
    }
    if (commit.status !== 0) {
      return { ok: false, action, error: out.trim() || 'git commit failed' };
    }
    return { ok: true, action, skipped: false };
  }
  if (action === 'push') {
    const push = spawnSync('git', ['-C', cwd, 'push'], {
      encoding: 'utf8',
      env: opts.env || process.env,
      timeout: 120_000,
    });
    if (push.status !== 0) {
      return {
        ok: false,
        action,
        error: (push.stderr || push.stdout || 'git push failed').trim(),
      };
    }
    return { ok: true, action, skipped: false };
  }
  if (action === 'merge') {
    // Conservative: only merge when allow.merge; caller must be on a feature branch.
    const merge = spawnSync('git', ['-C', cwd, 'merge', '--no-edit'], {
      encoding: 'utf8',
      env: opts.env || process.env,
      timeout: 120_000,
    });
    if (merge.status !== 0) {
      return {
        ok: false,
        action,
        error: (merge.stderr || merge.stdout || 'git merge failed').trim(),
      };
    }
    return { ok: true, action, skipped: false };
  }
  return { ok: false, action, error: `unknown onPass action: ${action}` };
}

function markLoopFailed(state, reason, opts = {}) {
  state.status = 'failed';
  state.active = false;
  state.failedAt = nowIso();
  closeRunSegment(state, state.failedAt);
  state.pauseRequested = false;
  state.stopRequested = false;
  if (state.gate) state.gate = { ...state.gate, waiting: false };
  state.lastError = reason;
  appendHistory(state, {
    event: 'loop.failed',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: reason,
    ...(opts.errorKind ? { errorKind: opts.errorKind, nonRetryable: opts.nonRetryable !== false } : {}),
    ...(opts.protectedViolation ? { protectedViolation: opts.protectedViolation } : {}),
  });
  saveState(state);
  recordMemoryTransition(
    state,
    {
      event: 'loop.failed',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: reason,
      writeNote: true,
      noteSlug: 'failed',
    },
    opts
  );
  return emitLoopNotify(notify.EVENTS.LOOP_FAILED, state, {
    summary: reason,
    exitStatus: 1,
    ...opts,
  });
}

function definitionHasPlanNext(definition) {
  return Boolean(
    definition &&
      Array.isArray(definition.phases) &&
      definition.phases.some((p) => p && p.type === 'plan-next')
  );
}

function tailLines(text, maxLines = 40) {
  const lines = String(text == null ? '' : text)
    .split(/\r?\n/)
    .filter((l) => l.length || text === '\n');
  if (lines.length <= maxLines) return lines.join('\n').trim();
  return lines.slice(-maxLines).join('\n').trim();
}

function gitDiffStat(cwd, baseSha) {
  if (!cwd || !baseSha) return null;
  try {
    const r = spawnSync('git', ['-C', cwd, 'diff', '--stat', String(baseSha)], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    const out = `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}`.trim();
    return out || null;
  } catch (_) {
    return null;
  }
}

function resolveFailureTier(phaseState) {
  if (!phaseState || !Array.isArray(phaseState.verification) || !phaseState.verification.length) {
    return null;
  }
  const last = phaseState.verification[phaseState.verification.length - 1];
  return last && last.tier != null ? String(last.tier) : null;
}

/**
 * @param {object} state
 * @param {object} ctx
 * @returns {object}
 */
function buildNeedsHumanBundle(state, ctx = {}) {
  const name = state.name;
  const phaseId = ctx.phaseId != null ? String(ctx.phaseId) : state.phaseId;
  const phaseState = phaseId && state.phases ? state.phases[phaseId] : null;
  const def = state.definition || {};
  const cwd = def.cwd || null;
  const baseSha = (phaseState && phaseState.baseSha) || state.baseSha || null;
  const lastEval = phaseState && phaseState.lastEval;
  const lastRun = phaseState && phaseState.lastRun;
  let lastOutput = '';
  if (lastEval && (lastEval.stdout || lastEval.stderr)) {
    lastOutput = [lastEval.stdout, lastEval.stderr].filter(Boolean).join('\n');
  } else if (lastRun && (lastRun.stdout || lastRun.stderr)) {
    lastOutput = [lastRun.stdout, lastRun.stderr].filter(Boolean).join('\n');
  }
  if (ctx.lastOutput != null) lastOutput = String(ctx.lastOutput);
  const gateFailures =
    phaseState && Array.isArray(phaseState.gateFailures) ? phaseState.gateFailures : [];
  const engine =
    ctx.engine != null
      ? String(ctx.engine)
      : (phaseState && phaseState.engine) || def.engine || null;
  let model = ctx.model != null ? ctx.model : null;
  if (!model) {
    try {
      const phases = def.phases || [];
      const idx = phases.findIndex((p) => p && p.id === phaseId);
      model = resolvePhaseModel(phases[idx] || null, def, ctx.env || process.env);
    } catch (_) {
      model = null;
    }
  }
  return {
    loop: name,
    phaseId,
    tier: ctx.tier != null ? ctx.tier : resolveFailureTier(phaseState),
    attempt: ctx.attempt != null ? ctx.attempt : state.attempt,
    engine,
    model: model || null,
    errorKind: ctx.errorKind != null ? String(ctx.errorKind) : phaseState && phaseState.errorKind,
    gateFailures: gateFailures.map((f) => ({ ...f })),
    lastError: gateFailures.length
      ? `Failed gates: ${gateFailures.map((f) => f.reason).join('; ')}\n${tailLines(lastOutput, 40)}`
      : tailLines(lastOutput, 40),
    diffStat: gitDiffStat(cwd, baseSha),
    logPath: statePath(name),
    keptTempRepo: state.keptTempRepo || null,
    failedRounds: state.escalationFailedRounds || 0,
    nextStep: {
      resume: `aflt loop resume ${name}`,
      stop: `aflt loop stop ${name}`,
    },
  };
}

function recordPlanRoundFailure(state, phase) {
  if (!phase || !phase.planned) return;
  state.escalationFailedRounds = (state.escalationFailedRounds || 0) + 1;
}

function resetPlanRoundFailures(state, definition) {
  if (!definitionHasPlanNext(definition)) return;
  state.escalationFailedRounds = 0;
}

function escalationConfigured(definition) {
  return Boolean(definition && definition.escalation && typeof definition.escalation === 'object');
}

function shouldEscalateToHuman(state, ctx = {}) {
  const def = state.definition;
  if (!escalationConfigured(def)) return false;
  const esc = def.escalation;
  const immediate =
    ctx.exhaustedFixes ||
    ctx.nonRetryable ||
    ctx.commitGateRefused ||
    ctx.onPassFailed ||
    (Array.isArray(ctx.protectedViolation) && ctx.protectedViolation.length);
  if (immediate) return true;
  const limit =
    esc.afterFailedRounds != null && Number.isFinite(Number(esc.afterFailedRounds))
      ? Math.floor(Number(esc.afterFailedRounds))
      : 3;
  return (
    definitionHasPlanNext(def) &&
    (state.escalationFailedRounds || 0) >= limit
  );
}

function prepareResumeFromNeedsHuman(state) {
  if (!state || state.status !== 'needs_human') return;
  const phaseId = state.phaseId;
  const ps = phaseId && state.phases ? state.phases[phaseId] : null;
  if (ps && ps.status === 'failed') {
    ps.status = 'pending';
    ps.failedAt = null;
  }
  state.attempt = 0;
  const resumeAtEval =
    state.step === 'eval' && ps && ps.lastRun && ps.status === 'running';
  if (!resumeAtEval && state.step !== 'fix' && (state.step === 'eval' || state.step === 'fix')) {
    state.step = 'run';
  }
  state.needsHumanAt = null;
  state.active = true;
  state.stopRequested = false;
  state.pauseRequested = false;
}

async function markLoopNeedsHuman(state, reason, ctx = {}, opts = {}) {
  const def = state.definition || {};
  const eventName =
    (def.escalation && def.escalation.event) || DEFAULT_ESCALATION_EVENT;
  const bundle = buildNeedsHumanBundle(state, { ...ctx, env: opts.env });
  state.status = 'needs_human';
  state.active = false;
  state.needsHumanAt = nowIso();
  closeRunSegment(state, state.needsHumanAt);
  state.pauseRequested = false;
  state.stopRequested = false;
  if (state.gate) state.gate = { ...state.gate, waiting: false };
  state.lastError = reason;
  state.lastNeedsHumanBundle = bundle;
  appendHistory(state, {
    event: eventName,
    phaseId: bundle.phaseId,
    attempt: bundle.attempt,
    summary: reason,
    failedRounds: bundle.failedRounds,
    ...(ctx.errorKind ? { errorKind: ctx.errorKind, nonRetryable: ctx.nonRetryable !== false } : {}),
    ...(Array.isArray(ctx.protectedViolation) ? { protectedViolation: ctx.protectedViolation } : {}),
  });
  saveState(state);
  try {
    atomicWriteJson(needsHumanPath(state.name), bundle);
  } catch (err) {
    process.stderr.write(
      `WARNING: loop ${state.name}: could not write needs-human.json: ${err.message}\n`
    );
  }
  recordMemoryTransition(
    state,
    {
      event: eventName,
      phaseId: bundle.phaseId,
      attempt: bundle.attempt,
      summary: reason,
      writeNote: true,
      noteSlug: 'needs-human',
    },
    opts
  );
  const notifyOpts = {
    ...opts,
    phaseId: bundle.phaseId,
    attempt: bundle.attempt,
    engine: bundle.engine,
    summary: reason,
    exitStatus: 1,
    bundle,
    errorKind: bundle.errorKind,
    ...(ctx.protectedViolation ? { protectedViolation: ctx.protectedViolation } : {}),
  };
  await emitLoopNotify(eventName, state, notifyOpts);
  await emitLoopNotify(notify.EVENTS.LOOP_GATE_WAITING, state, {
    ...notifyOpts,
    summary: reason,
  });
  return { ok: false, status: 'needs_human', state, error: reason, bundle };
}

async function finishLoopAfterPhaseFailure(state, reason, ctx, opts = {}) {
  const phase = ctx.phase || null;
  recordPlanRoundFailure(state, phase);
  saveState(state);
  if (shouldEscalateToHuman(state, ctx)) {
    return markLoopNeedsHuman(state, reason, ctx, opts);
  }
  await markLoopFailed(state, reason, opts);
  return { ok: false, status: 'failed', state, error: reason };
}

function markLoopStopped(state, reason, opts = {}) {
  state.status = 'stopped';
  state.active = false;
  state.stoppedAt = nowIso();
  closeRunSegment(state, state.stoppedAt);
  state.stopRequested = false;
  state.pauseRequested = false;
  if (state.gate) state.gate = { ...state.gate, waiting: false };
  state.lastError = reason || 'stopped';
  appendHistory(state, {
    event: 'loop.stopped',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: reason || 'stopped',
  });
  saveState(state);
  resolveNeedsHumanFile(state.name, { status: 'stopped', resolvedBy: 'stop' }, opts);
  recordMemoryTransition(
    state,
    {
      event: 'loop.stopped',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: reason || 'stopped',
      writeNote: false,
    },
    opts
  );
  return emitLoopNotify(notify.EVENTS.LOOP_STOPPED, state, {
    summary: reason || 'stopped',
    exitStatus: null,
    ...opts,
  });
}

function markLoopPaused(state, reason, opts = {}) {
  state.status = 'paused';
  state.pausedAt = nowIso();
  closeRunSegment(state, state.pausedAt);
  state.pauseRequested = false;
  state.lastError = reason || 'paused';
  appendHistory(state, {
    event: 'loop.paused',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: reason || 'paused',
  });
  saveState(state, opts);
  recordMemoryTransition(
    state,
    {
      event: 'loop.paused',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: reason || 'paused',
      writeNote: false,
    },
    opts
  );
  return { ok: true, status: 'paused', state };
}

function markLoopCompleted(state, opts = {}) {
  state.status = 'completed';
  state.active = false;
  state.completedAt = nowIso();
  closeRunSegment(state, state.completedAt);
  state.pauseRequested = false;
  state.stopRequested = false;
  state.lastError = null;
  const summary =
    opts.summary != null && String(opts.summary).trim()
      ? String(opts.summary).trim()
      : 'all phases passed';
  appendHistory(state, {
    event: 'loop.completed',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary,
  });
  saveState(state);
  recordMemoryTransition(
    state,
    {
      event: 'loop.completed',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary,
      writeNote: true,
      noteSlug: opts.noteSlug || 'completed',
    },
    opts
  );
  return emitLoopNotify(notify.EVENTS.LOOP_COMPLETED, state, {
    summary,
    exitStatus: 0,
    ...opts,
  });
}

/**
 * Dry-run plan for a validated definition.
 */
function planDryRun(definition, definitionPath, opts = {}) {
  const env = opts.env || process.env;
  const allowAll = require('./permissions').allowAllDefault({ env }).value;
  const phases = definition.phases.map((p) => {
    const force = p.force === true;
    const model = resolvePhaseModel(p, definition, env);
    return {
      id: p.id,
      title: p.title || null,
      type: p.type || 'run',
      engine: p.type === 'script' ? null : p.engine,
      session: p.type === 'script' ? null : p.session,
      maxFixAttempts: p.maxFixAttempts,
      onPass: p.onPass,
      force,
      permission:
        p.type === 'script' ? 'no-agent' : allowAll ? 'allow-all' : force ? 'force' : 'restricted',
      model: model || null,
      gate: p.gate || null,
      planned: Boolean(p.planned),
      acceptance: p.acceptance || null,
      ...(Array.isArray(p.waitFor) && p.waitFor.length
        ? {
            waitFor: p.waitFor.map((d) => loopWaitFor.dependencyLabel(d)),
            waitTimeoutSec: p.waitTimeoutSec,
          }
        : {}),
      protected: protectedPaths.effectivePatterns(definition, p),
      eval:
        p.type === 'plan-next'
          ? { kind: 'plan-next-file' }
          : {
              command: p.eval.command,
              exitCode: p.eval.exitCode,
              passRegex: p.eval.passRegex,
            },
      promptPreview: p.prompt
        ? promptExcerpt(p.prompt, 200)
        : p.promptFile
          ? `(file) ${p.promptFile}`
          : p.type === 'plan-next'
            ? '(auto plan-next prompt)'
            : p.type === 'script'
              ? '(script step: no AI call)'
              : null,
      composedPromptPreview: (() => {
        if (p.type === 'script' || p.type === 'plan-next') return null;
        try {
          return promptExcerpt(loopPrompt.composePhasePromptBody(definition, p), 200);
        } catch (err) {
          return `(prompt error: ${err.message})`;
        }
      })(),
      promptFingerprint:
        p.type === 'script' || p.type === 'plan-next'
          ? null
          : (() => {
              try {
                return loopPrompt.phasePromptFingerprint(definition, p);
              } catch (_) {
                return null;
              }
            })(),
    };
  });
  return {
    ok: true,
    dryRun: true,
    name: definition.name,
    definitionPath: definitionPath || null,
    cwd: definition.cwd,
    workdirMode: (definition.workdir && definition.workdir.mode) || 'fresh',
    project: definition.project,
    engine: definition.engine,
    ...(definition.engines && definition.engines.length ? { engines: definition.engines } : {}),
    model: definition.model || null,
    resolvedModel: resolvePhaseModel(null, definition, env),
    permissions: allowAll ? 'allow-all' : permissionSummary(definition.phases),
    allow: definition.allow,
    budget: definition.budget,
    goal: definition.goal || null,
    acceptance: definition.acceptance || null,
    sharedPrompt: loopPrompt.sharedPromptSummary(definition),
    promptPreamble: definition.promptPreamble || null,
    promptPreambleFile: definition.promptPreambleFile || null,
    promptFooter: definition.promptFooter || null,
    promptFooterFile: definition.promptFooterFile || null,
    plannedPhaseGate: definition.plannedPhaseGate || DEFAULT_PLANNED_PHASE_GATE,
    phases,
  };
}

/** Readable problem when the engine's CLI is not installed, else null. */
function engineBinaryProblem(engineName, env = process.env) {
  const { which } = require('./util');
  if (engineName === 'cursor') {
    const info = cursor.describeCursorBin(env);
    if (!info.bin) {
      const ignored = info.ignoredAgent ? ` (ignored ${info.ignoredAgent}; not Cursor)` : '';
      return `engine cursor: cursor-agent not on PATH${ignored}. Install the Cursor CLI, set AGENTFLEET_CURSOR_BIN, or pick another engine (AGENTFLEET_ENGINE=copilot). See aflt doctor.`;
    }
  } else if (engineName === 'copilot') {
    if (!(env.AGENTFLEET_COPILOT_BIN || which('copilot', env))) {
      return 'engine copilot: copilot not on PATH. Install GitHub Copilot CLI (npm install -g @github/copilot) or set AGENTFLEET_COPILOT_BIN. See aflt doctor.';
    }
  } else if (engineName === 'opencode') {
    if (!(env.AGENTFLEET_OPENCODE_BIN || which('opencode', env))) {
      return 'engine opencode: opencode not on PATH. Install OpenCode or set AGENTFLEET_OPENCODE_BIN. See aflt doctor.';
    }
  }
  return null;
}

/**
 * Engine CLIs a live run needs that are not installed. Returns readable
 * problems (empty when every phase engine resolves). With a failover list
 * (`definition.engines`), a missing CLI is only a problem when no listed engine
 * is installed, because phases fail over to the next installed engine.
 */
function engineBinaryProblems(definition, env = process.env) {
  const engines = new Set(
    (definition.phases || []).map((p) => (p && p.engine) || definition.engine || 'cursor')
  );
  const failover = Array.isArray(definition.engines) ? definition.engines : [];
  for (const e of failover) engines.add(e);
  const problems = [];
  for (const engineName of engines) {
    const problem = engineBinaryProblem(engineName, env);
    if (problem) problems.push(problem);
  }
  if (failover.length && failover.some((e) => !engineBinaryProblem(e, env))) {
    return [];
  }
  return problems;
}

const FAILOVER_ERROR_KINDS = new Set([
  'cli_missing',
  'auth_required',
  'usage_limit',
  'rate_limit',
  'model_unavailable',
]);

/** Engine a phase is currently running on (after any failover). */
function phaseEffectiveEngine(phase, phaseState) {
  return (phaseState && phaseState.engine) || phase.engine;
}

/**
 * The phase as it runs now: after a failover the engine and session title are
 * swapped (sessions are engine-bound) and phase-level model is dropped, since
 * model names are engine-specific.
 */
function effectivePhase(phase, phaseState) {
  const engine = phaseEffectiveEngine(phase, phaseState);
  if (engine === phase.engine) return phase;
  return { ...phase, engine, session: `${phase.session}-${engine}`, model: null };
}

/**
 * Next installed engine from `definition.engines` that this phase has not tried.
 * Returns null when failover is not configured or no engine remains.
 */
function nextFailoverEngine(definition, phase, phaseState, isInstalled) {
  const list = Array.isArray(definition.engines) ? definition.engines : [];
  if (!list.length) return null;
  const tried = new Set([phase.engine, ...((phaseState && phaseState.triedEngines) || [])]);
  tried.add(phaseEffectiveEngine(phase, phaseState));
  return list.find((e) => !tried.has(e) && isInstalled(e)) || null;
}

/** Switch a phase to `toEngine` (fresh engine-bound session) and record it. */
async function applyEngineFailover(state, basePhase, phaseState, toEngine, info = {}) {
  const env = info.env;
  const from = phaseEffectiveEngine(basePhase, phaseState);
  const kind = info.kind || null;
  phaseState.triedEngines = Array.from(
    new Set([...(phaseState.triedEngines || []), basePhase.engine, from])
  );
  phaseState.failoverEngine = toEngine;
  phaseState.engine = toEngine;
  phaseState.sessionId = null;
  phaseState.sessionTitle = `${basePhase.session}-${toEngine}`;
  const detail = info.line ? `: ${info.line}` : '';
  const summary = `phase ${basePhase.id}: ${from} ${kind || 'error'}${detail}; failing over to ${toEngine}`;
  phaseState.failovers = [
    ...(phaseState.failovers || []),
    { at: nowIso(), from, to: toEngine, kind, line: info.line || null },
  ];
  appendHistory(state, {
    event: 'loop.engine.failover',
    phaseId: basePhase.id,
    attempt: state.attempt,
    summary,
    fromEngine: from,
    engine: toEngine,
    ...(kind ? { errorKind: kind } : {}),
  });
  saveState(state);
  recordMemoryTransition(
    state,
    {
      event: 'loop.engine.failover',
      phaseId: basePhase.id,
      attempt: state.attempt,
      summary,
      writeNote: false,
    },
    { env }
  );
  await emitLoopNotify(notify.EVENTS.LOOP_ENGINE_FAILOVER, state, {
    phaseId: basePhase.id,
    attempt: state.attempt,
    summary,
    engine: toEngine,
    fromEngine: from,
    ...(kind ? { errorKind: kind } : {}),
    env,
  });
}

const DEFAULT_WAIT_POLL_MS = 5000;
/** A waiting loop rewrites its state at least this often so viewers see it is alive. */
const WAIT_REFRESH_MS = 30_000;

function resolveWaitPollMs(opts = {}, env = process.env) {
  if (opts.pollMs != null && Number.isFinite(Number(opts.pollMs)) && Number(opts.pollMs) >= 0) {
    return Number(opts.pollMs);
  }
  const sec = Number(env && env.AFLT_LOOP_WAIT_POLL_SEC);
  if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  return DEFAULT_WAIT_POLL_MS;
}

function runnerAliveFor(name) {
  try {
    const info = readLockInfo(name);
    return Boolean(info && info.alive);
  } catch (_) {
    return false;
  }
}

/**
 * Wait for a phase's `waitFor` dependencies (other loops' phases, files) before
 * its agent step. Polls without any agent call; the run clock stops meanwhile.
 * Returns null when every dependency is met, else the runner result to return
 * (stopped, paused, or needs_human for a failed dependency, a wait cycle or a
 * timeout).
 */
async function waitForDependencies(state, phase, phaseState, name, opts = {}) {
  const env = opts.env || process.env;
  const pollMs = resolveWaitPollMs(opts, env);
  const cwd = state.definition.cwd;
  const pw = phaseState.wait && typeof phaseState.wait === 'object' ? phaseState.wait : {};
  phaseState.wait = pw;
  const startIso = nowIso();
  if (!pw.phaseStartedAt) pw.phaseStartedAt = startIso;
  // A resume after a timeout or a failed dependency gets a fresh time limit.
  if (!pw.startedAt || pw.haltedAt) {
    pw.startedAt = startIso;
    delete pw.haltedAt;
  }
  const ctx = {
    readLoop: (n) => loadState(n),
    statPath: (p) => {
      try {
        return fs.statSync(path.resolve(cwd, expandUserPath(p)));
      } catch (_) {
        return null;
      }
    },
    since: {
      phaseStart: Date.parse(pw.phaseStartedAt),
      loopStart: Date.parse(state.startedAt || pw.phaseStartedAt),
    },
  };
  const timeoutSec =
    phase.waitTimeoutSec != null ? phase.waitTimeoutSec : loopWaitFor.DEFAULT_WAIT_TIMEOUT_SEC;
  let announced = false;
  let lastSig = '';
  let lastSavedMs = 0;
  const halt = (reason, event, deps) => {
    pw.haltedAt = nowIso();
    state.waitFor = null;
    appendHistory(state, { event, phaseId: phase.id, attempt: state.attempt, summary: reason });
    saveState(state);
    return markLoopNeedsHuman(
      state,
      reason,
      {
        phaseId: phase.id,
        attempt: state.attempt,
        lastOutput: deps.map((d) => `${d.label}: ${d.reason}`).join('\n'),
      },
      { env }
    );
  };

  for (;;) {
    const stopped = await finishIfStopRequested(state, name, env);
    if (stopped) return stopped;
    const human = await finishIfNeedsHumanRequested(state, name, env);
    if (human) return human;
    const paused = await finishIfPauseRequested(state, name, env);
    if (paused) return paused;

    const ev = loopWaitFor.evaluateWaitFor(phase.waitFor, ctx);
    const nowMs = Date.now();
    if (ev.status === 'met') {
      pw.satisfiedAt = nowIso();
      state.waitFor = null;
      if (state.step === 'wait') state.step = 'run';
      if (announced) {
        openRunSegment(state);
        appendHistory(state, {
          event: 'loop.phase.wait_done',
          phaseId: phase.id,
          attempt: state.attempt,
          summary: `phase ${phase.id}: dependencies ready`,
        });
      }
      saveState(state);
      return null;
    }
    if (ev.status === 'blocked') {
      return halt(`phase ${phase.id} cannot start: ${ev.blocked.reason}`, 'loop.phase.wait_blocked', ev.deps);
    }

    const summary = `waiting on ${loopWaitFor.waitingOnText(ev.deps)}`;
    const sig = JSON.stringify(ev.deps.map((d) => [d.label, d.state, d.reason]));
    if (!announced || sig !== lastSig || nowMs - lastSavedMs >= WAIT_REFRESH_MS) {
      const first = !announced;
      const startedMs = Date.parse(pw.startedAt);
      state.step = 'wait';
      state.waitFor = {
        phaseId: phase.id,
        since: pw.startedAt,
        checkedAt: nowIso(),
        timeoutSec,
        timeoutAt:
          timeoutSec > 0 && Number.isFinite(startedMs)
            ? new Date(startedMs + timeoutSec * 1000).toISOString()
            : null,
        summary,
        deps: ev.deps,
      };
      if (first) {
        closeRunSegment(state);
        appendHistory(state, {
          event: 'loop.phase.waiting',
          phaseId: phase.id,
          attempt: state.attempt,
          summary: `phase ${phase.id}: ${summary}`,
        });
        process.stderr.write(
          `loop ${name}: phase ${phase.id} is ${summary}; no agent calls until it is ready\n`
        );
      }
      saveState(state);
      announced = true;
      lastSig = sig;
      lastSavedMs = nowMs;
    }

    const cycle = loopWaitFor.findWaitCycle(name, ev.deps, ctx.readLoop, runnerAliveFor);
    if (cycle) {
      return halt(
        `phase ${phase.id} cannot start: loops wait on each other (${cycle.join(' → ')})`,
        'loop.phase.wait_cycle',
        ev.deps
      );
    }
    const startedMs = Date.parse(pw.startedAt);
    if (timeoutSec > 0 && Number.isFinite(startedMs) && nowMs - startedMs >= timeoutSec * 1000) {
      return halt(
        `phase ${phase.id} timed out after ${formatShortDuration(nowMs - startedMs)} ${summary} (waitTimeoutSec ${timeoutSec})`,
        'loop.phase.wait_timeout',
        ev.deps
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

/**
 * Core runner. Holds the runner lock for the duration.
 */
async function runLoop(definition, opts = {}) {
  const env = opts.env || process.env;
  return loopPathStore.run({ env }, () => runLoopInner(definition, { ...opts, env }));
}

async function runLoopInner(definition, opts = {}) {
  const name = definition.name;
  const dryRun = Boolean(opts.dryRun);
  const env = opts.env || process.env;
  if (opts.forceTools) {
    for (const phase of definition.phases || []) phase.force = true;
    definition.force = true;
  }
  if (dryRun) {
    const plan = planDryRun(definition, opts.definitionPath, { env });
    const gate = applyWorkdirGate(definition, { ...opts, dryRun: true, env }, null);
    if (gate.skipped) return plan;
    if (!gate.ok) {
      return {
        ...plan,
        ok: false,
        errors: gate.errors,
        error: gate.error,
        warnings: gate.warnings,
        workdir: gate.workdir,
      };
    }
    // Warn (do not fail) when a phase engine CLI is missing; a live run refuses.
    const missingBins = gate.skipped ? [] : engineBinaryProblems(definition, env);
    warnStderr(missingBins);
    const dryWarnings = [].concat(gate.warnings || [], missingBins);
    return {
      ...plan,
      warnings: dryWarnings.length ? dryWarnings : undefined,
      workdir: gate.workdir,
    };
  }

  let existingForGate = null;
  if (!opts.fresh) {
    try {
      existingForGate = loadState(name);
    } catch (_) {
      existingForGate = null;
    }
  }
  const gate = applyWorkdirGate(definition, { ...opts, dryRun: false, env }, existingForGate);
  if (gate.ok && !gate.skipped) {
    const missing = engineBinaryProblems(definition, env);
    if (missing.length) {
      warnStderr(missing);
      return {
        ok: false,
        status: 'refused',
        errors: missing,
        error: missing.join('; '),
        cwd: definition.cwd,
        permissions: permissionSummary(definition.phases),
        workdir: gate.workdir,
      };
    }
  }
  if (!gate.ok) {
    return {
      ok: false,
      status: 'refused',
      errors: gate.errors,
      error: gate.error,
      warnings: gate.warnings,
      cwd: definition.cwd,
      permissions: permissionSummary(definition.phases),
      workdir: gate.workdir,
    };
  }

  let lock = null;
  try {
    lock = acquireRunnerLock(name, { env });
  } catch (err) {
    if (err && err.code === 'LOOP_BUSY') throw err;
    throw err;
  }

  const runPromptFn = typeof opts.runPrompt === 'function' ? opts.runPrompt : runSessionPrompt;
  const runEvalFn = typeof opts.runEval === 'function' ? opts.runEval : runEval;
  const ensureSessionFn =
    typeof opts.ensureSession === 'function' ? opts.ensureSession : ensureSession;
  const engineInstalledFn =
    typeof opts.engineInstalled === 'function'
      ? opts.engineInstalled
      : (engineName) => !engineBinaryProblem(engineName, env);
  // When tests inject ensureSession (no real engine), synthesize a loop root
  // without calling create-chat. Production uses ensureLoopRootSession.
  const ensureLoopRootFn =
    typeof opts.ensureLoopRootSession === 'function'
      ? opts.ensureLoopRootSession
      : typeof opts.ensureSession === 'function'
        ? async (definition) => ({
            id: `loop-root-${definition.name}`,
            title: `loop-${definition.name}`,
            engine: definition.engine || 'cursor',
            role: 'master',
            cwd: definition.cwd,
            status: 'active',
          })
        : ensureLoopRootSession;

  try {
    // Load first so a completed loop can return without mutating snapshots/state.
    let state = null;
    try {
      state = loadState(name);
    } catch (_) {
      state = null;
    }

    if (
      state &&
      state.status === 'completed' &&
      !opts.fresh &&
      !opts.forceRerun &&
      !opts.continue
    ) {
      const hint = completedHintForNewPhases(state, definition);
      if (hint) {
        try {
          process.stderr.write(`${hint}\n`);
        } catch (_) {
          /* ignore */
        }
      }
      return {
        ok: true,
        status: 'completed',
        state,
        message: 'loop already completed',
        ...(hint ? { hint } : {}),
      };
    }

    if (opts.continue) {
      if (!state) {
        return {
          ok: false,
          status: 'refused',
          error: `no loop state for "${name}"; run \`aflt loop run <file>\` first`,
        };
      }
      if (state.status !== 'completed') {
        return {
          ok: false,
          status: 'refused',
          state,
          error: continueRefuseMessage(state.status, name),
        };
      }
    }

    ensureLoopDir(name);

    const resuming = Boolean(opts.resume) || (state && state.status === 'running' && !opts.continue);
    let continuationPlan = null;
    let continuationRecord = null;

    if (opts.continue) {
      continuationPlan = planContinuation(state, definition);
      if (!continuationPlan.ok) {
        return {
          ok: false,
          status: 'refused',
          state,
          error: continuationPlan.error,
          nothingToDo: Boolean(continuationPlan.nothingToDo),
          plan: continuationPlan,
        };
      }
      continuationRecord = applyContinuationToState(state, continuationPlan, {
        definitionPath: opts.definitionPath || state.definitionPath,
      });
    } else if (!state || opts.fresh) {
      state = createInitialState(definition, { definitionPath: opts.definitionPath });
      removeModelRequest(name);
      configReload.removeRequest(loopDir(name));
    } else {
      // Keep definition from the new file when explicitly re-running; resume keeps stored def.
      // Completed loops never reach here (early return above).
      if (!opts.resume && opts.definitionPath) {
        removeModelRequest(name);
        configReload.removeRequest(loopDir(name));
        state.definition = definition;
        state.definitionPath = opts.definitionPath;
        for (const p of definition.phases) {
          if (!state.phases[p.id]) state.phases[p.id] = emptyPhaseState(p);
        }
      }
    }

    // A live runner acquired the lock — clear prior dead-runner recovery bookkeeping.
    if (state && state.runnerRecovery) {
      clearRunnerRecovery(state);
    }

    if (opts.definitionPath && !opts.continue) {
      try {
        atomicWriteJson(definitionSnapshotPath(name), state.definition || definition);
      } catch (_) {
        /* ignore */
      }
    }

    // Copy prompt files and outside check scripts into the loop state dir so
    // resume never depends on files outside the project or the space.
    try {
      const snap = require('./loop-snapshot');
      const targets = [state.definition];
      if (definition && definition !== state.definition) targets.push(definition);
      for (const d of targets) {
        const r = snap.snapshotLoopFiles(d, loopDir(name), {
          phaseStatus: state.phases,
          skipPassed: false,
        });
        printWarnings(r.warnings);
        try {
          loopHoldout.snapshotHoldoutScorer(d, loopDir(name));
        } catch (_) {
          /* best-effort */
        }
      }
      saveState(state);
      atomicWriteJson(definitionSnapshotPath(name), state.definition);
    } catch (_) {
      /* best-effort; prompts still resolve from promptFile */
    }

    const definitionDir =
      opts.definitionDir ||
      (opts.definitionPath
        ? path.dirname(opts.definitionPath)
        : state.definitionPath
          ? path.dirname(state.definitionPath)
          : null);

    let loopRoot = null;
    try {
      loopRoot = await ensureLoopRootFn(state.definition || definition, {
        env,
        existingSessionId: state.loopRootSessionId || null,
      });
      if (loopRoot && loopRoot.id) {
        state.loopRootSessionId = loopRoot.id;
        state.loopRootSessionTitle = loopRoot.title || `loop-${name}`;
        saveState(state);
      }
    } catch (_) {
      /* best-effort; phases can still run without a root */
    }

    if (state.stopRequested && (state.status === 'running' || state.status === 'paused')) {
      await markLoopStopped(state, 'stop requested before resume', { env });
      return { ok: false, status: 'stopped', state };
    }

    if (state.pauseRequested && state.status !== 'paused') {
      await markLoopPaused(state, 'pause requested before resume', { env });
      return { ok: true, status: 'paused', state };
    }

    const continuing = Boolean(opts.continue);
    const starting = !continuing && (state.status !== 'running' || !state.startedAt);
    state.status = 'running';
    state.waitFor = null;
    state.stopRequested = false;
    state.pauseRequested = false;
    state.lastError = null;
    resolveNeedsHumanFile(name, {
      status: 'running',
      resolvedBy: continuing ? 'continue' : opts.resume ? 'resume' : 'run',
    });
    if (starting || continuing || !state.startedAt) {
      state.startedAt = state.startedAt || nowIso();
    }
    openRunSegment(state);
    if (starting || continuing || !state.baseSha) {
      state.baseSha = state.baseSha || protectedPaths.headSha(state.definition.cwd);
    }
    if (continuing) {
      const added = (continuationRecord && continuationRecord.addedPhaseIds) || [];
      const summary =
        continuationPlan && continuationPlan.reason === 'acceptance-only'
          ? 'loop continued (acceptance-only)'
          : `loop continued (+${added.length} phase(s)${added.length ? `: ${added.join(', ')}` : ''})`;
      appendHistory(state, {
        event: 'loop.continued',
        phaseId: state.phaseId,
        attempt: state.attempt,
        summary,
        addedPhaseIds: added,
        reason: continuationPlan ? continuationPlan.reason : 'new-phases',
      });
      saveState(state);
      recordMemoryTransition(
        state,
        {
          event: 'loop.continued',
          phaseId: state.phaseId,
          attempt: 0,
          summary,
          writeNote: false,
        },
        { env }
      );
      // Reuse LOOP_STARTED notify (no separate LOOP_CONTINUED event).
      await emitLoopNotify(notify.EVENTS.LOOP_STARTED, state, {
        summary,
        env,
      });
    } else {
      appendHistory(state, {
        event: starting && !resuming ? 'loop.started' : 'loop.resumed',
        phaseId: state.phaseId,
        attempt: state.attempt,
        summary: starting && !resuming ? 'loop started' : 'loop resumed',
      });
      saveState(state);

      if (starting && !resuming) {
        recordMemoryTransition(
          state,
          {
            event: 'loop.started',
            phaseId: state.phaseId,
            attempt: 0,
            summary: 'loop started',
            writeNote: false,
          },
          { env }
        );
        await emitLoopNotify(notify.EVENTS.LOOP_STARTED, state, {
          summary: 'loop started',
          env,
        });
      }
    }

    const heartbeatMs =
      opts.heartbeatMs != null ? Number(opts.heartbeatMs) : resolveHeartbeatMs(env);
    let heartbeatTimer = null;
    if (Number.isFinite(heartbeatMs) && heartbeatMs > 0) {
      const tick = () => {
        emitLoopNotify(notify.EVENTS.LOOP_HEARTBEAT, state, {
          summary: `heartbeat phase=${state.phaseId || '-'} attempt=${state.attempt} step=${state.step}`,
          env,
          unref: true,
        }).catch(() => {});
      };
      heartbeatTimer = setInterval(tick, heartbeatMs);
      if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
    }

    try {
    // Re-read phases each iteration — plan-next may replace the array.
    while (state.phaseIndex < state.definition.phases.length) {
      const stoppedEarly = await finishIfStopRequested(state, name, env);
      if (stoppedEarly) return stoppedEarly;
      const humanEarly = await finishIfNeedsHumanRequested(state, name, env);
      if (humanEarly) return humanEarly;
      const pausedEarly = await finishIfPauseRequested(state, name, env);
      if (pausedEarly) return pausedEarly;
      applyReloadRequestFromDisk(state, name, env);
      const phases = state.definition.phases;

      const budgetErr = budgetExceeded(state);
      if (budgetErr) {
        await markLoopFailed(state, budgetErr, { env });
        return { ok: false, status: 'failed', state, error: budgetErr };
      }

      const upcoming = state.phases[phases[state.phaseIndex].id];
      if (!upcoming || (upcoming.status !== 'running' && upcoming.status !== 'passed')) {
        applyModelRequestFromDisk(state, name, env);
      }

      const basePhase = phases[state.phaseIndex];
      state.phaseId = basePhase.id;
      const phaseState = state.phases[basePhase.id] || emptyPhaseState(basePhase);
      state.phases[basePhase.id] = phaseState;
      // After an infrastructure failover the phase runs on another engine.
      const phase = effectivePhase(basePhase, phaseState);

      if (phaseState.status === 'passed') {
        state.phaseIndex += 1;
        state.attempt = 0;
        state.step = 'run';
        saveState(state);
        continue;
      }

      if (phaseState.status !== 'running') {
        phaseState.status = 'running';
        openPhaseRunSegment(phaseState, state);
        const deferBaseSha = phase.gate === 'approve' && !phaseState.gateApproved;
        if (!deferBaseSha) {
          phaseState.baseSha = capturePhaseBaseSha(state.definition.cwd);
        }
        if (phase.eval && phase.eval.noRegress === true) {
          phaseState.noRegressBaseline = captureNoRegressBaseline(state.definition.cwd);
        }
        appendHistory(state, {
          event: 'loop.phase.started',
          phaseId: phase.id,
          attempt: state.attempt,
          summary: `phase ${phase.id} started`,
        });
        saveState(state);
        recordMemoryTransition(
          state,
          {
            event: 'loop.phase.started',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: `phase ${phase.id} started`,
            writeNote: false,
          },
          { env }
        );
        await emitLoopNotify(notify.EVENTS.LOOP_PHASE_STARTED, state, {
          phaseId: phase.id,
          attempt: state.attempt,
          summary: `phase ${phase.id} started`,
          engine: phase.engine,
          env,
        });
      }

      // --- cross-loop dependencies (before the approval gate and any agent call) ---
      if (Array.isArray(phase.waitFor) && phase.waitFor.length) {
        if (!(phaseState.wait && phaseState.wait.satisfiedAt)) {
          const waited = await waitForDependencies(state, phase, phaseState, name, {
            env,
            pollMs: opts.waitPollMs,
          });
          if (waited) return waited;
        }
      } else if (state.step === 'wait') {
        state.step = 'run';
        saveState(state);
      }

      // --- approval gate (before run/fix/eval for this phase) ---
      if (phase.gate === 'approve' && !phaseState.gateApproved) {
        try {
          const disk = loadState(name);
          if (
            disk &&
            disk.phases &&
            disk.phases[phase.id] &&
            disk.phases[phase.id].gateApproved
          ) {
            phaseState.gateApproved = true;
            if (disk.gate) state.gate = disk.gate;
          }
        } catch (_) {
          /* ignore */
        }
      }
      if (phase.gate === 'approve' && !phaseState.gateApproved) {
        const stoppedAtGate = await finishIfStopRequested(state, name, env);
        if (stoppedAtGate) return stoppedAtGate;
        const humanAtGate = await finishIfNeedsHumanRequested(state, name, env);
        if (humanAtGate) return humanAtGate;
        const pausedAtGate = await finishIfPauseRequested(state, name, env);
        if (pausedAtGate) return pausedAtGate;

        state.status = 'waiting';
        state.step = 'gate';
        state.gate = {
          phaseId: phase.id,
          waiting: true,
          at: nowIso(),
        };
        // Waiting for a human is not run time.
        closeRunSegment(state, state.gate.at);
        let gateCost = null;
        try {
          gateCost = costSoFar(state);
        } catch (_) {
          gateCost = null;
        }
        if (gateCost) state.gate.costSoFar = gateCost;
        const gateSummary =
          `waiting for approval before phase ${phase.id}` +
          (gateCost ? `; cost so far: ${gateCost.text}` : '');
        state.active = true;
        appendHistory(state, {
          event: 'loop.gate.waiting',
          phaseId: phase.id,
          attempt: state.attempt,
          summary: gateSummary,
        });
        saveState(state);
        recordMemoryTransition(
          state,
          {
            event: 'loop.gate.waiting',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: `waiting for approval before phase ${phase.id}`,
            writeNote: false,
          },
          { env }
        );
        await emitLoopNotify(notify.EVENTS.LOOP_GATE_WAITING, state, {
          phaseId: phase.id,
          attempt: state.attempt,
          summary: gateSummary,
          engine: phase.engine,
          env,
          bundle: gateCost
            ? {
                costSoFar: gateCost.text,
                costKnown: gateCost.costKnown,
                credits: gateCost.credits,
                usd: gateCost.usd,
                activeHours: gateCost.activeHours,
                totalTokens: gateCost.totalTokens,
                runsUsed: gateCost.runsUsed,
              }
            : null,
        });
        return { ok: true, status: 'waiting', state, gate: state.gate };
      }

      if (phaseState.gateApproved && !phaseState.baseSha) {
        phaseState.baseSha = capturePhaseBaseSha(state.definition.cwd);
        saveState(state);
      }

      // Script phase: no engine, session or prompt. Its eval command is the
      // step (e.g. seed a scaffold); a failure fails the phase (no fix attempts).
      const isScript = phase.type === 'script';
      if (isScript && (state.step === 'run' || state.step === 'fix' || state.step === 'gate')) {
        phaseState.lastRun = {
          at: nowIso(),
          code: 0,
          timedOut: false,
          stdout: '',
          stderr: '',
          outPath: null,
          runId: null,
          kind: 'script',
        };
        phaseState.engine = null;
        state.step = 'eval';
        saveState(state);
      }

      // Start on the next installed engine when this phase's CLI is missing.
      if (!isScript && !engineInstalledFn(phase.engine)) {
        const nextEngine = nextFailoverEngine(
          state.definition,
          basePhase,
          phaseState,
          engineInstalledFn
        );
        if (nextEngine) {
          await applyEngineFailover(state, basePhase, phaseState, nextEngine, {
            kind: 'cli_missing',
            line: `${phase.engine} CLI not found`,
            env,
          });
          continue;
        }
      }

      let session;
      try {
        if (isScript) {
          session = { id: null, title: null, engine: null, cwd: state.definition.cwd };
        } else {
          session = await ensureSessionFn(phase, state.definition, {
            env,
            loopRoot,
            existingSessionId: phaseState.sessionId || null,
          });
          phaseState.sessionId = session.id;
          phaseState.sessionTitle = session.title;
          phaseState.engine = session.engine || phase.engine;
          saveState(state);
        }
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
        phaseState.failedAt = nowIso();
        await markLoopFailed(state, `phase ${phase.id}: session error: ${msg}`, { env });
        return { ok: false, status: 'failed', state, error: msg };
      }

      // After gate approval, continue from run (not gate).
      if (state.step === 'gate') {
        state.step = 'run';
        saveState(state);
      }

      const isPlanNext = phase.type === 'plan-next';
      const planOutPath = isPlanNext ? planNextOutputPath(name) : null;
      const phaseIndex = state.definition.phases.findIndex((p) => p && p.id === phase.id);
      const fromPhaseId =
        state.definition.protected && state.definition.protected.fromPhase
          ? state.definition.protected.fromPhase
          : null;
      const fromPhaseIndex = fromPhaseId
        ? protectedPaths.indexOfPhase(state.definition, fromPhaseId)
        : -1;
      const protectedGlobs = protectedPaths.effectivePatterns(state.definition, phase, {
        phaseIndex,
        fromPhaseIndex,
      });

      if (protectedGlobs.length && !phaseState.baseSha) {
        const reason = protectedPaths.baseShaFailureReason(state.definition.cwd);
        const msg = reason
          ? `phase ${phase.id}: protected paths need a git cwd with a base commit (${state.definition.cwd}; ${reason})`
          : `phase ${phase.id}: protected paths need a git cwd with a base commit (${state.definition.cwd})`;
        closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
        phaseState.failedAt = nowIso();
        await markLoopFailed(state, msg, { env });
        return { ok: false, status: 'failed', state, error: msg };
      }

      // --- run / fix prompt ---
      if (state.step === 'run' || state.step === 'fix') {
        let prompt;
        try {
          if (isPlanNext && state.step === 'run') {
            const target = resolvePlanNextTarget(phase);
            if (target != null) {
              const last = readLastProjectEvalOverall(state.definition.cwd, { liveOnly: true });
              if (last != null && last >= target) {
                ensureLoopDir(name);
                fs.writeFileSync(planOutPath, `${JSON.stringify({ done: true })}\n`);
                phaseState.lastRun = {
                  at: nowIso(),
                  code: 0,
                  timedOut: false,
                  stdout: `plan-next short-circuit: live overall ${last} >= target ${target}`,
                  stderr: '',
                  outPath: null,
                  runId: null,
                  kind: 'plan-next-short-circuit',
                };
                appendHistory(state, {
                  event: 'loop.plan_next.short_circuit',
                  phaseId: phase.id,
                  attempt: state.attempt,
                  summary: `plan-next skipped: live overall ${last} >= target ${target}`,
                });
                state.step = 'eval';
                saveState(state);
              }
            }
          }
          if (state.step === 'run' || state.step === 'fix') {
            if (isPlanNext) {
              ensureLoopDir(name);
              if (state.step === 'fix' && phaseState.lastEval) {
                prompt = buildPlanNextFixPrompt(
                  phase,
                  planOutPath,
                  phaseState.lastEval.stderr || phaseState.lastEval.stdout || 'invalid plan-next',
                  phaseState.lastEval
                );
              } else {
                prompt = buildPlanNextPrompt(state, phase, planOutPath, { env });
              }
            } else {
              prompt =
                state.step === 'fix' && phaseState.lastEval
                  ? buildFixPrompt(phase, phaseState.lastEval, state.definition)
                  : resolvePhasePrompt(phase, state.definition);
            }
          }
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
          phaseState.failedAt = nowIso();
          await markLoopFailed(state, msg, { env });
          return { ok: false, status: 'failed', state, error: msg };
        }

        if (state.step !== 'run' && state.step !== 'fix') {
          /* e.g. plan-next short-circuit moved to eval */
        } else {
        const stepBeforeRun = state.step;
        if (isPlanNext || stepBeforeRun === 'fix') {
          prompt = loopInbox.appendCoordinationDigest(state, prompt, { env });
        }
        if (!phaseState.phaseRunStartSha) {
          phaseState.phaseRunStartSha = commitGate.headSha(state.definition.cwd, env);
        }
        phaseState.runStartSha = commitGate.headSha(state.definition.cwd, env);
        const runResult = await runPromptFn(session, prompt, phase, {
          env,
          definition: state.definition,
        });
        if (runResult && runResult.modelFallback) {
          recordModelFallback(state, phase, runResult.modelFallback, { quiet: opts.quiet || opts.json });
        }
        state.runsUsed += 1;
        phaseState.attempts = (phaseState.attempts || 0) + 1;
        // A new worker run invalidates earlier verification results.
        phaseState.verification = [];
        phaseState.lastRun = {
          at: nowIso(),
          code: runResult.code,
          timedOut: runResult.timedOut,
          idleTimedOut: Boolean(runResult.idleTimedOut),
          stdout: truncateText(runResult.stdout || '', 4000),
          stderr: truncateText(runResult.stderr || '', 2000),
          outPath: runResult.outPath || null,
          runId: runResult.runId || null,
          kind: state.step,
          runStartSha: phaseState.runStartSha || null,
        };
        const agentShas = recordAgentCommitsAfterRun(phaseState, state.definition.cwd, env);
        if (agentShas && agentShas.length) {
          const agentSummary = `phase ${phase.id}: agent committed during run (${agentShas.join(', ')})`;
          appendHistory(state, {
            event: 'loop.phase.agent_committed',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: agentSummary,
            agentCommitted: agentShas,
          });
          saveState(state);
          if (!opts.quiet && !opts.json) {
            process.stderr.write(`WARNING: loop ${name} ${agentSummary}\n`);
          }
        }
        if (runResult.idleTimedOut) {
          const stallSec =
            runResult.idleTimeoutSec != null
              ? runResult.idleTimeoutSec
              : resolveIdleTimeoutSec(phase, state.definition, env);
          const stallMins = Math.round((stallSec / 60) * 10) / 10;
          const stallSummary = `phase ${phase.id}: stalled — no engine output or file change for ${stallMins} min (idleTimeoutSec ${stallSec}); attempt ${phaseState.attempts}`;
          phaseState.lastStall = {
            at: phaseState.lastRun.at,
            idleTimeoutSec: stallSec,
            attempt: phaseState.attempts,
            summary: stallSummary,
          };
          appendHistory(state, {
            event: 'loop.phase.stalled',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: stallSummary,
            idleTimeoutSec: stallSec,
          });
          saveState(state);
          recordMemoryTransition(
            state,
            {
              event: 'loop.phase.stalled',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: stallSummary,
              writeNote: false,
            },
            { env }
          );
          await emitLoopNotify(notify.EVENTS.LOOP_PHASE_STALLED, state, {
            phaseId: phase.id,
            attempt: state.attempt,
            summary: stallSummary,
            engine: phase.engine,
            sessionId: session.id,
            exitStatus: 124,
            env,
          });
        }
        if (agentRunFailed(phaseState.lastRun) && !runResult.interruptedBy) {
          const cls = classifyEngineError(
            runResult.engineErrorText != null
              ? runResult.engineErrorText
              : `${runResult.stderr || ''}\n${runResult.stdout || ''}`,
            {
              engine: session.engine || phase.engine,
              unifiedCursor: cursor.isUnifiedCursorCli(env),
            }
          );
          if (cls) {
            phaseState.lastRun.errorKind = cls.kind;
            phaseState.lastRun.errorLine = cls.line;
            phaseState.lastRun.errorMessage = cls.message;
          }
        }
        state.step = 'eval';
        try {
          refreshLoopUsage(state);
        } catch (_) {
          /* ignore */
        }
        mergePauseRequestedFromDisk(state, name, { env });
        saveState(state, { env });

        if (runResult.interruptedBy) {
          await markLoopStopped(state, `interrupted (${runResult.interruptedBy})`, { env });
          return { ok: false, status: 'stopped', state };
        }

        const interruptedAfterRun = await finishIfInterruptRequested(state, name, env);
        if (interruptedAfterRun) return interruptedAfterRun;

        // Infrastructure error (never an eval failure): rerun this same attempt
        // on the next engine in definition.engines, without using a fix attempt.
        if (phaseState.lastRun.errorKind && FAILOVER_ERROR_KINDS.has(phaseState.lastRun.errorKind)) {
          const nextEngine = nextFailoverEngine(
            state.definition,
            basePhase,
            phaseState,
            engineInstalledFn
          );
          if (nextEngine) {
            state.step = stepBeforeRun;
            await applyEngineFailover(state, basePhase, phaseState, nextEngine, {
              kind: phaseState.lastRun.errorKind,
              line: phaseState.lastRun.errorLine,
              env,
            });
            continue;
          }
        }
        }
      }

      // A reload queued while the agent ran applies before this step's guard and eval.
      if (state.step === 'eval' && applyReloadRequestFromDisk(state, name, env)) continue;

      // --- readDeny guard (report-only holdout may still block reads) ---
      if (state.step === 'eval' && !isPlanNext && phase.type !== 'script') {
        const denyPatterns = loopHoldout.effectiveReadDeny(state.definition);
        if (denyPatterns && session && session.id) {
          const readHits = readDenyLib.findReadDenials(session.id, denyPatterns, {
            cwd: state.definition.cwd,
            home: resolveFleetHome({ env }),
          });
          if (readHits.length) {
            const failSummary = `phase ${phase.id} failed: readDeny: ${readDenyLib.formatReadDenials(readHits)}`;
            closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
            phaseState.failedAt = nowIso();
            phaseState.readDenyViolation = readHits;
            phaseState.lastEval = {
              at: nowIso(),
              code: 1,
              timedOut: false,
              stdout: '',
              stderr: truncateText(failSummary, 2000),
              cwd: state.definition.cwd,
            };
            appendHistory(state, {
              event: 'loop.phase.read_deny_violation',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              readDenyViolation: readHits.map((h) => h.path),
            });
            appendHistory(state, {
              event: 'loop.phase.failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              nonRetryable: true,
            });
            saveState(state);
            const terminal = await finishLoopAfterPhaseFailure(state, failSummary, {
              phase,
              phaseId: phase.id,
              attempt: state.attempt,
              engine: phase.engine,
              nonRetryable: true,
            }, { env });
            return { ok: false, status: terminal.status, state, error: failSummary };
          }
        }
      }

      // --- protected-path diff guard (never retryable, no fix attempt) ---
      if (state.step === 'eval' && protectedGlobs.length) {
        const violationHits = protectedPaths.findViolationsDetailed(
          state.definition.cwd,
          phaseState.baseSha,
          protectedGlobs,
          { approvedConfig: state.approvedConfig }
        );
        const violations = violationHits ? violationHits.map((h) => h.path) : null;
        if (violations == null || violations.length) {
          const lockNote = evalCoverage.protectedFixturesLockSummary(state.definition);
          let diffSummary = { files: [], text: '' };
          try {
            diffSummary =
              violations && violationHits
                ? protectedPaths.summarizeProtectedDiff(
                    state.definition.cwd,
                    phaseState.baseSha,
                    violationHits
                  )
                : { files: [], text: '' };
          } catch (_) {
            diffSummary = { files: [], text: '', summaryError: true };
          }
          const diffForState = protectedPaths.compactProtectedViolationDiffForState(diffSummary);
          let failSummary = violations
            ? `phase ${phase.id} failed: protected path(s) changed since base ${String(
                phaseState.baseSha
              ).slice(0, 12)}: ${protectedPaths.formatViolations(violationHits)}.${lockNote ? ` ${lockNote}` : ''}${diffSummary.text || ''}`
            : `phase ${phase.id} failed: could not compute changed paths against base ${phaseState.baseSha}`;
          failSummary = protectedPaths.capProtectedFailureMessage(failSummary);
          closePhaseRunSegment(phaseState, state);
          phaseState.status = 'failed';
          phaseState.failedAt = nowIso();
          state.status = 'failed';
          state.active = false;
          state.lastError = failSummary;
          if (violations) {
            phaseState.protectedViolation = violations;
            phaseState.protectedViolationMatches = violationHits;
            if (diffForState.files && diffForState.files.length) {
              phaseState.protectedViolationDiff = diffForState;
            }
          }
          phaseState.lastEval = {
            at: nowIso(),
            code: 1,
            timedOut: false,
            stdout: '',
            stderr: truncateText(failSummary, 2000),
            cwd: state.definition.cwd,
          };
          const extra = violations
            ? {
                protectedViolation: violations,
                ...(diffForState.files && diffForState.files.length
                  ? { protectedViolationDiff: diffForState }
                  : {}),
              }
            : {};
          appendHistory(state, {
            event: 'loop.phase.protected_violation',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: failSummary,
            ...extra,
            ...(violationHits ? { protectedViolationMatches: violationHits } : {}),
          });
          appendHistory(state, {
            event: 'loop.phase.failed',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: failSummary,
            nonRetryable: true,
            ...extra,
          });
          saveStateAfterProtectedFailure(state, { env });
          recordMemoryTransition(
            state,
            {
              event: 'loop.phase.failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              writeNote: true,
              noteSlug: `${phase.id}-failed`,
            },
            { env }
          );
          await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
            phaseId: phase.id,
            attempt: state.attempt,
            summary: failSummary,
            engine: phase.engine,
            sessionId: session.id,
            exitStatus: 1,
            ...extra,
            env,
          });
          const terminal = await finishLoopAfterPhaseFailure(state, failSummary, {
            phase,
            phaseId: phase.id,
            attempt: state.attempt,
            engine: phase.engine,
            nonRetryable: true,
            ...extra,
          }, { env, ...extra });
          return {
            ok: false,
            status: terminal.status,
            state,
            error: failSummary,
          };
        }
      }

      // --- eval ---
      if (state.step === 'eval') {
        let evalResult;
        let planPayload = null;
        const agentRun = phaseState.lastRun;
        const agentFailed = agentRunFailed(agentRun);

        if (agentFailed) {
          // A green eval must not pass the phase when the agent exited
          // non-zero or timed out. Skip eval and retry or fail.
          const why = agentRun.timedOut
            ? `agent timed out (exit ${agentRun.code})`
            : `agent exited ${agentRun.code}`;
          evalResult = {
            code: agentRun.code == null ? 1 : agentRun.code,
            timedOut: Boolean(agentRun.timedOut),
            stdout: truncateText(agentRun.stdout || '', 4000),
            stderr:
              `${why}. A green eval does not pass this phase when the agent run failed.\n` +
              (agentRun.stderr || ''),
            cwd: (session && session.cwd) || state.definition.cwd,
          };
        } else if (isPlanNext) {
          planPayload = readPlanNextFile(planOutPath);
          let filePreview = '';
          try {
            if (fs.existsSync(planOutPath)) {
              filePreview = truncateText(fs.readFileSync(planOutPath, 'utf8'), 4000);
            }
          } catch (_) {
            /* ignore */
          }
          evalResult = {
            code: planPayload.ok ? 0 : 1,
            timedOut: false,
            stdout: filePreview,
            stderr: planPayload.ok ? '' : planPayload.error || 'plan-next invalid',
            cwd: state.definition.cwd,
          };
        } else {
          const evalStartedMs = Date.now();
          evalResult = await runEvalFn(phase.eval, {
            baseCwd: state.definition.cwd,
            definitionDir,
            env: loopWorkerEnv(env, state, phase.id),
          });
          if (evalResult && evalResult.durationMs == null) {
            evalResult.durationMs = Date.now() - evalStartedMs;
          }
          try {
            recordLoopWorkers(state, phase.id, phaseState);
          } catch (_) {
            /* ignore */
          }
        }

        // Score from full eval output before truncating tails for state/UI.
        // M5a often prints lengthy node:test output then a trailing {"overall":…}.
        const scored = extractEvalScore({
          stdout: evalResult.stdout,
          stderr: evalResult.stderr,
        });
        phaseState.lastEval = {
          at: nowIso(),
          code: evalResult.code,
          timedOut: evalResult.timedOut,
          stdout: truncateText(evalResult.stdout, 4000),
          stderr: truncateText(evalResult.stderr, 2000),
          cwd: evalResult.cwd,
        };
        delete phaseState.gateFailures;
        if (scored != null) phaseState.evalScore = scored;
        try {
          refreshLoopUsage(state);
        } catch (_) {
          /* ignore */
        }
        mergePauseRequestedFromDisk(state, name, { env });
        saveState(state, { env });

        const holdoutReportOpts = {
          env,
          definitionDir,
          runEval: runEvalFn,
          saveState: () => saveState(state),
          parseScoreJson: (text) => findLastJsonObject(text, (o) => o && (o.overall != null || o.correct != null)),
        };
        if (
          !agentFailed &&
          !isPlanNext &&
          state.definition.holdout &&
          state.definition.holdout.scorer &&
          state.definition.holdout.report === 'every-round'
        ) {
          try {
            await loopHoldout.runHoldoutReport(state, phase, phaseState, holdoutReportOpts);
            appendHistory(state, {
              event: 'loop.holdout.reported',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: `holdout report-only: overall ${phaseState.holdout && phaseState.holdout.overall != null ? phaseState.holdout.overall : '?'}`,
            });
            saveState(state);
          } catch (_) {
            /* holdout must not fail the phase */
          }
        }

        const phaseEvalOpts = evalOptsForPhase(phase, phaseState, state.definition.cwd);
        let passed =
          !agentFailed &&
          (isPlanNext
            ? Boolean(planPayload && planPayload.ok)
            : evalPassed(phase.eval, evalResult, phaseEvalOpts));
        const noScoreJson =
          !passed && !agentFailed && !isPlanNext ? evalNoScoreJsonMessage(phase.eval, evalResult) : null;
        if (noScoreJson) {
          phaseState.evalNoScore = noScoreJson;
          phaseState.lastEval.noScoreJson = noScoreJson;
          saveState(state);
        } else {
          delete phaseState.evalNoScore;
        }
        const gateFailures =
          !passed && !agentFailed && !isPlanNext
            ? evalGateFailures(phase.eval, evalResult, phaseEvalOpts)
            : [];
        if (gateFailures.length) {
          phaseState.gateFailures = gateFailures;
          phaseState.lastEval.gateFailures = gateFailures;
          saveState(state);
        }
        if (passed && !agentFailed && !isPlanNext && phase.eval && phase.eval.coverage) {
          const cov = evalCoverage.checkEvalCoverage(phase.eval.coverage, {
            cwd: state.definition.cwd,
            env,
            runCommand: opts.runCoverageCommand,
          });
          if (!cov.ok) {
            passed = false;
            phaseState.coverageFailure = cov;
            const msg = cov.message || 'fixture tier coverage check failed';
            evalResult = {
              ...evalResult,
              code: 1,
              stderr: `${evalResult.stderr || ''}\n${msg}`.trim(),
              coverageFailure: cov,
            };
            phaseState.lastEval = {
              ...phaseState.lastEval,
              code: 1,
              stderr: truncateText(evalResult.stderr, 2000),
              coverageFailure: cov,
            };
            saveState(state);
          }
        }
        if (!agentFailed && !isPlanNext) {
          commitGate.recordEvalVerification(phaseState, phase.eval, evalResult, { ok: passed });
          phaseState.verifyFailure = null;
          if (passed && phase.verify !== false && (state.definition.verify || phase.verify)) {
            const verifyOutcome = await loopVerify.runAfterEvalVerify({
              state,
              definition: state.definition,
              phase,
              phaseState,
              recordVerification: (entry) => commitGate.recordVerification(phaseState, entry),
              saveState: () => saveState(state),
              env,
              loopDir: loopDir(name),
              definitionDir,
              packageRoot: path.resolve(__dirname, '..'),
              engine: (session && session.engine) || phase.engine || state.definition.engine,
              model: resolvePhaseModel(phase, state.definition, env),
              runCommand: opts.runVerifyCommand,
              deps: opts.verifyDeps,
            });
            if (!verifyOutcome.ok) {
              passed = false;
              phaseState.verifyFailure = {
                tier: verifyOutcome.tier || 'tier',
                summary: (verifyOutcome.result && verifyOutcome.result.summary) || '',
              };
              if (verifyOutcome.lastEval) {
                phaseState.lastEval = { ...phaseState.lastEval, ...verifyOutcome.lastEval };
              }
              appendHistory(state, {
                event: 'loop.phase.verify_failed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: `verify ${verifyOutcome.tier || 'tier'} failed`,
              });
            }
          }
          saveState(state);
        }

        if (passed) {
          if (
            !isPlanNext &&
            state.definition.holdout &&
            state.definition.holdout.scorer &&
            state.definition.holdout.report === 'on-pass'
          ) {
            try {
              await loopHoldout.runHoldoutReport(state, phase, phaseState, holdoutReportOpts);
              appendHistory(state, {
                event: 'loop.holdout.reported',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: `holdout report-only: overall ${phaseState.holdout && phaseState.holdout.overall != null ? phaseState.holdout.overall : '?'}`,
              });
              saveState(state);
            } catch (_) {
              /* holdout must not fail the phase */
            }
          }
          if (isPlanNext) {
            if (planPayload.done) {
              closePhaseRunSegment(phaseState, state);
          phaseState.status = 'passed';
              phaseState.passedAt = nowIso();
              appendHistory(state, {
                event: 'loop.phase.passed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: `plan-next ${phase.id}: done=true`,
              });
              saveState(state);
              recordMemoryTransition(
                state,
                {
                  event: 'loop.phase.passed',
                  phaseId: phase.id,
                  attempt: state.attempt,
                  summary: `plan-next ${phase.id}: planner signaled done`,
                  writeNote: true,
                  noteSlug: `${phase.id}-passed`,
                },
                { env }
              );
              await emitLoopNotify(notify.EVENTS.LOOP_PHASE_PASSED, state, {
                phaseId: phase.id,
                attempt: state.attempt,
                summary: `plan-next ${phase.id}: done`,
                engine: phase.engine,
                sessionId: session.id,
                exitStatus: 0,
                env,
              });
              state.phaseIndex += 1;
              state.attempt = 0;
              state.step = 'run';
              state.phaseId =
                state.phaseIndex < state.definition.phases.length
                  ? state.definition.phases[state.phaseIndex].id
                  : phase.id;
              saveState(state);
              const interruptedPlanDone = await finishIfInterruptRequested(state, name, env);
              if (interruptedPlanDone) return interruptedPlanDone;
              continue;
            }

            const inserted = insertPlannedPhases(
              state,
              state.phaseIndex,
              planPayload.phases,
              { env }
            );
            if (!inserted.ok) {
              phaseState.lastEval.stderr = inserted.error;
              phaseState.lastEval.code = 1;
              const attemptNumber = state.attempt;
              if (attemptNumber < phase.maxFixAttempts) {
                state.attempt = attemptNumber + 1;
                state.step = 'fix';
                appendHistory(state, {
                  event: 'loop.phase.eval_failed',
                  phaseId: phase.id,
                  attempt: attemptNumber,
                  summary: `plan-next append failed: ${inserted.error}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`,
                });
                saveState(state);
                continue;
              }
              closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
              phaseState.failedAt = nowIso();
              const failSummary = `plan-next ${phase.id} failed: ${inserted.error}`;
              appendHistory(state, {
                event: 'loop.phase.failed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: failSummary,
              });
              saveState(state);
              recordMemoryTransition(
                state,
                {
                  event: 'loop.phase.failed',
                  phaseId: phase.id,
                  attempt: state.attempt,
                  summary: failSummary,
                  writeNote: true,
                  noteSlug: `${phase.id}-failed`,
                },
                { env }
              );
              await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
                phaseId: phase.id,
                attempt: state.attempt,
                summary: failSummary,
                engine: phase.engine,
                sessionId: session.id,
                exitStatus: 1,
                env,
              });
              const terminal = await finishLoopAfterPhaseFailure(
                state,
                failSummary,
                { phase, phaseId: phase.id, exhaustedFixes: true },
                { env }
              );
              return {
                ok: false,
                status: terminal.status,
                state,
                error: failSummary,
              };
            }

            appendHistory(state, {
              event: 'loop.phase.planned',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: `plan-next inserted: ${inserted.inserted.join(', ')}`,
            });
            try {
              require('./loop-snapshot').snapshotLoopFiles(state.definition, loopDir(name), {
                phaseStatus: state.phases,
                skipPassed: true,
                refresh: true,
              });
            } catch (_) {
              /* best-effort */
            }
            saveState(state);
            try {
              atomicWriteJson(definitionSnapshotPath(name), state.definition);
            } catch (_) {
              /* ignore */
            }
            recordMemoryTransition(
              state,
              {
                event: 'loop.phase.planned',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: `plan-next inserted phases: ${inserted.inserted.join(', ')}`,
                writeNote: true,
                noteSlug: `${phase.id}-planned`,
              },
              { env }
            );
            // Do not mark plan-next passed; run inserted phases then return here.
            const interruptedPlanInsert = await finishIfInterruptRequested(state, name, env);
            if (interruptedPlanInsert) return interruptedPlanInsert;
            continue;
          }

          // onPass (normal phases)
          const reconcile = reconcileAgentCommitsBeforeOnPass(
            phaseState,
            state.definition,
            phase,
            env
          );
          if (!reconcile.ok) {
            const failSummary = `phase ${phase.id} failed: ${reconcile.error}`;
            closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
            phaseState.failedAt = nowIso();
            phaseState.lastError = failSummary;
            appendHistory(state, {
              event: 'loop.commit_gate.refused',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
            });
            appendHistory(state, {
              event: 'loop.phase.failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              nonRetryable: true,
            });
            saveState(state);
            recordMemoryTransition(
              state,
              {
                event: 'loop.phase.failed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: failSummary,
                writeNote: true,
                noteSlug: `${phase.id}-failed`,
              },
              { env }
            );
            await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              engine: phase.engine,
              sessionId: session && session.id,
              exitStatus: 1,
              env,
            });
            printLoopPhaseProgress(state, phase, 'failed', opts);
            const terminal = await finishLoopAfterPhaseFailure(
              state,
              failSummary,
              { phase, phaseId: phase.id, commitGateRefused: true, nonRetryable: true },
              { env }
            );
            return {
              ok: false,
              status: terminal.status,
              state,
              error: failSummary,
            };
          }
          const onPassAgentShas =
            reconcile.undone || !Array.isArray(reconcile.shas) ? [] : reconcile.shas;
          const onPassResult = runOnPassAction(phase.onPass, state.definition, phase, {
            env,
            phaseState,
            attempt: state.attempt,
            engine: (session && session.engine) || phase.engine,
            agentCommittedShas: onPassAgentShas,
          });
          phaseState.onPass = onPassResult;
          if (onPassResult.gate) {
            for (const warning of onPassResult.gate.warnings) {
              appendHistory(state, {
                event: 'loop.commit_gate.warning',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: warning,
              });
              process.stderr.write(`WARNING: loop ${name} phase ${phase.id}: ${warning}\n`);
            }
          }
          if (onPassResult.gate && onPassResult.gate.refused) {
            // Never retryable: the worker's result was verified, the gate said no.
            const failSummary = `phase ${phase.id} failed: ${onPassResult.error}`;
            closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
            phaseState.failedAt = nowIso();
            phaseState.lastError = failSummary;
            appendHistory(state, {
              event: 'loop.commit_gate.refused',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
            });
            appendHistory(state, {
              event: 'loop.phase.failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              nonRetryable: true,
            });
            saveState(state);
            recordMemoryTransition(
              state,
              {
                event: 'loop.phase.failed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: failSummary,
                writeNote: true,
                noteSlug: `${phase.id}-failed`,
              },
              { env }
            );
            await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              engine: phase.engine,
              sessionId: session.id,
              exitStatus: 1,
              env,
            });
            printLoopPhaseProgress(state, phase, 'failed', opts);
            const terminal = await finishLoopAfterPhaseFailure(
              state,
              failSummary,
              { phase, phaseId: phase.id, commitGateRefused: true, nonRetryable: true },
              { env }
            );
            return {
              ok: false,
              status: terminal.status,
              state,
              error: failSummary,
            };
          }
          // Eval passed but git commit/merge/push failed — never count as PASSED.
          if (onPassResult.ok === false && !onPassResult.skipped) {
            const action = onPassResult.action || phase.onPass || 'onPass';
            const errLine = firstErrorLine(onPassResult.error);
            const failSummary = `phase ${phase.id} passed its eval but onPass ${action} failed: ${errLine}`;
            closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
            phaseState.failedAt = nowIso();
            phaseState.lastError = failSummary;
            appendHistory(state, {
              event: 'loop.phase.onpass_failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              nonRetryable: true,
            });
            appendHistory(state, {
              event: 'loop.phase.failed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              nonRetryable: true,
            });
            saveState(state);
            recordMemoryTransition(
              state,
              {
                event: 'loop.phase.failed',
                phaseId: phase.id,
                attempt: state.attempt,
                summary: failSummary,
                writeNote: true,
                noteSlug: `${phase.id}-failed`,
              },
              { env }
            );
            await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
              phaseId: phase.id,
              attempt: state.attempt,
              summary: failSummary,
              engine: phase.engine,
              sessionId: session && session.id,
              exitStatus: 1,
              env,
            });
            printLoopPhaseProgress(state, phase, 'failed', opts);
            const terminal = await finishLoopAfterPhaseFailure(
              state,
              failSummary,
              {
                phase,
                phaseId: phase.id,
                onPassFailed: true,
                nonRetryable: true,
              },
              { env }
            );
            return {
              ok: false,
              status: terminal.status,
              state,
              error: failSummary,
            };
          }
          closePhaseRunSegment(phaseState, state);
          phaseState.status = 'passed';
          phaseState.passedAt = nowIso();
          phaseState.lastError = null;
          appendHistory(state, {
            event: 'loop.phase.passed',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: `phase ${phase.id} passed`,
          });
          saveState(state);
          recordMemoryTransition(
            state,
            {
              event: 'loop.phase.passed',
              phaseId: phase.id,
              attempt: state.attempt,
              summary: `phase ${phase.id} passed` +
                (onPassResult.skipped
                  ? onPassResult.reason
                    ? ` (onPass skipped: ${onPassResult.reason})`
                    : ''
                  : ` (onPass=${onPassResult.action})`),
              writeNote: true,
              noteSlug: `${phase.id}-passed`,
            },
            { env }
          );
          await emitLoopNotify(notify.EVENTS.LOOP_PHASE_PASSED, state, {
            phaseId: phase.id,
            attempt: state.attempt,
            summary: `phase ${phase.id} passed`,
            engine: phase.engine,
            sessionId: session.id,
            exitStatus: 0,
            env,
          });
          printLoopPhaseProgress(state, phase, 'passed', opts);

          state.phaseIndex += 1;
          state.attempt = 0;
          state.step = 'run';
          state.phaseId =
            state.phaseIndex < state.definition.phases.length
              ? state.definition.phases[state.phaseIndex].id
              : phase.id;
          const nextPhase = state.definition.phases[state.phaseIndex];
          if (nextPhase && nextPhase.type === 'plan-next') {
            resetPlanRoundFailures(state, state.definition);
          }
          saveState(state);
          const interruptedPhasePassed = await finishIfInterruptRequested(state, name, env);
          if (interruptedPhasePassed) return interruptedPhasePassed;
          continue;
        }

        // eval failed
        const attemptNumber = state.attempt;
        const nonRetryable = agentFailed && agentRun.errorKind ? agentRun : null;
        if (
          isScript &&
          !passed &&
          isInfraEvalFailure(evalResult, phase.eval) &&
          (phase.eval.infraRetries || 0) > 0
        ) {
          phaseState.infraAttempts = (phaseState.infraAttempts || 0) + 1;
          if (phaseState.infraAttempts <= phase.eval.infraRetries) {
            state.step = 'eval';
            appendHistory(state, {
              event: 'loop.phase.infra_retry',
              phaseId: phase.id,
              attempt: attemptNumber,
              summary: `script eval infrastructure failure; retry ${phaseState.infraAttempts}/${phase.eval.infraRetries}`,
            });
            saveState(state);
            const interruptedInfraRetry = await finishIfInterruptRequested(state, name, env);
            if (interruptedInfraRetry) return interruptedInfraRetry;
            continue;
          }
        }
        if (!nonRetryable && attemptNumber < phase.maxFixAttempts) {
          state.attempt = attemptNumber + 1;
          state.step = 'fix';
          appendHistory(state, {
            event: 'loop.phase.eval_failed',
            phaseId: phase.id,
            attempt: attemptNumber,
            summary: agentFailed
            ? `${agentRun.timedOut ? 'agent timed out' : `agent exited ${agentRun.code}`}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
            : isPlanNext
              ? `plan-next invalid; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
              : phaseState.verifyFailure
                ? `verify ${phaseState.verifyFailure.tier} failed: ${phaseState.verifyFailure.summary}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
                : phaseState.coverageFailure
                  ? `fixture tier coverage failed: ${phaseState.coverageFailure.message || 'incomplete probes'}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
                  : phaseState.evalNoScore
                    ? `${phaseState.evalNoScore}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
                    : gateFailures.length
                      ? `${evalExitPrefix(phase.eval, evalResult)}eval gate failed: ${gateFailures
                          .map((f) => f.reason)
                          .join('; ')}; fix attempt ${state.attempt}/${phase.maxFixAttempts}`
                      : `eval failed (exit ${evalResult.code}); fix attempt ${state.attempt}/${phase.maxFixAttempts}`,
          });
          saveState(state);
          const interruptedFixQueued = await finishIfInterruptRequested(state, name, env);
          if (interruptedFixQueued) return interruptedFixQueued;
          continue;
        }

        closePhaseRunSegment(phaseState, state);
              phaseState.status = 'failed';
        phaseState.failedAt = nowIso();
        if (nonRetryable) {
          phaseState.errorKind = nonRetryable.errorKind;
          phaseState.errorLine = nonRetryable.errorLine || null;
        }
        const failSummary = nonRetryable
          ? `phase ${phase.id} failed (${nonRetryable.errorKind}, not retryable): ${
              nonRetryable.errorLine || nonRetryable.errorMessage
            }`
          : agentFailed
          ? `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); agent ${
              agentRun.timedOut ? 'timed out' : `exited ${agentRun.code}`
            }`
          : isPlanNext
            ? `plan-next ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s): ${
                (planPayload && planPayload.error) || evalResult.stderr || 'invalid'
              }`
            : phaseState.verifyFailure
              ? `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); verify ${phaseState.verifyFailure.tier} failed: ${phaseState.verifyFailure.summary}`
              : phaseState.coverageFailure
                ? `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); fixture tier coverage: ${phaseState.coverageFailure.message || 'incomplete'}`
                : phaseState.evalNoScore
                  ? `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); ${phaseState.evalNoScore}`
                  : gateFailures.length
                    ? `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); ${evalExitPrefix(
                        phase.eval,
                        evalResult
                      )}gate(s) failed: ${gateFailuresShortText(gateFailures)}`
                    : `phase ${phase.id} failed after ${phase.maxFixAttempts} fix attempt(s); last eval exit ${evalResult.code}`;
        phaseState.lastError = failSummary;
        appendHistory(state, {
          event: 'loop.phase.failed',
          phaseId: phase.id,
          attempt: state.attempt,
          summary: failSummary,
          ...(nonRetryable ? { errorKind: nonRetryable.errorKind, nonRetryable: true } : {}),
        });
        saveState(state);
        recordMemoryTransition(
          state,
          {
            event: 'loop.phase.failed',
            phaseId: phase.id,
            attempt: state.attempt,
            summary: failSummary,
            writeNote: true,
            noteSlug: `${phase.id}-failed`,
          },
          { env }
        );
        await emitLoopNotify(notify.EVENTS.LOOP_PHASE_FAILED, state, {
          phaseId: phase.id,
          attempt: state.attempt,
          summary: failSummary,
          engine: phase.engine,
          sessionId: session.id,
          exitStatus: evalResult.code,
          ...(nonRetryable ? { errorKind: nonRetryable.errorKind, nonRetryable: true } : {}),
          env,
        });
        printLoopPhaseProgress(state, phase, 'failed', opts);
        const terminal = await finishLoopAfterPhaseFailure(
          state,
          failSummary,
          {
            phase,
            phaseId: phase.id,
            attempt: state.attempt,
            engine: phase.engine,
            exhaustedFixes: !nonRetryable,
            nonRetryable: Boolean(nonRetryable),
            errorKind: nonRetryable ? nonRetryable.errorKind : undefined,
          },
          {
            env,
            ...(nonRetryable ? { errorKind: nonRetryable.errorKind, nonRetryable: true } : {}),
          }
        );
        return { ok: false, status: terminal.status, state, error: failSummary };
      }
    }

    // Final acceptance eval (optional) + summary status note when goal/acceptance set.
    // Continuations re-run this and replace any stored result.
    if (state.definition.acceptanceEval) {
      const acc = await runEvalFn(state.definition.acceptanceEval, {
        baseCwd: state.definition.cwd,
        definitionDir,
        env,
      });
      const passed = evalPassed(state.definition.acceptanceEval, acc);
      state.acceptanceEvalResult = {
        at: nowIso(),
        code: acc.code,
        timedOut: Boolean(acc.timedOut),
        ok: passed,
        stdout: truncateText(acc.stdout || '', EVAL_OUTPUT_CAP),
        stderr: truncateText(acc.stderr || '', EVAL_OUTPUT_CAP),
      };
      appendHistory(state, {
        event: 'loop.acceptance_eval',
        phaseId: state.phaseId,
        attempt: state.attempt,
        summary: passed
          ? `acceptanceEval passed (exit ${acc.code})`
          : `acceptanceEval failed (exit ${acc.code})`,
        ok: passed,
      });
      saveState(state);
      if (!passed) {
        const failSummary = `acceptanceEval failed (exit ${acc.code})`;
        await markLoopFailed(state, failSummary, { env });
        return { ok: false, status: 'failed', state, error: failSummary };
      }
    }

    const acceptanceSummary = buildAcceptanceSummary(state);
    const completeSummary =
      state.definition.goal || state.definition.acceptance
        ? acceptanceSummary
        : 'all phases passed';
    await markLoopCompleted(state, {
      env,
      summary: completeSummary,
      noteSlug:
        state.definition.goal || state.definition.acceptance ? 'acceptance-summary' : 'completed',
    });
    return { ok: true, status: 'completed', state };
    } finally {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    }
  } finally {
    releaseRunnerLock(lock || name);
  }
}

async function runFromFile(filePath, opts = {}) {
  const validated = validateFile(filePath, opts);
  if (!validated.ok) {
    return {
      ok: false,
      errors: validated.errors,
      warnings: validated.warnings || [],
      path: validated.path,
    };
  }
  printWarnings(validated.warnings, { quiet: opts.quiet });
  try {
    const result = await runLoop(validated.definition, {
      ...opts,
      definitionPath: validated.path,
    });
    const warnings = []
      .concat(validated.warnings || [])
      .concat(result.warnings || []);
    return { ...result, warnings, path: validated.path };
  } catch (err) {
    if (err && err.code === 'LOOP_BUSY') {
      return { ok: false, error: err.message, code: 'LOOP_BUSY', path: validated.path };
    }
    throw err;
  }
}

/**
 * Resolve a loop continue target: path to loop.json, or a loop name that
 * reloads `state.definitionPath` when the file still exists (else the stored
 * definition object is re-validated in memory).
 */
function resolveContinueTarget(nameOrPath, opts = {}) {
  const raw = String(nameOrPath == null ? '' : nameOrPath).trim();
  if (!raw) {
    return { ok: false, error: 'missing loop name or definition file' };
  }
  if (looksLikeLoopFileArg(raw)) {
    const validated = validateFile(raw, opts);
    if (!validated.ok) {
      return {
        ok: false,
        errors: validated.errors,
        warnings: validated.warnings || [],
        path: validated.path,
        error: (validated.errors || []).join('; ') || 'invalid loop definition',
      };
    }
    return {
      ok: true,
      path: validated.path,
      definition: validated.definition,
      warnings: validated.warnings || [],
      name: validated.definition.name,
      fromFile: true,
    };
  }

  const safe = safeLoopName(raw);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (state.definitionPath && fs.existsSync(state.definitionPath)) {
    const validated = validateFile(state.definitionPath, opts);
    if (!validated.ok) {
      return {
        ok: false,
        errors: validated.errors,
        warnings: validated.warnings || [],
        path: validated.path,
        error: (validated.errors || []).join('; ') || 'invalid loop definition',
        state,
      };
    }
    if (validated.definition.name !== safe) {
      return {
        ok: false,
        error:
          `definition at ${validated.path} has name "${validated.definition.name}" ` +
          `but loop state is "${safe}"`,
        state,
      };
    }
    return {
      ok: true,
      path: validated.path,
      definition: validated.definition,
      warnings: validated.warnings || [],
      name: safe,
      state,
      fromFile: true,
    };
  }

  if (!state.definition || !Array.isArray(state.definition.phases)) {
    return { ok: false, error: `loop "${safe}" state is missing definition`, state };
  }
  const validated = validateDefinition(state.definition, {
    ...opts,
    checkCwd: opts.checkCwd,
    baseDir: state.definitionPath ? path.dirname(state.definitionPath) : undefined,
  });
  if (!validated.ok) {
    return {
      ok: false,
      errors: validated.errors,
      warnings: validated.warnings || [],
      error: (validated.errors || []).join('; ') || 'invalid stored definition',
      state,
    };
  }
  return {
    ok: true,
    path: state.definitionPath || null,
    definition: validated.definition,
    warnings: validated.warnings || [],
    name: safe,
    state,
    fromFile: false,
  };
}

/**
 * Continue a completed loop with new phases / updated acceptance from a file
 * (or the stored definitionPath). See planContinuation for the merge rule.
 */
async function continueLoop(nameOrPath, opts = {}) {
  const env = opts.env || process.env;
  const resolved = resolveContinueTarget(nameOrPath, { ...opts, env });
  if (!resolved.ok) {
    return {
      ok: false,
      status: 'refused',
      error: resolved.error,
      errors: resolved.errors || null,
      warnings: resolved.warnings || [],
      path: resolved.path || null,
      state: resolved.state || null,
    };
  }

  printWarnings(resolved.warnings, { quiet: opts.quiet });

  const name = resolved.name;
  let state = resolved.state || loadState(name, opts);
  if (!state) {
    return {
      ok: false,
      status: 'refused',
      error: `no loop state for "${name}"; run \`aflt loop run <file>\` first`,
      path: resolved.path,
      warnings: resolved.warnings || [],
    };
  }
  if (state.status !== 'completed') {
    return {
      ok: false,
      status: 'refused',
      state,
      error: continueRefuseMessage(state.status, name),
      path: resolved.path,
      warnings: resolved.warnings || [],
    };
  }

  const lock = readLockInfo(name, opts);
  if (lock && lock.alive) {
    const err = new Error(`loop "${name}" already has a live runner (pid ${lock.pid})`);
    err.code = 'LOOP_BUSY';
    if (opts.throwOnBusy) throw err;
    return { ok: false, error: err.message, code: 'LOOP_BUSY', path: resolved.path, state };
  }

  const plan = planContinuation(state, resolved.definition);
  if (opts.dryRun) {
    const gate = applyWorkdirGate(
      plan.definition || resolved.definition,
      { ...opts, dryRun: true, env },
      state
    );
    return {
      ok: plan.ok && (gate.skipped || gate.ok),
      dryRun: true,
      continue: true,
      nothingToDo: Boolean(plan.nothingToDo),
      reason: plan.reason,
      name,
      path: resolved.path,
      status: state.status,
      state,
      plan: {
        reason: plan.reason,
        nothingToDo: Boolean(plan.nothingToDo),
        passedPhaseIds: plan.passedPhaseIds || [],
        pendingPhaseIds: plan.pendingPhaseIds || [],
        addedPhaseIds: plan.addedPhaseIds || [],
        updatedPhaseIds: plan.updatedPhaseIds || [],
        goalChanged: Boolean(plan.goalChanged),
        acceptanceChanged: Boolean(plan.acceptanceChanged),
      },
      phases: (plan.definition || resolved.definition).phases || [],
      cwd: (plan.definition || resolved.definition).cwd,
      permissions: permissionSummary((plan.definition || resolved.definition).phases),
      model: (plan.definition || resolved.definition).model || null,
      resolvedModel: null,
      workdir: gate.workdir || null,
      errors: plan.ok
        ? gate.ok || gate.skipped
          ? null
          : gate.errors
        : [plan.error],
      error: plan.ok ? (gate.ok || gate.skipped ? null : gate.error) : plan.error,
      warnings: [].concat(resolved.warnings || [], gate.warnings || []),
      message: plan.nothingToDo
        ? plan.error
        : plan.reason === 'acceptance-only'
          ? 'would re-run acceptanceEval only (no pending phases)'
          : `would continue with ${(plan.pendingPhaseIds || []).length} pending phase(s)`,
    };
  }

  if (!plan.ok) {
    return {
      ok: false,
      status: 'refused',
      state,
      error: plan.error,
      nothingToDo: Boolean(plan.nothingToDo),
      path: resolved.path,
      warnings: resolved.warnings || [],
      plan,
    };
  }

  try {
    const result = await runLoop(resolved.definition, {
      ...opts,
      continue: true,
      definitionPath: resolved.path || state.definitionPath,
      env,
    });
    const warnings = []
      .concat(resolved.warnings || [])
      .concat(result.warnings || []);
    return { ...result, warnings, path: resolved.path, continue: true };
  } catch (err) {
    if (err && err.code === 'LOOP_BUSY') {
      return { ok: false, error: err.message, code: 'LOOP_BUSY', path: resolved.path, state };
    }
    throw err;
  }
}

/**
 * Statuses where a loop that is already registered active must be left alone
 * by `start`: it is either queued, running, or stopped for a person.
 */
const START_NOOP_STATUSES = new Set(['pending', 'running', 'waiting', 'needs_human']);

/**
 * Register a loop as active (does not run phases). `aflt loop start` then makes
 * sure a runner exists (lib/loop-runner-ensure.js).
 *
 * Idempotent: a loop that is already registered active and queued/running/
 * waiting is not registered again. Nothing is written (no history entry, no
 * definition refresh) and the result carries `alreadyRegistered: true` with no
 * warnings. Use `loop continue` to change a loop in flight.
 *
 * Never prints. Warnings come back in `result.warnings` as `{ code, message,
 * hint?, field? }` and the caller decides what to show (spec section 7.3).
 * `opts.quiet` is accepted for callers that pass one option set to every
 * library call; it changes nothing here because nothing is ever printed.
 */
function startFromFile(filePath, opts = {}) {
  const validated = validateFile(filePath, opts);
  if (!validated.ok) {
    return {
      ok: false,
      errors: validated.errors,
      warnings: validated.warnings || [],
      path: validated.path,
    };
  }
  const env = opts.env || process.env;
  return loopPathStore.run({ env }, () => {
  const definition = validated.definition;
  const name = definition.name;
  const io = stateIo(opts);

  let state = io.load(name);
  const lock = io.lock(name);
  if (
    state &&
    !opts.fresh &&
    state.active &&
    START_NOOP_STATUSES.has(state.status)
  ) {
    return {
      ok: true,
      status: state.status,
      state,
      path: validated.path,
      alreadyRegistered: true,
      message: 'already registered',
      warnings: [],
    };
  }

  io.ensureDir(name);
  try {
    atomicWriteJson(io.definitionSnapshot(name), definition);
  } catch (_) {
    /* ignore */
  }

  if (lock && lock.alive && state && state.status === 'running') {
    state.active = true;
    state.definition = definition;
    state.definitionPath = validated.path;
    state.pauseRequested = false;
    state.stopRequested = false;
    appendHistory(state, {
      event: 'loop.activated',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: 'marked active (runner already live)',
    });
    io.save(state);
    return {
      ok: true,
      status: state.status,
      state,
      path: validated.path,
      message: 'marked active; runner already live',
      warnings: validated.warnings || [],
    };
  }

  // Completed loops keep their progress unless --fresh. Use
  // `aflt loop continue` to append new phases without wiping history.
  if (state && state.status === 'completed' && !opts.fresh) {
    return {
      ok: false,
      status: 'completed',
      state,
      path: validated.path,
      error:
        `loop "${name}" is already completed; use \`aflt loop continue ${name}\` ` +
        'to run new phases, or `aflt loop start <file> --fresh` to reset progress',
      warnings: validated.warnings || [],
    };
  }

  if (!state || TERMINAL_STATUSES.has(state.status) || opts.fresh) {
    state = createInitialState(definition, {
      definitionPath: validated.path,
      active: true,
    });
  } else {
    state.definition = definition;
    state.definitionPath = validated.path;
    for (const p of definition.phases) {
      if (!state.phases[p.id]) state.phases[p.id] = emptyPhaseState(p);
    }
    state.active = true;
    state.pauseRequested = false;
    state.stopRequested = false;
    if (state.status === 'paused') {
      state.status = 'pending';
      state.pausedAt = null;
    }
  }

  appendHistory(state, {
    event: 'loop.activated',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: 'registered as active',
  });
  io.save(state);

  return {
    ok: true,
    status: state.status,
    state,
    path: validated.path,
    message: 'registered as active',
    warnings: validated.warnings || [],
  };
  });
}

async function resumeLoop(name, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (loopCwdMissing(state)) {
    const cwd = state.definition && state.definition.cwd;
    const reason = `loop cwd missing: ${cwd}`;
    const blocked = markSchedulerBlocked(safe, reason, opts);
    return {
      ok: false,
      status: 'failed',
      state: blocked.state || state,
      error: reason,
      schedulerBlocked: true,
    };
  }
  if (state.status === 'completed') {
    return {
      ok: true,
      status: 'completed',
      state,
      message: 'loop already completed',
      hint:
        `loop ${safe} is already completed; run \`aflt loop continue ${safe}\` ` +
        'to append new phases, or `aflt loop run <file> --fresh` to restart from scratch',
    };
  }
  if (state.status === 'failed' && !opts.force) {
    return {
      ok: false,
      status: 'failed',
      state,
      error: 'loop failed; re-run with the definition file or pass force via API',
    };
  }
  if (state.status === 'needs_human') {
    prepareResumeFromNeedsHuman(state);
    saveState(state, opts);
    resolveNeedsHumanFile(safe, { status: 'running', resolvedBy: 'resume' }, opts);
  }
  const definition = state.definition;
  if (!definition || !Array.isArray(definition.phases)) {
    return { ok: false, error: `loop "${safe}" state is missing definition` };
  }
  // Clear failed/stopped/paused → allow resume; for failed need opts.force
  if (
    state.status === 'stopped' ||
    state.status === 'failed' ||
    state.status === 'paused' ||
    state.status === 'needs_human'
  ) {
    state.status = state.status === 'paused' ? 'pending' : 'running';
    state.stopRequested = false;
    state.pauseRequested = false;
    state.active = opts.active != null ? Boolean(opts.active) : state.active;
    state.lastError = null;
    state.pausedAt = null;
    saveState(state, opts);
    resolveNeedsHumanFile(safe, { status: state.status, resolvedBy: 'resume' }, opts);
  }
  const result = await runLoop(definition, {
    ...opts,
    resume: true,
    definitionPath: state.definitionPath,
  });
  if (isUnrecoverableResumeResult(result)) {
    const reason =
      result.error ||
      (Array.isArray(result.errors) ? result.errors.join('; ') : null) ||
      'loop resume refused (unrecoverable workdir)';
    const blocked = markSchedulerBlocked(safe, reason, opts);
    return {
      ...result,
      schedulerBlocked: true,
      state: blocked.state || result.state || state,
      status: 'failed',
      active: false,
    };
  }
  return result;
}

/**
 * Parse a budget CLI/API value: number keeps the cap; null / 'unlimited' /
 * 'none' / '' removes it; undefined means leave unchanged.
 */
function parseBudgetLimitValue(raw, label) {
  if (raw === undefined) return { skip: true };
  if (raw === null) return { value: null };
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === '' || s === 'unlimited' || s === 'none' || s === 'off' || s === 'null') {
      return { value: null };
    }
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) {
      return { error: `${label} must be a positive number or unlimited` };
    }
    return { value: label === 'maxHours' ? n : Math.floor(n) };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    return { error: `${label} must be a positive number or unlimited` };
  }
  return { value: label === 'maxHours' ? n : Math.floor(n) };
}

function applyBudgetPatch(budget, patch) {
  const next = { ...(budget && typeof budget === 'object' ? budget : {}) };
  const changed = {};
  for (const key of ['maxTokens', 'maxRuns', 'maxHours', 'maxPhases']) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const parsed = parseBudgetLimitValue(patch[key], key);
    if (parsed.error) return { ok: false, error: parsed.error };
    if (parsed.skip) continue;
    const before = next[key] != null ? next[key] : null;
    if (parsed.value == null) {
      if (before != null) changed[key] = { from: before, to: null };
      delete next[key];
    } else {
      if (before !== parsed.value) changed[key] = { from: before, to: parsed.value };
      next[key] = parsed.value;
    }
  }
  return { ok: true, budget: next, changed };
}

function writeJsonBudgetField(filePath, patchBudget) {
  if (!fs.existsSync(filePath)) return { ok: true, skipped: true, path: filePath };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return { ok: false, error: err.message, path: filePath };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `invalid JSON object at ${filePath}`, path: filePath };
  }
  const applied = applyBudgetPatch(raw.budget, patchBudget);
  if (!applied.ok) return { ...applied, path: filePath };
  if (!Object.keys(applied.changed).length) {
    return { ok: true, skipped: true, path: filePath, changed: {} };
  }
  raw.budget = applied.budget;
  atomicWriteJson(filePath, raw);
  return { ok: true, path: filePath, changed: applied.changed };
}

/**
 * Update budget caps across every known copy of a loop definition:
 * state.json (definition.budget + optional budgetBaseline),
 * loops/<name>/definition.json, loops/definitions/<name>.json, and the
 * project `.agentfleet/loop.json` when definitionPath points there.
 * A value of null / 'unlimited' removes that cap.
 */
function updateLoopBudget(name, patch = {}, opts = {}) {
  const safe = safeLoopName(name);
  const pathOpts = opts && opts.env ? { env: opts.env } : opts;
  const state = loadState(safe, pathOpts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  const applied = applyBudgetPatch(
    (state.definition && state.definition.budget) || {},
    patch
  );
  if (!applied.ok) return applied;
  if (!Object.keys(applied.changed).length && !opts.forceWrite) {
    return {
      ok: true,
      name: safe,
      changed: {},
      copies: [],
      message: 'budget unchanged',
      state,
    };
  }

  if (!state.definition || typeof state.definition !== 'object') state.definition = {};
  state.definition.budget = applied.budget;
  if (state.budgetBaseline && typeof state.budgetBaseline === 'object') {
    const basePatch = applyBudgetPatch(state.budgetBaseline, patch);
    if (basePatch.ok) state.budgetBaseline = { ...state.budgetBaseline, ...basePatch.budget };
  }

  const copies = [];
  const snapPath = opts.home
    ? path.join(String(opts.home), 'loops', safe, 'definition.json')
    : definitionSnapshotPath(safe, pathOpts);
  try {
    atomicWriteJson(snapPath, state.definition);
    copies.push({ path: snapPath, kind: 'snapshot', changed: applied.changed });
  } catch (err) {
    copies.push({ path: snapPath, kind: 'snapshot', error: err.message });
  }

  try {
    const defDir = resolveDefinitionsDir({ ...pathOpts, home: opts.home });
    const defFile = path.join(defDir, `${safe}.json`);
    const wr = writeJsonBudgetField(defFile, patch);
    copies.push({ ...wr, kind: 'definitions' });
  } catch (err) {
    copies.push({ kind: 'definitions', error: err.message });
  }

  const defPath = state.definitionPath ? path.resolve(String(state.definitionPath)) : null;
  if (defPath && fs.existsSync(defPath)) {
    const wr = writeJsonBudgetField(defPath, patch);
    copies.push({ ...wr, kind: 'definitionPath' });
  } else {
    // Best-effort project .agentfleet/loop.json from cwd on the definition.
    const cwd = state.definition && state.definition.cwd ? String(state.definition.cwd) : null;
    if (cwd) {
      const projectLoop = path.join(cwd, '.agentfleet', 'loop.json');
      if (fs.existsSync(projectLoop)) {
        const wr = writeJsonBudgetField(projectLoop, patch);
        copies.push({ ...wr, kind: 'project' });
      }
    }
  }

  appendHistory(state, {
    event: 'loop.budget.updated',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary:
      'budget updated: ' +
      Object.keys(applied.changed)
        .map((k) => {
          const c = applied.changed[k];
          return `${k} ${c.from == null ? '∞' : c.from}→${c.to == null ? '∞' : c.to}`;
        })
        .join(', '),
    changed: applied.changed,
  });
  saveState(state, pathOpts);

  let notifyPromise = null;
  try {
    // Reuse heartbeat channel when configured; diagnosis/history already record the change.
    if (notify.EVENTS && notify.EVENTS.LOOP_HEARTBEAT) {
      notifyPromise = emitLoopNotify(notify.EVENTS.LOOP_HEARTBEAT, state, {
        phaseId: state.phaseId,
        attempt: state.attempt,
        summary: `budget updated for ${safe}`,
        env: pathOpts && pathOpts.env,
      });
    }
  } catch (_) {
    notifyPromise = null;
  }

  return {
    ok: true,
    name: safe,
    changed: applied.changed,
    budget: applied.budget,
    copies,
    state,
    notify: notifyPromise,
  };
}

function modelRequestPath(name, opts) {
  return path.join(loopDir(name, opts), MODEL_REQUEST_FILENAME);
}

/** Queued `{ model, engine?, phaseId? }` changes, oldest first. */
function readModelRequests(file) {
  let raw = null;
  try {
    if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    raw = null;
  }
  const list = raw && Array.isArray(raw.requests) ? raw.requests : raw ? [raw] : [];
  return list.filter((r) => r && typeof r === 'object' && typeof r.model === 'string' && r.model);
}

function removeModelRequest(name, opts) {
  try {
    fs.unlinkSync(modelRequestPath(name, opts));
  } catch (_) {
    /* ignore */
  }
}

/** Engine that runs `phaseId`, or the loop's engine when `phaseId` is null. */
function loopEngineFor(definition, phaseId, env = process.env) {
  const def = definition || {};
  const phase = phaseId ? (def.phases || []).find((p) => p && p.id === phaseId) : null;
  if (phase && phase.engine) return phase.engine;
  if (def.engine) return def.engine;
  try {
    return engineLib.resolveEngine({ env }).engine;
  } catch (_) {
    return 'cursor';
  }
}

/**
 * Apply `{ model, engine?, phaseId? }` to a definition object in place (state
 * definition or a raw loop.json). A loop-level engine change also moves the
 * phases that ran on the old loop engine; phases with another engine keep it.
 * `skipPhaseIds` (finished phases) are never touched.
 * @returns {{ ok: true, changed: object } | { ok: false, error: string }}
 */
function applyModelPatch(def, patch, opts = {}) {
  if (!def || typeof def !== 'object') return { ok: false, error: 'no loop definition' };
  const skip = new Set(opts.skipPhaseIds || []);
  const phases = Array.isArray(def.phases) ? def.phases : [];
  const changed = {};
  const note = (key, from, to) => {
    if ((from || null) !== (to || null)) changed[key] = { from: from || null, to: to || null };
  };
  if (patch.phaseId) {
    const phase = phases.find((p) => p && p.id === patch.phaseId);
    if (!phase) {
      if (opts.missingPhaseOk) return { ok: true, changed, skipped: true };
      return { ok: false, error: `no phase "${patch.phaseId}" in this loop` };
    }
    if (phase.type === 'script') {
      return { ok: false, error: `phase ${patch.phaseId} runs a command, not a model` };
    }
    note('model', phase.model, patch.model);
    phase.model = patch.model;
    if (patch.engine) {
      note('engine', phase.engine, patch.engine);
      phase.engine = patch.engine;
    }
    return { ok: true, changed };
  }
  note('model', def.model, patch.model);
  def.model = patch.model;
  if (patch.engine) {
    const oldEngine = def.engine || null;
    note('engine', oldEngine, patch.engine);
    def.engine = patch.engine;
    for (const p of phases) {
      if (!p || skip.has(p.id) || p.type === 'script') continue;
      if (p.engine && oldEngine && p.engine === oldEngine) p.engine = patch.engine;
    }
  }
  return { ok: true, changed };
}

function writeJsonModelField(filePath, patch) {
  if (!fs.existsSync(filePath)) return { ok: true, skipped: true, path: filePath };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    return { ok: false, error: err.message, path: filePath };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `invalid JSON object at ${filePath}`, path: filePath };
  }
  const applied = applyModelPatch(raw, patch, { missingPhaseOk: true });
  if (!applied.ok) return { ...applied, path: filePath };
  if (applied.skipped || !Object.keys(applied.changed).length) {
    return { ok: true, skipped: true, path: filePath, changed: {} };
  }
  atomicWriteJson(filePath, raw);
  return { ok: true, path: filePath, changed: applied.changed };
}

function finishedPhaseIds(state) {
  return Object.entries((state && state.phases) || {})
    .filter(([, ps]) => ps && (ps.status === 'passed' || ps.status === 'skipped'))
    .map(([id]) => id);
}

/** Pending phases that keep their own model after a loop-level change. */
function phasesWithOwnModel(state) {
  const done = new Set(finishedPhaseIds(state));
  return ((state.definition && state.definition.phases) || [])
    .filter((p) => p && p.model && !done.has(p.id) && p.type !== 'script')
    .map((p) => ({ id: p.id, model: p.model }));
}

/**
 * Change the model a loop uses, from its next phase on. Like
 * `updateLoopBudget`, it updates every known copy of the definition: the
 * definitions dir copy and the project loop.json (or `definitionPath`).
 *
 * With no live runner it also rewrites state.json and the definition
 * snapshot. A live runner owns state.json, so the change goes to
 * model-request.json and the runner applies it before its next phase starts.
 *
 * Does not check the model with the engine; `setLoopModel` does that first.
 * @param {{ model: string, engine?: string, phaseId?: string }} patch
 */
function updateLoopModel(name, patch = {}, opts = {}) {
  const safe = safeLoopName(name);
  const pathOpts = opts && opts.env ? { env: opts.env } : opts;
  const state = loadState(safe, pathOpts);
  if (!state) return { ok: false, error: `no loop state for "${safe}"` };
  const model = normalizeModel(patch.model, 'model');
  if (!model) return { ok: false, error: 'model is required' };
  if (typeof model === 'object') return { ok: false, error: model.error };
  let engine = null;
  if (patch.engine) {
    try {
      engine = config.validateEngine(String(patch.engine));
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  const phaseId = patch.phaseId != null && String(patch.phaseId).trim() ? String(patch.phaseId).trim() : null;
  if (phaseId) {
    const ps = state.phases && state.phases[phaseId];
    if (ps && (ps.status === 'passed' || ps.status === 'skipped')) {
      return { ok: false, error: `phase ${phaseId} already finished` };
    }
  }
  const request = { model, ...(engine ? { engine } : {}), ...(phaseId ? { phaseId } : {}) };

  // Apply to a copy first so a bad phase id changes nothing.
  const nextDefinition = JSON.parse(JSON.stringify(state.definition || {}));
  const trial = applyModelPatch(nextDefinition, request, { skipPhaseIds: finishedPhaseIds(state) });
  if (!trial.ok) return trial;

  const lock = readLockInfo(safe, pathOpts);
  const runnerLive = Boolean(lock && lock.alive);
  const copies = [];

  if (runnerLive) {
    const reqPath = modelRequestPath(safe, pathOpts);
    try {
      const queued = readModelRequests(reqPath);
      atomicWriteJson(reqPath, { requests: [...queued, { ...request, at: nowIso() }] });
      copies.push({ path: reqPath, kind: 'request' });
    } catch (err) {
      return { ok: false, error: `could not record the model change: ${err.message}` };
    }
  } else {
    state.definition = nextDefinition;
    appendHistory(state, {
      event: 'loop.model.updated',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: modelChangeSummary(request),
      changed: trial.changed,
    });
    saveState(state, pathOpts);
    const snapPath = definitionSnapshotPath(safe, pathOpts);
    try {
      atomicWriteJson(snapPath, state.definition);
      copies.push({ path: snapPath, kind: 'snapshot', changed: trial.changed });
    } catch (err) {
      copies.push({ path: snapPath, kind: 'snapshot', error: err.message });
    }
    removeModelRequest(safe, pathOpts);
  }

  try {
    const defDir = resolveDefinitionsDir({ ...pathOpts, home: opts.home });
    copies.push({ ...writeJsonModelField(path.join(defDir, `${safe}.json`), request), kind: 'definitions' });
  } catch (err) {
    copies.push({ kind: 'definitions', error: err.message });
  }
  const defPath = state.definitionPath ? path.resolve(String(state.definitionPath)) : null;
  if (defPath && fs.existsSync(defPath)) {
    copies.push({ ...writeJsonModelField(defPath, request), kind: 'definitionPath' });
  } else {
    const cwd = state.definition && state.definition.cwd ? String(state.definition.cwd) : null;
    const projectLoop = cwd ? path.join(cwd, '.agentfleet', 'loop.json') : null;
    if (projectLoop && fs.existsSync(projectLoop)) {
      copies.push({ ...writeJsonModelField(projectLoop, request), kind: 'project' });
    }
  }

  return {
    ok: true,
    name: safe,
    model,
    engine: engine || loopEngineFor(nextDefinition, phaseId, (opts && opts.env) || process.env),
    phaseId,
    changed: trial.changed,
    pending: runnerLive,
    keepOwnModel: phaseId ? [] : phasesWithOwnModel({ ...state, definition: nextDefinition }),
    copies,
    state,
  };
}

function modelChangeSummary(req) {
  return (
    `model ${req.model}` +
    (req.engine ? ` on ${req.engine}` : '') +
    (req.phaseId ? ` for phase ${req.phaseId}` : '') +
    ' from the next phase'
  );
}

/**
 * Check the model with its engine (engine-models.checkModel), then save it
 * with `updateLoopModel`. Nothing is saved when the check fails.
 * opts: noCheck, checkModel (test seam), spawn, env, home.
 */
async function setLoopModel(name, patch = {}, opts = {}) {
  const safe = safeLoopName(name);
  const pathOpts = opts && opts.env ? { env: opts.env } : opts;
  const state = loadState(safe, pathOpts);
  if (!state) return { ok: false, error: `no loop state for "${safe}"` };
  const env = (opts && opts.env) || process.env;
  const phaseId = patch.phaseId != null && String(patch.phaseId).trim() ? String(patch.phaseId).trim() : null;
  let engine = patch.engine ? String(patch.engine).trim().toLowerCase() : null;
  if (!engine) engine = loopEngineFor(state.definition, phaseId, env);
  let check = { ok: true, checked: false, message: 'check skipped' };
  if (!opts.noCheck) {
    const checkFn = opts.checkModel || require('./engine-models').checkModel;
    check = await checkFn(engine, patch.model, { env, spawn: opts.spawn });
    if (!check.ok) {
      return { ok: false, error: check.message, suggestion: check.suggestion || null, check, engine };
    }
  }
  const result = updateLoopModel(safe, { ...patch, phaseId }, opts);
  if (!result.ok) return result;
  const warnings = check.warning ? [makeWarning('model-unchecked', check.message, { field: 'model' })] : [];
  return { ...result, check, warnings };
}

/**
 * Runner side of `updateLoopModel`: apply model-request.json before the next
 * phase starts, record it, and remove the request.
 */
function applyModelRequestFromDisk(state, name, env) {
  const loopOpts = env && env.AGENTFLEET_HOME ? { env } : {};
  const requests = readModelRequests(modelRequestPath(name, loopOpts));
  removeModelRequest(name, loopOpts);
  if (!requests.length) return null;
  const skip = finishedPhaseIds(state);
  let last = null;
  for (const req of requests) {
    const applied = applyModelPatch(state.definition, req, { skipPhaseIds: skip });
    appendHistory(state, {
      event: applied.ok ? 'loop.model.updated' : 'loop.model.skipped',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: applied.ok ? modelChangeSummary(req) : `model change not applied: ${applied.error}`,
      ...(applied.ok ? { changed: applied.changed } : {}),
    });
    last = applied;
  }
  saveState(state);
  try {
    atomicWriteJson(definitionSnapshotPath(name, loopOpts), state.definition);
  } catch (_) {
    /* best-effort */
  }
  return last;
}

function realpathOr(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(String(p));
  }
}

/**
 * Merge a validated loop file onto the loop's current definition without
 * touching state: passed phases keep their stored version, other phases take
 * the file's version, new phase ids are appended. cwd may not change.
 */
function planConfigReload(state, fileDefinition) {
  const stored = (state && state.definition) || {};
  const storedCwd = stored.cwd ? String(stored.cwd) : null;
  if (!storedCwd || !fileDefinition.cwd || realpathOr(fileDefinition.cwd) !== realpathOr(storedCwd)) {
    return {
      ok: false,
      error:
        `the file sets cwd ${fileDefinition.cwd || '(none)'} but the loop runs in ${storedCwd || '(unknown)'}; ` +
        'reload cannot change cwd',
    };
  }
  const merge = mergeDefinitionForContinue(stored, fileDefinition, state.phases);
  const merged = { ...merge.definition, cwd: storedCwd };
  const maxPhases = merged.budget && merged.budget.maxPhases != null ? merged.budget.maxPhases : null;
  if (maxPhases != null && merged.phases.length > maxPhases) {
    return { ok: false, error: `budget maxPhases exceeded (${merged.phases.length}/${maxPhases})` };
  }
  const changes = configReload.summarizeChanges(stored, merged);
  return {
    ok: true,
    definition: merged,
    addedPhaseIds: merge.addedPhaseIds,
    changes,
    summary: configReload.describeChanges(changes),
  };
}

/**
 * Apply loops/<name>/reload-request.json to `state` (shared by `aflt loop
 * reload` with no runner and by the runner at its safe points). The request
 * is removed either way. Returns { changes, summary } when applied, else null;
 * a request that cannot apply is recorded as loop.config.reload_skipped.
 */
function applyReloadRequest(state, name, loopOpts) {
  const dir = loopDir(name, loopOpts);
  if (!configReload.hasRequest(dir)) return null;
  const req = configReload.readRequest(dir);
  configReload.removeRequest(dir);
  const skip = (reason) => {
    try {
      appendHistory(state, {
        event: 'loop.config.reload_skipped',
        phaseId: state.phaseId,
        attempt: state.attempt,
        summary: `config reload not applied: ${reason}`,
        file: req && req.file ? req.file : null,
      });
      saveState(state, loopOpts);
    } catch (_) {
      /* never throw into the runner */
    }
    return null;
  };
  if (!req) return skip('the reload request could not be read; run aflt loop reload again');
  try {
    let text = null;
    try {
      text = fs.readFileSync(String(req.file), 'utf8');
    } catch (_) {
      text = null;
    }
    if (text == null) return skip(`${req.file} is gone; run aflt loop reload again`);
    const approved = req.approvedConfig || {};
    const storedCwd =
      state.definition && state.definition.cwd ? realpathOr(String(state.definition.cwd)) : realpathOr(process.cwd());
    if (!loopPrompt.verifyApprovedConfig(storedCwd, approved, req.file, text)) {
      return skip('the file changed after the reload was requested; run aflt loop reload again');
    }
    const plan = planConfigReload(state, req.fileDefinition);
    if (!plan.ok) return skip(plan.error);
    state.definition = plan.definition;
    if (!state.phases || typeof state.phases !== 'object') state.phases = {};
    for (const p of state.definition.phases) {
      if (p && p.id && !state.phases[p.id]) state.phases[p.id] = emptyPhaseState(p);
    }
    try {
      const r = require('./loop-snapshot').snapshotLoopFiles(state.definition, dir, {
        phaseStatus: state.phases,
        skipPassed: true,
        refresh: true,
      });
      printWarnings(r.warnings);
    } catch (_) {
      /* best-effort; prompts still resolve from promptFile */
    }
    const at = nowIso();
    const approvedFiles =
      approved.files ||
      (approved.path && approved.hash
        ? [{ path: approved.path, hash: approved.hash, kind: 'loop-config' }]
        : []);
    state.approvedConfig = {
      path: approved.path || null,
      hash: approved.hash,
      files: approvedFiles,
      at,
    };
    state.lastReload = {
      at,
      file: String(req.file),
      summary: plan.summary,
      protectedChanged: plan.changes.protectedChanged,
    };
    appendHistory(state, {
      event: 'loop.config.reloaded',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: `config reloaded from ${req.file}: ${plan.summary}`,
      file: String(req.file),
      changes: plan.changes,
    });
    saveState(state, loopOpts);
    try {
      atomicWriteJson(definitionSnapshotPath(name, loopOpts), state.definition);
    } catch (_) {
      /* best-effort */
    }
    return { changes: plan.changes, summary: plan.summary };
  } catch (err) {
    return skip(err && err.message ? err.message : String(err));
  }
}

/** Runner side of `reloadLoopConfig`; mirrors applyModelRequestFromDisk. */
function applyReloadRequestFromDisk(state, name, env) {
  const loopOpts = env && env.AGENTFLEET_HOME ? { env } : {};
  return applyReloadRequest(state, name, loopOpts);
}

/**
 * `aflt loop reload`: re-read a running (or failed, paused, ...) loop's
 * config file after the operator edited it. A live runner gets
 * reload-request.json and applies it at its next safe point; otherwise the
 * change applies now. Never starts a runner. Refused from inside a loop's own
 * agent or check process (AFLT_LOOP_AGENT / AFLT_LOOP), so an agent cannot
 * approve changes to its own protected config.
 * opts: file, dryRun, env, home.
 */
function reloadLoopConfig(name, opts = {}) {
  const env = opts.env || process.env;
  const insideLoop = envNonEmpty(env, 'AFLT_LOOP_AGENT') || envNonEmpty(env, 'AFLT_LOOP');
  if (insideLoop) {
    return {
      ok: false,
      code: 'LOOP_AGENT',
      error:
        `aflt loop reload is an operator action and cannot run from inside loop "${insideLoop}" ` +
        '(its agent or check). Run it from your own terminal.',
    };
  }
  const safe = safeLoopName(name);
  const pathOpts = opts.home ? { home: opts.home } : opts.env ? { env: opts.env } : {};
  const state = loadState(safe, pathOpts);
  if (!state) return { ok: false, error: `no loop state for "${safe}"` };
  if (state.status === 'completed') {
    return {
      ok: false,
      status: 'completed',
      error: `loop "${safe}" is completed; edit its file and run aflt loop continue ${safe} instead`,
    };
  }
  const storedCwd = state.definition && state.definition.cwd ? String(state.definition.cwd) : null;
  let file = null;
  if (opts.file) file = path.resolve(expandUserPath(String(opts.file)));
  else if (state.definitionPath) file = path.resolve(String(state.definitionPath));
  else if (storedCwd) file = path.join(storedCwd, '.agentfleet', 'loop.json');
  if (!file) return { ok: false, error: `loop "${safe}" has no definition file; pass one: aflt loop reload ${safe} <file>` };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return { ok: false, error: `loop file not found: ${file}`, path: file };
  }
  let validated;
  try {
    validated = validateFile(file, { env });
  } catch (err) {
    return { ok: false, error: err.message, path: file };
  }
  if (!validated.ok) {
    return {
      ok: false,
      error: `invalid loop definition: ${(validated.errors || []).join('; ') || 'unknown error'}`,
      errors: validated.errors || [],
      path: validated.path || file,
    };
  }
  if (validated.definition.name !== safe) {
    return {
      ok: false,
      error: `${validated.path} defines loop "${validated.definition.name}", not "${safe}"`,
      path: validated.path,
    };
  }
  const plan = planConfigReload(state, validated.definition);
  if (!plan.ok) return { ok: false, error: plan.error, path: validated.path };
  const approvedFiles = loopPrompt.buildApprovedConfigFiles(
    realpathOr(storedCwd),
    realpathOr(validated.path),
    text,
    validated.definition
  );
  const primary = approvedFiles.find((f) => f.kind === 'loop-config') || approvedFiles[0];
  const approvedConfig = {
    path:
      primary && primary.path
        ? primary.path
        : configReload.relativeConfigPath(realpathOr(storedCwd), realpathOr(validated.path)),
    hash: primary && primary.hash ? primary.hash : protectedPaths.hashLoopConfig(text),
    files: approvedFiles,
  };
  const lock = readLockInfo(safe, pathOpts);
  const runnerLive = Boolean(lock && lock.alive);
  const out = {
    name: safe,
    path: validated.path,
    status: state.status,
    runnerLive,
    approvedConfig,
    changes: plan.changes,
    summary: plan.summary,
    warnings: validated.warnings || [],
  };
  if (opts.dryRun) return { ok: true, dryRun: true, pending: false, applied: false, ...out };
  const dir = loopDir(safe, pathOpts);
  try {
    configReload.writeRequest(dir, {
      at: nowIso(),
      file: validated.path,
      fileDefinition: validated.definition,
      approvedConfig,
      changes: plan.changes,
    });
  } catch (err) {
    return { ok: false, error: `could not record the reload: ${err.message}`, path: validated.path };
  }
  if (runnerLive) {
    return { ok: true, pending: true, applied: false, requestPath: configReload.requestPath(dir), ...out };
  }
  const applied = applyReloadRequest(state, safe, pathOpts);
  if (!applied) {
    const last = (state.history || []).slice(-1)[0];
    return { ok: false, error: (last && last.summary) || 'config reload not applied', path: validated.path };
  }
  return {
    ok: true,
    pending: false,
    applied: true,
    ...out,
    changes: applied.changes,
    summary: applied.summary,
    status: state.status,
    state,
  };
}

/** Pending reload + last applied reload for `aflt loop status`. */
function reloadStatusOf(state, loopOpts) {
  let pending = false;
  try {
    pending = configReload.hasRequest(loopDir(state.name, loopOpts));
  } catch (_) {
    pending = false;
  }
  return { reloadPending: pending, lastReload: state.lastReload || null };
}

/** Coded warning for a phase that ran on a fallback model (never a silent swap). */
function modelFallbackWarning(loopName, phaseId, fallback) {
  const engineModels = require('./engine-models');
  const to = engineModels.friendlyNameFor(fallback.to);
  return makeWarning('model-fallback', `${phaseId} used ${to}; ${fallback.from} isn't available`, {
    hint: `Pick a model it can use: aflt loop model ${loopName} <id>`,
    phaseId,
    from: fallback.from,
    to: fallback.to,
  });
}

function recordModelFallback(state, phase, fallback, opts = {}) {
  const w = modelFallbackWarning(state.name, phase.id, fallback);
  state.warnings = mergeWarnings(state.warnings, [w]).slice(-20).map((x) => ({ ...x }));
  appendHistory(state, {
    event: 'loop.model.fallback',
    phaseId: phase.id,
    attempt: state.attempt,
    summary: w.message,
    code: w.code,
    from: fallback.from,
    to: fallback.to,
  });
  printWarnings([w], { quiet: Boolean(opts.quiet) });
  return w;
}

/**
 * Reset a failed (or current) phase to pending and re-queue the loop for resume.
 */
function retryPhase(name, opts = {}) {
  const safe = safeLoopName(name);
  const pathOpts = opts && opts.env ? { env: opts.env } : opts;
  const state = loadState(safe, pathOpts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (state.status === 'completed') {
    return {
      ok: false,
      error: `loop "${safe}" is completed; use aflt loop continue or --fresh`,
      status: 'completed',
      state,
    };
  }
  if (state.gate && state.gate.waiting) {
    return {
      ok: false,
      error: 'loop is waiting for approval; use aflt loop approve',
      status: 'waiting',
      state,
    };
  }

  const phases = (state.definition && state.definition.phases) || [];
  let phaseId =
    opts.phaseId != null && String(opts.phaseId).trim()
      ? String(opts.phaseId).trim()
      : state.phaseId || null;
  if (!phaseId && phases.length) {
    // Prefer last failed phase, else current index.
    for (let i = phases.length - 1; i >= 0; i--) {
      const id = phases[i] && phases[i].id;
      if (id && state.phases && state.phases[id] && state.phases[id].status === 'failed') {
        phaseId = id;
        break;
      }
    }
  }
  if (!phaseId) {
    return { ok: false, error: 'no phase to retry', state };
  }
  const idx = phases.findIndex((p) => p && p.id === phaseId);
  if (idx < 0) {
    return { ok: false, error: `unknown phase: ${phaseId}`, state };
  }

  if (!state.phases || typeof state.phases !== 'object') state.phases = {};
  if (!state.phases[phaseId] || typeof state.phases[phaseId] !== 'object') {
    state.phases[phaseId] = { id: phaseId };
  }
  const ps = state.phases[phaseId];
  ps.status = 'pending';
  ps.lastError = null;
  if (ps.lastEval) delete ps.lastEval;
  delete ps.wait;
  state.phaseId = phaseId;
  state.phaseIndex = idx;
  state.attempt = 1;
  state.step = 'run';
  state.status = 'pending';
  state.active = true;
  state.pauseRequested = false;
  state.stopRequested = false;
  state.lastError = null;
  clearRunnerRecovery(state);
  appendHistory(state, {
    event: 'loop.phase.retry',
    phaseId,
    attempt: state.attempt,
    summary: `retry phase ${phaseId}`,
  });
  saveState(state, pathOpts);
  resolveNeedsHumanFile(safe, { status: state.status, resolvedBy: 'retry' }, pathOpts);
  return { ok: true, name: safe, phaseId, status: state.status, state, active: true };
}

function requestResume(name, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (state.status === 'completed') {
    return {
      ok: true,
      status: 'completed',
      state,
      message: 'loop already completed',
      hint:
        `loop ${safe} is already completed; run \`aflt loop continue ${safe}\` ` +
        'to append new phases, or `aflt loop run <file> --fresh` to restart from scratch',
    };
  }
  if (state.status === 'waiting' || (state.gate && state.gate.waiting)) {
    return {
      ok: false,
      status: 'waiting',
      state,
      error: 'loop is waiting for approval; use approve',
    };
  }
  if (state.status === 'needs_human' && !opts.force) {
    return {
      ok: false,
      status: 'needs_human',
      state,
      error: 'loop needs human attention; pass force to resume',
    };
  }
  if (state.status === 'failed' && !opts.force) {
    return {
      ok: false,
      status: 'failed',
      state,
      error: 'loop failed; pass force to resume',
    };
  }
  if (state.status === 'stopped' && !opts.force) {
    return {
      ok: false,
      status: 'stopped',
      state,
      error: 'loop stopped; pass force to resume or re-start the definition',
    };
  }

  state.active = true;
  state.pauseRequested = false;
  state.stopRequested = false;
  state.lastError = null;
  if (
    state.status === 'paused' ||
    state.status === 'stopped' ||
    state.status === 'failed' ||
    state.status === 'needs_human'
  ) {
    if (state.status === 'needs_human') prepareResumeFromNeedsHuman(state);
    state.status = 'pending';
    state.pausedAt = null;
  }
  appendHistory(state, {
    event: 'loop.resume_requested',
    phaseId: state.phaseId,
    attempt: state.attempt,
    summary: 'resume requested',
  });
  saveState(state, opts);
  resolveNeedsHumanFile(safe, { status: state.status, resolvedBy: 'resume' }, opts);
  return { ok: true, status: state.status, state, active: true };
}

/**
 * Release an approval gate (`gate: "approve"`). Marks the phase approved and
 * re-activates the loop; callers then start a runner with `ensureLoopRunner`.
 */
function notWaitingMessage(name, state) {
  const base = `loop is not waiting for approval (status=${state.status})`;
  const hints = {
    failed: `${state.lastError ? `last error: ${state.lastError}\n` : ''}to retry from phase ${state.phaseId || '-'}: aflt loop resume ${name} --force`,
    stopped: `to continue: aflt loop resume ${name} --force`,
    paused: `to continue: aflt loop resume ${name}`,
    pending: `already approved or queued; to run it now: aflt loop resume ${name}`,
    completed: 'nothing left to run',
  };
  return hints[state.status] ? `${base}\n${hints[state.status]}` : base;
}

function requestApprove(name, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  const waiting =
    state.status === 'waiting' || Boolean(state.gate && state.gate.waiting);
  if (!waiting && !opts.force) {
    return {
      ok: false,
      status: state.status,
      state,
      error: notWaitingMessage(safe, state),
    };
  }

  const phaseId =
    (opts.phaseId != null && String(opts.phaseId).trim()) ||
    (state.gate && state.gate.phaseId) ||
    state.phaseId;
  if (!phaseId || !state.phases || !state.phases[phaseId]) {
    return { ok: false, error: `unknown phase for approval: ${phaseId || '(none)'}`, state };
  }

  const phaseState = state.phases[phaseId];
  phaseState.gateApproved = true;
  if (!phaseState.baseSha && state.definition && state.definition.cwd) {
    phaseState.baseSha = capturePhaseBaseSha(state.definition.cwd);
    if (!phaseState.baseSha) {
      const reason = protectedPaths.baseShaFailureReason(state.definition.cwd);
      // Non-git loop cwd is allowed; missing commits on a git repo is not.
      if (reason && reason !== 'not a git repository') {
        return {
          ok: false,
          error: `could not record base commit for phase ${phaseId}: ${reason}`,
          state,
        };
      }
    }
  }
  state.gate = {
    phaseId,
    waiting: false,
    at: state.gate && state.gate.at ? state.gate.at : null,
    approvedAt: nowIso(),
  };
  state.status = 'pending';
  state.active = true;
  state.pauseRequested = false;
  state.stopRequested = false;
  state.lastError = null;
  if (state.step === 'gate') state.step = 'run';
  appendHistory(state, {
    event: 'loop.gate.approved',
    phaseId,
    attempt: state.attempt,
    summary: `approval granted for phase ${phaseId}`,
  });
  saveState(state, opts);
  recordMemoryTransition(
    state,
    {
      event: 'loop.gate.approved',
      phaseId,
      attempt: state.attempt,
      summary: `approval granted for phase ${phaseId}`,
      writeNote: false,
    },
    opts
  );
  const notifyPromise = emitLoopNotify(notify.EVENTS.LOOP_GATE_APPROVED, state, {
    phaseId,
    attempt: state.attempt,
    summary: `approval granted for phase ${phaseId}`,
    env: opts.env,
    ...opts,
  });
  return {
    ok: true,
    status: state.status,
    state,
    active: true,
    phaseId,
    notify: notifyPromise,
  };
}

function requestPause(name, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (TERMINAL_STATUSES.has(state.status)) {
    return { ok: true, status: state.status, state, message: `loop already ${state.status}` };
  }
  if (state.status === 'paused') {
    return { ok: true, status: 'paused', state, message: 'loop already paused' };
  }

  state.pauseRequested = true;
  saveState(state, opts);

  const lock = readLockInfo(safe, opts);
  let signaled = false;
  // Soft signal: do not SIGTERM on pause (runner yields between steps).
  if (!lock || !lock.alive) {
    markLoopPaused(state, 'paused (no live runner)', opts);
  }

  return {
    ok: true,
    status: state.status,
    pauseRequested: state.pauseRequested,
    signaled,
    lock,
    state,
  };
}

function requestStop(name, opts = {}) {
  const safe = safeLoopName(name);
  const state = loadState(safe, opts);
  if (!state) {
    return { ok: false, error: `no loop state for "${safe}"` };
  }
  if (state.status === 'completed' || state.status === 'failed' || state.status === 'stopped') {
    state.active = false;
    saveState(state, opts);
    return { ok: true, status: state.status, state, message: `loop already ${state.status}` };
  }
  state.stopRequested = true;
  state.pauseRequested = false;
  state.active = false;
  saveState(state, opts);

  const lock = readLockInfo(safe, opts);
  let signaled = false;
  if (lock && lock.alive && lock.pid && lock.pid !== process.pid) {
    try {
      process.kill(lock.pid, 'SIGTERM');
      signaled = true;
    } catch (_) {
      /* ignore */
    }
  }

  // If no runner holds the lock, mark stopped immediately.
  if (!lock || !lock.alive) {
    state.status = 'stopped';
    state.stoppedAt = nowIso();
    state.stopRequested = false;
    state.active = false;
    appendHistory(state, {
      event: 'loop.stopped',
      phaseId: state.phaseId,
      attempt: state.attempt,
      summary: 'stopped (no live runner)',
    });
    saveState(state, opts);
    resolveNeedsHumanFile(safe, { status: 'stopped', resolvedBy: 'stop' }, opts);
  }

  return {
    ok: true,
    status: state.status,
    stopRequested: state.stopRequested,
    signaled,
    lock,
    state,
  };
}

function formatEvalTail(lastEval, cap = EVAL_TAIL_CAP) {
  if (!lastEval || typeof lastEval !== 'object') return null;
  const parts = [];
  if (lastEval.stdout) parts.push(String(lastEval.stdout));
  if (lastEval.stderr) parts.push(String(lastEval.stderr));
  const combined = parts.join('\n').trim();
  if (!combined) {
    return {
      at: lastEval.at || null,
      code: lastEval.code != null ? lastEval.code : null,
      timedOut: Boolean(lastEval.timedOut),
      text: '',
    };
  }
  return {
    at: lastEval.at || null,
    code: lastEval.code != null ? lastEval.code : null,
    timedOut: Boolean(lastEval.timedOut),
    text: truncateText(combined, cap),
  };
}

function buildStepPipeline(state) {
  const phases = (state.definition && state.definition.phases) || [];
  const phase = phases[state.phaseIndex] || null;
  const step = state.step || 'run';
  const isPlanNext = Boolean(phase && phase.type === 'plan-next');
  const mode =
    isPlanNext || (phase && phase.mode === 'plan') ? 'plan' : 'develop';
  const hasGate = Boolean(phase && phase.gate === 'approve');
  const waitingGate = Boolean(state.gate && state.gate.waiting) || step === 'gate';
  const hasWait = Boolean(phase && Array.isArray(phase.waitFor) && phase.waitFor.length);
  const phaseWait = phase && state.phases && state.phases[phase.id] && state.phases[phase.id].wait;
  const stages = [
    {
      id: 'plan',
      label: 'plan',
      active: step === 'run' && mode === 'plan' && !waitingGate,
      done: false,
    },
    {
      id: 'develop',
      label: 'develop',
      active: step === 'run' && mode !== 'plan' && !waitingGate,
      done: step === 'eval' || step === 'fix' || (step === 'gate' && false),
    },
    {
      id: 'evaluate',
      label: 'evaluate',
      active: step === 'eval',
      done: step === 'fix',
    },
    {
      id: 'revise',
      label: 'revise',
      active: step === 'fix',
      done: false,
    },
  ];
  if (hasWait) {
    stages.unshift({
      id: 'wait',
      label: 'wait',
      active: step === 'wait',
      done: Boolean(phaseWait && phaseWait.satisfiedAt),
    });
  }
  if (hasGate || waitingGate) {
    stages.push({
      id: 'approve',
      label: 'approve',
      active: waitingGate,
      done: Boolean(phase && state.phases && state.phases[phase.id] && state.phases[phase.id].gateApproved),
    });
  }
  stages.push({
    id: 'next',
    label: 'next',
    active: false,
    done: false,
  });
  // Mark earlier stages done when later ones are active.
  const activeIdx = stages.findIndex((s) => s.active);
  if (activeIdx > 0) {
    for (let i = 0; i < activeIdx; i++) {
      if (stages[i].id === 'plan' && mode !== 'plan') continue;
      if (stages[i].id === 'develop' && mode === 'plan' && step === 'run') continue;
      stages[i].done = true;
      stages[i].active = false;
    }
  }
  // Freeze on terminal / paused loops — never leave plan/develop "active".
  const status = state && state.status ? String(state.status) : '';
  if (TERMINAL_STATUSES.has(status) || status === 'paused' || status === 'needs_human') {
    for (const s of stages) {
      s.active = false;
      if (status === 'completed') s.done = true;
    }
  }
  return stages;
}

function buildPhasePipeline(state) {
  const phases = (state.definition && state.definition.phases) || [];
  return phases.map((p, i) => {
    const ps = (state.phases && state.phases[p.id]) || {};
    const current = i === state.phaseIndex;
    // plan-next stays "running" while the rounds it planned run; show that.
    const cur = phases[state.phaseIndex];
    const roundRunning =
      p.type === 'plan-next' && !current && ps.status === 'running' && cur && cur.planned ? cur.id : null;
    const atGate = Boolean(current && state.gate && state.gate.waiting && state.gate.phaseId === p.id);
    const atWait = Boolean(
      current && state.status === 'running' && state.step === 'wait' && state.waitFor && state.waitFor.phaseId === p.id
    );
    const evalScore =
      ps.evalScore != null && Number.isFinite(Number(ps.evalScore))
        ? Number(ps.evalScore)
        : extractEvalScore(ps.lastEval);
    const gateFailures = redactGateFailures(ps.gateFailures);
    const phaseError =
      ps.lastError ||
      (ps.onPass && ps.onPass.ok === false && !ps.onPass.skipped
        ? firstErrorLine(ps.onPass.error)
        : null) ||
      (gateFailures.length ? `gate failed: ${gateFailuresShortText(gateFailures)}` : null) ||
      null;
    return {
      id: p.id,
      title: p.title || null,
      index: i,
      type: p.type || 'run',
      planned: Boolean(p.planned),
      status: roundRunning || atGate ? 'waiting' : atWait ? 'blocked' : ps.status || 'pending',
      ...(roundRunning ? { roundRunning } : {}),
      ...(atWait ? { waitingOn: loopWaitFor.waitingOnText(state.waitFor.deps) } : {}),
      ...(Array.isArray(p.waitFor) && p.waitFor.length
        ? { dependsOn: p.waitFor.map((d) => loopWaitFor.dependencyLabel(d)) }
        : {}),
      gate: p.gate || null,
      gateApproved: Boolean(ps.gateApproved),
      acceptance: p.acceptance || null,
      sessionId: ps.sessionId || null,
      sessionTitle: ps.sessionTitle || p.session || null,
      parentSessionId: state.loopRootSessionId || null,
      role: 'worker',
      attempts: ps.attempts || 0,
      engine: ps.engine || p.engine || null,
      failovers: Array.isArray(ps.failovers) ? ps.failovers.map((f) => ({ ...f })) : [],
      current,
      step: current ? state.step : ps.status === 'passed' ? 'done' : 'pending',
      evalScore: evalScore != null ? evalScore : null,
      holdout: ps.holdout || null,
      lastEval: formatEvalTail(ps.lastEval),
      lastError: phaseError ? memory.redactSensitive(String(phaseError)) : null,
      gateFailures,
      onPass: ps.onPass || null,
      runStartSha: ps.runStartSha || (ps.lastRun && ps.lastRun.runStartSha) || null,
      phaseRunStartSha: ps.phaseRunStartSha || null,
      agentCommitted: Array.isArray(ps.agentCommitted) ? [...ps.agentCommitted] : null,
      agentCommitsUndone: ps.agentCommitsUndone || null,
    };
  });
}

function redactGateFailures(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((f) => f && typeof f === 'object')
    .map((f) => ({
      gate: memory.redactSensitive(String(f.gate || '')),
      kind: String(f.kind || ''),
      reason: memory.redactSensitive(String(f.reason || '')),
    }));
}

/**
 * The Loops tab pipeline cut down to what History / Graph draw per phase.
 * `noAgent` marks command-only (`script`) phases, which never start an agent
 * session and so have no registry row of their own.
 */
function loopPhaseSummaries(state) {
  return buildPhasePipeline(state).map((p) => ({
    id: p.id,
    title: p.title,
    index: p.index,
    type: p.type,
    planned: p.planned,
    status: p.status,
    evalScore: p.evalScore,
    sessionId: p.sessionId,
    current: p.current,
    attempts: p.attempts,
    lastError: p.lastError,
    noAgent: p.type === 'script',
    ...(p.waitingOn ? { waitingOn: p.waitingOn } : {}),
  }));
}

/** `opts.usage` (loopUsageTotals) makes tokensUsed match the shown totals. */
function budgetSnapshot(state, nowMs = Date.now(), opts = {}) {
  const budget = (state.definition && state.definition.budget) || {};
  const hoursUsed = hoursElapsedForBudget(state, nowMs);
  const phaseCount =
    (state.definition && state.definition.phases && state.definition.phases.length) || 0;
  const usageForBudget = opts.usage ? { ...state, usage: opts.usage } : state;
  const tokensUsed = tokensForBudget(usageForBudget);
  const baseline = continuationBudgetBaseline(state);
  const snap = {
    maxRuns: budget.maxRuns != null ? budget.maxRuns : null,
    maxHours: budget.maxHours != null ? budget.maxHours : null,
    maxPhases: budget.maxPhases != null ? budget.maxPhases : null,
    maxTokens: budget.maxTokens != null ? budget.maxTokens : null,
    // Per-continuation when budgetBaseline is set; else lifetime totals.
    runsUsed: runsUsedForBudget(state),
    hoursUsed: Math.round(hoursUsed * 1000) / 1000,
    phasesUsed: phaseCount,
    tokensUsed,
    continuation: Boolean(baseline),
    totalRunsUsed: state.runsUsed || 0,
  };
  const usageRollup = opts.usage || (state && state.usage) || null;
  return { ...snap, ...maxTokensBudgetReport(snap, usageRollup) };
}

/** Elapsed ms shown for a loop: active run time (idle gaps excluded). */
function elapsedMsOf(state, nowMs = Date.now()) {
  if (!state || !state.startedAt) return 0;
  return activeElapsedMs(state, nowMs);
}

/**
 * Strip Cursor wrapper + plan-mode / pkill safety preamble from prompt
 * excerpts. Keeps the full prompt intact for engine runs — display only.
 */
function stripPromptPreamble(text) {
  return require('./prompt-text').promptForDisplay(text);
}

function promptExcerpt(text, max = 200) {
  return truncateText(stripPromptPreamble(text), max);
}

/**
 * Resolve a promptFile path: absolute as-is; relative prefers the definition
 * directory, then the loop cwd, then process.cwd().
 */
function resolvePromptFilePath(promptFile, opts = {}) {
  const expanded = expandUserPath(String(promptFile || '').trim());
  if (!expanded) return null;
  if (path.isAbsolute(expanded)) return expanded;
  const bases = [];
  if (opts.definitionDir) bases.push(opts.definitionDir);
  if (opts.baseDir) bases.push(opts.baseDir);
  if (opts.cwd) bases.push(opts.cwd);
  bases.push(process.cwd());
  const seen = new Set();
  for (const base of bases) {
    if (!base) continue;
    const absBase = path.resolve(base);
    if (seen.has(absBase)) continue;
    seen.add(absBase);
    const candidate = path.resolve(absBase, expanded);
    if (fs.existsSync(candidate)) return resolveCwd(candidate);
  }
  const fallbackBase =
    opts.definitionDir || opts.baseDir || opts.cwd || process.cwd();
  return resolveCwd(path.resolve(fallbackBase, expanded));
}

/**
 * Resolve relative companion scripts in eval.command against the definition dir
 * when the file exists there (e.g. improve-gate.js next to the loop JSON).
 */
function resolveEvalCommandPaths(command, opts = {}) {
  const definitionDir = opts.definitionDir || opts.baseDir || null;
  if (!definitionDir) return command;
  const resolveOne = (token) => {
    const s = String(token);
    if (!s || s.startsWith('-') || path.isAbsolute(s)) return s;
    // Only rewrite path-like tokens (has slash or known script suffix).
    if (!/[\\/]/.test(s) && !/\.(js|mjs|cjs|sh|bash|py)$/i.test(s)) return s;
    const candidate = path.resolve(definitionDir, expandUserPath(s));
    if (fs.existsSync(candidate)) return candidate;
    return s;
  };
  if (Array.isArray(command)) return command.map(resolveOne);
  if (typeof command === 'string') {
    // String form runs via sh -c — leave intact unless the whole string is a path.
    const trimmed = command.trim();
    if (!trimmed.includes(' ') && !trimmed.includes('\t')) {
      return resolveOne(trimmed);
    }
    return command;
  }
  return command;
}

/**
 * Best-effort parse of an eval overall score from phase lastEval output.
 * Never invents numbers — only extracts when present.
 */
function extractEvalScore(lastEval) {
  if (!lastEval || typeof lastEval !== 'object') return null;
  const text = [lastEval.stdout, lastEval.stderr].filter(Boolean).join('\n');
  if (!text.trim()) return null;
  const tryObj = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.overall != null && Number.isFinite(Number(obj.overall))) {
      return Math.round(Number(obj.overall) * 10) / 10;
    }
    if (obj.after != null && Number.isFinite(Number(obj.after))) {
      return Math.round(Number(obj.after) * 10) / 10;
    }
    if (obj.score != null && Number.isFinite(Number(obj.score))) {
      return Math.round(Number(obj.score) * 10) / 10;
    }
    return null;
  };
  try {
    const direct = tryObj(JSON.parse(text));
    if (direct != null) return direct;
  } catch (_) {
    /* not pure JSON */
  }
  const last = findLastJsonObject(text, (obj) => tryObj(obj) != null);
  if (last) return tryObj(last);
  const m = text.match(/"overall"\s*:\s*(-?\d+(?:\.\d+)?)/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n)) return Math.round(n * 10) / 10;
  }
  return null;
}

/**
 * Roll up usage-summary.json from phase (and loop-root) sessions onto state.usage.
 */
function refreshLoopUsage(state) {
  if (!state) return null;
  let usageLib;
  let turnsLib;
  try {
    usageLib = require('./usage');
    turnsLib = require('./turns');
  } catch (_) {
    return state.usage || null;
  }
  const summaries = [];
  const seen = new Set();
  const addSession = (id) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    try {
      const summary = turnsLib.readUsageSummary(id);
      if (summary) summaries.push(summary);
    } catch (_) {
      /* ignore */
    }
  };
  if (state.loopRootSessionId) addSession(state.loopRootSessionId);
  const phases = state.phases && typeof state.phases === 'object' ? state.phases : {};
  for (const ps of Object.values(phases)) {
    if (ps && ps.sessionId) addSession(ps.sessionId);
  }
  const merged = usageLib.mergeUsageSummaries(summaries, {
    updatedAt: nowIso(),
  });
  state.usage = merged
    ? usageLib.compactUsageSummary(merged) || merged
    : null;
  state.usageRollupVersion = USAGE_ROLLUP_VERSION;
  return state.usage;
}

const _sessionUsageCache = new Map();

/** True when the registry still has a live headless runPid for this session. */
function sessionHeadlessRunInProgress(sessionId, opts = {}) {
  if (!sessionId) return false;
  try {
    const registry = require('./registry');
    const displayState = require('./display-state');
    const home = opts.home || opts.fleetHome || null;
    const data = home ? registry.loadFromHome(home) : registry.load();
    const list = data && Array.isArray(data.sessions) ? data.sessions : [];
    const row = list.find((s) => s && String(s.id) === String(sessionId));
    if (!row || row.runPid == null) return false;
    return displayState.isPidAlive(row.runPid, opts.isAlive);
  } catch (_) {
    return false;
  }
}

/**
 * De-duplicated usage for one session from turns.jsonl (read-only,
 * mtime-cached), split into engine-reported and estimated parts:
 * `{ reported, estimated }`, each a session summary or null.
 */
function sessionUsageReadOnly(sessionId, usageLib, turnsLib, opts = {}) {
  let home;
  try {
    home = resolveFleetHome(opts);
  } catch (_) {
    return null;
  }
  const file = path.join(home, 'runs', String(sessionId), 'turns.jsonl');
  const live = sessionHeadlessRunInProgress(sessionId, { ...opts, home });
  let hasFile = false;
  let sig = 'missing:' + (live ? '1' : '0');
  try {
    const st = fs.statSync(file);
    hasFile = true;
    sig = st.size + ':' + st.mtimeMs + ':' + (live ? '1' : '0');
  } catch (_) {
    /* no turns file */
  }
  const hit = _sessionUsageCache.get(file);
  if (hit && hit.sig === sig) return hit.value;
  const counted = (s) => (s && (s.turnCount || s.totalTokens != null) ? s : null);
  let value = null;
  if (hasFile) {
    try {
      const turns = turnsLib.readTurns(sessionId, { home });
      value = {
        reported: counted(usageLib.summarizeSessionUsage(turns, { headlessRunInProgress: live, only: 'reported' })),
        estimated: counted(usageLib.summarizeSessionUsage(turns, { headlessRunInProgress: live, only: 'estimated' })),
      };
    } catch (_) {
      value = null;
    }
  } else {
    try {
      const summary = counted(turnsLib.readUsageSummary(sessionId, { home }));
      if (summary) {
        value = summary.accuracy === 'estimated' ? { reported: null, estimated: summary } : { reported: summary, estimated: null };
      }
    } catch (_) {
      value = null;
    }
  }
  _sessionUsageCache.set(file, { sig, value });
  return value;
}

/**
 * A loop's token and turn totals across all its sessions (phase sessions,
 * the loop root, and workers its script phases started). This is the one
 * source for the dashboard, the live view and `aflt loop status`.
 *
 * Read from the loop's own fleet home (`opts.home`, else `opts.env`, else the
 * current one), recomputed from each session's turns (de-duplicated) and
 * never written back. Engine-reported usage wins: when any session has it,
 * totals count reported turns only (`accuracy: "reported"`) and leftover
 * estimates are only counted in `estimatedTurnsNotCounted`. Totals are
 * labeled `estimated` only when no engine-reported usage exists at all.
 * Credits / usd fall back to the per-call records the making-of page uses.
 * storedTotalTokens is set only for pre-fix rollups (no usageRollupVersion)
 * when the state file's rollup disagrees.
 */
function loopUsageTotals(state, opts = {}) {
  if (!state) return null;
  const usageLib = require('./usage');
  const turnsLib = require('./turns');
  const ids = loopSessionIds(state, opts);
  const reported = [];
  const estimated = [];
  for (const id of ids) {
    const s = sessionUsageReadOnly(id, usageLib, turnsLib, opts);
    if (!s) continue;
    if (s.reported) reported.push(s.reported);
    if (s.estimated) estimated.push(s.estimated);
  }
  const counted = reported.length ? reported : estimated;
  const merged = counted.length ? usageLib.mergeUsageSummaries(counted) : null;
  let out = merged ? usageLib.compactUsageSummary(merged) || merged : state.usage ? { ...state.usage } : null;
  if (out && merged) {
    out.accuracy = reported.length ? 'reported' : 'estimated';
    if (reported.length && estimated.length) {
      out.estimatedTurnsNotCounted = estimated.reduce((n, s) => n + (Number(s.turnCount) || 0), 0);
    }
  }
  let calls = null;
  try {
    calls = require('./making-of').costTotalsForSessions(ids, {
      env: opts.env || process.env,
      home: resolveFleetHome(opts),
    });
  } catch (_) {
    calls = null;
  }
  if (calls && calls.credits != null) {
    if (!out) out = { totalTokens: calls.totalTokens, accuracy: 'reported', turnCount: 0 };
    if (out.credits == null) {
      out.credits = calls.credits;
      out.usd = calls.usd;
      out.costBasis = calls.costBasis;
      out.creditsSource = 'per-call';
    }
    out.calls = calls.calls;
    out.callsWithCost = calls.callsWithCost;
  }
  if (out && merged) {
    const stored = state.usage && state.usage.totalTokens != null ? Number(state.usage.totalTokens) : null;
    const preFixRollup =
      state.usageRollupVersion == null ||
      !Number.isFinite(Number(state.usageRollupVersion)) ||
      Number(state.usageRollupVersion) < USAGE_ROLLUP_VERSION;
    if (
      preFixRollup &&
      stored != null &&
      out.totalTokens != null &&
      stored !== Number(out.totalTokens)
    ) {
      out.storedTotalTokens = stored;
      out.recomputed = true;
    }
  }
  return out;
}

/**
 * Cost so far for a loop: recorded credits / dollars (Copilot), active run
 * time, and tokens. Nothing is estimated: engines that record no cost
 * (Cursor) report costKnown=false and "cost unknown".
 */
function costSoFar(state, opts = {}) {
  if (!state) return null;
  let usage = null;
  try {
    usage = opts.usage !== undefined ? opts.usage : loopUsageTotals(state, opts);
  } catch (_) {
    usage = state.usage || null;
  }
  const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const credits = usage ? num(usage.credits) : null;
  const usd = usage ? num(usage.usd) : null;
  const totalTokens = usage ? num(usage.totalTokens) : null;
  let activeMs = 0;
  try {
    activeMs = activeElapsedMs(state, opts.nowMs != null ? opts.nowMs : Date.now());
  } catch (_) {
    activeMs = 0;
  }
  const engines = [];
  const def = state.definition || {};
  for (const p of def.phases || []) {
    const ps = state.phases && state.phases[p.id];
    if (!ps || !ps.sessionId) continue;
    const e = ps.engine || p.engine || def.engine;
    if (e && !engines.includes(e)) engines.push(e);
  }
  if (!engines.length && def.engine) engines.push(def.engine);
  const costKnown = credits != null || usd != null;
  const activeHours = Math.round((activeMs / 3600000) * 100) / 100;
  const bits = [];
  if (credits != null) {
    bits.push(`${credits < 10 ? credits.toFixed(2) : credits.toFixed(1)} credits` + (usd != null ? ' · $' + usd.toFixed(2) : ''));
  } else if (usd != null) {
    bits.push('$' + usd.toFixed(2));
  } else {
    bits.push(`cost unknown (${engines.join('/') || 'engine'} recorded no cost)`);
  }
  const mins = activeMs / 60000;
  bits.push(mins < 90 ? `${Math.round(mins)}m active` : `${(mins / 60).toFixed(1)}h active`);
  if (totalTokens != null) {
    bits.push(
      (totalTokens >= 1e6
        ? `${(totalTokens / 1e6).toFixed(1)}M`
        : totalTokens >= 1e3
          ? `${Math.round(totalTokens / 1e3)}k`
          : String(totalTokens)) + ' tok'
    );
  }
  return {
    costKnown,
    credits,
    usd,
    totalTokens,
    activeMs,
    activeHours,
    runsUsed: state.runsUsed || 0,
    engines,
    text: bits.join(' · '),
  };
}

function loopDefinitionFileAbs(state) {
  if (state && state.definitionPath) return path.resolve(String(state.definitionPath));
  const def = (state && state.definition) || {};
  if (def.cwd) {
    const loopInit = require('./loop-init');
    return path.resolve(String(def.cwd), loopInit.DEFAULT_OUT);
  }
  return null;
}

function capUsageSnapshot(pick, cap) {
  if (!pick || !cap || typeof cap !== 'object') return pick;
  const out = { ...pick };
  if (cap.turnCount != null && Number.isFinite(Number(cap.turnCount))) {
    out.turnCount = Math.min(Number(out.turnCount) || 0, Number(cap.turnCount));
  }
  if (cap.totalTokens != null && Number.isFinite(Number(cap.totalTokens))) {
    const t = out.totalTokens != null ? Number(out.totalTokens) : null;
    if (t != null && Number.isFinite(t)) out.totalTokens = Math.min(t, Number(cap.totalTokens));
  }
  return out;
}

function planUsageFromDraftMappingUsage(mapping) {
  const u = mapping && mapping.usage;
  if (!u || typeof u !== 'object') return null;
  const runs = Number(u.turnCount) || 0;
  const totalTokens =
    u.totalTokens != null && Number.isFinite(Number(u.totalTokens)) ? Number(u.totalTokens) : null;
  if (!runs && (totalTokens == null || totalTokens === 0)) return null;
  const usageLib = require('./usage');
  const accuracy =
    u.accuracy && Object.values(usageLib.ACCURACY).includes(u.accuracy) ? u.accuracy : usageLib.ACCURACY.reported;
  return {
    totalTokens: totalTokens != null && totalTokens !== 0 ? totalTokens : null,
    runs,
    accuracy,
    sessionIds: mapping.sessionId ? [String(mapping.sessionId)] : [],
  };
}

function planUsageFromSessionHits(hits, opts, { legacyCap } = {}) {
  const usageLib = require('./usage');
  const turnsLib = require('./turns');
  let totalTokens = null;
  let runs = 0;
  let accuracy = null;
  for (const s of hits) {
    const u = sessionUsageReadOnly(s.id, usageLib, turnsLib, opts);
    let pick = u && (u.reported || u.estimated);
    if (!pick) continue;
    pick = capUsageSnapshot(pick, legacyCap);
    const pickAcc =
      pick.accuracy ||
      (u.reported ? usageLib.ACCURACY.reported : usageLib.ACCURACY.estimated);
    accuracy = accuracy ? usageLib.weakestAccuracy(accuracy, pickAcc) : pickAcc;
    runs += Number(pick.turnCount) || 0;
    if (pick.totalTokens != null && Number.isFinite(Number(pick.totalTokens))) {
      totalTokens = (totalTokens || 0) + Number(pick.totalTokens);
    }
  }
  if (!runs && totalTokens == null) return null;
  return {
    totalTokens,
    runs,
    accuracy: accuracy || usageLib.ACCURACY.reported,
    sessionIds: hits.map((s) => s.id),
  };
}

/**
 * Usage of the plan-writing session that `aflt loop init` used for this loop
 * definition: per-definition by-out record, else a legacy stamp whose `out`
 * matches this loop file (canonical realpaths; #185). If the project folder has
 * no legacy cwd stamp and no by-out records, title/tag `loop-init-<project|name>`
 * fallback matches main (#115).
 * `aflt usage` counts their runs; the loop's totals and limits do not.
 * @returns {{ totalTokens: number|null, runs: number, accuracy: string, sessionIds: string[] } | null}
 */
function loopPlanUsage(state, opts = {}) {
  const def = (state && state.definition) || {};
  const loopInit = require('./loop-init');
  const stampOpts = { home: opts && opts.home, env: (opts && opts.env) || process.env };

  const defFile = loopDefinitionFileAbs(state);
  const defFileReal = defFile ? realpathOr(defFile) : null;

  const loopCwdRaw = loopInit.loopProjectCwdFromDefinition(def, defFile);
  const loopCwdReal = loopCwdRaw ? realpathOr(loopCwdRaw) : null;

  let sessions;
  try {
    sessions =
      opts && (opts.home || opts.env)
        ? registry.loadFromHome(resolveFleetHome(opts)).sessions || []
        : registry.list({ includeDone: true, includeArchived: true });
  } catch (_) {
    return null;
  }
  const own = new Set(loopSessionIds(state, opts));
  const hits = [];

  const sessionCwdMatchesLoop = (s) => {
    if (!loopCwdReal || !s || !s.cwd) return true;
    return realpathOr(String(s.cwd)) === loopCwdReal;
  };

  const pushHit = (s) => {
    if (!s || !s.id || own.has(s.id) || hits.some((h) => h.id === s.id)) return;
    if (!sessionCwdMatchesLoop(s)) return;
    hits.push(s);
  };

  const planMapping =
    defFileReal != null ? loopInit.findPlanDraftMappingForDefinitionPath(defFile, stampOpts) : null;
  const mappingOk = planMapping && loopInit.planDraftMappingMatchesLoop(planMapping, state);

  const projectUsesByOut =
    loopCwdReal != null && loopInit.projectHasPlanDraftMappingsForCwd(loopCwdReal, stampOpts);

  let legacyStamp = null;

  if (mappingOk) {
    const fromRecord = planUsageFromDraftMappingUsage(planMapping);
    if (fromRecord) return fromRecord;
    if (planMapping.sessionId) {
      const stamped = sessions.find((s) => s && String(s.id) === String(planMapping.sessionId));
      pushHit(stamped);
    }
  } else if (planMapping && !mappingOk) {
    return null;
  } else if (!planMapping && defFileReal) {
    const legacyMatchReals = new Set(loopInit.definitionRealpathsForLegacyStamp(defFile, stampOpts));
    if (loopCwdRaw) {
      legacyStamp = loopInit.readLoopInitStamp(loopCwdRaw, stampOpts);
      if (legacyStamp && legacyStamp.out) {
        if (!legacyMatchReals.has(realpathOr(legacyStamp.out))) legacyStamp = null;
      } else if (legacyStamp) {
        legacyStamp = null;
      }
    }
    if (!legacyStamp) {
      for (const p of legacyMatchReals) {
        legacyStamp = loopInit.findLoopInitLegacyStampByOut(p, stampOpts);
        if (legacyStamp) break;
      }
    }
    if (legacyStamp && legacyStamp.sessionId) {
      const stamped = sessions.find((s) => s && String(s.id) === String(legacyStamp.sessionId));
      pushHit(stamped);
    }
  }

  if (!hits.length && projectUsesByOut) {
    return null;
  }

  const projectTouched =
    loopCwdRaw != null
      ? Boolean(loopInit.readLoopInitStamp(loopCwdRaw, stampOpts)) ||
        loopInit.projectHasPlanDraftMappingsForCwd(loopCwdReal, stampOpts)
      : loopInit.projectHasPlanDraftMappingsForCwd(null, stampOpts);

  if (!hits.length) {
    if (projectTouched) return null;
    return planUsageMainTitleTagFallback(state, sessions, own, opts);
  }

  let legacyCap = null;
  if (legacyStamp && legacyStamp.sessionId && projectUsesByOut) {
    legacyCap = loopInit.readLegacyUsageCapForSession(legacyStamp.sessionId, stampOpts);
  }
  return planUsageFromSessionHits(hits, opts, { legacyCap });
}

/** Pre–#185 title/tag attribution for untouched projects (#115); matches `origin/main`. */
function planUsageMainTitleTagFallback(state, sessions, own, opts) {
  const def = (state && state.definition) || {};
  const normalize = require('./util').normalizeProjectName;
  const names = new Set();
  for (const n of [def.project, def.name]) {
    const s = n ? normalize(String(n)) : '';
    if (s) names.add(`loop-init-${s}`);
  }
  if (!names.size) return null;
  const hits = sessions.filter(
    (s) =>
      s &&
      s.id &&
      !own.has(s.id) &&
      (names.has(String(s.title || '')) || (Array.isArray(s.tags) && s.tags.some((t) => names.has(String(t)))))
  );
  if (!hits.length) return null;
  const usageLib = require('./usage');
  const turnsLib = require('./turns');
  let totalTokens = null;
  let runs = 0;
  let anyReported = false;
  let anyEstimated = false;
  for (const s of hits) {
    const u = sessionUsageReadOnly(s.id, usageLib, turnsLib, opts);
    const pick = u && (u.reported || u.estimated);
    if (!pick) continue;
    if (u.reported) anyReported = true;
    else anyEstimated = true;
    runs += Number(pick.turnCount) || 0;
    if (pick.totalTokens != null && Number.isFinite(Number(pick.totalTokens))) {
      totalTokens = (totalTokens || 0) + Number(pick.totalTokens);
    }
  }
  if (!runs && totalTokens == null) return null;
  return {
    totalTokens,
    runs,
    accuracy: anyReported && anyEstimated ? 'mixed' : anyReported ? 'reported' : 'estimated',
    sessionIds: hits.map((s) => s.id),
  };
}

function loopSessionIds(state, opts = {}) {
  const ids = [];
  const add = (id) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  add(state && state.loopRootSessionId);
  const phases = state && state.phases && typeof state.phases === 'object' ? state.phases : {};
  for (const ps of Object.values(phases)) add(ps && ps.sessionId);
  for (const w of loopWorkerSessions(state, opts)) add(w.id);
  return ids;
}

/**
 * Env for a phase's eval / script command. `aflt spawn` run from inside it
 * tags the new session as a worker of this loop run and phase, so the
 * making-of page and loop usage include AI work a script starts itself.
 */
function loopWorkerEnv(env, state, phaseId) {
  const out = { ...(env || process.env) };
  const name = state && state.definition && state.definition.name;
  if (!name || !phaseId) return out;
  out.AFLT_LOOP = String(name);
  out.AFLT_LOOP_PHASE = String(phaseId);
  if (state.loopRootSessionId) out.AFLT_LOOP_ROOT = String(state.loopRootSessionId);
  else delete out.AFLT_LOOP_ROOT;
  return out;
}

/**
 * Set by a loop's script phase (lib/loop.js loopWorkerEnv): the spawned worker
 * belongs to that loop run and phase, so making-of records its AI calls.
 */
function loopWorkerFromEnv(env) {
  const name = (k) => {
    const v = env && env[k] != null ? String(env[k]).trim() : '';
    return /^[A-Za-z0-9._-]+$/.test(v) ? v : null;
  };
  const loop = name('AFLT_LOOP');
  const phase = name('AFLT_LOOP_PHASE');
  if (!loop || !phase) return null;
  const out = { loop, phase, root: name('AFLT_LOOP_ROOT') };
  const reason = env.AFLT_LOOP_WORKER_OK != null ? String(env.AFLT_LOOP_WORKER_OK).replace(/\s+/g, ' ').trim() : '';
  if (reason) out.reason = reason.slice(0, 200);
  return out;
}

/**
 * Stderr text for `aflt spawn` inside a loop phase. The runner cannot retry,
 * fail over, time out, gate or budget a worker it did not start, so this nudges
 * toward run/plan-next phases unless AFLT_LOOP_WORKER_OK records a reason.
 */
function loopWorkerWarning(loopWorker, sessionId) {
  if (!loopWorker) return '';
  const where = `script phase "${loopWorker.phase}" of loop "${loopWorker.loop}"`;
  if (loopWorker.reason) {
    return `aflt: loop worker ${sessionId} (${where}; reason: ${loopWorker.reason})\n`;
  }
  return [
    `aflt: warning: ${where} started AI worker ${sessionId}.`,
    '  The loop runner does not retry, fail over, time out, gate or budget this worker;',
    "  it only sees the script's exit code. The worker is tracked in the making-of.",
    '  Prefer a "run" phase, or "plan-next" for rounds decided at run time.',
    '  If a known gap requires a script controller, see AGENTS.md "Design a loop before writing a controller".',
    '  Silence with AFLT_LOOP_WORKER_OK=<reason>.',
    '',
  ].join('\n');
}

/**
 * Append one loop.worker.spawned history event per worker this phase started.
 * The runner does this after the phase command, so a separate spawn process
 * never writes state.json while the runner holds it.
 */
function recordLoopWorkers(state, phaseId, phaseState) {
  const seen = new Set((phaseState && phaseState.workers) || []);
  const added = [];
  for (const w of loopWorkerSessions(state)) {
    if (w.loopWorker.phase !== phaseId || seen.has(w.id)) continue;
    seen.add(w.id);
    added.push(w.id);
    appendHistory(state, {
      event: 'loop.worker.spawned',
      phaseId,
      attempt: state.attempt,
      sessionId: w.id,
      ...(w.loopWorker.reason ? { reason: w.loopWorker.reason } : {}),
      summary: `script phase ${phaseId} started AI worker ${w.id}${
        w.loopWorker.reason ? ` (reason: ${w.loopWorker.reason})` : ' (no AFLT_LOOP_WORKER_OK reason)'
      }`,
    });
  }
  if (phaseState && added.length) phaseState.workers = [...seen];
  return added;
}

/** Registry sessions spawned from this loop run's script phases (see loopWorkerEnv). */
function loopWorkerSessions(state, opts = {}) {
  const name = state && state.definition && state.definition.name;
  if (!name) return [];
  let sessions = [];
  try {
    sessions =
      opts && (opts.home || opts.env)
        ? registry.loadFromHome(resolveFleetHome(opts)).sessions || []
        : registry.list({ includeDone: true, includeArchived: true });
  } catch (_) {
    return [];
  }
  const root = state.loopRootSessionId || null;
  return sessions.filter(
    (s) =>
      s &&
      s.loopWorker &&
      s.loopWorker.loop === name &&
      (!root || !s.loopWorker.root || s.loopWorker.root === root)
  );
}

/**
 * Engine/model shown for a loop: the engine the current phase actually runs
 * on (after any `engines` failover), else definition, else first phase, else
 * the worker sessions the loop actually created, else env/config defaults.
 */
function resolveLoopEngineModel(state, env = process.env) {
  const def = (state && state.definition) || {};
  const phases = Array.isArray(def.phases) ? def.phases : [];
  const phaseStates = (state && state.phases) || {};
  const current = state && state.phaseId ? phaseStates[state.phaseId] : null;
  let engine = (current && current.engine) || def.engine || null;
  if (!engine) {
    const hit = phases.find((p) => p && p.engine);
    engine = hit ? hit.engine : null;
  }
  let model = def.model || null;
  if (!model) {
    const hit = phases.find((p) => p && p.model);
    model = hit ? hit.model : null;
  }
  if (!engine || !model) {
    for (const id of loopSessionIds(state)) {
      const session = loadBoundSession(id);
      if (!session) continue;
      if (!engine && session.engine) engine = session.engine;
      if (!model && session.model) model = session.model;
      if (engine && model) break;
    }
  }
  if (!engine) {
    try {
      engine = engineLib.resolveEngine({ env }).engine;
    } catch (_) {
      engine = null;
    }
  }
  if (!model) {
    try {
      model = resolvePhaseModel(phases[0] || null, { ...def, engine }, env) || null;
    } catch (_) {
      model = null;
    }
  }
  return { engine: engine || null, model: model || null };
}

/**
 * In-process `aflt loop run` never sets `active`; a live runner lock pid on a
 * non-terminal loop means the loop is running right now.
 */
function isRunnerLive(state, info) {
  if (!state || TERMINAL_STATUSES.has(state.status)) return false;
  return Boolean(info && info.alive);
}

/**
 * Registry session id → 'completed' | 'failed' for sessions whose loop work is
 * finished (all their phases passed/failed, or a terminal loop root). Used by
 * the dashboard so idle worker sessions show their real outcome.
 */
function collectSessionOutcomes(names = null, opts) {
  const outcomes = {};
  for (const name of names || listLoopNames(opts)) {
    let state;
    try {
      state = loadState(name, opts);
    } catch (_) {
      continue;
    }
    if (!state) continue;
    const bySession = new Map();
    const phases = state.phases && typeof state.phases === 'object' ? state.phases : {};
    for (const ps of Object.values(phases)) {
      if (!ps || !ps.sessionId) continue;
      if (!bySession.has(ps.sessionId)) bySession.set(ps.sessionId, []);
      bySession.get(ps.sessionId).push(ps.status);
    }
    for (const [id, statuses] of bySession) {
      if (statuses.some((st) => st === 'pending' || st === 'running')) continue;
      if (statuses.includes('failed')) outcomes[id] = 'failed';
      else if (statuses.includes('passed')) outcomes[id] = 'completed';
    }
    if (state.loopRootSessionId) {
      if (state.status === 'completed') outcomes[state.loopRootSessionId] = 'completed';
      else if (state.status === 'failed') {
        outcomes[state.loopRootSessionId] = 'failed';
      } else if (state.status === 'stopped') {
        // Keep History counts stable: stopped roots count as failed/idle via
        // collectLoopRootActivity; outcomes map stays failed for rollups.
        outcomes[state.loopRootSessionId] = 'failed';
      }
      // needs_human / paused / waiting / running: see collectLoopRootActivity.
    }
  }
  return outcomes;
}

/**
 * Map a loop's status (+ live runner lock) onto the loop-root master's
 * displayState / activityState for History/Graph. Pure given state + lock info.
 *
 * running (live runner lock only) → working; running|pending without one → idle
 * paused / needs_human / awaiting approval → waiting
 * completed → done/completed
 * failed → failed
 * stopped → idle
 */
function mapLoopStatusToRootActivity(state, lock = null) {
  if (!state) return null;
  const status = state.status ? String(state.status) : '';
  const waitingGate = Boolean(state.gate && state.gate.waiting) || status === 'waiting';
  const runnerLive = isRunnerLive(state, lock || null);
  return require('./display-state').deriveLoopRootDisplayState(status, {
    runnerLive,
    waitingGate,
  });
}

/**
 * Loop-root session id → { displayState, activityState, lastActivityAt }.
 * Used by the dashboard so the master is Working while the loop runs (its
 * registry lastUsed never moves).
 */
function collectLoopRootActivity(names = null, opts) {
  const out = {};
  for (const name of names || listLoopNames(opts)) {
    let state;
    try {
      state = loadState(name, opts);
    } catch (_) {
      continue;
    }
    if (!state || !state.loopRootSessionId) continue;
    let lock = null;
    try {
      lock = readLockInfo(name, opts);
    } catch (_) {
      lock = null;
    }
    const mapped = mapLoopStatusToRootActivity(state, lock);
    if (!mapped) continue;
    const activity = lastActivityOf(state, opts);
    let phases = [];
    try {
      phases = loopPhaseSummaries(state);
    } catch (_) {
      phases = [];
    }
    out[state.loopRootSessionId] = {
      ...mapped,
      lastActivityAt: activity.at || state.updatedAt || null,
      loop: state.name,
      status: state.status,
      phases,
    };
  }
  return out;
}

/**
 * One loop's summary row. `opts.home` / `opts.env` select the loop's fleet
 * home, so a process viewing another space (the dashboard, the live view)
 * reads that space's sessions, not its own.
 */
function summarizeLoopState(state, lock = null, opts = {}) {
  const info = lock || (state ? readLockInfo(state.name, opts) : null);
  const runnerLive = isRunnerLive(state, info);
  const engineModel = resolveLoopEngineModel(state);
  let usage = null;
  try {
    usage = loopUsageTotals(state, opts);
  } catch (_) {
    usage = state.usage || null;
  }
  const budget = budgetSnapshot(state, opts.nowMs != null ? opts.nowMs : Date.now(), { usage });
  let planUsage = null;
  try {
    planUsage = loopPlanUsage(state, opts);
  } catch (_) {
    planUsage = null;
  }
  const activity = lastActivityOf(state, opts);
  const terminal = TERMINAL_STATUSES.has(state.status);
  // Prefer definition/phase/session model; fall back to recorded usage.models
  // (e.g. "Auto") when the definition leaves model unset.
  let model = engineModel.model;
  if (
    !model &&
    usage &&
    Array.isArray(usage.models) &&
    usage.models.length &&
    usage.models[0]
  ) {
    model = String(usage.models[0]);
  }
  const livePhaseId = terminal ? null : state.phaseId;
  const lastPhaseId = state.phaseId || null;
  const round = improveRoundOf(state);
  const titleLookupId =
    (round && round.current) || livePhaseId || lastPhaseId || null;
  return {
    name: state.name,
    status: state.status,
    active: Boolean(state.active) || runnerLive,
    runnerPid: runnerLive ? info.pid : null,
    engine: engineModel.engine,
    model: model || null,
    // Clear live cursor fields for finished loops (keep lastPhaseId for history).
    phaseId: livePhaseId,
    phaseTitle: phaseTitleById(state.definition, titleLookupId),
    lastPhaseId,
    phaseIndex: state.phaseIndex,
    round,
    lastActivityAt: activity.at,
    lastActivitySource: activity.source,
    lastOutput: withLastOutputText(lastOutputOf(state, opts), opts.nowMs),
    attempt: terminal ? null : state.attempt,
    step: terminal ? null : state.step,
    waitFor:
      state.status === 'running' && state.step === 'wait' ? loopWaitFor.waitForView(state.waitFor) : null,
    runsUsed: state.runsUsed,
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
    completedAt: state.completedAt || null,
    failedAt: state.failedAt || null,
    stoppedAt: state.stoppedAt || null,
    pausedAt: state.pausedAt || null,
    needsHumanAt: state.needsHumanAt || null,
    staleNeedsHuman: needsHumanFileIsStale(state, opts),
    escalationFailedRounds: state.escalationFailedRounds || 0,
    elapsedMs: elapsedMsOf(state),
    wallElapsedMs: wallElapsedMsOf(state),
    budget,
    usage: usage || null,
    planUsage,
    gate:
      state.gate && state.gate.waiting
        ? { ...state.gate, costSoFar: costSoFar(state, { usage }) || state.gate.costSoFar || null }
        : state.gate || null,
    loopRootSessionId: state.loopRootSessionId || null,
    loopRootSessionTitle: state.loopRootSessionTitle || null,
    project: state.definition && state.definition.project,
    goal: state.definition && state.definition.goal ? state.definition.goal : null,
    acceptance:
      state.definition && state.definition.acceptance
        ? state.definition.acceptance
        : null,
    plannedPhaseGate:
      (state.definition && state.definition.plannedPhaseGate) ||
      DEFAULT_PLANNED_PHASE_GATE,
    cwd: state.definition && state.definition.cwd
      ? memory.redactSensitive(String(state.definition.cwd))
      : null,
    cwdMissing: loopCwdMissing(state),
    phaseCount: state.definition && Array.isArray(state.definition.phases)
      ? state.definition.phases.length
      : 0,
    stopRequested: Boolean(state.stopRequested),
    pauseRequested: Boolean(state.pauseRequested),
    lastError: state.lastError
      ? memory.redactSensitive(String(state.lastError))
      : null,
    gateFailures: redactGateFailures(
      state.phaseId && state.phases && state.phases[state.phaseId]
        ? state.phases[state.phaseId].gateFailures
        : null
    ),
    lockAlive: Boolean(info && info.alive),
    schedulerCandidate: isSchedulerCandidate(state, info),
    definitionPath: state.definitionPath || null,
    continuedAt: state.continuedAt || null,
    continuationCount: Number(state.continuationCount) || 0,
    continuations: Array.isArray(state.continuations) ? state.continuations : [],
    acceptanceEvalResult: state.acceptanceEvalResult || null,
    warnings: Array.isArray(state.warnings) ? state.warnings.map((w) => ({ ...toWarning(w) })) : [],
    runnerRecovery:
      state.runnerRecovery && typeof state.runnerRecovery === 'object'
        ? { ...state.runnerRecovery }
        : null,
    holdout: loopHoldout.holdoutStatusForState(state),
  };
}

/**
 * Resolve the directory where UI-saved loop definitions are written.
 * Default: `$AGENTFLEET_HOME/loops/definitions`. Override with
 * `config.json` `loop.definitionsDir` / `loop.dir` / top-level `loopsDir`,
 * or `opts.definitionsDir`.
 */
function resolveDefinitionsDir(opts = {}) {
  if (opts.definitionsDir != null && String(opts.definitionsDir).trim()) {
    return path.resolve(expandUserPath(String(opts.definitionsDir).trim()));
  }
  const data = config.load();
  const loopCfg =
    data && data.loop && typeof data.loop === 'object' && !Array.isArray(data.loop)
      ? data.loop
      : {};
  const configured =
    (loopCfg.definitionsDir != null && String(loopCfg.definitionsDir).trim()) ||
    (loopCfg.dir != null && String(loopCfg.dir).trim()) ||
    (data && data.loopsDir != null && String(data.loopsDir).trim()) ||
    null;
  if (configured) {
    return path.resolve(expandUserPath(configured));
  }
  return path.join(loopsRoot(opts), 'definitions');
}

function allowedLoopRoots(opts = {}) {
  const roots = [];
  const add = (p) => {
    if (!p) return;
    const abs = path.resolve(p);
    if (!roots.includes(abs)) roots.push(abs);
  };
  if (opts.home) add(path.join(String(opts.home), 'loops'));
  else add(loopsRoot());
  add(resolveDefinitionsDir(opts));
  return roots;
}

/**
 * Resolve a path for containment checks. Walks up to an existing ancestor so
 * not-yet-created files still normalize like their parent (macOS /var →
 * /private/var via realpath).
 */
function realpathOrSelf(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch (_) {
    /* fall through */
  }
  let cur = abs;
  const parts = [];
  while (cur && cur !== path.dirname(cur)) {
    parts.unshift(path.basename(cur));
    cur = path.dirname(cur);
    try {
      return path.join(fs.realpathSync(cur), ...parts);
    } catch (_) {
      /* keep walking */
    }
  }
  return abs;
}

function isPathInsideRoot(filePath, rootPath) {
  const file = realpathOrSelf(filePath);
  const root = realpathOrSelf(rootPath);
  if (file === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return file.startsWith(prefix);
}

function assertPathInAllowedRoots(filePath, opts = {}) {
  const abs = path.resolve(expandUserPath(String(filePath || '')));
  const roots = allowedLoopRoots(opts);
  if (roots.some((root) => isPathInsideRoot(abs, root))) {
    return abs;
  }
  const err = new Error(
    'path must be under $AGENTFLEET_HOME/loops or the configured loops/definitions dir'
  );
  err.code = 'LOOP_PATH';
  throw err;
}

/**
 * Serialize a validated definition to a portable JSON object for disk.
 */
function definitionToWritable(definition, raw) {
  const phases = (definition.phases || []).map((p, i) => {
    const src = raw && Array.isArray(raw.phases) ? raw.phases[i] : null;
    const out = {
      id: p.id,
      engine: p.engine,
      session: p.session,
      maxFixAttempts: p.maxFixAttempts,
      onPass: p.onPass,
      force: p.force,
    };
    if (p.type && p.type !== 'run') out.type = p.type;
    if (p.planned) out.planned = true;
    if (p.type !== 'plan-next') {
      out.eval = {
        command: p.eval.command,
        exitCode: p.eval.exitCode,
      };
      if (p.eval.passRegex) out.eval.passRegex = p.eval.passRegex;
      if (p.eval.cwd) out.eval.cwd = p.eval.cwd;
      if (p.eval.timeoutSec != null && p.eval.timeoutSec !== 300) {
        out.eval.timeoutSec = p.eval.timeoutSec;
      }
    }
    if (p.mode) out.mode = p.mode;
    if (p.model) out.model = p.model;
    if (p.improveModel) out.improveModel = p.improveModel;
    if (p.timeoutSec != null) out.timeoutSec = p.timeoutSec;
    if (p.idleTimeoutSec != null) out.idleTimeoutSec = p.idleTimeoutSec;
    if (p.gate) out.gate = p.gate;
    if (Array.isArray(p.waitFor) && p.waitFor.length) {
      out.waitFor = p.waitFor.map((d) =>
        d.path
          ? { path: d.path, ...(d.changedSince ? { changedSince: d.changedSince } : {}) }
          : { loop: d.loop, ...(d.phase ? { phase: d.phase } : {}) }
      );
      if (p.waitTimeoutSec != null) out.waitTimeoutSec = p.waitTimeoutSec;
    }
    if (p.acceptance) out.acceptance = p.acceptance;
    if (p.protected) out.protected = { paths: p.protected.paths };
    if (p.prompt != null) {
      out.prompt = p.prompt;
    } else if (p.promptFile) {
      // Prefer the original relative promptFile when provided.
      if (src && src.promptFile) {
        out.promptFile = String(src.promptFile);
        // Never store an absolute path into the project; keep it project-relative.
        if (path.isAbsolute(out.promptFile) && definition.cwd && require('./loop-snapshot').isInside(out.promptFile, definition.cwd)) {
          out.promptFile = path.relative(definition.cwd, out.promptFile);
        }
      } else {
        try {
          out.promptFile = path.relative(definition.cwd, p.promptFile) || p.promptFile;
        } catch (_) {
          out.promptFile = p.promptFile;
        }
      }
    }
    return out;
  });

  const out = {
    name: definition.name,
    engine: definition.engine,
    allow: definition.allow,
    budget: definition.budget,
    plannedPhaseGate: definition.plannedPhaseGate || DEFAULT_PLANNED_PHASE_GATE,
    phases,
  };
  if (definition.project) out.project = definition.project;
  if (definition.engines && definition.engines.length) out.engines = definition.engines;
  if (definition.model) out.model = definition.model;
  if (definition.improveModel) out.improveModel = definition.improveModel;
  if (definition.idleTimeoutSec != null) out.idleTimeoutSec = definition.idleTimeoutSec;
  if (definition.force === true) out.force = true;
  if (definition.goal) out.goal = definition.goal;
  if (definition.acceptance) out.acceptance = definition.acceptance;
  if (definition.promptPreamble) out.promptPreamble = definition.promptPreamble;
  if (definition.promptPreambleFile) {
    try {
      out.promptPreambleFile =
        raw && raw.promptPreambleFile
          ? String(raw.promptPreambleFile)
          : path.relative(definition.cwd, definition.promptPreambleFile) || definition.promptPreambleFile;
    } catch (_) {
      out.promptPreambleFile = definition.promptPreambleFile;
    }
  }
  if (definition.promptFooter) out.promptFooter = definition.promptFooter;
  if (definition.promptFooterFile) {
    try {
      out.promptFooterFile =
        raw && raw.promptFooterFile
          ? String(raw.promptFooterFile)
          : path.relative(definition.cwd, definition.promptFooterFile) || definition.promptFooterFile;
    } catch (_) {
      out.promptFooterFile = definition.promptFooterFile;
    }
  }
  if (definition.acceptanceEval) {
    out.acceptanceEval = {
      command: definition.acceptanceEval.command,
      exitCode: definition.acceptanceEval.exitCode,
    };
    if (definition.acceptanceEval.passRegex) {
      out.acceptanceEval.passRegex = definition.acceptanceEval.passRegex;
    }
  }
  if (definition.protected) out.protected = definition.protected;
  if (definition.commitGate) out.commitGate = definition.commitGate;
  if (definition.verify) out.verify = definition.verify;
  if (definition.workdir && definition.workdir.mode !== 'fresh') {
    out.workdir = raw && raw.workdir && typeof raw.workdir === 'object' ? raw.workdir : definition.workdir;
  }
  if (raw && raw.cwd != null && String(raw.cwd).trim()) out.cwd = String(raw.cwd).trim();
  else if (definition.cwd && !(out.workdir && out.workdir.path)) out.cwd = definition.cwd;
  return out;
}

/**
 * Validate and write a loop definition under the allowed loops/definitions dir.
 * Never writes outside those roots.
 */
function saveDefinition(raw, opts = {}) {
  const validated = validateDefinition(raw, {
    ...opts,
    // Saving from the UI may happen before cwd exists on another machine; still
    // require a resolvable shape but allow missing cwd when checkCwd is false.
    checkCwd: opts.checkCwd !== undefined ? opts.checkCwd : true,
    checkPromptFiles:
      opts.checkPromptFiles !== undefined ? opts.checkPromptFiles : true,
  });
  if (!validated.ok) {
    return { ok: false, errors: validated.errors, warnings: validated.warnings || [] };
  }
  const dir = resolveDefinitionsDir(opts);
  // Ensure the resolved dir itself is under an allowed root (or *is* the configured root).
  const roots = allowedLoopRoots(opts);
  const dirAllowed = roots.some(
    (root) => isPathInsideRoot(dir, root) || path.resolve(dir) === path.resolve(root)
  );
  if (!dirAllowed) {
    return {
      ok: false,
      errors: ['definitions directory is outside the allowed loops roots'],
    };
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${validated.definition.name}.json`);
  try {
    assertPathInAllowedRoots(file, opts);
  } catch (err) {
    return { ok: false, errors: [err.message] };
  }
  const body = definitionToWritable(validated.definition, raw);
  atomicWriteJson(file, body);
  // Also refresh the per-loop snapshot when state already exists.
  try {
    if (fs.existsSync(statePath(validated.definition.name))) {
      atomicWriteJson(definitionSnapshotPath(validated.definition.name), validated.definition);
    }
  } catch (_) {
    /* ignore */
  }
  return {
    ok: true,
    path: file,
    definition: validated.definition,
    writable: body,
    warnings: validated.warnings || [],
  };
}

function listSavedDefinitions(opts = {}) {
  const dir = resolveDefinitionsDir(opts);
  const out = [];
  if (!fs.existsSync(dir)) {
    return { ok: true, dir, definitions: out };
  }
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: err.message, dir, definitions: out };
  }
  for (const ent of entries) {
    if (!ent.isFile() || !/\.json$/i.test(ent.name)) continue;
    const file = path.join(dir, ent.name);
    try {
      assertPathInAllowedRoots(file, opts);
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      out.push({
        name: raw && raw.name ? String(raw.name) : path.basename(ent.name, '.json'),
        path: file,
        phaseCount: raw && Array.isArray(raw.phases) ? raw.phases.length : 0,
        project: raw && raw.project ? String(raw.project) : null,
        engine: raw && raw.engine ? String(raw.engine) : null,
        updatedAt: (() => {
          try {
            return fs.statSync(file).mtime.toISOString();
          } catch (_) {
            return null;
          }
        })(),
      });
    } catch (_) {
      /* skip unreadable */
    }
  }
  out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { ok: true, dir, definitions: out };
}

function loadSavedDefinition(name, opts = {}) {
  const safe = safeLoopName(name);
  const file = path.join(resolveDefinitionsDir(opts), `${safe}.json`);
  try {
    assertPathInAllowedRoots(file, opts);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (!fs.existsSync(file)) {
    // Fall back to per-loop snapshot.
    const snap = opts.home
      ? path.join(String(opts.home), 'loops', safe, 'definition.json')
      : definitionSnapshotPath(safe);
    if (fs.existsSync(snap)) {
      try {
        const raw = JSON.parse(fs.readFileSync(snap, 'utf8'));
        return { ok: true, path: snap, definition: raw, source: 'snapshot' };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }
    return { ok: false, error: `no saved definition for "${safe}"` };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ok: true, path: file, definition: raw, source: 'definitions' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Start a loop from a definition path. When `opts.requireAllowedPath` is true
 * (dashboard), the file must live under an allowed loops root.
 */
function startFromPath(filePath, opts = {}) {
  let abs;
  try {
    abs =
      opts.requireAllowedPath === false
        ? resolveDefinitionPath(filePath)
        : assertPathInAllowedRoots(resolveDefinitionPath(filePath), opts);
  } catch (err) {
    return { ok: false, error: err.message, code: err.code || 'LOOP_PATH' };
  }
  return startFromFile(abs, opts);
}

function attachLoopDiagnosis(report, state, opts = {}) {
  if (!report || !report.ok) return report;
  try {
    const diagnose = require('./loop-diagnose');
    const spaceLib = require('./space');
    const home =
      opts.home != null ? opts.home : resolveFleetHome(opts);
    const space =
      (opts && opts.space) ||
      require('./util').currentSpaceName() ||
      spaceLib.namedSpaceFromHome(home) ||
      null;
    if (space && !report.space) report.space = space;
    report.diagnosis = diagnose.diagnoseLoop(report, {
      space,
      home,
      state,
      env: opts && opts.env,
    });
  } catch (_) {
    report.diagnosis = null;
  }
  return report;
}

function buildStatusDetail(state, lock, summary) {
  const currentPhase =
    state.definition &&
    Array.isArray(state.definition.phases) &&
    state.definition.phases[state.phaseIndex]
      ? state.definition.phases[state.phaseIndex]
      : null;
  const currentPhaseState =
    currentPhase && state.phases ? state.phases[currentPhase.id] : null;
  return {
    ok: true,
    ...summary,
    lock,
    phases: state.phases,
    pipeline: buildPhasePipeline(state),
    steps: buildStepPipeline(state),
    currentEval: formatEvalTail(currentPhaseState && currentPhaseState.lastEval),
    historyTail: Array.isArray(state.history) ? state.history.slice(-10) : [],
    definition: state.definition
      ? {
          name: state.definition.name,
          project: state.definition.project,
          cwd: state.definition.cwd
            ? memory.redactSensitive(String(state.definition.cwd))
            : null,
          engine: summary.engine,
          model: summary.model,
          allow: state.definition.allow,
          budget: state.definition.budget,
          sharedPrompt: loopPrompt.sharedPromptSummary(state.definition),
          promptPreambleFile: state.definition.promptPreambleFile || null,
          promptFooterFile: state.definition.promptFooterFile || null,
          phases: (state.definition.phases || []).map((p) => ({
            id: p.id,
            title: p.title || null,
            engine: p.engine,
            model: p.model || null,
            session: p.session,
            gate: p.gate || null,
            acceptance: p.acceptance || null,
            effectiveAcceptance: loopPrompt.effectiveAcceptance(state.definition, p),
            maxFixAttempts: p.maxFixAttempts,
            onPass: p.onPass,
            mode: p.mode || null,
            force: p.force,
            hasPrompt: Boolean(p.prompt),
            promptFile: p.promptFile || null,
            composedPromptPreview: (() => {
              if ((p.type || 'run') === 'script' || p.type === 'plan-next') return null;
              try {
                return promptExcerpt(loopPrompt.composePhasePromptBody(state.definition, p), 160);
              } catch (_) {
                return null;
              }
            })(),
            promptFingerprint: (() => {
              if ((p.type || 'run') === 'script' || p.type === 'plan-next') return null;
              try {
                return loopPrompt.phasePromptFingerprint(state.definition, p);
              } catch (_) {
                return null;
              }
            })(),
            eval: p.eval
              ? {
                  command: p.eval.command,
                  exitCode: p.eval.exitCode,
                  passRegex: p.eval.passRegex || null,
                }
              : null,
          })),
        }
      : null,
  };
}

function statusReport(name, opts = {}) {
  if (name) {
    const safe = safeLoopName(name);
    const state = loadState(safe, opts);
    if (!state) {
      return { ok: false, error: `no loop state for "${safe}"` };
    }
    const lock = readLockInfo(safe, opts);
    const summary = summarizeLoopState(state, lock, opts);
    const detail = { ...buildStatusDetail(state, lock, summary), ...reloadStatusOf(state, opts) };
    return attachLoopDiagnosis(detail, state, opts);
  }

  const names = listLoopNames(opts);
  const loops = names.map((n) => {
    try {
      const s = loadState(n, opts);
      if (!s) return { name: n, status: 'unknown' };
      const row = summarizeLoopState(s, readLockInfo(n, opts), opts);
      try {
        const diagnose = require('./loop-diagnose');
        const spaceLib = require('./space');
        const home = resolveFleetHome(opts);
        const space =
          (opts && opts.space) ||
          require('./util').currentSpaceName() ||
          spaceLib.namedSpaceFromHome(home) ||
          null;
        if (space) row.space = space;
        row.diagnosis = diagnose.diagnoseLoop(row, {
          space,
          home,
          state: s,
          env: opts && opts.env,
        });
      } catch (_) {
        row.diagnosis = null;
      }
      return row;
    } catch (err) {
      return { name: n, status: 'error', error: err.message };
    }
  });
  return { ok: true, loops };
}

function loopDirForHome(home, name) {
  return path.join(home, 'loops', safeLoopName(name));
}

function statePathForHome(home, name) {
  return path.join(loopDirForHome(home, name), 'state.json');
}

function lockPathForHome(home, name) {
  return path.join(loopDirForHome(home, name), 'runner.lock');
}

function loadStateFromHome(home, name) {
  const p = statePathForHome(home, name);
  if (!fs.existsSync(p)) return null;
  const raw = fs.readFileSync(p, 'utf8');
  if (!raw.trim()) return null;
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`invalid loop state at ${p}`);
  }
  return data;
}

function saveStateToHome(home, state) {
  if (!state || !state.name) throw new Error('loop state requires name');
  state.updatedAt = nowIso();
  const safe = safeLoopName(state.name);
  const dir = loopDirForHome(home, safe);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWriteJson(statePathForHome(home, safe), state);
  return state;
}

/** Load/save loop state using `resolveFleetHome(opts)` (opts.home, opts.env, or ALS). */
function stateIo(opts = {}) {
  const o =
    opts != null && typeof opts === 'object' && !Array.isArray(opts) ? opts : { home: opts };
  return {
    get home() {
      return resolveFleetHome(o);
    },
    load(name) {
      return loadState(name, o);
    },
    save(state) {
      return saveState(state, o);
    },
    lock(name) {
      return readLockInfo(name, o);
    },
    ensureDir(name) {
      const safe = safeLoopName(name);
      const dir = loopDir(safe, o);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      return dir;
    },
    definitionSnapshot(name) {
      return definitionSnapshotPath(safeLoopName(name), o);
    },
  };
}

function readLockInfoFromHome(home, name) {
  const lp = lockPathForHome(home, name);
  try {
    const parsed = readLockPayloadFile(lp);
    if (!parsed) return null;
    const pid = parsed.pid;
    const info = {
      path: lp,
      pid: Number.isFinite(pid) && pid > 0 ? pid : null,
      host: parsed.host || null,
      at: parsed.at || null,
      children: parsed.children || [],
    };
    info.alive = lockIsLive(info);
    return info;
  } catch (_) {
    return null;
  }
}

function listLoopNamesInHome(home) {
  const root = path.join(home, 'loops');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((n) => fs.existsSync(statePathForHome(home, n)))
    .sort();
}

/** Read-only loop status for a fleet home other than process.env.AGENTFLEET_HOME. */
function statusReportForHome(home, name, opts = {}) {
  if (!home) return statusReport(name, opts);
  const spaceLib = require('./space');
  const space =
    opts.space ||
    spaceLib.namedSpaceFromHome(home) ||
    require('./util').currentSpaceName() ||
    null;
  if (name) {
    const safe = safeLoopName(name);
    const state = loadStateFromHome(home, safe);
    if (!state) {
      return { ok: false, error: `no loop state for "${safe}"` };
    }
    const lock = readLockInfoFromHome(home, safe);
    const summary = summarizeLoopState(state, lock, { home, env: opts.env });
    const detail = { ...buildStatusDetail(state, lock, summary), ...reloadStatusOf(state, { home }) };
    if (space) detail.space = space;
    return attachLoopDiagnosis(detail, state, {
      home,
      space,
      env: opts.env,
    });
  }
  const names = listLoopNamesInHome(home);
  const loops = names.map((n) => {
    try {
      const s = loadStateFromHome(home, n);
      if (!s) return { name: n, status: 'unknown' };
      const row = summarizeLoopState(s, readLockInfoFromHome(home, n), { home, env: opts.env });
      if (space) row.space = space;
      try {
        const diagnose = require('./loop-diagnose');
        row.diagnosis = diagnose.diagnoseLoop(row, {
          space,
          home,
          state: s,
          env: opts.env,
        });
      } catch (_) {
        row.diagnosis = null;
      }
      return row;
    } catch (err) {
      return { name: n, status: 'error', error: err.message };
    }
  });
  return { ok: true, loops };
}

module.exports = {
  resolveIdleTimeoutSec,
  parseIdleTimeoutSec,
  newestMtimeMs,
  recordLoopActivity,
  readLoopActivity,
  lastOutputOf,
  lastActivityOf,
  improveRoundOf,
  activityPath,
  DEFAULT_IDLE_TIMEOUT_SEC,
  recordVerification: commitGate.recordVerification,
  STATE_VERSION,
  USAGE_ROLLUP_VERSION,
  DEFAULT_MAX_FIX_ATTEMPTS,
  ON_PASS_ACTIONS,
  LOOP_STATUSES,
  PHASE_STATUSES,
  PHASE_GATES,
  PHASE_TYPES,
  DEFAULT_PLANNED_PHASE_GATE,
  PLAN_NEXT_FILENAME,
  TERMINAL_STATUSES,
  RESERVED_LOOP_ROUTE_NAMES,
  EVAL_TAIL_CAP,
  loopsRoot,
  safeLoopName,
  loopDir,
  statePath,
  lockPath,
  definitionSnapshotPath,
  planNextOutputPath,
  needsHumanPath,
  resolveNeedsHumanFile,
  needsHumanFileIsStale,
  acquireRunnerLock,
  releaseRunnerLock,
  readLockInfo,
  loadState,
  saveState,
  listLoopNames,
  listSchedulerCandidates,
  isSchedulerCandidate,
  reconcileDeadRunner,
  lockIsLive,
  lockIsDeadOnThisHost,
  clearRunnerRecovery,
  RUNNER_DEAD_REASON,
  RUNNER_DEAD_MAX_RESUMES,
  RUNNER_DEAD_BASE_BACKOFF_SEC,
  RUNNER_DEAD_AUTO_RESUME_MAX_AGE_MS,
  runnerDeadAutoResumeMaxAgeMs,
  runnerDeadLastActivityMs,
  loopCwdMissing,
  isUnrecoverableResumeResult,
  markSchedulerBlocked,
  resolveFleetHome,
  loadDefinitionFile,
  projectRootFromDefinitionDir,
  validateDefinition,
  validateFile,
  createInitialState,
  planDryRun,
  engineBinaryProblems,
  runLoop,
  runFromFile,
  continueLoop,
  resolveContinueTarget,
  planContinuation,
  mergeDefinitionForContinue,
  looksLikeLoopFileArg,
  startFromFile,
  startFromPath,
  resumeLoop,
  requestResume,
  requestPause,
  requestStop,
  requestApprove,
  updateLoopBudget,
  updateLoopModel,
  setLoopModel,
  applyModelPatch,
  applyModelRequestFromDisk,
  modelFallbackWarning,
  loopEngineFor,
  MODEL_REQUEST_FILENAME,
  reloadLoopConfig,
  applyReloadRequestFromDisk,
  retryPhase,
  parseBudgetLimitValue,
  applyBudgetPatch,
  statusReport,
  statusReportForHome,
  loadStateFromHome,
  readLockInfoFromHome,
  listLoopNamesInHome,
  summarizeLoopState,
  collectSessionOutcomes,
  collectLoopRootActivity,
  mapLoopStatusToRootActivity,
  resolveLoopEngineModel,
  firstErrorLine,
  printLoopPhaseProgress,
  formatShortDuration,
  buildPhasePipeline,
  loopPhaseSummaries,
  buildStepPipeline,
  formatEvalTail,
  resolveDefinitionsDir,
  allowedLoopRoots,
  assertPathInAllowedRoots,
  saveDefinition,
  listSavedDefinitions,
  loadSavedDefinition,
  definitionToWritable,
  resolveHeartbeatMs,
  resolvePhasePrompt,
  buildFixPrompt,
  buildPlanNextPrompt,
  buildPlanNextFixPrompt,
  phaseAcceptanceSection,
  appendPhaseAcceptance,
  PHASE_ACCEPTANCE_MAX,
  PHASE_ACCEPTANCE_DONE_NOTE,
  PHASE_AGENT_GIT_GUARDRAIL,
  PHASE_TITLE_MAX,
  recordAgentCommitsAfterRun,
  agentCommitsSincePhaseStart,
  onPassResultWhenNothingToCommit,
  reconcileAgentCommitsBeforeOnPass,
  normalizePhaseTitle,
  phaseTitleById,
  formatPhaseDisplayLabel,
  noteBlockedMessage,
  finishIfNeedsHumanRequested,
  loopCommandExitCode,
  loopNameForSession,
  parsePlanNextPayload,
  readPlanNextFile,
  insertPlannedPhases,
  buildAcceptanceSummary,
  evalPassed,
  isInfraEvalFailure,
  parseEvalJsonFromResult,
  findLastJsonObject,
  evalNoScoreJsonMessage,
  evalGateFailures,
  gateFailuresShortText,
  readLastProjectEvalOverall,
  resolvePlanNextTarget,
  runEval,
  loopWorkerEnv,
  loopWorkerFromEnv,
  loopWorkerSessions,
  loopWorkerWarning,
  recordLoopWorkers,
  runSessionPrompt,
  loopPhaseWriteGrants,
  ensureSession,
  resolvePhaseModel,
  inspectLoopWorkdir,
  agentRunFailed,
  normalizeModel,
  ensureLoopRootSession,
  recordMemoryTransition,
  buildLoopNotifyPayload,
  emitLoopNotify,
  runOnPassAction,
  budgetExceeded,
  markLoopPaused,
  buildNeedsHumanBundle,
  finishLoopAfterPhaseFailure,
  prepareResumeFromNeedsHuman,
  normalizeEscalation,
  stripPromptPreamble,
  promptExcerpt,
  resolvePromptFilePath,
  resolveEvalCommandPaths,
  extractEvalScore,
  refreshLoopUsage,
  loopUsageTotals,
  loopUsageForDisplay: loopUsageTotals,
  loopPlanUsage,
  costSoFar,
  resolveImproveModel,
  elapsedEndMs,
  activeElapsedMs,
  // test hooks
  _test: {
    workdirPolicy,
    normalizeAllow,
    normalizeBudget,
    normalizePhase,
    normalizePhaseAcceptance,
    normalizePhaseTitle,
    normalizePlannedPhaseGate,
    truncateText,
    hoursElapsed,
    elapsedEndMs,
    tryBreakStaleLock,
    parseLockPayload,
    reapRecordedRunnerChildren,
    recordLockChildProcess,
    isPathInsideRoot,
    budgetSnapshot,
    budgetExceeded,
    hoursElapsedForBudget,
    runsUsedForBudget,
    activeMsForBudget,
    tokensForBudget,
    usageTokenBreakdown,
    maxTokensBudgetReport,
    planContinuation,
    mergeDefinitionForContinue,
    applyContinuationToState,
    acceptanceFingerprint,
    looksLikeLoopFileArg,
    elapsedMsOf,
    activeElapsedMs,
    wallElapsedMsOf,
    historyActiveMs,
    historyPhaseActiveMs,
    phaseActiveElapsedMs,
    closePhaseRunSegment,
    openPhaseRunSegment,
    openRunSegment,
    closeRunSegment,
    RUN_SEGMENT_START_EVENTS,
    RUN_SEGMENT_END_EVENTS,
    parsePlanNextPayload,
    insertPlannedPhases,
    stripPromptPreamble,
    promptExcerpt,
    resolvePromptFilePath,
    resolveEvalCommandPaths,
    extractEvalScore,
    refreshLoopUsage,
    resolvePhaseModel,
    inspectLoopWorkdir,
    normalizeWorkdir,
    applyWorkdirGate,
    normalizeModel,
    agentRunFailed,
    permissionSummary,
    evalPassed,
    parseEvalJsonFromResult,
    readLastProjectEvalOverall,
    baselineOverallForNoRegress,
    captureNoRegressBaseline,
    noRegressBaselineForPhase,
    evalOptsForPhase,
    liveOverallScoresFromHistory,
    isInfraEvalFailure,
    resolvePlanNextTarget,
    capturePhaseBaseSha,
    checkEvalCoverage: evalCoverage.checkEvalCoverage,
    protectedFixturesLockSummary: evalCoverage.protectedFixturesLockSummary,
    firstErrorLine,
    printLoopPhaseProgress,
    formatShortDuration,
    mapLoopStatusToRootActivity,
  },
};
