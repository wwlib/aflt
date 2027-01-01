'use strict';

const path = require('path');

/** Redirect targets only: never treat as outside-path escapes. */
function isHarmlessRedirectTarget(resolved) {
  if (!resolved) return false;
  const norm = path.normalize(String(resolved));
  if (norm === '/dev/null' || norm === '/dev/stdout' || norm === '/dev/stderr') return true;
  return /^\/dev\/fd\/\d+$/.test(norm);
}

module.exports = { isHarmlessRedirectTarget };