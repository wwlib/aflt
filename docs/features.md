# aflt features and motivation (long form)

[← README](../README.md)

The full text of the README's former "Why aflt", "Why AgentFleet", intro, and "Features at a glance" sections. The README keeps a short pitch and a one-line-per-feature list.

## Why aflt

AI coding agents are powerful but hard to keep track of. aflt addresses the pain points that show up once you run more than one:

1. **Lost sessions** — chat IDs live in engine-local stores and terminals die on reboot. aflt keeps one registry (title, folder, branch, engine) and `aflt resume` reopens the right chat in the right place.
2. **Fleet visibility** — with several agents running it's hard to tell who is working, waiting for input, idle, or done. The live dashboard, Herdr panel, `aflt ls`, and optional `aflt --interactive` live view ([docs/interactive-tui.md](interactive-tui.md); requires `ink` and `react`; project wizards: [docs/wizard-recipes.md](wizard-recipes.md) — try `aflt wizard quick-example` for a short built-in loop) answer that in one place.
3. **Reliable delegation** — `spawn` / `wait` / `result` / `send` give master → worker orchestration with structured handoffs, freshness checks, and honest outcomes (exit 0 is not proof of success).
4. **Long, unattended builds** — loops add milestones, real test/eval checks, fix retries, approval gates, budgets, and protected evaluator files, so an agent can work for hours with guardrails.
5. **Cost transparency** — recorded credits, dollars, and tokens per call, phase, and loop, shown at approval gates and in the making-of page.
6. **Memory across sessions** — the memory repo, Doc Bot, status notes, and turn capture keep a project narrative that survives any single chat.
7. **Isolation** — named spaces, isolation warnings, and protected paths keep experiments separate from real work.
8. **Engine neutrality** — the same workflow on Cursor, Copilot, or OpenCode, with engine failover.

The common thread: aflt turns agent work from a pile of terminal tabs into something **trackable, resumable, measurable, and auditable**.

**For AI agents:** [AGENTS.md](../AGENTS.md) — install, commands, engines, and how to delegate or orchestrate work from Cursor, Copilot, or OpenCode CLI.

**New to aflt?** Start with the [tutorial](tutorial/README.md) (throwaway `--space tutorial`, beginner → advanced). Live-view walkthrough (Tile Quest RPG recipe, dashboard, `aflt making-of`, then the CLI hello-aflt path): [docs/cli-quickstart-loops.md](cli-quickstart-loops.md). Copilot-only work Mac live test of `hello-aflt`: [docs/copilot-live-test.md](copilot-live-test.md). Self-improve worktree runbook: [docs/self-improve-runbook.md](self-improve-runbook.md).

Zero npm runtime dependencies beyond **Node ≥20.10**. Install from npm with `npm install -g @wwlib/aflt` (the primary install), or from GitHub (`npm install -g github:wwlib/aflt`) or a checkout (`npm link` / `npm install -g .`), then optionally run `aflt setup` for machine config. Engine × mode behavior (liveness, completion, handoffs, `aflt wait`): [docs/CAPABILITIES.md](CAPABILITIES.md). Setup deep-dive: [docs/SETUP.md](SETUP.md). Full history: [CHANGELOG.md](../CHANGELOG.md). Project story: [docs/making-of-aflt.md](making-of-aflt.md).

## Why AgentFleet

CLI coding agents are powerful but ephemeral: chat IDs live in engine-local stores, terminals die on reboot, and a controller (script, bot, master agent) cannot babysit a TUI. **AgentFleet** (`aflt`) keeps a small local registry under `~/.agentfleet`, resumes the right engine argv into Herdr/tmux/iTerm/WezTerm (or plain), runs headless one-shots that capture output, and can orchestrate a **master → workers** fleet with wait/result/send/stop, optional task messaging, and an optional documentarian pass.

## Features at a glance

