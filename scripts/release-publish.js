'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeReleaseStepOutputs } = require('./release-github-output.js');

const ROOT = path.join(__dirname, '..');

function readPackageJson(root = ROOT) {
  const raw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
  return JSON.parse(raw);
}

/** @param {string} name scoped or unscoped package name */
function versionPublishedUrl(name, version) {
  const encodedName = encodeURIComponent(name).replace(/^%40/, '@');
  return `https://registry.npmjs.org/${encodedName}/${version}`;
}

/**
 * @param {string} name
 * @param {string} version
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<boolean>}
 */
async function isVersionOnRegistry(name, version, fetchImpl = globalThis.fetch) {
  const url = versionPublishedUrl(name, version);
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/vnd.npm.install-v1+json' },
    });
  } catch (err) {
    const e = new Error(`registry check failed: ${err.message}`);
    e.cause = err;
    throw e;
  }
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  const snippet = await res.text().catch(() => '');
  throw new Error(
    `registry check failed: HTTP ${res.status}${snippet ? ` ${snippet.slice(0, 200)}` : ''}`
  );
}

/**
 * @param {{ root?: string, fetchImpl?: typeof fetch, spawnImpl?: typeof spawnSync }} [opts]
 */
async function releasePublish(opts = {}) {
  const root = opts.root ?? ROOT;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const spawnImpl = opts.spawnImpl ?? spawnSync;
  const pkg = readPackageJson(root);
  const { name, version } = pkg;
  if (!name || !version) {
    throw new Error('package.json must include name and version');
  }

  const onRegistry = await isVersionOnRegistry(name, version, fetchImpl);
  if (onRegistry) {
    console.log(`release: skip npm publish — ${name}@${version} is already on the registry`);
    return { action: 'skip', name, version };
  }

  console.log(`release: publishing ${name}@${version} to npm`);
  const r = spawnImpl('npm', ['publish', '--provenance', '--access', 'public'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  const code = r.status ?? 1;
  if (code !== 0) {
    const err = new Error(`npm publish exited ${code}`);
    err.exitCode = code;
    throw err;
  }
  return { action: 'publish', name, version };
}

async function main() {
  try {
    const result = await releasePublish();
    writeReleaseStepOutputs(result);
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
  readPackageJson,
  versionPublishedUrl,
  isVersionOnRegistry,
  releasePublish,
};