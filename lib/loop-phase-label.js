'use strict';

/**
 * Plain-text phase label for CLI status / shared display.
 * With a non-empty title: `m3 · NPCs and dialog`. Without: just the id.
 *
 * @param {string|null|undefined} id
 * @param {string|null|undefined} title
 * @returns {string}
 */
function formatPhaseDisplayLabel(id, title) {
  const idStr =
    id == null || String(id).trim() === '' ? 'phase' : String(id).trim();
  const t = title == null ? '' : String(title).trim();
  return t ? `${idStr} · ${t}` : idStr;
}

module.exports = {
  formatPhaseDisplayLabel,
};
