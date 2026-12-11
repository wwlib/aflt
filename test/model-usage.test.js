'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const mu = require('../lib/model-usage');

const BIN = path.join(__dirname, '..', 'bin', 'af.js');

function writeHome(home, sessions, turnsById = {}) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ sessions }, null, 2));
  for (const [id, turns] of Object.entries(turnsById)) {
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
 * Fleet fixture:
 *   root:      alpha (claude via cursor: headless + covered estimate + unknown-token run;
 *              composer), (no project) unrecorded model
 *   sp1:       beta (copilot gpt-5; gemini via cursor estimated)
 *   sp2:       Gamma (opencode grok)
 *   explicit:  delta (gpt codex via cursor) — AGENTFLEET_HOME outside the root
 */
function buildFleet() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-model-usage-'));
  const root = path.join(tmp, '.agentfleet');
  const explicit = path.join(tmp, 'explicit-home');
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
          at: '2026-12-01T10:00:00.000Z',
          engine: 'cursor',
          source: 'headless-run',
          chatId: 'c1',
          usage: usage({ model: 'Claude Opus 5.5 300K High', totalInput: 1000, outputTokens: 200, totalTokens: 1200, durationMs: 60000 }),
        },
        {
          at: '2026-12-01T10:01:00.000Z',
          engine: 'cursor',
          source: 'cursor-transcript',
          chatId: 'c1',
          usage: usage({ accuracy: 'estimated', source: 'estimated-chars', totalInput: 900, outputTokens: 150, totalTokens: 1050 }),
        },
        { at: '2026-12-05T10:00:00.000Z', engine: 'cursor', source: 'headless-run', chatId: 'c1' },
      ],
      r2: [
        {
          at: '2026-12-02T10:00:00.000Z',
          engine: 'cursor',
          source: 'headless-run',
          chatId: 'c2',
          usage: usage({ model: 'Composer 2.5', totalInput: 500, outputTokens: 100, totalTokens: 600, durationMs: 17000 }),
        },
      ],
      r3: [
        {
          at: '2026-12-03T10:00:00.000Z',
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
    [
      session('s1', 'copilot-bot', 'copilot', 'gpt-5', 'beta'),
      session('s2', 'gem', 'cursor', 'gemini-3-pro', 'beta'),
    ],
    {
      s1: [
        {
          at: '2026-12-04T10:00:00.000Z',
          engine: 'copilot',
          source: 'copilot-events',
          chatId: 'k1',
          usage: usage({ cli: 'copilot', source: 'copilot-usage-record', model: 'gpt-5', totalInput: 300, outputTokens: 30, totalTokens: 330, credits: 1 }),
        },
      ],
      s2: [
        {
          at: '2026-12-04T11:00:00.000Z',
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
        at: '2026-12-06T10:00:00.000Z',
        engine: 'opencode',
        source: 'opencode-db',
        chatId: 'p1',
        usage: usage({ cli: 'opencode', source: 'opencode-db', model: 'grok-x', totalInput: 40, outputTokens: 4, totalTokens: 44 }),
      },
    ],
  });
  writeHome(explicit, [session('e1', 'explicit-bot', 'cursor', 'gpt-5.1-codex-high', 'delta')], {
    e1: [
      {
        at: '2026-12-07T10:00:00.000Z',
        engine: 'cursor',
        source: 'headless-run',
        chatId: 'x1',
        usage: usage({ totalInput: 2000, outputTokens: 500, totalTokens: 2500, durationMs: 120000 }),
      },
    ],
  });
  return { tmp, root, explicit, env: { HOME: tmp, AGENTFLEET_HOME: explicit } };
}

function report(fleet, opts = {}) {
  return mu.buildUsageReport({
    env: fleet.env,
    configHome: fleet.explicit,
    now: new Date('2026-12-10T12:00:00.000Z'),
    ...opts,
  });
}

function snapshotMtimes(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else out[full] = `${st.mtimeMs}:${st.size}`;
    }
  };
  walk(dir);
  return out;
}

function runCli(args, env) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd: env.HOME,
    timeout: 30000,
  });
}

