'use strict';

/**
 * `aflt loop init`: draft a loop definition from a project's SPEC.md and
 * AGENTS.md. The engine writes `.agentfleet/loop.json` plus prompt files,
 * guided by templates/loop-guide.md. The draft is then checked with the loop
 * validator and the checks policy below; failures go back to the engine for
 * up to two repair attempts.
 */

const fs = require('fs');
const path = require('path');
const { makeWarning, mergeWarnings, budgetWarnings } = require('./warnings');

const GUIDE_PATH = path.join(__dirname, '..', 'templates', 'loop-guide.md');
const DEFAULT_OUT = path.join('.agentfleet', 'loop.json');
const DEFAULT_MAX_REPAIRS = 2;
const AGENTS_POINTER_MARKER = '<!-- aflt-loop -->';
const DOC_CAP = 24000;

/**
 * Default models per engine: cheap for builds, stronger for plan-next.
 * Override with --build-model / --plan-model (or --model for both).
 */
const DEFAULT_MODELS = {
  cursor: { build: 'auto', plan: 'auto' },
  copilot: { build: 'auto', plan: 'auto' },
  opencode: { build: null, plan: null },
};

function readGuide() {
  return fs.readFileSync(GUIDE_PATH, 'utf8');
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
}

function capText(text, max = DOC_CAP) {
  if (text == null) return null;
  const s = String(text);
  return s.length > max ? `${s.slice(0, max)}\n\n[… truncated at ${max} characters]` : s;
}

/** Project `.agentfleet.json` (written by `aflt init`), or {}. */
function readProjectConfig(cwd) {
  const raw = readIfExists(path.join(cwd, '.agentfleet.json'));
  if (!raw) return {};
  try {
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (_) {
    return {};
  }
}

function readGuidanceFiles(cwd) {
  const dir = path.join(cwd, 'docs', 'guidance');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith('.md')) continue;
    const text = readIfExists(path.join(dir, name));
    if (text != null) out.push({ name, text });
  }
  return out;
}

function readProjectDocs(cwd) {
  return {
    spec: readIfExists(path.join(cwd, 'SPEC.md')),
    agents: readIfExists(path.join(cwd, 'AGENTS.md')),
    guidance: readGuidanceFiles(cwd),
  };
}

function resolveModels(engine, opts = {}) {
  const defaults = DEFAULT_MODELS[engine] || { build: null, plan: null };
  const build = opts.buildModel || opts.model || defaults.build;
  const plan = opts.planModel || (opts.model && !opts.buildModel ? opts.model : null) || defaults.plan || build;
  return { build: build || null, plan: plan || null };
}

/** Folder / space / loop name for a project name (shared normalizer in lib/util.js). */
function slugName(s) {
  return require('./util').normalizeProjectName(s) || 'project';
}

/** Paths for the draft: loop JSON and its prompts folder (beside it). */
function draftPaths(cwd, out) {
  const outAbs = path.resolve(cwd, out || DEFAULT_OUT);
  const promptsAbs = path.join(path.dirname(outAbs), 'prompts');
  return {
    outAbs,
    outRel: path.relative(cwd, outAbs) || path.basename(outAbs),
    promptsAbs,
    promptsRel: path.relative(cwd, promptsAbs) || 'prompts',
  };
}

function isUnlimitedBudgetVar(value) {
  const s = String(value ?? '').trim().toLowerCase();
  return !s || s === 'unlimited' || s === 'none' || s === '0';
}

const BUDGET_SETUP_VARS = [
  { names: ['maxRuns', 'runBudget'], field: 'maxRuns' },
  { names: ['maxHours', 'hourBudget'], field: 'maxHours' },
  { names: ['maxPhases', 'phaseBudget'], field: 'maxPhases' },
  { names: ['maxTokens', 'tokenBudget'], field: 'maxTokens' },
];

/** Budget lines from setup `--var` values (unlimited → omit the cap). */
function budgetVarGuidanceLines(vars) {
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return [];
  const lines = [];
  for (const { names, field } of BUDGET_SETUP_VARS) {
    let raw;
    for (const n of names) {
      if (vars[n] != null && String(vars[n]) !== '') {
        raw = vars[n];
        break;
      }
    }
    if (raw === undefined) continue;
    if (isUnlimitedBudgetVar(raw)) {
      lines.push(`- Omit budget.${field} (unlimited / no limits; do not invent a numeric cap).`);
    } else {
      lines.push(`- budget.${field}: ${raw}.`);
    }
  }
  return lines;
}

/**
 * Format optional `--var k=v` context for the kickoff prompt.
 * @param {Record<string, string|number|boolean>|null|undefined} vars
 * @returns {string[]} lines to splice into the prompt (may be empty)
 */
function formatVarsPromptSection(vars) {
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return [];
  const keys = Object.keys(vars).filter((k) => vars[k] != null && String(vars[k]) !== '');
  if (!keys.length) return [];
  const lines = [
    '',
    '## Recipe / setup variables',
    'These values were provided for this project setup (for example from `aflt wizard`).',
    'Write the relevant ones into SPEC.md and into phase prompts where they matter',
    '(listen ports, feature flags, paths, names). Do not invent different values for the same keys.',
    'If a variable is `unlimited` (or empty) for an optional numeric budget field',
    '(`maxTokens`, `maxPhases`, `maxHours`, `maxRuns`), **omit that field** from the',
    'loop JSON — do not invent a numeric cap.',
  ];
  const gate = vars.plannedPhaseGate != null ? String(vars.plannedPhaseGate).trim().toLowerCase() : '';
  if (gate === 'none') {
    lines.push(
      'If `plannedPhaseGate` is `none` (Do not disturb / unattended): set the loop-level',
      '`plannedPhaseGate` to `"none"`, and **do not** set phase-level `"gate": "approve"` on',
      'plan-next or any other phase — the wizard will clear contradicting gates after drafting.'
    );
  } else if (gate === 'approve') {
    lines.push(
      'If `plannedPhaseGate` is `approve`: set loop-level `plannedPhaseGate` to `"approve"`.',
      'You may keep the usual cost-report approve gate after the first milestone / live-eval;',
      'phases created by plan-next inherit approve unless they set their own gate.'
    );
  }
  for (const k of keys.sort()) {
    lines.push(`- ${k}: ${vars[k]}`);
  }
  return lines;
}

function buildLoopInitPrompt(ctx) {
  const {
    projectName,
    engine,
    models,
    budget,
    paths,
    docs,
    guide,
    vars,
  } = ctx;
  const budgetLines = [];
  if (budget && budget.credits != null) {
    budgetLines.push(
      `- AI credits: about ${budget.credits}. aflt cannot cap credits directly, so keep phases few and size budget.maxRuns conservatively.`
    );
  }
  if (budget && budget.hours != null) budgetLines.push(`- Active agent time: ${budget.hours} hours → budget.maxHours.`);
  budgetLines.push(...budgetVarGuidanceLines(vars));
  if (!budgetLines.length) budgetLines.push('- Not given: use budget.maxRuns 30, maxHours 4.');
  return [
    'You are setting up an aflt loop for the project in the current folder.',
    'Read the loop-writing guide, then the project docs, then write these files and nothing else:',
    `1. ${paths.outRel} — the loop definition JSON.`,
    `2. One prompt file per agent phase under ${paths.promptsRel}/ (referenced from the JSON as "prompts/<file>", relative to the JSON file).`,
    '',
    'Do not write any project code, do not run the loop, do not commit, do not push, and do not switch to plan mode.',
    'Everything you need is in this prompt and in this project folder. Do not read files outside the project folder (no parent folders, other projects, or the aflt space), and reference prompt files by paths relative to the loop JSON.',
    'When you are done, reply with a short summary of the phases.',
    '',
    '## Settings',
    slugName(projectName) === projectName
      ? `- Loop name and project: ${projectName}`
      : `- Loop name: ${slugName(projectName)} (use exactly this; letters, digits and dashes only). Project: ${projectName}`,
    `- Engine: ${engine} (top-level "engine")`,
    `- Cheap build model: ${models.build || '(engine default: leave "model" unset)'}`,
    `- Strong planning model (plan-next only): ${models.plan || '(engine default)'}`,
    '- Budget:',
    ...budgetLines,
    ...formatVarsPromptSection(vars),
    '',
    '## Loop-writing guide',
    guide,
    '',
    '## Project docs: SPEC.md',
    capText(docs.spec) || '(missing: infer what you can from AGENTS.md)',
    '',
    '## Project docs: AGENTS.md',
    capText(docs.agents) || '(missing)',
    '',
    '## Build phases (one per brief milestone)',
    'When the brief or SPEC lists numbered milestones, write exactly one build phase per milestone (m0, m1, m2, …). Do not combine milestones into a single phase. eval-spec, eval, live-eval, and plan-next are separate and do not count as build phases.',
    '',
    '## Eval-first (default for eval contracts)',
    'Split eval into two phases: `eval-spec` right after m0 (before the first feature milestone) writes `eval/fixtures/**` from SPEC.md and human guidance only — no feature code. Optional per-phase `model` on eval-spec may differ from the build model. Then feature milestones m1…, then `eval` builds `scripts/eval/**` to run the locked fixtures against the real backend (must not edit fixtures). Put `"gate": "approve"` on the first feature milestone after eval-spec.',
    '',
    '## Protected paths (required)',
    'Set loop-level protected.paths to `.agentfleet/**`, `eval/fixtures/**`, and `scripts/eval/**`. For eval-first, use `protected.pathFromPhase`: `eval/fixtures/**` → `eval-spec`, `scripts/eval/**` → `eval`, and set `protected.fromPhase` to `eval` for any path without an override. Legacy single-eval loops may use one `protected.fromPhase` on the eval milestone for all three globs.',
    '',
    '## Eval fixture coverage (required on eval-spec, or the legacy combined eval milestone)',
    'When human guidance names scoring tiers, put eval.coverage on eval-spec (eval-first) or the eval milestone (legacy) with every tier, minCasesPerTier 3 (or guidance value), multi-step update chains for updates, and probes spanning sessions — before protected paths lock fixtures.',
    '',
    '## Human guidance (elaborate this brief into fixtures, scorer and phases; it overrides guide defaults)',
    docs.guidance && docs.guidance.length
      ? docs.guidance
          .map((g) => `### docs/guidance/${g.name}\n${capText(g.text) || '(empty)'}`)
          .join('\n\n')
      : '(no docs/guidance/*.md — follow the loop guide and SPEC.md)',
  ].join('\n');
}

