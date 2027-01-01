'use strict';

const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const cursor = require('./cursor');
const copilot = require('./copilot');
const opencode = require('./opencode');
const runlib = require('./run');
const registry = require('./registry');
const loopContainer = require('./loop-container');
const permissions = require('./permissions');
const agentDocs = require('./agent-docs');
const notify = require('./notify');
const { nowIso } = require('./util');

class HeadlessRunError extends Error {
  constructor(message) {
    super(message);
    this.code = 'AFLT_FAIL';
  }
}

function fail(msg) {
  throw new HeadlessRunError(msg);
}

function resolveHeadlessOutputFormats(engineName, outputFormat, opts = {}) {
  const userFormat = outputFormat || 'text';
  const explicit = Boolean(opts.outputFormatExplicit);
  let engineFormat = userFormat;
  let presentAsText = false;
  if (engineName === 'cursor' && !explicit && (userFormat === 'text' || !userFormat)) {
    engineFormat = 'json';
    presentAsText = true;
  } else if (engineName === 'opencode' && !explicit && (userFormat === 'text' || !userFormat)) {
    // Prefer json stream so step_finish tokens are available; present text.
    engineFormat = 'json';
    presentAsText = true;
  } else if (engineName === 'copilot' && !explicit && (userFormat === 'text' || !userFormat)) {
    // Copilot tokens live in events.jsonl; keep text for user-facing stdout.
    engineFormat = 'text';
    presentAsText = false;
  }
  if (userFormat === 'json' || userFormat === 'stream-json') {
    presentAsText = false;
    engineFormat = userFormat;
  }
  return { userFormat, engineFormat, presentAsText, explicit };
}

