'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

/**
 * @param {string} version semver without v prefix
 */
function versionTag(version) {
  return `v${version}`;
}

/**
 * @param {string} version
 */
function escapeVersionForRegex(version) {
  return version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extract the changelog body for a released version (no heading).
 * @param {string} markdown full CHANGELOG.md
 * @param {string} version e.g. 0.1.2
 * @returns {string | null}
 */
function extractChangelogSection(markdown, version) {
  const escaped = escapeVersionForRegex(version);
  const headerRe = new RegExp(`^##\\s+${escaped}(?:\\s+\\([^)]+\\))?\\s*$`, 'm');
  const match = headerRe.exec(markdown);
  if (!match) return null;
  const start = match.index + match[0].length;
  const rest = markdown.slice(start);
  const nextHeading = rest.search(/^##\s+/m);
  const body = (nextHeading === -1 ? rest : rest.slice(0, nextHeading)).trim();
  return body || null;
}

/**
 * @param {string} ref tag name
 * @param {{ spawnImpl?: typeof spawnSync, cwd?: string }} [opts]
 * @returns {boolean}
 */
function remoteTagExists(ref, opts = {}) {
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const cwd = opts.cwd ?? ROOT;
  const r = spawnImpl('git', ['ls-remote', '--tags', 'origin', ref], {
    cwd,
    encoding: 'utf8',
  });
  const code = r.status ?? 1;
  if (code !== 0) {
    const err = new Error(`git ls-remote exited ${code}`);
    err.exitCode = code;
    throw err;
  }
  const out = (r.stdout || '').trim();
  return out.length > 0;
}

/**
 * @param {{
 *   version: string,
 *   root?: string,
 *   spawnImpl?: typeof spawnSync,
 *   remoteTagExistsFn?: typeof remoteTagExists,
 * }} opts
 * @returns {Promise<{ action: 'created' | 'skip-tag-exists', tag: string, version: string }>}
 */
async function releaseTagAndGithub(opts) {
  const root = opts.root ?? ROOT;
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const tagExists = opts.remoteTagExistsFn ?? remoteTagExists;
  const version = opts.version;
  if (!version) {
    throw new Error('version is required');
  }
  const tag = versionTag(version);
  const changelogPath = path.join(root, 'CHANGELOG.md');
  const changelog = fs.readFileSync(changelogPath, 'utf8');
  const notes = extractChangelogSection(changelog, version);

  if (await tagExists(tag, { spawnImpl, cwd: root })) {
    console.log(`release-tag: skip — tag ${tag} already exists on origin`);
    return { action: 'skip-tag-exists', tag, version };
  }

  const tagLocal = spawnImpl('git', ['tag', tag], { cwd: root, encoding: 'utf8' });
  const tagCode = tagLocal.status ?? 1;
  if (tagCode !== 0) {
    const err = new Error(`git tag ${tag} exited ${tagCode}`);
    err.exitCode = tagCode;
    throw err;
  }

  const push = spawnImpl('git', ['push', 'origin', tag], { cwd: root, encoding: 'utf8' });
  const pushCode = push.status ?? 1;
  if (pushCode !== 0) {
    const err = new Error(`git push origin ${tag} exited ${pushCode}`);
    err.exitCode = pushCode;
    throw err;
  }

  const ghArgs = ['release', 'create', tag, '--title', tag, '--latest'];
  if (notes) {
    const notesFile = path.join(root, '.release-notes.md');
    fs.writeFileSync(notesFile, `${notes}\n`);
    ghArgs.push('--notes-file', notesFile);
  } else {
    console.warn(`release-tag: no CHANGELOG section for ${version}; using generated notes`);
    ghArgs.push('--generate-notes');
  }

  const gh = spawnImpl('gh', ghArgs, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env },
    stdio: 'inherit',
  });
  const ghCode = gh.status ?? 1;
  if (ghCode !== 0) {
    const err = new Error(`gh release create exited ${ghCode}`);
    err.exitCode = ghCode;
    throw err;
  }

  console.log(`release-tag: created GitHub release ${tag} (marked Latest)`);
  return { action: 'created', tag, version };
}

async function main() {
  const version = process.env.VERSION;
  if (!version) {
    console.error('VERSION env var is required (semver without v prefix)');
    process.exit(1);
  }
  try {
    await releaseTagAndGithub({ version });
    process.exit(0);
  } catch (err) {
    console.error(err.message || err);
    process.exit(err.exitCode ?? 1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  versionTag,
  extractChangelogSection,
  remoteTagExists,
  releaseTagAndGithub,
};