| Area | What you get |
|------|----------------|
| **Registry** | Atomic `sessions.json`; runs/, results/, plans/, messages/, docs/ under the space folder |
| **Engines** | Cursor CLI (`cursor-agent` / `agent`), GitHub Copilot CLI, and OpenCode (`opencode`); precedence `--engine` → `AGENTFLEET_ENGINE` → `config.json` → `cursor` |
| **Modes** | Interactive TUI (Herdr by default when `hc` is on PATH) vs headless `aflt run` / spawn |
| **Herdr** | `hc` terminals + desktop app spaces/tabs + bundled `af-sessions` panel; shell-only reboot recovery via in-tab relaunch |
| **Orchestration** | `aflt master`, `aflt spawn [--detach]`, `children`, `wait`, `result [--require-fresh]`, `tail`, `send`, `stop`, `rm --children` |
| **Loop** | `aflt loop` multi-phase eval/fix runner (`validate` / `run [--dry-run\|--fresh]` / `continue [--detach]` / `start` / `status` / `pause` / `resume` / `stop` / `approve` / `budget` / `retry` / `model` / `reload`; JSON definition with `run`, `script` and `plan-next` phases, cross-loop `waitFor`, shared prompts (`promptPreamble` / `promptFooter` / `@include`); `aflt loop init` drafts eval-first loops (`eval-spec` fixtures before feature milestones, locked with `protected.pathFromPhase`; the legacy single eval milestone still works); state under `loops/`; opt-in notify + memory; examples [`hello-aflt`](../examples/loops/hello-aflt/) and [`hello-aflt-seeded`](../examples/loops/hello-aflt-seeded/)) |
| **Making of** | `aflt making-of <loop>` — every AI call, commit, diff and artifact of a loop run, with tokens and recorded Copilot credits / $; `/making-of/<loop>` on the dashboard |
| **Eval** | `aflt eval measure` / `score` / `report` / `gate` / `plateau` — hermetic measure → rubric score → improve gate + self-improve loop example |
| **Holdout** | `aflt holdout init` / `seal` / `score` / `status` — sealed holdout cases with encrypted answers and score-only output; a loop `holdout` block reports the score every round without gating, and `readDeny` fails a phase that read sealed files ([how-to](how-to/holdout-evaluation.md), [`examples/loops/holdout-improve/`](../examples/loops/holdout-improve/)) |
| **Projects** | Optional `session.project` + `aflt ls --project` / `aflt timeline` / `aflt projects` (repo mappings + validation) |
| **Live dashboard** | `aflt dashboard` / `--snapshot` — local history-first activity UI (tree + Gantt; optional star graph; Loops view; Usage view (the data of `aflt usage`); one dashboard for every space; a viewer that never starts loops; snapshots take `--view graph\|history\|loops` and `--loop NAME`; not `aflt memory dashboard`) |
| **Memory** | Opt-in `aflt memory` repo: sync per-project timelines + root `DASHBOARD.md` into a local git working tree; `memory config` refreshes template-managed root docs; optional `--commit`/`--push` for generated `_aflt/` + root `DASHBOARD.md` |
| **Messaging** | Opt-in `aflt msg` / `inbox` / `thread` + stdio MCP (`aflt mcp`) for Copilot & Cursor |
| **Documentarian** | Opt-in `aflt docs`; auto once after headless master / `aflt wait --docs` |
| **Agent docs** | Opt-in `agentDocs`: shared process + `AGENT-DOCS.md`, launch paths, safe-boundary checkpoints, note ack, retry/backoff, batched Doc Bot notify, archive labeling |
| **Spaces** | `--space NAME` isolated fleet homes; `aflt space list\|ls\|create\|current\|remove\|archive\|restore\|retire\|rehome`; restorable zips with `space archive` (per-session `aflt archive` / `unarchive` are deprecated); Herdr panel space picker; [retire how-to](how-to/retire-a-space.md) |
| **Ops** | `aflt setup`, `aflt import`, `aflt doctor`, `aflt notify test`, `aflt loop`, `aflt eval measure\|score\|report\|gate\|plateau`, `aflt holdout`, `aflt service`, `aflt purge` / `aflt orphans`, `aflt turns backfill`, `--json` / `--dry-run` on mutating paths |
