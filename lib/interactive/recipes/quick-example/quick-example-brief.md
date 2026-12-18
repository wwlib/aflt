# Quick CLI example

Build a tiny **zero-dependency Node CLI** that counts lines, words, and
characters in files and stdin — a small `wc`-like tool. Keep the whole
project small enough that a short aflt loop (two build milestones, then eval
and plan-next) can finish in a couple of minutes.

This brief is self-contained. Kickoff and build agents should work only
inside this project folder. Do not special-case aflt itself or copy patterns
from other example projects.

## Product

- One bin entry (for example `quick-cli` / `bin/*.js`) runnable via
  `node bin/…` or `npx`/`npm link` once `package.json` is set up.
- Count **lines**, **words**, and **characters** from one or more file paths
  and from **stdin** when no files (or `-`) are given.
- Sensible flags (at least `--help`; optional `--lines` / `--words` /
  `--chars` or equivalents so callers can ask for a subset). Defaults should
  print a clear, deterministic summary.
- No npm runtime dependencies. Prefer plain Node APIs.
- Ship a short README that explains install and usage with one or two
  examples.

## How we know it is good

- `npm test` runs `node --test` and stays green.
- A simple eval script (for example `node scripts/eval/eval.js --json`) can
  **fail** when the product is wrong: it should exercise the CLI (help,
  file input, stdin) and exit non-zero or report a failing score when checks
  miss. Never `true`, `exit 0`, or `echo ok` as a phase check.
- Deterministic unit/integration tests cover file vs stdin paths and the
  flags you implement.

## Build milestones (exactly two)

### 1. m0 — Scaffold

Create `package.json`, the bin entry, `--help`, README, a `node --test`
harness, and the eval script. A stub CLI that prints help (and maybe
placeholder counts) is fine — **do not** implement full counting yet.
Checks must be real and failable (`npm test` and/or the eval).

### 2. m1 — Feature

Implement real line/word/character counting for files and stdin, with the
flags described above. Keep m0 tests and eval expectations passing; add
tests for the counting cases.

### 3. Eval and stop

After the two build milestones, run a dedicated **eval** milestone (and
**live-eval** only if the loop-init guide requires it for this project).
Then **plan-next**. If tests and eval already pass, plan-next should end
with `{ "done": true }` — no improve rounds are required. The first eval
can already be “good enough.”

Eval / live-eval / plan-next are **not** build phases. Do not combine m0
and m1 into one phase.

## Kickoff (does not build the CLI)

Write `SPEC.md` from this brief, phase prompts, check scripts, and
`.agentfleet/loop.json`, then stop for human review. Do not implement the
CLI yourself.

Loop requirements for the draft:

- **Phase order:** `m0` → `eval-spec` → `m1` → `eval` harness (and live-eval
  if required) → `plan-next`.
- Exactly **one build phase per milestone** (`m0`, `m1`) — two build phases
  total. eval-spec, eval, live-eval, and plan-next are not build phases.
- Give every phase a short human `title` distinct from the id (for example
  `"Scaffold"` / `"Line word char counts"`), so status and the dashboard
  can show `m0 · Scaffold`.
- Real, failable checks on every phase (`npm test` on build steps; use
  `eval.coverage` on eval-spec; `node scripts/eval/eval.js --json` only after the
  eval harness phase creates it). Never noop checks.
- Commit locally after each passed build phase (`onPass` commit when
  allowed). **Never push.**
- Use the **wizard-chosen engine** on the loop definition (do not hardcode
  a different engine).
- `"plannedPhaseGate": "none"` so unattended / “Do not disturb” runs do not
  wait for plan-next approval.
- Protected paths must include `.agentfleet/**`, `eval/fixtures/**`, and
  `scripts/eval/**`, with `pathFromPhase` locking fixtures after eval-spec and
  `scripts/eval/**` after eval (see loop guide §9).
- Gate the first feature milestone after eval-spec when the loop uses an eval
  contract.
- Default budgets are **unlimited** (no limits): omit `budget.maxPhases`,
  `budget.maxRuns`, `budget.maxHours`, and `budget.maxTokens`. Only set a
  numeric cap when the setup variables give an explicit positive number.
- Do not switch to plan mode. Never use `pkill` / `killall`; only SIGTERM
  exact PIDs this session started.

Leave implementation details to the build agents. Keep the draft short and
faithful to these milestones.
