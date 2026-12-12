'use strict';

/**
 * Dashboard Usage view (#85): GET /api/usage serves the data of `aflt usage`,
 * the page has a Usage view, and the report is cached, redacted and read-only.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

const { buildUsageFleet, writeHome, session, usage } = require('./_usage-fleet');

function httpGet(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: pathname, headers: { Host: '127.0.0.1' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('request timed out')));
    req.end();
  });
}

function httpPost(port, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: pathname, method: 'POST', headers: { Host: '127.0.0.1' } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('request timed out')));
    req.end();
  });
}

async function api(port, query) {
  const r = await httpGet(port, '/api/usage' + (query ? '?' + query : ''));
  return { status: r.status, json: JSON.parse(r.body), raw: r.body };
}

function mtimes(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const full = path.join(d, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full);
      else out[full] = st.mtimeMs + ':' + st.size;
    }
  };
  walk(dir);
  return out;
}

describe('dashboard Usage view (#85)', { timeout: 120000 }, () => {
  let fleet;
  let handle;
  let port;
  let prevHome;
  let prevAfHome;

  before(async () => {
    fleet = buildUsageFleet('af-dash-usage-');
    prevHome = process.env.HOME;
    prevAfHome = process.env.AGENTFLEET_HOME;
    process.env.HOME = fleet.home;
    process.env.AGENTFLEET_HOME = fleet.root;
    // A bot title with markup and an email, to prove escaping and redaction.
    const reg = JSON.parse(fs.readFileSync(path.join(fleet.root, 'sessions.json'), 'utf8'));
    reg.sessions.push({
      id: 'x1',
      title: '<img src=x onerror=alert(1)> bob@example.com',
      engine: 'cursor',
      model: 'claude-sonnet-4',
      project: 'markup',
      status: 'active',
      cwd: '/tmp/x',
      tags: [],
    });
    fs.writeFileSync(path.join(fleet.root, 'sessions.json'), JSON.stringify(reg));
    const dir = path.join(fleet.root, 'runs', 'x1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'turns.jsonl'),
      JSON.stringify({
        at: new Date().toISOString(),
        engine: 'cursor',
        source: 'headless-run',
        chatId: 'cx',
        usage: usage({ model: 'claude-sonnet-4', totalInput: 10, outputTokens: 5, totalTokens: 15 }),
      }) + '\n'
    );
    const dash = require('../lib/dashboard');
    handle = dash.createDashboardServer({
      loopScheduler: false,
      sseIntervalMs: 60_000,
      registryPollMs: 60_000,
      captureTurns: false,
    });
    await new Promise((resolve) => handle.server.listen(0, '127.0.0.1', resolve));
    port = handle.server.address().port;
  });

  after(async () => {
    if (handle) await handle.close();
    process.env.HOME = prevHome;
    if (prevAfHome == null) delete process.env.AGENTFLEET_HOME;
    else process.env.AGENTFLEET_HOME = prevAfHome;
  });

  it('serves the same report as aflt usage --json (spaces, rows, totals, classes)', async () => {
    const mu = require('../lib/model-usage');
    const cli = JSON.parse(JSON.stringify(mu.buildUsageReport({ env: process.env })));
    const { status, json } = await api(port);
    assert.equal(status, 200);
    const strip = (r) => ({
      rows: r.rows,
      totals: r.totals,
      spaces: r.spaces.map((s) => [s.space, s.sessions, s.runs]),
    });
    const noDisplay = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'display' ? undefined : x)));
    const red = (v) => JSON.parse(JSON.stringify(v).replace(/bob@example\.com/g, '[redacted]'));
    assert.deepEqual(noDisplay(strip(json)), strip(red(cli)));
    assert.deepEqual(noDisplay(json.classes), red(cli.classes));
    assert.deepEqual(json.choices.spaces, ['(fleet root)', 'sp1', 'sp2']);
    assert.ok(json.choices.projects.includes('alpha') && json.choices.projects.includes('Gamma'));
  });

  it('flags OTHER / own / ? and keeps copilot and opencode apart, as the CLI does', async () => {
    const { json } = await api(port, 'by=model');
    const marks = Object.fromEntries(json.rows.map((r) => [r.model, r.marker]));
    assert.equal(marks['Claude Opus 5.5 300K High'], 'OTHER');
    assert.equal(marks['gemini-3-pro'], 'OTHER');
    assert.equal(marks['Composer 2.5'], 'own');
    assert.equal(marks['gpt-5'], 'copilot');
    assert.equal(marks['grok-x'], 'opencode');
    assert.equal(marks[null], '?');
    assert.equal(json.classes.cursorOther.runs, 4);
    assert.equal(json.classes.cursorOwn.runs, 1);
    assert.equal(json.classes.otherBackends.runs, 2);
    assert.deepEqual(Object.keys(json.classes.otherBackends.engines).sort(), ['copilot', 'opencode']);
  });

  it('never shows an unknown token count as 0; ~ and + match the CLI rules', async () => {
    const { json } = await api(port, 'by=model');
    const unrecorded = json.rows.find((r) => r.model == null);
    assert.equal(unrecorded.tokens.total, null);
    assert.equal(unrecorded.display.total, 'unknown');
    assert.equal(unrecorded.display.duration, 'unknown');
    const gemini = json.rows.find((r) => r.model === 'gemini-3-pro');
    assert.equal(gemini.display.total, '~150', 'estimates carry a ~');
    const opus = json.rows.find((r) => r.model === 'Claude Opus 5.5 300K High');
    assert.match(opus.display.total, /^1\.2K\+$/, 'a run with no count makes the sum partial');
  });

  it('merges slug and display-name rows, as aflt usage does (#68)', async () => {
    const { json } = await api(port, 'by=model&project=alpha');
    const opus = json.rows.filter((r) => /opus/i.test(r.model || ''));
    assert.equal(opus.length, 1);
    assert.deepEqual(opus[0].modelNames, ['Claude Opus 5.5 300K High', 'claude-opus-5-5-high'].sort());
  });

  it('filters with usageSpace, project, since and by; ?space= does not filter', async () => {
    const sp1 = (await api(port, 'usageSpace=sp1')).json;
    assert.deepEqual(sp1.rows.map((r) => r.project), ['beta']);
    assert.equal(sp1.totals.runs, 2);

    const viewSpace = (await api(port, 'space=sp1')).json;
    assert.equal(viewSpace.totals.runs, (await api(port)).json.totals.runs, '?space= is the dashboard view, not a usage filter');

    const root = (await api(port, 'usageSpace=' + encodeURIComponent('(fleet root)') + '&by=project')).json;
    assert.ok(root.rows.every((r) => r.spaces.length === 1 && r.spaces[0] === '(fleet root)'));
    assert.equal(root.rows[0].models, undefined, 'by=project has no nested model rows');

    const recent = (await api(port, 'since=36h&by=bot')).json;
    assert.ok(recent.rows.every((r) => typeof r.bot === 'string'));
    assert.ok(!recent.rows.some((r) => r.bot === 'oc'), 'a run two days ago is outside 36h');
    assert.ok(recent.rows.some((r) => r.bot === 'copilot-bot'));

    const proj = (await api(port, 'project=GAMMA')).json;
    assert.deepEqual(proj.rows.map((r) => r.project), ['Gamma']);
    assert.deepEqual(proj.query, { space: null, project: 'GAMMA', since: null, by: null });
  });

  it('rejects bad queries with 400 and non-GET with 405', async () => {
    const badBy = await api(port, 'by=color');
    assert.equal(badBy.status, 400);
    assert.match(badBy.json.error, /invalid by value: color/);
    const badSince = await api(port, 'since=soon');
    assert.equal(badSince.status, 400);
    const badSpace = await api(port, 'usageSpace=nope');
    assert.equal(badSpace.status, 400);
    assert.deepEqual(badSpace.json.spaces, ['(fleet root)', 'sp1', 'sp2']);
    assert.equal((await httpPost(port, '/api/usage')).status, 405);
  });

  it('redacts served text, drops home paths, and escapes the HTML fragment', async () => {
    const { json, raw } = await api(port, 'html=1&project=markup');
    assert.ok(!raw.includes('bob@example.com'), 'email redacted');
    assert.ok(!raw.includes(fleet.home), 'no home path in the response');
    assert.ok(json.spaces.every((s) => !('home' in s)));
    const byBot = (await api(port, 'html=1&by=bot&project=markup')).json;
    assert.ok(!byBot.html.includes('<img'), 'markup is escaped');
    assert.match(byBot.html, /&lt;img src=x onerror=alert\(1\)&gt; \[redacted\]/);
  });

  it('html=1 renders the CLI columns, markers, subtotals and legend', async () => {
    const { json } = await api(port, 'html=1');
    for (const head of ['prompt tok', 'response tok', 'total tok', 'duration', 'spaces']) {
      assert.ok(json.html.includes('>' + head + '<'), head);
    }
    assert.match(json.html, /usage-marker m-OTHER">OTHER</);
    assert.match(json.html, /usage-marker m-own">own</);
    assert.match(json.html, /usage-marker m-unknown">\?</);
    assert.match(json.html, /Cursor Other Models \(non-Cursor models run through Cursor\) \[OTHER\]/);
    assert.match(json.html, /Unclassified Cursor models \[\?\]/);
    assert.match(json.html, /Other backends \(Copilot\/OpenCode\), not counted against Cursor Other Models/);
    assert.match(json.html, /"unknown" = not recorded; "~" = includes estimates; "\+" = some runs have no token count/);
    assert.match(json.html, /usage-total-row/);
    assert.equal((await api(port)).json.html, undefined, 'JSON only unless html=1');
    const none = (await api(port, 'html=1&project=nothing-here')).json;
    assert.match(none.html, /No recorded runs for these filters/);
  });

  it('is read-only: no registry, turns or usage file changes', async () => {
    const before = mtimes(fleet.home);
    await api(port, 'html=1');
    await api(port, 'by=bot&usageSpace=sp1');
    assert.deepEqual(mtimes(fleet.home), before);
  });

  it('the page has a Usage button and view, opens with ?view=usage, and the client calls /api/usage', async () => {
    const page = (await httpGet(port, '/')).body;
    assert.match(page, /id="view-usage"[^>]*>Usage</);
    assert.match(page, /id="usage-view"/);
    for (const id of ['usage-space', 'usage-project', 'usage-since', 'usage-by', 'usage-refresh', 'usage-body']) {
      assert.ok(page.includes('id="' + id + '"'), id);
    }
    const js = (await httpGet(port, '/dashboard.js')).body;
    assert.match(js, /fetch\('\/api\/usage\?' \+ usageQuery\(\)/);
    assert.match(js, /raw === 'usage'/);
    assert.match(js, /usageSpace/, 'the usage space filter has its own query name');
    const css = (await httpGet(port, '/dashboard.css')).body;
    assert.match(css, /\.usage-table/);
  });
});

describe('dashboard usage cache (#85)', () => {
  const { createUsageCache, FRESH_MS, MAX_AGE_MS } = require('../lib/dashboard-usage');
  const query = { space: null, project: null, sinceRaw: null, by: null };
  let fleet;
  let clock;
  let builds;

  function cache() {
    clock = 1_000_000;
    builds = 0;
    const mu = require('../lib/model-usage');
    return createUsageCache({
      env: { HOME: fleet.home, AGENTFLEET_HOME: fleet.root },
      now: () => clock,
      build: (o) => {
        builds++;
        return mu.buildUsageReport(o);
      },
    });
  }

  before(() => {
    fleet = buildUsageFleet('af-dash-usage-cache-');
  });

  it('reuses a report while nothing changed, and without looking at files for a moment', () => {
    const c = cache();
    const first = c.get(query);
    assert.equal(c.get(query), first);
    clock += FRESH_MS + 1;
    assert.equal(c.get(query), first, 'unchanged files: still the same report');
    assert.equal(builds, 1);
  });

  it('rebuilds when a turns file or the registry changes', () => {
    const c = cache();
    c.get(query);
    const turns = path.join(fleet.root, 'runs', 'r2', 'turns.jsonl');
    fs.appendFileSync(
      turns,
      JSON.stringify({
        at: new Date().toISOString(),
        engine: 'cursor',
        source: 'headless-run',
        chatId: 'c2b',
        usage: usage({ model: 'Composer 2.5', totalInput: 1, outputTokens: 1, totalTokens: 2 }),
      }) + '\n'
    );
    clock += FRESH_MS + 1;
    const next = c.get(query);
    assert.equal(builds, 2);
    assert.equal(next.totals.runs, 8);
    // A new session in another space shows up too.
    writeHome(path.join(fleet.root, 'spaces', 'sp3'), [session('n1', 'new', 'cursor', 'composer-2', 'fresh')], {});
    clock += FRESH_MS + 1;
    assert.ok(c.get(query).spaces.some((s) => s.space === 'sp3'));
    assert.equal(builds, 3);
  });

  it('rebuilds after the maximum age and keeps separate entries per query', () => {
    const c = cache();
    c.get(query);
    c.get({ ...query, by: 'model' });
    assert.equal(builds, 2);
    clock += MAX_AGE_MS + 1;
    c.get(query);
    assert.equal(builds, 3);
  });
});