function buildRepairPrompt(ctx, problems) {
  return [
    `The loop draft at ${ctx.paths.outRel} has problems. Fix the JSON (and prompt files under ${ctx.paths.promptsRel}/ if needed) so all of these are resolved:`,
    '',
    ...problems.map((p) => `- ${p}`),
    '',
    'Keep everything else as it is. Follow the loop-writing guide (eval-first: m0, eval-spec with eval.coverage, gate on first feature milestone, feature milestones, eval harness, live-eval after eval harness with "onPass": "commit" when it uses --write—or legacy combined eval milestone with live-eval before the approval gate and gate after live-eval—protected paths and budget caps).',
    'Write only those files. Do not write project code, run the loop, commit or push.',
  ].join('\n');
}

/** True when a check command cannot fail (true, exit 0, echo …, `|| true`). */
function isTrivialCheck(command) {
  if (command == null) return true;
  const s = Array.isArray(command) ? command.join(' ') : String(command);
  let t = s.trim();
  const shell = t.match(/^(?:sh|bash|zsh)\s+-c\s+(.+)$/s);
  if (shell) t = shell[1].trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
  if (!t) return true;
  if (/^(true|:|exit(\s+0)?|pwd|date|ls|echo(\s.*)?|printf(\s.*)?)$/i.test(t)) return true;
  if (/(\|\||;)\s*(true|:|exit\s+0)\s*$/.test(t)) return true;
  return false;
}

function typeOfPhase(p) {
  return String((p && p.type) || 'run').toLowerCase();
}

function buildPhaseIndex(id) {
  const m = /^m(\d+)(?:-|$)/i.exec(String(id || ''));
  return m ? Number(m[1]) : null;
}

/** Fixture-writing phase in eval-first layouts (`id: eval-spec`). */
function findEvalSpecPhase(phases) {
  if (!Array.isArray(phases)) return null;
  for (const p of phases) {
    if (!p || typeOfPhase(p) !== 'run') continue;
    if (String(p.id || '').toLowerCase() === 'eval-spec') return p;
  }
  return null;
}

/** Harness-writing phase (`id: eval`) after feature milestones in eval-first layouts. */
function findEvalHarnessPhase(phases) {
  if (!Array.isArray(phases)) return null;
  for (const p of phases) {
    if (!p || typeOfPhase(p) !== 'run') continue;
    if (String(p.id || '').toLowerCase() === 'eval') return p;
  }
  return null;
}

function findFirstFeatureMilestone(phases, afterIndex = -1) {
  if (!Array.isArray(phases)) return null;
  for (let i = 0; i < phases.length; i++) {
    if (i <= afterIndex) continue;
    const p = phases[i];
    if (!p || typeOfPhase(p) !== 'run') continue;
    const id = String(p.id || '').toLowerCase();
    if (id === 'eval-spec' || id === 'eval') continue;
    const n = buildPhaseIndex(p.id);
    if (n != null && n >= 1) return p;
  }
  return null;
}

function lastBuildMilestonePhase(phases) {
  if (!Array.isArray(phases)) return null;
  let best = null;
  let bestN = -1;
  for (const p of phases) {
    if (!p || typeOfPhase(p) !== 'run') continue;
    const n = buildPhaseIndex(p.id);
    if (n != null && n > bestN) {
      bestN = n;
      best = p;
    }
  }
  return best;
}

/**
 * Eval milestone for live-eval ordering and legacy protected.fromPhase checks:
 * harness `eval` when eval-first is present; else first run phase with eval.coverage.
 */
function findEvalMilestonePhase(phases) {
  if (!Array.isArray(phases)) return null;
  const spec = findEvalSpecPhase(phases);
  const harness = findEvalHarnessPhase(phases);
  if (spec && harness) return harness;
  for (const p of phases) {
    if (!p || typeOfPhase(p) !== 'run') continue;
    const cov = p.eval && p.eval.coverage;
    if (cov && (Array.isArray(cov.tiers) && cov.tiers.length || cov.command)) return p;
  }
  return harness;
}

function evalCommandText(phase) {
  const cmd = phase && phase.eval && phase.eval.command;
  if (cmd == null) return '';
  return Array.isArray(cmd) ? cmd.join(' ') : String(cmd);
}

function isLiveEvalScriptPhase(phase) {
  if (!phase || typeOfPhase(phase) !== 'script') return false;
  return /(?:^|\s)--live(?:\s|$)/.test(evalCommandText(phase));
}

function liveEvalWritesHistory(phase) {
  if (!isLiveEvalScriptPhase(phase)) return false;
  return /(?:^|\s)--write(?:\s|$)/.test(evalCommandText(phase));
}

function hasEvalContractFields(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.minOverall != null && ev.minOverall !== '') return true;
  if (ev.noRegress === true || String(ev.noRegress).toLowerCase() === 'true') return true;
  if (ev.minTiers && typeof ev.minTiers === 'object' && !Array.isArray(ev.minTiers) && Object.keys(ev.minTiers).length) {
    return true;
  }
  return false;
}

/** Project folders whose "names a space that is gone" note was already printed in this process. */
const missingSpaceNoticed = new Set();

/**
 * When no --space was chosen (and the home is the fleet root), use the space recorded
 * in the project's `.agentfleet.json` (same as `aflt loop init`).
 */
function applyProjectSpaceIfNeeded(cwd, opts = {}) {
  const util = require('./util');
  const policy = require('./fleet-home-policy');
  const env = opts.env || process.env;
  if (util.currentSpaceName()) {
    return { applied: false };
  }
  if (!policy.isFleetRootHome(env)) {
    return { applied: false };
  }
  const root = path.resolve(cwd || process.cwd());
  const pc = readProjectConfig(root);
  if (!pc.space) return { applied: false };
  try {
    util.applySpaceSelection({
      sawSpace: true,
      spaceFlag: String(pc.space).trim(),
      env,
    });
    const space = String(pc.space).trim();
    const notice = require('./space-leftovers').projectSpaceMissingNotice(root, (s) => {
      try {
        return fs.existsSync(util.spaceHomeDir(s));
      } catch (_) {
        return true;
      }
    });
    if (notice && !opts.quiet && !missingSpaceNoticed.has(root)) {
      missingSpaceNoticed.add(root);
      process.stderr.write(notice + '\n');
    }
    return { applied: true, space, ...(notice ? { notice } : {}) };
  } catch (err) {
    if (opts.throwOnError) throw err;
    return { applied: false, error: err.message || String(err) };
  }
}

function phasePromptText(rawPhase, definitionDir) {
  if (!rawPhase) return '';
  if (rawPhase.prompt) return String(rawPhase.prompt);
  if (rawPhase.promptFile) {
    const p = path.isAbsolute(rawPhase.promptFile)
      ? rawPhase.promptFile
      : path.resolve(definitionDir || '.', rawPhase.promptFile);
    return readIfExists(p) || '';
  }
  return '';
}

/**
 * aflt's checks policy for drafted loops (on top of the loop validator):
 * every agent/script phase has a check that can fail, the first agent phase
 * builds tests + eval, the phase after it has gate "approve", and budget caps
 * are set. Returns { errors, warnings }.
 */
