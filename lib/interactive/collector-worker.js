'use strict';

const { parentPort, workerData } = require('worker_threads');
const path = require('path');

const libRoot = workerData && workerData.libRoot ? workerData.libRoot : path.join(__dirname, '..');
if (workerData && workerData.env && typeof workerData.env === 'object') {
  for (const [k, v] of Object.entries(workerData.env)) {
    if (v != null) process.env[k] = String(v);
  }
}

let lastHerdrMs = 0;
let cachedHerdr = null;
const HERDR_INTERVAL_MS = workerData.herdrIntervalMs || 10000;
const spaceCache = new Map();

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'collect') return;
  const id = msg.id;
  try {
    const herdr = require(path.join(libRoot, 'herdr.js'));
    const orchestrate = require(path.join(libRoot, 'orchestrate.js'));
    const util = require(path.join(libRoot, 'util.js'));
    const now = Date.now();
    let herdrFetch = msg.herdrFetch;
    if (herdrFetch == null) {
      if (!cachedHerdr || now - lastHerdrMs >= HERDR_INTERVAL_MS) {
        cachedHerdr = herdr.fetchHerdrTerminals(workerData.herdrOpts || {});
        lastHerdrMs = now;
      }
      herdrFetch = cachedHerdr;
    }
    const { collectAllSpaces } = require(path.join(libRoot, 'interactive', 'live', 'spaces-snapshot.js'));
    const explicitHome = util.envNonEmpty(process.env, 'AGENTFLEET_HOME');
    const state = collectAllSpaces({
      extraHome: explicitHome ? util.fleetDirFromEnv(process.env) : null,
      herdrFetch,
      isAlive: orchestrate.defaultIsAlive,
      cache: spaceCache,
    });
    parentPort.postMessage({
      type: 'snapshot',
      id,
      state,
      herdrFetchedAt: lastHerdrMs,
    });
  } catch (err) {
    parentPort.postMessage({
      type: 'error',
      id,
      error: String(err && err.message ? err.message : err),
    });
  }
});
