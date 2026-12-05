'use strict';

/**
 * Generic loop-policy pin helpers for wizard config-edit steps.
 * When the recipe-level plannedPhaseGate choice is unattended (`none`),
 * clear phase-level approval gates the kickoff may have written — especially
 * on planner (`type: "plan-next"`) phases — so Do-not-disturb cannot sit at
 * loop.gate.waiting. When the choice is `approve`, leave phase gates alone.
 */

function phaseType(phase) {
  return String((phase && phase.type) || 'run').trim().toLowerCase();
}

function isPlannerPhase(phase) {
  return phaseType(phase) === 'plan-next';
}

function phaseGateValue(phase) {
  if (!phase || phase.gate == null || phase.gate === '') return null;
  return String(phase.gate).trim().toLowerCase();
}

/**
 * @param {object} data loop definition JSON (mutated)
 * @param {string} plannedPhaseGate resolved wizard choice (`none` | `approve`)
 * @returns {{ changed: boolean, cleared: string[] }}
 */
function normalizePhaseGatesForPlannedPhaseGate(data, plannedPhaseGate) {
  const choice = String(plannedPhaseGate == null ? '' : plannedPhaseGate).trim().toLowerCase();
  const cleared = [];
  if (choice !== 'none') {
    return { changed: false, cleared };
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.phases)) {
    return { changed: false, cleared };
  }
  for (const phase of data.phases) {
    if (!phase || typeof phase !== 'object' || Array.isArray(phase)) continue;
    const gate = phaseGateValue(phase);
    const planner = isPlannerPhase(phase);
    // Unattended: remove approve waits on planner phases and any other phase
    // that still carries gate: approve (contradicts plannedPhaseGate none).
    if (planner || gate === 'approve') {
      if (phase.gate != null && phase.gate !== '') {
        cleared.push(String(phase.id || phaseType(phase)));
        delete phase.gate;
      }
    }
  }
  return { changed: cleared.length > 0, cleared };
}

module.exports = {
  phaseType,
  isPlannerPhase,
  phaseGateValue,
  normalizePhaseGatesForPlannedPhaseGate,
};