function checkLoopPolicy(raw, opts = {}) {
  const errors = [];
  const warnings = [];
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.phases)) {
    return { errors: ['loop JSON must be an object with a phases array'], warnings };
  }
  const definitionDir = opts.definitionDir || null;
  const phases = raw.phases.filter((p) => p && typeof p === 'object');
  const typeOf = typeOfPhase;

  for (const p of phases) {
    const t = typeOf(p);
    if (t === 'plan-next') continue;
    const cmd = p.eval && p.eval.command;
    if (cmd == null || (Array.isArray(cmd) && !cmd.length) || !String(cmd).trim()) {
      errors.push(`phase ${p.id || '?'}: needs a real check (eval.command)`);
    } else if (isTrivialCheck(cmd)) {
      errors.push(
        `phase ${p.id || '?'}: check ${JSON.stringify(Array.isArray(cmd) ? cmd.join(' ') : cmd)} always passes; use the tests, the eval script, a build or a specific file check`
      );
    } else if (opts.projectDir) {
      const esc = require('./loop-snapshot').escapingTokens(cmd, opts.projectDir);
      if (esc.length) {
        errors.push(
          `phase ${p.id || '?'}: check uses ${esc.map((e) => e.token).join(', ')} outside the project folder; checks must run files inside the project`
        );
      }
    }
  }

  const runIdx = phases.findIndex((p) => typeOf(p) === 'run');
  if (runIdx < 0) {
    errors.push('loop has no agent (run) phase');
  } else {
    const first = phases[runIdx];
    const text = phasePromptText(first, definitionDir);
    const cmd = first.eval && first.eval.command;
    const cmdText = Array.isArray(cmd) ? cmd.join(' ') : String(cmd || '');
    if (!/\btests?\b|test harness|unit test/i.test(text)) {
      errors.push(`first milestone ${first.id}: its prompt must build the test harness (no mention of tests)`);
    }
    if (!/\beval/i.test(text) && !findEvalSpecPhase(phases)) {
      errors.push(`first milestone ${first.id}: its prompt must build an eval script (no mention of an eval)`);
    }
    if (cmdText && !/test|eval|check|spec|verify/i.test(cmdText)) {
      warnings.push(
        makeWarning(
          'first-check-weak',
          `first milestone ${first.id}: check "${cmdText}" does not look like it runs the tests or the eval`,
          { field: `phases.${first.id}.eval` }
        )
      );
    }
    if (opts.gate !== false) {
      const evalSpec = findEvalSpecPhase(phases);
      const evalMs = findEvalMilestonePhase(phases);
      const liveEvalIdx = phases.findIndex((p) => isLiveEvalScriptPhase(p));

      if (evalSpec) {
        const specIdx = phases.indexOf(evalSpec);
        const m0 = phases.find((p) => buildPhaseIndex(p.id) === 0);
        if (m0 && specIdx <= phases.indexOf(m0)) {
          errors.push('phase eval-spec: must come after the m0 scaffold milestone');
        }
        const firstFeature = findFirstFeatureMilestone(phases, -1);
        if (!firstFeature) {
          errors.push('add at least one feature milestone after eval-spec');
        } else {
          if (phases.indexOf(evalSpec) >= phases.indexOf(firstFeature)) {
            errors.push('eval-spec must come before the first feature milestone');
          }
          if (String(firstFeature.gate || '').toLowerCase() !== 'approve') {
            errors.push(
              `phase ${firstFeature.id}: set "gate": "approve" on the first feature milestone after eval-spec so a human reviews fixtures before feature work (section 10 of the loop guide)`
            );
          }
        }
        for (const p of phases) {
          if (!p || String(p.gate || '').toLowerCase() !== 'approve') continue;
          if (firstFeature && p !== firstFeature && phases.indexOf(p) < phases.indexOf(firstFeature)) {
            errors.push(
              `phase ${p.id}: approval gate must be on the first feature milestone after eval-spec (${firstFeature.id}), not earlier`
            );
          }
        }
        if (evalMs && liveEvalIdx >= 0) {
          const evalIdx = phases.indexOf(evalMs);
          const livePhase = phases[liveEvalIdx];
          if (liveEvalIdx !== evalIdx + 1) {
            errors.push(
              `phase ${livePhase.id}: live-eval script must run immediately after eval harness milestone ${evalMs.id} (section 10 of the loop guide)`
            );
          }
        }
      } else {
        const gateAnchor = evalMs || first;
        const anchorIdx = phases.indexOf(gateAnchor);
        let gateSearchFrom = anchorIdx;
        if (evalMs && liveEvalIdx >= 0) {
          const evalIdx = phases.indexOf(evalMs);
          const livePhase = phases[liveEvalIdx];
          if (liveEvalIdx !== evalIdx + 1) {
            errors.push(
              `phase ${livePhase.id}: live-eval script must run immediately after eval milestone ${evalMs.id}, before the approval gate (section 10 of the loop guide)`
            );
          }
          for (const p of phases) {
            if (!p || p === livePhase) continue;
            if (String(p.gate || '').toLowerCase() === 'approve' && phases.indexOf(p) < liveEvalIdx) {
              errors.push(
                `phase ${p.id}: approval gate must be after live-eval ${livePhase.id}, not before it — humans need the live baseline score at the gate`
              );
            }
          }
          gateSearchFrom = liveEvalIdx;
        }
        const next = phases.slice(gateSearchFrom + 1).find((p) => typeOf(p) !== 'script');
        if (!next) {
          errors.push(
            evalMs && liveEvalIdx >= 0
              ? 'add at least one milestone after the live-eval script'
              : evalMs
                ? `add at least one milestone after eval milestone ${evalMs.id}`
                : `add at least one milestone after ${first.id}`
          );
        } else if (String(next.gate || '').toLowerCase() !== 'approve') {
          errors.push(
            evalMs && liveEvalIdx >= 0
              ? `phase ${next.id}: set "gate": "approve" on the phase right after live-eval (section 10 of the loop guide)`
              : evalMs
                ? `phase ${next.id}: set "gate": "approve" on the phase right after eval milestone ${evalMs.id} (section 10 of the loop guide)`
                : `phase ${next.id}: set "gate": "approve" so the loop pauses after the first milestone and reports the cost so far`
          );
        }
      }
    }
  }

  const evalSpec = findEvalSpecPhase(phases);
  const evalHarness = findEvalHarnessPhase(phases);
  const evalMs = findEvalMilestonePhase(phases);
  const hasEvalContract = Boolean(evalSpec || evalMs);
  if (hasEvalContract) {
    const coveragePhase = evalSpec || evalMs;
    const cov = coveragePhase.eval && coveragePhase.eval.coverage;
    if (!cov || (!cov.command && !(Array.isArray(cov.tiers) && cov.tiers.length))) {
      errors.push(
        `phase ${coveragePhase.id}: needs eval.coverage with tiers (and minCasesPerTier) before protected paths lock fixtures`
      );
    }
    const prot = raw.protected && typeof raw.protected === 'object' ? raw.protected : null;
    const protPaths = Array.isArray(prot && prot.paths) ? prot.paths.map(String) : [];
    for (const need of ['.agentfleet/**', 'eval/fixtures/**', 'scripts/eval/**']) {
      if (!protPaths.some((p) => p === need || (need.endsWith('/**') && p === need))) {
        errors.push(`protected.paths must include "${need}"`);
      }
    }
    const pathFromPhase =
      prot && prot.pathFromPhase && typeof prot.pathFromPhase === 'object' && !Array.isArray(prot.pathFromPhase)
        ? prot.pathFromPhase
        : {};
    const fromPhase = prot && prot.fromPhase != null ? String(prot.fromPhase).trim() : '';

    if (evalSpec) {
      const fixtureFrom =
        pathFromPhase['eval/fixtures/**'] != null ? String(pathFromPhase['eval/fixtures/**']).trim() : '';
      if (fixtureFrom !== evalSpec.id) {
        errors.push(
          `set protected.pathFromPhase["eval/fixtures/**"] to "${evalSpec.id}" so fixtures lock after the spec-only phase`
        );
      }
      if (!evalHarness) {
        errors.push('eval-first layout needs a harness phase with id "eval" after feature milestones');
      } else {
        const lastBuild = lastBuildMilestonePhase(phases);
        if (lastBuild && phases.indexOf(evalHarness) < phases.indexOf(lastBuild)) {
          errors.push(`phase ${evalHarness.id}: eval harness milestone must come after all feature build phases`);
        }
        const harnessFrom =
          pathFromPhase['scripts/eval/**'] != null ? String(pathFromPhase['scripts/eval/**']).trim() : fromPhase;
        if (!harnessFrom) {
          errors.push(
            `set protected.fromPhase or protected.pathFromPhase["scripts/eval/**"] to "${evalHarness.id}" (harness locks after the eval milestone)`
          );
        } else if (harnessFrom !== evalHarness.id) {
          errors.push(
            `protected paths for scripts/eval/** must lock from "${evalHarness.id}", not "${harnessFrom}"`
          );
        }
      }
    } else if (evalMs) {
      if (!fromPhase) {
        errors.push(
          `set loop "protected.fromPhase" to "${evalMs.id}" (eval milestone) so only that phase can write fixtures/scorer`
        );
      } else if (fromPhase !== evalMs.id) {
        errors.push(`protected.fromPhase must be "${evalMs.id}" (the eval milestone id), not "${fromPhase}"`);
      }
    }

    for (const p of phases) {
      if (!isLiveEvalScriptPhase(p)) continue;
      const pev = p.eval || {};
      if (pev.passRegex != null && String(pev.passRegex).trim() && !hasEvalContractFields(pev)) {
        errors.push(
          `phase ${p.id}: live-eval script should use eval.minOverall, eval.minTiers, and/or eval.noRegress instead of passRegex alone`
        );
      }
      if (!hasEvalContractFields(pev)) {
        warnings.push(
          makeWarning(
            'live-eval-no-contract',
            `phase ${p.id}: live-eval script has no eval.minOverall, eval.minTiers, or eval.noRegress (contract fields recommended)`,
            { field: `phases.${p.id}.eval` }
          )
        );
      }
      const retries = pev.infraRetries != null ? Number(pev.infraRetries) : 0;
      if (!Number.isFinite(retries) || retries < 1) {
        errors.push(`phase ${p.id}: set eval.infraRetries >= 1 on the live-eval script (backend timeouts should retry once)`);
      }
      if (liveEvalWritesHistory(p)) {
        const onPass = String(p.onPass || 'none').toLowerCase();
        if (onPass !== 'commit') {
          errors.push(
            `phase ${p.id}: live-eval with --write must set "onPass": "commit" so eval/history.jsonl is committed after the live score (section 9 of the loop guide)`
          );
        }
      }
    }
  }

  const planNext = phases.find((p) => typeOf(p) === 'plan-next');
  // One source for the limit warnings, shared with loop validation (lib/warnings.js).
  warnings.push(...budgetWarnings(raw.budget, { hasPlanNext: Boolean(planNext), phaseCount: phases.length, policy: true }));
  if (planNext) {
    if (planNext.force !== true) {
      errors.push('phase plan-next: set "force": true so the planner can write its plan file (and any improve prompt files)');
    }
    if (!planNext.model) {
      warnings.push(
        makeWarning('plan-next-no-model', 'plan-next has no "model"; it will use the loop model', {
          field: 'phases.plan-next.model',
        })
      );
    }
    if (!raw.improveModel && !planNext.improveModel && planNext.model) {
      warnings.push(
        makeWarning('no-improve-model', 'no "improveModel": improve rounds will use the loop model (not the planner model)', {
          field: 'improveModel',
        })
      );
    }
  }
  // Model switches between consecutive agent phases lose the prompt cache.
  let switches = 0;
  let last;
  for (const p of phases) {
    if (typeOf(p) !== 'run') continue;
    const m = p.model || raw.model || null;
    if (last !== undefined && m !== last) switches++;
    last = m;
  }
  if (switches > 1) {
    warnings.push(
      makeWarning(
        'model-switches',
        `build phases switch model ${switches} times; group phases by model to keep the cache`
      )
    );
  }
  return { errors, warnings };
}

