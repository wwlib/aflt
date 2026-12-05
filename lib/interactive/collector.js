'use strict';

const path = require('path');
const { Worker } = require('worker_threads');

/**
 * Host for background collectState runs (never blocks UI thread handlers).
 */
class SnapshotCollector {
  constructor(opts = {}) {
    this.opts = opts;
    this.worker = null;
    this.inFlight = false;
    this.queued = false;
    this.lastSnapshot = null;
    this.lastError = null;
    this.collectCount = 0;
    this.herdrFetchedAt = 0;
    this._seq = 0;
  }

  _workerPath() {
    return path.join(__dirname, 'collector-worker.js');
  }

  _ensureWorker() {
    if (this.worker) return;
    const libRoot = path.join(__dirname, '..');
    this.worker = new Worker(this._workerPath(), {
      workerData: {
        libRoot,
        env: { ...process.env, ...(this.opts.env || {}) },
        herdrIntervalMs: this.opts.herdrIntervalMs || 10000,
        herdrOpts: this.opts.herdrOpts || {},
      },
    });
    this.worker.on('message', (msg) => this._onMessage(msg));
    this.worker.on('error', (err) => {
      this.inFlight = false;
      this.lastError = String(err && err.message ? err.message : err);
      if (this.queued) {
        this.queued = false;
        this.requestCollect();
      }
    });
  }

  _onMessage(msg) {
    if (!msg) return;
    this.inFlight = false;
    if (msg.type === 'snapshot') {
      this.lastSnapshot = msg.state;
      this.lastError = null;
      this.collectCount += 1;
      if (msg.herdrFetchedAt) this.herdrFetchedAt = msg.herdrFetchedAt;
    } else if (msg.type === 'error') {
      this.lastError = msg.error;
    }
    if (this.queued) {
      this.queued = false;
      this.requestCollect();
    }
    if (typeof this.opts.onUpdate === 'function') {
      try {
        this.opts.onUpdate(this.lastSnapshot, this.lastError);
      } catch (_) {
        /* ignore */
      }
    }
  }

  requestCollect() {
    if (this.inFlight) {
      this.queued = true;
      return false;
    }
    this.inFlight = true;
    this._ensureWorker();
    const id = ++this._seq;
    this.worker.postMessage({ type: 'collect', id });
    return true;
  }

  terminate() {
    this.queued = false;
    this.inFlight = false;
    if (this.worker) {
      this.worker.terminate().catch(() => {});
      this.worker = null;
    }
  }
}

module.exports = {
  SnapshotCollector,
};