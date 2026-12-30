# 09 — Loops

**Goals**

- Validate and dry-run loop definitions without launching unattended work against a real fleet
- Know how loops run in the background and what the dashboard Loops tab shows
- Recognize approval gates and plan-next
- Inspect the shipped examples under `examples/loops/`
- Know `type: "script"` phases and how to review a run with `aflt making-of`

## Commands

```bash
aflt init <name> [--dir PATH] [--guidance FILE] [--engine E] [--yes] [--existing] [--isolated]   # new project: folder, git, space, SPEC/AGENTS
aflt --space tutorial loop init [--engine E] [--build-model M --plan-model M] [--dry-run] [--force] [--isolated]
aflt --space tutorial loop validate <file.json> [--json]
aflt --space tutorial loop run <file.json> [--dry-run] [--json] [--fresh] [--force] [--allow-existing] [--create-worktree]
aflt --space tutorial loop continue <name|file.json> [--dry-run] [--detach] [--json] [--force] [--allow-existing]   # --detach: background runner, returns at once
aflt --space tutorial loop start <file.json> [--json] [--fresh] [--no-run]    # register + start a background runner (safe to repeat)
aflt --space tutorial loop pause <name> [--json]
aflt --space tutorial loop status [name] [--json]
aflt --space tutorial loop stop <name> [--json]
aflt --space tutorial loop resume <name> [--detach] [--json]        # launches runner from saved state; waits in this terminal (--detach: background)
aflt --space tutorial loop approve <name> [--json] [--no-run]       # release gate: "approve", then start a background runner
aflt --space tutorial loop budget <name> [--max-tokens N|unlimited] [--max-runs N|unlimited] [--max-hours N|unlimited] [--max-phases N|unlimited] [--resume]
aflt --space tutorial loop retry <name> [--phase id] [--json]
aflt --space tutorial loop reload <name> [<file>] [--dry-run] [--json]   # apply your edits to the loop config (between steps when running)
aflt --space tutorial making-of <name> [--out file.html] [--serve] [--with-files] [--json]
```

New project? [14 — New looped project](14-new-project.md) walks through `aflt init` and `aflt loop init`, which drafts `.agentfleet/loop.json` from `SPEC.md` / `AGENTS.md` and checks it against the loop-writing guide. Example human eval briefs (chat agent, game, web app) live under [`examples/guidance/`](../../examples/guidance/).

**Unattended runs:** use **`aflt loop start <file>`**. It registers the loop and starts a
background runner (logging to `<home>/logs/loop-<name>.log`); no dashboard is needed, and
running it again says "already running". Watch it with `aflt --interactive` ([live view](../interactive-tui.md)), or
`aflt dashboard` as an optional viewer (Loops tab; pass `--space` so the UI
preselects that home, or pick it in the Space dropdown / `?space=`), or run the loop inside **tmux**
so the session survives logout. Do not use `nohup` — use `aflt loop start` or tmux.
`loop approve`, `loop retry`, `loop budget --resume`, `loop resume --detach` and `loop continue --detach` start a
background runner the same way when none is running. The dashboard never starts or
restarts loops on its own; its Start / Resume / Approve / Retry buttons start a
background runner the same way. Nothing restarts a crashed runner by itself: press
`f` on the loop in `aflt --interactive`, or run `aflt loop resume <name> --detach`. Foreground `aflt loop run` / `resume`
spawn a **detached** runner child (survives closing the launching shell); stop it
with `aflt loop stop <name>` (signals the recorded runner pid — do not
pattern-kill processes). `loop pause` and `loop stop` auto-apply the project space like `run`/`start`; pass `--space` to override.

**Pause / stop between run and eval:** `aflt loop pause` (or stop / needs-human while the runner is in a phase) is honored only **after** the current work is recorded. When you pause right after the agent finishes a step, the runner saves that run (`lastRun`, usage, `step=eval`) and parks; `aflt loop resume` continues with the eval for that run instead of sending the prompt again. When you pause during or right after eval, scoring, pass/fail, and a passing phase’s `onPass` complete before the loop parks, so a green eval and a passed step are not thrown away.

