'use strict';

/**
 * @clack/prompts is an optionalDependency and ESM-only, so it is loaded with a
 * dynamic import from CommonJS. Returns null when it is not installed.
 */
async function loadClack() {
  try {
    // eslint-disable-next-line import/no-extraneous-dependencies
    return await import('@clack/prompts');
  } catch (_) {
    return null;
  }
}

function missingClackMessage() {
  return (
    'aflt wizard needs the optional package @clack/prompts.\n' +
    'Install it from the aflt package directory:\n' +
    '  npm i @clack/prompts\n' +
    'Or: npm install -g github:wwlib/aflt  (includes optional deps when requested)\n' +
    'Without it you can still preview a recipe: aflt wizard <recipe> --print\n'
  );
}

module.exports = {
  loadClack,
  missingClackMessage,
};
