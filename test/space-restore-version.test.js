'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const spaceRestore = require('../lib/space-restore');

const CURRENT = '0.1.1';

function baseManifest(version) {
  return {
    tool: 'aflt space archive',
    version,
    createdAt: '2026-12-12T15:31:46.073Z',
    space: 'tiny',
    spacePath: '/nowhere/.agentfleet/spaces/tiny',
    engineIncluded: true,
    sessions: [],
    loops: [],
  };
}

function warningCodes(result) {
  return result.warnings.map((w) => w.code);
}

describe('space restore manifest version (#166)', () => {
  it('does not warn newer_archive for pre-reset 1.15.x under 0.1.x', () => {
    const result = spaceRestore.validateManifest(baseManifest('1.15.16'), CURRENT);
    assert.deepEqual(result.errors, []);
    assert.ok(!warningCodes(result).includes('newer_archive'));
  });

  it('still warns when the archive version is genuinely newer', () => {
    const result = spaceRestore.validateManifest(baseManifest('0.1.2'), CURRENT);
    assert.deepEqual(result.errors, []);
    assert.ok(warningCodes(result).includes('newer_archive'));
  });

  it('warns between two pre-reset archives when the archive is newer', () => {
    const result = spaceRestore.validateManifest(baseManifest('1.15.16'), '1.15.15');
    assert.ok(warningCodes(result).includes('newer_archive'));
  });
});