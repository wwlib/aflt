'use strict';

/**
 * Shared prompt display helpers for History, Gantt, timeline teasers, and
 * loop prompt previews. Strip Cursor agent-transcript wrappers first, then
 * the plan-mode / pkill safety preamble. Full prompts for engine runs stay
 * unchanged — these are display/excerpt only.
 */

/** Same-line / whole-line safety preamble stripped from teasers only. */
const PROMPT_PREAMBLE_LINES = [
  /^do not switch to plan mode\b/i,
  /^never use pkill\/killall\b/i,
];
const PROMPT_PREAMBLE_PREFIXES = [
  /^do not switch to plan mode\.\s*/i,
  /^never use pkill\/killall or pattern-matched kills; only stop pids you started\.\s*/i,
];

/**
 * Cursor CLI often wraps the user prompt in agent-transcript JSONL as:
 *   <timestamp>…</timestamp>\n<user_query>\n…\n</user_query>
 * Strip those tags for display and for comparing against headless prompts.
 * Preserves inner newlines (unlike normalizeCursorTranscriptPrompt).
 */
function stripCursorPromptWrapper(text) {
  let s = String(text == null ? '' : text);
  if (!s) return '';
  s = s.replace(/<timestamp\b[^>]*>[\s\S]*?<\/timestamp>/gi, '');
  const queryMatch = s.match(/<user_query\b[^>]*>([\s\S]*?)<\/user_query>/i);
  if (queryMatch) {
    s = queryMatch[1];
  } else {
    s = s.replace(/<\/?user_query\b[^>]*>/gi, '');
  }
  return s.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
}

function stripLeadingPreambleFromLine(line) {
  let s = String(line == null ? '' : line).trim();
  if (!s) return '';
  for (let n = 0; n < 4 && s; n++) {
    let hit = false;
    for (const re of PROMPT_PREAMBLE_PREFIXES) {
      if (re.test(s)) {
        s = s.replace(re, '').trim();
        hit = true;
        break;
      }
    }
    if (hit) continue;
    if (/^do not switch to plan mode\.?$/i.test(s)) return '';
    if (/^never use pkill\/killall\b[^.]*\.?$/i.test(s)) return '';
    break;
  }
  return s;
}

/**
 * Skip the plan-mode / pkill boilerplate so excerpts show real work text.
 * Callers that also need Cursor wrapper stripping should use promptForDisplay.
 */
function stripPromptPreamble(text) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !String(lines[i]).trim()) i += 1;
  let stripped = 0;
  while (i < lines.length && stripped < PROMPT_PREAMBLE_LINES.length + 2) {
    const trimmed = String(lines[i]).trim();
    if (!trimmed) break;
    const rest = stripLeadingPreambleFromLine(trimmed);
    if (rest === trimmed) break;
    stripped += 1;
    if (rest) {
      lines[i] = rest;
      break;
    }
    i += 1;
  }
  while (i < lines.length && !String(lines[i]).trim()) i += 1;
  return lines.slice(i).join('\n');
}

/**
 * Display text for a prompt: strip Cursor wrapper, then safety preamble.
 */
function promptForDisplay(text) {
  return stripPromptPreamble(stripCursorPromptWrapper(text));
}

module.exports = {
  PROMPT_PREAMBLE_LINES,
  PROMPT_PREAMBLE_PREFIXES,
  stripCursorPromptWrapper,
  stripPromptPreamble,
  promptForDisplay,
  stripLeadingPreambleFromLine,
};
