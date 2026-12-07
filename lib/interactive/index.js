'use strict';

/**
 * `aflt --interactive` entry point: the Ink live view (lib/interactive/live/).
 */

const live = require('./live');

function run(opts = {}) {
  return live.run(opts);
}

module.exports = {
  run,
  requireTty: () => live.requireTty(),
  ttyErrorMessage: live.ttyErrorMessage,
};