describe('model-usage classification', () => {
  const cases = [
    ['cursor', 'claude-opus-5-5-high', 'cursor-other'],
    ['cursor', 'Claude Opus 5.5 300K High', 'cursor-other'],
    ['cursor', 'gpt-5.1-codex-high', 'cursor-other'],
    ['cursor', 'gpt5', 'cursor-other'],
    ['cursor', 'gemini-3-pro', 'cursor-other'],
    ['cursor', 'grok-4.7-high', 'cursor-other'],
    ['cursor', 'o3-mini', 'cursor-other'],
    ['cursor', 'foo3', 'cursor-unclassified'],
    ['cursor', 'composer-2.5', 'cursor-own'],
    ['cursor', 'auto', 'cursor-own'],
    ['cursor', 'Auto', 'cursor-own'],
    ['cursor', 'brand-new-model', 'cursor-unclassified'],
    ['cursor', null, 'cursor-unclassified'],
    [null, 'sonnet-4', 'cursor-other'],
    ['copilot', 'claude-sonnet-4', 'other-backend'],
    ['opencode', 'grok-x', 'other-backend'],
  ];
  for (const [engine, model, want] of cases) {
    it(`${engine}/${model} → ${want}`, () => {
      assert.equal(mu.classifyModel({ engine, model }).class, want);
    });
  }

  it('markers name the class or backend', () => {
    assert.equal(mu.classifyModel({ engine: 'cursor', model: 'claude' }).marker, 'OTHER');
    assert.equal(mu.classifyModel({ engine: 'cursor', model: 'composer' }).marker, 'own');
    assert.equal(mu.classifyModel({ engine: 'cursor', model: null }).marker, '?');
    assert.equal(mu.classifyModel({ engine: 'copilot', model: 'gpt-5' }).marker, 'copilot');
  });

  it('config extend adds to defaults; replace swaps the given list; junk is ignored', () => {
    const ext = mu.resolveClassifierConfig({ otherModels: ['brand', 3, '', '  '], cursorOwnModels: 'nope' });
    assert.equal(ext.mode, 'extend');
    assert.deepEqual(ext.cursorOwnModels, [...mu.DEFAULT_CURSOR_OWN_MODELS]);
    assert.ok(ext.otherModels.includes('claude') && ext.otherModels.includes('brand'));
    assert.equal(mu.classifyModel({ engine: 'cursor', model: 'brand-new-model' }, ext).class, 'cursor-other');

    const rep = mu.resolveClassifierConfig({ mode: 'replace', otherModels: ['brand'] });
    assert.deepEqual(rep.otherModels, ['brand']);
    assert.deepEqual(rep.cursorOwnModels, [...mu.DEFAULT_CURSOR_OWN_MODELS]);
    assert.equal(mu.classifyModel({ engine: 'cursor', model: 'claude-x' }, rep).class, 'cursor-unclassified');

    for (const bad of [null, 'x', [], 42, { mode: 'weird' }]) {
      const cfg = mu.resolveClassifierConfig(bad);
      assert.equal(cfg.mode, 'extend');
      assert.deepEqual(cfg.otherModels, [...mu.DEFAULT_OTHER_MODELS]);
    }
  });

  it('loadUsageConfig reads config.json usage and never throws on malformed files', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mu-cfg-'));
    try {
      assert.equal(mu.loadUsageConfig({ home }), null);
      fs.writeFileSync(path.join(home, 'config.json'), '{ not json');
      assert.equal(mu.loadUsageConfig({ home }), null);
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ usage: ['x'] }));
      assert.equal(mu.loadUsageConfig({ home }), null);
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ usage: { otherModels: ['zeta'] } }));
      assert.deepEqual(mu.loadUsageConfig({ home }), { otherModels: ['zeta'] });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('model-usage parseSince', () => {
  const now = new Date('2026-12-10T12:00:00.000Z');
  it('relative durations', () => {
    assert.equal(mu.parseSince('30m', now).toISOString(), '2026-12-10T11:30:00.000Z');
    assert.equal(mu.parseSince('12h', now).toISOString(), '2026-12-10T00:00:00.000Z');
    assert.equal(mu.parseSince('7d', now).toISOString(), '2026-12-03T12:00:00.000Z');
    assert.equal(mu.parseSince('2w', now).toISOString(), '2026-11-26T12:00:00.000Z');
  });
  it('plain date is local midnight; ISO timestamps parse', () => {
    const d = mu.parseSince('2026-12-04', now);
    assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 11, 4, 0, 0]);
    assert.equal(mu.parseSince('2026-12-04T06:00:00Z', now).toISOString(), '2026-12-04T06:00:00.000Z');
  });
  it('junk throws a clear error', () => {
    for (const bad of ['', 'soon', '7', '7y', '2026-13-01', '2026-02-30', 'yesterday']) {
      assert.throws(() => mu.parseSince(bad, now), /invalid --since value/);
    }
  });
});

