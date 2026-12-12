'use strict';

/**
 * Throwaway fleet for the dashboard Usage view tests (#85): a HOME with the
 * fleet root and two named spaces, covering every marker and the unknown /
 * estimated / partial token cases.
 *
 *   (fleet root): alpha-bot  claude via cursor  → OTHER; headless run + a covered
 *                            estimate (counts once) + a run with no tokens ("+")
 *                 composer-bot  Composer          → own
 *                 mystery    no model             → ?  (unknown tokens)
 *   sp1:  copilot-bot  gpt-5 via copilot          → listed apart
 *         gem          gemini via cursor, estimated tokens → OTHER, "~"
 *   sp2:  oc           grok via opencode          → listed apart
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function writeHome(home, sessions, turnsById) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions }, null, 2));
  for (const [id, turns] of Object.entries(turnsById || {})) {
    const dir = path.join(home, 'runs', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'turns.jsonl'), turns.map((t) => JSON.stringify(t)).join('\n') + '\n');
  }
}

function session(id, title, engine, model, project) {
  return { id, title, engine, model, project, status: 'active', cwd: '/tmp/x', tags: [] };
}

function usage(fields) {
  return { accuracy: 'reported', source: 'cursor-result', cli: 'cursor', model: null, ...fields };
}

/**
 * A timestamp `hours` before now. Offsets from the current time, not a fixed
 * hour of a past day, so a "since" window means the same at every time of day
 * (a fixed "yesterday 10:00 UTC" drifts out of a 36h window after 22:00 UTC).
 */
function hoursAgo(hours) {
  return new Date(Date.now() - hours * 3600000).toISOString();
}

/** @returns {{ home: string, root: string }} HOME with .agentfleet inside */
function buildUsageFleet(prefix) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'af-usage-view-'));
  const root = path.join(home, '.agentfleet');
  writeHome(
    root,
    [
      session('r1', 'alpha-bot', 'cursor', 'claude-opus-5-5-high', 'alpha'),
      session('r2', 'composer-bot', 'cursor', 'composer-2.5', 'alpha'),
      session('r3', 'mystery', 'cursor', null, null),
    ],
    {
      r1: [
        {
          at: hoursAgo(82),
          engine: 'cursor',
          source: 'headless-run',
          chatId: 'c1',
          usage: usage({ model: 'Claude Opus 5.5 300K High', totalInput: 1000, outputTokens: 200, totalTokens: 1200, durationMs: 60000 }),
        },
        {
          at: hoursAgo(81),
          engine: 'cursor',
          source: 'cursor-transcript',
          chatId: 'c1',
          usage: usage({ accuracy: 'estimated', source: 'estimated-chars', totalInput: 900, outputTokens: 150, totalTokens: 1050 }),
        },
        { at: hoursAgo(2), engine: 'cursor', source: 'headless-run', chatId: 'c1' },
      ],
      r2: [
        {
          at: hoursAgo(58),
          engine: 'cursor',
          source: 'headless-run',
          chatId: 'c2',
          usage: usage({ model: 'Composer 2.5', totalInput: 500, outputTokens: 100, totalTokens: 600, durationMs: 17000 }),
        },
      ],
      r3: [
        {
          at: hoursAgo(40 * 24),
          engine: 'cursor',
          source: 'headless-run',
          chatId: 'c3',
          usage: usage({ totalInput: null, outputTokens: null, totalTokens: null }),
        },
      ],
    }
  );
  writeHome(
    path.join(root, 'spaces', 'sp1'),
    [session('s1', 'copilot-bot', 'copilot', 'gpt-5', 'beta'), session('s2', 'gem', 'cursor', 'gemini-3-pro', 'beta')],
    {
      s1: [
        {
          at: hoursAgo(30),
          engine: 'copilot',
          source: 'copilot-events',
          chatId: 'k1',
          usage: usage({ cli: 'copilot', source: 'copilot-usage-record', model: 'gpt-5', totalInput: 300, outputTokens: 30, totalTokens: 330, credits: 1 }),
        },
      ],
      s2: [
        {
          at: hoursAgo(29),
          engine: 'cursor',
          source: 'cursor-transcript',
          chatId: 'g1',
          usage: usage({ accuracy: 'estimated', source: 'estimated-chars', totalInput: 100, outputTokens: 50, totalTokens: 150 }),
        },
      ],
    }
  );
  writeHome(path.join(root, 'spaces', 'sp2'), [session('o1', 'oc', 'opencode', 'grok-x', 'Gamma')], {
    o1: [
      {
        at: hoursAgo(56),
        engine: 'opencode',
        source: 'opencode-db',
        chatId: 'p1',
        usage: usage({ cli: 'opencode', source: 'opencode-db', model: 'grok-x', totalInput: 40, outputTokens: 4, totalTokens: 44 }),
      },
    ],
  });
  return { home, root };
}

module.exports = { buildUsageFleet, writeHome, session, usage };
