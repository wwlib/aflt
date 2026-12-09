'use strict';

/**
 * Text styles for the live view, as Ink <Text> props. Terminal default
 * foreground and background everywhere, no background colors, selection in
 * inverse video; only status words, dots, and badges carry a color. With
 * NO_COLOR set, colors are dropped and bold / dim / inverse remain.
 */

const STATUS_COLORS = {
  green: { color: 'green' },
  yellow: { color: 'yellow' },
  red: { color: 'red' },
  dim: { dimColor: true },
};

const STYLES = {
  header: { bold: true },
  title: { bold: true },
  body: {},
  muted: { dimColor: true },
  selected: { inverse: true },
  badge: { color: 'yellow', bold: true },
  key: { bold: true },
  footer: {},
  flash: { bold: true },
  error: { color: 'red' },
  headline: { bold: true },
  border: {},
};

/** Pairs that fail contrast on common terminal palettes (fg, bg). */
const LOW_CONTRAST_PAIRS = [
  ['white', 'blue'],
  ['blue', 'black'],
  ['yellow', 'white'],
  ['white', 'cyan'],
  ['cyan', 'white'],
  ['black', 'black'],
  ['white', 'white'],
  ['blue', 'blue'],
  ['red', 'magenta'],
  ['green', 'cyan'],
];

function normalizeColor(c) {
  if (c == null || c === '') return null;
  return String(c).toLowerCase().trim();
}

function isLowContrastPair(fg, bg) {
  const f = normalizeColor(fg);
  const b = normalizeColor(bg);
  if (!f || !b) return false;
  return LOW_CONTRAST_PAIRS.some(([a, c]) => a === f && c === b);
}

/** {name, fg, bg} for every style (Ink `color` / `backgroundColor`, or fg / bg). */
function collectStylePairs(stylesByName) {
  const out = [];
  for (const [name, style] of Object.entries(stylesByName || {})) {
    if (!style || typeof style !== 'object') continue;
    out.push({
      name,
      fg: style.color != null ? style.color : style.fg,
      bg: style.backgroundColor != null ? style.backgroundColor : style.bg,
    });
  }
  return out;
}

function lowContrastViolations(stylesByName) {
  return collectStylePairs(stylesByName).filter((p) => isLowContrastPair(p.fg, p.bg));
}

/** Styles that set any background color (the live view uses none). */
function backgroundViolations(stylesByName) {
  return collectStylePairs(stylesByName).filter((p) => normalizeColor(p.bg));
}

function noColor(env = process.env) {
  return Boolean(env && env.NO_COLOR != null && env.NO_COLOR !== '');
}

/** Ink props for a style name (or a status color role), honoring NO_COLOR. */
function textProps(name, opts = {}) {
  const base = STYLES[name] || STATUS_COLORS[name] || {};
  if (!opts.noColor) return { ...base };
  const out = { ...base };
  delete out.color;
  delete out.backgroundColor;
  return out;
}

module.exports = {
  STYLES,
  STATUS_COLORS,
  LOW_CONTRAST_PAIRS,
  isLowContrastPair,
  collectStylePairs,
  lowContrastViolations,
  backgroundViolations,
  normalizeColor,
  noColor,
  textProps,
};