describe('model-usage homes and records', () => {
  let fleet;
  before(() => {
    fleet = buildFleet();
  });
  after(() => fs.rmSync(fleet.tmp, { recursive: true, force: true }));

  it('lists the fleet root, named spaces and an explicit AGENTFLEET_HOME once each', () => {
    const homes = mu.listUsageHomes({ env: fleet.env });
    assert.deepEqual(homes.map((h) => h.space), ['(default)', 'sp1', 'sp2', '(AGENTFLEET_HOME)']);
    const dup = mu.listUsageHomes({ env: { HOME: fleet.tmp, AGENTFLEET_HOME: path.join(fleet.root, 'spaces', 'sp1') } });
    assert.deepEqual(dup.map((h) => h.space), ['(default)', 'sp1', 'sp2']);
  });

  it('records skip covered turns and keep unknown-token runs', () => {
    const records = mu.collectUsageRecords({ env: fleet.env });
    const r1 = records.filter((r) => r.sessionId === 'r1');
    assert.equal(r1.length, 2, 'headless + covered transcript estimate counts once, plus the unknown run');
    assert.equal(r1[0].model, 'Claude Opus 5.5 300K High');
    assert.equal(r1[0].modelSource, 'turn');
    assert.equal(r1[1].model, 'claude-opus-5-5-high');
    assert.equal(r1[1].modelSource, 'session');
    assert.deepEqual(r1[1].tokens, { prompt: null, response: null, total: null, accuracy: null });
    const r3 = records.find((r) => r.sessionId === 'r3');
    assert.equal(r3.model, null);
    assert.equal(r3.modelSource, null);
    assert.equal(r3.project, '(no project)');
    assert.equal(r3.class, 'cursor-unclassified');
    assert.equal(records.length, 8);
  });

  it('default grouping is project rows with nested model rows', () => {
    const rep = report(fleet);
    assert.equal(rep.filters.by, null);
    const alpha = rep.rows.find((r) => r.project === 'alpha');
    assert.equal(alpha.runs, 3);
    assert.equal(alpha.knownRuns, 2);
    assert.equal(alpha.unknownRuns, 1);
    assert.deepEqual(alpha.tokens, { prompt: 1500, response: 300, total: 1800 });
    assert.equal(alpha.marker, 'OTHER');
    assert.deepEqual(alpha.spaces, ['(default)']);
    assert.equal(alpha.models.length, 3);
    const composer = alpha.models.find((m) => m.model === 'Composer 2.5');
    assert.equal(composer.class, 'cursor-own');
    assert.equal(composer.durationMs, 17000);
    const unknownModelRow = alpha.models.find((m) => m.model === 'claude-opus-5-5-high');
    assert.equal(unknownModelRow.runs, 1);
    assert.deepEqual(unknownModelRow.tokens, { prompt: null, response: null, total: null });
    assert.equal(unknownModelRow.durationMs, null);
  });

  it('--by project, bot and model', () => {
    const byProject = report(fleet, { by: 'project' });
    assert.deepEqual(byProject.rows.map((r) => r.project).sort(), ['(no project)', 'Gamma', 'alpha', 'beta', 'delta']);
    const beta = byProject.rows.find((r) => r.project === 'beta');
    assert.equal(beta.modelCount, 2);
    assert.equal(beta.models, undefined);

    const byBot = report(fleet, { by: 'bot' });
    const bot = byBot.rows.find((r) => r.bot === 'alpha-bot');
    assert.equal(bot.runs, 2);
    assert.deepEqual(bot.projects, ['alpha']);
    assert.deepEqual(bot.spaces, ['(default)']);

    const byModel = report(fleet, { by: 'model' });
    const gpt = byModel.rows.find((r) => r.model === 'gpt-5');
    assert.deepEqual(gpt.engines, ['copilot']);
    assert.equal(gpt.class, 'other-backend');
    assert.ok(byModel.rows.some((r) => r.model === null && r.class === 'cursor-unclassified'));
    assert.throws(() => report(fleet, { by: 'week' }), /invalid --by value/);
  });

  it('class subtotals keep other backends and unclassified out of Cursor Other Models', () => {
    const rep = report(fleet);
    const c = rep.classes;
    assert.equal(c.cursorOther.runs, 4);
    assert.equal(c.cursorOther.knownRuns, 3);
    assert.equal(c.cursorOther.estimatedRuns, 1);
    assert.deepEqual(c.cursorOther.tokens, { prompt: 3100, response: 750, total: 3850 });
    assert.equal(c.cursorOwn.runs, 1);
    assert.equal(c.cursorUnclassified.runs, 1);
    assert.deepEqual(c.cursorUnclassified.tokens, { prompt: null, response: null, total: null });
    assert.deepEqual(c.cursorUnclassified.models, ['(unrecorded)']);
    assert.equal(c.otherBackends.runs, 2);
    assert.deepEqual(Object.keys(c.otherBackends.engines).sort(), ['copilot', 'opencode']);
    assert.equal(rep.totals.runs, 8);
    assert.equal(rep.totals.tokens.total, 3850 + 600 + 330 + 44);
  });

  it('filters: since, project, space', () => {
    assert.equal(report(fleet, { since: mu.parseSince('2026-12-05T00:00:00Z') }).totals.runs, 3);
    const p = report(fleet, { project: 'GAMMA' });
    assert.equal(p.totals.runs, 1);
    assert.equal(p.rows[0].project, 'Gamma');
    assert.equal(report(fleet, { project: '(no project)' }).totals.runs, 1);
    assert.equal(report(fleet, { space: 'sp1' }).totals.runs, 2);
    assert.equal(report(fleet, { space: '(default)' }).totals.runs, 4);
    assert.equal(report(fleet, { space: 'default' }).totals.runs, 4);
    assert.equal(report(fleet, { space: '(AGENTFLEET_HOME)' }).totals.runs, 1);
    assert.throws(() => report(fleet, { space: 'nope' }), (err) => err.code === 'USAGE_UNKNOWN_SPACE' && /unknown space: nope/.test(err.message));
  });

  it('corrupt sessions.json skips that home with a warning', () => {
    const broken = path.join(fleet.tmp, 'broken-home');
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, 'sessions.json'), '{ nope');
    const rep = report(fleet, { env: { HOME: fleet.tmp, AGENTFLEET_HOME: broken } });
    assert.equal(rep.warnings.length, 1);
    assert.equal(rep.warnings[0].space, '(AGENTFLEET_HOME)');
    assert.equal(rep.totals.runs, 7);
    fs.rmSync(broken, { recursive: true, force: true });
  });

  it('text output: markers, unknown tokens, estimates, Cursor Other Models block', () => {
    const text = mu.formatUsageText(report(fleet));
    assert.match(text, /^aflt usage — space: all · project: all · since: all time · by: project, model/);
    assert.match(text, /^OTHER\s+alpha\s+3 models\s+3\s+1\.5K\+\s+300\+\s+1\.8K\+\s+1m17s\+\s+\(default\)$/m);
    assert.match(text, /^own\s+Composer 2\.5\s+1\s+500\s+100\s+600\s+17s$/m);
    assert.match(text, /^\?\s+\(unrecorded\)\s+1\s+unknown\s+unknown\s+unknown\s+unknown$/m);
    assert.match(text, /^OTHER\s+gemini-3-pro\s+1\s+~100\s+~50\s+~150\s+unknown$/m);
    assert.match(text, /^copilot\s+gpt-5\s+1\s+300/m);
    assert.match(text, /^\s+total\s+8\s/m);
    assert.match(text, /Cursor Other Models \(non-Cursor models run through Cursor\) \[OTHER\]: 4 runs, tokens ~3\.9K\+/);
    assert.match(text, /Unclassified Cursor models \[\?\]: 1 run, tokens unknown, duration unknown — models: \(unrecorded\)/);
    assert.match(text, /Other backends \(Copilot\/OpenCode\), not counted against Cursor Other Models: 2 runs.*copilot 1, opencode 1/);
    assert.match(text, /config\.json "usage"/);
  });

  it('empty data prints a friendly message', () => {
    const text = mu.formatUsageText(report(fleet, { project: 'none-such' }));
    assert.match(text, /project: none-such/);
    assert.match(text, /no recorded runs for these filters/);
  });

  it('format helpers', () => {
    assert.equal(mu.compactNumber(625200), '625.2K');
    assert.equal(mu.compactNumber(1234567), '1.2M');
    assert.equal(mu.formatDuration({ runs: 1, durationKnownRuns: 1, durationMs: 257000 }), '4m17s');
    assert.equal(mu.formatDuration({ runs: 1, durationKnownRuns: 0, durationMs: null }), 'unknown');
  });
});