Optional `budget.maxTokens` caps total reported tokens when engines record usage
(the cap compares `totalTokens`, **including cache reads** when the engine
reports them). The check runs **between agent runs or fix attempts**, not
mid-run, so one long step can exceed the cap before the runner notices.
`aflt loop status` / `--json` show the cap, tokens used toward it, overrun amount,
and a breakdown of fresh input, output, and cache reads. Enforcement is skipped
when usage is unknown.

**Project space:** `loop run`, `start`,
`status`, `resume`, `approve`, `pause`, `stop`, `budget`, and `retry` read the `space` from
`.agentfleet.json` (from project cwd or the definition path on run/start), unless
a space is already selected by `--space`. The dashboard and
`making-of` follow `?space=` / the Space dropdown instead. `aflt init` creates a
space by default; `loop run` and `loop init` refuse the fleet root unless the
project records `space` or you pass `--space`.

## When a loop fails

`aflt loop status <name>` (and `--json` `diagnosis`) plus the Loops detail banner
name the problem and the exact CLI fix. Prefer the dashboard buttons when you
are on the local Mini (`127.0.0.1`); each button's tooltip is the CLI equivalent.

| Kind | Message | CLI fix |
|---|---|---|
| **Budget exceeded** | `Budget maxTokens/maxRuns/maxHours exceeded (used/limit).` | `aflt --space <s> loop budget <name> --max-runs N --resume` (or `--max-tokens` / `--max-hours` / `--max-phases`; `unlimited` removes a cap). Updates state + definition copies in one step. |
| **Dead runner** | `Runner stopped unexpectedly (pid … is not running).` | `aflt --space <s> loop resume <name> --force` (dashboard **Resume (force)**). |
| **Waiting for approval** | `Waiting for approval before phase ….` If space notify is off: spaces do not inherit a global hook — set `notify.url` in that space's `config.json`, then `aflt --space <s> notify test`. | `aflt --space <s> loop approve <name>` then `aflt --space <s> loop resume <name>`. |
| **Phase failed** | `Phase failed: …` (last error / eval tail). | `aflt --space <s> loop retry <name> [--phase id]` or `aflt --space <s> loop resume <name> --force`. Open Making of for the full log. |
| **Model not available** | `warning: m0 used Auto; claude-opus-5.5 isn't available` | `aflt --space <s> loop model <name> <id>` (ids: `aflt models --engine <e>`). |

### Changing the model

`aflt loop model <name> <id> [--engine E] [--phase ID] [--no-check] [--json]`
checks the id with the engine (Cursor: `cursor-agent models`; Copilot: a short
probe) and saves it to every copy of the definition. The loop uses it from the
next phase: `Loop "<name>" will use <id> from the next phase.` A running loop
picks it up before its next phase starts; the current phase finishes on the
old model. `--phase` changes one phase; a loop-level change leaves phases that
set their own model alone and lists them. The **--engine** flag also switches the
engine for phases that have not finished. With no id, it shows the current model.

### Changing the loop config while it runs

When protected globs such as `.agentfleet/**` cover prompt assets, editing the
loop definition (`.agentfleet/loop.json`) or a referenced phase prompt file
mid-phase fails with a protected-path violation. Edit what you need, then approve
the new contents with `aflt loop reload`:

```bash
aflt --space tutorial loop reload <name> --dry-run   # show what would change
aflt --space tutorial loop reload <name>             # default file: the loop's definition file
```

`loop reload` approves the loop definition file plus every referenced prompt
file (phase `promptFile`s, loop `promptPreambleFile` / `promptFooterFile`, and
`@include` targets). The summary lists JSON changes, `protected.paths` updates,
and **prompt text** changes even when a `promptFile` path is unchanged.

**Shared prompts** (optional): set loop-level `promptPreamble` / `promptPreambleFile`,
`promptFooter` / `promptFooterFile`, and `acceptance` once; every agent phase
gets that text composed around its own prompt (per-phase `acceptance` is merged
without duplication). Prompt files may use `@include relative-path` lines;
includes stay inside the project workspace and are tracked for reload approval.

`aflt loop run --dry-run` and `aflt loop status` show `composedPromptPreview` /
`promptFingerprint` so you can inspect the final prompt per phase.

