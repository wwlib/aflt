# How to write an aflt loop

You are drafting an **aflt loop**: a JSON file that runs a coding project as a
series of phases. Each phase is an agent prompt followed by a check command.
A phase passes only when its check passes; on failure the agent gets the check
output and up to `maxFixAttempts` tries to fix it. These rules come from real
runs. Follow them unless the project docs clearly say otherwise.

When `docs/guidance/*.md` exists (or SPEC.md points at it), **elaborate that
brief** into fixtures, scorer scripts, and phase order. Human guidance wins over
the defaults in this guide.

## 1. Tests and eval come first (M0)

- The **first agent phase (`m0`) builds the test harness and an eval script**
  before any feature work: a test runner that the project's stack supports,
  at least one real smoke test, and an eval script (for example
  `scripts/eval.js`, or the project's equivalent) that measures what the spec
  says "working" means and prints a machine-readable result such as
  `{"overall": 87.5, ...}`.
- `m0`'s check runs the tests **and** the eval, so the harness is proven before
  anything else is built.
- Use the spec's "how do we know it works" section to decide what the eval
  measures. If the spec is vague, the eval should at least run the program
  end-to-end and check its output.

## 2. Definition of done

A **phase** is done only when all of the following succeed:

1. Its agent run exits cleanly (script phases skip this — the eval command is the step).
2. Its `eval` passes (`exitCode` / `passRegex` / `minOverall` / `minTiers` / `noRegress` / coverage as configured).
3. Any `gate: "approve"` for that phase is approved.
4. Its `onPass` action (`commit` / `merge` / `push`) succeeds when configured — a failed commit or merge **fails the phase** (or escalates to `needs_human` when `escalation` is set). `nothing to commit` still counts as success.

Optional per-phase **`title`** is a short human label (distinct from `id`), for example `"NPCs and dialog"`. Non-empty string, max length 200; shown in `loop status` and the Loops UI as `id · title` (id alone when omitted). Planned phases from plan-next may include it too.

Optional per-phase **`acceptance`** (alias **`acceptanceCriteria`**) is a short human-readable definition of done for that phase. When both keys are present they must match after trim; max length 4000. The text is appended to run and fix prompts under “Acceptance criteria (definition of done for this phase)”, and appears in `loop status` / validate / dry-run / the Loops phase cards (hover/expand). Planned phases from plan-next may include it too.

Loop-level **`acceptance`** (alias `acceptanceCriteria`) plus optional **`acceptanceEval`** define done for the **whole loop** after the last phase.

## 3. Every phase has a real check

- Every `run` and `script` phase has an `eval.command` that can actually fail:
  the test suite (`npm test`, `node --test`, `pytest`, `go test ./...`), the
  eval script, a build, or a specific file/grep check.
- **Never** use a check that always passes (`true`, `exit 0`, `echo ok`, `ls`).
  aflt refuses drafts with such checks.
- Later milestones re-run the whole test suite, so earlier work stays green.
  The milestone that matters most for quality also runs the eval
  (`... && node scripts/eval.js --json`) and can require a score with
  `eval.minOverall`, per-tier `eval.minTiers`, and optional `eval.noRegress`
  (or legacy `passRegex`).
- Give slow checks a `timeoutSec` (default 300).

## 4. Script phases need no AI call

- Use `"type": "script"` for steps that are just a command: copying seed files,
  installing dependencies, running a benchmark. A script phase has an `eval`
  command (the step itself) and **no** `prompt`/`promptFile`. It costs nothing.
- Never make a script phase start AI work (`aflt spawn`, `aflt run`, an engine
  CLI). Put AI work in a `run` phase, and rounds decided at run time in a
  `plan-next` phase, so the runner can retry, fail over, gate and budget it.
- Script phases may set `eval.infraRetries` (and optional `infraExitCodes` /
  `infraPattern`) so a single infrastructure timeout (for example a live eval
  backend) retries instead of failing the whole loop.
- When a phase needs another loop's output (same space), declare
  `"waitFor": [{ "loop": "a", "phase": "publish" }]` (or a `path` with
  `changedSince`) instead of busy-waiting inside the eval command. The runner
  waits before the agent step, with no agent call and no attempt used.

## 5. Milestones

- Split the spec into 3 to 6 milestones after `m0` (`m1`, `m2`, ...). Each one
  is a coherent slice that leaves the tests green. Prefer fewer, larger
  milestones: every phase re-reads context and costs tokens. When a brief lists
  numbered milestones, write **one build phase per milestone** (do not merge
  them); eval-spec, eval, live-eval, and plan-next are separate and are not build phases.
- Put each milestone's prompt in its own file under the prompts folder you
  are told about, and point the phase at it with `promptFile` (path relative
  to the loop JSON). A prompt says what to build, which tests to add, what the
  check runs, and "do not push; do not switch to plan mode".
- Set `"force": true` on phases that edit files (agents need write tools),
  `"onPass": "commit"` to commit after each passed phase (needs
  `"allow": {"commit": true}`), and `maxFixAttempts` 2 or 3.
- Give long milestones a phase `timeoutSec` (for example 1800 to 5400).

## 6. Models: cheap for building, strong for judging

- Set the loop's top-level `"model"` to the **cheap build model** you are
  given. Build milestones inherit it, so leave their `model` unset.
- Set `"model"` on the `plan-next` phase to the **strong planning model** you
  are given. Only judgment phases (planning, reviewing) get the strong model.
- **eval-spec** (§9) may set its own per-phase `"model"` when fixture writing
  should use a different model family than feature builds.
- Set top-level `"improveModel"` to the cheap build model, so the improve
  rounds that plan-next creates do not run on the expensive planner model.
- Group phases by model (all builds, then planning). Every switch between
  models loses the prompt cache, so do not alternate.

## 7. Budget caps

- Optional `budget` caps: `maxRuns` (agent runs, including fix attempts),
  `maxHours` (active run time), `maxPhases` (total phases including the
  ones plan-next adds), and `maxTokens` (rollup from engine usage; skipped
  when the engine recorded no token total). **Omit any cap that should be
  unlimited** — do not invent a default (`maxRuns` 30, `maxHours` 4,
  `maxPhases` equal to defined phases plus 3, `maxTokens` 5_000_000, or
  similar). Only set a field when the setup variables / human brief give an
  explicit positive number. A missing field means no cap: plan-next may
  insert phases freely, and the runner will not stop on that dimension.
- Copilot bills AI credits per token; keep prompts short and phases few.
- After a loop **completes**, append more phases with
  `aflt loop continue <name|file>` (same name; passed phases are skipped).
  `maxPhases` still counts **all** phases; `maxRuns` / `maxHours` / `maxTokens`
  reset for that continuation. Do not invent a new loop name just to add a
  milestone — edit the file and continue. Use a new name + `--allow-existing`
  only for a separate track; use `--fresh` only to wipe progress.

## 8. Improve rounds (optional, recommended when there is an eval)

- End with one `"type": "plan-next"` phase (`"onPass": "none"`,
  `"maxFixAttempts": 2`, `"force": true` so it can write its plan file). After the milestones it reads the eval history and
  proposes improvement phases (`improve-r1`, ...).
- Set `"targetOverall": 95` (or `eval.targetOverall`) on plan-next when the
  spec names a target; the loop skips the planner AI call when the last **live**
  line of `eval/history.jsonl` already meets the target.
- Cap improve rounds at **3** in the plan-next prompt ("stop after 3
  improve rounds, or when the eval score stops improving or reaches the
  target"). Set `budget.maxPhases` only when the setup variables / brief
  give an explicit cap (typically defined phases plus 3). If `maxPhases`
  is omitted (unlimited / no limits), still stop after 3 improve rounds
  from the prompt — do not invent a numeric cap to enforce it.
- Set `"plannedPhaseGate": "none"` so the improve rounds run unattended,
  unless the user asked to approve every round. When setup variables say
  `plannedPhaseGate=none` (Do not disturb), also omit phase-level
  `"gate": "approve"` on the plan-next planner itself and on other phases —
  `plannedPhaseGate` alone does not clear a gate on the planner phase.

## 9. Eval contract (eval-first default)

### Eval-first (recommended)

Split eval so fixtures are written **before** feature code:

1. **`eval-spec`** — right after `m0`, **before** the first feature milestone.
   Write **`eval/fixtures/**`** from `SPEC.md` and human guidance only (no feature
   implementation). Optional per-phase **`model`**. Put **`eval.coverage`** here.
2. **Feature milestones** (`m1`, …) — each check may run mock eval when a harness
   exists; mock scores should rise as features land.
3. **`eval`** — after features: build **`scripts/eval/**`** to run **locked**
   fixtures. **Do not edit fixtures** in this phase or in fix attempts later.
4. **`live-eval`** — script immediately after **`eval`**.

Lock paths with **`protected.pathFromPhase`**:

```json
"protected": {
  "paths": [".agentfleet/**", "eval/fixtures/**", "scripts/eval/**"],
  "fromPhase": "eval",
  "pathFromPhase": {
    "eval/fixtures/**": "eval-spec",
    "scripts/eval/**": "eval",
    ".agentfleet/**": "eval-spec"
  }
}
```

**Spec vs fixtures vs code** — when the locked fixture disagrees with the built
backend because the spec was ambiguous, **do not “fix” by editing fixtures**
after eval-spec. Fail with a clear message and use **`gate: "approve"`** or
operator **`needs_human`** so a human picks spec change, a deliberate eval-spec
re-run, or code changes.

### Legacy combined eval milestone

Many older projects use one **eval milestone** after the real backend exists
that builds fixtures and harness together (single `protected.fromPhase` on that
phase id). `aflt loop init` still accepts that layout.

- Build `eval/fixtures/transcript.json`, `scripts/eval/eval.js`, and tests with
  mock mode (fast, deterministic) and optional `--live` against the real model
  backend.
- Eval JSON shape (printed to stdout on success):

```json
{
  "overall": 87.5,
  "mode": "mock",
  "tiers": { "<tier-a>": 100, "updates": 80 },
  "probes": [{ "id": "p1", "tier": "<tier-a>", "score": 100 }],
  "weakest": "<tier-b>"
}
```

- **Tiers and weights** — define tier names and weights in the project scorer;
  `overall` is the weighted summary (0–100).
- **Checks** — prefer `eval.minOverall`, `eval.minTiers` (per-tier floors), and
  `eval.noRegress` (compare to the previous live line in `eval/history.jsonl`)
  instead of fragile regexes. Legacy `passRegex` still works when the contract
  fields are omitted.
- **Score output rule** — with `minOverall` / `minTiers` / `noRegress`, the
  check's stdout should end with exactly one JSON score object. Other output
  (test reports, progress) may come before it; send logs to stderr or a file.
  aflt parses stdout first (the last complete object with `overall`, `tiers` or
  `score`, any nesting depth), then stderr. When no score JSON is found the
  phase fails with `eval output contained no parseable score JSON (…)`.
- **Fixture tier coverage** — on **eval-spec** (eval-first) or the combined
  **eval milestone** (legacy): before protected paths lock fixtures, seed **every tier** named in human guidance
  (use the tier names your scorer defines — for example memory `facts`,
  `updates`, multihop, and so on). Each tier needs at least **3 probes** in
  the fixture file by default (`eval.coverage.minCasesPerTier`). When the
  `updates` tier exists, probes need **multi-step update chains** (explicit
  `chain` / `update_chain` ids shared by 2+ update probes, or ordered
  fact→correction pairs in the same session — distinct sessions alone do not
  count) and partial corrections (update probes with `forbid`). Set on the
  eval phase check:

```json
"eval": {
  "command": "npm test && node scripts/eval/eval.js --json",
  "coverage": {
    "tiers": ["<tier-a>", "<tier-b>", "updates"],
    "minCasesPerTier": 3,
    "minUpdateChains": 2,
    "fixture": "eval/fixtures/transcript.json"
  }
}
```

  Optional `eval.coverage.command` runs a project script instead of (or in
  addition to) the built-in probe counter. If any tier is below the minimum, the
  eval phase **fails with fix attempts** so fixtures are complete before
  protected paths take effect.
- **Mock gate** — every feature milestone after fixtures exist runs mock
  `node scripts/eval/eval.js --json` when the harness is available.
- **Freeze eval assets** — eval-first: `pathFromPhase` as above. Legacy: one
  `"protected": { "paths": [".agentfleet/**", "eval/fixtures/**", "scripts/eval/**"], "fromPhase": "<eval-milestone-id>" }`
  so only that milestone (and earlier phases) could write those paths; later
  phases and improve rounds must not edit them. Protect scorer code and
  fixtures (`scripts/eval/**`, `eval/fixtures/**`, `eval/*.mjs`), not all of
  `eval/**`. Entries are evaluated in order (last match wins); `!pattern`
  excludes a path again. `eval/history.jsonl` is never protected unless listed
  exactly, so the live eval may append to it.
- **Live eval script phase** — add `"type": "script"` with
  `eval.command: node scripts/eval/eval.js --json --live --write`,
  `eval.minOverall` and/or `eval.minTiers` and/or `eval.noRegress` (not
  `passRegex` alone), `eval.infraRetries: 1`, a generous `timeoutSec`, and
  `"onPass": "commit"` so each live score line in `eval/history.jsonl` lands in
  its own phase commit (completed loops stay clean; later milestones do not pick
  up an uncommitted history file). It costs no AI tokens.
- **Eval integrity** — the milestone that builds the eval also writes the
  scorer; mock mode should not score 100 on an empty app (prove the eval can
  fail). `forbid` checks should be negation-aware or judge-confirmed (a reply
  that warns about a stale value, e.g. “no shrimp paste”, is not a forbid hit).

## 10. Approval gate

**Eval-first:** put `"gate": "approve"` on the **first feature milestone** after
eval-spec so a human reviews fixtures before feature work.

**Legacy:** when a **live-eval** script runs before features, it must sit
**immediately after** the combined eval milestone and **before** the approval
gate. Put `"gate": "approve"` on the phase **right after live-eval** (otherwise
right after the eval milestone, or after `m0` when there is no eval contract).
- Protected-path baselines are recorded **after** approval, so edits to
  `loop.json` during the gate wait are allowed.

## 11. Keep the loop inside the project

- Every check command runs files inside the project (`npm test`,
  `node scripts/eval/eval.js`). No `../` paths and no scripts from other
  folders: when such a file is missing, agents go searching the disk for it.
- Start each phase prompt with: "Work only inside this repository; do not read
  or copy files from other folders on disk."
- Prompt files live under `.agentfleet/prompts/` and are referenced relative
  to the loop JSON.

## 12. Shape

```json
{
  "name": "my-app",
  "project": "my-app",
  "cwd": ".",
  "engine": "cursor",
  "model": "<cheap build model>",
  "improveModel": "<cheap build model>",
  "goal": "<one paragraph from SPEC.md>",
  "acceptance": "<how we know it works, from SPEC.md>",
  "plannedPhaseGate": "none",
  "workdir": { "mode": "project" },
  "protected": {
    "paths": [".agentfleet/**", "eval/fixtures/**", "scripts/eval/**"],
    "fromPhase": "eval",
    "pathFromPhase": {
      "eval/fixtures/**": "eval-spec",
      "scripts/eval/**": "eval",
      ".agentfleet/**": "eval-spec"
    }
  },
  "allow": { "commit": true, "merge": false, "push": false },
  "budget": { "maxRuns": 30, "maxHours": 4, "maxPhases": 12 },
  "phases": [
    { "id": "m0", "title": "Scaffold", "promptFile": "prompts/m0.md", "force": true, "maxFixAttempts": 3,
      "acceptance": "Test harness exists; npm test passes; onPass commit succeeds.",
      "onPass": "commit", "timeoutSec": 1800,
      "eval": { "command": "npm test", "timeoutSec": 600 } },
    { "id": "eval-spec", "title": "Eval fixtures from spec", "promptFile": "prompts/eval-spec.md",
      "model": "<optional fixture model>", "force": true, "onPass": "commit",
      "acceptance": "Fixtures encode SPEC tiers; eval.coverage passes; no feature code.",
      "eval": { "command": "node scripts/eval/check-fixture-coverage.js",
        "coverage": { "tiers": ["<tier-a>", "<tier-b>", "updates"],
          "minCasesPerTier": 3, "minUpdateChains": 2 } } },
    { "id": "m1", "title": "Feature milestone", "promptFile": "prompts/m1.md", "gate": "approve", "force": true,
      "acceptance": "First feature milestone; gate approved; onPass commit succeeds.",
      "maxFixAttempts": 3, "onPass": "commit",
      "eval": { "command": "npm test && node scripts/eval/eval.js --json" } },
    { "id": "eval", "title": "Eval harness", "promptFile": "prompts/eval.md", "force": true, "onPass": "commit",
      "acceptance": "Harness runs locked fixtures; do not edit eval/fixtures; onPass commit succeeds.",
      "eval": { "command": "npm test && node scripts/eval/eval.js --json" } },
    { "id": "live-eval", "title": "Live eval", "type": "script",
      "acceptance": "Live eval writes a history line with overall and does not regress; onPass commit succeeds.",
      "onPass": "commit",
      "eval": { "command": "node scripts/eval/eval.js --json --live --write",
        "minOverall": 0, "noRegress": true, "infraRetries": 1, "timeoutSec": 1800 } },
    { "id": "plan-next", "title": "Plan next", "type": "plan-next", "model": "<strong planning model>",
      "acceptance": "Planner writes done:true or the next improve phase(s) with project-local checks.",
      "targetOverall": 95, "promptFile": "prompts/plan-next.md", "maxFixAttempts": 2,
      "onPass": "none", "force": true }
  ]
}
```

`cwd` is `"."`: the loop runs in the folder where `aflt loop start` is run
(the project root). Check commands run there too. `"workdir": { "mode":
"project" }` lets the loop run in the project's own repo (non-empty, holding
the loop file) as long as the git tree is clean.