describe('aflt usage CLI', () => {
  let fleet;
  before(() => {
    fleet = buildFleet();
    fs.writeFileSync(path.join(fleet.root, 'config.json'), JSON.stringify({ usage: { otherModels: ['rootonly'] } }));
  });
  after(() => fs.rmSync(fleet.tmp, { recursive: true, force: true }));

  it('--json shape and read-only', () => {
    const beforeTimes = snapshotMtimes(fleet.tmp);
    const r = runCli(['usage', '--json'], fleet.env);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    for (const k of ['generatedAt', 'filters', 'spaces', 'rows', 'totals', 'classes', 'classifier', 'notes', 'warnings']) {
      assert.ok(k in j, `missing ${k}`);
    }
    assert.deepEqual(j.filters, { space: null, project: null, since: null, by: null });
    assert.deepEqual(j.spaces.map((s) => s.space), ['(default)', 'sp1', 'sp2', '(AGENTFLEET_HOME)']);
    assert.deepEqual(Object.keys(j.classes), ['cursorOther', 'cursorOwn', 'cursorUnclassified', 'otherBackends']);
    assert.equal(j.classes.cursorUnclassified.tokens.total, null);
    assert.equal(j.totals.runs, 8);
    assert.equal(j.classifier.mode, 'extend');
    assert.deepEqual(snapshotMtimes(fleet.tmp), beforeTimes, 'usage must not write anything');
  });

  it('text output and filters through the CLI', () => {
    const r = runCli(['usage', '--by', 'model', '--since', '2026-12-04'], fleet.env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /by: model/);
    assert.match(r.stdout, /Cursor Other Models/);
    const bad = runCli(['usage', '--since', 'soon', '--json'], fleet.env);
    assert.equal(bad.status, 1);
    assert.match(JSON.parse(bad.stdout).error, /invalid --since value/);
    const badBy = runCli(['usage', '--by', 'week'], fleet.env);
    assert.equal(badBy.status, 1);
    assert.match(badBy.stderr, /invalid --by value/);
  });

  it('unknown --space errors clearly (both flag positions)', () => {
    for (const args of [['usage', '--space', 'nope', '--json'], ['--space', 'nope', 'usage', '--json']]) {
      const r = runCli(args, fleet.env);
      assert.equal(r.status, 1);
      const j = JSON.parse(r.stdout);
      assert.equal(j.code, 'USAGE_UNKNOWN_SPACE');
      assert.ok(j.spaces.includes('sp1'));
    }
  });

  it('aflt --space X usage filters without rebinding AGENTFLEET_HOME', () => {
    const env = { HOME: fleet.tmp, AGENTFLEET_HOME: '' };
    for (const args of [['--space', 'sp1', 'usage', '--json'], ['usage', '--space', 'sp1', '--json']]) {
      const r = runCli(args, env);
      assert.equal(r.status, 0, r.stderr);
      const j = JSON.parse(r.stdout);
      assert.equal(j.filters.space, 'sp1');
      assert.deepEqual(j.spaces.map((s) => s.space), ['sp1']);
      assert.ok(j.classifier.otherModels.includes('rootonly'), 'config is read from the fleet root, not the space');
    }
    const root = runCli(['--space', '(default)', 'usage', '--json'], env);
    assert.equal(root.status, 0, root.stderr);
    assert.equal(JSON.parse(root.stdout).totals.runs, 4);
  });

  it('empty fleet exits 0 with a friendly message', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'af-mu-empty-'));
    try {
      const r = runCli(['usage'], { HOME: empty, AGENTFLEET_HOME: path.join(empty, '.agentfleet') });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /no recorded runs/);
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
