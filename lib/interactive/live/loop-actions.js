'use strict';

/**
 * Loop signals from the live view. Each one is the same library call the CLI
 * makes (approve, pause, resume, stop, retry, limits, model, continue) and,
 * when work should go on, `ensureLoopRunner`. Every result is
 * `{ ok, message }` with a plain sentence for the footer.
 *
 * Each call takes a loop ref `{ name, space, home }` (or just a name) and runs
 * against that loop's own home: `ref.home`, else the home of `ref.space`, else
 * the fleet root from deps.
 */

const path = require('path');

const LIMIT_FIELDS = {
  maxHours: 'hours',
  maxRuns: 'agent runs',
  maxTokens: 'tokens',
  maxPhases: 'steps',
};

/**
 * @param {{ env?: object, home?: string, space?: string|null, spawn?: Function,
 *   loop?: object, runner?: object, checkModel?: Function }} [deps]
 */
function createLoopActions(deps = {}) {
  const env = deps.env || process.env;
  const loop = deps.loop || require('../../loop');
  const runner = deps.runner || require('../../loop-runner-ensure');
  const util = require('../../util');

  /** Name, home, space and library options for one loop ref. */
  function where(ref) {
    const r = typeof ref === 'string' ? { name: ref } : ref || {};
    const home = path.resolve(
      r.home || (r.space ? util.spaceHomeDir(r.space) : deps.home || util.fleetDirFromEnv(env))
    );
    let space = r.space || null;
    if (!space && !r.home) space = deps.space || null;
    if (!space) space = require('../../space').namedSpaceFromHome(home) || null;
    return { name: r.name, home, space, opts: { env: require('../../home-internal').internalHomeEnv(env, home), quiet: true } };
  }

  function ensure(w, extra = {}) {
    return runner.ensureLoopRunner(w.name, {
      home: w.home,
      space: w.space,
      source: 'aflt live view',
      ...(deps.spawn ? { spawn: deps.spawn } : {}),
      ...extra,
    });
  }

  function runnerMessage(name, r, started) {
    if (!r) return started;
    if (r.ok === false) return `${started} But it could not start: ${r.error || 'unknown error'}`;
    if (r.skipped === 'waiting') return `${name} is waiting for your OK.`;
    if (r.skipped === 'completed') return `${name} is finished.`;
    return started;
  }

  function fail(result, fallback) {
    return { ok: false, message: firstLine((result && result.error) || fallback) };
  }

  return {
    approve(ref) {
      const w = where(ref);
      const name = w.name;
      const r = loop.requestApprove(name, w.opts);
      if (!r.ok) return fail(r, `Could not approve ${name}.`);
      const run = ensure(w);
      const next = r.phaseId ? ` Running ${r.phaseId}.` : '';
      return { ok: run.ok !== false, message: runnerMessage(name, run, `Approved.${next}`), runner: run };
    },

    pause(ref) {
      const w = where(ref);
      const name = w.name;
      const r = loop.requestPause(name, w.opts);
      if (!r.ok) return fail(r, `Could not pause ${name}.`);
      if (r.status === 'paused') return { ok: true, message: `${name} is paused.` };
      return { ok: true, message: `${name} will pause after the current step.` };
    },

    resume(ref, opts = {}) {
      const w = where(ref);
      const name = w.name;
      const r = loop.requestResume(name, { ...w.opts, force: Boolean(opts.force) });
      if (!r.ok) return fail(r, `Could not resume ${name}.`);
      if (r.status === 'completed') return { ok: true, message: `${name} is finished. Press c to continue it.` };
      const run = ensure(w, opts.force ? { force: true } : {});
      return { ok: run.ok !== false, message: runnerMessage(name, run, `${name} is running again.`), runner: run };
    },

    /** "Start it now" for a loop nothing is running: just make sure a runner exists. */
    start(ref) {
      const w = where(ref);
      const name = w.name;
      const run = ensure(w);
      if (run.ok === false) return fail(run, `Could not start ${name}.`);
      if (run.alreadyRunning) return { ok: true, message: `${name} is already running.`, runner: run };
      return { ok: true, message: runnerMessage(name, run, `Started ${name}.`), runner: run };
    },

    stop(ref) {
      const w = where(ref);
      const name = w.name;
      const r = loop.requestStop(name, w.opts);
      if (!r.ok) return fail(r, `Could not stop ${name}.`);
      return { ok: true, message: r.status === 'stopped' ? `Stopped ${name}.` : `Stopping ${name}…` };
    },

    retry(ref, phaseId) {
      const w = where(ref);
      const r = loop.retryPhase(w.name, { ...w.opts, phaseId: phaseId || undefined });
      if (!r.ok) return fail(r, `Could not retry ${phaseId || 'the step'}.`);
      const run = ensure(w);
      return { ok: run.ok !== false, message: runnerMessage(w.name, run, `Trying ${r.phaseId} again.`), runner: run };
    },

    /**
     * Raise or remove one limit. `value` null / "none" / "unlimited" removes it.
     * A loop stopped by a limit starts again; otherwise a runner is made sure of.
     */
    setLimit(ref, field, value, opts = {}) {
      const w = where(ref);
      const name = w.name;
      if (!LIMIT_FIELDS[field]) return { ok: false, message: `Unknown limit: ${field}` };
      const raw = value == null ? null : String(value).trim().toLowerCase();
      const v = raw == null || raw === '' || raw === 'none' || raw === 'unlimited' ? null : raw;
      if (v != null && !(Number(v) > 0)) return { ok: false, message: 'Type a number above 0, or none.' };
      const r = loop.updateLoopBudget(name, { [field]: v == null ? null : Number(v) }, { ...w.opts, home: w.home });
      if (!r.ok) return fail(r, `Could not change the limit for ${name}.`);
      const what = v == null ? `No ${LIMIT_FIELDS[field]} limit now.` : `Limit set: ${v} ${LIMIT_FIELDS[field]}.`;
      if (opts.resume) {
        const res = loop.requestResume(name, { ...w.opts, force: true });
        if (!res.ok) return { ok: true, message: `${what} ${firstLine(res.error || '')}`.trim() };
        const run = ensure(w);
        return { ok: run.ok !== false, message: runnerMessage(name, run, `${what} ${name} is running again.`), runner: run };
      }
      return { ok: true, message: what };
    },

    async setModel(ref, model, opts = {}) {
      const w = where(ref);
      const r = await loop.setLoopModel(
        w.name,
        { model, ...(opts.engine ? { engine: opts.engine } : {}) },
        { ...w.opts, ...(deps.checkModel ? { checkModel: deps.checkModel } : {}), ...(deps.spawn ? { spawn: deps.spawn } : {}) }
      );
      if (!r.ok) {
        const hint = r.suggestion ? ` Did you mean ${r.suggestion.id || r.suggestion}?` : '';
        return { ok: false, message: `${firstLine(r.error || 'That model was not accepted.')}${hint}` };
      }
      const unchecked = r.check && r.check.warning ? ` ${r.check.message}` : '';
      return { ok: true, message: `Model set to ${r.model}; used from the next step.${unchecked}`, ...(unchecked ? { warning: true } : {}) };
    },

    async continueLoop(ref) {
      const w = where(ref);
      const name = w.name;
      const r = await runner.continueLoopDetached(name, {
        home: w.home,
        space: w.space,
        loopEnv: w.opts.env,
        source: 'aflt live view',
        ...(deps.spawn ? { spawn: deps.spawn } : {}),
      });
      if (!r.ok) return fail(r, `Nothing to continue in ${name}.`);
      const n = (r.pending || []).length;
      return { ok: true, message: `Continuing ${name}${n ? ` with ${n} new step${n === 1 ? '' : 's'}` : ''}.` };
    },
  };
}

function firstLine(s) {
  return String(s || '').split('\n')[0];
}

module.exports = {
  createLoopActions,
  LIMIT_FIELDS,
};
