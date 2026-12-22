# 10 — Eval and self-improvement

**Goals**

- Run hermetic `measure` / `score` / `report` / `gate` / `plateau` as documented
- Treat `eval/RUBRIC.md` as human-owned (improvement loops must not edit it)
- Know RUBRIC GUARD and the self-improve example loop
- Know the eval-first loop layout (`eval-spec` before features) and report-only sealed holdouts (`aflt holdout`)
- Never game the checklist

Do **not** edit `eval/RUBRIC.md`, `scripts/eval/score.js`, or `scripts/eval/rubric.js` in this worktree as part of following the tutorial.

## Commands

```bash
aflt eval measure [--json] [--out DIR]
aflt eval score [results-file] [--json] [--history PATH] [--qualitative] \
  [--results-dir DIR] [--write-baseline PATH] [--max-rounds N]
aflt eval report [--json] [--history PATH] [--limit N]
aflt eval gate [--json] [--base REF] [--paths a,b] \
  [--improve] [--baseline PATH] [--results PATH] [--results-dir DIR] \
  [--history PATH] [--score N]
aflt eval plateau [--json] [--baseline PATH] [--history PATH] \
  [--max-rounds N] [--rounds N]
```

Measure never touches real `~/.agentfleet`, live engines, or Herdr. It writes `eval/results/<timestamp>.json` (gitignored; override with `--out DIR`).

Score is deterministic 0–100 from measure JSON + `eval/RUBRIC.md`. Appends one line to `eval/history.jsonl` (override with `--history`). `--qualitative` is opt-in and always skipped when `AGENTFLEET_TEST=1` or `AFLT_EVAL_SKIP_QUALITATIVE=1`; default path never calls live engines.

`--write-baseline` records improve baseline (bare flag → `eval/improve-baseline.json`).

Text measure summary shape:

```text
eval measure ok: eval/results/<timestamp>.json
  suite: pass=… fail=… skip=… flakes=… hardFails=…
  coverage: available|unavailable …
  cliSmoke: ok|FAILED commands=…
  dashboardApi: ok|FAILED …
```

## RUBRIC GUARD and safety

`aflt eval gate` fails if protected paths changed vs `--base` (default `HEAD`):

- `eval/RUBRIC.md`
- `scripts/eval/score.js`
- `scripts/eval/rubric.js`

With `--improve`, also require suite green and score ≥ baseline (self-improve gate).

`aflt eval plateau` reports `stop=true` when the score plateaued vs previous round/baseline or rounds ≥ max (default 3).

**Rules for humans and agents**

- Do not edit the rubric or scoring implementation to raise the score
- Merge / land work only if the full test suite stays green and the score does not drop
- Do not game checklist wording; fix the product under test

## Project loop eval contract (distinct from the self-improve rubric)

Project loops under `aflt loop` use a **different** eval path than `aflt eval
measure` above: the project's own `node scripts/eval/eval.js --json` (or similar)
and phase `eval.*` checks in `.agentfleet/loop.json`. Human briefs live under
[`examples/guidance/`](../../examples/guidance/) and copy into `docs/guidance/` via
`aflt init --guidance FILE`.

