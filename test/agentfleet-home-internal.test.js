'use strict';

/**
 * AGENTFLEET_HOME is internal only (#88) and aflt has no default space (#87):
 * user-set warning + marker, doctor row, retire blockers, "(fleet root)" naming,
 * `--from root`, dashboard plain `default`, and the docs staying free of the
 * variable. Every home here is a temp dir.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const home = require('../lib/home-internal');
const doctor = require('../lib/doctor');
const retire = require('../lib/space-retire');
const mu = require('../lib/model-usage');
const rehome = require('../lib/space-rehome');
const viewSpace = require('../lib/dashboard-view-space');
const util = require('../lib/util');

const root = path.join(__dirname, '..');
const afJs = path.join(root, 'bin', 'af.js');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('user-set AGENTFLEET_HOME warning (pure)', () => {
  const user = { AGENTFLEET_HOME: '/some/where' };

  it('names the value and points at --space / .agentfleet.json', () => {
    const text = home.userSetHomeWarning(user, { isTTY: true });
    assert.match(text, /^aflt: AGENTFLEET_HOME is set in your shell \(\/some\/where\)\./);
    assert.match(text, /--space NAME/);
    assert.match(text, /\.agentfleet\.json/);
    assert.match(text, /unset AGENTFLEET_HOME/);
  });

  it('is silent when the aflt marker is set', () => {
    assert.equal(home.userSetHomeWarning({ ...user, AFLT_HOME_INTERNAL: '1' }, { isTTY: true }), null);
  });

  it('is silent when not a TTY', () => {
    assert.equal(home.userSetHomeWarning(user, { isTTY: false }), null);
    assert.equal(home.userSetHomeWarning(user, {}), null);
  });

  it('is silent for --json and --quiet', () => {
    assert.equal(home.userSetHomeWarning(user, { isTTY: true, argv: ['ls', '--json'] }), null);
    assert.equal(home.userSetHomeWarning(user, { isTTY: true, argv: ['--quiet', 'ls'] }), null);
    assert.ok(home.userSetHomeWarning(user, { isTTY: true, argv: ['ls'] }));
  });

  it('is silent under the hermetic test env unless forced', () => {
    const hermetic = { ...user, AGENTFLEET_TEST_HERMETIC: '1' };
    assert.equal(home.userSetHomeWarning(hermetic, { isTTY: true }), null);
    assert.ok(home.userSetHomeWarning(hermetic, { isTTY: true, force: true }));
  });

  it('is silent when AGENTFLEET_HOME is empty or an unresolved interpolation', () => {
    assert.equal(home.userSetHomeWarning({}, { isTTY: true }), null);
    assert.equal(home.userSetHomeWarning({ AGENTFLEET_HOME: '  ' }, { isTTY: true }), null);
    assert.equal(home.userSetHomeWarning({ AGENTFLEET_HOME: '${env:AGENTFLEET_HOME}' }, { isTTY: true }), null);
  });

  it('warnIfUserSetHome prints once to the injected stderr and never throws', () => {
    const lines = [];
    const stderr = { isTTY: true, write: (s) => lines.push(s) };
    const text = home.warnIfUserSetHome(user, { stderr, stdin: { isTTY: true }, argv: [] });
    assert.equal(lines.length, 1);
    assert.equal(lines[0], `${text}\n`);
    lines.length = 0;
    home.warnIfUserSetHome(user, { stderr, stdin: { isTTY: false } });
    assert.equal(lines.length, 0);
    const broken = { isTTY: true, write: () => { throw new Error('boom'); } };
    assert.equal(home.warnIfUserSetHome(user, { stderr: broken, stdin: { isTTY: true } }), null);
  });

  it('the real CLI stays quiet and exits 0 when not a TTY', () => {
    const env = { ...process.env, AGENTFLEET_HOME: tmp('aflt-hi-quiet-') };
    delete env.AGENTFLEET_TEST_HERMETIC;
    delete env.AFLT_HOME_INTERNAL;
    const r = spawnSync(process.execPath, [afJs, '--version'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /AGENTFLEET_HOME/);
    fs.rmSync(env.AGENTFLEET_HOME, { recursive: true, force: true });
  });
});

describe('aflt-set AGENTFLEET_HOME carries the marker', () => {
  it('internalHomeEnv / markInternalHome set both and keep the base env', () => {
    const base = { PATH: '/bin', KEEP: 'x' };
    const env = home.internalHomeEnv(base, '/tmp/h');
    assert.equal(env.AGENTFLEET_HOME, path.resolve('/tmp/h'));
    assert.equal(env[home.HOME_INTERNAL_MARKER], '1');
    assert.equal(env.KEEP, 'x');
    assert.equal(base.AGENTFLEET_HOME, undefined, 'base is not mutated');
    assert.equal(home.isUserSetHome(env), false);
    assert.equal(home.isUserSetHome({ AGENTFLEET_HOME: '/x' }), true);
  });

  it('applySpaceSelection (--space) marks the home it sets', () => {
    const env = {};
    const prevHome = process.env.HOME;
    process.env.HOME = tmp('aflt-hi-sel-');
    try {
      util.applySpaceSelection({ sawSpace: true, spaceFlag: 'lab', env });
      assert.equal(env.AGENTFLEET_HOME, util.spaceHomeDir('lab'));
      assert.equal(env.AFLT_HOME_INTERNAL, '1');
      // An explicit user value is left alone, unmarked.
      const user = { AGENTFLEET_HOME: '/user/home' };
      util.applySpaceSelection({ sawSpace: true, spaceFlag: 'lab', env: user });
      assert.equal(user.AGENTFLEET_HOME, '/user/home');
      assert.equal(user.AFLT_HOME_INTERNAL, undefined);
    } finally {
      util.resetSpaceSelection();
      fs.rmSync(process.env.HOME, { recursive: true, force: true });
      process.env.HOME = prevHome;
    }
  });

  it('loop runner env (spaceChildEnv) carries the marker', () => {
    const ensure = require('../lib/loop-runner-ensure');
    const env = ensure.spaceChildEnv('/tmp/space-x', { PATH: '/bin' });
    assert.equal(env.AGENTFLEET_HOME, path.resolve('/tmp/space-x'));
    assert.equal(env.AFLT_HOME_INTERNAL, '1');
  });

  it('session identity overlay (workers, engines) carries the marker', () => {
    const messages = require('../lib/messages');
    const withSession = messages.sessionIdentityEnv({ id: 'sess-1' }, { AGENTFLEET_HOME: '/tmp/h2' });
    assert.equal(withSession.AGENTFLEET_HOME, '/tmp/h2');
    assert.equal(withSession.AFLT_HOME_INTERNAL, '1');
    const noSession = messages.sessionIdentityEnv(null, { AGENTFLEET_HOME: '/tmp/h3' });
    assert.equal(noSession.AFLT_HOME_INTERNAL, '1');
  });

  it('MCP server env and the Cursor passthrough list carry the marker', () => {
    const mcp = require('../lib/mcp');
    const env = mcp.sessionMcpEnv({ id: 'sess-2' }, { AGENTFLEET_HOME: '/tmp/h4' });
    assert.equal(env.AGENTFLEET_HOME, '/tmp/h4');
    assert.equal(env.AFLT_HOME_INTERNAL, '1');
    const entry = mcp.buildAfServerEntry('cursor');
    assert.equal(entry.env.AFLT_HOME_INTERNAL, '${env:AFLT_HOME_INTERNAL}');
    // Entries written before the marker existed stay valid.
    const legacy = { env: {} };
    for (const k of mcp.CURSOR_MCP_ENV_KEYS) legacy.env[k] = `\${env:${k}}`;
    assert.equal(mcp.afEntryHasCursorEnvMapping(legacy), true);
  });

  it('service plist, viewed-space env and live-view service env carry the marker', () => {
    const service = require('../lib/service');
    const h = tmp('aflt-hi-plist-');
    try {
      const xml = service.buildPlist({
        env: { HOME: h },
        space: 'lab',
        port: 8899,
        agentfleetHome: path.join(h, '.agentfleet', 'spaces', 'lab'),
      });
      assert.match(xml, /<key>AFLT_HOME_INTERNAL<\/key>\s*<string>1<\/string>/);
    } finally {
      fs.rmSync(h, { recursive: true, force: true });
    }
    const viewEnv = viewSpace.buildFleetEnv('/tmp/view-home');
    assert.equal(viewEnv.AGENTFLEET_HOME, '/tmp/view-home');
    assert.equal(viewEnv.AFLT_HOME_INTERNAL, '1');
  });

  it('interactive actions and project init mark the homes they set', () => {
    const seen = [];
    const actions = require('../lib/interactive/live/loop-actions').createLoopActions({
      env: { PATH: '/bin' },
      loop: { requestPause: (name, opts) => (seen.push(opts.env), { ok: true, status: 'paused' }) },
      runner: {},
    });
    actions.pause({ name: 'x', home: '/tmp/la-home' });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].AGENTFLEET_HOME, path.resolve('/tmp/la-home'));
    assert.equal(seen[0].AFLT_HOME_INTERNAL, '1');
    const initSrc = fs.readFileSync(path.join(root, 'lib', 'project-init.js'), 'utf8');
    assert.match(initSrc, /markInternalHome\(isoEnv, spaceHome0\)/);
  });
});

describe('aflt doctor flags a user-set AGENTFLEET_HOME', () => {
  it('homeEnvCheck warns (never fails) for a user-set value', () => {
    const c = doctor.homeEnvCheck({ AGENTFLEET_HOME: '/user/home' }, { force: true });
    assert.equal(c.name, 'env/AGENTFLEET_HOME');
    assert.equal(c.status, 'warn');
    assert.equal(c.ok, false);
    assert.match(c.detail, /\/user\/home/);
    assert.match(c.hint, /unset AGENTFLEET_HOME; use --space or \.agentfleet\.json/);
  });

  it('is ok when the marker is present, when unset, and under the hermetic env unless forced', () => {
    assert.equal(doctor.homeEnvCheck({ AGENTFLEET_HOME: '/x', AFLT_HOME_INTERNAL: '1' }, { force: true }).status, 'ok');
    assert.equal(doctor.homeEnvCheck({}, { force: true }).status, 'ok');
    const hermetic = { AGENTFLEET_HOME: '/x', AGENTFLEET_TEST_HERMETIC: '1' };
    assert.equal(doctor.homeEnvCheck(hermetic).status, 'ok');
    assert.equal(doctor.homeEnvCheck(hermetic, { force: true }).status, 'warn');
  });

  describe('CLI', () => {
    let h;
    beforeEach(() => {
      h = tmp('aflt-hi-doc-');
    });
    afterEach(() => {
      fs.rmSync(h, { recursive: true, force: true });
    });

    function run(args, extra = {}) {
      const env = { ...process.env, AGENTFLEET_HOME: h, ...extra };
      delete env.AGENTFLEET_TEST_HERMETIC;
      for (const [k, v] of Object.entries(extra)) if (v == null) delete env[k];
      return spawnSync(process.execPath, [afJs, 'doctor', ...args], { encoding: 'utf8', env, timeout: 60000 });
    }
    const row = (r) => JSON.parse(r.stdout).checks.find((c) => c.name === 'env/AGENTFLEET_HOME');

    it('adds a warn row in --json and in text, without changing the exit code', () => {
      const user = run(['--json']);
      const c = row(user);
      assert.ok(c, user.stdout + user.stderr);
      assert.equal(c.status, 'warn');
      assert.equal(c.ok, false);
      assert.match(c.detail, /unset AGENTFLEET_HOME; use --space or \.agentfleet\.json/);
      const marked = run(['--json'], { AFLT_HOME_INTERNAL: '1' });
      assert.equal(row(marked).status, 'ok');
      assert.equal(user.status, marked.status, 'the warning does not change the exit code');
      const text = run([]);
      assert.match(text.stdout, /^warn env\/AGENTFLEET_HOME: /m);
    });

    it('stays quiet under the hermetic test env and is not a --strict failure', () => {
      const env = { ...process.env, AGENTFLEET_HOME: h, AGENTFLEET_TEST_HERMETIC: '1' };
      const r = spawnSync(process.execPath, [afJs, 'doctor', '--json'], { encoding: 'utf8', env, timeout: 60000 });
      assert.equal(row(r).status, 'ok');
      const strict = run(['--strict', '--json']);
      const body = JSON.parse(strict.stdout);
      assert.ok(!body.failed.includes('env/AGENTFLEET_HOME'), JSON.stringify(body.failed));
      assert.equal(body.checks.find((c) => c.name === 'env/AGENTFLEET_HOME').status, 'warn');
    });
  });
});

describe('space retire and a user-set AGENTFLEET_HOME', () => {
  const space = 'lab';
  const spacePath = path.join(os.tmpdir(), 'aflt-hi-retire', 'spaces', space);
  const codes = (list) => list.filter((b) => b.key === 'AGENTFLEET_HOME');

  it('blocks when it points at the space itself', () => {
    const b = codes(retire.envOverrideBlockers(space, spacePath, { AGENTFLEET_HOME: spacePath }));
    assert.equal(b.length, 1);
    assert.equal(b[0].code, 'env_override');
    assert.equal(b[0].variant, 'points_at_space');
    assert.match(b[0].message, /points at space lab/);
    assert.match(b[0].hint, /unset AGENTFLEET_HOME/);
    assert.match(b[0].hint, /--space lab/);
  });

  it('blocks when it points elsewhere, with a distinct message', () => {
    const b = codes(retire.envOverrideBlockers(space, spacePath, { AGENTFLEET_HOME: '/elsewhere' }));
    assert.equal(b.length, 1);
    assert.equal(b[0].variant, 'points_away');
    assert.match(b[0].message, /points away from space lab/);
    assert.match(b[0].hint, /unset AGENTFLEET_HOME/);
  });

  it('does not block when aflt set it (marker) or when it is absent', () => {
    assert.equal(codes(retire.envOverrideBlockers(space, spacePath, { AGENTFLEET_HOME: spacePath, AFLT_HOME_INTERNAL: '1' })).length, 0);
    assert.equal(codes(retire.envOverrideBlockers(space, spacePath, { AGENTFLEET_HOME: '/elsewhere', AFLT_HOME_INTERNAL: '1' })).length, 0);
    assert.equal(codes(retire.envOverrideBlockers(space, spacePath, {})).length, 0);
  });

  it('retireSpace judges originalEnv, not the env aflt rewrote', () => {
    const h = tmp('aflt-hi-retire-');
    const spacesRoot = path.join(h, 'spaces');
    fs.mkdirSync(path.join(spacesRoot, space), { recursive: true });
    try {
      const sp = path.join(spacesRoot, space);
      const rewritten = { HOME: h, AGENTFLEET_HOME: sp, AFLT_HOME_INTERNAL: '1' };
      const clean = retire.retireSpace(space, { env: rewritten, originalEnv: { HOME: h }, spacesRoot, noArchive: true });
      assert.ok(!clean.blockers.some((b) => b.key === 'AGENTFLEET_HOME'), JSON.stringify(clean.blockers));
      const user = retire.retireSpace(space, { env: rewritten, originalEnv: { HOME: h, AGENTFLEET_HOME: sp }, spacesRoot, noArchive: true });
      assert.ok(user.blockers.some((b) => b.key === 'AGENTFLEET_HOME' && b.variant === 'points_at_space'));
      assert.equal(user.ok, false);
    } finally {
      fs.rmSync(h, { recursive: true, force: true });
    }
  });
});

describe('"(fleet root)" naming in aflt usage', () => {
  const homes = [
    { space: '(fleet root)', home: '/r' },
    { space: 'alpha', home: '/a' },
    { space: '(external home)', home: '/e' },
  ];
  const names = (hit) => hit.map((h) => h.space);

  it('labels the fleet root and external home', () => {
    assert.equal(mu.FLEET_ROOT_LABEL, '(fleet root)');
    assert.equal(mu.EXTERNAL_HOME_LABEL, '(external home)');
  });

  it('accepts "(fleet root)" and "root"', () => {
    assert.deepEqual(names(mu.filterHomesBySpace(homes, '(fleet root)')), ['(fleet root)']);
    assert.deepEqual(names(mu.filterHomesBySpace(homes, 'root')), ['(fleet root)']);
  });

  it('keeps hidden deprecated aliases for scripts', () => {
    assert.deepEqual(names(mu.filterHomesBySpace(homes, 'default')), ['(fleet root)']);
    assert.deepEqual(names(mu.filterHomesBySpace(homes, '(default)')), ['(fleet root)']);
    assert.deepEqual(names(mu.filterHomesBySpace(homes, '(AGENTFLEET_HOME)')), ['(external home)']);
  });

  it('a named space called default (or root) wins its own name', () => {
    const withNamed = [...homes, { space: 'default', home: '/d' }, { space: 'root', home: '/o' }];
    assert.deepEqual(mu.filterHomesBySpace(withNamed, 'default'), [{ space: 'default', home: '/d' }]);
    assert.deepEqual(mu.filterHomesBySpace(withNamed, 'root'), [{ space: 'root', home: '/o' }]);
    assert.deepEqual(names(mu.filterHomesBySpace(withNamed, '(fleet root)')), ['(fleet root)']);
  });

  it('the help text and error name the fleet root plainly', () => {
    assert.throws(() => mu.filterHomesBySpace(homes, '  '), /"\(fleet root\)"/);
    const help = spawnSync(process.execPath, [afJs, 'usage', '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /\(fleet root\)/);
    assert.doesNotMatch(help.stdout, /\(default\)/);
  });
});

describe('space rehome --from root', () => {
  let h;
  let fleet;
  let spacesRoot;
  beforeEach(() => {
    h = tmp('aflt-hi-rehome-');
    fleet = path.join(h, '.agentfleet');
    spacesRoot = path.join(fleet, 'spaces');
    fs.mkdirSync(spacesRoot, { recursive: true });
  });
  afterEach(() => fs.rmSync(h, { recursive: true, force: true }));

  const from = (v) => rehome.resolveFromHome(v, { fleetRoot: fleet, spacesRoot });

  it('root, fleet-root and "(fleet root)" are the fleet root', () => {
    for (const v of ['root', 'fleet-root', '(fleet root)', null]) {
      assert.equal(from(v), path.resolve(fleet), String(v));
    }
  });

  it('default still works as a deprecated alias', () => {
    assert.equal(from('default'), path.resolve(fleet));
  });

  it('a named space called default or root is a normal space and wins', () => {
    fs.mkdirSync(path.join(spacesRoot, 'default'));
    fs.mkdirSync(path.join(spacesRoot, 'root'));
    assert.equal(from('default'), path.join(spacesRoot, 'default'));
    assert.equal(from('root'), path.join(spacesRoot, 'root'));
    assert.equal(from('(fleet root)'), path.resolve(fleet));
  });

  it('a named space resolves to its folder and bad names still throw', () => {
    assert.equal(from('lab'), path.join(spacesRoot, 'lab'));
    assert.throws(() => from('bad/name'));
  });

  it('the CLI help names --from root', () => {
    const r = spawnSync(process.execPath, [afJs, 'space', '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /rehome --from root\|--from NAME/);
    assert.doesNotMatch(r.stdout, /--from default/);
  });
});

describe('dashboard treats "default" as a plain space name', () => {
  let h;
  let spacesRoot;
  beforeEach(() => {
    h = tmp('aflt-hi-dash-');
    spacesRoot = path.join(h, 'spaces');
    fs.mkdirSync(spacesRoot, { recursive: true });
  });
  afterEach(() => fs.rmSync(h, { recursive: true, force: true }));

  it('parseViewSpaceParam: empty means none; default is a name; (default) is invalid', () => {
    assert.equal(viewSpace.parseViewSpaceParam(''), null);
    assert.equal(viewSpace.parseViewSpaceParam('default'), 'default');
    assert.throws(() => viewSpace.parseViewSpaceParam('(default)'));
    assert.equal(viewSpace.isEmptySpaceValue('default'), false);
    assert.equal(viewSpace.isEmptySpaceValue(' '), true);
  });

  it('?space=default resolves from spaces/default like any other name', () => {
    fs.mkdirSync(path.join(spacesRoot, 'default'));
    fs.mkdirSync(path.join(spacesRoot, 'other'));
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: h });
    const view = viewSpace.viewSpaceFromRequest(new URL('http://127.0.0.1/?space=default'), serveCtx, { spacesRoot });
    assert.equal(view.name, 'default');
    assert.equal(view.home, path.join(spacesRoot, 'default'));
    assert.equal(view.needsSpace, false);
    assert.equal(viewSpace.resolveViewSpaceName('default', { spacesRoot }), 'default');
  });

  it('without a space called default it is the same as any unknown name', () => {
    fs.mkdirSync(path.join(spacesRoot, 'other'));
    assert.equal(viewSpace.resolveViewSpaceName('default', { spacesRoot }), null);
    assert.equal(viewSpace.resolveViewSpaceName('nope', { spacesRoot }), null);
    const serveCtx = viewSpace.serveSpaceContext({ name: null, home: h });
    const asDefault = viewSpace.viewSpaceFromRequest(new URL('http://127.0.0.1/?space=default'), serveCtx, { spacesRoot });
    const asOther = viewSpace.viewSpaceFromRequest(new URL('http://127.0.0.1/?space=nope'), serveCtx, { spacesRoot });
    assert.equal(asDefault.needsSpace, asOther.needsSpace);
    assert.equal(asDefault.empty, asOther.empty);
    assert.equal(path.basename(asDefault.home), 'default');
    assert.equal(path.basename(asOther.home), 'nope');
  });

  it('the browser helper uses the same rule', () => {
    delete require.cache[require.resolve('../templates/dashboard/dashboard.js')];
    const ui = require('../templates/dashboard/dashboard.js');
    assert.equal(ui.isEmptySpaceValue(''), true);
    assert.equal(ui.isEmptySpaceValue('default'), false);
    const rows = [{ name: 'default', label: 'default' }, { name: 'lab', label: 'lab' }];
    assert.equal(ui.namedSpaceRows(rows).length, 2);
    assert.equal(ui.pickViewSpaceName(rows, 'default'), 'default');
  });
});

describe('fleet-root wording in policy', () => {
  it('isFleetRootHome replaces isDefaultFleetHome', () => {
    const policy = require('../lib/fleet-home-policy');
    assert.equal(typeof policy.isFleetRootHome, 'function');
    assert.equal(policy.isDefaultFleetHome, undefined);
    assert.equal(typeof policy.analyzeMixedFleetRoot, 'function');
    assert.equal(policy.analyzeMixedDefaultFleet, undefined);
    const msg = policy.fleetSpaceRefusalMessage();
    assert.doesNotMatch(msg, /default (home|fleet|space)/i);
  });
});

describe('user docs do not teach AGENTFLEET_HOME', () => {
  function walk(dir, out = []) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full, out);
      else if (/\.md$/.test(name)) out.push(full);
    }
    return out;
  }

  it('README.md never mentions it', () => {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), /AGENTFLEET_HOME/);
  });

  it('docs/tutorial/** never mention it', () => {
    const files = walk(path.join(root, 'docs', 'tutorial'));
    assert.ok(files.length > 10);
    for (const f of files) {
      assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /AGENTFLEET_HOME/, path.relative(root, f));
    }
  });

  it('aflt help (Environment section and --space text) never mentions it', () => {
    const r = spawnSync(process.execPath, [afJs, 'help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    const i = r.stdout.indexOf('Environment:');
    assert.ok(i > 0);
    assert.doesNotMatch(r.stdout.slice(i), /AGENTFLEET_HOME/);
    assert.doesNotMatch(r.stdout, /AGENTFLEET_HOME/);
    assert.match(r.stdout, /--space NAME/);
  });

  it('the reference configuration page and quickstarts no longer list it', () => {
    for (const rel of ['docs/reference/configuration.md', 'docs/SETUP.md', 'docs/cli-commands-quickstart.md']) {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.doesNotMatch(text, /\| `AGENTFLEET_HOME` \|/, rel);
      assert.doesNotMatch(text, /^unset AGENTFLEET_HOME$/m, rel);
    }
  });

  it('AGENTS.md and the internals note keep it, marked as set by aflt', () => {
    const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    assert.match(agents, /\| `AGENTFLEET_HOME` \| \*\*Internal\.\*\* Set by aflt for child processes/);
    assert.match(agents, /\| `AFLT_HOME_INTERNAL` \|/);
    const internals = fs.readFileSync(path.join(root, 'docs', 'reference', 'named-spaces.md'), 'utf8');
    assert.match(internals, /## Internals: `AGENTFLEET_HOME`/);
    assert.match(internals, /Do not set it yourself/);
  });
});
