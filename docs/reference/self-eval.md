# Self-eval: measure, score, improve

[← README](../../README.md)

See also: [tutorial 10 — eval and self-improvement](../tutorial/10-eval.md), [self-improve runbook](../self-improve-runbook.md), [self-improving loop design](../self-improving-loop-design.md).

## Self-eval measure + score + improve (milestones E1–E3)

Opt-in hermetic measurement, deterministic scoring, and a self-improve loop. Never touches the real `~/.agentfleet`, live engines, or Herdr from measure/score/gate/plateau.

```bash
aflt eval measure                  # writes eval/results/<timestamp>.json
aflt eval measure --json --out /tmp/aflt-eval
aflt eval score                    # score latest results vs eval/RUBRIC.md; append eval/history.jsonl
aflt eval score --write-baseline   # also record eval/improve-baseline.json (maxRounds default 3)
aflt eval score path/to/results.json --json --history /tmp/aflt-history.jsonl
aflt eval report [--json]          # latest score + trend from history
aflt eval gate [--json]            # RUBRIC GUARD: fail if rubric/scoring paths changed
aflt eval gate --improve --json    # suite green + score >= baseline + RUBRIC GUARD
aflt eval plateau [--json]         # stop=true on plateau or max rounds
aflt loop validate examples/loops/self-improve.json
# After preparing the clean worktree described in the runbook:
# aflt loop run examples/loops/self-improve.json --dry-run
```

**Measure (E1):** suite pass/fail/skip + per-file duration, flake vs hard-fail (failures rerun once), best-effort coverage (`node --test --experimental-test-coverage` + path-based NDJSON reporter; unavailable → recorded, not a measure failure), sandboxed CLI smoke (read-only / `--dry-run` only), and dashboard `/api` contract checks (`/api/state`, `/api/loops`, …) with reliable server shutdown.

**Score (E2):** reads measure JSON + repo files against human-owned [`eval/RUBRIC.md`](../../eval/RUBRIC.md) (weights sum to 100 → overall 0–100). Qualitative grading is opt-in (`--qualitative`) and always skipped under `AGENTFLEET_TEST` / `AFLT_EVAL_SKIP_QUALITATIVE` — default path never calls engines. `aflt eval gate` exits non-zero if protected paths (`eval/RUBRIC.md`, `scripts/eval/score.js`, `scripts/eval/rubric.js`) change; improvement loops must fail this gate.

**Improve (E3):** [`examples/loops/self-improve.json`](../../examples/loops/self-improve.json) runs preflight → measure → score + baseline → `plan-next` (one highest-value small fix with tests; must not touch the rubric/scorer) → build → remeasure/score → `aflt eval gate --improve`. Stops after max rounds (default 3) or when `aflt eval plateau` reports a non-improving score. The current definition uses a separate clean worktree, ordered engine failover, protected paths, cheap-first verification tiers, and `needs_human` escalation. `plannedPhaseGate: "none"` permits autonomous phases; **`allow.commit: true`** permits local commits on passing improve-gate phases with `commitGate.mode: "observe"` stamps. Merge and push stay disabled. Inspect the definition and follow [the runbook](../self-improve-runbook.md) before running it. Generated `eval/results/`, `eval/history.jsonl`, and `eval/improve-baseline.json` are gitignored.
