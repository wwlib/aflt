'use strict';

/**
 * Deprecated per-session soft archive (`aflt archive` / `aflt unarchive`).
 * Restorable backup is `aflt space archive` (a zip). Migration: rehome archived
 * rows, space-archive the destination, then retire or purge.
 */

const SOFT_ARCHIVE_DEPRECATION = Object.freeze({
  code: 'session_soft_archive_deprecated',
  message:
    '`aflt archive` and `aflt unarchive` are deprecated. They only set a registry flag; they do not make a restorable zip.',
  hint:
    'To keep a copy: `aflt space rehome --from <space> --archived --to <name>-archived` (or `--group project --project NAME`), then `aflt space archive <name>-archived`, then `aflt space retire` or remove the rows with `aflt purge`. Shortcut for one project: `aflt space archive <space> --project NAME`. To delete without a zip: `aflt purge`.',
});

function softArchiveDeprecationWarning() {
  return { ...SOFT_ARCHIVE_DEPRECATION };
}

/** One stderr line + hint for CLI / dashboard (not under --json). */
function printSoftArchiveDeprecation() {
  process.stderr.write(`warning: ${SOFT_ARCHIVE_DEPRECATION.message}\n`);
  process.stderr.write(`hint: ${SOFT_ARCHIVE_DEPRECATION.hint}\n`);
}

module.exports = {
  SOFT_ARCHIVE_DEPRECATION,
  softArchiveDeprecationWarning,
  printSoftArchiveDeprecation,
};