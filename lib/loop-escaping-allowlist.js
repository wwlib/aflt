'use strict';

/** @deprecated Value-based allowlist removed (#186 QA). Kept for require() stability in older checkouts. */
module.exports = {
  isHarmlessDevPath() {
    return false;
  },
  isAllowlistedOperand() {
    return false;
  },
  allowlistedLegacyTokens() {
    return [];
  },
};