/** Validate a drafted loop file: loop validator + checks policy. */
function checkDraft(outAbs, cwd, loopLib, opts = {}) {
  if (!fs.existsSync(outAbs)) {
    return { ok: false, errors: [`the loop file was not written: ${outAbs}`], warnings: [] };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
  } catch (err) {
    return { ok: false, errors: [`${path.basename(outAbs)} is not valid JSON: ${err.message}`], warnings: [] };
  }
  let validated;
  try {
    validated = loopLib.validateFile(outAbs, { cwdBase: cwd });
  } catch (err) {
    return { ok: false, errors: [err.message], warnings: [], raw };
  }
  const projectDir = (validated && validated.ok && validated.definition && validated.definition.cwd) || cwd;
  const policy = checkLoopPolicy(raw, { definitionDir: path.dirname(outAbs), gate: opts.gate, projectDir });
  const errors = [].concat(validated.ok ? [] : validated.errors || [], policy.errors);
  // The loop validator and the checks policy share one budget source; drop repeats.
  const warnings = mergeWarnings(validated.warnings, policy.warnings);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    raw,
    definition: validated.ok ? validated.definition : null,
  };
}

/** If the engine replied with the JSON instead of writing it, save the reply's JSON block. */
function salvageJsonFromReply(stdout, outAbs) {
  if (!stdout || fs.existsSync(outAbs)) return false;
  const m = String(stdout).match(/```json\s*([\s\S]*?)```/);
  if (!m) return false;
  try {
    const data = JSON.parse(m[1]);
    if (!data || !Array.isArray(data.phases)) return false;
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, JSON.stringify(data, null, 2) + '\n');
    return true;
  } catch (_) {
    return false;
  }
}

/** Readable phase lines for the terminal. */
function summarizeDraft(raw) {
  if (!raw || !Array.isArray(raw.phases)) return [];
  const lines = [];
  const b = raw.budget || {};
  lines.push(
    `loop "${raw.name}" — engine ${raw.engine || '(default)'}, model ${raw.model || '(engine default)'}` +
      (raw.improveModel ? `, improve rounds on ${raw.improveModel}` : '')
  );
  lines.push(
    `budget: maxRuns=${b.maxRuns != null ? b.maxRuns : '-'} maxHours=${b.maxHours != null ? b.maxHours : '-'} maxPhases=${b.maxPhases != null ? b.maxPhases : '-'} maxTokens=${b.maxTokens != null ? b.maxTokens : '-'}`
  );
  raw.phases.forEach((p, i) => {
    const type = String(p.type || 'run');
    const cmd = p.eval && p.eval.command != null ? (Array.isArray(p.eval.command) ? p.eval.command.join(' ') : String(p.eval.command)) : null;
    const bits = [];
    if (type !== 'run') bits.push(type);
    if (p.gate === 'approve') bits.push('⏸ approve first');
    if (p.model) bits.push(`model ${p.model}`);
    if (p.improveModel) bits.push(`improve rounds on ${p.improveModel}`);
    lines.push(
      `  ${String(i + 1).padStart(2)}. ${p.id}${bits.length ? ` [${bits.join(', ')}]` : ''}` +
        (type === 'plan-next' ? ' — plans improve rounds from the eval' : cmd ? ` — check: ${cmd}` : '')
    );
  });
  return lines;
}

function agentsPointerSection(outRel) {
  const promptsRel = path.join(path.dirname(outRel), 'prompts');
  return [
    '',
    AGENTS_POINTER_MARKER,
    '## aflt loop',
    '',
    `This project uses an aflt loop; see \`${outRel}\` (phase prompts in \`${promptsRel}/\`).`,
    `Run it from the project root: \`aflt loop start ${outRel}\` (runs in the background) or \`aflt loop run ${outRel}\` (this terminal).`,
    'The first milestone builds the test harness; eval-first loops write fixtures in eval-spec then pause for approval on the first feature milestone; legacy loops pause after the combined eval milestone (or after M0 without an eval contract).',
    'Keep the tests and the eval green: every phase is checked by them.',
    '',
  ].join('\n');
}

/** Append the pointer section to AGENTS.md (creates it when missing). Never rewrites existing text. */
function ensureAgentsPointer(cwd, outRel) {
  const file = path.join(cwd, 'AGENTS.md');
  const existing = readIfExists(file);
  if (existing != null && (existing.includes(AGENTS_POINTER_MARKER) || existing.includes(outRel))) {
    return { path: file, action: 'kept' };
  }
  const section = agentsPointerSection(outRel);
  if (existing == null) {
    fs.writeFileSync(file, `# Agent instructions\n${section}`);
    return { path: file, action: 'created' };
  }
  fs.writeFileSync(file, existing.replace(/\s*$/, '\n') + section);
  return { path: file, action: 'appended' };
}

/**
 * Copy the draft into the space's loops/definitions dir so saved-definition
 * lists (`aflt loop start <name>`, the optional dashboard) find it. The copy uses absolute cwd / promptFile paths so it works
 * from any folder.
 */
function saveDashboardCopy(raw, outAbs, cwd, loopLib) {
  const defDir = path.dirname(outAbs);
  const copy = JSON.parse(JSON.stringify(raw));
  copy.cwd = path.resolve(cwd, raw.cwd || '.');
  for (const p of copy.phases || []) {
    if (p && p.promptFile && !path.isAbsolute(p.promptFile)) {
      // Project-relative (resolved against the loop cwd), never an absolute path.
      p.promptFile = path.relative(copy.cwd, path.resolve(defDir, p.promptFile));
    }
    if (p && p.eval && p.eval.command != null) {
      p.eval.command = loopLib.resolveEvalCommandPaths(p.eval.command, { definitionDir: defDir });
    }
  }
  const saved = loopLib.saveDefinition(copy, { checkCwd: true, checkPromptFiles: true });
  return saved;
}

