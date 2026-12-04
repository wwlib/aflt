'use strict';

/**
 * Copy message logs and task logs into the memory repo during `aflt memory sync`.
 * Each project gets dated markdown and JSONL under `<project>/_aflt/`.
 * Files are rewritten from the fleet logs, so a second sync does not duplicate
 * rows. Secrets are redacted with the same helper as other generated memory.
 *
 * Off unless config.json `memory.mirrorCoordination` is true (or top-level
 * `mirrorCoordination` true) or `AFLT_MEMORY_MIRROR=1`. `AFLT_MEMORY_MIRROR=0`
 * forces off.
 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const projectLib = require('./project');
const tasks = require('./tasks');
const { fleetDir, fleetDirFromEnv } = require('./util');

function mirrorEnabled(opts = {}) {
  const env = opts.env || process.env;
  const raw = env.AFLT_MEMORY_MIRROR;
  if (raw != null && String(raw).trim() !== '') {
    const v = String(raw).trim().toLowerCase();
    if (v === '0' || v === 'false' || v === 'off' || v === 'no') return false;
    if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true;
  }
  let data = opts.config;
  if (!data) {
    try {
      data = config.load();
    } catch (_) {
      data = {};
    }
  }
  if (!data || typeof data !== 'object') return false;
  if (data.mirrorCoordination === true) return true;
  if (data.memory && typeof data.memory === 'object' && data.memory.mirrorCoordination === true) {
    return true;
  }
  return false;
}

function fleetHome(opts = {}) {
  if (opts.home) return opts.home;
  if (opts.env && opts.env.AGENTFLEET_HOME) return fleetDirFromEnv(opts.env);
  return fleetDir();
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return [];
  }
  const out = [];
  for (const line of raw.split(/\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') out.push(row);
    } catch (_) {
      /* skip corrupt lines */
    }
  }
  return out;
}

function dayOf(ts) {
  const t = Date.parse(ts);
  if (!Number.isFinite(t)) return 'undated';
  return new Date(t).toISOString().slice(0, 10);
}

function canonicalProject(name) {
  if (name == null || String(name).trim() === '') return null;
  try {
    return projectLib.canonicalProjectName(String(name).trim());
  } catch (_) {
    return String(name).trim();
  }
}

function redactValue(value, redact) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, redact));
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = redactValue(value[key], redact);
    return out;
  }
  return value;
}

function oneLine(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

function indexSessions(sessions) {
  const byId = new Map();
  for (const s of sessions || []) {
    if (s && s.id) byId.set(String(s.id), s);
  }
  return byId;
}

function projectOfMessage(msg, byId) {
  const from = msg && msg.from ? byId.get(String(msg.from)) : null;
  if (from && from.project) return canonicalProject(from.project);
  const to = msg && msg.to ? byId.get(String(msg.to)) : null;
  if (to && to.project) return canonicalProject(to.project);
  return null;
}

function collect(sessions, opts = {}) {
  const home = fleetHome(opts);
  const byId = indexSessions(sessions);
  const messages = [];
  const msgDir = path.join(home, 'messages');
  if (fs.existsSync(msgDir)) {
    let names = [];
    try {
      names = fs.readdirSync(msgDir);
    } catch (_) {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      for (const row of readJsonl(path.join(msgDir, name))) {
        if (!row || row.kind !== 'msg') continue;
        const project = projectOfMessage(row, byId);
        if (!project) continue;
        messages.push({ project, day: dayOf(row.ts), row });
      }
    }
  }
  const taskRows = [];
  const taskDir = path.join(home, 'tasks');
  if (fs.existsSync(taskDir)) {
    let names = [];
    try {
      names = fs.readdirSync(taskDir);
    } catch (_) {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const scope = name.slice(0, -'.jsonl'.length);
      for (const row of readJsonl(path.join(taskDir, name))) {
        if (!row || row.kind !== 'task') continue;
        taskRows.push({ scope, day: dayOf(row.ts), row });
      }
    }
  }
  return { messages, taskRows };
}

function scopeMatchesProject(scope, project) {
  const name = canonicalProject(project);
  if (!name) return false;
  if (scope === tasks.scopeFromProject(name)) return true;
  try {
    return scope === tasks.normalizeScope(name);
  } catch (_) {
    return false;
  }
}

function sortRows(rows) {
  return rows.slice().sort((a, b) => {
    const ts = String(a.ts || '').localeCompare(String(b.ts || ''));
    if (ts) return ts;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

function messageMarkdown(project, day, records) {
  const lines = [
    `# Messages — ${project} — ${day}`,
    '',
    'Generated by `aflt memory sync`. Do not edit.',
    '',
  ];
  if (!records.length) lines.push('_No messages._', '');
  for (const r of records) {
    lines.push(
      `- \`${r.id || '-'}\` ${r.ts || ''} **${r.type || 'note'}** ${r.delivery || 'held'} from \`${r.from || '-'}\` to \`${r.to || '-'}\`${r.taskId ? ` task \`${r.taskId}\`` : ''}: ${oneLine(r.text)}`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function taskMarkdown(project, day, records) {
  const lines = [
    `# Tasks — ${project} — ${day}`,
    '',
    'Generated by `aflt memory sync`. Do not edit.',
    '',
  ];
  if (!records.length) lines.push('_No task events._', '');
  for (const r of records) {
    lines.push(
      `- \`${r.id || '-'}\` ${r.ts || ''} **${r.event || '-'}** status=${r.status || '-'} owner=${r.owner || '-'} ${oneLine(r.title || r.text || '')}`
    );
    if (r.body) lines.push(`  ${oneLine(r.body)}`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * Dated files for one project. Bodies are fully rendered (rewrite, not append).
 * @returns {{ rel: string, body: string }[]}
 */
function filesForProject(projectName, sessions, opts = {}) {
  if (!mirrorEnabled(opts)) return [];
  const project = canonicalProject(projectName);
  if (!project) return [];
  const redact = typeof opts.redactFn === 'function' ? opts.redactFn : (s) => String(s == null ? '' : s);
  const collected =
    opts.collected && typeof opts.collected === 'object'
      ? opts.collected
      : collect(sessions, opts);
  const { messages, taskRows } = collected;
  const msgByDay = new Map();
  for (const item of messages) {
    if (item.project !== project) continue;
    const redacted = redactValue(item.row, redact);
    if (!msgByDay.has(item.day)) msgByDay.set(item.day, []);
    msgByDay.get(item.day).push(redacted);
  }
  const taskByDay = new Map();
  for (const item of taskRows) {
    if (!scopeMatchesProject(item.scope, project)) continue;
    const redacted = redactValue(item.row, redact);
    if (!taskByDay.has(item.day)) taskByDay.set(item.day, []);
    taskByDay.get(item.day).push(redacted);
  }
  const label = redact(project);
  const files = [];
  for (const day of [...msgByDay.keys()].sort()) {
    const records = sortRows(msgByDay.get(day));
    const jsonl = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    files.push({ rel: path.join('messages', `${day}.jsonl`), body: jsonl });
    files.push({ rel: path.join('messages', `${day}.md`), body: messageMarkdown(label, day, records) });
  }
  for (const day of [...taskByDay.keys()].sort()) {
    const records = sortRows(taskByDay.get(day));
    const jsonl = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
    files.push({ rel: path.join('tasks', `${day}.jsonl`), body: jsonl });
    files.push({ rel: path.join('tasks', `${day}.md`), body: taskMarkdown(label, day, records) });
  }
  return files;
}

module.exports = {
  mirrorEnabled,
  collect,
  filesForProject,
  dayOf,
  redactValue,
};
