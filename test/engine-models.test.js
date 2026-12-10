'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const em = require('../lib/engine-models');

// Real `cursor-agent models` format: `<id> - <Readable Name>` with markers.
const CURSOR_OUTPUT = `
Available models

auto - Auto (current, default)
claude-opus-5-5-high - Claude Opus 5.5 High
claude-opus-5-5-medium - Claude Opus 5.5 Medium
claude-sonnet-5-5 - Claude Sonnet 5.5
composer-2.5 - Composer 2.5
gpt-5.3-codex - Codex 5.3
`;

/**
 * Fake child_process.spawn. `handler(cmd, args)` returns
 * { stdout?, stderr?, code? } or 'hang' (never closes).
 */
function fakeSpawn(handler, calls = []) {
  return (cmd, args) => {
    calls.push({ cmd, args });
    const ee = new EventEmitter();
    ee.stdout = new EventEmitter();
    ee.stderr = new EventEmitter();
    ee.killed = [];
    let hangTimer = null;
    const close = (code, sig) => {
      if (ee._closed) return;
      ee._closed = true;
      if (hangTimer) {
        clearInterval(hangTimer);
        hangTimer = null;
      }
      process.nextTick(() => ee.emit('close', code, sig));
    };
    ee.kill = (sig) => {
      ee.killed.push(sig);
      calls.killed = (calls.killed || 0) + 1;
      close(null, sig);
    };
    const out = handler(cmd, args);
    if (out !== 'hang') {
      process.nextTick(() => {
        if (out.stdout) ee.stdout.emit('data', Buffer.from(out.stdout));
        if (out.stderr) ee.stderr.emit('data', Buffer.from(out.stderr));
        close(out.code == null ? 0 : out.code);
      });
    } else {
      // A real hung child keeps the event loop alive until kill().
      // Without a ref, Node 20/22 test isolation can drain the loop while
      // runCapture is still waiting (its timeout is unref'd).
      hangTimer = setInterval(() => {}, 1e6);
    }
    return ee;
  };
}
describe('engine-models: parsing and matching', () => {
  it('parses cursor-agent models output with (current, default) markers', () => {
    const models = em.parseCursorModelsOutput(CURSOR_OUTPUT);
    assert.deepEqual(
      models.map((m) => m.id),
      ['auto', 'claude-opus-5-5-high', 'claude-opus-5-5-medium', 'claude-sonnet-5-5', 'composer-2.5', 'gpt-5.3-codex']
    );
    const auto = models[0];
    assert.equal(auto.name, 'Auto');
    assert.equal(auto.isDefault, true);
    assert.equal(auto.isCurrent, true);
    assert.equal(auto.note, 'default');
    assert.equal(models[1].name, 'Claude Opus 5.5 High');
  });

  it('ignores garbage, headers, and keeps a name that ends in other parentheses', () => {
    const models = em.parseCursorModelsOutput('garbage\nAvailable models\nx-1 - X One (preview)\n\u001b[1my-2\u001b[0m - Y\n');
    assert.deepEqual(models.map((m) => [m.id, m.name]), [
      ['x-1', 'X One (preview)'],
      ['y-2', 'Y'],
    ]);
  });

  it('parses opencode models output (one provider/model per line)', () => {
    const models = em.parseOpencodeModelsOutput('opencode/big-pickle\nanthropic/claude-sonnet-4-5\nnot a model\n');
    assert.deepEqual(models.map((m) => m.id), ['opencode/big-pickle', 'anthropic/claude-sonnet-4-5']);
  });

  it('normalizeLoose strips case and punctuation', () => {
    assert.equal(em.normalizeLoose('Opus 5.5 High'), 'opus55high');
    assert.equal(em.normalizeLoose('claude-opus-5-5-high'), 'claudeopus55high');
  });

  it('loose matcher finds opus 5.5 on Copilot ids and on Cursor ids', () => {
    const copilot = em.builtinModels('copilot');
    const hit = em.filterModelsLoose(copilot, 'opus 5.5');
    assert.deepEqual(hit.map((m) => m.id), ['claude-opus-5.5']);
    const cursor = em.parseCursorModelsOutput(CURSOR_OUTPUT);
    assert.deepEqual(em.filterModelsLoose(cursor, 'opus 5.5 high').map((m) => m.id), ['claude-opus-5-5-high']);
    assert.equal(em.filterModelsLoose(cursor, '').length, cursor.length);
  });

  it('suggestModel maps a Copilot-style id to the Cursor id', () => {
    const cursor = em.parseCursorModelsOutput(CURSOR_OUTPUT);
    assert.equal(em.suggestModel(cursor, 'claude-opus-5.5').id, 'claude-opus-5-5-high');
    assert.equal(em.suggestModel(cursor, 'nothing-like-it'), null);
  });

  it('built-in Cursor list is Auto only (no invented ids); Copilot uses dotted ids', () => {
    assert.deepEqual(em.BUILTIN_MODELS.cursor, ['auto']);
    assert.deepEqual(em.BUILTIN_MODELS.opencode, ['auto']);
    assert.ok(em.BUILTIN_MODELS.copilot.includes('claude-opus-5.5'));
    assert.equal(em.friendlyNameFor('claude-opus-5.5'), 'Claude Opus 5.5');
    assert.equal(em.friendlyNameFor('unknown-x'), 'unknown-x');
  });

  it('friendlyNameFor lives in engine-models; wizard/models re-exports it', () => {
    const wm = require('../lib/interactive/wizard/models');
    assert.equal(wm.friendlyNameFor, em.friendlyNameFor);
    assert.equal(wm.FALLBACK_MODELS, undefined);
  });
});

