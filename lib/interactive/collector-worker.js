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

parentPort.on('message', (msg) => {
  if (!msg || msg.type !== 'collect') return;
  const id = msg.id;
  try {
    const snapshot = require(path.join(libRoot, 'fleet-snapshot.js'));
    const herdr = require(path.join(libRoot, 'herdr.js'));
    const orchestrate = require(path.join(libRoot, 'orchestrate.js'));
    const now = Date.now();
    let herdrFetch = msg.herdrFetch;
    if (herdrFetch == null) {
      if (!cachedHerdr || now - lastHerdrMs >= HERDR_INTERVAL_MS) {
        cachedHerdr = herdr.fetchHerdrTerminals(workerData.herdrOpts || {});
        lastHerdrMs = now;
      }
      herdrFetch = cachedHerdr;
    }
    const { attachLoopDetails } = require(path.join(libRoot, 'interactive', 'live', 'snapshot.js'));
    const state = attachLoopDetails(
      snapshot.collectState({
        env: process.env,
        captureTurns: false,
        captureCompletions: false,
        herdrFetch,
        isAlive: orchestrate.defaultIsAlive,
      }),
      require(path.join(libRoot, 'loop.js'))
    );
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