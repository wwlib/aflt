'use strict';

/**
 * Sealed holdout layout, encryption, score-only reporting, and status.
 * Answers never appear on stdout from score(); only aggregate JSON.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const META_FILE = '.aflt-holdout.json';
const INDEX_FILE = 'public/index.json';
const SEALED_ENC = 'sealed/answers.enc';
const STAGING_ANSWERS = 'sealed/answers.json';
const KEYS_DIR = path.join(os.homedir(), '.aflt-holdout-keys');

const SCORE_SCHEMA_VERSION = 1;

function isGitRoot(dir) {
  const gitPath = path.join(dir, '.git');
  if (!fs.existsSync(gitPath)) return false;
  try {
    const st = fs.statSync(gitPath);
    if (st.isDirectory()) return true;
    if (st.isFile()) {
      const line = fs.readFileSync(gitPath, 'utf8').split('\n')[0].trim();
      return line.startsWith('gitdir:');
    }
  } catch (_) {
    /* not a git root */
  }
  return false;
}

function findGitRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (isGitRoot(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function pathInsideDir(child, root) {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function realpathExisting(p) {
  const resolved = path.resolve(p);
  let cur = resolved;
  for (;;) {
    try {
      if (fs.existsSync(cur)) return fs.realpathSync(cur);
    } catch (_) {
      /* try parent */
    }
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    cur = parent;
  }
}

const CANONICAL_PATH_MAX_DEPTH = 64;

/**
 * Intended key file location for repo checks: follow symlinks (including
 * dangling symlink leaves via readlink) and resolve existing prefixes with realpath.
 */
function canonicalPathForCheck(p, state) {
  const visited = state?.visited ?? new Set();
  const depth = state?.depth ?? 0;
  if (depth > CANONICAL_PATH_MAX_DEPTH) {
    throw new Error('holdout key path: too many symlink components');
  }
  const abs = path.resolve(p);
  const absKey = abs.split(path.sep).join('/');
  if (visited.has(absKey)) {
    throw new Error('holdout key path: symlink loop');
  }
  const { root } = path.parse(abs);
  const components = abs.slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  for (let i = 0; i < components.length; i += 1) {
    current = path.join(current, components[i]);
    let st;
    try {
      st = fs.lstatSync(current);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      const parent = path.dirname(current);
      let parentBase = parent;
      try {
        if (fs.existsSync(parent)) parentBase = fs.realpathSync(parent);
      } catch (_) {
        /* use unresolved parent */
      }
      return path.join(parentBase, ...components.slice(i));
    }
    if (st.isSymbolicLink()) {
      const here = current.split(path.sep).join('/');
      if (visited.has(here)) {
        throw new Error('holdout key path: symlink loop');
      }
      visited.add(here);
      const link = fs.readlinkSync(current);
      const linkAbs = path.isAbsolute(link) ? link : path.join(path.dirname(current), link);
      const rest = components.slice(i + 1);
      const combined = rest.length ? path.join(linkAbs, ...rest) : linkAbs;
      return canonicalPathForCheck(combined, { visited, depth: depth + 1 });
    }
  }
  try {
    return fs.realpathSync(current);
  } catch (_) {
    return current;
  }
}

/** Create dir and ancestors if missing; chmod 0700 only on dirs this call creates. */
function ensureDir700IfCreated(dir) {
  const resolved = path.resolve(dir);
  if (fs.existsSync(resolved)) return;
  const parent = path.dirname(resolved);
  if (parent !== resolved && !fs.existsSync(parent)) {
    ensureDir700IfCreated(parent);
  }
  fs.mkdirSync(resolved, { mode: 0o700 });
  try {
    fs.chmodSync(resolved, 0o700);
  } catch (_) {
    /* best-effort */
  }
}

function assertKeyOutsideRepo(keyPath, holdoutRoot) {
  const repo = findGitRoot(holdoutRoot);
  if (!repo) return null;
  const repoReal = fs.realpathSync(path.resolve(repo));
  let keyReal;
  try {
    keyReal = canonicalPathForCheck(keyPath);
  } catch (e) {
    return String(e.message || e);
  }
  if (pathInsideDir(keyReal, repoReal)) {
    return 'holdout key path must not be inside the git repository (use the default ~/.aflt-holdout-keys path or a location outside the project)';
  }
  return null;
}

function expandUser(p) {
  if (!p || typeof p !== 'string') return p;
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  if (p === '~') return os.homedir();
  return p;
}

function holdoutDir(dir) {
  return path.resolve(expandUser(dir));
}

function metaPath(dir) {
  return path.join(holdoutDir(dir), META_FILE);
}

function keyFileForDir(dir) {
  const hash = crypto.createHash('sha256').update(holdoutDir(dir)).digest('hex').slice(0, 16);
  return path.join(KEYS_DIR, `${hash}.key`);
}

function readMeta(dir) {
  const f = metaPath(dir);
  if (!fs.existsSync(f)) return null;
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeMeta(dir, meta) {
  const f = metaPath(dir);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
}

function generateKey() {
  return crypto.randomBytes(32);
}

function loadKey(keyPath) {
  const buf = fs.readFileSync(keyPath);
  if (buf.length < 32) throw new Error('holdout key file is too short');
  return buf.slice(0, 32);
}

function encryptAnswers(key, plaintextUtf8) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintextUtf8, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]);
}

function decryptAnswers(key, blob) {
  const buf = Buffer.isBuffer(blob) ? blob : fs.readFileSync(blob);
  if (buf.length < 28) throw new Error('encrypted holdout blob is too short');
  const iv = buf.slice(0, 12);
  const tag = buf.slice(12, 28);
  const data = buf.slice(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function initHoldout(dir, opts = {}) {
  const root = holdoutDir(dir);
  fs.mkdirSync(path.join(root, 'public'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sealed'), { recursive: true });
  const keyPath = opts.keyPath ? path.resolve(expandUser(opts.keyPath)) : keyFileForDir(root);
  const keyErr = assertKeyOutsideRepo(keyPath, root);
  if (keyErr) return { ok: false, error: keyErr };
  if (!opts.keyPath || keyPath.startsWith(KEYS_DIR + path.sep) || keyPath === KEYS_DIR) {
    ensureDir700IfCreated(KEYS_DIR);
  }
  ensureDir700IfCreated(path.dirname(keyPath));
  if (!fs.existsSync(keyPath)) {
    fs.writeFileSync(keyPath, generateKey(), { mode: 0o600 });
  } else {
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch (_) {
      /* best-effort */
    }
  }
  const gitignore = path.join(root, '.gitignore');
  const lines = [
    'sealed/answers.json',
    'sealed/answers.enc',
    'sealed/staging/',
    '.aflt-holdout.json',
  ];
  if (!fs.existsSync(gitignore)) {
    fs.writeFileSync(gitignore, lines.map((l) => `${l}\n`).join(''), 'utf8');
  }
  if (!fs.existsSync(path.join(root, 'public', 'index.json'))) {
    fs.writeFileSync(
      path.join(root, 'public', 'index.json'),
      JSON.stringify({ version: 1, cases: [] }, null, 2) + '\n',
      'utf8'
    );
  }
  const meta = {
    version: 1,
    keyPath,
    createdAt: new Date().toISOString(),
    sealedAt: null,
    caseCount: 0,
    controls: 0,
    lastScore: null,
  };
  writeMeta(root, meta);
  return { ok: true, dir: root, keyPath, meta };
}

function loadIndex(root) {
  const f = path.join(root, INDEX_FILE);
  if (!fs.existsSync(f)) return { version: 1, cases: [] };
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

function sealHoldout(dir, opts = {}) {
  const root = holdoutDir(dir);
  const meta = readMeta(root);
  if (!meta || !meta.keyPath) return { ok: false, error: 'run aflt holdout init first (missing .aflt-holdout.json)' };
  const staging = path.join(root, STAGING_ANSWERS);
  if (!fs.existsSync(staging)) {
    return { ok: false, error: `missing ${STAGING_ANSWERS}; add answers JSON before sealing` };
  }
  const answers = JSON.parse(fs.readFileSync(staging, 'utf8'));
  const index = loadIndex(root);
  const cases = Array.isArray(index.cases) ? index.cases : [];
  const answerMap = answers && typeof answers === 'object' ? answers : {};
  const merged = cases.map((c) => ({
    id: c.id,
    prompt: c.prompt,
    type: c.type || 'exact',
    control: Boolean(c.control),
  }));
  const missing = merged.filter((c) => answerMap[c.id] == null);
  if (missing.length) {
    return { ok: false, error: `answers missing for: ${missing.map((m) => m.id).join(', ')}` };
  }
  const key = loadKey(meta.keyPath);
  const payload = JSON.stringify({ version: 1, answers: answerMap });
  const encPath = path.join(root, SEALED_ENC);
  fs.writeFileSync(encPath, encryptAnswers(key, payload), { mode: 0o600 });
  if (!opts.keepStaging) {
    try {
      fs.unlinkSync(staging);
    } catch (_) {
      /* ignore */
    }
  }
  index.cases = merged;
  fs.writeFileSync(path.join(root, INDEX_FILE), JSON.stringify(index, null, 2) + '\n', 'utf8');
  const controls = merged.filter((c) => c.control).length;
  meta.sealedAt = new Date().toISOString();
  meta.caseCount = merged.length;
  meta.controls = controls;
  writeMeta(root, meta);
  return { ok: true, sealedAt: meta.sealedAt, caseCount: merged.length, controls };
}

function parsePredictionsFile(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.cases)) return raw.cases;
  if (raw && typeof raw === 'object') {
    return Object.entries(raw).map(([id, answer]) => ({ id, answer }));
  }
  return [];
}

function normalizeVerdict(text) {
  const t = String(text || '')
    .trim()
    .toLowerCase();
  if (/^(yes|true|correct|pass|1)\b/.test(t)) return 'yes';
  if (/^(no|false|incorrect|fail|0)\b/.test(t)) return 'no';
  return null;
}

function judgeOne(prompt, expected, prediction, opts) {
  if (opts.judgeFn) return opts.judgeFn({ prompt, expected, prediction });
  const engine = opts.judgeEngine || process.env.AFLT_HOLDOUT_JUDGE_ENGINE;
  const model = opts.judgeModel || process.env.AFLT_HOLDOUT_JUDGE_MODEL;
  if (!engine) {
    return { ok: false, parseFailure: true, reason: 'no judge engine' };
  }
  const brief =
    'Reply with exactly one word: YES if the prediction matches the expected answer for this task, otherwise NO.\n\n' +
    `Task: ${prompt}\nExpected (reference): ${expected}\nPrediction: ${prediction}`;
  const bin =
    engine === 'copilot'
      ? process.env.AGENTFLEET_COPILOT_BIN || 'copilot'
      : process.env.AGENTFLEET_CURSOR_BIN || 'cursor-agent';
  const argv =
    engine === 'copilot'
      ? [bin, '-p', brief, '--allow-all-tools', '--output-format', 'text']
      : [bin, '-p', brief, '--force', '--output-format', 'text', '--trust'];
  if (model) argv.push('--model', model);
  if (opts.judgeDryRun || process.env.AGENTFLEET_TEST_HERMETIC === '1') {
    return { ok: false, parseFailure: true, reason: 'judge skipped in test' };
  }
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: opts.judgeTimeoutMs || 120000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  const v = normalizeVerdict(out);
  if (!v) return { ok: false, parseFailure: true, reason: 'unparseable judge output' };
  return { ok: v === 'yes', parseFailure: false };
}

function scoreCase(caseMeta, expected, prediction, opts) {
  const pred = prediction != null ? String(prediction) : '';
  const type = (caseMeta && caseMeta.type) || 'exact';
  if (type === 'judge') {
    const j = judgeOne(caseMeta.prompt || caseMeta.id, expected, pred, opts);
    if (j.parseFailure) return { ok: false, judgeParseFailure: true };
    return { ok: Boolean(j.ok), judgeParseFailure: false };
  }
  if (type === 'contains') {
    return { ok: pred.includes(String(expected)), judgeParseFailure: false };
  }
  return { ok: pred.trim() === String(expected).trim(), judgeParseFailure: false };
}

function scoreHoldout(dir, opts = {}) {
  const root = holdoutDir(dir);
  const meta = readMeta(root);
  if (!meta || !meta.keyPath) return { ok: false, error: 'holdout not initialized' };
  const encPath = path.join(root, SEALED_ENC);
  if (!fs.existsSync(encPath)) return { ok: false, error: 'holdout not sealed yet' };
  if (!opts.predictions) return { ok: false, error: '--predictions file is required' };
  const key = loadKey(meta.keyPath);
  let answers;
  try {
    answers = JSON.parse(decryptAnswers(key, fs.readFileSync(encPath)));
  } catch (err) {
    return { ok: false, error: `decrypt failed: ${err.message}` };
  }
  const answerMap = (answers && answers.answers) || answers;
  const index = loadIndex(root);
  const cases = Array.isArray(index.cases) ? index.cases : [];
  const preds = parsePredictionsFile(opts.predictions);
  const predById = new Map(preds.map((p) => [String(p.id), p.answer != null ? p.answer : p.prediction]));
  let correct = 0;
  let judged = 0;
  let judgeParseFailures = 0;
  const perCase = [];
  for (const c of cases) {
    const expected = answerMap[c.id];
    const prediction = predById.has(c.id) ? predById.get(c.id) : '';
    const r = scoreCase(c, expected, prediction, {
      judgeEngine: opts.judgeEngine,
      judgeModel: opts.judgeModel,
      judgeFn: opts.judgeFn,
      judgeDryRun: opts.judgeDryRun,
    });
    if (r.judgeParseFailure) judgeParseFailures += 1;
    if (c.type === 'judge') judged += 1;
    if (r.ok) correct += 1;
    perCase.push({ id: c.id, ok: r.ok, control: Boolean(c.control) });
  }
  const total = cases.length;
  const overall = total ? Math.round((100 * correct) / total) : 0;
  const result = {
    ok: true,
    version: SCORE_SCHEMA_VERSION,
    overall,
    correct,
    total,
    judged,
    judgeParseFailures,
    controls: cases.filter((c) => c.control).length,
    perCase: opts.includePerCase ? perCase : undefined,
  };
  meta.lastScore = {
    at: new Date().toISOString(),
    overall,
    judgeParseFailures,
  };
  writeMeta(root, meta);
  return result;
}

function statusHoldout(dir) {
  const root = holdoutDir(dir);
  const meta = readMeta(root) || {};
  const index = fs.existsSync(path.join(root, INDEX_FILE)) ? loadIndex(root) : { cases: [] };
  return {
    ok: true,
    dir: root,
    caseCount: meta.caseCount || (index.cases && index.cases.length) || 0,
    controls: meta.controls || (index.cases || []).filter((c) => c.control).length,
    sealedAt: meta.sealedAt || null,
    lastScore: meta.lastScore || null,
    keyPath: meta.keyPath ? meta.keyPath.replace(os.homedir(), '~') : null,
  };
}

function substituteHoldoutCommand(template, vars) {
  let s = String(template);
  for (const [k, v] of Object.entries(vars || {})) {
    s = s.split(`{${k}}`).join(v != null ? String(v) : '');
  }
  return s;
}

module.exports = {
  META_FILE,
  INDEX_FILE,
  SEALED_ENC,
  initHoldout,
  sealHoldout,
  scoreHoldout,
  statusHoldout,
  readMeta,
  loadIndex,
  substituteHoldoutCommand,
  decryptAnswers,
  encryptAnswers,
  keyFileForDir,
};