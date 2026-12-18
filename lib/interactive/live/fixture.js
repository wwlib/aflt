'use strict';

/**
 * Fixture fleet snapshot for the live view (spec section 4 mockups): one
 * running loop, one waiting for approval, one that nothing is running, a
 * finished one, and two other sessions, all in project (space) quick-cli; a
 * second project, retro, is empty. Rows are tagged with `{ space, home }` like
 * the collector's. Used by tests and scripts/aflti-live-snapshot.js.
 * Diagnoses come from the real diagnoseLoop.
 */

const { diagnoseLoop } = require('../../loop-diagnose');

const AT = '2026-12-06T14:12:31.000Z';
const SPACE = 'quick-cli';
const HOME = '/fleet/.agentfleet/spaces/quick-cli';
const PROJECT_DIR = '/home/user/aflt-projects/quick-cli';

function phase(id, status, extra = {}) {
  return { id, title: null, type: 'run', status, attempts: status === 'pending' ? 0 : 1, sessionId: null, engine: 'cursor', ...extra };
}

function withDiagnosis(loop) {
  return { ...loop, space: SPACE, home: HOME, diagnosis: diagnoseLoop(loop, { space: SPACE }) };
}

function fixtureSnapshot() {
  const loops = [
    withDiagnosis({
      name: 'quick-cli',
      status: 'running',
      runnerPid: 4242,
      lockAlive: true,
      lock: { alive: true, pid: 4242 },
      engine: 'cursor',
      model: 'claude-opus-5-5-high',
      phaseId: 'm1-count',
      lastPhaseId: 'm1-count',
      step: 'run',
      attempt: 1,
      startedAt: '2026-12-06T14:00:00.000Z',
      elapsedMs: 12 * 60 * 1000,
      runsUsed: 6,
      budget: { maxRuns: null, maxHours: null, maxTokens: null, maxPhases: null, tokensUsed: 41000, runsUsed: 6 },
      usage: { totalTokens: 41000 },
      loopRootSessionId: 'root-1',
      warnings: [
        { code: 'model-fallback', message: "m0-init used Auto; claude-opus-5.5 isn't available" },
        { code: 'model-fallback', message: "m0-init used Auto; claude-opus-5.5 isn't available" },
      ],
      phases: [
        phase('m0-init', 'passed', { sessionId: 's-m0', evalScore: null }),
        phase('m1-count', 'running', { sessionId: 's-m1', title: 'Count lines' }),
        phase('eval', 'pending'),
        phase('plan-next', 'pending', { type: 'plan-next' }),
      ],
      historyTail: [
        { at: '2026-12-06T14:00:05.000Z', event: 'loop.phase.started', phaseId: 'm0-init' },
        { at: '2026-12-06T14:11:00.000Z', event: 'loop.phase.passed', phaseId: 'm0-init' },
        { at: '2026-12-06T14:12:00.000Z', event: 'loop.phase.started', phaseId: 'm1-count' },
        { at: '2026-12-06T14:12:01.000Z', event: 'loop.scheduler.blocked', phaseId: 'm1-count' },
      ],
    }),
    withDiagnosis({
      name: 'quick-cli-2',
      status: 'waiting',
      runnerPid: null,
      lockAlive: false,
      lock: null,
      engine: 'copilot',
      model: 'claude-opus-5.5',
      phaseId: 'm2-json',
      step: 'gate',
      attempt: 1,
      startedAt: '2026-12-06T13:30:00.000Z',
      elapsedMs: 30 * 60 * 1000,
      budget: { maxRuns: 20, maxHours: null, maxTokens: null, maxPhases: null, tokensUsed: 182000, runsUsed: 9 },
      usage: { totalTokens: 182000, credits: 34, usd: 0.34 },
      gate: { waiting: true, phaseId: 'm2-json', costSoFar: { text: '182k tokens · 34 Copilot credits ($0.34)' } },
      loopRootSessionId: 'root-2',
      phases: [
        phase('m1-count', 'passed', { engine: 'copilot' }),
        phase('m2-json', 'waiting', { engine: 'copilot', title: 'Add --json output, with tests', gate: 'approve' }),
      ],
      historyTail: [{ at: '2026-12-06T14:05:00.000Z', event: 'loop.gate.waiting', phaseId: 'm2-json' }],
    }),
    withDiagnosis({
      name: 'stale-loop',
      status: 'pending',
      runnerPid: null,
      lockAlive: false,
      lock: null,
      engine: 'cursor',
      model: null,
      phaseId: 'm0',
      elapsedMs: 0,
      budget: { tokensUsed: 0, runsUsed: 0 },
      phases: [phase('m0', 'pending')],
      historyTail: [],
    }),
    withDiagnosis({
      name: 'old-loop',
      status: 'completed',
      runnerPid: null,
      lockAlive: false,
      lock: null,
      engine: 'cursor',
      model: 'auto',
      phaseId: null,
      lastPhaseId: 'm0',
      elapsedMs: 5 * 60 * 1000,
      budget: { tokensUsed: 9000, runsUsed: 2 },
      phases: [phase('m0', 'passed')],
      historyTail: [{ at: '2026-12-05T10:00:00.000Z', event: 'loop.completed', phaseId: 'm0' }],
    }),
  ];
  const sessions = [
    { id: 'root-1', title: 'loop-quick-cli', loopName: 'quick-cli', activityState: 'idle', engine: 'cursor' },
    { id: 's-m0', title: 'quick-cli-m0-init', parent: 'root-1', activityState: 'completed', engine: 'cursor' },
    { id: 's-m1', title: 'quick-cli-m1-count', parent: 'root-1', activityState: 'working', engine: 'cursor', headlessRunning: true, runPid: 99 },
    { id: 'doc', title: 'doc-bot', activityState: 'idle', engine: 'cursor', herdr: { runtime: 'shell' } },
    { id: 'fix', title: 'fix-tests', activityState: 'waiting', engine: 'copilot', herdr: { runtime: 'running' } },
  ];
  return {
    generatedAt: AT,
    sessions: sessions.map((s) => ({ ...s, space: SPACE, home: HOME, cwd: PROJECT_DIR })),
    stats: {},
    loops: { ok: true, loops },
    spaces: [
      { name: SPACE, home: HOME, loops: loops.length, sessions: sessions.length },
      { name: 'retro', home: '/fleet/.agentfleet/spaces/retro', loops: 0, sessions: 0, empty: true },
    ],
  };
}

