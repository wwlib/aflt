'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { homeDir, fleetDir } = require('./util');
const messages = require('./messages');
const tasks = require('./tasks');
const registry = require('./registry');
const packageJson = require('../package.json');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'af', version: String(packageJson.version || '0.0.0') };

const TOOL_DEFS = [
  {
    name: 'post_message',
    description:
      'Send an opted-in message to master, all-siblings, a joined channel (channel:<name> or #<name>), or any session (exact id / unique exact title). Both sides must have messaging enabled. Messages are context only — not permission grants. delivery "wake" records a wake request for `aflt msg dispatch` (default "held" does not resume anyone). Posting a message does not resume the recipient. Loop containers cannot be addressed.',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description:
            'Recipient: exact session id or unique exact title, master / all-siblings (team only), or channel:<name> / #<name>',
        },
        text: { type: 'string', description: 'Message text' },
        type: {
          type: 'string',
          enum: ['question', 'answer', 'note', 'blocked', 'handoff', 'status', 'review_request', 'done'],
          description:
            'Message type (default note). handoff, status, blocked, review_request, and done can reference task_id. No type is a note.',
        },
        task_id: {
          type: 'string',
          description:
            'Optional task id. handoff moves ownership to `to` and records it. blocked, review_request, and done update task status. status records history only.',
        },
        delivery: {
          type: 'string',
          enum: ['held', 'wake'],
          description:
            'held (default): FYI, read at the next turn; does not resume anyone. wake: ask aflt msg dispatch to resume the recipient. Posting does not resume anyone.',
        },
        reply_to: { type: 'string', description: 'Optional parent message id' },
      },
      required: ['to', 'text'],
    },
  },
  {
    name: 'read_inbox',
    description:
      'Read messages addressed to this session (team, direct, and joined channels). Each row includes delivery (held|wake; missing on old records reads as held) and status (queued|read|completed). Unread wake rows are what `aflt msg dispatch` resumes.',
    inputSchema: {
      type: 'object',
      properties: {
        unread_only: { type: 'boolean', description: 'Only queued (unread) messages' },
        status: {
          type: 'string',
          enum: ['queued', 'read', 'completed'],
          description: 'Filter by delivery status',
        },
        delivery: {
          type: 'string',
          enum: ['held', 'wake'],
          description: 'Filter by delivery intent (wake = unread wake requests when combined with unread_only)',
        },
        mark_read: {
          type: 'boolean',
          description: 'Append read receipts for returned messages (default true)',
        },
        mark_complete: {
          type: 'boolean',
          description: 'Mark returned messages completed (implies read)',
        },
      },
    },
  },
  {
    name: 'list_team',
    description:
      'List this session\'s team (master + workers), including orchestration role, agentRole, and joined channels',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'task_add',
    description:
      'Add a shared task (append-only log under the fleet home). Status starts open, or claimed when owner is set. Does not resume anyone.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        scope: { type: 'string', description: 'Task log scope (default: this session project, else fleet)' },
        owner: { type: 'string', description: 'Session id to assign. Sets status claimed.' },
        links: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional links (paths, urls, ids)',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'task_list',
    description: 'List tasks folded from the append-only log. Optional scope, status, and owner filters.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string' },
        status: {
          type: 'string',
          enum: ['open', 'claimed', 'in_progress', 'blocked', 'review', 'done', 'canceled'],
        },
        owner: { type: 'string' },
      },
    },
  },
  {
    name: 'task_show',
    description: 'Show one task, including its history.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'task_update',
    description: 'Append an update event (title, body, status, owner, links). Refuses a done or canceled task.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        status: {
          type: 'string',
          enum: ['open', 'claimed', 'in_progress', 'blocked', 'review', 'done', 'canceled'],
        },
        owner: { type: 'string', description: 'Session id, or empty string to clear' },
        links: { type: 'array', items: { type: 'string' } },
      },
      required: ['id'],
    },
  },
  {
    name: 'task_claim',
    description: 'Claim a task for this session (status claimed). Pass force to take it from someone else.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        force: { type: 'boolean' },
      },
      required: ['id'],
    },
  },
  {
    name: 'task_done',
    description: 'Mark a task done.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
];

