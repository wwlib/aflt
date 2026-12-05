'use strict';

const herdr = require('./herdr');
const backends = require('./backends');
const launch = require('./launch');

class HerdrLaunchError extends Error {
  constructor(message) {
    super(message);
    this.code = 'AFLT_FAIL';
  }
}

function fail(msg) {
  throw new HerdrLaunchError(msg);
}

function launchViaHerdr(sessions, { dryRun = false, resumeOpts, flags = {}, json = false } = {}) {
  const discovery = herdr.fetchHerdrTerminals();
  if (!discovery.ok) {
    if (!dryRun) {
      fail(launch.discoveryRefuseMessage(discovery.error), { json });
    }
    process.stderr.write(`herdr: ${discovery.error || 'query failed'} (dry-run assuming none live)\n`);
  }
  const live = discovery.ok
    ? (discovery.terminals || [])
        .filter((t) => herdr.isLiveTerminal(t))
        .map((t) => ({
          name: t.name || null,
          labels: {
            ...(t.labels || {}),
            ...(t.afId ? { af_id: t.afId } : {}),
          },
          address: t.address || null,
          afId: t.afId || null,
          agent: t.agent != null ? t.agent : null,
          argv: Array.isArray(t.argv) ? t.argv : null,
          foreground: t.foreground || null,
          state: t.state || null,
          reason: t.reason || null,
          exitCode: t.exitCode != null ? t.exitCode : null,
        }))
    : [];

  if (dryRun) {
    try {
      return backends.executeResumeAll(sessions, {
        via: 'herdr',
        dryRun: true,
        resumeOpts,
        herdrLive: live,
      });
    } catch (err) {
      fail(err && err.message ? err.message : String(err), { json });
    }
  }

  const allResults = [];
  const allCommands = [];
  for (const s of sessions) {
    let held = null;
    try {
      held = launch.tryAcquireLaunchLock(s.id);
      if (!held) {
        allResults.push({
          title: s.title,
          id: s.id,
          skipped: true,
          busy: true,
          name: null,
          error: 'already running/launching',
        });
        process.stderr.write(`skip "${s.title}": already running/launching\n`);
        continue;
      }
      const again = backends.fetchHerdrLive();
      if (!again.ok) {
        fail(launch.discoveryRefuseMessage(again.error), { json });
      }
      let plan;
      try {
        plan = backends.executeResumeAll([s], {
          via: 'herdr',
          dryRun: false,
          resumeOpts,
          herdrLive: again.terminals,
        });
      } catch (err) {
        fail(err && err.message ? err.message : String(err), { json });
      }
      if (plan.commands) allCommands.push(...plan.commands);
      if (plan.results) allResults.push(...plan.results);
    } finally {
      if (held) launch.releaseLaunchLock(held);
    }
  }
  return {
    backend: 'herdr',
    executed: true,
    commands: allCommands,
    results: allResults,
    discoveryOk: true,
    discoveryError: null,
  };
}
module.exports = { launchViaHerdr, HerdrLaunchError };
