'use strict';

/**
 * Guides bundled with the aflt package (`aflt guide`). Agents use this to find
 * loop-guide / tutorial / AGENTS text without guessing where npm installed aflt.
 */

const fs = require('fs');
const path = require('path');

const PKG_ROOT = path.join(__dirname, '..');
const REPO_URL = 'https://github.com/wwlib/aflt';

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

module.exports = { listGuides, findGuide, readGuide, PKG_ROOT, REPO_URL };
