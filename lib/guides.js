'use strict';

/**
 * Guides bundled with the aflt package (`aflt guide`). Agents use this to find
 * loop-guide / tutorial / AGENTS text without guessing where npm installed aflt.
 */

const fs = require('fs');
const path = require('path');

const PKG_ROOT = path.join(__dirname, '..');
const REPO_URL = 'https://github.com/wwlib/aflt';

const GROUP_GUIDES = 'Guides';
const GROUP_REFERENCE = 'Reference (moved out of the README)';

const STATIC_GUIDES = [
  {
    id: 'start',
    file: 'docs/agent-primer.md',
    title: 'Start here: short aflt primer for AI agents',
    aliases: ['primer', 'onboard', 'agent-primer'],
  },
  { id: 'loop-guide', file: 'templates/loop-guide.md', title: 'How to shape an aflt loop (used by aflt loop init)' },
  { id: 'agents', file: 'AGENTS.md', title: 'Using aflt from an AI coding agent' },
  { id: 'readme', file: 'README.md', title: 'aflt overview and command summary' },
  { id: 'orchestrator', file: 'templates/orchestrator.md', title: 'Master/worker orchestrator prompt (aflt master)' },
  { id: 'cli-quickstart-loops', file: 'docs/cli-quickstart-loops.md', title: 'CLI quickstart for loops' },
  { id: 'capabilities', file: 'docs/CAPABILITIES.md', title: 'Engine x mode capabilities and aflt wait outcomes' },
  { id: 'tutorial', file: 'docs/tutorial/README.md', title: 'Tutorial index' },
  { id: 'setup', file: 'docs/SETUP.md', title: 'Environment setup, Herdr, work-computer install, troubleshooting' },
  { id: 'project-metadata', file: 'docs/PROJECT-REPO-METADATA.md', title: 'Project <-> repo metadata schema' },
  { id: 'copilot-live-test', file: 'docs/copilot-live-test.md', title: 'Copilot live test of a loop (validate, dry-run, run)' },
  { id: 'self-improve-runbook', file: 'docs/self-improve-runbook.md', title: 'Self-improve loop runbook (aflt eval)' },
  { id: 'loop-design', file: 'docs/self-improving-loop-design.md', title: 'Self-improving loop design notes and known gaps' },
  { id: 'documentarian', file: 'templates/documentarian.md', title: 'Documentarian prompt (aflt docs)' },
  { id: 'doc-agent', file: 'templates/DOC-AGENT.md', title: 'Doc Bot prompt for the memory repo (aflt memory doc)' },
  { id: 'agent-docs', file: 'templates/AGENT-DOCS.md', title: 'Per-project agent documentation template (agentDocs)' },
  { id: 'documentation-process', file: 'templates/DOCUMENTATION-PROCESS.md', title: 'Shared documentation process (agentDocs)' },
];

/** Sibling pages moved out of the README into docs/ (not under docs/reference/). */
const MOVED_STATIC_GUIDES = [
  {
    id: 'whats-new',
    file: 'docs/whats-new.md',
    title: "What's new in aflt (narrative highlights by date)",
  },
  {
    id: 'features',
    file: 'docs/features.md',
    title: 'Long-form features and motivation',
  },
  {
    id: 'screenshots',
    file: 'docs/screenshots.md',
    title: 'Screenshot gallery with captions',
  },
  {
    id: 'cli-commands-quickstart',
    file: 'docs/cli-commands-quickstart.md',
    title: 'Command-line quick start (sessions, runs, loops, master/workers)',
  },
];

function packageVersion(root = PKG_ROOT) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
}

