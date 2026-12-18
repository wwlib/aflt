'use strict';

/**
 * #95: what zip & delete of a space leaves behind. The space's own wizard
 * progress and Doc Bot queue entries are removed with it; the project folder
 * (and its .agentfleet.json) and Cursor's own project folder are kept and
 * named; a later aflt run in the project folder says its space is gone.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const util = require('../lib/util');
const spaceLib = require('../lib/space');
const registry = require('../lib/registry');
const { archiveSpace, retireSpace } = require('../lib/space-retire');
const leftovers = require('../lib/space-leftovers');
const { createLiveStore } = require('../lib/interactive/live/store');
const { createSpaceAdmin } = require('../lib/interactive/live/space-admin');
const { collectAllSpaces } = require('../lib/interactive/live/spaces-snapshot');
const { progressFilePath } = require('../lib/interactive/wizard/state');

const afJs = path.join(__dirname, '..', 'bin', 'af.js');

function hasBin(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).status === 0;
}
const ZIP_SKIP = hasBin('zip') && hasBin('unzip') ? false : 'zip/unzip not on PATH';

const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-12T00:00:00.000Z' };
const ENV_KEYS = ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_MEMORY_REPO', 'AFLT_SPACE'];
const IDENTITY = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };

describe('what zip & delete leaves behind (#95)', () => {
  let tmp;
  let fleetRoot;
  let spacesRoot;
  let cursorHome;
  let saved;

  const CHAT_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee01';
  const CHAT_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee02';

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-leftovers-'));
    fleetRoot = path.join(tmp, '.agentfleet');
    spacesRoot = path.join(fleetRoot, 'spaces');
    cursorHome = path.join(tmp, 'cursor-home');
    saved = Object.fromEntries([...ENV_KEYS, ...Object.keys(IDENTITY)].map((k) => [k, process.env[k]]));
    process.env.HOME = tmp;
    process.env.AGENTFLEET_CURSOR_HOME = cursorHome;
    for (const k of ['AGENTFLEET_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_MEMORY_REPO', 'AFLT_SPACE']) delete process.env[k];
    Object.assign(process.env, IDENTITY);
    util.resetSpaceSelection();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    util.resetSpaceSelection();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /**
   * A space "proj" with two sessions whose chats have Cursor transcripts, a project
   * folder bound to it, wizard progress for that folder and for an unrelated one,
   * and a fleet-root Doc Bot queue holding entries for both.
   */
  function build() {
    spaceLib.createSpace('proj', { spacesRoot });
    const home = path.join(spacesRoot, 'proj');
    const project = path.join(tmp, 'projects', 'proj');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    const config = JSON.stringify({ project: 'proj', space: 'proj', engine: 'cursor' }, null, 2) + '\n';
    fs.writeFileSync(path.join(project, '.agentfleet.json'), config);
    fs.writeFileSync(path.join(project, 'SPEC.md'), '# keep me\n');
    const other = path.join(tmp, 'projects', 'other');
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, '.agentfleet.json'), JSON.stringify({ project: 'other', space: 'other' }) + '\n');

    registry.saveToHome(home, {
      version: 1,
      sessions: [
        { id: 'proj-one', title: 'proj-one', cwd: path.join(project, 'src'), project: 'proj', engine: 'cursor', chatId: CHAT_A, status: 'done' },
        { id: 'proj-two', title: 'proj-two', cwd: project, project: 'proj', engine: 'cursor', chatId: CHAT_B, status: 'done' },
      ],
    });

    const env = { ...process.env };
    const mineJson = progressFilePath('retro-rpg-example', project, env);
    const otherJson = progressFilePath('retro-rpg-example', other, env);
    fs.mkdirSync(path.dirname(mineJson), { recursive: true });
    fs.writeFileSync(mineJson, JSON.stringify({ recipeId: 'retro-rpg-example', projectDir: project, steps: {} }));
    fs.writeFileSync(mineJson.replace(/\.json$/, '.log'), 'log\n');
    fs.writeFileSync(otherJson, JSON.stringify({ recipeId: 'retro-rpg-example', projectDir: other, steps: {} }));
    fs.writeFileSync(otherJson.replace(/\.json$/, '.log'), 'other log\n');

    const pendingFile = path.join(fleetRoot, 'doc-bot-pending.json');
    fs.writeFileSync(
      pendingFile,
      JSON.stringify({
        pending: [
          { id: 'p1', type: 'turn-captured', sessionId: 'proj-one' },
          { id: 'p2', type: 'turn-captured', sessionId: 'someone-else' },
          { id: 'p3', type: 'turn-captured', sessionId: 'proj-two' },
        ],
        batches: [{ id: 'b1', status: 'acked' }],
        updatedAt: '2026-12-12T00:00:00.000Z',
      })
    );

    const slug = path.join(cursorHome, 'projects', 'tmp-projects-proj');
    for (const chat of [CHAT_A, CHAT_B]) {
      fs.mkdirSync(path.join(slug, 'agent-transcripts', chat), { recursive: true });
      fs.writeFileSync(path.join(slug, 'agent-transcripts', chat, `${chat}.jsonl`), '{}\n');
    }
    fs.writeFileSync(path.join(slug, 'mcp-auth.json'), '{"token":"keep-out-of-the-zip"}\n');

    return { home, project, other, config, mineJson, otherJson, pendingFile, slug };
  }

  function retireOpts(extra = {}) {
    return {
      spacesRoot,
      env: { ...process.env },
      originalEnv: { HOME: tmp, PATH: process.env.PATH },
      herdrFetch: () => NO_HERDR,
      dashboardProbe: () => ({ info: null, warning: null, blocker: null }),
      isAlive: () => false,
      ...extra,
    };
  }

  function zipFor(name) {
    const z = archiveSpace(name, { spacesRoot, out: path.join(tmp, 'zips'), env: { ...process.env } });
    assert.equal(z.ok, true, z.error);
    return z;
  }

  describe('retire', { skip: ZIP_SKIP }, () => {
    it('a dry run says what it would also remove and keep, and changes nothing', () => {
      const w = build();
      const z = zipFor('proj');
      const r = retireSpace('proj', retireOpts({ archive: z.zip }));
      assert.equal(r.ok, true, r.error);
      assert.equal(r.dryRun, true);
      assert.equal(r.leftovers.removes.length, 2);
      assert.match(r.leftovers.removes[0], /wizard's saved progress for .*projects\/proj$/);
      assert.match(r.leftovers.removes[1], /^2 waiting Doc Bot entries for this space's sessions/);
      assert.equal(r.leftovers.keeps.length, 2);
      assert.match(r.leftovers.keeps[0], /your project folder .*projects\/proj and its \.agentfleet\.json \(it still names proj/);
      assert.match(r.leftovers.keeps[1], /^Cursor's own folder .*tmp-projects-proj/);
      assert.deepEqual(r.plan.wouldKeep, r.leftovers.keeps);
      assert.ok(fs.existsSync(w.mineJson) && fs.existsSync(w.pendingFile) && fs.existsSync(w.home));
      assert.equal(JSON.parse(fs.readFileSync(w.pendingFile, 'utf8')).pending.length, 3);
    });

    it('applying removes the space\'s wizard progress and Doc Bot entries and nothing of anyone else\'s', () => {
      const w = build();
      const z = zipFor('proj');
      const r = retireSpace('proj', retireOpts({ archive: z.zip, apply: true }));
      assert.equal(r.ok, true, r.error);
      assert.equal(fs.existsSync(w.home), false, 'the space is gone');

      assert.equal(fs.existsSync(w.mineJson), false, 'wizard progress for this project is gone');
      assert.equal(fs.existsSync(w.mineJson.replace(/\.json$/, '.log')), false, 'and its log');
      assert.ok(fs.existsSync(w.otherJson), 'another project\'s wizard progress stays');
      assert.ok(fs.existsSync(w.otherJson.replace(/\.json$/, '.log')));

      const q = JSON.parse(fs.readFileSync(w.pendingFile, 'utf8'));
      assert.deepEqual(q.pending.map((e) => e.id), ['p2'], 'only the other session\'s entry stays');
      assert.deepEqual(q.batches, [{ id: 'b1', status: 'acked' }], 'batch records are history and stay');
      assert.equal(r.leftovers.cleaned.docBotPendingPruned, 2);
      assert.equal(r.leftovers.cleaned.wizardProgressRemoved.length, 2);
    });

    it('never deletes or edits project files, and keeps Cursor\'s own project folder', () => {
      const w = build();
      const z = zipFor('proj');
      const r = retireSpace('proj', retireOpts({ archive: z.zip, apply: true }));
      assert.equal(r.ok, true, r.error);
      assert.equal(fs.readFileSync(path.join(w.project, '.agentfleet.json'), 'utf8'), w.config, '.agentfleet.json untouched');
      assert.equal(fs.readFileSync(path.join(w.project, 'SPEC.md'), 'utf8'), '# keep me\n');
      assert.ok(fs.existsSync(path.join(w.other, '.agentfleet.json')));

      assert.ok(fs.existsSync(w.slug), 'Cursor\'s project folder stays');
      assert.ok(fs.existsSync(path.join(w.slug, 'mcp-auth.json')), 'with its sign-in file');
      for (const chat of [CHAT_A, CHAT_B]) {
        assert.equal(fs.existsSync(path.join(w.slug, 'agent-transcripts', chat)), false, 'the space\'s transcripts are purged');
      }
    });

    it('the zip holds the transcripts but never Cursor\'s sign-in file', () => {
      build();
      const z = zipFor('proj');
      const names = z.entryList.join('\n');
      assert.match(names, /engine\/cursor\/agent-transcripts\/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee01/);
      assert.ok(!/mcp-auth/.test(names));
    });

    it('a delete with nothing to clean up outside the space reports nothing extra', () => {
      spaceLib.createSpace('plain', { spacesRoot });
      const z = zipFor('plain');
      const r = retireSpace('plain', retireOpts({ archive: z.zip }));
      assert.equal(r.ok, true, r.error);
      assert.deepEqual(r.leftovers.removes, []);
      assert.deepEqual(r.leftovers.keeps, []);
    });
  });

  describe('the live view', { skip: ZIP_SKIP }, () => {
    function makeAdmin() {
      return createSpaceAdmin({
        env: { ...process.env },
        baseEnv: { HOME: tmp, PATH: process.env.PATH },
        out: path.join(tmp, 'zips'),
        retireOpts: { spacesRoot, herdrFetch: () => NO_HERDR, dashboardProbe: () => ({ info: null, warning: null, blocker: null }), isAlive: () => false },
      });
    }

    it('the question lists what else goes and what stays, and the answer says what was kept', async () => {
      const w = build();
      const snapshot = () => collectAllSpaces({ spacesRoot, herdrFetch: NO_HERDR, isAlive: () => false });
      const store = createLiveStore({ spaceAdmin: makeAdmin(), services: { requestRefresh: () => store.setSnapshot(snapshot()) } });
      store.setSnapshot(snapshot());
      await store.handleToken('S');
      const i = store.state.overlay.items.findIndex((it) => it.name === 'proj');
      for (let n = 0; n < i; n++) await store.handleToken('down');
      await store.handleToken('enter');

      const prompt = store.state.overlay.prompt;
      const q = prompt.split('\n');
      const section = (h) => q.slice(q.indexOf(h) + 1, q.indexOf('', q.indexOf(h)));
      assert.ok(q.includes('Will remove:') && q.includes('Will keep:'), prompt);
      assert.ok(section('Will remove:').some((l) => /^ {2}• the wizard's saved progress for .*projects\/proj$/.test(l)), prompt);
      assert.ok(section('Will remove:').some((l) => /^ {2}• 2 waiting Doc Bot entries/.test(l)), prompt);
      assert.ok(section('Will keep:').some((l) => /^ {2}• your project folder .*projects\/proj and its \.agentfleet\.json \(it still names proj/.test(l)), prompt);
      assert.ok(section('Will keep:').some((l) => /Cursor's own folder .*tmp-projects-proj/.test(l)), prompt);
      assert.match(prompt, /Type proj to delete, or esc to cancel\.$/);

      for (const ch of 'proj') await store.handleToken(ch);
      await store.handleToken('enter');
      assert.equal(fs.existsSync(w.home), false);
      assert.match(store.state.flash || store.state.message || JSON.stringify(store.state), /Deleted space proj/);
      // #114: the whole list is in a notice the user closes, not cut off in the bottom bar.
      assert.equal(store.state.overlay && store.state.overlay.type, 'notice');
      assert.equal(store.state.overlay.title, 'Deleted proj');
      assert.ok(store.state.overlay.lines.includes('Kept:'));
      assert.ok(store.state.overlay.lines.some((l) => /^ {2}• your project folder .*projects\/proj/.test(l)));
      assert.ok(store.state.overlay.lines.some((l) => /^ {2}• Cursor's own folder .*tmp-projects-proj/.test(l)));
      // On a 100-column screen every word of it is shown, wrapped, with nothing cut off.
      const v = store.view({ columns: 100, rows: 30 });
      // Long paths wrap mid-word, so compare without any whitespace.
      const shown = v.full.lines.map((l) => l.text).join('').replace(/\s+/g, '');
      for (const l of store.state.overlay.lines.filter(Boolean)) assert.ok(shown.includes(l.replace(/\s+/g, '')), l);
      assert.ok(!v.full.lines.some((l) => l.text === '…'), 'nothing is cut');
      assert.ok(v.flashLines.length <= 3, 'the bottom bar holds one short sentence');
      assert.ok(!v.flashLines.join('').includes('…'));
    });
  });

  describe('using the project folder afterwards', () => {
    function af(args, cwd) {
      const env = { ...process.env };
      for (const k of ['AGENTFLEET_HOME', 'AGENTFLEET_REGISTRY', 'AFLT_SPACE']) delete env[k];
      return spawnSync(process.execPath, [afJs, ...args], { encoding: 'utf8', cwd, env: { ...env, HOME: tmp, AGENTFLEET_TEST_HERMETIC: '1', AFLT_NO_PORT_PROBE: '1' }, timeout: 60000 });
    }

    it('says the space named in .agentfleet.json is gone, once, and still runs', () => {
      const project = path.join(tmp, 'projects', 'gone');
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(path.join(project, '.agentfleet.json'), JSON.stringify({ project: 'gone', space: 'gone' }));
      const r = af(['ls'], project);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /names the space "gone", which does not exist here \(it may have been zipped and deleted\)/);
      assert.equal((r.stderr.match(/names the space/g) || []).length, 1);
      assert.match(r.stderr, /remove the "space" line from \.agentfleet\.json, or pass --space/);
    });

    it('says nothing when the space exists', () => {
      spaceLib.createSpace('here', { spacesRoot });
      const project = path.join(tmp, 'projects', 'here');
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(path.join(project, '.agentfleet.json'), JSON.stringify({ project: 'here', space: 'here' }));
      const r = af(['ls'], project);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!/does not exist here/.test(r.stderr), r.stderr);
    });

    it('says nothing when --space is given on the command line', () => {
      const project = path.join(tmp, 'projects', 'flag');
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(path.join(project, '.agentfleet.json'), JSON.stringify({ project: 'flag', space: 'flag' }));
      spaceLib.createSpace('other', { spacesRoot });
      const r = af(['--space', 'other', 'ls'], project);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!/does not exist here/.test(r.stderr), r.stderr);
    });
  });

  describe('unit', () => {
    it('projectFolderFor stops at a git root without a project file', () => {
      const root = path.join(tmp, 'repo');
      fs.mkdirSync(path.join(root, '.git'), { recursive: true });
      fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
      assert.equal(leftovers.projectFolderFor(path.join(root, 'a', 'b')), null);
      fs.writeFileSync(path.join(root, 'a', '.agentfleet.json'), '{"space":"x"}');
      assert.equal(leftovers.projectFolderFor(path.join(root, 'a', 'b')), path.join(root, 'a'));
    });

    it('a malformed doc-bot-pending.json is left alone', () => {
      fs.mkdirSync(fleetRoot, { recursive: true });
      const f = path.join(fleetRoot, 'doc-bot-pending.json');
      fs.writeFileSync(f, '{not json');
      const plan = leftovers.planLeftovers('proj', { sessions: [{ id: 's1' }], fleetRoot, transcriptDirs: [] });
      assert.equal(plan.docBotPending, null);
      const out = leftovers.applyLeftovers(plan, [{ id: 's1' }]);
      assert.equal(out.docBotPendingPruned, 0);
      assert.equal(fs.readFileSync(f, 'utf8'), '{not json');
    });

    it('removes wizard progress when the project folder is gone but space is recorded (#127)', () => {
      fs.mkdirSync(fleetRoot, { recursive: true });
      const gone = path.join(tmp, 'projects', 'deleted-proj');
      const env = { ...process.env };
      const json = progressFilePath('retro-rpg-example', gone, env);
      const otherGone = path.join(tmp, 'projects', 'other-space');
      const otherJson = progressFilePath('retro-rpg-example', otherGone, env);
      fs.mkdirSync(path.dirname(json), { recursive: true });
      fs.writeFileSync(
        json,
        JSON.stringify({ recipeId: 'retro-rpg-example', projectDir: gone, space: 'proj', steps: {} })
      );
      fs.writeFileSync(json.replace(/\.json$/, '.log'), 'no space flag here\n');
      fs.writeFileSync(
        otherJson,
        JSON.stringify({ recipeId: 'retro-rpg-example', projectDir: otherGone, space: 'other', steps: {} })
      );
      fs.writeFileSync(otherJson.replace(/\.json$/, '.log'), 'other\n');

      const plan = leftovers.planLeftovers('proj', { sessions: [], fleetRoot, transcriptDirs: [] });
      assert.equal(plan.wizardProgress.length, 1);
      assert.deepEqual(plan.wizardProgress[0].files.sort(), [json, json.replace(/\.json$/, '.log')].sort());
      assert.equal(plan.projects.length, 0);

      leftovers.applyLeftovers(plan, []);
      assert.equal(fs.existsSync(json), false);
      assert.ok(fs.existsSync(otherJson), 'another space\'s progress stays');
    });

    it('legacy wizard progress: .log --space fallback when folder is gone (#127)', () => {
      fs.mkdirSync(fleetRoot, { recursive: true });
      const gone = path.join(tmp, 'projects', 'legacy-proj');
      const env = { ...process.env };
      const json = progressFilePath('quick-example', gone, env);
      const kept = path.join(tmp, 'projects', 'legacy-other');
      const keptJson = progressFilePath('quick-example', kept, env);
      fs.mkdirSync(path.dirname(json), { recursive: true });
      fs.writeFileSync(
        json,
        JSON.stringify({ recipeId: 'quick-example', projectDir: gone, steps: {} })
      );
      fs.writeFileSync(
        json.replace(/\.json$/, '.log'),
        '$ node "/bin/af.js" --space proj aflt init demo\n'
      );
      fs.writeFileSync(keptJson, JSON.stringify({ recipeId: 'quick-example', projectDir: kept, steps: {} }));
      fs.writeFileSync(
        keptJson.replace(/\.json$/, '.log'),
        '$ node "/bin/af.js" --space other aflt init demo\n'
      );

      const plan = leftovers.planLeftovers('proj', { sessions: [], fleetRoot, transcriptDirs: [] });
      assert.equal(plan.wizardProgress.length, 1);
      assert.equal(plan.wizardProgress[0].files[0], json);

      leftovers.applyLeftovers(plan, []);
      assert.equal(fs.existsSync(json), false);
      assert.ok(fs.existsSync(keptJson));
    });

    it('ambiguous legacy .log does not attach wizard progress to a space (#127)', () => {
      fs.mkdirSync(fleetRoot, { recursive: true });
      const gone = path.join(tmp, 'projects', 'ambig');
      const env = { ...process.env };
      const json = progressFilePath('quick-example', gone, env);
      fs.mkdirSync(path.dirname(json), { recursive: true });
      fs.writeFileSync(json, JSON.stringify({ recipeId: 'quick-example', projectDir: gone, steps: {} }));
      fs.writeFileSync(
        json.replace(/\.json$/, '.log'),
        '$ node "/bin/af.js" --space proj aflt init a\n$ node "/bin/af.js" --space other aflt init b\n'
      );

      const plan = leftovers.planLeftovers('proj', { sessions: [], fleetRoot, transcriptDirs: [] });
      assert.equal(plan.wizardProgress.length, 0);
      assert.ok(fs.existsSync(json));
    });

  });
});