function relOrAbs(cwd, p) {
  const r = path.relative(cwd, p);
  return r && !r.startsWith('..') ? r : p;
}

/**
 * Default engine runner: one registry session (reused for repairs) driven
 * through the loop's headless plumbing.
 */
/** Newest unarchived registry session with this title, cwd and engine (one per project). */
function findLoopInitSession(title, cwd, engine) {
  try {
    const sessions = require('./registry').load().sessions || [];
    const want = path.resolve(cwd);
    const hits = sessions.filter(
      (s) =>
        s &&
        s.title === title &&
        !s.archived &&
        (s.engine || 'cursor') === engine &&
        s.cwd &&
        path.resolve(s.cwd) === want
    );
    return hits.length ? hits[hits.length - 1] : null;
  } catch (_) {
    return null;
  }
}

function makeDefaultRunAgent(loopLib) {
  let session = null;
  return async function runAgent({ prompt, cwd, engine, model, projectName, timeoutSec }) {
    const definition = {
      name: `loop-init-${slugName(projectName)}`,
      engine,
      cwd,
      model: model || null,
      project: projectName || null,
      phases: [],
    };
    const phase = {
      id: 'loop-init',
      type: 'run',
      engine,
      session: `loop-init-${slugName(projectName)}`,
      force: true,
      mode: null,
      model: model || null,
      timeoutSec: timeoutSec || 900,
    };
    if (!session) {
      const existing = findLoopInitSession(phase.session, cwd, engine);
      session = await loopLib.ensureSession(phase, definition, { existingSessionId: existing ? existing.id : null });
    }
    const result = await loopLib.runSessionPrompt(session, prompt, phase, {
      definition,
      recordMakingOf: false,
    });
    return { ...result, sessionId: session.id };
  };
}

/**
 * Fleet root for loop-init stamps: honors an explicit `home` (tests, --space)
 * before `AGENTFLEET_HOME` / `~/.agentfleet`.
 * @param {{ home?: string, env?: object }} [stampOpts]
 */
function loopInitFleetRoot(stampOpts = {}) {
  if (stampOpts && stampOpts.home != null && String(stampOpts.home).trim()) {
    return path.resolve(String(stampOpts.home));
  }
  return require('./util').fleetDirFromEnv((stampOpts && stampOpts.env) || process.env);
}

/**
 * Record of the last successful draft per project folder, so `aflt loop init`
 * with the same answers (same prompt, engine and models) does nothing.
 * @param {string} cwd
 * @param {{ home?: string, env?: object }} [stampOpts]
 */
const PLAN_DRAFT_BY_OUT = 'by-out';

function planDraftRealpathOr(p) {
  try {
    return fs.realpathSync(p);
  } catch (_) {
    return path.resolve(String(p));
  }
}

function planDraftOutKey(outReal) {
  return require('crypto').createHash('sha256').update(outReal).digest('hex').slice(0, 32);
}

function planDraftByOutPath(outReal, stampOpts = {}) {
  return path.join(loopInitFleetRoot(stampOpts), 'loop-init', PLAN_DRAFT_BY_OUT, `${planDraftOutKey(outReal)}.json`);
}

function sessionUsageBaselinePath(stampOpts = {}) {
  return path.join(loopInitFleetRoot(stampOpts), 'loop-init', 'session-usage-baseline.json');
}

function readSessionUsageBaselines(stampOpts = {}) {
  try {
    const raw = JSON.parse(fs.readFileSync(sessionUsageBaselinePath(stampOpts), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function writeSessionUsageBaselines(baselines, stampOpts = {}) {
  const file = sessionUsageBaselinePath(stampOpts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(baselines, null, 2) + '\n');
}

const USAGE_SNAPSHOT_KEYS = ['totalTokens', 'inputTokens', 'outputTokens', 'turnCount', 'credits', 'usd'];
const SESSION_BASELINE_LEGACY_CAP = '_legacyCap';

function usageSnapshotDelta(current, baseline) {
  if (!current || typeof current !== 'object') return null;
  const out = {};
  let any = false;
  for (const k of USAGE_SNAPSHOT_KEYS) {
    if (current[k] == null || !Number.isFinite(Number(current[k]))) continue;
    const cur = Number(current[k]);
    const prev = baseline && baseline[k] != null && Number.isFinite(Number(baseline[k])) ? Number(baseline[k]) : 0;
    const d = cur - prev;
    out[k] = d;
    if (d !== 0) any = true;
  }
  if (!baseline) {
    for (const k of USAGE_SNAPSHOT_KEYS) {
      if (current[k] != null && Number.isFinite(Number(current[k]))) out[k] = Number(current[k]);
    }
    return Object.keys(out).length ? out : null;
  }
  return any || Object.keys(out).length ? out : null;
}

function planDraftUsageDeltaFromSnapshots(startSnap, endSnap) {
  if (!endSnap || typeof endSnap !== 'object') return null;
  const usageLib = require('./usage');
  const delta = usageSnapshotDelta(endSnap, startSnap && typeof startSnap === 'object' ? startSnap : null);
  if (!delta) return null;
  const acc = usageLib.weakestAccuracy(
    startSnap && startSnap.accuracy,
    endSnap.accuracy,
    delta.accuracy
  );
  if (acc) delta.accuracy = acc;
  return delta;
}

function writeSessionCumulativeBaseline(sessionId, cumulativeUsage, stampOpts = {}, { legacyCapStart } = {}) {
  if (!sessionId || !cumulativeUsage) return;
  const sid = String(sessionId);
  const baselines = readSessionUsageBaselines(stampOpts);
  const snap = { ...cumulativeUsage };
  delete snap.accuracy;
  const acc = cumulativeUsage.accuracy;
  if (acc) baselines[sid] = { ...snap, accuracy: acc };
  else baselines[sid] = { ...snap };
  if (legacyCapStart && typeof legacyCapStart === 'object') {
    if (!baselines[SESSION_BASELINE_LEGACY_CAP] || typeof baselines[SESSION_BASELINE_LEGACY_CAP] !== 'object') {
      baselines[SESSION_BASELINE_LEGACY_CAP] = {};
    }
    if (!baselines[SESSION_BASELINE_LEGACY_CAP][sid]) {
      const cap = { ...legacyCapStart };
      baselines[SESSION_BASELINE_LEGACY_CAP][sid] = cap;
    }
  }
  writeSessionUsageBaselines(baselines, stampOpts);
}

/** Pre-upgrade cumulative cap for legacy loops sharing an init session with by-out drafts. */
function readLegacyUsageCapForSession(sessionId, stampOpts = {}) {
  if (!sessionId) return null;
  const sid = String(sessionId);
  const baselines = readSessionUsageBaselines(stampOpts);
  const caps = baselines[SESSION_BASELINE_LEGACY_CAP];
  if (!caps || typeof caps !== 'object') return null;
  const cap = caps[sid];
  return cap && typeof cap === 'object' ? cap : null;
}

/** Project folder for cwd matching: parent of `.agentfleet` when the def file lives there. */
function loopProjectCwdFromDefinition(def, definitionPath) {
  if (def && def.cwd) return path.resolve(String(def.cwd));
  if (!definitionPath) return null;
  let dir = path.dirname(path.resolve(String(definitionPath)));
  if (path.basename(dir) === '.agentfleet') dir = path.dirname(dir);
  return dir;
}

function projectHasPlanDraftMappingsForCwd(cwdResolved, stampOpts = {}) {
  const want = cwdResolved ? planDraftRealpathOr(cwdResolved) : null;
  const files = listPlanDraftMappingFiles(stampOpts);
  if (!want) return files.length > 0;
  for (const file of files) {
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!entry || !entry.cwd) continue;
      if (planDraftRealpathOr(entry.cwd) === want) return true;
    } catch (_) {
      /* skip */
    }
  }
  return false;
}

/**
 * One plan-drafting record per loop definition file (`out` realpath): loop name,
 * session id, usage snapshot, and every known path (project file + definitions copy).
 */
function recordPlanDraftMapping(data, stampOpts = {}) {
  const outAbs = path.resolve(String(data.out));
  const outReal = planDraftRealpathOr(outAbs);
  const pathSet = new Set([outReal]);
  for (const p of data.paths || []) {
    if (p) pathSet.add(planDraftRealpathOr(path.resolve(String(p))));
  }
  let usageRecord = data.usage && typeof data.usage === 'object' ? { ...data.usage } : null;
  if (usageRecord && data.sessionId != null) {
    const delta = planDraftUsageDeltaFromSnapshots(data.usageStart, usageRecord);
    if (delta) usageRecord = delta;
    writeSessionCumulativeBaseline(data.sessionId, data.usage, stampOpts, {
      legacyCapStart: data.usageStart && typeof data.usageStart === 'object' ? data.usageStart : null,
    });
  }
  const entry = {
    out: outAbs,
    outReal,
    loopName: String(data.loopName || ''),
    sessionId: data.sessionId != null ? String(data.sessionId) : null,
    usage: usageRecord,
    paths: [...pathSet],
    fingerprint: data.fingerprint || null,
    cwd: data.cwd ? path.resolve(String(data.cwd)) : null,
    at: new Date().toISOString(),
  };
  const file = planDraftByOutPath(outReal, stampOpts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(entry, null, 2) + '\n');
  return entry;
}

function readPlanDraftMappingByOutReal(outReal, stampOpts = {}) {
  try {
    const entry = JSON.parse(fs.readFileSync(planDraftByOutPath(outReal, stampOpts), 'utf8'));
    return entry && typeof entry === 'object' ? entry : null;
  } catch (_) {
    return null;
  }
}

function listPlanDraftMappingFiles(stampOpts = {}) {
  const dir = path.join(loopInitFleetRoot(stampOpts), 'loop-init', PLAN_DRAFT_BY_OUT);
  try {
    return fs.readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n));
  } catch (_) {
    return [];
  }
}