Passed phases are kept as they ran, other phases take the file's version, new
phases are appended; `cwd` cannot change. A running loop prints
`Reload queued … It applies at the next safe point (between steps).` and picks
it up before its next step, or before the current step's check when the agent
is still working. A stopped or failed loop gets the change at once; continue it
with the command the output prints (`aflt loop retry <name>` after a failure,
otherwise `aflt loop resume <name> --detach`). Approved content is not a
protected-path violation until you edit it again without reloading. The loop's
own agents and checks cannot run `loop reload`.

State lives under `<space folder>/loops/<name>/` (`state.json` + runner lock). When a loop starts, each phase's `promptFile` is copied to `loops/<name>/prompts/` and check scripts outside the project (with their folder) to `loops/<name>/files/`; resume reads the copies (`promptSnapshot`; the original stays in `promptFileSource` / `eval.commandSource`). `loop validate` warns about prompt files or check paths outside the project. Definitions you save from the UI go only under `<space folder>/loops/definitions` (or configured loops dir).

## Examples in the repo

| File / dir | Role |
|------|------|
| `examples/loops/hello-eval.json` | Single phase: write HELLO.txt, grep eval |
| `examples/loops/plan-next.json` | Seed phases + `type: "plan-next"` planner |
| `examples/loops/self-improve.json` | Eval measure → score/baseline → plan-next → gate `--improve` |
| `examples/loops/hello-aflt/` | Default tile-dungeon from scratch: docs-only seed (`install.sh` or `seed/`), loop under `seed/.agentfleet/`; `seed-docs` script then agent M0 → M1–M5a → ≤3 improve rounds (`plannedPhaseGate: "none"`) |
| `examples/loops/hello-aflt-seeded/` | Non-default: M0 script (`seed-m0.js` copies scaffold, no AI call) then same milestones |
| `examples/loops/hello-aflt/hello-aflt-improve.json` | Continue improve-only on an existing M5a game (loop name `hello-aflt-improve`) |
| `examples/loops/holdout-improve/` | Improving loop with a report-only sealed holdout (`aflt holdout`; see [10 — Eval](10-eval.md#sealed-holdout-evaluation) and [holdout evaluation](../how-to/holdout-evaluation.md)) |

Validate (safe; no engines):

```bash
aflt --space tutorial loop validate examples/loops/hello-eval.json --json
aflt --space tutorial loop validate examples/loops/plan-next.json --json
aflt --space tutorial loop validate examples/loops/self-improve.json --json
aflt --space tutorial loop validate examples/loops/hello-aflt/seed/.agentfleet/loop.json --json
aflt --space tutorial loop validate examples/loops/hello-aflt/hello-aflt-improve.json --json
aflt --space tutorial loop validate examples/loops/hello-aflt-seeded/hello-aflt.json --json
```

**hello-aflt quick start** (work Mac / Copilot; no Grok Bot): empty folder → `examples/loops/hello-aflt/install.sh`, `git init`, commit, then `aflt loop run .agentfleet/loop.json` — see [`examples/loops/hello-aflt/README.md`](../../examples/loops/hello-aflt/README.md) and [`docs/copilot-live-test.md`](../copilot-live-test.md). Optional: `export AGENTFLEET_ENGINE=copilot` and `COPILOT_MODEL=auto`. Continue-improve on an existing tree needs `--allow-existing`.

Success text shape:

```text
ok: loop "hello-eval" (1 phase(s))
```

JSON includes `ok`, `path`, `errors`, `warnings`, and `definition` when valid.

Dry-run (plan only; no lock / no phases executed):

`hello-eval.json` sets `"cwd": "."`. From this checkout that folder is the product repo, so the run is refused unless you pass `--allow-existing`. A clean empty `git init` directory is accepted without the flag.

```bash
aflt --space tutorial loop run examples/loops/hello-eval.json --dry-run --allow-existing --json
```

Text dry-run (cwd, permission mode, model):

```text
dry-run: loop "hello-eval" — 1 phase(s)
  cwd: …
  permissions: force
  model: (engine default)
  - write-greeting engine=cursor session=loop-hello-eval maxFix=3 onPass=none force=true permission=force model=-
```

`force` defaults to false. hello-eval sets `"force": true` on the phase. `--force` on `loop run` grants tools for every phase in that invocation. Model: phase `model`, definition `model`, `COPILOT_MODEL` (Copilot), then `config.json` `defaultModel`. A phase whose agent exits non-zero or times out fails or retries even when the eval is already green.

## Engine selection and failover

Primary engine precedence: phase `engine` > definition `engine` > `AGENTFLEET_ENGINE` > `engines[0]` > `config.json` `defaultEngine` > `cursor`. `examples/loops/self-improve.json` pins no engine, so `AGENTFLEET_ENGINE=copilot` moves the whole loop.

Optional `"engines": ["copilot", "cursor", "opencode"]` adds ordered failover. A phase moves to the next installed engine in the list (and reruns the same attempt, not a fix attempt) when a worker run hits a non-retryable infrastructure error: `cli_missing`, `auth_required`, `usage_limit`, `rate_limit`, or `model_unavailable`. A failing eval never fails over. Sessions are engine-bound, so the new engine uses `<session>-<engine>` (phase-level `model` is dropped; model names are engine-specific). A primary whose CLI is not installed is skipped up front. The engine actually used is stored on the phase (`engine`, `failovers[]`) and recorded as history/notify event `loop.engine.failover`. With no engines left, the phase fails as before.

Before an unattended run, `aflt doctor --strict --loop <def.json>` checks that the engine CLIs are installed and signed in, that notify is configured, that a free local port can be bound (`--port N` test-binds that port instead), and shows the loop's workdir inspection (`--notify` adds a live webhook round trip). It exits non-zero only on a failed check.

## Approval gates and plan-next

Phase `gate: "approve"` pauses the runner **before** that phase's work: `status=waiting`, notify `loop.gate.waiting`. Review fixtures, live baseline, and **cost so far**, then release with `aflt loop approve <name>`, the Loops tab, or `POST /api/loops/:name/approve` (loopback only). Until you approve, `aflt loop resume` does not advance past the gate. `aflt loop status` shows `gate: waiting for approval before phase …` plus `cost so far: …` (Copilot credits/$ when recorded; Cursor: `cost unknown (cursor recorded no cost)`).

Draft policy (`aflt loop init` / `templates/loop-guide.md` §10): in the recommended **eval-first** layout (see [Eval-first loops](#eval-first-loops-recommended) below), the approval gate is on the **first feature milestone** after `eval-spec`, so a human reviews the fixtures before feature work. In the legacy single-eval layout, when the eval milestone sets `eval.coverage`, put **`live-eval`** (script) immediately after that milestone, then the approval gate on the **next** phase (so humans see a live baseline at the gate). With no `live-eval`, gate after the eval milestone when `eval.coverage` is present; otherwise gate after M0.

- Optional `escalation: { "afterFailedRounds": 3, "event": "loop.needs_human" }` — after a non-retryable phase failure (exhausted fix attempts, protected-path violation, commit-gate refusal, failed `onPass` commit/merge/push, or non-retryable engine error), the runner sets `status=needs_human` instead of `failed`, writes `<space folder>/loops/<name>/needs-human.json`, and emits `loop.needs_human` plus `loop.gate.waiting` with a diagnostic bundle. Resume with `aflt loop resume <name>` (fresh attempt on the failed phase) or `aflt loop stop <name>`. When the loop leaves `needs_human` (resume, retry, continue, stop), the runner stamps `resolvedAt` / `resolvedStatus` / `resolvedBy` into the file and renames it to `needs-human.resolved-<timestamp>.json` (the newest 5 are kept, ordered by the timestamp in the file name, then its `-2`, `-3` clash suffix, not by file time), so a check for `needs-human.json` only fires while a human is really needed; `aflt loop status` flags a leftover file as `needs-human.json is stale (status=…)` (`staleNeedsHuman: true` in `--json`). Plan-next improve loops also count consecutive failed rounds toward `afterFailedRounds`. Without `escalation`, behavior is unchanged (`failed`).
- Failed `onPass` (`commit` / `merge` / `push`) after a green eval marks the phase **failed** (history `loop.phase.onpass_failed`); `nothing to commit` is still success. A finished loop’s `statusReport` / `/api/loops` clears live `phaseId` / `step` / `attempt` (keeps `lastPhaseId`) and shows Model from recorded `usage.models` when the definition has none. Loops **Resume** is enabled only for paused / stopped / failed / `needs_human`. `aflt loop run` prints one stderr progress line per phase (`[loop name] m1 passed (1 attempt) · phase 2m11s · loop 42m41s` — phase time is active work on that step only; loop time is cumulative active time); `--json` suppresses it.
- The gate records **cost so far** (`state.gate.costSoFar`): history, dashboard banner, and notify carry `costSoFar`, `costKnown`, `credits`, `usd`, `activeHours`, `totalTokens`, `runsUsed`.
- `improveModel` (definition, or on the plan-next phase) sets the model of planner-inserted improve rounds that set none. Without it they use the loop's model chain (phase → definition `model` → `COPILOT_MODEL` → config default); they do **not** inherit the plan-next phase's `model`.
- Planned improve rounds whose `eval.command` climbs out of the project (`../x.js`, or a missing absolute path elsewhere) are rejected and sent back to the planner.
- `"workdir": { "mode": "project" }` — run in the project's own clean git repo even though it is not empty and holds the definition (what `aflt loop init` sets). Refuses a dirty tree and the aflt checkout.
- `type: "plan-next"`: planner must write `<space folder>/loops/<name>/plan-next.json` as `{ "done": true }` or `{ "phases": [ … ] }`
- `type: "script"`: no worker AI call — the phase's `eval.command` is the step (seed a scaffold, run a setup script). The command itself can still call a live model/backend and incur costs. No prompt, no session, no fix attempts, not counted in `budget.maxRuns`; `onPass` still applies. hello-aflt's `seed-docs` and hello-aflt-seeded's `m0` use this; dry-run shows them as `engine=null session=null maxFix=0 … permission=no-agent`.
- Newly planned phases get `gate: "approve"` unless the phase sets `gate` or the loop sets `plannedPhaseGate: "none"`
- Cap growth with `budget.maxPhases`
- `onPass` (`none`|`commit`|`merge`|`push`) only runs when loop-level `allow` flags permit (default all false)
- Copilot plan-next receives a scoped write grant for exactly `plan-next.json` and an add-dir for the loop state directory. The earlier missing-write-grant limitation has been addressed; this does not grant arbitrary outside-project access.

## Waiting on another loop (`waitFor`)

In a pipeline of loops in **one space** (loop B consumes what loop A publishes), give B's phase a `waitFor` list. The runner checks it **before** the phase's approval gate and agent step, so nothing is spent on stale inputs:

```json
{
  "id": "m2",
  "prompt": "Build on the published datasets.",
  "waitFor": [
    { "loop": "loop-a", "phase": "publish2" },
    { "path": "../loop-a/dist/READY.json", "changedSince": "phaseStart" }
  ],
  "waitTimeoutSec": 36000,
  "eval": { "command": ["npm", "test"], "exitCode": 0 }
}
```

- `{ "loop": "a" }` is met when loop `a` is `completed`; `{ "loop": "a", "phase": "p" }` when its phase `p` has passed. `{ "path": "…" }` is met when the file exists; with `"changedSince": "phaseStart"` (or `"loopStart"`) only when it was modified after the phase (or loop) started. Relative paths resolve against the loop's `cwd`. A phase waits for **all** entries. A `space` key is rejected: dependencies stay inside one space.
- While it waits the loop stays `running` with step `wait`: the runner polls every 5 s (`AFLT_LOOP_WAIT_POLL_SEC`), makes **no agent call**, uses no attempt and no `budget.maxRuns`, and the run clock (`budget.maxHours`) stops. A loop that has not started yet counts as not ready. The wait survives a runner restart (`aflt loop resume`).
- It reads *waiting on loop-a/publish2* in `aflt loop status` (`state:`, `now:`, the phase list), the live view (list row, detail pane, step row) and the dashboard (Loops row, detail, phase cards; `waitFor` and a `blocked` pipeline entry with `waitingOn` in `--json` / `/api/loops`). It is not a "needs you" state. Pause, stop and `x` work as usual.
- A dependency that can never be met sends the loop to `needs_human` right away with the reason (`phase m2 cannot start: loop-a/publish2 failed`; the other loop failed first, or finished without that phase). So does a **cycle** (`loops wait on each other (a → b → a)`) and a **timeout**: `waitTimeoutSec` (default 86400 = 24 h, `0` = no limit) is counted from when the wait began and then ends in `needs_human` (`phase m2 timed out after 10h 0m waiting on loop-a/publish2`). Resume with `aflt loop resume <name>`: the wait starts again with a fresh time limit. History records `loop.phase.waiting`, `loop.phase.wait_done`, `loop.phase.wait_blocked`, `loop.phase.wait_cycle` and `loop.phase.wait_timeout`.
- `aflt loop run --dry-run` lists each phase's `waits for:` entries.

## Eval contract (phase checks)

Project evaluators may print JSON like `{ "overall": 87, "mode": "live", "tiers": { ... } }`. Phase checks can use **`eval.minOverall`**, **`eval.minTiers`**, and **`eval.noRegress`** (compare to the previous live line in `eval/history.jsonl`) instead of brittle regexes; `passRegex` still works for older loops. When one of these gates fails (for example a tier missing from the JSON), the fix prompt, `aflt loop status` and the Loops tab name it (`Failed gates:` / `gateFailures`) and the phase keeps retrying; see [10 — Eval](10-eval.md).

With those fields set, the check's **stdout should end with exactly one JSON score object**. Other output (a `node --test` report, progress lines) may come before it; send logs to stderr or a file. The runner reads stdout first and takes the last complete JSON object that has `overall`, `tiers` or `score` (any nesting depth, braces inside strings are fine), then falls back to stderr. If it finds none, the phase fails with `eval output contained no parseable score JSON (stdout N bytes; first 200 chars: …)` rather than a tier failure.

### Eval-first loops (recommended)

`aflt loop init` and the built-in wizard recipes now draft **eval-first** loops by default ([`templates/loop-guide.md`](../../templates/loop-guide.md) §9–10). The eval is split so the test cases are written before any feature code:

1. **`m0`** — scaffold, test harness and an eval script.
2. **`eval-spec`** — right after `m0` and before the first feature milestone: writes `eval/fixtures/**` from `SPEC.md` and the human guidance only (no feature code). It carries `eval.coverage` and may set its own `model`.
3. **Feature milestones** (`m1`, …) — the first one has `"gate": "approve"`, so you review the fixtures before feature work starts. Later checks may run the mock eval when a harness exists.
4. **`eval`** — after the features: builds `scripts/eval/**` to run the locked fixtures against the real backend. It must not edit the fixtures.
5. **`live-eval`** — a script phase right after `eval` (with `"onPass": "commit"` when it uses `--write`).

Each glob locks at its own phase with **`protected.pathFromPhase`**; a path locks for every phase **after** the phase it names:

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

`fromPhase` still applies to any path without an entry in `pathFromPhase`. If a locked fixture disagrees with the built code because the spec was ambiguous, the guide says not to "fix" it by editing fixtures: stop for a human (`gate: "approve"` or `needs_human`) to decide between a spec change, a deliberate eval-spec re-run, or a code change. `aflt loop init`'s checks enforce the order (eval-spec after m0 and before the first feature milestone, the gate on that milestone, and `pathFromPhase["eval/fixtures/**"]` pointing at eval-spec).

The **legacy single eval milestone** (one phase that builds fixtures and harness together, after the backend exists, locked with one `protected.fromPhase`) is still supported, and the rest of this section describes it.

### Legacy single eval milestone

The **eval milestone** can set **`eval.coverage`**: `tiers`, **`minCasesPerTier`** (default **3** probes per tier in `eval/fixtures/transcript.json`, or override), optional **`command`**, **`fixture`**, and **`minUpdateChains`** (default **2** when the `updates` tier is listed — counts explicit `chain` ids with 2+ update probes, or ordered fact→correction pairs in the same session; distinct sessions alone do not count). Coverage fails with fix attempts **before** `protected.fromPhase` locks paths.

Freeze harness paths with loop-level **`protected: { "paths": ["eval/*.mjs", "eval/fixtures/**", "scripts/eval/**"], "fromPhase": "<eval-milestone-id>" }`** so only phases strictly after that id (and plan-next improve rounds) are guarded. Protect the scorer code and fixtures, not all of `eval/**`: phases may legitimately write other files there.

`protected.paths` entries are evaluated in order and the last matching entry wins, like `.gitignore`. A `!pattern` entry excludes: `["eval/**", "!eval/notes.md"]` protects `eval/` except `notes.md`, while `["!x", "x/**"]` protects all of `x/`. A list of only `!` entries is rejected. aflt's own output **`eval/history.jsonl`** is never protected by default (scorers append to it and `noRegress` / `targetOverall` read it): broad globs like `eval/**` do not cover it; list `"eval/history.jsonl"` exactly to protect it. A violation names the pattern for each path, e.g. `eval/score.mjs (matched eval/*.mjs)`.

Script **`live-eval`** runs immediately after the eval milestone; set **`eval.infraRetries`** (≥1 recommended) so one backend timeout retries. The approval gate sits on the phase **after** `live-eval` (or after the eval milestone when there is no `live-eval`). Example briefs: [`examples/guidance/`](../../examples/guidance/) (`chat-agent-eval.md`, `game-eval.md`, `web-app-eval.md`). See [`templates/loop-guide.md`](../../templates/loop-guide.md) §9–10.

## Definition of done

A phase is done when (1) its agent run exits cleanly (script phases: the eval command is the step), (2) its `eval` passes (`exitCode` / `passRegex` / `minOverall` / …), (3) any `gate: "approve"` is approved, and (4) its `onPass` commit/merge/push succeeds — a failed commit or merge fails the phase (or escalates to `needs_human` when `escalation` is configured). Optional per-phase **`title`** is a short human label (shown as `id · title` in `loop status` and the Loops UI). Optional per-phase **`acceptance`** (alias **`acceptanceCriteria`**) is a short human-readable definition of done for that phase; it is appended to run/fix prompts and shown in `loop status`, validate, dry-run, and the Loops phase cards. Loop-level `acceptance` + optional `acceptanceEval` define done for the whole loop. See [`templates/loop-guide.md`](../../templates/loop-guide.md) §2.

## Stalled engines (idle timeout)

An engine run that prints nothing and changes no file in the work folder for `idleTimeoutSec` seconds (default 900 = 15 min) is stopped, with every child process (also ones in their own process group, like a shell tool blocked on input). The phase then counts as a timed-out attempt (`loop.phase.stalled` history + notify): it gets a fix attempt if `maxFixAttempts` allows, else it fails. Set `"idleTimeoutSec"` on the loop, a phase, or `budget.idleTimeoutSec`, or `AFLT_LOOP_IDLE_TIMEOUT_SEC` / `config.json` `loop.idleTimeoutSec`; `0` turns it off. `aflt loop status --json` and `/api/loops` report `lastActivityAt` (from `loops/<name>/activity.json` or the state), and the dashboard shows it as "Last activity".

During improve rounds the dashboard shows the round (`improve-r2 (round 2/3)`, `round` in `/api/loops`) instead of plan-next, and the plan-next row reads "waiting · improve-r2 running".

## Dashboard Loops UI

`aflt loop start` registers a loop and starts its own background runner, so loops run with no dashboard. `aflt dashboard` only shows them (the deprecated `--run-loops` flag, removed in the next release, brings back the old in-process loop starter). Loops view: list, phase pipeline, eval tails, History links, start/pause/resume/stop/approve, define/edit form, and a **Making of** button. The loop root in History is a group (`loop · N steps`, counting every phase): it shows Working or Waiting when one of its steps does, and is never Working without a live runner. Its rows follow the Loops tab's phase order; command-only (`script`) phases show as **no agent** step rows (dashed squares in Graph) with status and eval score, and earlier starts of the same loop sit under it as **previous run (stopped)** ([03 — Dashboard](03-dashboard.md), issue #48); Pause/Stop disable when the loop is finished, and Resume only when status is paused / stopped / failed / `needs_human`.

When a loop's `cwd` is missing or refused, the runner (or the deprecated
`--run-loops` starter) marks it `failed`, records `loop.scheduler.blocked`, and
sets `active: false` instead of retrying. The Loops UI shows runner lock state, cwd missing, and `lastError`;
a stale `pending` row without a live lock is not styled as running.

![Loops view: a completed hello-aflt run with eval scores per phase](../images/dashboard-loops.png)

`budget.hoursUsed`, `elapsedMs` and the Loops “Elapsed” / “budget” hours are **active run time**: the sum of run segments from each start or resume until the loop completes, fails, stops, pauses or waits at a gate. A loop that finishes and is resumed hours later does not count the idle gap, and `budget.maxHours` is enforced on the same number. `wallElapsedMs` (in `aflt loop status --json`) keeps the wall time since `startedAt`. Loop state written before this change has no `activeMs`; its active time is rebuilt from the loop's history at read time (the state file is not rewritten until the loop runs again).

## Continuing a finished loop

When a loop is **completed** and you want more work under the **same loop name**
(same History / Making of / usage rollup), edit the loop file and run
`aflt loop continue` — you do **not** need a new name.

```bash
# After tile-dungeon / hello-aflt finished, add m6 to the SAME loop.json:
#   { "id": "m6", "prompt": "…", "eval": { "command": ["…"], "exitCode": 0 }, "gate": "approve" }
aflt --space tutorial loop continue .agentfleet/loop.json --dry-run --json
aflt --space tutorial loop continue .agentfleet/loop.json
# If the new phase has gate: "approve":
aflt --space tutorial loop approve <name>
aflt --space tutorial loop resume <name>
```

**Merge rule:** top-level fields (goal, acceptance, budget, …) come from the
file. Passed phases keep their stored definition and are never re-run. Planned
improve-round phases that are only in state stay. Still-pending file phases take
the file version. New file phase ids are appended. `acceptanceEval` re-runs at
the end of a continuation.

**Budget:** `maxPhases` counts **total** phases (old + new). `maxRuns` /
`maxHours` / `maxTokens` are **per continuation** (a baseline is snapshotted on
each continue). Fresh runs without a baseline behave as before.

**Nothing to do:** if every phase is already passed and goal/acceptance/
acceptanceEval are unchanged, continue refuses without mutating state. If only
goal/acceptance/acceptanceEval changed, it is an **acceptance-only**
continuation (no phase work; re-run acceptanceEval).

**When to use a new loop name instead:** a separate product track, a throwaway
experiment, or a continue-only definition that should not share history with the
first run (e.g. `hello-aflt-improve.json` with `--allow-existing`). Use
`--fresh` only when you intentionally want 0 of N in the same fleethome.

`loop run` on a completed loop no longer writes new file phases into state; it
prints a continue hint. `loop start` on completed refuses unless `--fresh`.

## Review a run: making of

After (or during) a real loop run, `aflt making-of <name>` writes one self-contained HTML page (default `<space folder>/loops/<name>/making-of.html`) with:

- every AI call in order: prompt, reply, reasoning, tool calls with results, tokens, and for Copilot the AI credits and dollars Copilot recorded (Cursor reports tokens only, so no cost is shown);
- every commit in the loop's repo with its phase, files and diff;
- artifacts: seed files, files changed per phase, eval outputs, the final tree, and an optional `--build-url` link to the playable build.

`--serve [--port 8797]` serves it live; `aflt dashboard` also serves it at `/making-of/<name>?space=<space>` (the Loops tab's **Making of** button adds `?space=`; see [03 — Dashboard](03-dashboard.md)). `--with-files` writes every diff and artifact as small linked pages next to the HTML for static hosting. `--json` prints a summary (calls, tool calls, tokens, credits / $, commits).

```bash
aflt --space tutorial making-of hello-eval --json   # after a real hello-eval run in this space
```

The data comes from what each phase recorded under `runs/<session>/`: `engine/` (archived Copilot `events.jsonl` / Cursor stream-json + transcript), `calls.jsonl` (one line per model call) and `session-context.json`. See [12 — Token usage](12-token-usage.md#recorded-calls-for-loop-phases).

![Making-of page: summary tiles, phase timeline and per-phase table](../images/making-of.png)

This tutorial stops at **validate / dry-run / status**. Do not start an unattended loop against a production fleet from these pages.

## Try it

```bash
aflt space create tutorial   # if needed
aflt --space tutorial loop validate examples/loops/hello-eval.json
# From this checkout, "cwd": "." is the product repo — need --allow-existing:
aflt --space tutorial loop run examples/loops/hello-eval.json --dry-run --allow-existing
aflt --space tutorial loop status --json
```

From this checkout, `--allow-existing` is required (the repo is not an empty dedicated git repo); without it the dry-run lists the reasons and exits 1.

Confirm validate exits 0 and dry-run does not create a runner lock outside your tutorial space (you are on `--space tutorial`).
