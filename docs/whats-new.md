# What's new in aflt

[← README](../README.md)

Narrative highlights by date, newest first. These sections used to live at the top of the README. For the complete, versioned release notes (Keep a Changelog style) see [CHANGELOG.md](../CHANGELOG.md).

## What's new (2026-12-12, night): 1.15.13

- **`R` restores a zipped space in the live view** (1.15.13, [#110](https://github.com/wwlib/aflt/pull/110), issue #106) — the way back from `S`. It checks for `zip` and `unzip`, lists the zips in `~/aflt-archives` (newest first, with size) or takes a typed path, shows in plain words what it will do, and writes nothing until you press enter. If the space name exists you choose a new name (first), replace it (the old folder is moved to `~/.agentfleet/restore-backups`, not deleted) or cancel. `R` is offered even when no spaces are left. See [interactive-tui.md](interactive-tui.md) and [retire a space](how-to/retire-a-space.md).
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.15.13).

## What's new (2026-12-12): 1.15.6 to 1.15.12

- **`S` zips and deletes a space from the live view** (1.15.6, [#89](https://github.com/wwlib/aflt/pull/89), issue #87) — one guided flow: a check with nothing written, a zip in `~/aflt-archives`, a check against that zip, then you type the space's name. The live view never stops a process; anything in the way is a sentence saying what to do. Since 1.15.8 ([#99](https://github.com/wwlib/aflt/pull/99)) it first checks that `zip` and `unzip` are installed, and the wizard checks your git `user.name` / `user.email` before a recipe that commits starts (`aflt doctor` gets advisory `archive_tools` and `git_identity` rows).
- **`AGENTFLEET_HOME` is internal; there is no default space** (1.15.7, [#90](https://github.com/wwlib/aflt/pull/90), issues #87 and #88) — it is plumbing aflt sets for the processes it starts, and user docs and help no longer teach it (an exported value gets a one-time warning and a `doctor` row). `~/.agentfleet` is the **fleet root**, not a space: `aflt usage` labels it `(fleet root)` and `aflt space rehome --from root` names it; `default` stays a deprecated alias.
- **Live view wording** (1.15.9, [#102](https://github.com/wwlib/aflt/pull/102), issue #97) — a finished, failed or stopped loop reads `Started 09:08 · ran 1h 20m` and `Cost: …` (not "so far"); the score after a passed step is labeled `(eval score 20)`; token counts use one format with an uppercase `M` (`6.1M tok`) in the live view, `aflt usage` and the dashboard.
- **Usage view in the dashboard** (1.15.10, [#101](https://github.com/wwlib/aflt/pull/101), issue #85) — a **Usage** button next to History, Graph and Loops shows the data of `aflt usage` across every space, read-only, through the same code as the CLI. See [model usage](reference/model-usage.md).
- **`aflt space restore <zip>`** (1.15.11, [#103](https://github.com/wwlib/aflt/pull/103), issue #96) — brings back a space that `aflt space archive` or `S` zipped: it checks the zip and its manifest before writing, never merges, refuses an existing space unless `--overwrite` (the old folder is kept under `restore-backups/`), and `--as NAME` restores under another name. Engine chats come back only where the spot is free. See [named spaces](reference/named-spaces.md) and [retire a space](how-to/retire-a-space.md).
- **Zip and delete leaves less behind** (1.15.12, [#105](https://github.com/wwlib/aflt/pull/105), issues #95 and #98) — deleting a space also removes the wizard's saved progress for its project folder and its Doc Bot queue entries, and says what it keeps (your project folder with its `.agentfleet.json`, Cursor's own project folder). Archive manifests label a script or short-circuited plan-next step instead of `engine chat missing`, and a space's memory repo now gets a first commit and one commit per loop transition.
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.15.6 to 1.15.12).

## What's new (2026-12-10): 1.15.1 to 1.15.5

- **Live view reads keys after a start flow** (1.15.1, [#75](https://github.com/wwlib/aflt/pull/75), issue #74) — after `n` (or `--view wizard`) the live view came back but ignored every key, most reliably after a progress spinner. The terminal handoff now resumes stdin when it lets go.
- **Space memory is set up at `space create`** (1.15.2, [#78](https://github.com/wwlib/aflt/pull/78), issue #73) — `aflt space create` seeds `<space>/memory` as a local aflt memory repo (best effort), and `aflt memory init` accepts a folder that holds only aflt-made content without `--force`. `aflt memory status` and `aflt doctor` say `aflt --space <s> memory init <path>` when the folder is not initialised.
- **Resolved needs-human files are pruned by name** (1.15.3, [#80](https://github.com/wwlib/aflt/pull/80), issue #77) — the 5 newest `needs-human.resolved-*.json` are chosen by the timestamp in the file name, not by mtime.
- **`aflt usage`: model usage across every space** (1.15.4 and 1.15.5, [#82](https://github.com/wwlib/aflt/pull/82), [#84](https://github.com/wwlib/aflt/pull/84), issue #68) — runs, prompt and response tokens and duration per project, bot or model. Non-Cursor models run through Cursor are flagged `OTHER` and subtotaled as **Cursor Other Models**; unknown tokens are `unknown`, never 0. The slug and display-name forms of one model are merged into one row. See [model usage](reference/model-usage.md).
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.15.1 to 1.15.5).

## What's new (2026-12-10): 1.15.0

- **`aflt loop reload` (#46)** — `aflt loop reload <name> [<file>] [--dry-run] [--json]` applies your edits to a loop's config, including `protected.paths`, while it runs, fails or waits: validated, merged like `loop continue`, with a before → after summary. A running loop applies it between steps; the approved file content is then not a protected-path violation. Refused from inside a loop's own agent (`AFLT_LOOP_AGENT`) or check (`AFLT_LOOP`); never starts a runner. See [loop runner](reference/loop-runner.md).
- **Cross-loop `waitFor` (#51)** — a phase can wait for another loop, one of its phases, or a changed file (`waitTimeoutSec`, default 24 h). While waiting the loop reads *waiting on loop-a/publish2* and makes no agent calls; a failed dependency, a cycle or the timeout goes to `needs_human`. Same space only. See [tutorial 09](tutorial/09-loops.md).
- **Loops in dashboard snapshots (#52)** — `aflt dashboard --snapshot <file> --view graph|history|loops [--loop NAME]`; HTML snapshots carry each loop's phases, attempts, scores and `needs_human` reason offline. See [tutorial 03](tutorial/03-dashboard.md).
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.15.0).

## What's new (2026-12-09): 1.13.0 and 1.14.0

- **Plain `aflt dashboard` serves** (1.14.0) — `--serve` is now an alias; new spaces get no dashboard port, because one dashboard serves every space (`?space=`).
- **Wizard and live view start the shared dashboard** (1.14.0, #60) — the wizard prints `Dashboard: <url>`; `d` in the live view starts it when none is serving. `aflt --interactive --view wizard` opens the start flow, and the README quick start uses it with `npm install -g github:wwlib/aflt` (#58).
- **Live view archive and delete** (1.14.0, #61) — `A` archive, `v` show archived, `u` unarchive, `D` delete (type the name); the live view no longer freezes when a loop completes (#62). See [interactive-tui.md](interactive-tui.md).
- **Slow Copilot model check warns and continues** (1.14.0) — 60 s probe; a passing check is cached for 7 days.
- **Loop fixes** (1.13.0) — failed eval gates are named (`failed gates:` in `aflt loop status`, fix prompts and `needs-human.json`); History and Graph show every loop phase, with restarts folded as *previous run (stopped)*; `needs-human.json` is renamed to `needs-human.resolved-<ts>.json` when the loop leaves `needs_human`; `protected.paths` supports `!` exclusions and never protects `eval/history.jsonl` by default; score JSON is found after other eval output.
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.14.0, 1.13.0).

## What's new (2026-12-07): 1.12.0

- **1.12.0 released** — the aflti redesign below (Ink live view, start flow, background loop runners, dashboard as a viewer, `AFLT_SPACE` removed), plus `aflt setup --herdr --force`.
- **Slimmer README** — reference sections moved to `docs/reference/`, with this page, [features](features.md), [screenshots](screenshots.md) and the [command-line quick start](cli-commands-quickstart.md); `aflt guide reference` lists them and `aflt guide reference/<page>` prints one.
- Details: [CHANGELOG.md](../CHANGELOG.md) (1.12.0, 1.13.0).

## What's new (2026-12-06): aflti redesign (PR #36)

- **Ink live view** — `aflt --interactive` is rebuilt with Ink (optional `ink` + `react`; neo-blessed is gone): every project's loops with their steps, then other sessions, a detail pane, and a footer that shows only the keys that work on the selected row. It reads every named space and ignores a global `--space`. See [docs/interactive-tui.md](interactive-tui.md).
- **Start flow** — `aflt wizard` (and `n` in the live view, which first asks loop or one-off task) asks the recipe, then the engine (Cursor or Copilot), the model, and the project folder, prefilled with the current folder plus an unused name (no folder, space or loop of that name). Folder, space and loop share one normalized name. Everything else is on the summary screen. See [docs/wizard-recipes.md](wizard-recipes.md).
- **Status you can trust** — a loop with no live runner shows *not running* with the command to start it, and the loop root is never shown working without a live runner or step.
- **aflt starts its own loop runners** — `aflt loop start` launches a background runner (no dashboard needed); `approve`, `retry`, `budget --resume` and `loop resume --detach` do the same when nothing is running. `f` in the live view restarts a dead runner.
- **Dashboard is only a viewer** — `aflt dashboard --serve` no longer starts or restarts loops; its Start / Resume / Approve / Retry buttons start the loop's runner when none is running. `--run-loops` (and `--scheduler-dry-run`) is deprecated and will be removed in the next release.
- **Models from the engine** — `aflt models` lists the ids the engine offers (Cursor and OpenCode lists saved for 24 h; known Copilot ids), and `aflt loop model <name> <id>` checks an id and switches a loop's model from its next phase.
- **One token total, live progress** — the dashboard, live view and `aflt loop status` use one loop token count; Cursor calls appear while a step runs, with *last output N min ago*.
- **Breaking: `AFLT_SPACE` removed** — select a space with `--space NAME` or a project `.agentfleet.json` `"space"`; a leftover `AFLT_SPACE` is ignored with a one-line note.
- **Herdr: `aflt setup --force` and a new panel screenshot (PRs #37, #38)** — `--force` now reaches the Herdr template and panel installers; the Herdr section and tutorial 04 use a fresh screenshot of the aflt sessions panel.

## What's new (2026-12-05)

- **`aflt --interactive` + `aflt wizard`** (v1.11.0) — a terminal live view for the fleet, loops and alerts, with data-driven project recipes (rebuilt in PR #36 above). See [docs/interactive-tui.md](interactive-tui.md) and [docs/wizard-recipes.md](wizard-recipes.md).
- **Wizard defaults** — built-in `quick-example` (a short loop) beside `retro-rpg-example`; **Do not disturb** (now labeled *Never stops to ask you*; `plannedPhaseGate none`, unlimited token/phase/hour/run caps), and `aflt init` from a recipe always binds its own space.
- **Dashboard with no default space** — `aflt dashboard --serve` starts unbound with a Space picker (`/api/state` returns `needsSpace`); `--space` or a project `.agentfleet.json` `space` only preselects. (The cross-space loop scheduler added here is off since PR #36; see above.)
- **Loop failure diagnosis** — `aflt loop status` names the failure kind and the exact next commands; `aflt loop budget --max-phases`, `loop retry`, and an optional per-phase `title`. Details in [CHANGELOG.md](../CHANGELOG.md) (1.12.0).

## What's new (2026-12-03)

- **Pre-approved sessions** — `--allow-all` / `--yolo` / `--no-allow-all` on `new`, `add`, `run`, `spawn`, `master`, and `resume` store `allowAll` on the session so every later launch uses Copilot `--allow-all` or Cursor `--force` without prompts; workers inherit the parent's explicit choice.
- **Loop approval gates** — `aflt loop run` / `resume` at a `gate: "approve"` print a WAITING FOR APPROVAL banner and exit `3`; `loop status` shows the same banner with approve/resume/stop commands.
- **Loop containers + headless guard** — `loop-<name>` rows are non-chat containers (`kind: "loop"`); resume refuses them and live headless runs instead of starting a second engine on the same chat.
- **`aflt guide [<name>]`** — list or print the guides shipped with this install (`start`, `loop-guide`, `agents`, `setup`, `tutorial/09-loops`, `how-to/…`, …); `--path` / `--url` / `--json`. To onboard a fresh agent, tell it to run `aflt guide start` (short primer that points to the rest).
- **`aflt init` + `aflt loop init`** — start a looped project from `SPEC.md` / `AGENTS.md`: optional `aflt init --guidance FILE` copies human eval briefs into `docs/guidance/`; the engine drafts `.agentfleet/loop.json` and prompts, checked against [templates/loop-guide.md](../templates/loop-guide.md) (tests + eval, eval-contract fields including `eval.coverage` tier probe minimums before protected paths lock, `live-eval` immediately after the eval milestone with the approval gate after it, when a live-eval phase is present, budget caps). `--isolated` overrides a conflicting `AGENTFLEET_HOME` to the project space with a warning. Tutorial: [docs/tutorial/14-new-project.md](tutorial/14-new-project.md).
- **Named spaces + dashboard (issues #20–#25)** — creators and several reads refuse the fleet root (`FLEET_SPACE_REQUIRED`); `dashboard --serve` starts with **no space bound** (UI picker / `?space=`; `--space` only preselects); one server reads/writes every named space (it also ran their loops until the aflti redesign made the dashboard a viewer); `space rehome` / `archive` / `retire`; Herdr **aflt sessions** space picker lists named spaces only (no default row).
- **Gate cost so far**, **`improveModel`**, **`workdir.mode: "project"`**, prompt/check-script snapshots in the loop state, and isolation checks (`--isolated`). Details in [CHANGELOG.md](../CHANGELOG.md).

## What's new (2026-12-02)

- **Dashboard history / usage / spaces** — live Loops totals ignore mid-run estimated transcript turns; double-count rollup note only for pre-fix state; History drops Cursor transcript twins of headless runs and strips `<timestamp>` / `<user_query>` from prompts; status-note times use the filename stamp; `/api/spaces` reports the live serve port (`configuredPort` kept).
- **Loop stress-test correctness** — failed `onPass` commit no longer counts as PASSED; loop-root master shows Working while the loop runs; finished loops clear live phase/step in status and disable Resume; Model falls back to recorded usage; `loop run` prints phase progress on stderr (quiet with `--json`).

## What's new (2026-11-30)

- **Dashboard space switcher (no default space)** — `aflt dashboard --serve` starts unbound; choose a space in the header dropdown or open `?space=<name>` (deep links / making-of keep working). The dashboard only shows loops (since the aflti redesign it never starts or restarts them on its own; the deprecated `--run-loops` brings the old loop starter back for one release). Loop buttons in a viewed space start that loop's detached `aflt loop resume` runner when none is running (log `<space home>/logs/loop-<name>.log`).

## What's new (2026-11-24)

- **`aflt making-of <loop>`** — one self-contained page per loop: every AI call in order (prompt, reply, reasoning, tool calls + results, tokens, Copilot AI credits / $ as recorded), every commit with phase, files and diff, seed files, files per phase, eval outputs and a `--build-url` link to the build. `--serve`, `--with-files` (static export), `--json`. Also `/making-of/<loop>` and a **Making of** button on the dashboard Loops tab. Guide: [docs/cli-quickstart-loops.md §7](cli-quickstart-loops.md#see-exactly-how-it-was-built-making-of).
- **Recorded calls** — each loop phase archives the engine's own record under `runs/<session>/engine/` and writes `runs/<session>/calls.jsonl` (one line per model call) and `session-context.json`. Loop phases run Cursor with `--output-format stream-json`.
- **Usage fixes** — `usage-summary.json` counts a headless run once (`dedupedTurns`); Copilot usage carries `credits` / `usd` / `costBasis` from `copilotUsage.totalNanoAiu` (1e9 nano-AIU = 1 credit = $0.01). These costs are recorded, never estimated from tokens; token counts can still be estimated or partial when engine records are missing.
- **`type: "script"` loop phases** — the eval command is the step: no worker AI call, session, fix attempts or `maxRuns` budget. hello-aflt's `seed-docs` and hello-aflt-seeded's `m0` use this; a live evaluator can still incur its own backend costs.
- **`hello-aflt`** — [`examples/loops/hello-aflt/`](../examples/loops/hello-aflt/): default tile-dungeon loop from a docs-only seed (`install.sh` or `seed/`); M0 is a real agent build checked by `.agentfleet/checks/m0-check.cjs`. Non-default [`hello-aflt-seeded`](../examples/loops/hello-aflt-seeded/) copies M0 in with a script phase.
- **Herdr space picker + `aflt space ls`** — the **aflt sessions** panel lists every named aflt space (`aflt space ls --json`; no “default” row), auto-selects the first when nothing valid is remembered, and passes `--space` to `ls` / `resume` / `adopt`; `space ls` is an alias of `space list`.
- **Self-improving loop** — `examples/loops/self-improve.json` runs in a worktree with engine failover, protected paths, cheap-first verify tiers, commit-gate trailers and `needs_human` escalation; `aflt doctor --strict` preflight. Runbook: [docs/self-improve-runbook.md](self-improve-runbook.md).

## What's new (2026-11-23)

- **Copilot live-test fixes** — a phase fails or retries when the agent exits non-zero or times out (even if the eval is already green). Fresh Copilot homes get `results/` / `plans/` before `--add-dir`. Loop `model` / `COPILOT_MODEL` / `config.json` `defaultModel`; Copilot `usage_record` counts (`estimated` stays char/4 of prompt + final reply). `force` defaults off (`--force` or `"force": true`). `loop run` refuses a non-empty/dirty cwd or one that contains the aflt checkout or the definition unless `--allow-existing`. `--dry-run` prints cwd, permission mode, and model. `aflt doctor` ignores a non-Cursor `agent`. Node `>=20.10`. Guide: [docs/copilot-live-test.md](copilot-live-test.md); report: [docs/reports/2026-11-23-copilot-live-test-report.md](reports/2026-11-23-copilot-live-test-report.md).

## What's new (2026-11-22)

- **hello-aflt audit follow-ups** — fresh loop runs mint new planner/root sessions; Cursor transcript sync aggregates multi-step tool turns and can enrich sparse estimated usage; prompt teasers strip same-line plan-mode preambles; completed loops freeze the step pipeline.
- **`aflt loop` fixes + portable hello-aflt** — freeze elapsed time on finished loops; per-loop token rollup on status/Loops UI; phase sessions nest under a loop master in History; phase tree shows eval scores; prompt previews skip plan-mode boilerplate; `promptFile` resolves next to the definition. Example: [`examples/loops/hello-aflt/`](../examples/loops/hello-aflt/) (Copilot-friendly improve gate).

## What's new (2026-11-21)

- **Token usage** — per-turn `usage` on `runs/<id>/turns.jsonl` + `usage-summary.json`; headless Cursor/OpenCode capture tokens when `--output-format` is omitted (stdout stays text); dashboard History shows compact counts + chart; memory timeline includes a rollup. Never invents USD from tokens.
- **Always use named spaces (breaking)** — `~/.agentfleet` is the **fleet root** (holds `spaces/`), not a selectable space. `aflt init` always creates a project space. `aflt new`, `aflt run`, `aflt loop init`, and `aflt loop run` refuse the fleet root unless you pass `--space` or the project records `space` in `.agentfleet.json`. `aflt service install` requires a named space the same way; `aflt dashboard --serve` starts with **no space bound** (picker / `?space=`; `--space` preselects only) and one process can view every space; `aflt dashboard --snapshot` stays read-only. Prefer one shared dashboard before opening extra ports. `aflt doctor` warns when the fleet root mixes unrelated projects; `aflt doctor --strict` fails.
- **Named spaces** — `--space NAME` isolates a fleet under `~/.agentfleet/spaces/<name>` when `AGENTFLEET_HOME` is unset. If both are set and conflict, aflt warns and uses `AGENTFLEET_HOME` for paths while keeping the tracked space name. `aflt space list|create|current|remove|archive|retire|rehome`; new spaces got a unique dashboard port (8788+; since 1.14.0 new spaces record no port, since one dashboard serves every space), notify off, isolated memory, and LaunchAgent `dev.aflt.dashboard.<space>` (default unchanged). Common reads (`aflt ls`, `timeline`, `orphans`, `children`, `inbox`, `export`, `sync`, `loop status`) refuse the unnamed fleet root and list available spaces (`FLEET_SPACE_REQUIRED`). **`space rehome`** copies matching sessions, runs, loops, and message logs into another space (project/cwd/loop groups) without moving project folders; manifest + `--undo` for rollback. **`space archive` / `space retire`** zip then checked-delete a space (prefer one shared dashboard + space switcher; per-space dashboard/LaunchAgent is a stray — see [docs/how-to/retire-a-space.md](how-to/retire-a-space.md)). Note: `aflt space remove --force` deletes the whole space directory including the default memory git repo (`<space>/memory`) and does not check for remaining sessions, a live dashboard, or the LaunchAgent; `AGENTFLEET_REGISTRY`, `COPILOT_HOME`, `AGENTFLEET_COPILOT_HOME`, and `AGENTFLEET_CURSOR_HOME` redirect where purge looks.
- **`aflt eval` self-improve (milestone E3)** — `examples/loops/self-improve.json`: preflight → measure → score + baseline → plan-next one fix → build → `aflt eval gate --improve`; stop on plateau / max rounds (`aflt eval plateau`). The current example permits local commits with observe-mode verification stamps; merge and push remain disabled.
- **`aflt eval measure` (milestone E1)** — hermetic self-measurement: suite summary + flake rerun, best-effort coverage, sandboxed CLI smoke, dashboard `/api` contracts; writes `eval/results/<timestamp>.json`.
- **`aflt eval score` / `report` / `gate` (milestone E2)** — deterministic 0–100 score from measure JSON + `eval/RUBRIC.md`; history in `eval/history.jsonl`; human report + trend; RUBRIC GUARD blocks improvement-loop edits to the rubric/scoring impl.
- **`aflt loop` (milestone 4)** — multi-phase projects: `type: "plan-next"` planner appends phases (or `done: true`); `budget.maxPhases`; loop `goal` / `acceptance` / `plannedPhaseGate`; acceptance summary note. Example: `examples/loops/plan-next.json`.
- **`aflt loop` (milestone 3)** — Loops view in `aflt dashboard --serve` (list, pipeline, eval tails, History links, start/pause/resume/stop/approve, define/edit form; definitions only under allowed loops dirs). Phase `gate: "approve"` + `aflt loop approve`.
- **`aflt loop` (milestone 2)** — unattended runs via `aflt loop start` (a background runner; no dashboard needed); `aflt service` macOS LaunchAgent; opt-in `loop.heartbeat`.
- **`aflt loop` (milestone 1)** — multi-phase plan→develop→eval→fix runner (`validate` / `run` / `status` / `stop` / `resume`). JSON definitions, persisted state + runner lock under `$AGENTFLEET_HOME/loops/`, opt-in `loop.*` notify events, memory timeline/status notes when configured. Example: `examples/loops/hello-eval.json`.

## What's new (2026-11-20)

- **OpenCode engine** — `--engine opencode` for `aflt new` / `run` / `resume` / `spawn` / `memory doc` (and related); headless `opencode run`; resume via `--session`; turn capture from `~/.local/share/opencode/opencode.db` (read-only; `node:sqlite` when available); soft check in `aflt doctor`.
- **Direct messaging** — opt-in `aflt msg` / `aflt inbox` / `aflt thread` + MCP `read_inbox` / `post_message` (`aflt msg enable`, `--messaging`, or `.agentfleet.json` `{"messaging": true}`).
- **Shared tasks and handoffs** — `aflt task` + task message types (`handoff`, `status`, `review_request`, `done`) on an append-only task log; sender rules and atomic claims under a scope lock.
- **Loop coordination (opt-in)** — unread inbox + open tasks in plan-next/revise prompts; `blocked` from loop agents can set `needs_human`.
- **Memory coordination mirror (opt-in)** — dated message/task copies under `<project>/_aflt/` during `aflt memory sync` when enabled.
- **Project↔repo metadata** — portable mappings in `<memoryRepo>/<project>/.agentfleet.json`; inspect with `aflt projects [--json]`.
- **Interactive turn capture** — redacted turns in `runs/<id>/turns.jsonl`; backfill with `aflt turns backfill [--apply]` (Copilot, Cursor, OpenCode).
- **`aflt purge` / `aflt orphans`** — full delete (dry-run unless `--apply`) and orphan/stale scan (`orphans --purge --ids … [--apply]`).
- **Agent docs lifecycle (issue #3)** — checkpoint cadence at safe boundaries, note acknowledgement, bounded retry/backoff, batched Doc Bot notify after notes are written (`aflt docs notify …`); archive convention labeled/ignored in reporting.
- **Turns → Doc Bot** — `emitTurnCaptured` enqueues turns for batched Doc Bot notify (one message per batch after a dated note; messaging optional).
- **Notify webhook** — opt-in `config.json` `notify` or `AFLT_NOTIFY_URL`/`KEY`/`HEADER`; events `run.completed` / `run.failed` / `turn.captured` / `loop.*`; `aflt notify test`; flushed before `aflt run` / `aflt loop` exits.
- **Dashboard UX** — Graph zoom/pan/Fit/Spread; History Gantt presets (24h/7d/30d/all), zoom/scroll, marker stacking and count badges (`aflt dashboard --serve`).
- **`aflt memory config`** — refresh template-managed memory root files (`DOC-AGENT.md`, `DOCUMENTATION-PROCESS.md`) after upgrades (dry-run default; `--apply`; optional `--commit`/`--push`); `aflt doctor` hints when `DOC-AGENT.md` is outdated.