/** Resolve a definition path (project or loops/definitions copy) to its drafting record. */
function findPlanDraftMappingForDefinitionPath(defPath, stampOpts = {}) {
  if (!defPath) return null;
  const want = planDraftRealpathOr(defPath);
  const direct = readPlanDraftMappingByOutReal(want, stampOpts);
  if (direct) return direct;
  for (const file of listPlanDraftMappingFiles(stampOpts)) {
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!entry) continue;
      if (entry.outReal && entry.outReal === want) return entry;
      if (Array.isArray(entry.paths) && entry.paths.some((p) => planDraftRealpathOr(p) === want)) return entry;
    } catch (_) {
      /* skip */
    }
  }
  return null;
}

function planDraftMappingMatchesLoop(mapping, state) {
  if (!mapping) return false;
  if (!mapping.loopName) return true;
  const normalize = require('./util').normalizeProjectName;
  const def = (state && state.definition) || {};
  const loopName = (state && state.name) || def.name || '';
  if (!loopName) return false;
  return normalize(mapping.loopName) === normalize(String(loopName));
}

function loopInitStampPath(cwd, stampOpts = {}) {
  const hash = require('crypto').createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
  return path.join(loopInitFleetRoot(stampOpts), 'loop-init', `${hash}.json`);
}

/** @param {string} cwd @param {{ home?: string, env?: object }} [stampOpts] */
function readLoopInitStamp(cwd, stampOpts = {}) {
  try {
    const stamp = JSON.parse(fs.readFileSync(loopInitStampPath(cwd, stampOpts), 'utf8'));
    return stamp && typeof stamp === 'object' ? stamp : null;
  } catch (_) {
    return null;
  }
}

/** Legacy single-stamp files at loop-init/<cwd-hash>.json (pre–per-out mapping). */
function findLoopInitLegacyStampByOut(definitionRealpath, stampOpts = {}) {
  if (!definitionRealpath) return null;
  const dir = path.join(loopInitFleetRoot(stampOpts), 'loop-init');
  let names;
  try {
    names = fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.json') && n !== PLAN_DRAFT_BY_OUT && n !== 'session-usage-baseline.json');
  } catch (_) {
    return null;
  }
  for (const name of names) {
    if (name === PLAN_DRAFT_BY_OUT) continue;
    try {
      const stamp = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (!stamp || !stamp.out) continue;
      if (planDraftRealpathOr(stamp.out) === definitionRealpath) return stamp;
    } catch (_) {
      /* skip */
    }
  }
  return null;
}

/** @deprecated use findPlanDraftMappingForDefinitionPath */
function findLoopInitStampByOut(definitionRealpath, stampOpts = {}) {
  return findPlanDraftMappingForDefinitionPath(definitionRealpath, stampOpts);
}

/** Session id recorded at the last successful `aflt loop init` for this project folder, if any. */
function readLoopInitStampSessionId(cwd, stampOpts = {}) {
  const stamp = readLoopInitStamp(cwd, stampOpts);
  const sid = stamp && stamp.sessionId != null ? String(stamp.sessionId).trim() : '';
  return sid || null;
}

function answersFingerprint(parts) {
  return require('crypto').createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

function sameAnswersResult(stampFile, fingerprint, outAbs) {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
    if (!stamp || stamp.fingerprint !== fingerprint || stamp.out !== outAbs) return null;
    const definition = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
    if (!definition || !Array.isArray(definition.phases)) return null;
    return { definition, sessionId: stamp.sessionId || null };
  } catch (_) {
    return null;
  }
}

function writeLoopInitStamp(stampFile, data) {
  try {
    fs.mkdirSync(path.dirname(stampFile), { recursive: true });
    fs.writeFileSync(stampFile, JSON.stringify({ ...data, at: new Date().toISOString() }, null, 2) + '\n');
  } catch (_) {
    /* the stamp only saves a repeat draft */
  }
}

function capUsageSnapshotForMigration(usage, cap) {
  if (!usage || !cap || typeof cap !== 'object') return usage;
  const out = { ...usage };
  if (cap.turnCount != null && Number.isFinite(Number(cap.turnCount))) {
    out.turnCount = Math.min(Number(out.turnCount) || 0, Number(cap.turnCount));
  }
  if (cap.totalTokens != null && Number.isFinite(Number(cap.totalTokens))) {
    const t = out.totalTokens != null ? Number(out.totalTokens) : null;
    if (t != null && Number.isFinite(t)) out.totalTokens = Math.min(t, Number(cap.totalTokens));
  }
  return out;
}

function loopNameFromDefinitionPath(outAbs) {
  try {
    const def = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
    return def && def.name ? String(def.name) : '';
  } catch (_) {
    return '';
  }
}

function resolveDefinitionsDirForStamp(stampOpts = {}) {
  const loopLib = require('./loop');
  return loopLib.resolveDefinitionsDir({ home: stampOpts.home, env: stampOpts.env || process.env });
}

function isDefinitionsCopyPath(defPath, stampOpts = {}) {
  const abs = path.resolve(String(defPath));
  const defDir = path.resolve(resolveDefinitionsDirForStamp(stampOpts));
  const rel = path.relative(defDir, abs);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Reverse of `definitionsCopyPathForOut`: project `.agentfleet` file that
 * `saveDashboardCopy` sourced (same loop `name` in the copy JSON).
 */
function projectLoopFileFromDefinitionsCopy(defPath, stampOpts = {}) {
  if (!defPath || !isDefinitionsCopyPath(defPath, stampOpts)) return null;
  const abs = path.resolve(String(defPath));
  if (!fs.existsSync(abs)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (_) {
    return null;
  }
  const normalize = require('./util').normalizeProjectName;
  const wantName = raw && raw.name ? normalize(String(raw.name)) : normalize(path.basename(abs, '.json'));
  if (!wantName) return null;
  const projectCwd = raw && raw.cwd ? path.resolve(String(raw.cwd)) : null;
  if (!projectCwd) return null;
  const agentDir = path.join(projectCwd, '.agentfleet');
  if (!fs.existsSync(agentDir)) return null;
  let names;
  try {
    names = fs.readdirSync(agentDir).filter((n) => n.endsWith('.json'));
  } catch (_) {
    return null;
  }
  for (const n of names) {
    const candidate = path.join(agentDir, n);
    try {
      const def = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (def && def.name && normalize(String(def.name)) === wantName) return candidate;
    } catch (_) {
      /* skip */
    }
  }
  return null;
}

/** Realpaths to match against a legacy stamp `out` (project file + definitions copy alias). */
function definitionRealpathsForLegacyStamp(defPath, stampOpts = {}) {
  const seen = new Set();
  const out = [];
  const add = (p) => {
    if (!p) return;
    const r = planDraftRealpathOr(p);
    if (seen.has(r)) return;
    seen.add(r);
    out.push(r);
  };
  add(defPath);
  add(projectLoopFileFromDefinitionsCopy(defPath, stampOpts));
  return out;
}

/** Same path `saveDashboardCopy` / `initLoop` records under `loops/definitions/`. */
function definitionsCopyPathForOut(outAbs, stampOpts = {}) {
  try {
    const name = loopNameFromDefinitionPath(outAbs);
    if (!name) return null;
    const file = path.join(resolveDefinitionsDirForStamp(stampOpts), `${name}.json`);
    return fs.existsSync(file) ? file : null;
  } catch (_) {
    return null;
  }
}

function collectPlanDraftPathsForOut(outAbs, stampOpts = {}) {
  const outReal = planDraftRealpathOr(outAbs);
  const pathSet = new Set([outReal]);
  const copy = definitionsCopyPathForOut(outAbs, stampOpts);
  if (copy) pathSet.add(planDraftRealpathOr(copy));
  return [...pathSet];
}

function loadSessionsForStampOpts(stampOpts = {}) {
  try {
    if (stampOpts.home != null && String(stampOpts.home).trim()) {
      return require('./registry').loadFromHome(path.resolve(String(stampOpts.home))).sessions || [];
    }
    return require('./registry').load().sessions || [];
  } catch (_) {
    return [];
  }
}

/** Write a by-out record only when none exists for this definition realpath (idempotent). */
function writePlanDraftMappingIfAbsent(entry, stampOpts = {}) {
  const outReal = entry.outReal || planDraftRealpathOr(entry.out);
  if (readPlanDraftMappingByOutReal(outReal, stampOpts)) {
    return { written: false, skipped: true, reason: 'by-out-exists', outReal };
  }
  const file = planDraftByOutPath(outReal, stampOpts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(entry, null, 2) + '\n');
  return { written: true, skipped: false, outReal, entry };
}

function migrateLegacyStampToByOut(stamp, cwd, stampOpts = {}, opts = {}) {
  if (!stamp || !stamp.out) return { written: false, skipped: true, reason: 'no-out' };
  const outAbs = path.resolve(String(stamp.out));
  if (!fs.existsSync(outAbs)) {
    return { written: false, skipped: true, reason: 'stamped-file-missing', out: outAbs };
  }
  const loopName = loopNameFromDefinitionPath(outAbs);
  if (!loopName) {
    return { written: false, skipped: true, reason: 'empty-loop-name', out: outAbs };
  }
  const outReal = planDraftRealpathOr(outAbs);
  if (readPlanDraftMappingByOutReal(outReal, stampOpts)) {
    return { written: false, skipped: true, reason: 'by-out-exists', outReal };
  }
  let usage = null;
  if (stamp.sessionId != null) {
    usage = usageForSession(stamp.sessionId, { home: stampOpts.home });
    const cap =
      opts.usageCap ||
      readLegacyUsageCapForSession(stamp.sessionId, stampOpts);
    if (usage && cap) usage = capUsageSnapshotForMigration(usage, cap);
  }
  const entry = {
    out: outAbs,
    outReal,
    loopName,
    sessionId: stamp.sessionId != null ? String(stamp.sessionId) : null,
    usage,
    paths: collectPlanDraftPathsForOut(outAbs, stampOpts),
    fingerprint: stamp.fingerprint || null,
    cwd: cwd ? path.resolve(String(cwd)) : null,
    at: stamp.at || new Date().toISOString(),
    migratedFrom: 'legacy-stamp',
  };
  return writePlanDraftMappingIfAbsent(entry, stampOpts);
}

function listLegacyStampJsonFiles(stampOpts = {}) {
  const dir = path.join(loopInitFleetRoot(stampOpts), 'loop-init');
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith('.json') && n !== 'session-usage-baseline.json')
      .map((n) => path.join(dir, n));
  } catch (_) {
    return [];
  }
}

