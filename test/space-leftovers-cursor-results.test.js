'use strict';

/**
 * #116: zip & delete removes Cursor's empty folder for a folder inside the
 * space (e.g. ~/.cursor/projects/<…>-spaces-<space>-results), lists one that
 * has other files in it as kept, and never touches anyone else's.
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

function hasBin(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).status === 0;
}
const ZIP_SKIP = hasBin('zip') && hasBin('unzip') ? false : 'zip/unzip not on PATH';
const NO_HERDR = { ok: false, error: 'not in tests', terminals: [], checkedAt: '2026-12-12T00:00:00.000Z' };
const ENV_KEYS = ['HOME', 'AGENTFLEET_HOME', 'AGENTFLEET_CURSOR_HOME', 'AGENTFLEET_COPILOT_HOME', 'AFLT_MEMORY_REPO', 'AFLT_SPACE'];
const IDENTITY = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };

function trust(dir, workspacePath) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.workspace-trusted'),
    JSON.stringify({ trustedAt: '2026-12-13T22:53:49.237Z', workspacePath, trustMethod: 'cli-flag' }, null, 2)
  );
}

describe("Cursor folders for folders inside a deleted space (#116)", () => {
  let tmp;
  let spacesRoot;
  let cursorHome;
  let saved;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'af-results-'));
    spacesRoot = path.join(tmp, '.agentfleet', 'spaces');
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

  function build() {
    spaceLib.createSpace('proj', { spacesRoot });
    const home = path.join(spacesRoot, 'proj');
    const project = path.join(tmp, 'projects', 'proj');
    fs.mkdirSync(project, { recursive: true });
    registry.saveToHome(home, {
      version: 1,
      sessions: [{ id: 'proj-one', title: 'proj-one', cwd: project, project: 'proj', engine: 'cursor', status: 'done' }],
    });
    const projects = path.join(cursorHome, 'projects');
    const results = path.join(projects, 'tmp-agentfleet-spaces-proj-results');
    trust(results, path.join(home, 'results'));
    fs.mkdirSync(path.join(results, 'agent-transcripts'), { recursive: true });
    const plans = path.join(projects, 'tmp-agentfleet-spaces-proj-plans');
    trust(plans, path.join(home, 'plans'));
    fs.writeFileSync(path.join(plans, 'mcp-auth.json'), '{}\n');
    const sibling = path.join(projects, 'tmp-agentfleet-spaces-proj2-results');
    trust(sibling, path.join(spacesRoot, 'proj2', 'results'));
    const elsewhere = path.join(projects, 'tmp-projects-other');
    trust(elsewhere, path.join(tmp, 'projects', 'other'));
    return { home, results, plans, sibling, elsewhere };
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

  it('finds only folders whose trust note points inside the space, and says which are empty', () => {
    const w = build();
    const found = leftovers.spaceCursorFolders(cursorHome, w.home);
    assert.deepEqual(
      found.map((f) => [path.basename(f.dir), f.empty]),
      [
        ['tmp-agentfleet-spaces-proj-plans', false],
        ['tmp-agentfleet-spaces-proj-results', true],
      ]
    );
    assert.deepEqual(leftovers.spaceCursorFolders(path.join(tmp, 'nowhere'), w.home), []);
  });

  it('a symlink or any other file makes a folder "not empty"', () => {
    const w = build();
    fs.symlinkSync(path.join(tmp, 'projects'), path.join(w.results, 'link'));
    const found = leftovers.spaceCursorFolders(cursorHome, w.home);
    assert.equal(found.find((f) => f.dir === w.results).empty, false);
  });

  describe('retire', { skip: ZIP_SKIP }, () => {
    it('the dry run lists the empty one as removed and the other as kept, and changes nothing', () => {
      const w = build();
      const z = archiveSpace('proj', { spacesRoot, out: path.join(tmp, 'zips'), env: { ...process.env } });
      assert.equal(z.ok, true, z.error);
      const r = retireSpace('proj', retireOpts({ archive: z.zip }));
      assert.equal(r.ok, true, r.error);
      assert.ok(r.leftovers.removes.some((l) => l.includes(w.results) && /held only Cursor's \.workspace-trusted trust marker/.test(l) && !/empty/.test(l)), r.leftovers.removes.join('\n'));
      assert.ok(r.leftovers.keeps.some((l) => l.includes(w.plans) && /other files in it/.test(l)), r.leftovers.keeps.join('\n'));
      assert.ok(!r.leftovers.removes.concat(r.leftovers.keeps).some((l) => l.includes(w.sibling) || l.includes(w.elsewhere)));
      assert.ok(fs.existsSync(w.results));
    });

    it('applying removes the empty one and keeps the rest', () => {
      const w = build();
      const z = archiveSpace('proj', { spacesRoot, out: path.join(tmp, 'zips'), env: { ...process.env } });
      const r = retireSpace('proj', retireOpts({ archive: z.zip, apply: true }));
      assert.equal(r.ok, true, r.error);
      assert.equal(fs.existsSync(w.results), false, 'the empty results folder is gone');
      assert.deepEqual(r.leftovers.cleaned.cursorFoldersRemoved, [w.results]);
      assert.ok(fs.existsSync(path.join(w.plans, 'mcp-auth.json')), 'a folder with other files stays');
      assert.ok(fs.existsSync(w.sibling), 'another space with a longer name is not touched');
      assert.ok(fs.existsSync(w.elsewhere));
    });

    it('a file that appears after the plan keeps the folder', () => {
      const w = build();
      const plan = leftovers.planLeftovers('proj', { sessions: [], fleetRoot: path.dirname(spacesRoot), spacePath: w.home, cursorHome });
      fs.writeFileSync(path.join(w.results, 'late.txt'), 'x');
      const out = leftovers.applyLeftovers(plan, []);
      assert.deepEqual(out.cursorFoldersRemoved, []);
      assert.deepEqual(out.cursorFoldersKept, [w.results]);
      assert.ok(fs.existsSync(path.join(w.results, 'late.txt')));
    });
  });
});
