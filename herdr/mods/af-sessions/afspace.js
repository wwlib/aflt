// aflt space selection for the aflt sessions panel. Pure helpers (no herdr /
// gpui-kit imports) so the node test suite can load this file directly.
//
// "aflt space" = a named AgentFleet home under ~/.agentfleet/spaces/<name>.
// The fleet root (~/.agentfleet) is not a selectable space.
// Not to be confused with Herdr's own spaces() (app workspaces).

/** localStorage key for the picked aflt space ("" / missing = none). */
export const SPACE_STORAGE_KEY = "afltSpace";

/** Same rule as aflt's validateSpaceName (lib/util.js). */
const SPACE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Normalize a stored/picked value: null means no named space selected. */
export function normalizeAfltSpace(name) {
  if (name == null) return null;
  const s = String(name).trim();
  if (!s || s === "default" || s === "(default)" || s === "(none)") return null;
  if (s.includes("..") || !SPACE_NAME_RE.test(s)) return null;
  return s;
}

/**
 * Label for the header / picker.
 * "(none)" only when there is no selected space (zero spaces / not yet chosen).
 */
export function afltSpaceLabel(name) {
  return normalizeAfltSpace(name) || "(none)";
}

/** `--space <name>` for a named space; nothing when none selected. */
export function afltSpaceArgs(name) {
  const s = normalizeAfltSpace(name);
  return s ? ["--space", s] : [];
}

/** Prefix an aflt argv with the space selection (aflt accepts --space anywhere). */
export function withAfltSpace(args, name) {
  return [...afltSpaceArgs(name), ...(args || [])];
}

/**
 * Parse `aflt space ls --json` ({ current, spaces: [{ name }] }).
 * Returns { names: string[] (sorted, valid only), error: string | null }.
 */
export function parseAfltSpaceList(text) {
  let data;
  try {
    data = JSON.parse(String(text || ""));
  } catch (_) {
    return { names: [], error: "parse failed" };
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.spaces)) {
    return { names: [], error: "bad json" };
  }
  const names = [];
  for (const s of data.spaces) {
    const n = normalizeAfltSpace(s && s.name);
    if (n && !names.includes(n)) names.push(n);
  }
  names.sort((a, b) => a.localeCompare(b));
  return { names, error: null };
}

/** Picker options: named spaces only (no fleet-root / default row). */
export function afltSpaceOptions(names) {
  return (names || []).map(normalizeAfltSpace).filter(Boolean);
}

/**
 * Keep the selection only if it still exists.
 * Returns { space, missing } — missing=true means the saved pick was cleared.
 */
export function resolveAfltSpace(selected, names) {
  const s = normalizeAfltSpace(selected);
  if (!s) return { space: null, missing: false };
  if ((names || []).includes(s)) return { space: s, missing: false };
  return { space: null, missing: true };
}

/**
 * Same rule as the dashboard Space switcher: remembered pick if it still exists
 * in the alphabetically sorted list, else the first named space, else null when
 * there are none. Always re-sorts — do not trust CLI / caller order.
 */
export function chooseAfltSpace(saved, names) {
  const list = afltSpaceOptions(names);
  list.sort((a, b) => String(a).localeCompare(String(b)));
  const s = normalizeAfltSpace(saved);
  if (s && list.includes(s)) return s;
  return list.length ? list[0] : null;
}

/** Read the saved selection from a Web Storage-like object (null on any error). */
export function loadAfltSpace(storage) {
  try {
    if (!storage || typeof storage.getItem !== "function") return null;
    return normalizeAfltSpace(storage.getItem(SPACE_STORAGE_KEY));
  } catch (_) {
    return null;
  }
}

/** Save the selection ("" when none). Returns false when storage is unavailable. */
export function saveAfltSpace(storage, name) {
  try {
    if (!storage || typeof storage.setItem !== "function") return false;
    storage.setItem(SPACE_STORAGE_KEY, normalizeAfltSpace(name) || "");
    return true;
  } catch (_) {
    return false;
  }
}