function listProjectLoopDefinitionFiles(projectCwd) {
  const dir = path.join(path.resolve(String(projectCwd)), '.agentfleet');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .map((n) => path.join(dir, n));
}

/**
 * Move pre–by-out legacy stamps whose `out` path names a definition file into
 * per-out records (idempotent). Only runs on `aflt loop init` (never on read).
 * Main kept one stamp per project folder (last draft); only loops whose `out`
 * still appears on that stamp (or a matching by-out file) keep attribution.
 */
function ensureLegacyStampsMigrated(projectCwd, stampOpts = {}, opts = {}) {
  if (!projectCwd) return { migrated: [] };
  const cwd = path.resolve(String(projectCwd));
  const migrated = [];
  const migrateOpts = { usageCap: opts.usageCap || null };

  const cwdStamp = readLoopInitStamp(cwd, stampOpts);
  if (cwdStamp) {
    migrated.push(migrateLegacyStampToByOut(cwdStamp, cwd, stampOpts, migrateOpts));
  }
  for (const file of listLegacyStampJsonFiles(stampOpts)) {
    if (file === loopInitStampPath(cwd, stampOpts)) continue;
    let stamp = null;
    try {
      stamp = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      continue;
    }
    if (!stamp || !stamp.out) continue;
    const stampCwd = loopProjectCwdFromDefinition(null, stamp.out);
    if (stampCwd && planDraftRealpathOr(stampCwd) === planDraftRealpathOr(cwd)) {
      migrated.push(migrateLegacyStampToByOut(stamp, cwd, stampOpts, migrateOpts));
    }
  }
  return { migrated };
}

function usageForSession(sessionId, opts = {}) {
  if (!sessionId) return null;
  try {
    const readOpts = opts.home ? { home: path.resolve(String(opts.home)) } : {};
    const usage = require('./turns').readUsageSummary(sessionId, readOpts);
    if (!usage) return null;
    const out = {};
    for (const k of ['totalTokens', 'inputTokens', 'outputTokens', 'credits', 'usd', 'turnCount']) {
      if (usage[k] != null) out[k] = usage[k];
    }
    if (usage.accuracy) out.accuracy = usage.accuracy;
    return out;
  } catch (_) {
    return null;
  }
}

function readCumulativeSessionUsage(sessionId, opts = {}) {
  return usageForSession(sessionId, opts);
}

/**
 * Isolation check for the project folder in the current space (see lib/isolation.js).
 * opts.space / opts.spaceHome / opts.memoryRepo / opts.env / opts.home override.
 */
function checkProjectIsolation(cwd, opts = {}) {
  const iso = require('./isolation');
  const util = require('./util');
  const env = opts.env || process.env;
  const space = opts.space !== undefined ? opts.space : util.currentSpaceName() || null;
  const spaceHome = opts.spaceHome || (space ? util.spaceHomeDir(space) : util.fleetDir());
  let memoryRepo = opts.memoryRepo;
  if (memoryRepo === undefined) {
    try {
      const m = require('./memory').resolveMemoryRepo(env);
      memoryRepo = m ? m.path : null;
    } catch (_) {
      memoryRepo = null;
    }
  }
  const r = iso.checkIsolation(cwd, {
    space,
    spaceHome,
    memoryRepo,
    sessions: iso.spaceSessions(spaceHome),
    env,
    home: opts.home,
  });
  return { ok: r.ok, warnings: r.warnings };
}

/**
 * Draft a loop. opts: cwd, engine, model, buildModel, planModel, out, dryRun,
 * noCheck (skip the engine model check), checkModel (test seam),
 * maxRepairs, runAgent (test seam), dashboard (save a copy; default true),
 * agentsPointer (default true), timeoutSec, log(fn), quiet (no progress log).
 * Warnings are returned as `{ code, message, hint?, field? }` objects in
 * `result.warnings`; this function never prints them.
 */
