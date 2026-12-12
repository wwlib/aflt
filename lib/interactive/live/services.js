'use strict';

/**
 * Real I/O behind the live view (logs, session extras, dashboard lookup,
 * opening URLs, making-of pages, project list). Tests pass fakes instead.
 * Loop and session calls take the row's ref ({ name|id, space, home }) and
 * read that project's home.
 */

const fs = require('fs');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { readLogTail, tailForSession } = require('../logtail');

const LOG_BYTES = 256 * 1024;
const MAKING_OF_TIMEOUT_MS = 60 * 1000;

function logLines(text) {
  const lines = String(text || '').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * URL of the dashboard that is serving, or null when none is. The dashboard
 * shows every project; `opts.space` adds `?space=` for one of them.
 */
function findDashboardUrl(opts = {}) {
  const spaceLib = require('../../space');
  const util = require('../../util');
  const home = opts.home || util.fleetDir();
  const space = opts.space || null;
  const fleetRoot = opts.fleetRoot || util.defaultFleetDir();
  const probe = { pidAlive: opts.pidAlive };
  const own = spaceLib.servedInfoFromHome(home, probe);
  const live = own || (path.resolve(fleetRoot) !== path.resolve(home) ? spaceLib.servedInfoFromHome(fleetRoot, probe) : null);
  if (!live || !live.port) return null;
  const host = live.host && live.host !== '0.0.0.0' ? live.host : '127.0.0.1';
  const base = `http://${host}:${live.port}/`;
  return space ? `${base}?space=${encodeURIComponent(space)}` : base;
}

/** The dashboard URL for one project (`?space=<space>`), or the URL unchanged without one. */
function withSpace(url, space) {
  if (!url || !space) return url;
  const u = new URL(url);
  u.searchParams.set('space', space);
  return u.toString();
}

/** Making-of URL on a serving dashboard (keeps or sets its ?space=). */
function makingOfUrl(dashboardUrl, name, space = null) {
  const u = new URL(withSpace(dashboardUrl, space));
  u.pathname = `/making-of/${encodeURIComponent(name)}`;
  return u.toString();
}

function refOf(ref, key) {
  return typeof ref === 'string' ? { [key]: ref } : ref || {};
}

function openCommand(platform = process.platform) {
  if (platform === 'darwin') return { cmd: 'open', args: [] };
  if (platform === 'win32') return { cmd: 'cmd', args: ['/c', 'start', ''] };
  return { cmd: 'xdg-open', args: [] };
}

/**
 * @param {{ env?: object, home?: string, spawn?: Function, afJs?: string,
 *   platform?: string, registry?: object }} [opts]
 */
function createServices(opts = {}) {
  const env = opts.env || process.env;
  const spawn = opts.spawn || nodeSpawn;
  const home = () => opts.home || require('../../util').fleetDirFromEnv(env);
  const registry = () => opts.registry || require('../../registry');
  const homeOf = (r) =>
    r.home || (r.space ? require('../../util').spaceHomeDir(r.space) : home());
  const envFor = (h) => require('../../home-internal').internalHomeEnv(env, h);
  function findSession(r) {
    const h = homeOf(r);
    const reg = registry();
    if (typeof reg.findExactFromHome === 'function') return reg.findExactFromHome(h, r.id);
    return reg.find(r.id);
  }

  function openUrl(url) {
    const { cmd, args } = openCommand(opts.platform);
    const child = spawn(cmd, [...args, url], { detached: true, stdio: 'ignore' });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
    return Promise.resolve({ ok: true });
  }

  return {
    readLog(o) {
      if (o.target === 'loop') {
        const r = { name: o.name, ...(o.ref || {}) };
        const p = path.join(homeOf(r), 'logs', `loop-${r.name}.log`);
        if (!fs.existsSync(p)) return { lines: [], path: p, error: 'Nothing logged for this loop yet.' };
        const t = readLogTail(p, { maxBytes: LOG_BYTES });
        return { lines: logLines(t.text), path: p };
      }
      const r = { id: o.id, ...(o.ref || {}) };
      const s = findSession(r);
      if (!s) return { lines: [], path: null, error: 'That session is gone.' };
      const t = tailForSession(s, { maxLines: 5000, maxBytes: LOG_BYTES }, envFor(homeOf(r)));
      if (!t.path) return { lines: [], path: null, error: 'No log yet.' };
      return { lines: logLines(t.text), path: t.path };
    },

    sessionExtras(ref) {
      const r = refOf(ref, 'id');
      const h = homeOf(r);
      const s = findSession(r);
      if (!s) return {};
      const out = { prompt: s.prompt || s.lastPrompt || '' };
      try {
        const runHistory = require('../../run-history');
        const events = runHistory.historyEventsFromRunLogs(s, { redact: true, env: envFor(h), home: h });
        const turns = runHistory.historyEventsFromTurns(s, { redact: true, env: envFor(h), home: h });
        const last = runHistory.pickLastExchange(runHistory.mergeHistoryEvents(events, turns));
        if (last) {
          out.lastReply = last.lastResponse || '';
          if (!out.prompt) out.prompt = last.lastPrompt || '';
        }
      } catch (_) {
        /* no history */
      }
      try {
        out.logTail = tailForSession(s, { maxLines: 20 }, envFor(h)).text || '';
      } catch (_) {
        out.logTail = '';
      }
      try {
        const summary = require('../../turns').readUsageSummary(s.id, { home: h });
        out.usage = require('../../usage').compactUsageSummary(summary);
      } catch (_) {
        out.usage = null;
      }
      return out;
    },

    findDashboard() {
      return findDashboardUrl({ home: home() });
    },

    ensureDashboard(o = {}) {
      return require('../../dashboard-launch').ensureDashboard({ space: o.space || null, env, spawn: opts.spawn, afJs: opts.afJs });
    },

    listProjects() {
      return require('../../space')
        .listNamedSpaceDirs()
        .map((r) => r.name)
        .filter(Boolean);
    },

    listModels(engine) {
      return require('../../engine-models').listModels(engine, { env });
    },

    openUrl,

    openMakingOf(ref, dashboardUrl) {
      const r = refOf(ref, 'name');
      const name = r.name;
      if (dashboardUrl) {
        return openUrl(makingOfUrl(dashboardUrl, name, r.space)).then(() => ({ ok: true, message: `Opened the making-of page for ${name}.` }));
      }
      const afJs = opts.afJs || path.join(__dirname, '..', '..', '..', 'bin', 'af.js');
      const argv = [afJs, ...(r.space ? ['--space', r.space] : []), 'making-of', name, '--json'];
      const childEnv = r.space ? env : envFor(homeOf(r));
      return new Promise((resolve) => {
        let out = '';
        let settled = false;
        const finish = (r) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(r);
        };
        const child = spawn(process.execPath, argv, { env: childEnv, stdio: ['ignore', 'pipe', 'ignore'] });
        // Building the page can wait on git; never leave the view on "Working…" for good.
        const timer = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch (_) {
            /* already gone */
          }
          finish({ ok: false, message: 'Building the making-of page took too long, so it was stopped.' });
        }, opts.makingOfTimeoutMs || MAKING_OF_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();
        if (child.stdout) child.stdout.on('data', (d) => (out += d));
        child.on('error', (err) => finish({ ok: false, message: `Could not build the making-of page: ${err.message}` }));
        child.on('close', (code) => {
          let file = null;
          try {
            file = JSON.parse(out).path || null;
          } catch (_) {
            file = null;
          }
          if (code !== 0 || !file) {
            finish({ ok: false, message: `Could not build the making-of page for ${name}.` });
            return;
          }
          openUrl(`file://${file}`).then(() => finish({ ok: true, message: `Opened the making-of page for ${name}.` }));
        });
      });
    },
  };
}

module.exports = {
  createServices,
  findDashboardUrl,
  makingOfUrl,
  withSpace,
  openCommand,
  logLines,
};
