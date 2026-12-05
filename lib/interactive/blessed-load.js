'use strict';

function loadBlessed() {
  try {
    // optionalDependency — resolve from package root when linked globally.
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    return require('neo-blessed');
  } catch (_) {
    return null;
  }
}

function missingBlessedMessage() {
  return (
    'aflt --interactive requires the optional package neo-blessed.\n' +
    'Install it from the aflt package directory:\n' +
    '  npm i neo-blessed\n' +
    'Or: npm install -g github:wwlib/aflt  (includes optional deps when requested)\n'
  );
}

module.exports = {
  loadBlessed,
  missingBlessedMessage,
};