async function initLoop(opts = {}) {
  const loopLib = opts.loopLib || require('./loop');
  const cwd = path.resolve(opts.cwd || process.cwd());
  // initLoop never prints warnings (they come back in result.warnings); `quiet`
  // also silences the progress log.
  const log = typeof opts.log === 'function' && !opts.quiet ? opts.log : () => {};
  const projectCfg = readProjectConfig(cwd);
  const engineLib = require('./engine');
  let engine = opts.engine || projectCfg.engine || null;
  if (!engine) engine = engineLib.resolveEngine({}).engine;
  engine = require('./config').validateEngine(engine);
  const projectName = projectCfg.project || projectCfg.name || path.basename(cwd);
  const models = resolveModels(engine, opts);
  const out = opts.out || projectCfg.loop || DEFAULT_OUT;
  const paths = draftPaths(cwd, out);
  const docs = readProjectDocs(cwd);
  const isolation = checkProjectIsolation(cwd, opts);
  if (opts.isolated && !isolation.ok) {
    return {
      ok: false,
      cwd,
      isolation,
      error: 'isolation check failed (--isolated): ' + isolation.warnings.map((w) => w.message).join(' | '),
    };
  }
  if (!docs.spec && !docs.agents) {
    return {
      ok: false,
      error: `no SPEC.md or AGENTS.md in ${cwd}; write them first (aflt init creates starters)`,
    };
  }
  const budget = {
    credits: opts.budgetCredits != null ? opts.budgetCredits : projectCfg.budget && projectCfg.budget.credits != null ? projectCfg.budget.credits : null,
    hours: opts.budgetHours != null ? opts.budgetHours : projectCfg.budget && projectCfg.budget.hours != null ? projectCfg.budget.hours : null,
  };
  const vars =
    opts.vars && typeof opts.vars === 'object' && !Array.isArray(opts.vars) ? { ...opts.vars } : {};
  const ctx = { projectName, engine, models, budget, paths, docs, guide: readGuide(), vars };
  const prompt = buildLoopInitPrompt(ctx);
  const base = {
    cwd,
    engine,
    models,
    out: paths.outAbs,
    outRel: paths.outRel,
    promptsDir: paths.promptsAbs,
    projectName,
    isolation,
    vars,
  };
  if (opts.dryRun) {
    return { ok: true, dryRun: true, ...base, prompt, promptChars: prompt.length };
  }
  const stampFile = loopInitStampPath(cwd, { env: opts.env || process.env, home: opts.home });
  const fingerprint = answersFingerprint({
    engine,
    models,
    budget,
    vars,
    projectName,
    out: paths.outAbs,
    spec: docs.spec,
    // loop init appends its own pointer section to AGENTS.md; that is not an answer.
    agents: docs.agents == null ? null : docs.agents.split(AGENTS_POINTER_MARKER)[0].trimEnd(),
    guidance: docs.guidance,
  });
  if (!opts.force && fs.existsSync(paths.outAbs)) {
    const same = sameAnswersResult(stampFile, fingerprint, paths.outAbs);
    if (same) {
      return {
        ok: true,
        skipped: true,
        ...base,
        attempts: [],
        errors: [],
        warnings: [],
        summary: summarizeDraft(same.definition),
        sessionId: same.sessionId,
        usage: null,
        definition: same.definition,
      };
    }
  }
  const modelWarnings = [];
  if (!opts.noCheck) {
    const checkFn = opts.checkModel || require('./engine-models').checkModel;
    for (const id of new Set([opts.model, opts.buildModel, opts.planModel].filter(Boolean))) {
      if (id !== 'auto') log(`checking model ${id} with ${engine}…`);
      const check = await checkFn(engine, id, { env: opts.env || process.env, spawn: opts.spawn });
      if (!check.ok) {
        return { ok: false, ...base, error: `model ${id}: ${check.message}`, suggestion: check.suggestion || null };
      }
      if (check.warning) {
        log(`model ${id} not checked: ${check.message}`);
        modelWarnings.push(
          makeWarning('model-unchecked', check.message, {
            field: 'model',
            hint: `If the loop fails on the model, pick another: aflt loop model <loop> <id>  (list ids: aflt models --engine ${engine})`,
          })
        );
      }
    }
  }
  if (fs.existsSync(paths.outAbs) && !opts.force) {
    return {
      ok: false,
      ...base,
      warnings: modelWarnings,
      error: `${paths.outRel} already exists; pass --force to draft a new one (the old file is kept as ${paths.outRel}.bak)`,
    };
  }
  let replaced = null;
  if (opts.force && fs.existsSync(paths.outAbs)) {
    // Keep the old draft beside the new one instead of deleting it.
    replaced = `${paths.outAbs}.bak`;
    fs.renameSync(paths.outAbs, replaced);
  }
  fs.mkdirSync(paths.promptsAbs, { recursive: true });

  const runAgent = typeof opts.runAgent === 'function' ? opts.runAgent : makeDefaultRunAgent(loopLib);
  const maxRepairs = opts.maxRepairs != null ? opts.maxRepairs : DEFAULT_MAX_REPAIRS;
  const stampOpts = { home: opts.home, env: opts.env || process.env };
  const initSessionTitle = `loop-init-${slugName(projectName)}`;
  const existingInitSession = findLoopInitSession(initSessionTitle, cwd, engine);
  let draftUsageStart = readCumulativeSessionUsage(existingInitSession && existingInitSession.id, { home: opts.home });
  const attempts = [];
  let check = null;
  let sessionId = null;
  for (let i = 0; i <= maxRepairs; i++) {
    const p = i === 0 ? prompt : buildRepairPrompt(ctx, check.errors);
    log(i === 0 ? `drafting the loop with ${engine}${models.build ? ` (${models.build})` : ''}…` : `repair attempt ${i}: ${check.errors.length} problem(s)…`);
    const run = await runAgent({
      prompt: p,
      cwd,
      engine,
      model: models.build,
      projectName,
      attempt: i,
      timeoutSec: opts.timeoutSec,
    });
    if (run && run.sessionId) sessionId = run.sessionId;
    salvageJsonFromReply(run && run.stdout, paths.outAbs);
    check = checkDraft(paths.outAbs, cwd, loopLib, { gate: opts.gate });
    attempts.push({
      attempt: i,
      kind: i === 0 ? 'draft' : 'repair',
      exit: run ? run.code : null,
      timedOut: Boolean(run && run.timedOut),
      ok: check.ok,
      errors: check.errors,
    });
    if (check.ok) break;
    if (run && run.code != null && run.code !== 0 && !fs.existsSync(paths.outAbs)) {
      // The engine itself failed and wrote nothing: repairing will not help.
      break;
    }
  }
  // The loop runs in the project's own (non-empty) repo, next to its definition.
  if (check && check.ok && check.raw && check.raw.workdir == null) {
    check.raw.workdir = { mode: 'project' };
    fs.writeFileSync(paths.outAbs, JSON.stringify(check.raw, null, 2) + '\n');
  }
  const usage = usageForSession(sessionId, { home: opts.home });
  const result = {
    ok: Boolean(check && check.ok),
    ...base,
    attempts,
    errors: check ? check.errors : [],
    warnings: mergeWarnings(modelWarnings, check ? check.warnings : []),
    summary: check && check.raw ? summarizeDraft(check.raw) : [],
    sessionId,
    usage,
    definition: check && check.raw ? check.raw : null,
    ...(replaced ? { replaced } : {}),
  };
  if (!result.ok) return result;
  try {
    ensureLegacyStampsMigrated(cwd, stampOpts, {
      sessions: loadSessionsForStampOpts(stampOpts),
      usageCap: draftUsageStart,
    });
  } catch (_) {
    /* migration is best-effort */
  }
  writeLoopInitStamp(stampFile, { fingerprint, out: paths.outAbs, sessionId });
  const mappingPaths = [paths.outAbs];

  if (opts.agentsPointer !== false) {
    try {
      result.agentsPointer = ensureAgentsPointer(cwd, paths.outRel);
    } catch (err) {
      result.warnings.push(
        makeWarning('agents-pointer-failed', `could not update AGENTS.md: ${err.message}`, { field: 'AGENTS.md' })
      );
    }
  }
  if (opts.dashboard !== false) {
    try {
      const saved = saveDashboardCopy(check.raw, paths.outAbs, cwd, loopLib);
      if (saved.ok) {
        result.dashboardCopy = saved.path;
        mappingPaths.push(saved.path);
      } else {
        result.warnings.push(
          makeWarning('dashboard-copy-failed', `copy for the saved loop list not written: ${(saved.errors || []).join('; ')}`)
        );
      }
    } catch (err) {
      result.warnings.push(makeWarning('dashboard-copy-failed', `copy for the saved loop list not written: ${err.message}`));
    }
  }
  try {
    recordPlanDraftMapping(
      {
        out: paths.outAbs,
        loopName: check.raw && check.raw.name,
        sessionId,
        usage,
        usageStart: draftUsageStart,
        paths: mappingPaths,
        fingerprint,
        cwd,
      },
      stampOpts
    );
  } catch (_) {
    /* plan draft mapping is best-effort */
  }
  result.next = [
    'git add -A && git commit -m "Add aflt loop"   # the loop needs a clean repo',
    `aflt loop validate ${relOrAbs(cwd, paths.outAbs)}`,
    `aflt loop run ${relOrAbs(cwd, paths.outAbs)}            # run in this terminal`,
    `aflt loop start ${relOrAbs(cwd, paths.outAbs)}          # or run it in the background`,
    'aflt --interactive                           # watch and steer it',
  ];
  return result;
}

module.exports = {
  GUIDE_PATH,
  DEFAULT_OUT,
  DEFAULT_MODELS,
  DEFAULT_MAX_REPAIRS,
  AGENTS_POINTER_MARKER,
  readGuide,
  readGuidanceFiles,
  readProjectConfig,
  readProjectDocs,
  resolveModels,
  draftPaths,
  buildLoopInitPrompt,
  formatVarsPromptSection,
  budgetVarGuidanceLines,
  isUnlimitedBudgetVar,
  buildRepairPrompt,
  checkProjectIsolation,
  applyProjectSpaceIfNeeded,
  findEvalSpecPhase,
  findEvalHarnessPhase,
  findEvalMilestonePhase,
  findFirstFeatureMilestone,
  buildPhaseIndex,
  isTrivialCheck,
  checkLoopPolicy,
  checkDraft,
  salvageJsonFromReply,
  summarizeDraft,
  agentsPointerSection,
  ensureAgentsPointer,
  saveDashboardCopy,
  initLoop,
  slugName,
  findLoopInitSession,
  loopInitStampPath,
  loopInitFleetRoot,
  readLoopInitStamp,
  findLoopInitStampByOut,
  findLoopInitLegacyStampByOut,
  recordPlanDraftMapping,
  readPlanDraftMappingByOutReal,
  findPlanDraftMappingForDefinitionPath,
  planDraftMappingMatchesLoop,
  loopProjectCwdFromDefinition,
  projectHasPlanDraftMappingsForCwd,
  readLoopInitStampSessionId,
  readCumulativeSessionUsage,
  readLegacyUsageCapForSession,
  planDraftUsageDeltaFromSnapshots,
  ensureLegacyStampsMigrated,
  writeLoopInitStamp,
  definitionsCopyPathForOut,
  projectLoopFileFromDefinitionsCopy,
  definitionRealpathsForLegacyStamp,
};
