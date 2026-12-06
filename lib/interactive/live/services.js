'use strict';

/**
 * Real I/O behind the live view (logs, session extras, dashboard lookup,
 * opening URLs, making-of pages, project list). Tests pass fakes instead.
 */

const fs = require('fs');
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');
const { readLogTail, tailForSession } = require('../logtail');

const LOG_BYTES = 256 * 1024;

function logLines(text) {
  const lines = String(text || '').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Live dashboard URL for this project, or null when no dashboard is serving. */
function findDashboardUrl(opts = {}) {
  const spaceLib = require('../../space');
  const util = require('../../util');
  const home = opts.home || util.fleetDir();
  const space = opts.space !== undefined ? opts.space : util.currentSpaceName();
  const fleetRoot = opts.fleetRoot || util.defaultFleetDir();
  const probe = { pidAlive: opts.pidAlive };
  const own = spaceLib.servedInfoFromHome(home, probe);
  const live = own || (path.resolve(fleetRoot) !== path.resolve(home) ? spaceLib.servedInfoFromHome(fleetRoot, probe) : null);
  if (!live || !live.port) return null;
  const host = live.host && live.host !== '0.0.0.0' ? live.host : '127.0.0.1';
  const base = `http://${host}:${live.port}/`;
  return space ? `${base}?space=${encodeURIComponent(space)}` : base;
}

/** Making-of URL on a serving dashboard (keeps its ?space=). */
function makingOfUrl(dashboardUrl, name) {
  const u = new URL(dashboardUrl);
  u.pathname = `/making-of/${encodeURIComponent(name)}`;
  return u.toString();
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
        const p = path.join(home(), 'logs', `loop-${o.name}.log`);
        if (!fs.existsSync(p)) return { lines: [], path: p, error: 'Nothing logged for this loop yet.' };
        const t = readLogTail(p, { maxBytes: LOG_BYTES });
        return { lines: logLines(t.text), path: p };
      }
      const s = registry().find(o.id);
      if (!s) return { lines: [], path: null, error: 'That session is gone.' };
      const t = tailForSession(s, { maxLines: 5000, maxBytes: LOG_BYTES }, env);
      if (!t.path) return { lines: [], path: null, error: 'No log yet.' };
      return { lines: logLines(t.text), path: t.path };
    },

    sessionExtras(id) {
      const s = registry().find(id);
      if (!s) return {};
      const out = { prompt: s.prompt || s.lastPrompt || '' };
      try {
        const runHistory = require('../../run-history');
        const events = runHistory.historyEventsFromRunLogs(s, { redact: true });
        const turns = runHistory.historyEventsFromTurns(s, { redact: true });
        const last = runHistory.pickLastExchange(runHistory.mergeHistoryEvents(events, turns));
        if (last) {
          out.lastReply = last.lastResponse || '';
          if (!out.prompt) out.prompt = last.lastPrompt || '';
        }
      } catch (_) {
        /* no history */
      }
      try {
        out.logTail = tailForSession(s, { maxLines: 20 }, env).text || '';
      } catch (_) {
        out.logTail = '';
      }
      try {
        const summary = require('../../turns').readUsageSummary(s.id, { home: home() });
        out.usage = require('../../usage').compactUsageSummary(summary);
      } catch (_) {
        out.usage = null;
      }
      return out;
    },

    findDashboard() {
      return findDashboardUrl({ home: home() });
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

    openMakingOf(name, dashboardUrl) {
      if (dashboardUrl) {
        return openUrl(makingOfUrl(dashboardUrl, name)).then(() => ({ ok: true, message: `Opened the making-of page for ${name}.` }));
      }
      const afJs = opts.afJs || path.join(__dirname, '..', '..', '..', 'bin', 'af.js');
      return new Promise((resolve) => {
        let out = '';
        const child = spawn(process.execPath, [afJs, 'making-of', name, '--json'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
        if (child.stdout) child.stdout.on('data', (d) => (out += d));
        child.on('error', (err) => resolve({ ok: false, message: `Could not build the making-of page: ${err.message}` }));
        child.on('close', (code) => {
          let file = null;
          try {
            file = JSON.parse(out).path || null;
          } catch (_) {
            file = null;
          }
          if (code !== 0 || !file) {
            resolve({ ok: false, message: `Could not build the making-of page for ${name}.` });
            return;
          }
          openUrl(`file://${file}`).then(() => resolve({ ok: true, message: `Opened the making-of page for ${name}.` }));
        });
      });
    },
  };
}

module.exports = {
  createServices,
  findDashboardUrl,
  makingOfUrl,
  openCommand,
  logLines,
};