async function executeHeadlessRun(session, opts = {}) {
  const {
    prompt,
    mode = null,
    force = false,
    outputFormat = 'text',
    trust = true,
    timeoutSec = 0,
    silent = true,
    env = null,
    quietCopilotHints = false,
    trackRun = true,
  } = opts;

  if (loopContainer.isLoopContainer(session)) fail(loopContainer.containerMessage(session));
  const engineName = session.engine || 'cursor';
  if (mode && engineName === 'copilot') {
    fail('--mode ask|plan is a Cursor flag; Copilot has no equivalent here');
  }
  if (mode && engineName === 'opencode') {
    fail('--mode ask|plan is a Cursor flag; OpenCode has no equivalent here');
  }

  const formats = resolveHeadlessOutputFormats(engineName, outputFormat, {
    outputFormatExplicit: Boolean(opts.outputFormatExplicit),
  });
  const engineOutputFormat = formats.engineFormat;

  const prepared = agentDocs.prepareLaunch(session, {
    prompt,
    extraEnv: {},
    requestReason: 'aflt-run',
  });
  for (const w of prepared.warnings) {
    try {
      process.stderr.write(`WARNING: ${w}\n`);
    } catch (_) {
      /* ignore */
    }
  }
  const effectivePrompt = prepared.prompt != null ? prepared.prompt : prompt;

  let bin;
  let argvRun;
  if (engineName === 'cursor') {
    bin = cursor.resolveCursorBin();
    argvRun = cursor.buildPrintArgs(session, {
      prompt: effectivePrompt,
      mode,
      force,
      outputFormat: engineOutputFormat,
      trust,
      env: env || process.env,
    });
  } else if (engineName === 'copilot') {
    bin = copilot.resolveCopilotBin();
    argvRun = copilot.buildPrintArgs(session, {
      prompt: effectivePrompt,
      force,
      outputFormat: engineOutputFormat,
      silent,
    });
  } else if (engineName === 'opencode') {
    bin = opencode.resolveOpencodeBin();
    argvRun = opencode.buildPrintArgs(session, {
      prompt: effectivePrompt,
      force,
      outputFormat: engineOutputFormat,
    });
  } else {
    fail(`unsupported engine: ${engineName}`);
  }

  if (!quietCopilotHints) {
    if (engineName === 'copilot' && permissions.sessionAllowAll(session)) {
      process.stderr.write(
        'warning: pre-approved session (allowAll): Copilot --allow-all (tools, paths and URLs run without confirmation).\n'
      );
    } else if (engineName === 'copilot' && force) {
      process.stderr.write(
        'warning: --force adds Copilot --allow-all-tools (tools run without confirmation; not --allow-all/--yolo).\n'
      );
    } else if (engineName === 'copilot') {
      if (session.result || session.plan) {
        process.stderr.write(
          'Copilot run without --force: no --allow-all-tools. Handoff/plan write path(s) are pre-approved via --allow-tool=write(…); other tools need confirmation or --force.\n'
        );
      } else {
        process.stderr.write(
          'Copilot run without --force: no --allow-all-tools. Tool calls will not auto-approve.\n'
        );
      }
    } else if (engineName === 'opencode' && force) {
      process.stderr.write(
        'warning: --force is currently a no-op for OpenCode (no stable CLI permission-grant flag mapped yet).\n'
      );
    }
  }

  process.stderr.write(
    `Running "${session.title}" via ${bin} (${engineName}${mode ? `, mode=${mode}` : ''}${force ? ', force' : ''}) in ${session.cwd}\n`
  );
  const childEnv = env
    ? { ...env, ...prepared.env }
    : { ...process.env, ...prepared.env };
  if (engineName === 'cursor') {
    childEnv.AGENTFLEET_CURSOR_BIN = bin;
    const { fleetDirFromEnv } = require('./util');
    const trust = cursor.ensureUnifiedSpaceResultsTrusted({
      spaceHome: fleetDirFromEnv(childEnv),
      env: childEnv,
      bin,
      spawnSync: opts.spawnSync,
    });
    if (!trust.ok) {
      fail(trust.error || 'could not trust space results directory for Grok CLI');
    }
  }
  const outPath = runlib.newRunLogPath(session.id, engineName);
  runlib.writeRunLogHeader(outPath, {
    argv: [bin, ...argvRun],
    cwd: session.cwd,
    kind: 'headless',
    prompt: effectivePrompt,
  });

  const asJson = Boolean(opts.json);
  const runId = crypto.randomUUID();
  const runStartedAt = nowIso();
  let resultMtimeAtStart = null;
  const resultPathHint = session.result || null;
  if (resultPathHint) {
    try {
      if (fs.existsSync(resultPathHint)) resultMtimeAtStart = fs.statSync(resultPathHint).mtimeMs;
    } catch (_) {
      resultMtimeAtStart = null;
    }
  }

  let registryWriteError = null;
  if (trackRun) {
    const before = registry.criticalUpdate(
      session.id,
      {
        lastOutput: outPath,
        lastPrompt: prompt,
        runHost: os.hostname(),
        runStartedAt,
        runId,
        resultMtimeAtStart,
        resultRunId: null,
        stopRequested: false,
        runPid: null,
        runPgid: null,
      },
      { phase: 'before-launch' }
    );
    if (!before.ok) {
      fail(
        `critical registry write failed before launch: ${before.error}`,
        { json: asJson }
      );
    }
  }

  let spawnIdentityError = null;
  // When we rewrite stdout (Cursor/OpenCode internal json → text), avoid
  // streaming raw JSON into the run log; rewrite the file after parse.
  const deferLogBody = Boolean(formats.presentAsText);
  const result = await runlib.spawnCaptured(bin, argvRun, {
    cwd: session.cwd,
    timeoutMs: timeoutSec ? timeoutSec * 1000 : 0,
    env: childEnv,
    detached: true,
    forwardSignals: true,
    logPath: deferLogBody ? null : outPath,
    onSpawn: ({ pid, pgid }) => {
      if (!trackRun) return;
      const idWrite = registry.criticalUpdate(
        session.id,
        {
          runPid: pid,
          runPgid: pgid,
          runHost: os.hostname(),
          runStartedAt,
          runId,
          lastOutput: outPath,
        },
        { phase: 'after-spawn' }
      );
      if (!idWrite.ok) spawnIdentityError = idWrite.error;
    },
  });

  let stopped = false;
  try {
    const fresh = registry.find(session.id);
    if (fresh && fresh.stopRequested) stopped = true;
  } catch (_) {
    /* ignore */
  }
  if (result.interruptedBy) stopped = true;

  const exitFromSignal = result.interruptedBy
    ? runlib.signalExitCode(result.interruptedBy)
    : null;
  const lastExit = result.timedOut ? 124 : exitFromSignal != null ? exitFromSignal : result.code;

  // Extract usage + user-facing text from engine stdout when applicable.
  let displayStdout = result.stdout || '';
  let capturedUsage = null;
  let parsedModel = session.model || null;
  try {
    if (engineName === 'cursor' && (engineOutputFormat === 'json' || engineOutputFormat === 'stream-json')) {
      const parsed = cursor.parseCursorPrintOutput(result.stdout || '', {
        format: engineOutputFormat,
        model: session.model || null,
      });
      if (formats.presentAsText || formats.userFormat === 'text') {
        displayStdout = parsed.result != null ? parsed.result : displayStdout;
      }
      capturedUsage = parsed.usage;
      if (parsed.model) parsedModel = parsed.model;
    } else if (engineName === 'opencode' && engineOutputFormat === 'json') {
      const parsed = opencode.parseOpenCodeJsonOutput(result.stdout || '', {
        model: session.model || null,
      });
      if (formats.presentAsText || formats.userFormat === 'text') {
        displayStdout = parsed.result != null ? parsed.result : displayStdout;
      }
      capturedUsage = parsed.usage;
      if (parsed.model) parsedModel = parsed.model;
    } else if (engineName === 'copilot') {
      // Prefer events.jsonl / JSON stdout usage_record over a char estimate.
      if (engineOutputFormat === 'json') {
        const parsed = copilot.parseCopilotJsonOutput(result.stdout || '', {
          model: session.model || null,
        });
        if (formats.userFormat === 'text' && parsed.assistantText) {
          displayStdout = parsed.assistantText;
        }
        capturedUsage = parsed.usage;
        if (parsed.model) parsedModel = parsed.model;
      }
      try {
        const fromEvents = copilot.usageFromSessionEvents(session, {
          since: runStartedAt,
          env: childEnv,
          model: parsedModel,
        });
        const usageLib = require('./usage');
        capturedUsage = usageLib.preferRicherUsage(capturedUsage, fromEvents);
        if (fromEvents && fromEvents.model) parsedModel = fromEvents.model;
      } catch (_) {
        /* keep stdout usage */
      }
    }
  } catch (_) {
    /* keep raw stdout */
  }

  if (!capturedUsage && (effectivePrompt || displayStdout)) {
    try {
      const usageLib = require('./usage');
      capturedUsage = usageLib.estimateUsageFromText({
        prompt: effectivePrompt,
        reply: displayStdout,
        cli: engineName,
        model: parsedModel,
      });
    } catch (_) {
      /* ignore */
    }
  }

  // Rewrite / finalize run log with user-facing text + optional usage footer.
  try {
    if (deferLogBody) {
      runlib.writeRunLog(outPath, {
        argv: [bin, ...argvRun],
        cwd: session.cwd,
        stdout: displayStdout,
        stderr: result.stderr || '',
        code: lastExit,
        signal: result.interruptedBy || result.signal || null,
        timedOut: result.timedOut,
        kind: 'headless',
        prompt: effectivePrompt,
        usage: capturedUsage,
      });
    } else if (capturedUsage) {
      // Footer already written without usage — append a usage line for parsers.
      try {
        fs.appendFileSync(outPath, `# usage: ${JSON.stringify(capturedUsage)}\n`, {
          encoding: 'utf8',
        });
      } catch (_) {
        /* ignore */
      }
    }
  } catch (_) {
    /* ignore log rewrite errors */
  }

  // Record headless turn + usage-summary (deduped vs run-log markers later).
  // skipEmit: run.completed / run.failed already cover the webhook; avoid a
  // duplicate turn.captured that would break notify flush expectations.
  try {
    const turnsLib = require('./turns');
    const at = runStartedAt || nowIso();
    turnsLib.appendTurn(
      {
        sessionId: session.id,
        chatId: session.chatId || null,
        engine: engineName,
        source: 'headless-run',
        at,
        prompt: effectivePrompt,
        reply: displayStdout,
        promptSource: 'headless-prompt',
        replySource: 'headless-stdout',
        engineEventId: `headless:${session.id}:${runId || at}`,
        usage: capturedUsage || undefined,
      },
      { meta: { project: session.project || null }, skipEmit: true }
    );
    if (engineName === 'copilot') {
      // Enrich from events.jsonl when available (real token counts).
      turnsLib.syncCopilotSession(session, {
        apply: true,
        fullScan: true,
        source: 'copilot-events',
        meta: { project: session.project || null },
      });
    } else if (engineName === 'opencode' && !capturedUsage) {
      turnsLib.syncOpencodeSession(session, {
        apply: true,
        fullScan: true,
        source: 'opencode-db',
        meta: { project: session.project || null },
      });
    }
  } catch (_) {
    /* ignore turn capture errors */
  }

  // Making-of: archive the engine record and write calls.jsonl for every
  // headless run (regular sessions, loop workers, and non-loop sessions).
  // Loop *phases* already call recordPhase in lib/loop.js; this path is
  // `aflt run` / spawn, which previously skipped anything that was not a
  // loop worker — so History had no calls.jsonl for a normal session.
  try {
    require('./making-of').recordPhase({
      sessionId: session.id,
      chatId: session.chatId || null,
      engine: engineName,
      stdout: result.stdout || '',
      runStartedAt,
      phase: (session.loopWorker && session.loopWorker.phase) || null,
      env: process.env,
    });
  } catch (_) {
    /* ignore making-of archive errors */
  }

  // Present extracted text to callers (preserve aflt --json / log semantics).
  result.stdout = displayStdout;
  result.usage = capturedUsage;

  const engineExit = result.timedOut ? 124 : exitFromSignal != null ? exitFromSignal : result.code || 0;
  const patch = {
    lastRunAt: nowIso(),
    lastExit,
    lastOutput: outPath,
    lastPrompt: prompt,
    runPid: null,
    runPgid: null,
    runId,
    runStartedAt,
    resultMtimeAtStart,
  };
  const startClear = cursor.clearCursorSessionStartPatch(session, engineExit);
  if (startClear) Object.assign(patch, startClear);
  if (result.interruptedBy && (session.role === 'worker' || session.role === 'master')) {
    patch.workerStatus = 'stopped';
    patch.stopRequested = true;
  }
  registry.bestEffortUpdate(session.id, { lastUsed: nowIso() });
  if (trackRun) {
    const after = registry.criticalUpdate(session.id, patch, { phase: 'after-exit' });
    if (!after.ok) {
      registryWriteError = after.error;
      process.stderr.write(
        `ERROR: critical registry write failed after run (exit will be ${registry.REGISTRY_WRITE_EXIT}): ${after.error}\n`
      );
    }
  }
  if (spawnIdentityError && !registryWriteError) {
    registryWriteError = spawnIdentityError;
    process.stderr.write(
      `ERROR: critical registry write failed recording runPid (exit will be ${registry.REGISTRY_WRITE_EXIT}): ${spawnIdentityError}\n`
    );
  }

  if (!asJson) {
    if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : result.stdout + '\n');
    if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : result.stderr + '\n');
  } else if (result.stderr) {
    process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : result.stderr + '\n');
  }
  process.stderr.write(`output: ${outPath}\n`);
  if (result.interruptedBy) {
    process.stderr.write(
      `interrupted (${result.interruptedBy}): forwarded SIGTERM to engine process group\n`
    );
  }
  let code = result.timedOut ? 124 : exitFromSignal != null ? exitFromSignal : result.code || 0;
  if (result.timedOut) {
    process.stderr.write(`timed out after ${timeoutSec}s (signal ${result.signal || 'SIGTERM'})\n`);
  }
  if (registryWriteError) {
    code = registry.REGISTRY_WRITE_EXIT;
  }

  // Opt-in webhook: await briefly (notify timeout) so the POST can finish
  // before the CLI exits. Never breaks the run or changes its exit code.
  try {
    const fresh = registry.find(session.id) || session;
    const queued = notify.notifyRunFinished(fresh, {
      exitStatus: code,
      timedOut: result.timedOut,
      stopped,
      summary: runlib.outputExcerpt((result && result.stdout) || '', notify.SUMMARY_CAP),
      unref: false,
    });
    await notify.settleNotify(queued);
  } catch (_) {
    /* ignore */
  }

  // Opt-in agentDocs: request a checkpoint at the run-exit safe boundary only
  // when the agent is no longer busy. Never treats elapsed time as progress.
  try {
    const fresh = registry.find(session.id) || session;
    if (!stopped) {
      agentDocs.maybeRequestAtBoundary(fresh, 'run-exit', {
        reason: 'run-exit',
      });
    }
    agentDocs.processCheckpointRetries({});
  } catch (_) {
    /* ignore */
  }

  return {
    code,
    timedOut: result.timedOut,
    outPath,
    result,
    stopped,
    interruptedBy: result.interruptedBy || null,
    registryWriteError,
    runId,
    runStartedAt,
    resultMtimeAtStart,
    usage: capturedUsage,
  };
}

function headlessCommandPreview(session, { prompt, mode, force, outputFormat, trust, silent }) {
  const engineName = session.engine || 'cursor';
  let bin;
  let argvRun;
  if (engineName === 'cursor') {
    bin = cursor.resolveCursorBin();
    argvRun = cursor.buildPrintArgs(session, { prompt, mode, force, outputFormat, trust });
  } else if (engineName === 'copilot') {
    bin = copilot.resolveCopilotBin();
    argvRun = copilot.buildPrintArgs(session, { prompt, force, outputFormat, silent });
  } else if (engineName === 'opencode') {
    bin = opencode.resolveOpencodeBin();
    argvRun = opencode.buildPrintArgs(session, { prompt, force, outputFormat });
  } else {
    fail(`unsupported engine: ${engineName}`);
  }
  return runlib.commandString(bin, argvRun);
}

module.exports = {
  HeadlessRunError,
  resolveHeadlessOutputFormats,
  executeHeadlessRun,
  headlessCommandPreview,
};