**Eval-first is the recommended default.** `aflt loop init` and the wizard
recipes draft `m0` → **`eval-spec`** (fixtures from the spec and guidance, before
any feature code; carries `eval.coverage`) → feature milestones (approval gate on
the first) → **`eval`** (the harness that runs the locked fixtures) →
`live-eval`, with `protected.pathFromPhase` locking fixtures after `eval-spec` and
`scripts/eval/**` after `eval`. A single legacy eval milestone that builds both
is still supported. Layout and rules: [09 — Loops](09-loops.md#eval-first-loops-recommended)
and [`templates/loop-guide.md`](../../templates/loop-guide.md) §9–10.

| Field | Role |
|-------|------|
| `eval.minOverall` | Require minimum `overall` score from eval JSON |
| `eval.minTiers` | Per-tier minimums in the `tiers` object |
| `eval.noRegress` | Fail if live score drops vs previous line in `eval/history.jsonl` |
| `eval.coverage` | On **`eval-spec`** (eval-first) or the legacy **eval milestone**: every listed tier needs ≥ `minCasesPerTier` probes (default 3) in the fixture; optional `minUpdateChains` (default 2 when `updates` is listed) for real multi-step update chains |
| `eval.infraRetries` | On **live-eval** script phases: retry once on infra timeout |
| `protected.pathFromPhase` | Eval-first: lock each glob after its own phase (`eval/fixtures/**` → `eval-spec`, `scripts/eval/**` → `eval`) |
| `protected.fromPhase` | Phase id after which the remaining protected paths lock (`eval` in eval-first; the eval milestone id in the legacy layout) |
| `budget.maxTokens` | Optional cap on total recorded tokens (skipped when usage unknown) |

With `minOverall` / `minTiers` / `noRegress`, the check's stdout should end with exactly one JSON score object; other output may precede it, and logs belong on stderr or in a file. The runner parses the last score-like object in stdout (then stderr) and reports `eval output contained no parseable score JSON (…)` when there is none.

**When a gate fails:** the runner names every gate that failed. The fix prompt sent to the agent starts with a block like this:

```text
Failed gates:
- minTiers.reference (missing_tier): minTiers.reference: tier missing from eval output (needs >= 80) (counts.reference=0: the dataset may have no cases for this tier yet) (the scorer reported ok: true, but this gate failed)
```

The same names appear in the `loop.phase.eval_failed` history line, in `aflt loop status` (`failed gates:`, also while retries run), `--json` (`gateFailures`) and the Loops tab. A missing tier is treated like any other failed gate: the phase keeps retrying up to `maxFixAttempts`, so check the dataset or config that produces the tier before changing source. If the loop then stops for a human, `needs-human.json` carries the same list, and its `lastError` begins with `Failed gates: …`:

```json
"gateFailures": [
  { "gate": "minTiers.reference", "kind": "missing_tier", "reason": "minTiers.reference: tier missing from eval output (needs >= 80) …" }
]
```

Kinds: `no_score_json`, `missing_overall`, `below_min`, `no_tiers`, `missing_tier`, `regressed`, `invalid_regex`, `no_match`.

**live-eval ordering:** eval-first loops run script phase `live-eval` right after the `eval` harness phase (the approval gate is earlier, on the first feature milestone after `eval-spec`). In the legacy layout, `live-eval` runs immediately after the eval milestone, then `gate: "approve"` on the following phase so the human sees a live baseline at the gate. Details: [09 — Loops](09-loops.md) (eval contract + gates), [14 — New project](14-new-project.md).

## Sealed holdout evaluation

A loop that improves itself can overfit the eval it is scored on. A **sealed holdout** is a set of cases whose answers stay encrypted: the loop reports a holdout score every round, but that score never gates a phase or starts a fix attempt (choose on dev, report holdout).

```bash
aflt holdout init ./holdout [--key PATH] [--json]       # public/ + sealed/ layout; the key is written outside the repo, readable only by you
aflt holdout seal ./holdout [--keep-staging] [--json]   # encrypt the answers; publish a score-only index
aflt holdout score ./holdout --predictions preds.json [--judge-engine E] [--judge-model M] [--json]   # score-only JSON, never answers
aflt holdout status ./holdout [--json]                  # cases, controls, seal date, last score
```

A loop wires it in with a `holdout` block (`scorer`, `readDeny`, `report: "every-round"`, `select: false`, optional `judge`). `readDeny` is checked after each agent step from the recorded calls (`runs/<id>/calls.jsonl`, including shell reads): a phase that read a denied path fails, and holdout scoring is unchanged. Full walkthrough: [holdout evaluation](../how-to/holdout-evaluation.md); example: [`examples/loops/holdout-improve/`](../../examples/loops/holdout-improve/README.md); wizard recipe `holdout-improve-example`.

## Self-improve example

`examples/loops/self-improve.json` runs preflight → measure → score + baseline → plan-next (one small fix) → build → remeasure/score → `aflt eval gate --improve`. It uses a separate clean worktree at `~/tmp/aflt-self`, ordered engine failover, protected paths, verification tiers, and `needs_human` escalation.

The current example has `plannedPhaseGate: "none"` and **`allow.commit: true`**; merge and push stay disabled. Passing improve-gate phases may make local commits stamped by `commitGate.mode: "observe"` (warnings/stamps, not enforcement). Inspect the definition before launching it. Worktree preparation and live-run instructions: [self-improve-runbook.md](../self-improve-runbook.md).

```bash
aflt --space tutorial loop validate examples/loops/self-improve.json --json
# Requires the clean worktree described in the runbook; does not create it:
# aflt --space tutorial loop run examples/loops/self-improve.json --dry-run --json
```

Inspect only — do not launch an unattended improve loop against a shared machine from this chapter.

## Try it

Cheap, hermetic checks (no nested full measure required for the exercise):

```bash
aflt space create tutorial   # if needed
aflt --space tutorial eval report --json
aflt --space tutorial eval plateau --json
aflt eval gate --json        # RUBRIC GUARD vs HEAD; run from a clean tree when possible
```

When you intentionally measure in a checkout, prefer a throwaway `--out` dir and never point measure at a live fleet home (measure uses its own throwaway sandbox).
