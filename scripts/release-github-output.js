'use strict';

const fs = require('fs');

/**
 * Append step outputs for GitHub Actions after npm publish (or skip).
 * @param {{ action: 'publish' | 'skip', version: string }} result
 * @param {{ outputPath?: string | null }} [opts]
 */
function writeReleaseStepOutputs(result, opts = {}) {
  const outputPath = opts.outputPath ?? process.env.GITHUB_OUTPUT;
  if (!outputPath) return;

  const lines =
    result.action === 'publish'
      ? ['published=true', `version=${result.version}`, `tag=v${result.version}`]
      : ['published=false'];

  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`);
}

module.exports = { writeReleaseStepOutputs };