function firstHeading(abs) {
  try {
    const m = fs.readFileSync(abs, 'utf8').match(/^#\s+(.+)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function takenNames(guides) {
  const taken = new Set();
  for (const g of guides) {
    taken.add(String(g.id).toLowerCase());
    for (const a of g.aliases || []) taken.add(String(a).toLowerCase());
  }
  return taken;
}

function formatGuideListLines(guides, { width } = {}) {
  const w = width != null ? width : Math.max(...guides.map((g) => g.id.length), 4);
  const kb = (n) => `${Math.max(1, Math.round(n / 1024))}K`.padStart(5);
  return guides.map((g) => `  ${g.id.padEnd(w)} ${kb(g.bytes)}  ${g.title}`);
}

function buildReferenceIndexText(refGuides) {
  const lines = [
    '# Reference pages (moved out of the README)',
    '',
    'The long reference sections that used to live in README.md now live under',
    '`docs/reference/` (plus a few sibling pages). Print any of them with',
    '`aflt guide <name>`.',
    '',
    ...formatGuideListLines(refGuides),
    '',
    'See also the Docs table in the README (`aflt guide readme`).',
    '',
  ];
  return lines.join('\n');
}

function buildReadmeAppendix(refGuides) {
  const lines = [
    '---',
    '',
    '## Reference pages (moved out of this README; read with aflt guide <name>)',
    '',
    'The long sections that used to live in this README are printable from the CLI:',
    '',
  ];
  for (const g of refGuides) {
    lines.push(`- \`aflt guide ${g.id}\` — ${g.title}`);
  }
  lines.push('');
  return lines.join('\n');
}

function referenceGroupGuides(guides) {
  return guides.filter((g) => g.group === GROUP_REFERENCE && g.id !== 'reference');
}

/** All guides present in this install, with absolute path and GitHub URL. */
function listGuides({ root = PKG_ROOT } = {}) {
  const version = packageVersion(root);
  const ref = version ? `v${version}` : 'main';
  const out = [];
  const add = (g) => {
    const abs = path.join(root, g.file);
    if (!fs.existsSync(abs)) return;
    out.push({
      ...g,
      aliases: g.aliases || [],
      group: g.group || GROUP_GUIDES,
      path: abs,
      url: `${REPO_URL}/blob/${ref}/${g.file}`,
      bytes: fs.statSync(abs).size,
    });
  };
  STATIC_GUIDES.forEach(add);
  const tutDir = path.join(root, 'docs', 'tutorial');
  let chapters = [];
  try {
    chapters = fs.readdirSync(tutDir).filter((f) => /^\d+-.+\.md$/.test(f)).sort();
  } catch {
    /* no tutorial shipped */
  }
  for (const f of chapters) {
    const stem = f.replace(/\.md$/, '');
    const [num, ...rest] = stem.split('-');
    const slug = rest.join('-');
    add({
      id: `tutorial/${stem}`,
      file: `docs/tutorial/${f}`,
      title: firstHeading(path.join(tutDir, f)) || stem,
      aliases: [`tutorial/${num}`, `tutorial/${slug}`, `tutorial-${num}`],
    });
  }
  let howTos = [];
  try {
    howTos = fs.readdirSync(path.join(root, 'docs', 'how-to')).filter((f) => f.endsWith('.md')).sort();
  } catch {
    /* none shipped */
  }
  for (const f of howTos) {
    const stem = f.replace(/\.md$/, '');
    add({
      id: `how-to/${stem}`,
      file: `docs/how-to/${f}`,
      title: firstHeading(path.join(root, 'docs', 'how-to', f)) || stem,
    });
  }

  const taken = takenNames(out);
  const refDir = path.join(root, 'docs', 'reference');
  let refFiles = [];
  try {
    refFiles = fs.readdirSync(refDir).filter((f) => f.endsWith('.md')).sort();
  } catch {
    /* none shipped */
  }
  for (const f of refFiles) {
    const stem = f.replace(/\.md$/, '');
    const aliases = [];
    if (!taken.has(stem.toLowerCase())) {
      aliases.push(stem);
      taken.add(stem.toLowerCase());
    }
    add({
      id: `reference/${stem}`,
      file: `docs/reference/${f}`,
      title: firstHeading(path.join(refDir, f)) || stem,
      aliases,
      group: GROUP_REFERENCE,
    });
  }
  for (const g of MOVED_STATIC_GUIDES) {
    add({ ...g, group: GROUP_REFERENCE });
  }

  const refGuidesForIndex = referenceGroupGuides(out);
  const indexText = buildReferenceIndexText(refGuidesForIndex);
  const refAbs = refDir;
  out.push({
    id: 'reference',
    title: 'Index of reference pages moved out of the README',
    aliases: ['reference-index'],
    group: GROUP_REFERENCE,
    virtual: true,
    path: refAbs,
    url: `${REPO_URL}/tree/${ref}/docs/reference`,
    bytes: Buffer.byteLength(indexText, 'utf8'),
    // Keep generated text stable for this listGuides call (same guide set).
    _text: indexText,
  });

  // Keep the virtual index first within the reference group for listing order.
  const firstRef = out.findIndex((g) => g.group === GROUP_REFERENCE);
  if (firstRef >= 0) {
    const idx = out.findIndex((g) => g.id === 'reference');
    if (idx > firstRef) {
      const [virt] = out.splice(idx, 1);
      out.splice(firstRef, 0, virt);
    }
  }

  return out;
}

/** Resolve an id or alias (case-insensitive). Returns { guide } or { error, candidates }. */
function findGuide(query, opts = {}) {
  const q = String(query || '').trim().toLowerCase();
  const guides = listGuides(opts);
  if (!q) return { error: 'guide name required', candidates: guides };
  const exact = guides.find((g) => g.id === q || g.aliases.includes(q));
  if (exact) return { guide: exact };
  const partial = guides.filter((g) => g.id.includes(q));
  if (partial.length === 1) return { guide: partial[0] };
  return {
    error: partial.length ? `ambiguous guide "${query}"` : `unknown guide "${query}"`,
    candidates: partial.length ? partial : guides,
  };
}

function readGuide(guide) {
  return fs.readFileSync(guide.path, 'utf8');
}

/**
 * Text printed by `aflt guide <name>` (and `--json` `.text`). File-backed guides
 * return file contents; the virtual reference index is generated; `readme` gets
 * a generated appendix listing reference-group guides. `--path` / `--url` still
 * use the guide's path/url fields (README file; docs/reference dir for the index).
 */
function readGuideText(guide, opts = {}) {
  if (guide && guide.virtual) {
    if (guide._text) return guide._text;
    const guides = listGuides(opts);
    return buildReferenceIndexText(referenceGroupGuides(guides));
  }
  if (guide && guide.id === 'readme') {
    const body = readGuide(guide);
    const guides = listGuides(opts);
    // Include the virtual index in the appendix so readers can find the catalog.
    const refGuides = guides.filter((g) => g.group === GROUP_REFERENCE);
    return body.replace(/\s*$/, '') + '\n\n' + buildReadmeAppendix(refGuides);
  }
  return readGuide(guide);
}

module.exports = {
  listGuides,
  findGuide,
  readGuide,
  readGuideText,
  PKG_ROOT,
  REPO_URL,
  GROUP_GUIDES,
  GROUP_REFERENCE,
};
