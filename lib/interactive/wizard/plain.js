'use strict';

/**
 * Plain words for everything the start flow shows (spec section 7).
 * Recipe variable and step ids stay unchanged; only what the user reads changes.
 */

const VARIABLE_PLAIN = {
  projectsDir: { label: 'Projects folder', explanation: 'Where new projects are created on disk' },
  project: { label: 'Project name', explanation: 'Name of the project folder' },
  brief: { label: 'Brief', explanation: 'The file that tells the AI what to build' },
  engine: { label: 'AI', explanation: 'Which AI tool runs the work (Cursor, Copilot, or OpenCode)' },
  model: { label: 'Model', explanation: 'Which model that AI uses for every step' },
  plannedPhaseGate: { label: 'Approvals', explanation: 'Whether the loop stops to ask you before new planned steps' },
  allowAll: { label: 'Tools', explanation: 'Whether agents may run commands without asking each time' },
  maxTokens: { label: 'Token limit', explanation: 'Stop after this many tokens' },
  maxPhases: { label: 'Step limit', explanation: 'Stop after this many steps' },
  maxHours: { label: 'Time limit', explanation: 'Stop after this many hours' },
  maxRuns: { label: 'Agent run limit', explanation: 'Stop after this many agent runs' },
  port: { label: 'Dev server port', explanation: 'Local port when you run the app yourself' },
};

const CHOICE_PLAIN = {
  plannedPhaseGate: {
    none: 'Never stops to ask you',
    approve: 'Asks before each new planned step',
  },
  allowAll: {
    true: 'Agents run commands without asking each time',
    false: 'Agents ask before running commands',
  },
};

/** Limit variables by name, in the order the summary lists them. */
const LIMIT_PLAIN = {
  maxHours: { one: 'hour', many: 'hours' },
  maxRuns: { one: 'agent run', many: 'agent runs' },
  maxTokens: { one: 'token', many: 'tokens' },
  maxPhases: { one: 'step', many: 'steps' },
};

const ENGINE_PLAIN = { cursor: 'Cursor', copilot: 'Copilot', opencode: 'OpenCode' };

const AI_HINT = 'AI; usually 1-4 min';

/**
 * Progress labels for step ids of older recipes that set no `progress` (copies
 * of the built-in recipes from before they had it). `running` shows while the
 * step works, `done` after it.
 */
const STEP_PROGRESS = {
  'review-brief': { running: 'Copying the brief', done: 'Brief is ready' },
  'init-project': { running: 'Creating the project folder', done: 'Created project folder' },
  'pin-engine': { running: 'Saving your AI settings', done: 'Saved your AI settings' },
  'commit-seed': { running: 'Saving starting docs (local commit)', done: 'Saved starting docs (local commit)' },
  'loop-init': { running: 'Writing the plan from the brief…', done: 'Wrote the plan from the brief', hint: AI_HINT },
  'pin-loop-policy': { running: 'Applying your approvals and limits', done: 'Applied your approvals and limits' },
  'review-gate': { running: 'Checking the plan', done: 'Checked the plan' },
  'commit-loop': { running: 'Saving the loop (local commit)', done: 'Saved the loop (local commit)' },
  'validate-dry-run': { running: 'Checking the loop file', done: 'Checked the loop file' },
  'run-loop': { running: 'Starting the loop', done: 'Loop is running in the background' },
};

function commandsText(step) {
  const list = (step && step.commands) || [];
  return list.map((c) => (typeof c === 'string' ? c : c.display || c.shell || '')).join('\n');
}

/**
 * Progress labels for a resolved step: the recipe's own `progress` field,
 * then the built-in table, then a guess from what the step does.
 */
function stepProgress(step) {
  if (!step) return { running: '', done: '' };
  const own = step.progress;
  if (own && typeof own === 'object' && own.running) {
    return { running: String(own.running), done: String(own.done || own.running), hint: own.hint || null };
  }
  if (typeof own === 'string' && own.trim()) return { running: own.trim(), done: own.trim(), hint: null };
  if (STEP_PROGRESS[step.id]) return { hint: null, ...STEP_PROGRESS[step.id] };
  const cmds = commandsText(step);
  if (step.kind === 'edit-file') return { running: 'Copying a starting file', done: 'Starting file is ready' };
  if (step.kind === 'config-edit') return { running: 'Saving settings', done: 'Saved settings' };
  if (step.kind === 'review-gate') return { running: 'Checking the plan', done: 'Checked the plan' };
  if (step.kind === 'ensure-dashboard') return { running: 'Getting ready to start', done: 'Ready to start' };
  if (/\baflt\s+init\b/.test(cmds)) return { running: 'Creating the project folder', done: 'Created project folder' };
  if (/\baflt\s+loop\s+init\b/.test(cmds)) {
    return { running: 'Writing the plan from the brief…', done: 'Wrote the plan from the brief', hint: AI_HINT };
  }
  if (/\baflt\s+loop\s+start\b/.test(cmds) || (step.kind === 'choice' && (step.options || []).some((o) => /\baflt\s+loop\s+start\b/.test(o.display || o.command || '')))) {
    return { running: 'Starting the loop', done: 'Loop is running in the background' };
  }
  if (/\bgit\s+commit\b/.test(cmds)) return { running: 'Saving (local commit)', done: 'Saved (local commit)' };
  const title = String(step.title || step.id || 'Step');
  return { running: title, done: title };
}

