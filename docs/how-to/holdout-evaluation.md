# Sealed holdout evaluation in self-improving loops

Self-improving loops overfit whatever they optimize on. A practical ladder:

1. **Protected eval paths** — agents cannot edit the harness (`protected.paths` with `source: "base"`).
2. **Eval-first fixtures** — dev scores use fixtures under `eval/fixtures/` with tier coverage.
3. **Sealed holdout** — answers stay encrypted; agents should not read sealed material (`readDeny`); only a score-only command sees plaintext in memory.

### How `readDeny` is enforced

`readDeny` is **not** a live engine sandbox. After each agent step, aflt scans that phase session's `runs/<id>/calls.jsonl` for read-style tool calls (including **shell** commands such as `cat` / `grep` that mention a path). Patterns are matched against both project-relative paths (e.g. `holdout/sealed/**` against the loop `cwd`) and resolved absolute paths. If a denied path was accessed, the **phase fails** with `read denied` (history `loop.phase.read_deny_violation`); holdout scoring is unchanged. Use `readDeny` on its own to block reads even when there is no `holdout` block.

## Three splits

| Split | Role |
|-------|------|
| **Train** | Material the agent may read while building (docs, public cases). |
| **Dev** | Chooses keep/rollback (`eval` gates, improve gates). |
| **Holdout** | Reported every round; **never** gates a phase or triggers fix attempts (`holdout.select: false`). |

Rule of thumb: **choose on dev, report holdout.**

## Sealing

```bash
aflt holdout init ./holdout
# add public/index.json cases and sealed/answers.json (builder only)
aflt holdout seal ./holdout
```

- Encryption key: `~/.aflt-holdout-keys/<hash>.key` (mode `0600`), recorded in `.aflt-holdout.json`.
- After seal, plaintext `sealed/answers.json` is removed; scoring uses `sealed/answers.enc`.
- `aflt holdout score ./holdout --predictions preds.json` prints one JSON object (`overall`, `judgeParseFailures`, …) — never answers.

Wire the scorer into the improving loop:

```json
"holdout": {
  "scorer": "aflt holdout score /path/to/holdout --predictions {predictions}",
  "readDeny": ["/path/to/holdout/**"],
  "report": "every-round",
  "select": false,
  "judge": { "engine": "copilot", "model": "auto" }
}
```

`{predictions}` defaults to `eval/holdout-predictions.json` under the loop `cwd`. The improving loop's eval step should write that file; holdout scoring runs **after** dev eval and does not change pass/fail.

## Novel cases and controls

- Holdout cases should **not** appear in the train/dev catalog (new mechanisms or combinations).
- Include **controls** that look suspicious but are healthy.
- Keep a case only if its fault shows up in **at least 2 of 3** live runs before sealing (manual policy; aflt does not enforce the 2-of-3 rule).

## Judge and parse failures

Free-text cases use `type: "judge"` in `public/index.json`. Pass `holdout.judge` (or `aflt holdout score --judge-engine` / `--judge-model`) so scoring uses a **different model family** than the builder. Inspect `judgeParseFailures` in score JSON before trusting a zero.

## Wiring two loops

Example layout: [examples/loops/holdout-improve](../../examples/loops/holdout-improve/).

1. **Builder loop** — creates cases, runs live checks, `aflt holdout seal`, publishes predictions schema.
2. **Improving loop** — `waitFor` the builder artifact, runs dev eval, writes `eval/holdout-predictions.json`, holdout block reports scores.
3. Keep eval stdout to **one JSON document** per command (dev eval and holdout scorer).

## Pitfalls

- **Holdout never looked at** — if `report` is `never` or the dashboard is ignored, overfitting on dev still wins.
- **Leaked cases** — once a holdout prompt appears in a train/dev prompt or making-of page, rotate the holdout.
- **Judge scores 0** — check `judgeParseFailures` before trusting a collapse in `overall`.
- **Making-of leaks** — `aflt making-of` refuses holdout-builder loops inside the improving project unless `--force`.

See also [self-improving loop design](../self-improving-loop-design.md).