/** Times in UTC so frames are the same on every machine. */
function utcTime(iso, withSeconds = false) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = [d.getUTCHours(), d.getUTCMinutes()];
  if (withSeconds) parts.push(d.getUTCSeconds());
  return parts.map((n) => String(n).padStart(2, '0')).join(':');
}

function fixtureServices(extra = {}) {
  return {
    readLog: (o) => ({
      lines: o.target === 'loop' ? ['[14:11:58] aflt loop resume quick-cli', 'WARNING: raw line only here'] : ['[14:11:58] reading SPEC.md', '[14:12:09] npm test → 14 passed'],
      path: o.target === 'loop' ? '~/.agentfleet/spaces/quick-cli/logs/loop-quick-cli.log' : '~/…/runs/3f9a/output.log',
    }),
    sessionExtras: (ref) =>
      (ref && ref.id ? ref.id : ref) === 's-m1'
        ? { prompt: 'Add a count command with tests.', lastReply: 'Writing test/count.test.js', logTail: '[14:12:03] writing test/count.test.js' }
        : { prompt: '', lastReply: '' },
    findDashboard: () => null,
    ensureDashboard: async () => ({ ok: false, url: null }),
    listProjects: () => ['quick-cli', 'retro'],
    listModels: async () => ({
      source: 'live',
      models: [
        { id: 'auto', name: 'Auto' },
        { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 High' },
        { id: 'claude-opus-5-5-max', name: 'Claude Opus 5.5 Max' },
        { id: 'composer-2.5', name: 'Composer 2.5' },
      ],
    }),
    openUrl: async () => ({ ok: true }),
    openMakingOf: async (ref) => ({ ok: true, message: `Opened the making-of page for ${ref && ref.name ? ref.name : ref}.` }),
    bell: () => {},
    requestRefresh: () => {},
    ...extra,
  };
}

module.exports = {
  SPACE,
  HOME,
  fixtureSnapshot,
  fixtureServices,
  utcTime,
  AT,
};