const SAFETY_CHECKS = new Set(['allowPushFalse', 'protectedPathsInclude']);

const BUDGET_WORDS = { maxPhases: 'steps', maxRuns: 'agent runs', maxHours: 'hours', maxTokens: 'tokens' };

/** Plain sentence for one review check result (checks.js speaks loop.json field names). */
function plainCheckMessage(name, res) {
  const msg = String((res && res.message) || '');
  switch (name) {
    case 'loopJsonPlannedPhaseGate': {
      const m = /expected "([^"]+)"/.exec(msg);
      const want = m ? CHOICE_PLAIN.plannedPhaseGate[m[1]] || m[1] : null;
      return want
        ? `The plan's approval setting doesn't match your choice ("${want}").`
        : "The plan's approval setting doesn't match your choice.";
    }
    case 'allowPushFalse':
      return 'The plan allows pushing to a remote; the start flow never pushes.';
    case 'protectedPathsInclude': {
      const missing = msg.split(':').slice(1).join(':').trim();
      return `The plan doesn't protect its own files${missing ? ` (missing ${missing})` : ''}.`;
    }
    case 'budgetAtLeast': {
      const parts = msg.split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
        const m = /^(\w+)\s+(\S+)\s+<\s+(\S+)$/.exec(s);
        if (!m) return s;
        return `${BUDGET_WORDS[m[1]] || m[1]} ${m[2]} (recipe suggests at least ${m[3]})`;
      });
      return `The plan's limits are lower than this recipe suggests: ${parts.join('; ')}.`;
    }
    case 'everyPhaseEvalCommandNonEmpty': {
      const ids = msg.split(':').slice(1).join(':').trim();
      if (res && res.level === 'fail') return `Some steps have no test command: ${ids}.`;
      return `Some steps' test command may not really test anything: ${ids}.`;
    }
    case 'phaseCount': {
      const out = [];
      for (const part of msg.split(';').map((s) => s.trim())) {
        let m = /build phases \(mN\): (\d+) \(expected (exactly|about) (\d+)/.exec(part);
        if (m) {
          out.push(`The brief asks for ${m[2] === 'about' ? 'about ' : ''}${m[3]} build steps; the plan has ${m[1]}.`);
          continue;
        }
        m = /missing build phase (\S+)/.exec(part);
        if (m) {
          out.push(`The plan has no build step ${m[1]}.`);
          continue;
        }
        if (/missing eval phase/.test(part)) out.push('The plan has no test step.');
        else if (/missing plan-next phase/.test(part)) out.push('The plan has no planning step.');
        else if (part) out.push(part);
      }
      return out.join(' ');
    }
    case 'specMentions': {
      const kws = msg.split(':').slice(1).join(':').trim();
      return kws ? `SPEC.md doesn't mention: ${kws}.` : msg;
    }
    default:
      return msg;
  }
}

/**
 * Words that never appear in what the start flow shows (spec section 7).
 * Each entry is matched as a whole word, case-insensitive.
 */
const JARGON_DENY = [
  'scheduler',
  'scheduling',
  'plannedPhaseGate',
  'allowAll',
  'maxTokens',
  'maxPhases',
  'maxHours',
  'maxRuns',
  'lease',
  'normalize',
  'pin',
  'gate',
  'pending',
  'active',
  'kickoff',
  'config-edit',
  'review gate',
  'runner lock',
  'loop container',
  'space',
  'space dashboard',
  'dashboard for space',
  'loop scheduler',
];

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Jargon words found in `text` (empty when clean). */
function jargonHits(text) {
  const t = String(text || '');
  return JARGON_DENY.filter((w) => new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(w)}(?![A-Za-z0-9_])`, 'i').test(t));
}

function plainVariableLabel(v) {
  if (!v || !v.name) return '';
  const mapped = VARIABLE_PLAIN[v.name];
  if (mapped && mapped.label) return mapped.label;
  return String(v.label || v.name);
}

function plainVariableExplanation(v) {
  if (!v || !v.name) return '';
  const mapped = VARIABLE_PLAIN[v.name];
  if (mapped && mapped.explanation) return mapped.explanation;
  return String(v.explanation || v.description || '');
}

function plainChoiceLabel(varName, choiceKey, fallback) {
  const table = CHOICE_PLAIN[varName];
  if (table && table[String(choiceKey)] != null) return table[String(choiceKey)];
  return fallback != null ? String(fallback) : String(choiceKey);
}

function engineName(engine) {
  return ENGINE_PLAIN[engine] || String(engine || '');
}

module.exports = {
  VARIABLE_PLAIN,
  CHOICE_PLAIN,
  LIMIT_PLAIN,
  ENGINE_PLAIN,
  STEP_PROGRESS,
  SAFETY_CHECKS,
  JARGON_DENY,
  AI_HINT,
  stepProgress,
  plainCheckMessage,
  jargonHits,
  plainVariableLabel,
  plainVariableExplanation,
  plainChoiceLabel,
  engineName,
};
