'use strict';

/**
 * Ink and React are optionalDependencies. Ink is ESM-only, so it is loaded
 * with a dynamic import from CommonJS. Returns null when either is missing.
 */
async function loadInk() {
  try {
    // eslint-disable-next-line import/no-extraneous-dependencies
    const ink = await import('ink');
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    const React = require('react');
    return { ink, React };
  } catch (_) {
    return null;
  }
}

function missingInkMessage() {
  return (
    'aflt --interactive needs the optional packages ink and react.\n' +
    'Install them from the aflt package directory:\n' +
    '  npm i ink react\n' +
    'Or: npm install -g github:wwlib/aflt  (includes optional deps when requested)\n' +
    'Without them you can still check loops: aflt loop status\n'
  );
}

module.exports = {
  loadInk,
  missingInkMessage,
};