function logErr(...args) {
  try {
    process.stderr.write(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ') + '\n');
  } catch (_) {
    /* ignore */
  }
}

function writeMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function rpcResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function rpcError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message: String(message) } });
}

function toolErrorText(text) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(text) }],
  };
}

function toolOkText(text) {
  return {
    content: [{ type: 'text', text: String(text) }],
  };
}

function resolveCallerSession() {
  const id = messages.resolveEnvSessionId(process.env);
  if (!id) return { error: 'AGENTFLEET_SESSION / AGENTFLEET_ID not set; launch via aflt so identity is injected' };
  let session;
  try {
    session = registry.find(id);
  } catch (err) {
    return { error: err.message };
  }
  if (!session) return { error: `session not found for AGENTFLEET_SESSION/ID: ${id}` };
  return { session };
}

function toolsAvailable() {
  const { session, error } = resolveCallerSession();
  if (error || !session) return [];
  const eff = messages.isMessagingEnabled(session);
  if (!eff.enabled) return [];
  return TOOL_DEFS;
}

async function callPostMessage(args) {
  const { session, error } = resolveCallerSession();
  if (error) return toolErrorText(error);
  try {
    messages.assertEnabled(session);
  } catch (err) {
    return toolErrorText(err.message);
  }
  try {
    const result = messages.postMessage({
      fromSession: session,
      to: args && args.to,
      text: args && args.text,
      type: args && args.type,
      taskId: args && (args.task_id || args.taskId),
      delivery: args && args.delivery,
      replyTo: args && (args.reply_to || args.replyTo),
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    if (result.needsHuman && typeof result.needsHuman.then === 'function') {
      try {
        result.needsHuman = await result.needsHuman;
      } catch (err) {
        result.needsHuman = { error: err && err.message ? err.message : String(err) };
      }
    }
    return toolOkText(JSON.stringify(result, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callReadInbox(args) {
  const { session, error } = resolveCallerSession();
  if (error) return toolErrorText(error);
  try {
    messages.assertEnabled(session);
  } catch (err) {
    return toolErrorText(err.message);
  }
  const unreadOnly = Boolean(args && args.unread_only);
  const status =
    args && args.status != null && args.status !== '' ? String(args.status) : null;
  if (status && !messages.MSG_STATUSES.has(status)) {
    return toolErrorText('invalid status (want queued|read|completed)');
  }
  const delivery =
    args && args.delivery != null && args.delivery !== '' ? String(args.delivery) : null;
  if (delivery && !messages.DELIVERIES.has(delivery)) {
    return toolErrorText('invalid delivery (want held|wake)');
  }
  const markComplete = Boolean(args && args.mark_complete);
  const markRead = markComplete
    ? true
    : args && Object.prototype.hasOwnProperty.call(args, 'mark_read')
      ? Boolean(args.mark_read)
      : true;
  const inbox = messages.inboxForSession(session, { unreadOnly, status, delivery });
  if ((markRead || markComplete) && inbox.length) {
    messages.markMessages(
      inbox.map((m) => m.id),
      session.id,
      { complete: markComplete }
    );
    messages.refreshInboxStatuses(inbox, session.id);
  }
  return toolOkText(JSON.stringify({ messages: inbox }, null, 2));
}

function callListTeam() {
  const { session, error } = resolveCallerSession();
  if (error) return toolErrorText(error);
  try {
    messages.assertEnabled(session);
  } catch (err) {
    return toolErrorText(err.message);
  }
  const sessions = registry.list({ includeDone: true });
  let listing;
  try {
    listing = messages.teamListing(session, sessions);
  } catch (err) {
    return toolErrorText(err.message);
  }
  return toolOkText(JSON.stringify(listing, null, 2));
}

function taskToolSession() {
  const { session, error } = resolveCallerSession();
  if (error) return { error };
  try {
    messages.assertEnabled(session);
  } catch (err) {
    return { error: err.message };
  }
  return { session };
}

function resolveTaskOwnerRef(owner) {
  if (owner == null || owner === '' || owner === false) return null;
  const query = String(owner).trim();
  if (!query) return null;
  let session;
  try {
    session = registry.find(query);
  } catch (err) {
    throw err;
  }
  if (!session) {
    throw Object.assign(new Error(`session not found: ${query}`), { code: 'NO_SESSION' });
  }
  return session.id;
}

function callTaskAdd(args) {
  const { session, error } = taskToolSession();
  if (error) return toolErrorText(error);
  const a = args || {};
  try {
    const scope =
      a.scope != null && a.scope !== ''
        ? tasks.normalizeScope(a.scope)
        : tasks.scopeFromProject(session.project);
    const owner = Object.prototype.hasOwnProperty.call(a, 'owner')
      ? resolveTaskOwnerRef(a.owner)
      : null;
    const result = tasks.addTask({
      title: a.title,
      body: a.body,
      scope,
      owner,
      createdBy: session.id,
      links: a.links,
    });
    return toolOkText(JSON.stringify(result, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callTaskList(args) {
  const { error } = taskToolSession();
  if (error) return toolErrorText(error);
  const a = args || {};
  try {
    const owner =
      a.owner != null && a.owner !== '' ? resolveTaskOwnerRef(a.owner) : null;
    const list = tasks.listTasks({
      scope: a.scope,
      status: a.status,
      owner,
    });
    return toolOkText(JSON.stringify({ tasks: list }, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callTaskShow(args) {
  const { error } = taskToolSession();
  if (error) return toolErrorText(error);
  try {
    const task = tasks.findTask(args && args.id);
    return toolOkText(JSON.stringify({ task }, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callTaskUpdate(args) {
  const { session, error } = taskToolSession();
  if (error) return toolErrorText(error);
  const a = args || {};
  try {
    const patch = { by: session.id };
    if (a.title != null) patch.title = a.title;
    if (a.body != null) patch.body = a.body;
    if (a.status != null) patch.status = a.status;
    if (Object.prototype.hasOwnProperty.call(a, 'owner')) {
      patch.owner = resolveTaskOwnerRef(a.owner);
    }
    if (a.links != null) patch.links = a.links;
    const result = tasks.updateTask(a.id, patch, {
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    return toolOkText(JSON.stringify(result, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callTaskClaim(args) {
  const { session, error } = taskToolSession();
  if (error) return toolErrorText(error);
  try {
    const result = tasks.claimTask(args && args.id, session.id, { force: Boolean(args && args.force) });
    return toolOkText(JSON.stringify(result, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

function callTaskDone(args) {
  const { session, error } = taskToolSession();
  if (error) return toolErrorText(error);
  try {
    const result = tasks.doneTask(args && args.id, session.id, {
      sessions: registry.list({ includeDone: true, includeArchived: true }),
    });
    return toolOkText(JSON.stringify(result, null, 2));
  } catch (err) {
    return toolErrorText(err.message);
  }
}

async function handleToolsCall(params) {
  const name = params && params.name;
  const args = (params && params.arguments) || {};
  if (name === 'post_message') return callPostMessage(args);
  if (name === 'read_inbox') return callReadInbox(args);
  if (name === 'list_team') return callListTeam(args);
  if (name === 'task_add') return callTaskAdd(args);
  if (name === 'task_list') return callTaskList(args);
  if (name === 'task_show') return callTaskShow(args);
  if (name === 'task_update') return callTaskUpdate(args);
  if (name === 'task_claim') return callTaskClaim(args);
  if (name === 'task_done') return callTaskDone(args);
  return toolErrorText(`unknown tool: ${name}`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    const clientVersion = params && params.protocolVersion;
    rpcResult(id, {
      protocolVersion: clientVersion || PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') {
    // notification — no reply
    return;
  }
  if (method === 'ping') {
    rpcResult(id, {});
    return;
  }
  if (method === 'tools/list') {
    rpcResult(id, { tools: toolsAvailable() });
    return;
  }
  if (method === 'tools/call') {
    try {
      const result = await handleToolsCall(params || {});
      rpcResult(id, result);
    } catch (err) {
      rpcResult(id, toolErrorText(err.message || String(err)));
    }
    return;
  }
  if (id !== undefined) {
    rpcError(id, -32601, `Method not found: ${method}`);
  }
}

async function runServer() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    const trimmed = String(line || '').trim();
    if (!trimmed) continue;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      logErr('mcp: invalid JSON:', err.message);
      continue;
    }
    if (!msg || typeof msg !== 'object') continue;
    // Notifications have no id; requests have id.
    if (msg.method) {
      try {
        await handleRequest(msg);
      } catch (err) {
        logErr('mcp: handler error:', err.message || err);
        if (msg.id !== undefined) rpcError(msg.id, -32603, err.message || String(err));
      }
    }
  }
}

function mcpConfigPath(engine, env = process.env) {
  const home = env.HOME || homeDir();
  if (engine === 'copilot') return path.join(home, '.copilot', 'mcp-config.json');
  if (engine === 'cursor') return path.join(home, '.cursor', 'mcp.json');
  throw new Error(`unknown engine: ${engine} (want copilot|cursor)`);
}

function afJsPath({ afPath } = {}) {
  return afPath || path.resolve(__dirname, '..', 'bin', 'af.js');
}

/**
 * Marker aflt sets next to every AGENTFLEET_HOME it sets. Forwarded to the MCP
 * child but not required by `afEntryHasCursorEnvMapping`, so entries written
 * before the marker existed stay valid.
 */
const HOME_INTERNAL_MARKER = require('./home-internal').HOME_INTERNAL_MARKER;

/** Keys Cursor must forward into the af MCP child via mcp.json interpolation. */
const CURSOR_MCP_ENV_KEYS = [
  'AGENTFLEET_SESSION',
  'AGENTFLEET_ID',
  'AGENTFLEET_MASTER',
  'AGENTFLEET_PARENT',
  'AGENTFLEET_HOME',
];

/**
 * Cursor does not pass its process env to MCP stdio servers. mcp.json `env`
 * values like `${env:AGENTFLEET_SESSION}` are interpolated from cursor-agent's
 * environment at load time (verified live).
 */
function cursorEnvInterpolation() {
  const env = {};
  for (const k of [...CURSOR_MCP_ENV_KEYS, HOME_INTERNAL_MARKER]) {
    env[k] = `\${env:${k}}`;
  }
  return env;
}

function afEntryHasCursorEnvMapping(entry) {
  if (!entry || !entry.env || typeof entry.env !== 'object') return false;
  for (const k of CURSOR_MCP_ENV_KEYS) {
    const v = entry.env[k];
    if (typeof v !== 'string' || !v.includes(`\${env:${k}}`)) return false;
  }
  return true;
}

function buildAfServerEntry(engine, { nodePath, afPath, env } = {}) {
  const command = nodePath || process.execPath;
  const script = afJsPath({ afPath });
  const entry = {
    command,
    args: [script, 'mcp'],
  };
  if (engine === 'copilot') {
    entry.type = 'local';
    entry.tools = ['*'];
  }
  if (engine === 'cursor') {
    // Always emit interpolation block so cursor-agent can forward identity.
    entry.env = cursorEnvInterpolation();
  } else if (env && typeof env === 'object') {
    const cleaned = {};
    for (const [k, v] of Object.entries(env)) {
      if (v == null || v === '') continue;
      cleaned[k] = String(v);
    }
    if (Object.keys(cleaned).length) entry.env = cleaned;
  }
  return entry;
}

function buildInstallSnippet(engine, opts = {}) {
  return { mcpServers: { af: buildAfServerEntry(engine, opts) } };
}

/**
 * Env for an af MCP child so identity / home are explicit (also inherited from
 * af-launched engines that already set AGENTFLEET_*).
 */
function sessionMcpEnv(session, env = process.env) {
  const { envNonEmpty } = require('./util');
  return require('./home-internal').markInternalHome(
    messages.sessionIdentityEnv(session, {
      AGENTFLEET_HOME: envNonEmpty(env, 'AGENTFLEET_HOME') || fleetDir(),
    })
  );
}

/**
 * Copilot per-run MCP wiring (never writes ~/.copilot). Empty when messaging off.
 */
function copilotMcpLaunchArgs(session, opts = {}) {
  if (!session || !messages.isMessagingEnabled(session).enabled) return [];
  const entry = buildAfServerEntry('copilot', {
    nodePath: opts.nodePath,
    afPath: opts.afPath,
    env: sessionMcpEnv(session, opts.env),
  });
  const config = { mcpServers: { af: entry } };
  return ['--additional-mcp-config', JSON.stringify(config), '--allow-tool=af'];
}

function readMcpServersFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    return data.mcpServers && typeof data.mcpServers === 'object' ? data.mcpServers : null;
  } catch (_) {
    return null;
  }
}

/**
 * First project-then-user Cursor mcp.json that defines `af`.
 * @returns {{ path: string, entry: object }|null}
 */
function findCursorAfEntry(cwd, env = process.env) {
  const candidates = [];
  if (cwd) candidates.push(path.join(path.resolve(String(cwd)), '.cursor', 'mcp.json'));
  const home = (env && env.HOME) || homeDir();
  candidates.push(path.join(home, '.cursor', 'mcp.json'));
  for (const p of candidates) {
    const servers = readMcpServersFile(p);
    if (servers && servers.af) return { path: p, entry: servers.af };
  }
  return null;
}

/** True when project or user Cursor mcp.json defines an `af` server. */
function cursorHasAfMcp(cwd, env = process.env) {
  return Boolean(findCursorAfEntry(cwd, env));
}

/** True when the af entry has full `${env:…}` identity mapping. */
function cursorHasAfMcpEnvMapping(cwd, env = process.env) {
  const hit = findCursorAfEntry(cwd, env);
  return hit ? afEntryHasCursorEnvMapping(hit.entry) : false;
}

/** Process-local: warn at most once per af process about missing cursor env mapping. */
let warnedCursorMcpEnv = false;

function warnCursorMcpEnvIfNeeded(session, env = process.env) {
  if (warnedCursorMcpEnv) return false;
  if (!session || !messages.isMessagingEnabled(session).enabled) return false;
  const hit = findCursorAfEntry(session.cwd, env);
  if (!hit) return false;
  if (afEntryHasCursorEnvMapping(hit.entry)) return false;
  warnedCursorMcpEnv = true;
  try {
    process.stderr.write(
      'aflt: cursor mcp.json af entry missing env "${env:…}" mapping ' +
        `(${hit.path}); re-run aflt mcp install --engine cursor --project\n`
    );
  } catch (_) {
    /* ignore */
  }
  return true;
}

/**
 * Cursor: `--approve-mcps` when messaging is enabled and an af server is
 * present in project or user mcp.json. Cursor has no per-run MCP inject flag.
 * Warns once if the af entry lacks `${env:…}` identity mapping.
 */
function cursorMcpLaunchArgs(session, opts = {}) {
  if (!session || !messages.isMessagingEnabled(session).enabled) return [];
  const env = opts.env || process.env;
  if (!cursorHasAfMcp(session.cwd, env)) return [];
  warnCursorMcpEnvIfNeeded(session, env);
  return ['--approve-mcps'];
}

/** Doctor/info summary for messaging-enabled sessions. */
function doctorMcpWiring(sessions, env = process.env) {
  const list = Array.isArray(sessions) ? sessions : [];
  const enabled = list.filter((s) => messages.isMessagingEnabled(s).enabled);
  if (enabled.length === 0) return null;
  const copilotSessions = enabled.filter((s) => (s.engine || 'cursor') === 'copilot');
  const cursorSessions = enabled.filter((s) => (s.engine || 'cursor') === 'cursor');
  const cursorPresent = cursorSessions.filter((s) => cursorHasAfMcp(s.cwd, env));
  const cursorWired = cursorSessions.filter((s) => cursorHasAfMcpEnvMapping(s.cwd, env));
  const missingEnv = cursorPresent.length - cursorWired.length;
  let detail;
  if (cursorSessions.length === 0) {
    detail = 'no messaging-enabled cursor sessions';
  } else if (cursorWired.length === cursorSessions.length) {
    detail = `af in project/user mcp.json with \${env:…} mapping; --approve-mcps on launch (${cursorWired.length}/${cursorSessions.length})`;
  } else if (missingEnv > 0) {
    detail = `${missingEnv} cursor session(s) have aflt mcp without \${env:…} mapping — re-run: aflt mcp install --engine cursor --project`;
  } else {
    detail = `${cursorPresent.length}/${cursorSessions.length} have af in mcp.json — run: aflt mcp install --engine cursor --project`;
  }
  return {
    enabledCount: enabled.length,
    copilot: {
      sessions: copilotSessions.length,
      detail:
        'per-run --additional-mcp-config + --allow-tool=af (no ~/.copilot write)',
    },
    cursor: {
      sessions: cursorSessions.length,
      present: cursorPresent.length,
      wired: cursorWired.length,
      ok: cursorSessions.length === 0 || cursorWired.length === cursorSessions.length,
      detail,
    },
  };
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.mcp.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function backupPath(filePath) {
  const compact = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  let candidate = `${filePath}.bak-${compact}`;
  let n = 2;
  while (fs.existsSync(candidate)) {
    candidate = `${filePath}.bak-${compact}-${n}`;
    n++;
  }
  return candidate;
}

function installMcp({
  engine,
  write = false,
  dryRun = false,
  project = false,
  cwd = null,
  nodePath,
  afPath,
  env,
} = {}) {
  const eng = String(engine || '').trim();
  if (eng !== 'copilot' && eng !== 'cursor') {
    throw new Error(`--engine must be copilot or cursor (got ${engine})`);
  }
  if (project && eng !== 'cursor') {
    throw new Error('--project is only supported for --engine cursor');
  }
  let filePath;
  if (project) {
    const base = path.resolve(cwd || process.cwd());
    filePath = path.join(base, '.cursor', 'mcp.json');
  } else {
    filePath = mcpConfigPath(eng, env || process.env);
  }
  const snippet = buildInstallSnippet(eng, { nodePath, afPath });
  // --project always intends to write the project file; --write for user home.
  const doWrite = project ? !dryRun : Boolean(write) && !dryRun;
  if (!doWrite) {
    return {
      ok: true,
      dryRun: Boolean(dryRun) || !write,
      path: filePath,
      snippet,
      wrote: false,
      project: Boolean(project),
    };
  }
  let existing = { mcpServers: {} };
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.trim()) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') existing = parsed;
      }
    } catch (err) {
      throw new Error(`could not parse existing MCP config at ${filePath}: ${err.message}`);
    }
  }
  if (!existing.mcpServers || typeof existing.mcpServers !== 'object') {
    existing.mcpServers = {};
  }
  const bak = fs.existsSync(filePath) ? backupPath(filePath) : null;
  if (bak) fs.copyFileSync(filePath, bak);
  existing.mcpServers.af = snippet.mcpServers.af;
  atomicWriteJson(filePath, existing);
  return {
    ok: true,
    path: filePath,
    snippet,
    wrote: true,
    backup: bak,
    project: Boolean(project),
  };
}

module.exports = {
  PROTOCOL_VERSION,
  SERVER_INFO,
  TOOL_DEFS,
  CURSOR_MCP_ENV_KEYS,
  runServer,
  handleRequest,
  mcpConfigPath,
  afJsPath,
  cursorEnvInterpolation,
  afEntryHasCursorEnvMapping,
  buildAfServerEntry,
  buildInstallSnippet,
  sessionMcpEnv,
  copilotMcpLaunchArgs,
  findCursorAfEntry,
  cursorHasAfMcp,
  cursorHasAfMcpEnvMapping,
  warnCursorMcpEnvIfNeeded,
  cursorMcpLaunchArgs,
  doctorMcpWiring,
  installMcp,
};