describe('engine-models: listModels and the 24 h cache', () => {
  let home;
  let env;
  beforeEach(() => {
    em.clearProbeCache();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-em-'));
    env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.agentfleet') };
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('lists live from cursor-agent models, honors AGENTFLEET_CURSOR_BIN, and writes the cache', async () => {
    const calls = [];
    const spawn = fakeSpawn(() => ({ stdout: CURSOR_OUTPUT }), calls);
    const r = await em.listModels('cursor', { spawn, env: { ...env, AGENTFLEET_CURSOR_BIN: '/fake/agent' } });
    assert.equal(r.source, 'live');
    assert.equal(r.models.length, 6);
    assert.deepEqual(calls[0], { cmd: '/fake/agent', args: ['models'] });
    const cached = em.readCache('cursor', env);
    assert.equal(cached.stale, false);
    assert.equal(cached.models.length, 6);
  });

  it('a fresh cache answers without starting cursor-agent; --refresh asks again', async () => {
    em.writeCache('cursor', em.parseCursorModelsOutput(CURSOR_OUTPUT), env);
    const calls = [];
    const spawn = fakeSpawn(() => ({ stdout: CURSOR_OUTPUT }), calls);
    const r = await em.listModels('cursor', { spawn, env });
    assert.equal(r.source, 'cache');
    assert.equal(calls.length, 0);
    const again = await em.listModels('cursor', { spawn, env, refresh: true });
    assert.equal(again.source, 'live');
    assert.equal(calls.length, 1);
  });

  it('a stale cache is refreshed; when cursor-agent fails the stale list is used', async () => {
    const p = em.cachePath('cursor', env);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const old = { fetchedAt: Date.now() - em.CACHE_TTL_MS - 1000, models: [{ id: 'old-model', name: 'Old' }] };
    fs.writeFileSync(p, JSON.stringify(old));
    const calls = [];
    const spawn = fakeSpawn(() => ({ stdout: 'garbage\n', code: 1 }), calls);
    const r = await em.listModels('cursor', { spawn, env });
    assert.equal(calls.length, 2, 'tries models, then --list-models');
    assert.deepEqual(calls[1].args, ['--list-models']);
    assert.equal(r.source, 'cache');
    assert.deepEqual(r.models.map((m) => m.id), ['old-model']);
  });

  it('falls back to --list-models when `models` prints nothing useful', async () => {
    const spawn = fakeSpawn((cmd, args) => (args[0] === 'models' ? { stdout: '', code: 1 } : { stdout: CURSOR_OUTPUT }));
    const r = await em.listModels('cursor', { spawn, env });
    assert.equal(r.source, 'live');
  });

  it('offline with no cache: only Auto, with a plain message; a hung cursor-agent is killed', async () => {
    const calls = [];
    const r = await em.listModels('cursor', { spawn: fakeSpawn(() => 'hang', calls), env, timeoutMs: 30 });
    assert.equal(r.source, 'builtin');
    assert.deepEqual(r.models.map((m) => m.id), ['auto']);
    assert.match(r.message, /Couldn't reach cursor-agent; only Auto is known to work/);
    assert.ok(calls.killed >= 1);
  });

  it('under a test run, never starts a real engine unless spawn is injected', async () => {
    const hermetic = { ...env, AGENTFLEET_TEST_HERMETIC: '1', AGENTFLEET_CURSOR_BIN: '/nonexistent/should-not-run' };
    const r = await em.listModels('cursor', { env: hermetic });
    assert.equal(r.source, 'builtin');
    assert.equal(fs.existsSync(em.cachePath('cursor', hermetic)), false);
  });

  it('cache is machine-level: a space home maps to its fleet root', () => {
    const root = path.join(home, '.agentfleet');
    const spaceEnv = { HOME: home, AGENTFLEET_HOME: path.join(root, 'spaces', 'demo') };
    assert.equal(em.cachePath('cursor', spaceEnv), path.join(root, 'cache', 'models-cursor.json'));
    assert.equal(em.cachePath('cursor', { HOME: home }), path.join(root, 'cache', 'models-cursor.json'));
  });

  it('lists opencode models live and Copilot from its built-in list', async () => {
    const spawn = fakeSpawn(() => ({ stdout: 'opencode/big-pickle\n' }));
    const oc = await em.listModels('opencode', { spawn, env });
    assert.equal(oc.source, 'live');
    assert.deepEqual(oc.models.map((m) => m.id), ['opencode/big-pickle']);
    const cp = await em.listModels('copilot', { env });
    assert.equal(cp.source, 'builtin');
    assert.ok(cp.models.some((m) => m.id === 'claude-opus-5.5' && m.name === 'Claude Opus 5.5'));
  });
});

describe('engine-models: checkModel', () => {
  let home;
  let env;
  beforeEach(() => {
    em.clearProbeCache();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'aflt-emc-'));
    env = { HOME: home, AGENTFLEET_HOME: path.join(home, '.agentfleet') };
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('auto is always ok; empty is not', async () => {
    assert.equal((await em.checkModel('cursor', 'auto', { env })).ok, true);
    assert.equal((await em.checkModel('cursor', '', { env })).ok, false);
  });

  it('cursor: a listed id passes; a Copilot-style id gets "Did you mean"', async () => {
    const spawn = fakeSpawn(() => ({ stdout: CURSOR_OUTPUT }));
    const ok = await em.checkModel('cursor', 'claude-opus-5-5-high', { spawn, env });
    assert.equal(ok.ok, true);
    assert.equal(ok.checked, true);
    const bad = await em.checkModel('cursor', 'claude-opus-5.5', { spawn, env });
    assert.equal(bad.ok, false);
    assert.equal(bad.suggestion, 'claude-opus-5-5-high');
    assert.match(bad.message, /claude-opus-5\.5 isn't a Cursor model\. Did you mean claude-opus-5-5-high\?/);
  });

  it('cursor unreachable (not a test run): refuses with a plain message', async () => {
    const r = await em.checkModel('cursor', 'claude-opus-5-5-high', {
      spawn: fakeSpawn(() => ({ stdout: '', code: 127 })),
      env,
    });
    assert.equal(r.ok, false);
    assert.match(r.message, /Couldn't reach cursor-agent/);
    assert.match(r.message, /--no-check/);
  });

  it('under a test run with a cached list, checks against the cache without spawning', async () => {
    const hermetic = { ...env, AGENTFLEET_TEST_HERMETIC: '1' };
    assert.equal((await em.checkModel('cursor', 'whatever-1', { env: hermetic })).checked, false);
    em.writeCache('cursor', em.parseCursorModelsOutput(CURSOR_OUTPUT), hermetic);
    const bad = await em.checkModel('cursor', 'claude-opus-5.5', { env: hermetic });
    assert.equal(bad.ok, false);
    assert.equal(bad.suggestion, 'claude-opus-5-5-high');
  });

  it('AFLT_NO_MODEL_CHECK and skipCheck skip the check', async () => {
    const r = await em.checkModel('cursor', 'nope', { env: { ...env, AFLT_NO_MODEL_CHECK: '1' } });
    assert.equal(r.ok, true);
    assert.equal(r.checked, false);
    assert.equal((await em.checkModel('cursor', 'nope', { env, skipCheck: true })).ok, true);
  });

  it('copilot: parses "is not available" from the probe and caches per process', async () => {
    const calls = [];
    const spawn = fakeSpawn((cmd, args) => {
      if (args[0] === '--help') return { stdout: 'Usage: copilot --silent\n' };
      return { stderr: 'Error: Model "nope" is not available.\n', code: 1 };
    }, calls);
    const bad = await em.checkModel('copilot', 'nope', { spawn, env: { ...env, AGENTFLEET_COPILOT_BIN: '/fake/copilot' } });
    assert.equal(bad.ok, false);
    assert.match(bad.message, /Copilot says nope isn't available on your plan\. Pick another\./);
    const probe = calls.find((c) => c.args[0] === '--model');
    assert.equal(probe.cmd, '/fake/copilot');
    assert.deepEqual(probe.args.slice(0, 4), ['--model', 'nope', '-p', 'ping']);
    assert.ok(probe.args.includes('--silent'));
    const n = calls.length;
    const again = await em.checkModel('copilot', 'nope', { spawn, env });
    assert.equal(again.ok, false);
    assert.equal(calls.length, n, 'second check comes from the per-process cache');
    assert.equal(em.checkModelSync('copilot', 'nope', { env }).ok, false);
  });

  it('copilot: an accepted id passes (claude-opus-5.5 is a valid Copilot id)', async () => {
    const spawn = fakeSpawn((cmd, args) => (args[0] === '--help' ? { stdout: 'Usage\n' } : { stdout: 'pong\n' }));
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env });
    assert.equal(r.ok, true);
    assert.equal(r.checked, true);
  });

  it('copilot: a hung probe times out, is killed, and passes unchecked with a warning', async () => {
    const calls = [];
    const spawn = fakeSpawn((cmd, args) => (args[0] === '--help' ? { stdout: 'Usage\n' } : 'hang'), calls);
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env, timeoutMs: 30 });
    assert.equal(r.ok, true);
    assert.equal(r.checked, false);
    assert.equal(r.warning, true);
    assert.equal(r.message, 'Copilot was slow to answer; continuing with claude-opus-5.5 unchecked.');
    assert.ok(calls.killed >= 1);
    assert.equal(fs.existsSync(em.modelChecksPath(env)), false, 'a timeout is not saved on disk');
    assert.equal(em.checkModelSync('copilot', 'claude-opus-5.5', { env }).checked, false, 'nor in the process cache');
    const n = calls.length;
    await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env, timeoutMs: 30 });
    assert.ok(calls.length > n, 'the next check probes again');
  });

  it('copilot: the probe timeout is 60 s', () => {
    assert.equal(em.COPILOT_PROBE_TIMEOUT_MS, 60000);
  });

  it('copilot: a non-zero exit with an error is still a failure, and is not saved on disk', async () => {
    const spawn = fakeSpawn((cmd, args) => (args[0] === '--help' ? { stdout: 'Usage\n' } : { stderr: 'Error: not signed in\n', code: 1 }));
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env });
    assert.equal(r.ok, false);
    assert.match(r.message, /Couldn't check claude-opus-5\.5 with Copilot: Error: not signed in/);
    assert.equal(fs.existsSync(em.modelChecksPath(env)), false);
  });

  it('copilot: a passing probe is saved on disk; the next check (new process) does not spawn', async () => {
    const calls = [];
    const spawn = fakeSpawn((cmd, args) => (args[0] === '--help' ? { stdout: 'Usage\n' } : { stdout: 'pong\n' }), calls);
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env });
    assert.equal(r.ok, true);
    assert.equal(r.checked, true);
    const saved = JSON.parse(fs.readFileSync(em.modelChecksPath(env), 'utf8'));
    assert.equal(em.modelChecksPath(env), path.join(home, '.agentfleet', 'cache', 'model-checks.json'));
    assert.equal(saved.checks['copilot:claude-opus-5.5'].ok, true);
    assert.equal(typeof saved.checks['copilot:claude-opus-5.5'].checkedAt, 'number');
    em.clearProbeCache();
    const n = calls.length;
    const again = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env });
    assert.equal(again.ok, true);
    assert.equal(again.checked, true);
    assert.equal(calls.length, n, 'answered from model-checks.json');
    em.clearProbeCache();
    assert.equal(em.checkModelSync('copilot', 'claude-opus-5.5', { env }).checked, true);
  });

  it('copilot: a saved pass older than the TTL is probed again', async () => {
    em.writeModelCheck('copilot', 'claude-opus-5.5', env, Date.now() - em.MODEL_CHECK_TTL_MS - 1000);
    assert.equal(em.readModelCheck('copilot', 'claude-opus-5.5', env), null);
    const calls = [];
    const spawn = fakeSpawn((cmd, args) => (args[0] === '--help' ? { stdout: 'Usage\n' } : { stdout: 'pong\n' }), calls);
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env });
    assert.equal(r.ok, true);
    assert.ok(calls.some((c) => c.args[0] === '--model'), 'expired entry re-probes');
    assert.ok(em.readModelCheck('copilot', 'claude-opus-5.5', env), 'fresh pass saved again');
  });

  it('copilot: an unavailable model is still a hard failure and saves nothing', async () => {
    const spawn = fakeSpawn((cmd, args) =>
      args[0] === '--help' ? { stdout: 'Usage\n' } : { stderr: 'Error: Model "claude-opus-5.5" is not available.\n', code: 1 }
    );
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { spawn, env, timeoutMs: 30 });
    assert.equal(r.ok, false);
    assert.equal(r.warning, undefined);
    assert.equal(fs.existsSync(em.modelChecksPath(env)), false);
  });

  it('the model list cache and the model-checks file do not clobber each other', async () => {
    em.writeModelCheck('copilot', 'gpt-5.2', env);
    em.writeCache('cursor', em.parseCursorModelsOutput(CURSOR_OUTPUT), env);
    em.writeModelCheck('copilot', 'claude-opus-5.5', env);
    assert.ok(em.readModelCheck('copilot', 'gpt-5.2', env));
    assert.ok(em.readModelCheck('copilot', 'claude-opus-5.5', env));
    assert.equal(em.readCache('cursor', env).models.length, 6);
  });

  it('a saved pass is used under a test run without spawn (no engine started)', async () => {
    const hermetic = { ...env, AGENTFLEET_TEST_HERMETIC: '1', AGENTFLEET_COPILOT_BIN: '/nonexistent/copilot' };
    em.writeModelCheck('copilot', 'claude-opus-5.5', hermetic);
    const r = await em.checkModel('copilot', 'claude-opus-5.5', { env: hermetic });
    assert.equal(r.ok, true);
    assert.equal(r.checked, true);
  });

  it('copilot under a test run without injected spawn: skipped, never probed', async () => {
    const r = await em.checkModel('copilot', 'claude-opus-5.5', {
      env: { ...env, AGENTFLEET_TEST_HERMETIC: '1', AGENTFLEET_COPILOT_BIN: '/nonexistent/copilot' },
    });
    assert.equal(r.ok, true);
    assert.equal(r.checked, false);
  });

  it('checkModelSync uses only what is known (cache), never spawns', () => {
    assert.equal(em.checkModelSync('cursor', 'anything-1', { env }).checked, false);
    em.writeCache('cursor', em.parseCursorModelsOutput(CURSOR_OUTPUT), env);
    assert.equal(em.checkModelSync('cursor', 'composer-2.5', { env }).ok, true);
    const bad = em.checkModelSync('cursor', 'claude-opus-5.5', { env });
    assert.equal(bad.ok, false);
    assert.equal(bad.suggestion, 'claude-opus-5-5-high');
    assert.equal(em.checkModelSync('copilot', 'claude-opus-5.5', { env }).ok, true);
  });
});
