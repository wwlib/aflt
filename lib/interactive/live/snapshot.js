'use strict';

/**
 * Adds what the live view needs per loop (phase list, recent history, eval
 * tail) to a collected fleet snapshot. Runs in the collector worker, so the
 * UI thread never reads loop state files.
 */

const HISTORY_KEEP = 8;

function pickDetail(report) {
  if (!report || report.ok === false) return null;
  return {
    phases: Array.isArray(report.pipeline) ? report.pipeline : [],
    historyTail: Array.isArray(report.historyTail) ? report.historyTail.slice(-HISTORY_KEEP) : [],
    currentEval: report.currentEval || null,
    diagnosis: report.diagnosis || null,
    lock: report.lock ? { alive: Boolean(report.lock.alive), pid: report.lock.pid || null } : null,
  };
}

/**
 * Each loop's detail is read from the loop's own home: the row's `home`, else
 * `where.home`. Without a home it falls back to `loopLib.statusReport`.
 *
 * @param {object} state collectState result (mutated copy returned)
 * @param {{ statusReport?: Function, statusReportForHome?: Function }} loopLib
 * @param {{ home?: string, space?: string|null }} [where]
 */
function attachLoopDetails(state, loopLib, where = {}) {
  if (!state || !state.loops || !Array.isArray(state.loops.loops)) return state;
  const loops = state.loops.loops.map((row) => {
    if (!row || !row.name) return row;
    const home = row.home || where.home || null;
    const space = row.space !== undefined ? row.space : where.space || null;
    let detail = null;
    try {
      const report =
        home && typeof loopLib.statusReportForHome === 'function'
          ? loopLib.statusReportForHome(home, row.name, { space })
          : loopLib.statusReport(row.name);
      detail = pickDetail(report);
    } catch (_) {
      detail = null;
    }
    if (!detail) return row;
    return {
      ...row,
      phases: detail.phases,
      historyTail: detail.historyTail,
      currentEval: detail.currentEval,
      diagnosis: row.diagnosis !== undefined ? row.diagnosis : detail.diagnosis,
    };
  });
  return { ...state, loops: { ...state.loops, loops } };
}

module.exports = {
  attachLoopDetails,
  pickDetail,
};
